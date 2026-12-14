import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAgentInput } from "../session/context.ts";

let seq = 0;
function turn(role: "user" | "assistant" | "tool", text: string) {
  seq += 1;
  const content =
    role === "assistant"
      ? { message: { role, content: [{ type: "text", text }] } }
      : role === "user"
        ? { role, content: [{ type: "text", text }], source: { kind: "user" } }
        : { content: [{ type: "text", text }] };
  return { sessionId: "s1", turnId: `wsl:${seq}`, cursor: seq, seq, at: seq, role, content, context: null };
}

test("renders the conversation oldest first, with role labels", () => {
  const input = buildAgentInput([turn("user", "你好"), turn("assistant", "你好，有什么可以帮你")]);
  assert.equal(input.text, "用户：你好\n助手：你好，有什么可以帮你");
  assert.equal(input.kept, 2);
  assert.equal(input.dropped, 0);
});

test("keeps the newest turns when the budget is tight, and says what it dropped", () => {
  const turns = [
    turn("user", "第一句".repeat(50)),
    turn("assistant", "第二句".repeat(50)),
    turn("user", "最近这一句"),
  ];
  const input = buildAgentInput(turns, { maxChars: 300 });
  assert.match(input.text, /最近这一句/);
  assert.doesNotMatch(input.text, /第一句/);
  assert.ok(input.dropped > 0);
  assert.match(input.text, /更早的 \d+ 轮已省略/);
});

test("an unusually long turn is shortened and marked", () => {
  const input = buildAgentInput([turn("tool", "输出".repeat(5_000))], { perTurnChars: 200 });
  assert.equal(input.truncated, true);
  assert.ok(input.text.length < 400);
  assert.match(input.text, /已截断/);
});

test("an assistant turn is read through its message wrapper", () => {
  const input = buildAgentInput([turn("assistant", "包在 message 里的回答")]);
  assert.match(input.text, /助手：包在 message 里的回答/);
});

test("empty or unreadable turns are skipped instead of rendering a blank line", () => {
  const input = buildAgentInput([
    { sessionId: "s1", turnId: "wsl:1", cursor: 1, seq: 1, at: 1, role: "tool", content: null, context: null },
    turn("user", "真正的内容"),
  ]);
  assert.equal(input.kept, 1);
  assert.equal(input.text, "用户：真正的内容");
});
