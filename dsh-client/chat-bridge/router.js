/**
 * The local half of the chat shell: what a UI calls when the person sends a message.
 *
 * It is deliberately plain — `{method, body}` in, `{status, body}` out — so the HTTP layer is a
 * ten-line wrapper and the logic is testable without a socket. The UI never talks to the agent
 * directly: it asks here, and this decides what the agent sees.
 *
 * Two methods:
 *   - `history` — the conversation so far, for rendering;
 *   - `send`    — one turn: record, run the agent, record the answer.
 *
 * @module @astronexus/dsh-client/chat-bridge/router
 */

/**
 * @param options.store - the session store (`pull`/`append`/`head`).
 * @param options.runner - `createTurnRunner(...)`.
 * @param options.buildInput - `buildAgentInput`.
 * @param options.sessionId - default conversation when the caller names none.
 * @returns `{ handle }` where `handle(method, body)` resolves to `{status, body}`.
 */
export function createChatRouter(options) {
  const store = options.store;
  const runner = options.runner;
  const defaultSession = String(options.sessionId ?? "main");

  /** @param method - `history` or `send`. @param body - already-parsed JSON. */
  async function handle(method, body = {}) {
    const sessionId = String(body?.sessionId ?? defaultSession);
    if (method === "history") {
      const page = store.pull(sessionId, { sinceCursor: Number(body?.sinceCursor ?? 0), limit: Number(body?.limit ?? 500) });
      return {
        status: 200,
        body: {
          ok: true,
          sessionId,
          cursor: page.head?.cursor ?? 0,
          turns: page.turns.map((turn) => ({ role: turn.role, turnId: turn.turnId, at: turn.at, text: textOf(turn) })),
        },
      };
    }
    if (method === "send") {
      const message = String(body?.message ?? "").trim();
      if (message === "") return { status: 400, body: { ok: false, error: { message: "message is required" } } };
      const result = await runner.runTurn({ sessionId, message });
      return { status: 200, body: { ok: true, sessionId, answer: result.answer, seq: result.seq } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown method" } } };
  }

  return { handle };
}

/**
 * One stored turn's readable text, for the UI. Re-exported from the renderer so there is exactly
 * one definition of "what a turn says".
 * @param turn - a stored turn.
 * @returns the text it carries, or an empty string.
 */
export function textOf(turn) {
  const data = turn?.content;
  if (data === null || typeof data !== "object") return typeof data === "string" ? data : "";
  const message = data.message && typeof data.message === "object" ? data.message : data;
  const content = message.content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (typeof block === "string") parts.push(block);
    else if (block && typeof block === "object" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n").trim();
}
