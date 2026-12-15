import assert from "node:assert/strict";
import { test } from "node:test";

import { apply } from "@astronexus/dsh-plugin-permission";

function boot(config = {}) {
  const tools = new Map();
  const provided = new Map();
  const listeners = [];
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool); return () => {}; } },
    on(event, handler) { if (event === "session/event") listeners.push(handler); return () => {}; },
    effect(fn) { const d = fn(); return typeof d === "function" ? d : undefined; },
    provide(name, service) { provided.set(name, service); return () => {}; },
  };
  apply(ctx, { dbPath: ":memory:", ...config });
  const session = { id: "s1" };
  const exec = { agent: { id: "s1" } };
  return { tools, provided, listeners, session, exec };
}

const REQUEST = {
  device: "examplePc",
  capability: "shell",
  requested: "single",
  intent: { what: "在 examplePc 跑 shell", why: "跑迁移脚本", fallback: "只列出命令" },
};

test("permission_request records a request but grants nothing", async () => {
  const { tools, provided } = boot();
  const result = await tools.get("permission_request").execute(REQUEST, { agent: { id: "s1" } });
  assert.equal(result.ok, true);
  assert.ok(result.requestId);
  const service = provided.get("astronexusPermissions");
  assert.equal(service.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
  assert.equal(service.pending("s1").length, 1);
  // 给模型看的是意图与 fallback，不是一条权限名
  assert.match(result.message, /为什么：跑迁移脚本/);
  assert.match(result.message, /不批的话：只列出命令/);
});

test("the answer is recorded once, and a single grant expires on the next user message", async () => {
  const { tools, provided, listeners } = boot();
  const service = provided.get("astronexusPermissions");
  const { requestId } = await tools.get("permission_request").execute(REQUEST, { agent: { id: "s1" } });
  const answered = await tools.get("permission_answer").execute({ requestId, decision: "grant", kind: "single" }, { agent: { id: "s1" } });
  assert.equal(answered.ok, true);
  assert.equal(service.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, true);

  // 下一条"人说的"消息让没用掉的单次授予失效
  for (const listener of listeners) listener({ id: "s1" }, { type: "user/message", data: { source: { kind: "user" } } });
  assert.equal(service.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
});

test("a tool call outside any session cannot record a request", async () => {
  const { tools } = boot();
  const result = await tools.get("permission_request").execute(REQUEST, {});
  assert.equal(result.ok, false);
  assert.match(result.message, /no session/);
});

test("a paragraph grant needs stopWhen", async () => {
  const { tools } = boot();
  const result = await tools.get("permission_request").execute({ ...REQUEST, requested: "paragraph" }, { agent: { id: "s1" } });
  assert.equal(result.ok, false);
  assert.match(result.message, /stopWhen/);
});
