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

/** The session service is the only thing this plugin needs. */
const inject = ["sessions"];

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

  const client = createSyncClient({
    url: String(sync.url ?? ""),
    token: String(sync.token ?? ""),
    // 允许替换 fetch：测试用假实现，部署时若要走自定义解析也可以从这里注入。
    ...(typeof sync.fetchImpl === "function" ? { fetchImpl: sync.fetchImpl } : {}),
  });
  const outbox = createOutbox({ client, storage: fileStorage(statePath) });
  const cursors = cursorStore(cursorPath);

  /** True while this plugin appends imported turns; the uplink must ignore those events. */
  let importing = false;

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
    // 压缩/替换会改写历史，云端是只追加的，这一轮先不上行。
    const op = event?.surfaceOp;
    if (op !== undefined && op?.op !== "append") {
      log(`skip ${event.type} at seq ${event.seq}: surfaceOp ${String(op?.op)}`);
      return;
    }
    const turn = turnOf(session, event);
    if (turn === undefined || turn.sessionId === "") return;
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
  async function importInto(session) {
    const sessionId = String(session?.id ?? "");
    if (sessionId === "" || typeof session.append !== "function") return 0;
    const sinceCursor = await cursors.get(sessionId);
    const page = await client.pull(sessionId, { sinceCursor });
    const turns = Array.isArray(page.turns) ? page.turns : [];
    let imported = 0;
    importing = true;
    try {
      for (const turn of turns) {
        // 自己发出去、又被自己拉回来的轮次：跳过，否则会无限回环。
        if (String(turn.turnId ?? "").startsWith(ownPrefix)) continue;
        const type = turn.role === "user" ? "user/message" : turn.role === "assistant" ? "assistant/message" : "tool/result";
        session.append(type, turn.content ?? null, { surfaceOp: { op: "append" } });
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

  /** Pull for every session this machine currently has open. */
  async function pullAll(reason) {
    const sessions = typeof ctx.sessions?.list === "function" ? ctx.sessions.list() : [];
    for (const session of sessions) {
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

  return {
    name,
    /** Turns still waiting for the cloud; a status line uses this. */
    pending: () => outbox.pending(),
    /** Ship everything now (a "sync" button, or a test). */
    flush: () => outbox.flushAll(),
    /** Pull now, for one session or all of them. */
    pull: async (session) => (session === undefined ? pullAll("manual") : importInto(session)),
  };
}

export { apply, inject, name };
