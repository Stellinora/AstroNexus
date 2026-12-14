/**
 * One chat turn: take the person's message, let a backend agent answer, record both.
 *
 * This is the seam the split needs. The **chat** is durable and follows the person; the **agent**
 * is a stateless worker — it is handed the conversation so far and answers once. Nothing about the
 * agent's own runtime is persisted here, which is what makes Codex, Claude Code or anything else
 * interchangeable behind this function.
 *
 * The agent is a command: its stdin gets the rendered conversation, its stdout is the answer. That
 * is deliberately the dumbest possible contract, because every mature agent already speaks some
 * version of it, and it keeps the adapter out of the business of understanding agent internals.
 *
 * @module @astronexus/dsh-client/chat-bridge
 */
import { spawn } from "node:child_process";

/** Default cap on the answer kept from the agent, so a runaway process cannot bloat the log. */
const DEFAULT_MAX_ANSWER_CHARS = 200_000;

/**
 * Build a turn runner bound to one chat store.
 *
 * @param options.store - the session store (`pull` + `append`).
 * @param options.agent - `{ command, args?, cwd?, env?, timeoutMs? }`: the backend agent.
 * @param options.device - this machine's id, used to name turns.
 * @param options.buildInput - `buildAgentInput` injected for testability.
 * @param options.now - clock injection.
 * @returns `{ runTurn }`.
 */
export function createTurnRunner(options) {
  const store = options.store;
  if (typeof store?.pull !== "function" || typeof store?.append !== "function") {
    throw new Error("turn runner needs a session store with pull() and append()");
  }
  const agent = options.agent;
  if (typeof agent?.command !== "string" || agent.command === "") {
    throw new Error("turn runner needs agent.command");
  }
  const buildInput = options.buildInput;
  if (typeof buildInput !== "function") throw new Error("turn runner needs buildInput");
  const device = String(options.device ?? "local");
  const now = options.now ?? (() => Date.now());
  const timeoutMs = Number(agent.timeoutMs ?? 10 * 60 * 1000);

  /**
   * Run one turn.
   *
   * The user message is recorded **before** the agent runs: if the process dies mid-answer, the
   * message the person typed is still in the chat, and the turn can be retried without losing it.
   *
   * @param input.sessionId - which conversation.
   * @param input.message - what the person said.
   * @returns the agent's answer and the turns written.
   */
  async function runTurn(input) {
    const sessionId = String(input.sessionId ?? "");
    if (sessionId === "") throw new Error("runTurn needs sessionId");
    const message = String(input.message ?? "").trim();
    if (message === "") throw new Error("runTurn needs a message");

    const before = store.pull(sessionId, { sinceCursor: 0, limit: 100_000 });
    const nextSeq = (before.head?.lastSeq ?? 0) + 1;
    store.append(
      sessionId,
      [{ sessionId, turnId: `${device}:${nextSeq}`, seq: nextSeq, at: now(), role: "user", content: userContent(message), context: { device } }],
      { title: input.title },
    );

    const after = store.pull(sessionId, { sinceCursor: 0, limit: 100_000 });
    const rendered = buildInput(after.turns, input.budget ?? {});
    const answer = await invoke(rendered.text, input);

    const answerSeq = (store.head(sessionId)?.lastSeq ?? nextSeq) + 1;
    store.append(sessionId, [
      {
        sessionId,
        turnId: `${device}:${answerSeq}`,
        seq: answerSeq,
        at: now(),
        role: "assistant",
        content: assistantContent(answer, agent),
        context: { device },
      },
    ]);
    return { answer, seq: answerSeq, input: rendered };
  }

  /** Write stdin, collect stdout, fail on a non-zero exit or a timeout. */
  function invoke(text, input) {
    return new Promise((resolve, reject) => {
      const child = spawn(agent.command, agent.args ?? [], {
        cwd: input.cwd ?? agent.cwd ?? process.cwd(),
        env: { ...process.env, ...(agent.env ?? {}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const chunks = [];
      let size = 0;
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`agent timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      child.stdout.on("data", (chunk) => {
        if (size >= DEFAULT_MAX_ANSWER_CHARS) return;
        chunks.push(chunk);
        size += chunk.length;
      });
      child.stderr.on("data", (chunk) => {
        // 只留最后一小段，用来解释失败原因，不占记录体积
        stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`agent exited with ${code}${stderr === "" ? "" : `: ${stderr.trim().slice(0, 500)}`}`));
          return;
        }
        resolve(Buffer.concat(chunks).toString("utf8").trim());
      });
      child.stdin.end(text);
    });
  }

  return { runTurn };
}

/** A user turn in the shape the store and the renderer both understand. */
function userContent(message) {
  return { content: [{ type: "text", text: message }], source: { kind: "user" }, role: "user" };
}

/** An assistant turn; the command that produced it is kept for the record. */
function assistantContent(text, agent) {
  return {
    message: { role: "assistant", content: [{ type: "text", text }] },
    agent: { command: agent.command, args: agent.args ?? [] },
  };
}
