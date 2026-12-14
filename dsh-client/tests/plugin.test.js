import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply } from "../plugin/index.js";

/** A context stand-in with just what the plugin uses: `on`, `effect`. */
function harness({ fetchImpl, statePath, config = {} } = {}) {
  const listeners = [];
  const disposers = [];
  const ctx = {
    on(event, handler) {
      if (event === "session/event") listeners.push(handler);
      return () => {};
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
  };
  const handle = apply(ctx, {
    device: "examplePc",
    workspaceAlias: "api",
    statePath,
    flushIntervalMs: 60_000,
    ...config,
    sync: {
      url: "https://cloud/_astronexus/sync",
      token: "dev-token",
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
      ...(config.sync ?? {}),
    },
  });
  const emit = (session, event) => {
    for (const listener of listeners) listener(session, event);
  };
  const close = () => {
    for (const disposer of disposers.reverse()) disposer();
  };
  return { handle, emit, close };
}

/** Fetch stand-in: records bodies, answers success. */
function fakeFetch() {
  const bodies = [];
  const impl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        result: { accepted: body.turns.map((t) => t.seq), duplicates: [], head: { lastSeq: body.turns.at(-1).seq } },
      }),
    };
  };
  impl.bodies = bodies;
  return impl;
}

async function statePath() {
  const dir = await mkdtemp(join(tmpdir(), "astronexus-outbox-"));
  return join(dir, "outbox.json");
}

const session = { id: "s-1" };

test("user and assistant turns are uploaded with the log's own seq", async () => {
  const fetchImpl = fakeFetch();
  const path = await statePath();
  const h = harness({ fetchImpl, statePath: path });
  try {
    h.emit(session, { type: "user/message", seq: 3, time: 111, data: { role: "user", content: [{ type: "text", text: "hi" }] }, surfaceOp: { op: "append" } });
    h.emit(session, { type: "assistant/message", seq: 4, time: 222, data: { message: { role: "assistant", content: [{ type: "text", text: "hello" }] } }, surfaceOp: { op: "append" } });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(fetchImpl.bodies.length >= 1, true);
    const turns = fetchImpl.bodies.flatMap((body) => body.turns);
    assert.deepEqual(turns.map((t) => [t.seq, t.role]), [[3, "user"], [4, "assistant"]]);
    assert.equal(turns[0].at, 111);
    // 设备与工作区别名随轮次一起上去，换机器续聊时才解释得清
    assert.equal(turns[0].context.device, "examplePc");
    assert.equal(turns[0].context.workspaceAlias, "api");
  } finally {
    h.close();
  }
});

test("events that are not conversation turns are ignored", async () => {
  const fetchImpl = fakeFetch();
  const h = harness({ fetchImpl, statePath: await statePath() });
  try {
    h.emit(session, { type: "request/header", seq: 1, data: {} });
    h.emit(session, { type: "session/created", seq: 2, data: {} });
    h.emit(session, { type: "developer/message", seq: 3, data: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fetchImpl.bodies.length, 0);
  } finally {
    h.close();
  }
});

test("a compaction replacement is not uploaded as a new turn", async () => {
  const fetchImpl = fakeFetch();
  const h = harness({ fetchImpl, statePath: await statePath() });
  try {
    h.emit(session, { type: "user/message", seq: 9, data: { role: "user", content: [] }, surfaceOp: { op: "replace", startSeq: 1, endSeq: 8 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fetchImpl.bodies.length, 0);
  } finally {
    h.close();
  }
});

test("an offline turn is kept in the state file and shipped on the next drain", async () => {
  let online = false;
  const fetchImpl = async (_url, init) => {
    if (!online) throw new Error("offline");
    const body = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { accepted: body.turns.map((t) => t.seq), duplicates: [] } }) };
  };
  const path = await statePath();
  const h = harness({ fetchImpl, statePath: path });
  try {
    h.emit(session, { type: "user/message", seq: 1, time: 1, data: { role: "user", content: [] }, surfaceOp: { op: "append" } });
    await new Promise((resolve) => setTimeout(resolve, 30));

    const queued = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(queued.sessions["s-1"].map((t) => t.seq), [1], "离线时这一轮要留在本地");

    assert.equal(await h.handle.pending(), 1, "队列里应该有这一轮");

    online = true;
    await h.handle.flush();
    assert.equal(await h.handle.pending(), 0, "上线后队列应清空");
    const after = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(after.sessions ?? {}, {});
  } finally {
    h.close();
  }
});
