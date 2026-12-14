/**
 * Turning a chat record into what a backend agent receives.
 *
 * Same rules as the cloud copy (`core/packages/domain/session/context.ts`), re-implemented in plain
 * JavaScript because the client package must install into any profile without the server package.
 * Keep the two in step: they render the same conversation to the same agent.
 *
 * @module @astronexus/dsh-client/chat-bridge/context
 */

const DEFAULT_MAX_CHARS = 24_000;
const DEFAULT_PER_TURN_CHARS = 4_000;

const LABEL = { user: "用户", assistant: "助手", tool: "工具结果" };

/**
 * Render the conversation for a stateless agent.
 *
 * @param turns - turns oldest first.
 * @param options.maxChars - total budget; defaults to 24000.
 * @param options.perTurnChars - per-turn cap; defaults to 4000.
 * @returns `{text, kept, dropped, truncated}`.
 */
export function buildAgentInput(turns, options = {}) {
  const maxChars = Math.max(200, Number(options.maxChars ?? DEFAULT_MAX_CHARS));
  const perTurnChars = Math.max(80, Number(options.perTurnChars ?? DEFAULT_PER_TURN_CHARS));

  let truncated = false;
  const rendered = [];
  for (const turn of turns) {
    const body = textOf(turn);
    if (body === "") continue;
    let line = `${LABEL[turn.role] ?? "记录"}：${body}`;
    if (line.length > perTurnChars) {
      line = `${line.slice(0, perTurnChars)}…（已截断，原文 ${line.length} 字）`;
      truncated = true;
    }
    rendered.push(line);
  }

  // 从最近往回装，超预算就丢最老的：一段对话的"现在"比"很久以前"重要。
  const kept = [];
  let size = 0;
  for (let index = rendered.length - 1; index >= 0; index -= 1) {
    const line = rendered[index];
    if (size + line.length + 1 > maxChars && kept.length > 0) break;
    kept.push(line);
    size += line.length + 1;
  }
  kept.reverse();
  const dropped = rendered.length - kept.length;
  const prefix = dropped > 0 ? `（这是之前对话的最近 ${kept.length} 轮，更早的 ${dropped} 轮已省略）\n\n` : "";
  return { text: prefix + kept.join("\n"), kept: kept.length, dropped, truncated };
}

/** Pull the readable text out of a stored turn, whatever shape the event had. */
export function textOf(turn) {
  const data = turn?.content;
  if (typeof data === "string") return data.trim();
  if (data === null || typeof data !== "object") return "";
  const message = isRecord(data.message) ? data.message : data;
  const content = message.content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === "string") parts.push(block);
      else if (isRecord(block) && typeof block.text === "string") parts.push(block.text);
    }
    if (parts.length > 0) return parts.join("\n").trim();
  }
  try {
    return JSON.stringify(data).slice(0, 2_000);
  } catch {
    return "";
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
