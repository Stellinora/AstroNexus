/**
 * The local agent's uplink and downlink.
 *
 * **Up**: every turn this machine produces goes into the outbox and is shipped to the cloud.
 * **Down**: turns another machine produced come back and are appended to this session's log, so
 * the model continues the conversation instead of starting over.
 *
 * Why subscribe to `session/event` instead of wrapping the agent: a turn is only known to be a
 * turn *after* the session log accepted it. Listening to the committed record means the copy that
 * travels is the one the agent itself wrote — no re-parsing, no second bookkeeping.
 *
 * The loop breaker matters as much as the rest: imported turns are appended with an `importing`
 * flag set, and the uplink ignores events while that flag is up. Without it, machine A's history
 * would bounce between the machines forever, gaining a new `seq` each round.
 *
 * Identity: a turn is named `${device}:${seq}`. The device half is what keeps two machines from
 * colliding on the same seq, and it is also what lets a machine recognise its own turns when they
 * come back and skip them.
 *
 * Compaction (`surfaceOp: replace`) is deliberately not uploaded yet: it rewrites history rather
 * than appending to it, and the cloud log is append-only. Recorded as a known gap in
 * `docs/30-会话与权限模型.md`.
 *
 * @module @astronexus/dsh-client/plugin
 */
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { createSyncClient } from "../sync/client.js";
import { createOutbox } from "../sync/outbox.js";
import { cursorStore } from "./cursor.js";
import { fileStorage } from "./state.js";

/** Stable Loader identity. */
const name = "astronexus-client-sync";

/** The session service holds the log; the tool surface is how a human asks for a sync. */
const inject = ["sessions", "tools"];

/** Which log events are conversation turns worth carrying across machines. */
const TURN_TYPES = new Map([
  ["user/message", "user"],
  ["assistant/message", "assistant"],
  ["tool/result", "tool"],
]);

/**
 * @param ctx - plugin context carrying `sessions`.
 * @param config - `{ sync: { url, token }, device, workspaceAlias, statePath, cursorPath, debug }`.
 */
