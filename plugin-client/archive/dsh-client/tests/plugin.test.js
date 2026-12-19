import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply } from "../plugin/index.js";

/**
 * A context stand-in with what the plugin uses: `on`, `effect`, and `sessions.list()`.
 * The fake session records `append` calls so a test can see what got imported.
 */
function harness({ fetchImpl, dir, config = {} } = {}) {
  const listeners = [];
  const disposers = [];
  const appended = [];
  const session = {
    id: "s-1",
    append(type, data, opts) {
      appended.push({ type, data, opts });
    },
  };
  const ctx = {
    sessions: { list: () => [session] },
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
    device: "example-pc",
    workspaceAlias: "api",
    statePath: join(dir, "outbox.json"),
    cursorPath: join(dir, "cursors.json"),
    syncIntervalMs: 60_000,
    ...config,
    sync: {
      url: "https://cloud/_astronexus/sync",
      token: "dev-token",
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
      ...(config.sync ?? {}),
    },
  });
  const emit = (event) => listeners.forEach((listener) => listener(session, event));
  const close = () => {
    for (const disposer of disposers.reverse()) disposer();
  };
  return { handle, emit, close, appended, session };
}

/** Fetch stand-in: `append` acknowledges, `pull` answers from a script. */
function fakeFetch({ pull = [] } = {}) {
  const bodies = [];
  const impl = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push({ method: url.split("/").pop(), body });
    const answer =
      url.endsWith("/pull")
        ? { turns: pull, head: { sessionId: body.sessionId, cursor: pull.at(-1)?.cursor ?? 0 } }
        : { accepted: body.turns.map((t) => t.turnId), duplicates: [], cursor: 0 };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: answer }) };
  };
  impl.bodies = bodies;
  return impl;
}

async function tempDir() {
  return mkdtemp(join(tmpdir(), "astronexus-plugin-"));
}

