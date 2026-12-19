import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAgentInput } from "../../../core/packages/domain/session/context.ts";
import { SqliteSessionStore } from "../../../core/packages/domain/session/store.ts";
import { createTurnRunner } from "../index.js";

/** A backend agent as a tiny node program: echoes stdin, or exits with a code. */
function fakeAgent(script) {
  return { command: process.execPath, args: ["-e", script] };
}

const ECHO = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log('收到：'+s.trim().split('\\n').pop())})`;
const FAIL = `process.stdin.resume();process.stdin.on('end',()=>{console.error('boom');process.exit(3)})`;

function store() {
  return new SqliteSessionStore(":memory:", { now: () => 1_000 });
}

test("one turn writes the user message, calls the agent, writes the answer", async () => {
  const db = store();
  try {
    const runner = createTurnRunner({
      store: db,
      buildInput: buildAgentInput,
      device: "example-pc",
      agent: fakeAgent(ECHO),
    });
    const result = await runner.runTurn({ sessionId: "c1", message: "帮我看看端口" });
    assert.equal(result.answer, "收到：用户：帮我看看端口");

    const turns = db.pull("c1").turns;
    assert.deepEqual(turns.map((t) => t.role), ["user", "assistant"]);
    assert.equal(turns[0].turnId, "example-pc:1");
    assert.equal(turns[1].turnId, "example-pc:2");
    // 答案里带着产出它的命令，事后能解释"这句话是谁说的"
    assert.equal(turns[1].content.agent.command, process.execPath);
  } finally {
    db.close();
  }
});

test("the agent receives the whole conversation, not just the new message", async () => {
  const db = store();
  try {
    const runner = createTurnRunner({ store: db, buildInput: buildAgentInput, device: "example-pc", agent: fakeAgent(ECHO) });
    await runner.runTurn({ sessionId: "c1", message: "第一句" });
    const second = await runner.runTurn({ sessionId: "c1", message: "第二句" });
    // 第二轮喂进去的文本里，上一轮的问答都在
    assert.match(second.input.text, /第一句/);
    assert.match(second.input.text, /收到：/);
  } finally {
    db.close();
  }
});

test("a failing agent leaves the user message recorded and reports why", async () => {
  const db = store();
  try {
    const runner = createTurnRunner({ store: db, buildInput: buildAgentInput, device: "example-pc", agent: fakeAgent(FAIL) });
    await assert.rejects(() => runner.runTurn({ sessionId: "c1", message: "会失败" }), /exited with 3: boom/);
    // 用户那句话不能丢：重试的时候只需要重跑 agent
    const turns = db.pull("c1").turns;
    assert.deepEqual(turns.map((t) => t.role), ["user"]);
  } finally {
    db.close();
  }
});

test("an agent that never finishes is killed by the timeout", async () => {
  const db = store();
  try {
    const runner = createTurnRunner({
      store: db,
      buildInput: buildAgentInput,
      device: "example-pc",
      // 真的不退出：stdin 结束也不退，靠定时器活着
        agent: { command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], timeoutMs: 150 },
    });
    await assert.rejects(() => runner.runTurn({ sessionId: "c1", message: "卡住" }), /timed out/);
  } finally {
    db.close();
  }
});
