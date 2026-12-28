/**
 * Reusable event → episode/fact pipeline for the memory plugin.
 *
 * One instance owns a buffers map (one buffer per active session). The live session feed and the
 * historical backfill each instantiate their own pipeline, so a replay can never touch live state.
 */

import { isQuestionLike, isSmallTalk } from "./filters.js";
import { DEFAULT_DOMAIN_ID } from "@astronexus/dsh-domain/scope.ts";

const TEXT_BLOCK = "text";

/**
 * DSH labels every user-role message with its source. Only `kind: "user"` is a direct human
 * prompt; injected rows (runtime-context, skill-catalog, time-context, goal, schedule, ...) each
 * declare their own kind and must not be captured as facts about the user. Messages without a
 * source are `unknown`, never assumed to be human.
 */
export function isHumanUserMessage(message) {
  const source = message && message.source;
  return Boolean(source && source.kind === "user");
}

/**
 * Map a DSH message source onto the durable episode provenance vocabulary. Missing/empty source
 * is `unknown`; any other declared synthetic kind is non-human.
 */
function episodeSource(message) {
  const kind = message && message.source && message.source.kind;
  if (kind === "user") return "human";
  if (kind === "goal") return "goal";
  if (kind === "schedule") return "schedule";
  if (kind === "tool" || kind === "tool-result") return "tool-result";
  if (typeof kind === "string" && kind !== "") return "system";
  return "unknown";
}

/** Compact description of turn/end reason; legacy turns without a reason stay null. */
function endReasonOf(data) {
  const reason = data && typeof data === "object" ? data.reason : undefined;
  if (!reason || typeof reason !== "object") return null;
  const kind = typeof reason.kind === "string" ? reason.kind : "";
  if (kind === "") return null;
  if (kind === "aborted") {
    const detail = typeof reason.reason === "string" ? reason.reason.replace(/\s+/g, " ").trim() : "";
    return detail ? `aborted: ${detail}`.slice(0, 300) : "aborted";
  }
  if (kind === "error") {
    const error = reason.error && typeof reason.error === "object" ? reason.error : {};
    const message = typeof error.message === "string" ? error.message.replace(/\s+/g, " ").trim() : "";
    const code = typeof error.code === "string" && error.code !== "" ? `(${error.code})` : "";
    const text = `${message}${message && code ? " " : ""}${code}`.trim();
    return (text ? `error: ${text}` : "error").slice(0, 300);
  }
  return kind.slice(0, 100);
}

