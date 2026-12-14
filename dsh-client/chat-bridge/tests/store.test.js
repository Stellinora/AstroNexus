import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createFileStore } from "../store.js";

function store() {
  return createFileStore({ root: mkdtempSync(join(tmpdir(), "chats-")), now: () => 1_000 });
}

test("append then pull returns the conversation in order", () => {
  const s = store();
  s.append("c1", [
    { turnId: "a:1", seq: 1, at: 1, role: "user", content: { content: [{ type: "text", text: "你好" }] } },
    { turnId: "a:2", seq: 2, at: 2, role: "assistant", content: { message: { role: "assistant", content: [{ type: "text", text: "你好呀" }] } } },
  ]);
  const page = s.pull("c1", { sinceCursor: 0 });
  assert.deepEqual(page.turns.map((t) => t.role), ["user", "assistant"]);
  assert.equal(page.turns[0].text, undefined, "存储层不解释内容，只保存");
  assert.equal(page.head.lastSeq, 2);
  assert.equal(page.head.cursor, 2);
});

test("a cursor returns only what is new", () => {
  const s = store();
  s.append("c1", [{ turnId: "a:1", seq: 1, at: 1, role: "user", content: {} }]);
  s.append("c1", [{ turnId: "a:2", seq: 2, at: 2, role: "assistant", content: {} }]);
  const delta = s.pull("c1", { sinceCursor: 1 });
  assert.deepEqual(delta.turns.map((t) => t.turnId), ["a:2"]);
});

test("a conversation nobody wrote is empty, not an error", () => {
  const s = store();
  assert.deepEqual(s.pull("never").turns, []);
  assert.equal(s.head("never"), undefined);
});