function apply(ctx, config = {}) {
  const sync = config.sync ?? {};
  const debug = config.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-client-sync]", ...args);
  };

  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const statePath = String(config.statePath ?? join(home, "astronexus", "outbox.json"));
  const cursorPath = String(config.cursorPath ?? join(home, "astronexus", "cursors.json"));
  // The device name is part of every turn id, so it must be stable per machine and identical
  // across restarts. An explicit config wins; otherwise the hostname is the honest default.
  const device = String(config.device ?? hostname());
  const ownPrefix = `${device}:`;

  /**
   * Which sessions this plugin touches.
   *
   * A profile-level plugin otherwise applies to every conversation at once, including ones that
   * were already running when it was mounted. `new` exists for exactly that reason: it ignores
   * every session that existed at startup (and so never backfills old history), so the plugin can
   * be switched on and watched before it is allowed anywhere.
   */
  const scopeMode = String(config.scope?.mode ?? "all");
  const scopeIds = new Set((config.scope?.ids ?? []).map(String));
  const baseline = new Set(
    scopeMode === "new" && typeof ctx.sessions?.list === "function"
      ? ctx.sessions.list().map((session) => String(session?.id ?? ""))
      : [],
  );
  const log_ = (...args) => log("scope", ...args);

  /** Whether this session is in scope. Unscoped sessions are never uploaded or pulled. */
  function inScope(sessionId) {
    const id = String(sessionId ?? "");
    if (id === "") return false;
    switch (scopeMode) {
      case "all":
        return true;
      case "new":
        // 启动时就存在的会话不算"新"：不碰、也不回填历史
        return !baseline.has(id);
      case "ids":
        return scopeIds.has(id);
      default:
        log_(`unknown mode "${scopeMode}", ignoring every session`);
        return false;
    }
  }

  const client = createSyncClient({
    url: String(sync.url ?? ""),
    token: String(sync.token ?? ""),
    // 允许替换 fetch：测试用假实现，部署时若要走自定义解析也可以从这里注入。
    ...(typeof sync.fetchImpl === "function" ? { fetchImpl: sync.fetchImpl } : {}),
  });
  const outbox = createOutbox({
    client,
    storage: fileStorage(statePath),
    log: (message, error) => log(message, error instanceof Error ? error.message : error),
  });
  const cursors = cursorStore(cursorPath);

  /** True while this plugin appends imported turns; the uplink must ignore those events. */
  let importing = false;

  /**
   * One pull per session at a time.
   *
   * The startup pull and the periodic one can overlap; both would read the same cursor and import
   * the same turns twice (the log cannot dedupe them — each import gets a fresh local seq). A
   * second caller waits for the first and then finds nothing new.
   */
  const inFlight = new Map();

  function turnOf(session, event) {
    const role = TURN_TYPES.get(event?.type);
    if (role === undefined) return undefined;
    const seq = Number(event.seq);
    if (!Number.isSafeInteger(seq) || seq < 1) return undefined;
    return {
      sessionId: String(session?.id ?? ""),
      turnId: `${ownPrefix}${seq}`,
      seq,
      at: Number(event.time ?? Date.now()),
      role,
      content: event.data ?? null,
      context: {
        device,
        ...(typeof config.workspaceAlias === "string" && config.workspaceAlias !== ""
          ? { workspaceAlias: config.workspaceAlias }
          : {}),
      },
    };
  }

  ctx.on("session/event", (session, event) => {
    if (importing) return;
    // `surfaceOp` 是字符串 `"append"`；压缩/替换时是一个 `{ op: "replace", startSeq, endSeq }`
    // 对象。替换会改写历史，而云端日志只追加，所以这一轮先不上行。
    const op = event?.surfaceOp;
    if (op !== undefined && op !== "append") {
      log(`skip ${event.type} at seq ${event.seq}: surfaceOp ${JSON.stringify(op)}`);
      return;
    }
    const turn = turnOf(session, event);
    if (turn === undefined || turn.sessionId === "") return;
    if (!inScope(turn.sessionId)) {
      log_(`skip ${turn.sessionId}#${turn.seq}: not in scope`);
      return;
    }
    // 不 await：上行失败只意味着留在 outbox 里，对话不能因此卡住。
    void outbox.push(turn).then((shipped) => {
      if (!shipped) log(`queued ${turn.sessionId}#${turn.seq} (${turn.role})`);
    });
  });

  /** Ship whatever piled up while the link was down; a failure just leaves it queued. */
  async function drain(reason) {
    try {
      const { failed } = await outbox.flushAll();
      if (failed.length > 0) log(`drain (${reason}): still queued for`, failed.join(", "));
      else log(`drain (${reason}): outbox empty`);
    } catch (error) {
      log(`drain (${reason}) failed:`, error instanceof Error ? error.message : error);
    }
  }

  /**
   * Pull what the other machines wrote and fold it into this session's log.
   * @param session - the live session to import into.
   * @returns how many turns were imported.
   */
  function importInto(session) {
    const sessionId = String(session?.id ?? "");
    if (sessionId === "" || typeof session.append !== "function") return Promise.resolve(0);
    if (!inScope(sessionId)) return Promise.resolve(0);
    const running = inFlight.get(sessionId);
    if (running !== undefined) return running;
    const started = importNow(session, sessionId).finally(() => inFlight.delete(sessionId));
    inFlight.set(sessionId, started);
    return started;
  }

  async function importNow(session, sessionId) {
    const sinceCursor = await cursors.get(sessionId);
    const page = await client.pull(sessionId, { sinceCursor, limit: Number(config.pullLimit ?? 500) });
    const turns = Array.isArray(page.turns) ? page.turns : [];
    let imported = 0;
    importing = true;
    try {
      for (const turn of turns) {
        // 自己发出去、又被自己拉回来的轮次：跳过，否则会无限回环。
        if (String(turn.turnId ?? "").startsWith(ownPrefix)) continue;
        const type = turn.role === "user" ? "user/message" : turn.role === "assistant" ? "assistant/message" : "tool/result";
        session.append(type, turn.content ?? null, { surfaceOp: "append" });
        imported += 1;
      }
    } finally {
      importing = false;
    }
    const next = Number(page.head?.cursor ?? page.cursor ?? 0);
    if (next > sinceCursor) await cursors.set(sessionId, next);
    if (imported > 0) log(`imported ${imported} turn(s) into ${sessionId}`);
    return imported;
  }

  /** Sessions this plugin created locally, so the caller can tell "opened" from "already there". */
  const wasCreated = new Set();

  /**
   * Find the local session, or create one with the cloud's id so a conversation started on another
   * machine can be continued here.
   *
   * Creating is opt-out (`createIfMissing: false`): it is the only way a resumed conversation can
   * live under the same id, but a deployment that wants sessions to be user-initiated can forbid it.
   * @param sessionId - the cloud session id.
   * @returns the live session, or undefined when it cannot be created.
   */
  async function ensureLocalSession(sessionId) {
    const existing = typeof ctx.sessions?.get === "function" ? ctx.sessions.get(sessionId) : undefined;
    if (existing !== undefined) return existing;
    if (config.createIfMissing === false) return undefined;
    if (typeof ctx.sessions?.create !== "function") return undefined;
    try {
      const created = ctx.sessions.create(sessionId);
      wasCreated.add(sessionId);
      log(`created local session ${sessionId}`);
      return created;
    } catch (error) {
      log(`cannot create ${sessionId}:`, error instanceof Error ? error.message : error);
      return undefined;
    }
  }

  /** Pull for every session this machine currently has open. */
  async function pullAll(reason) {
    const sessions = typeof ctx.sessions?.list === "function" ? ctx.sessions.list() : [];
    for (const session of sessions) {
      if (!inScope(session?.id)) continue;
      try {
        await importInto(session);
      } catch (error) {
        log(`pull (${reason}) failed for ${String(session?.id)}:`, error instanceof Error ? error.message : error);
      }
    }
  }

  ctx.effect(() => {
    void (async () => {
      await pullAll("startup");
      await drain("startup");
    })();
    const timer = setInterval(() => {
      void pullAll("tick");
      void drain("tick");
    }, Number(config.syncIntervalMs ?? 30_000));
    timer.unref?.();
    return () => clearInterval(timer);
  });

  registerTool();

  /** `sync_sessions`: see what the cloud has, and pull one into the local session if it exists. */
  function registerTool() {
    if (typeof ctx.tools?.register !== "function") return;
    ctx.tools.register({
      name: "sync_sessions",
      description:
        "List the conversations the cloud holds (they may have been started on another machine), or pull one " +
        "into the local session with the same id so this agent can continue it. Returns " +
        "{ok:true,value:{sessions:[...]}} or {ok:true,value:{imported,turns}} or {ok:false,reason}.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "pull"], description: "list, or pull one session." },
          sessionId: { type: "string", description: "Required for action=pull." },
        },
        required: ["action"],
      },
      output: {
        schema: { type: "object" },
        render: (_args, value) => {
          const text =
            value?.ok === false
              ? `失败：${value.reason}`
              : value.sessions
                ? `云端 ${value.sessions.length} 个会话：\n${value.sessions
                    .map((s) => `- ${s.sessionId}${s.title ? ` ${s.title}` : ""}（${s.turns} 轮，本地${s.local ? "有" : "没有"}）`)
                    .join("\n")}`
                : `已导入 ${value.imported} 轮`;
          return [{ type: "text", text }];
        },
      },
      execute: async (args) => {
        try {
          const action = String(args?.action ?? "");
          if (action === "list") {
            const listed = await client.list({ limit: Number(config.listLimit ?? 20) });
            const sessions = (listed.sessions ?? []).map((head) => ({
              sessionId: head.sessionId,
              title: head.title ?? "",
              turns: Number(head.lastSeq ?? 0),
              local: typeof ctx.sessions?.get === "function" && ctx.sessions.get(head.sessionId) !== undefined,
            }));
            return { ok: true, sessions };
          }
          if (action === "pull") {
            const sessionId = String(args?.sessionId ?? "");
            if (sessionId === "") return { ok: false, reason: "action=pull 需要 sessionId" };
            const session = await ensureLocalSession(sessionId);
            if (session === undefined) {
              return { ok: false, reason: `本地没有会话 ${sessionId}，而当前宿主不允许创建会话` };
            }
            return { ok: true, imported: await importInto(session), created: wasCreated.has(sessionId) };
          }
          return { ok: false, reason: `未知 action: ${action}` };
        } catch (error) {
          return { ok: false, reason: error instanceof Error ? error.message : String(error) };
        }
      },
    });
  }

  return {
    name,
    /** Whether a session id is in scope; a status line or a test uses this. */
    inScope,
    /** Turns still waiting for the cloud; a status line uses this. */
    pending: () => outbox.pending(),
    /** Ship everything now (a "sync" button, or a test). */
    flush: () => outbox.flushAll(),
    /** Pull now, for one session or all of them. */
    pull: async (session) => (session === undefined ? pullAll("manual") : importInto(session)),
  };
}

export { apply, inject, name };