/** Reduce one tool/result event to a mechanical success/failure marker (never raw output). */
function toolOutcomeOf(tool, data, message) {
  const error = data && data.error && typeof data.error === "object" ? data.error : null;
  const meta = data && data.meta && typeof data.meta === "object" ? data.meta : null;
  const exitCodeRaw =
    (error && (error.exitCode ?? error.exit_code)) ?? (meta && (meta.exitCode ?? meta.exit_code));
  const exitCode =
    typeof exitCodeRaw === "number" && Number.isFinite(exitCodeRaw) ? exitCodeRaw : undefined;
  const okFlag =
    data && Object.hasOwn(data, "ok") ? data.ok : meta && Object.hasOwn(meta, "ok") ? meta.ok : undefined;
  const failed =
    Boolean(error) ||
    Boolean(message && message.isError === true) ||
    okFlag === false ||
    (exitCode !== undefined && exitCode !== 0);
  const outcome = { tool: String(tool || "tool").slice(0, 100), ok: !failed };
  const code =
    (error && typeof error.code === "string" && error.code) ||
    (meta && typeof meta.code === "string" && meta.code) ||
    undefined;
  if (code) outcome.code = code.slice(0, 100);
  const errorText = error ? error.reason ?? error.message ?? error.name : undefined;
  if (typeof errorText === "string" && errorText.trim() !== "") {
    outcome.error = errorText.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  if (exitCode !== undefined) outcome.exitCode = exitCode;
  return outcome;
}

export function extractText(message) {
  if (!message || !Array.isArray(message.content)) return "";
  const parts = [];
  for (const block of message.content) {
    if (block && block.type === TEXT_BLOCK && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n").trim();
}

/**
 * Create one event pipeline.
 *
 * @param {object} options
 * @param {Map<string, object>} [options.buffers] per-session turn buffers; owned by the caller.
 * @param {{ store: any, episodes: any }} options.stores memory and episode stores.
 * @param {{ projectId?: string|null, visibility?: string, maxMessageChars?: number, minMessageChars?: number, forgottenTurns?: Set<string>, defaultDomainId?: string, domainId?: string, resolveDomain?: (session: object) => string|undefined }} options.config
 * @param {(domainId?: string) => void} [options.refresh] called after a fact is newly ingested.
 */
export function createMemoryEventPipeline({
  buffers = new Map(),
  stores,
  config = {},
  refresh = () => {},
}) {
  const { store, episodes } = stores;
  const maxMessageChars = config.maxMessageChars ?? 4000;
  const minMessageChars = config.minMessageChars ?? 8;
  const projectId = config.projectId ?? null;
  const visibility = config.visibility ?? (projectId ? "project" : "private");
  const defaultDomainId =
    typeof config.defaultDomainId === "string" && config.defaultDomainId.trim() !== ""
      ? config.defaultDomainId.trim()
      : DEFAULT_DOMAIN_ID;
  // A fixed domain is used by historical backfill (one session = one domain). The live feed
  // resolves per session through the identity binding; undefined means "not capturable".
  const fixedDomainId =
    typeof config.domainId === "string" && config.domainId.trim() !== ""
      ? config.domainId.trim()
      : undefined;
  const resolveDomain =
    typeof config.resolveDomain === "function" ? config.resolveDomain : null;
  const domainForSession = (session) => {
    if (resolveDomain !== null) return resolveDomain(session);
    return fixedDomainId ?? defaultDomainId;
  };
  const validDomain = (value) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  // Replay only: turns whose episode was forgotten must not recreate episodes or facts.
  const forgottenTurns = config.forgottenTurns instanceof Set ? config.forgottenTurns : null;

  /**
   * Feed one session event. Buffers mutate synchronously; store writes start immediately and are
   * returned as promises so the caller can either observe them (backfill) or fire and forget (live).
   * @returns {{ episodes: Array<{key: string, input: object, result: Promise<any>}>, facts: Array<{key: string, input: object, result: Promise<any>}> }}
   */
  function handle(session, event) {
    const none = { episodes: [], facts: [] };

    if (event.type === "turn/start") {
      const turn = Number(event.data && event.data.turn);
      if (!Number.isFinite(turn)) return none;
      buffers.set(session.id, {
        turn,
        domainId: validDomain(domainForSession(session)),
        startedAt: Number(event.time ?? Date.now()),
        messages: [],
        source: "unknown",
        toolCalls: new Map(),
        toolOutcomes: [],
        forgotten: forgottenTurns?.has(`${session.id}:${turn}`) === true,
      });
      return none;
    }

    if (event.type === "turn/end") {
      const buffer = buffers.get(session.id);
      if (!buffer) return none;
      buffers.delete(session.id);
      if (
        buffer.forgotten ||
        buffer.messages.length === 0 ||
        validDomain(buffer.domainId) === undefined
      ) {
        return none;
      }
      const input = {
        sessionId: session.id,
        domainId: buffer.domainId,
        turn: buffer.turn,
        transcript: buffer.messages,
        source: buffer.source,
        projectId,
        visibility,
        startedAt: buffer.startedAt,
        endedAt: Number(event.time ?? Date.now()),
        endReason: endReasonOf(event.data),
        toolOutcomes: buffer.toolOutcomes,
      };
      return {
        episodes: [{ key: `${session.id}:${buffer.turn}`, input, result: episodes.record(input) }],
        facts: [],
      };
    }

    if (event.type === "tool/call") {
      const buffer = buffers.get(session.id);
      if (!buffer || buffer.forgotten || validDomain(buffer.domainId) === undefined) return none;
      const data = event.data || {};
      const name = typeof data.name === "string" && data.name !== "" ? data.name : "tool";
      if (data.callId !== undefined && data.callId !== null) {
        buffer.toolCalls.set(String(data.callId), name);
      }
      return none;
    }

    if (event.type === "tool/result") {
      const buffer = buffers.get(session.id);
      if (!buffer || buffer.forgotten || validDomain(buffer.domainId) === undefined) return none;
      const data = event.data || {};
      const message = data.message && typeof data.message === "object" ? data.message : {};
      const callId = message.toolCallId ?? data.callId;
      const tool =
        (callId !== undefined && callId !== null && buffer.toolCalls.get(String(callId))) ||
        (typeof data.name === "string" && data.name !== "" ? data.name : undefined) ||
        "tool";
      if (callId !== undefined && callId !== null) buffer.toolCalls.delete(String(callId));
      buffer.toolOutcomes.push(toolOutcomeOf(tool, data, message));
      return none;
    }

    if (event.type !== "user/message" && event.type !== "assistant/message") return none;
    const message =
      event.type === "user/message" ? event.data : event.data && event.data.message;
    const source = event.type === "user/message" ? episodeSource(message) : undefined;
    const text = extractText(message)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxMessageChars);
    if (text.length < minMessageChars) return none;
    if (text.startsWith("/")) return none;

    const buffer = buffers.get(session.id);
    if (buffer?.forgotten) return none;
    const domainId =
      buffer !== undefined
        ? validDomain(buffer.domainId)
        : validDomain(domainForSession(session));
    if (domainId === undefined) return none;
    if (buffer) {
      buffer.messages.push({
        role: event.type === "user/message" ? "user" : "assistant",
        text,
        seq: Number(event.seq),
        ...(source === undefined ? {} : { source }),
      });
      if (event.type === "user/message") buffer.source = source;
    }

    if (event.type !== "user/message") return none;
    // Synthetic / unknown-provenance user messages stay in the episode transcript (with their
    // source) but never become durable facts about the user.
    if (source !== "human") return none;
    // Keep the transcript/episode complete, but only capture declarative content as a fact:
    // questions and pure acknowledgements ("好的", "谢谢", "继续", ...) are conversational, not
    // knowledge. minMessageChars has already dropped very short messages.
    if (isQuestionLike(text) || isSmallTalk(text)) return none;
    const input = {
      domainId,
      kind: "fact",
      payload: { text },
      searchText: text,
      sourceRef: `${session.id}:${event.seq}`,
      externalId: `dsh:${session.id}:${event.seq}`,
      projectId,
      visibility,
    };
    return {
      episodes: [],
      facts: [
        {
          key: input.externalId,
          input,
          result: store.ingest(input).then((result) => {
            if (result.created) refresh(input.domainId);
            return result;
          }),
        },
      ],
    };
  }

  return { buffers, handle };
}
