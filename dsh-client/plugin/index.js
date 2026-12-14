/**
 * The local agent's uplink: every turn this machine produces goes into the outbox, and the outbox
 * ships it to the cloud whenever the link is up.
 *
 * Why a plugin and not a wrapper around the agent: a turn is only known to be a turn *after* the
 * session log accepted it. Subscribing to `session/event` means the record we upload is the same
 * record the agent itself committed — no re-parsing, no double bookkeeping, and no way for the
 * cloud copy to drift from the local one.
 *
 * What travels is the event, not a re-rendered summary: `{seq, at, role, content}` where `seq` is
 * the session log's own sequence number. That is what makes the upload idempotent — a retry
 * resends the same `seq` and the cloud drops it as a duplicate.
 *
 * Compaction (`surfaceOp: replace`) is deliberately not uploaded yet: it rewrites history rather
 * than appending to it, and the cloud log is append-only. Recorded as a known gap in
 * `docs/30-会话与权限模型.md`.
 *
 * @module @astronexus/dsh-client/plugin
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { createSyncClient } from "../sync/client.js";
import { createOutbox } from "../sync/outbox.js";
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
 * @param config - `{ sync: { url, token }, device, workspaceAlias, statePath, debug }`.
 */
function apply(ctx, config = {}) {
  const sync = config.sync ?? {};
  const debug = config.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-client-sync]", ...args);
  };

  const statePath = String(
    config.statePath ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "astronexus", "outbox.json"),
  );
  const client = createSyncClient({
    url: String(sync.url ?? ""),
    token: String(sync.token ?? ""),
    // 允许替换 fetch：测试用假实现，部署时若要走自定义解析也可以从这里注入。
    ...(typeof sync.fetchImpl === "function" ? { fetchImpl: sync.fetchImpl } : {}),
  });
  const outbox = createOutbox({ client, storage: fileStorage(statePath) });
  const device = typeof config.device === "string" && config.device !== "" ? config.device : undefined;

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

  // 启动先补发一次，之后按固定间隔重试；失败不会打断对话。
  ctx.effect(() => {
    void drain("startup");
    const timer = setInterval(() => void drain("tick"), Number(config.flushIntervalMs ?? 30_000));
    timer.unref?.();
    return () => clearInterval(timer);
  });

  ctx.on("session/event", (session, event) => {
    const role = TURN_TYPES.get(event?.type);
    if (role === undefined) return;
    // 压缩/替换会改写历史，云端是只追加的，这一轮先不上行。
    const op = event?.surfaceOp;
    if (op !== undefined && op?.op !== "append") {
      log(`skip ${event.type} at seq ${event.seq}: surfaceOp ${String(op?.op)}`);
      return;
    }
    const sessionId = String(session?.id ?? "");
    if (sessionId === "") return;
    const turn = {
      sessionId,
      seq: Number(event.seq),
      at: Number(event.time ?? Date.now()),
      role,
      content: event.data ?? null,
      context: {
        ...(device === undefined ? {} : { device }),
        ...(typeof config.workspaceAlias === "string" && config.workspaceAlias !== ""
          ? { workspaceAlias: config.workspaceAlias }
          : {}),
      },
    };
    if (!Number.isSafeInteger(turn.seq) || turn.seq < 1) {
      log("skip event without a usable seq", event?.type);
      return;
    }
    // 不 await：上行失败只意味着留在 outbox 里，对话不能因此卡住。
    void outbox.push(turn).then((shipped) => {
      if (!shipped) log(`queued ${sessionId}#${turn.seq} (${role})`);
    });
  });

  return {
    name,
    /** Turns still waiting for the cloud; a status line uses this. */
    pending: () => outbox.pending(),
    /** Ship everything now (a "sync" button, or a test). */
    flush: () => outbox.flushAll(),
  };
}

export { apply, inject, name };
