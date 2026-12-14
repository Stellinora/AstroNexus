/**
 * The local side of the session log: append what this machine produced, pull what another machine
 * produced. One connection, one device token — the same one the task channel uses.
 *
 * Two rules make this safe over an unreliable link:
 *
 *   - **every call is retried**, because a dropped response is indistinguishable from a dropped
 *     request, and the server dedupes by `(sessionId, seq)`;
 *   - **the client never invents a new seq for a turn it already sent**, so a retry can only
 *     duplicate, never reorder.
 *
 * @module @astronexus/dsh-client/sync/client
 */

/** How many times one call is retried before the caller sees the failure. */
const DEFAULT_ATTEMPTS = 4;

/**
 * Build a client bound to one cloud endpoint.
 *
 * @param options.url - the sync base, e.g. `https://cloud/_astronexus/sync`.
 * @param options.token - device token, mapped to an agentId on the cloud.
 * @param options.fetchImpl - injectable fetch, for tests.
 * @param options.attempts - retry budget per call.
 * @param options.baseDelayMs - first backoff step; doubles up to 10s.
 * @returns the client.
 */
export function createSyncClient(options) {
  const base = String(options.url ?? "").replace(/\/+$/, "");
  if (base === "") throw new Error("sync client needs a url");
  const token = String(options.token ?? "");
  if (token === "") throw new Error("sync client needs a device token");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("no fetch implementation available");
  const attempts = Math.max(1, Number(options.attempts ?? DEFAULT_ATTEMPTS));
  const baseDelayMs = Math.max(10, Number(options.baseDelayMs ?? 500));

  async function call(method, body) {
    let delay = baseDelayMs;
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetchImpl(`${base}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body ?? {}),
        });
        const payload = await response.json().catch(() => ({}));
        // 4xx is a configuration or data problem: retrying it would only repeat the mistake.
        if (response.status >= 400 && response.status < 500) {
          throw new Error(`${method} rejected: HTTP ${response.status} ${payload?.error?.message ?? ""}`.trim());
        }
        if (!response.ok) throw new Error(`${method} failed: HTTP ${response.status}`);
        if (payload.ok !== true) throw new Error(`${method} failed: ${payload?.error?.message ?? "unknown"}`);
        return payload.result ?? {};
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (/rejected: HTTP 4\d\d/.test(message) || attempt === attempts) break;
        await sleep(delay);
        delay = Math.min(delay * 2, 10_000);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  return {
    /**
     * Append turns. Re-sending the same turns is expected and harmless: the answer reports them
     * under `duplicates`.
     * @param sessionId - which conversation.
     * @param turns - turns produced locally, each with its own monotonic `seq`.
     * @param options.title - set on first append only.
     */
    append: (sessionId, turns, options_ = {}) =>
      call("append", {
        sessionId,
        turns,
        ...(options_.title === undefined ? {} : { title: options_.title }),
      }),

    /**
     * Pull turns another machine appended, starting after a cursor.
     * @param sessionId - which conversation.
     * @param options.sinceSeq - last seq already held locally.
     */
    pull: (sessionId, options_ = {}) =>
      call("pull", {
        sessionId,
        ...(options_.sinceCursor === undefined ? {} : { sinceCursor: options_.sinceCursor }),
        ...(options_.limit === undefined ? {} : { limit: options_.limit }),
      }),

    /** Sessions the cloud holds, most recent first. */
    list: (options_ = {}) => call("list", options_.limit === undefined ? {} : { limit: options_.limit }),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
