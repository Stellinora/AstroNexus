/**
 * Session sync: the cloud half of "continue this conversation on another machine".
 *
 * A turn is appended by the machine that produced it and pulled by the machine that picks the
 * conversation up. Two properties make that safe over a flaky outbound link:
 *
 *   - **idempotent append** — the client resends after a dropped response and gets
 *     `duplicates` back instead of a second copy of the turn;
 *   - **a cursor** — `pull(sinceSeq)` returns exactly what the other machine has not seen.
 *
 * The same device token that authorizes the task route authorizes this one: it is one connection,
 * not a second authentication story.
 *
 * @module @astronexus/dsh-plugin-gateway/sync
 */
import { bearerToken } from "@astronexus/dsh-domain/executor/protocol.ts";

import { methodOf, readJson, send } from "./http.js";

/** How many turns one append may carry. */
const MAX_TURNS = 500;

const ROLES = new Set(["user", "assistant", "tool"]);

/**
 * Build the handler for the session-sync route.
 * @param config - gateway row configuration (`tokens`, `syncPath`).
 * @param store - the session log.
 * @param log - debug logger.
 * @returns a `node:http` request handler.
 */
export function syncHandler(config, store, log) {
  const basePath = String(config.syncPath || "/_astronexus/sync").replace(/\/+$/, "");
  const tokens = new Map();
  for (const [token, agentId] of Object.entries(config.tokens ?? {})) {
    tokens.set(String(token), String(agentId));
  }

  return (req, res) => {
    void dispatch(req, res).catch((error) => {
      log("sync unhandled", error && error.message ? error.message : error);
      if (!res.writableEnded) send(res, 500, { ok: false, error: { message: "internal error" } });
    });
  };

  async function dispatch(req, res) {
    const method = methodOf(req.url, basePath);
    if (method === undefined) return send(res, 404, { ok: false, error: { message: "unknown method" } });
    if (req.method !== "POST") return send(res, 405, { ok: false, error: { message: "POST only" } });
    const token = bearerToken(req.headers.authorization);
    const agentId = token === undefined ? undefined : tokens.get(token);
    if (agentId === undefined) return send(res, 401, { ok: false, error: { message: "unknown device token" } });

    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return send(res, message === "payload too large" ? 413 : 400, { ok: false, error: { message } });
    }

    try {
      switch (method) {
        case "append":
          return send(res, 200, { ok: true, result: append(agentId, body) });
        case "pull":
          return send(res, 200, { ok: true, result: pull(body) });
        case "list":
          return send(res, 200, { ok: true, result: { sessions: store.list(numberField(body, "limit", 50)) } });
        default:
          return send(res, 404, { ok: false, error: { message: "unknown method" } });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log("sync", method, "rejected:", message);
      return send(res, 400, { ok: false, error: { message } });
    }
  }

  function append(agentId, body) {
    const sessionId = requiredString(body, "sessionId");
    const raw = body && typeof body === "object" ? body.turns : undefined;
    if (!Array.isArray(raw) || raw.length === 0) throw new Error("turns must be a non-empty array");
    if (raw.length > MAX_TURNS) throw new Error(`at most ${MAX_TURNS} turns per append`);
    const turns = raw.map((turn) => normalizeTurn(agentId, sessionId, turn));
    const title = typeof body.title === "string" && body.title !== "" ? body.title : undefined;
    return store.append(sessionId, turns, title === undefined ? {} : { title });
  }

  function pull(body) {
    const sessionId = requiredString(body, "sessionId");
    const sinceCursor = numberField(body, "sinceCursor", 0);
    const limit = numberField(body, "limit", 500);
    return store.pull(sessionId, { sinceCursor, limit });
  }
}

/**
 * One turn from the wire, validated enough that a broken client cannot poison the log.
 * @param agentId - the authenticated device, recorded for the audit trail.
 * @param sessionId - the session the turn claims to belong to.
 * @param raw - one element of `turns`.
 * @returns a storable turn.
 */
function normalizeTurn(agentId, sessionId, raw) {
  if (raw === null || typeof raw !== "object") throw new Error("each turn must be an object");
  const seq = Number(raw.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error(`turn seq must be a positive integer`);
  // The producer names the turn. Falling back to `device:seq` keeps old clients working and is
  // stable across retries, which is the only property the idempotency key needs.
  const turnId =
    typeof raw.turnId === "string" && raw.turnId.trim() !== "" ? raw.turnId.trim() : `${agentId}:${seq}`;
  const role = String(raw.role ?? "");
  if (!ROLES.has(role)) throw new Error(`turn role must be user, assistant or tool`);
  const at = Number(raw.at ?? Date.now());
  if (!Number.isFinite(at)) throw new Error("turn at must be a timestamp");
  const context = raw.context === undefined || raw.context === null ? null : raw.context;
  if (context !== null && (typeof context !== "object" || Array.isArray(context))) {
    throw new Error("turn context must be an object");
  }
  return {
    sessionId,
    turnId,
    seq,
    at,
    role,
    // The producing device is part of the record: a resumed conversation must be able to say
    // which machine produced which turn, even when the client forgot to fill `context.device`.
    content: raw.content ?? null,
    context: context === null ? { device: agentId } : { device: agentId, ...context },
  };
}

function requiredString(body, field) {
  const value = body && typeof body === "object" ? body[field] : undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function numberField(body, field, fallback) {
  const value = body && typeof body === "object" ? body[field] : undefined;
  if (value === undefined || value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${field} must be a non-negative number`);
  return Math.floor(parsed);
}