/** Let the plugin's startup pull/flush settle before a test drives it by hand. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 40));
}

test("turns are uploaded with a device-scoped turnId", async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    h.emit({ type: "user/message", seq: 3, time: 111, data: { role: "user", content: [] }, surfaceOp: "append" });
    h.emit({ type: "assistant/message", seq: 4, time: 222, data: { message: { role: "assistant", content: [] } }, surfaceOp: "append" });
    await h.handle.flush();
    const turns = fetchImpl.bodies.flatMap((entry) => entry.body.turns ?? []);
    assert.deepEqual(turns.map((t) => [t.turnId, t.role]), [["example-pc:3", "user"], ["example-pc:4", "assistant"]]);
    assert.equal(turns[0].context.device, "example-pc");
    assert.equal(turns[0].context.workspaceAlias, "api");
  } finally {
    h.close();
  }
});

test("non-conversation events and compaction are not uploaded", async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    h.emit({ type: "request/header", seq: 1, data: {} });
    h.emit({ type: "developer/message", seq: 2, data: {} });
    h.emit({ type: "user/message", seq: 3, data: { role: "user", content: [] }, surfaceOp: { op: "replace", startSeq: 1, endSeq: 2 } });
    await h.handle.flush();
    assert.equal(fetchImpl.bodies.filter((entry) => entry.method === "append").length, 0);
  } finally {
    h.close();
  }
});

test("another machine's turns are imported, and our own are skipped", async () => {
  const fetchImpl = fakeFetch({
    pull: [
      { turnId: "wsl:1", cursor: 1, seq: 1, at: 1, role: "user", content: { role: "user", content: [{ type: "text", text: "在 WSL 上问的" }] } },
      { turnId: "wsl:2", cursor: 2, seq: 2, at: 2, role: "assistant", content: { message: { role: "assistant", content: [] } } },
      // 自己发出去又拉回来的：必须跳过
      { turnId: "example-pc:9", cursor: 3, seq: 9, at: 3, role: "user", content: { role: "user", content: [] } },
    ],
  });
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    await settle();
    h.appended.length = 0; // 启动时那一次拉取不计入本次断言
    await h.handle.pull(h.session);
    assert.deepEqual(
      h.appended.map((entry) => entry.type),
      ["user/message", "assistant/message"],
      "只导入另一台机器的两轮",
    );
    // 导入的轮次不能反过来再上行，否则会在两台机器之间无限回环
    await h.handle.flush();
    const uploaded = fetchImpl.bodies.flatMap((entry) => entry.body.turns ?? []);
    assert.equal(uploaded.length, 0, "导入不得触发上行");
  } finally {
    h.close();
  }
});

test("the cursor is persisted, so the next pull asks only for what is new", async () => {
  const fetchImpl = fakeFetch({
    pull: [{ turnId: "wsl:1", cursor: 41, seq: 1, at: 1, role: "user", content: { role: "user", content: [] } }],
  });
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    await settle();
    await h.handle.pull(h.session);
    const state = JSON.parse(await readFile(join(dir, "cursors.json"), "utf8"));
    assert.equal(state.cursors["s-1"], 41);

    await h.handle.pull(h.session);
    const pulls = fetchImpl.bodies.filter((entry) => entry.method === "pull");
    assert.equal(pulls.at(-1).body.sinceCursor, 41, "第二次只问 41 之后");
  } finally {
    h.close();
  }
});

test("an offline turn stays in the state file and is shipped later", async () => {
  let online = false;
  const fetchImpl = async (_url, init) => {
    if (!online) throw new Error("offline");
    const body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { accepted: body.turns.map((t) => t.turnId), duplicates: [] } }),
    };
  };
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    h.emit({ type: "user/message", seq: 1, time: 1, data: { role: "user", content: [] }, surfaceOp: "append" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await h.handle.pending(), 1, "离线时留在 outbox");

    online = true;
    await h.handle.flush();
    assert.equal(await h.handle.pending(), 0, "上线后清空");
    const after = JSON.parse(await readFile(join(dir, "outbox.json"), "utf8"));
    assert.deepEqual(after.sessions ?? {}, {});
  } finally {
    h.close();
  }
});

test("two pulls arriving together import the turns only once", async () => {
  const fetchImpl = fakeFetch({
    pull: [{ turnId: "wsl:1", cursor: 7, seq: 1, at: 1, role: "user", content: { role: "user", content: [] } }],
  });
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    await settle();
    h.appended.length = 0;
    // 启动拉取与手动拉取同时发生：不能各导一遍（导入会各拿一个新 seq，日志无法去重）
    await Promise.all([h.handle.pull(h.session), h.handle.pull(h.session)]);
    assert.equal(h.appended.length, 1);
  } finally {
    h.close();
  }
});

test("sync_sessions lists what the cloud has and where it exists locally", async () => {
  const fetchImpl = fakeFetch();
  fetchImpl.bodies.length = 0;
  const listAnswer = { sessions: [{ sessionId: "s-1", title: "端口排查", lastSeq: 4 }, { sessionId: "s-2", title: "", lastSeq: 1 }] };
  const withList = async (url, init) => {
    if (url.endsWith("/list")) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: listAnswer }) };
    }
    return fakeFetch().call(null, url, init);
  };
  const dir = await tempDir();
  // 局部构造：工具需要 ctx.tools 与 ctx.sessions.get
  const listeners = [];
  const tools = [];
  const localSession = { id: "s-1", append() {} };
  const created = [];
  const ctx = {
    sessions: {
      list: () => [localSession],
      get: (id) => (id === "s-1" ? localSession : undefined),
      create(id) {
        // 与真实 API 一致：给定 id 就按这个 id 建，否则宿主自己发号
        const session = { id: id ?? "session-minted", append: () => {} };
        created.push(session.id);
        return session;
      },
    },
    tools: { register(tool) { tools.push(tool); } },
    on(event, handler) { if (event === "session/event") listeners.push(handler); return () => {}; },
    effect(fn) { return fn(); },
  };
  apply(ctx, {
    device: "example-pc",
    statePath: join(dir, "outbox.json"),
    cursorPath: join(dir, "cursors.json"),
    syncIntervalMs: 60_000,
    sync: { url: "https://cloud/_astronexus/sync", token: "dev-token", fetchImpl: withList },
  });
  assert.equal(tools.length, 1);
  const [tool] = tools;
  assert.equal(tool.name, "sync_sessions");

  const listed = await tool.execute({ action: "list" });
  assert.deepEqual(listed.sessions.map((s) => [s.sessionId, s.local]), [["s-1", true], ["s-2", false]]);

  // 本地没有的会话：宿主允许创建就建一个同 id 的本地会话，再导入
  const pulled = await tool.execute({ action: "pull", sessionId: "s-2" });
  assert.equal(pulled.ok, true);
  assert.equal(pulled.created, true, "应当是用云端 id 新建的本地会话");
  assert.deepEqual(created, ["s-2"], "本地会话用云端的 id 建，续聊才对得上");

  const unknown = await tool.execute({ action: "dance" });
  assert.equal(unknown.ok, false);
});

test("scope=all touches every session", async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    assert.equal(h.handle.inScope("anything"), true);
  } finally {
    h.close();
  }
});

test("scope=new ignores sessions that existed when the plugin started", async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  // 插件启动时本地已有一个会话：它必须被排除（也不回填历史）
  const listeners = [];
  const appended = [];
  const existing = { id: "old-1", append: () => appended.push("old") };
  const createdLater = { id: "new-1", append: () => appended.push("new") };
  const live = [existing];
  const ctx = {
    sessions: { list: () => live, get: (id) => live.find((s) => s.id === id) },
    on(e, h) { if (e === "session/event") listeners.push(h); return () => {}; },
    effect(fn) { return fn(); },
  };
  const handle = apply(ctx, {
    device: "example-pc",
    scope: { mode: "new" },
    statePath: join(dir, "o.json"),
    cursorPath: join(dir, "c.json"),
    syncIntervalMs: 60_000,
    sync: { url: "https://cloud/_astronexus/sync", token: "t", fetchImpl },
  });
  try {
    assert.equal(handle.inScope("old-1"), false);
    live.push(createdLater);
    assert.equal(handle.inScope("new-1"), true);
  } finally {
    handle.flush();
  }
});

test("scope=ids only lets the listed sessions through", async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir, config: { scope: { mode: "ids", ids: ["keep-me"] } } });
  try {
    assert.equal(h.handle.inScope("keep-me"), true);
    assert.equal(h.handle.inScope("other"), false);
    h.emit({ type: "user/message", seq: 1, at: 1, data: { role: "user", content: [] }, surfaceOp: "append" });
    await h.handle.flush();
    assert.equal(fetchImpl.bodies.filter((e) => e.method === "append").length, 0, "不在作用域的会话不上传");
  } finally {
    h.close();
  }
});

test('surfaceOp is the string "append"; an object means a replacement and is skipped', async () => {
  const fetchImpl = fakeFetch();
  const dir = await tempDir();
  const h = harness({ fetchImpl, dir });
  try {
    // 真实事件里 append 是字符串，替换是 { op: "replace", startSeq, endSeq } 对象
    h.emit({ type: "user/message", seq: 1, at: 1, data: { role: "user", content: [] }, surfaceOp: "append" });
    h.emit({ type: "user/message", seq: 2, at: 2, data: { role: "user", content: [] }, surfaceOp: { op: "replace", startSeq: 1, endSeq: 1 } });
    await h.handle.flush();
    const uploaded = fetchImpl.bodies.flatMap((entry) => entry.body.turns ?? []);
    assert.deepEqual(uploaded.map((t) => t.turnId), ["example-pc:1"]);
  } finally {
    h.close();
  }
});
