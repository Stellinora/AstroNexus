/**
 * Turning a chat record into what a backend agent receives.
 *
 * The split this project settled on: the **chat** is the durable thing (it follows the person
 * across machines), and the **agent** is a stateless worker on whichever machine is doing the
 * work. A stateless agent needs exactly one input per turn: the conversation so far, rendered as
 * text, plus what was just said.
 *
 * Budgeting matters here. A long conversation cannot be handed over whole — it would cost more
 * than the work itself. So the rendering keeps the **most recent** turns, marks how many older
 * ones were dropped, and shortens any single surprisingly long turn.
 *
 * @module @astronexus/dsh-domain/session/context
 */
import type { StoredTurn, TurnRole } from "./store.ts";

/** The rendered input for one agent invocation. */
export interface AgentInput {
  /** The transcript, oldest first, ending with the latest user message. */
  readonly text: string;
  /** How many turns made it into `text`. */
  readonly kept: number;
  /** How many older turns were dropped to fit the budget. */
  readonly dropped: number;
  /** Whether any single turn was shortened. */
  readonly truncated: boolean;
}

/** How much text one invocation carries by default. */
const DEFAULT_MAX_CHARS = 24_000;

/** How much of one turn is kept when it is unusually long (a giant tool result, say). */
const DEFAULT_PER_TURN_CHARS = 4_000;

/** Chinese labels, because the transcript is what a human would read if they had to. */
const LABEL: Record<TurnRole, string> = {
  user: "用户",
  assistant: "助手",
  tool: "工具结果",
};

/**
 * Render the conversation for a stateless agent.
 *
 * @param turns - the session's turns, oldest first (as `pull` returns them).
 * @param options.maxChars - total budget; defaults to 24000.
 * @param options.perTurnChars - per-turn cap; defaults to 4000.
 * @returns the transcript plus what was kept, dropped and truncated.
 */
export function buildAgentInput(
  turns: readonly StoredTurn[],
  options: { readonly maxChars?: number; readonly perTurnChars?: number } = {},
): AgentInput {
  const maxChars = Math.max(200, Number(options.maxChars ?? DEFAULT_MAX_CHARS));
  const perTurnChars = Math.max(80, Number(options.perTurnChars ?? DEFAULT_PER_TURN_CHARS));

  let truncated = false;
  const rendered: string[] = [];
  for (const turn of turns) {
    const body = textOf(turn);
    if (body === "") continue;
    let line = `${LABEL[turn.role]}：${body}`;
    if (line.length > perTurnChars) {
      line = `${line.slice(0, perTurnChars)}…（已截断，原文 ${line.length} 字）`;
      truncated = true;
    }
    rendered.push(line);
  }

  // 从最近往回装，超预算就丢最老的：一段对话的"现在"比"很久以前"重要。
  const kept: string[] = [];
  let size = 0;
  for (let index = rendered.length - 1; index >= 0; index -= 1) {
    const line = rendered[index] as string;
    // +1 for the newline that joins them
    if (size + line.length + 1 > maxChars && kept.length > 0) break;
    kept.push(line);
    size += line.length + 1;
  }
  kept.reverse();
  const dropped = rendered.length - kept.length;
  const prefix =
    dropped > 0 ? `（这是之前对话的最近 ${kept.length} 轮，更早的 ${dropped} 轮已省略）\n\n` : "";
  return { text: prefix + kept.join("\n"), kept: kept.length, dropped, truncated };
}

/** Pull the readable text out of a stored turn, whatever shape the event had. */
function textOf(turn: StoredTurn): string {
  const data = turn.content;
  if (typeof data === "string") return data.trim();
  if (data === null || typeof data !== "object") return "";
  const record = data as Record<string, unknown>;

  // user/message carries the message itself; assistant/message wraps it.
  const message = isRecord(record.message) ? record.message : record;
  const content = message.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === "string") parts.push(block);
      else if (isRecord(block) && typeof block.text === "string") parts.push(block.text);
      else if (isRecord(block) && block.type === "tool-result" && typeof block.content === "string") {
        parts.push(block.content);
      }
    }
    if (parts.length > 0) return parts.join("\n").trim();
  }
  // A tool result may be plain JSON; keep it short and readable rather than absent.
  try {
    return JSON.stringify(record).slice(0, 2_000);
  } catch {
    return "";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
