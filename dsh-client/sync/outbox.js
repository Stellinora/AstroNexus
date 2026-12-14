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
 * @param options.log - optional `(message, error) => void`, called when a flush fails. Without it a
 *   failed upload is silent by design (the turn is safely queued), which makes a misconfigured
 *   URL look like "nothing to do".
 */
export function createOutbox(options) {
  const client = options.client;
  if (typeof client?.append !== "function") throw new Error("outbox needs a sync client");
  const log = typeof options.log === "function" ? options.log : undefined;
  const storage = options.storage;
  if (typeof storage?.read !== "function" || typeof storage?.write !== "function") {
    throw new Error("outbox needs storage with read() and write()");
  }

  /**
   * Serialise every mutation.
   *
   * Two turns can arrive while the previous flush is still in flight; without this queue both
   * would read the same state and the later write would erase the earlier turn. Everything that
   * touches storage runs through here, in order.
   */
  let chain = Promise.resolve();
  function serialised(task) {
    const next = chain.then(task, task);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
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
    push(turn) {
      return serialised(async () => {
        const queues = await load();
      const queue = queues.get(turn.sessionId) ?? [];
      // 同一 turnId 已经在队列里（重试路径）就不再加一份。
      if (!queue.some((queued) => queued.turnId === turn.turnId)) queue.push(turn);
      queue.sort((left, right) => left.seq - right.seq);
      queues.set(turn.sessionId, queue);
      await save(queues);
        // A failed flush is not a failed write: the turn is safely queued, so report "not
        // shipped yet" instead of throwing at the caller that produced the conversation.
        try {
          return await flushSessionNow(turn.sessionId);
        } catch (error) {
          // 留在队列里是对的，但必须让人知道为什么没发出去（配置错、DNS、TLS、token 都能到这儿）。
          log?.("flush failed", error);
          return false;
        }
      });
    },

    /** Try to ship everything queued for one session. */
    flushSession(sessionId) {
      return serialised(() => flushSessionNow(sessionId));
    },

    /** Try to ship everything queued, session by session; one failure does not stop the rest. */
    flushAll() {
      return serialised(async () => {
        const queues = await load();
        const failed = [];
        for (const sessionId of queues.keys()) {
          try {
            await flushSessionNow(sessionId);
          } catch {
            failed.push(sessionId);
          }
        }
        return { failed };
      });
    },

    /** What is still waiting, for a status line in the UI. */
    async pending() {
      const queues = await load();
      let count = 0;
      for (const turns of queues.values()) count += turns.length;
      return count;
    },
  };

  /** The body of one flush; callers go through `serialised`. */
  async function flushSessionNow(sessionId) {
    const queues = await load();
    const queue = queues.get(sessionId) ?? [];
    if (queue.length === 0) return true;
    const result = await client.append(sessionId, queue, options.title === undefined ? {} : { title: options.title });
    // The cloud answers with turn ids (accepted) and the ones it already had (duplicates);
    // both mean "this turn is stored", so both leave the queue.
    const stored = new Set([...(result.accepted ?? []), ...(result.duplicates ?? [])]);
    const remaining = queue.filter((turn) => !stored.has(turn.turnId));
    queues.set(sessionId, remaining);
    await save(queues);
    return remaining.length === 0;
  }
}
