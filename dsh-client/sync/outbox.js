/**
 * The outbox: turns produced here, waiting to reach the cloud.
 *
 * The conversation must not stop because the network is down, so writing a turn locally and
 * shipping it are separate steps. The outbox holds the unsent turns and flushes them in order;
 * because the server dedupes by `(sessionId, seq)`, a flush that succeeds but loses its response
 * costs nothing when it is retried.
 *
 * Ordering rule: within a session, turns are sent in `seq` order. Across sessions the order does
 * not matter, so a stuck session never blocks another one.
 *
 * @module @astronexus/dsh-client/sync/outbox
 */

/**
 * A durable-ish outbox over an injectable storage area.
 *
 * @param options.client - the sync client (append).
 * @param options.storage - `{ read(): Promise<state>, write(state): Promise<void> }`; a JSON file
 *   in production, an in-memory object in tests.
 * @param options.title - optional session title, sent with the first flush.
 */
export function createOutbox(options) {
  const client = options.client;
  if (typeof client?.append !== "function") throw new Error("outbox needs a sync client");
  const storage = options.storage;
  if (typeof storage?.read !== "function" || typeof storage?.write !== "function") {
    throw new Error("outbox needs storage with read() and write()");
  }

  /** sessionId → turns not yet acknowledged, ascending by seq. */
  async function load() {
    const state = await storage.read();
    const queues = new Map();
    for (const [sessionId, turns] of Object.entries(state?.sessions ?? {})) {
      if (Array.isArray(turns) && turns.length > 0) queues.set(sessionId, [...turns]);
    }
    return queues;
  }

  async function save(queues) {
    const sessions = {};
    for (const [sessionId, turns] of queues) if (turns.length > 0) sessions[sessionId] = turns;
    await storage.write({ sessions });
  }

  return {
    /**
     * Queue one turn and try to ship it. The turn is only dropped after the cloud acknowledged it,
     * so a failed flush leaves it for the next attempt.
     * @param turn - `{sessionId, seq, at, role, content, context?}`.
     * @returns whether the turn reached the cloud on this attempt.
     */
    async push(turn) {
      const queues = await load();
      const queue = queues.get(turn.sessionId) ?? [];
      // 同一 seq 已经在队列里（重试路径）就不再加一份。
      if (!queue.some((queued) => queued.seq === turn.seq)) queue.push(turn);
      queue.sort((left, right) => left.seq - right.seq);
      queues.set(turn.sessionId, queue);
      await save(queues);
      // A failed flush is not a failed write: the turn is safely queued, so report "not shipped
      // yet" instead of throwing at the caller that produced the conversation.
      try {
        return await flushSession(turn.sessionId);
      } catch {
        return false;
      }
    },

    /** Try to ship everything queued for one session. */
    flushSession,

    /** Try to ship everything queued, session by session; one failure does not stop the rest. */
    async flushAll() {
      const queues = await load();
      const failed = [];
      for (const sessionId of queues.keys()) {
        try {
          await flushSession(sessionId);
        } catch {
          failed.push(sessionId);
        }
      }
      return { failed };
    },

    /** What is still waiting, for a status line in the UI. */
    async pending() {
      const queues = await load();
      let count = 0;
      for (const turns of queues.values()) count += turns.length;
      return count;
    },
  };

  async function flushSession(sessionId) {
    const queues = await load();
    const queue = queues.get(sessionId) ?? [];
    if (queue.length === 0) return true;
    const result = await client.append(sessionId, queue, options.title === undefined ? {} : { title: options.title });
    const accepted = new Set([...(result.accepted ?? []), ...(result.duplicates ?? [])]);
    const remaining = queue.filter((turn) => !accepted.has(turn.seq));
    queues.set(sessionId, remaining);
    await save(queues);
    return remaining.length === 0;
  }
}
