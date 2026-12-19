import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAgentInput } from "../../../core/packages/domain/session/context.ts";
import { SqliteSessionStore } from "../../../core/packages/domain/session/store.ts";
import { createTurnRunner } from "../index.js";
import { createChatRouter } from "../router.js";

/** A backend agent: echoes the last line of its input, labelled. */
const ANSWER =
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log('答：'+s.trim().split('\\n').pop())})";

function setup() {
  const store = new SqliteSessionStore(":memory:", { now: () => 1_000 });
  const runner = createTurnRunner({
    store,
    buildInput: buildAgentInput,
    device: "example-pc",
    agent: { command: process.execPath, args: ["-e", ANSWER] },
  });
  const router = createChatRouter({ store, runner, sessionId: "c1" });
  return { store, router };
}

test("send records the turn and returns the answer", async () => {
  const { store, router } = setup();
  try {
    const response = await router.handle("send", { message: "你好" });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.match(response.body.answer, /答：用户：你好/);
    assert.equal(store.pull("c1").turns.length, 2);
  } finally {
    store.close();
  }
});

test("history renders turns for the UI, with a cursor to resume from", async () => {
  const { store, router } = setup();
  try {
    await router.handle("send", { message: "第一句" });
    const history = await router.handle("history", {});
    assert.equal(history.body.turns.length, 2);
    assert.deepEqual(history.body.turns.map((t) => t.role), ["user", "assistant"]);
    assert.equal(history.body.turns[0].text, "第一句");
    assert.ok(history.body.cursor > 0);

    // 只要游标之后的部分：界面增量刷新用得上
    const delta = await router.handle("history", { sinceCursor: history.body.cursor });
    assert.deepEqual(delta.body.turns, []);
  } finally {
    store.close();
  }
});

test("an empty message is refused instead of being sent to the agent", async () => {
  const { store, router } = setup();
  try {
    const response = await router.handle("send", { message: "  " });
    assert.equal(response.status, 400);
    assert.equal(store.pull("c1").turns.length, 0);
  } finally {
    store.close();
  }
});

test("an unknown method is a 404, not a crash", async () => {
  const { store, router } = setup();
  try {
    const response = await router.handle("nope", {});
    assert.equal(response.status, 404);
  } finally {
    store.close();
  }
});
