import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { AgentRegistry } from "@astronexus/dsh-domain/executor/registry.ts";
import { SqliteTaskStore } from "@astronexus/dsh-domain/executor/sqlite-store.ts";
import { apply } from "@astronexus/dsh-plugin-gateway";

const TOKEN = "secret-token";
const BASE_PATH = "/_astronexus/test";

async function harness() {
  const store = new SqliteTaskStore(":memory:", { now: () => Date.now(), leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "phone", kind: "device", declared: ["notify", "clipboard"], allow: ["notify"] },
    { agentId: "tablet", kind: "device", declared: ["notify"] },
  ]);
  const disposers = [];
  const routes = [];
  let gateway;
  const ctx = {
    astronexus: { tasks: store, agents: registry, leaseTtlMs: 60_000 },
    webServer: {
      register(registration) {
        routes.push(registration);
        return () => {};
      },
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    provide(name, service) {
      if (name === "astronexusGateway") gateway = service;
      return () => {};
    },
  };
  apply(ctx, {
    path: BASE_PATH,
    tokens: { [TOKEN]: "phone", "tablet-token": "tablet" },
    pullTimeoutMs: 150,
    pollMs: 20,
  });

  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const route = matchRoute(routes, path);
    if (route) {
      void route.handler(req, res);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("no route");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}${BASE_PATH}`;

  async function call(method, body = {}, token = TOKEN) {
    const response = await fetch(`${origin}/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  return {
    store,
    registry,
    gateway,
    call,
    origin,
    async close() {
      for (const disposer of disposers.reverse()) disposer();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await store.close();
    },
  };
}

test("hello is authorized by the executor token and returns the granted capabilities", async () => {
  const h = await harness();
  try {
    const hello = await h.call("hello", { agentId: "phone", declared: ["notify", "clipboard"] });
    assert.equal(hello.status, 200);
    assert.equal(hello.body.ok, true);
    assert.deepEqual(hello.body.result.granted, ["notify"]);
    assert.equal(hello.body.result.accepted, true);
    assert.equal(h.registry.get("phone")?.online, true);

    const wrongKind = await h.call("hello", { agentId: "phone", kind: "dsh" });
    assert.equal(wrongKind.body.result.accepted, false);
    assert.match(wrongKind.body.result.reason, /kind mismatch/);
  } finally {
    await h.close();
  }
});

test("a device's reported build reaches the roster", async () => {
  const h = await harness();
  try {
    // The cloud half of the version handshake: the protocol already carries `version?`, so a
    // runner that starts sending it needs no change here — but if this is not wired, an operator
    // cannot tell which machines still run a build with the old device-side behaviour.
    const hello = await h.call("hello", { agentId: "phone", declared: ["notify"], version: "2.1.0" });
    assert.equal(hello.body.result.accepted, true);
    assert.equal(h.registry.get("phone")?.version, "2.1.0");

    // A later hello that omits it must not erase what we know.
    await h.call("hello", { agentId: "phone", declared: ["notify"] });
    assert.equal(h.registry.get("phone")?.version, "2.1.0");
  } finally {
    await h.close();
  }
});

test("an unknown token is rejected and a missing one is not authorized", async () => {
  const h = await harness();
  try {
    const unknown = await h.call("pull", {}, "nope");
    assert.equal(unknown.status, 401);

    // An absent Authorization header must not fall back to the default token.
    const missing = await fetch(`${h.origin}/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(missing.status, 401);

    const wrongMethod = await fetch(`${h.origin}/pull`);
    assert.equal(wrongMethod.status, 405);
  } finally {
    await h.close();
  }
});

test("pull long-polls, then returns an envelope once work exists", async () => {
  const h = await harness();
  try {
    const empty = await h.call("pull", { capacity: 1 });
    assert.deepEqual(empty.body.result.tasks, []);

    const task = await h.store.submit({ agentId: "phone", objective: "发个通知", requires: ["notify"] });
    const pulled = await h.call("pull", { capacity: 1 });
    assert.equal(pulled.body.result.tasks.length, 1);
    const envelope = pulled.body.result.tasks[0];
    assert.equal(envelope.taskId, task.taskId);
    assert.equal(envelope.objective, "发个通知");
    assert.equal(envelope.attempt, 1);
    assert.equal(typeof envelope.lease.leaseId, "string");
  } finally {
    await h.close();
  }
});

test("report and heartbeat close the lease, and a replay is refused without a server error", async () => {
  const h = await harness();
  try {
    const task = await h.store.submit({ agentId: "phone", objective: "做事" });
    const pulled = await h.call("pull", { capacity: 1 });
    const { lease, taskId } = pulled.body.result.tasks[0];

    const beat = await h.call("heartbeat", { leaseId: lease.leaseId });
    assert.equal(beat.body.result.accepted, true);
    assert.equal(beat.body.result.expiresAt > lease.expiresAt, true);
    assert.equal(beat.body.result.cancel, undefined);

    const reported = await h.call("report", {
      taskId,
      leaseId: lease.leaseId,
      outcome: { kind: "done", summary: "做好了" },
    });
    assert.equal(reported.body.result.accepted, true);
    assert.equal(reported.body.result.state, "done");

    const replay = await h.call("report", {
      taskId,
      leaseId: lease.leaseId,
      outcome: { kind: "done", summary: "重复" },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.result.accepted, false);
    assert.match(replay.body.result.reason, /lease is not live/);

    assert.equal((await h.store.get(taskId))?.state, "done");
  } finally {
    await h.close();
  }
});

test("heartbeat on a cancelled task returns an explicit cancel notice instead of a lost lease", async () => {
  const h = await harness();
  try {
    const task = await h.store.submit({ agentId: "phone", objective: "做事" });
    const pulled = await h.call("pull", { capacity: 1 });
    const { lease, taskId } = pulled.body.result.tasks[0];

    await h.store.cancel(taskId, "owner stopped it", Date.now());
    const beat = await h.call("heartbeat", { leaseId: lease.leaseId });
    assert.equal(beat.status, 200);
    assert.equal(beat.body.result.accepted, false);
    assert.equal(beat.body.result.reason, "task cancelled");
    assert.deepEqual(beat.body.result.cancel, { taskId, reason: "owner stopped it" });

    // The runner still reports its cancelled outcome; the released lease is refused gracefully.
    const reported = await h.call("report", {
      taskId,
      leaseId: lease.leaseId,
      outcome: { kind: "cancelled", reason: "owner stopped it" },
    });
    assert.equal(reported.status, 200);
    assert.equal(reported.body.result.accepted, false);
    assert.equal((await h.store.get(taskId))?.state, "cancelled");
  } finally {
    await h.close();
  }
});

test("cancel-wait delivers an owner cancel immediately instead of waiting for heartbeat", async () => {
  const h = await harness();
  try {
    const task = await h.store.submit({ agentId: "phone", objective: "做事" });
    const pulled = await h.call("pull", { capacity: 1 });
    const { lease, taskId } = pulled.body.result.tasks[0];

    const waiting = h.call("cancel-wait", { leaseId: lease.leaseId, taskId });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const started = Date.now();
    await h.store.cancel(taskId, "owner stopped it", Date.now());
    const result = await waiting;
    const elapsed = Date.now() - started;
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.result.cancel, { taskId, reason: "owner stopped it" });
    assert.ok(elapsed < 1_000, `cancel-wait took ${elapsed}ms`);

    const terminal = await h.call("cancel-wait", { leaseId: lease.leaseId, taskId });
    assert.equal(terminal.status, 200);
    assert.deepEqual(terminal.body.result.cancel, { taskId, reason: "owner stopped it" });
  } finally {
    await h.close();
  }
});

test("cancel-wait rejects an unknown lease and ends on a terminal task", async () => {
  const h = await harness();
  try {
    const unknown = await h.call("cancel-wait", { leaseId: "missing", taskId: "task-1" });
    assert.equal(unknown.status, 400);

    const task = await h.store.submit({ agentId: "phone", objective: "做事" });
    const pulled = await h.call("pull", { capacity: 1 });
    const { lease, taskId } = pulled.body.result.tasks[0];
    const wrongTask = await h.call("cancel-wait", { leaseId: lease.leaseId, taskId: "not-this-task" });
    assert.equal(wrongTask.status, 400);
    const wrongDevice = await h.call(
      "cancel-wait",
      { leaseId: lease.leaseId, taskId },
      "tablet-token",
    );
    assert.equal(wrongDevice.status, 400);
    await h.call("report", {
      taskId,
      leaseId: lease.leaseId,
      outcome: { kind: "done", summary: "done" },
    });
    const finished = await h.call("cancel-wait", { leaseId: lease.leaseId, taskId });
    assert.equal(finished.status, 200);
    assert.equal(finished.body.result.cancel, null);
    assert.equal(finished.body.result.terminal, true);
  } finally {
    await h.close();
  }
});

test("events and rolling log lines are accepted for the live lease", async () => {
  const h = await harness();
  try {
    const task = await h.store.submit({ agentId: "phone", objective: "做事" });
    const pulled = await h.call("pull", { capacity: 1 });
    const { lease, taskId } = pulled.body.result.tasks[0];

    const event = await h.call("event", {
      taskId,
      leaseId: lease.leaseId,
      seq: 1,
      at: Date.now(),
      kind: "progress",
      payload: { text: "开始" },
    });
    assert.equal(event.body.result.accepted, true);

    const entry = await h.call("log", {
      taskId,
      leaseId: lease.leaseId,
      at: Date.now(),
      kind: "progress",
      text: "定位到 store",
    });
    assert.equal(entry.body.result.accepted, true);

    assert.equal((await h.store.events(taskId)).length, 1);
    // The progress event also becomes a log line, so a device that only speaks `event` still
    // shows up in the rolling log without sending the same sentence twice.
    assert.deepEqual(
      (await h.store.readLog(taskId)).map((item) => item.text),
      ["开始", "定位到 store"],
    );

    const badKind = await h.call("event", {
      taskId,
      leaseId: lease.leaseId,
      seq: 2,
      at: Date.now(),
      kind: "explode",
    });
    assert.equal(badKind.status, 400);
  } finally {
    await h.close();
  }
});

test("unknown methods and oversized bodies are rejected", async () => {
  const h = await harness();
  try {
    const unknown = await h.call("nonsense", {});
    assert.equal(unknown.status, 404);

    const huge = "x".repeat(300 * 1024);
    const response = await fetch(`${h.origin}/event`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ text: huge }),
    });
    assert.equal(response.status, 413);
  } finally {
    await h.close();
  }
});

test("a plugin can register an extra device method behind the same executor token", async () => {
  const h = await harness();
  try {
    const seen = [];
    const dispose = h.gateway.registerDeviceMethod("permission.ping", async ({ agentId, method, body }) => {
      seen.push({ agentId, method, body });
      return { pong: body.ping, agentId };
    });

    const ok = await h.call("permission.ping", { ping: "hello" });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { ok: true, result: { pong: "hello", agentId: "phone" } });
    assert.deepEqual(seen, [{ agentId: "phone", method: "permission.ping", body: { ping: "hello" } }]);

    // A device token still decides the identity; a missing or unknown token cannot reach the hook.
    const unknown = await h.call("permission.ping", {}, "nope");
    assert.equal(unknown.status, 401);
    const missing = await fetch(`${h.origin}/permission.ping`, { method: "POST", body: "{}" });
    assert.equal(missing.status, 401);

    // The hook cannot replace a built-in method or double-register another plugin's method.
    assert.throws(() => h.gateway.registerDeviceMethod("hello", async () => ({})), /reserved/);
    assert.throws(() => h.gateway.registerDeviceMethod("permission.ping", async () => ({})), /already registered/);

    dispose();
    const removed = await h.call("permission.ping", { ping: "again" });
    assert.equal(removed.status, 404);
  } finally {
    await h.close();
  }
});

test("an extra device method is only reachable through the inbound route when a web server exists", async () => {
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "phone", kind: "device", declared: ["notify"], allow: ["notify"] },
  ]);
  let gateway;
  const ctx = {
    astronexus: { tasks: store, agents: registry, leaseTtlMs: 60_000 },
    effect(fn) {
      const disposer = fn();
      return typeof disposer === "function" ? disposer : undefined;
    },
    provide(name, service) {
      if (name === "astronexusGateway") gateway = service;
      return () => {};
    },
  };
  apply(ctx, { tokens: { late: "phone" }, pullTimeoutMs: 50, pollMs: 10 });
  try {
    assert.equal(typeof gateway.registerDeviceMethod, "function");
    const dispose = gateway.registerDeviceMethod("permission.offline", async () => ({ ok: true }));
    assert.equal(typeof dispose, "function");
    assert.equal(gateway.inbound, false);
  } finally {
    await store.close();
  }
});

test("the inbound route is registered when the web server shows up later", async () => {
  // 线上在 2026-12-11 就是在这里静默失败的：apply 时读一次 ctx.webServer，读到 undefined，
  // 路由永远不注册，而队列照常工作——设备侧看到的是 hello 405/404，云端日志一言不发。
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "phone", kind: "device", declared: ["notify"], allow: ["notify"] },
  ]);
  const routes = [];
  let deferred;
  const ctx = {
    astronexus: { tasks: store, agents: registry, leaseTtlMs: 60_000 },
    // 真实 DSH 的 ctx.inject(deps, cb)：依赖就绪时才调用 cb，cb 收到的是作用域 ctx。
    inject(_deps, callback) {
      deferred = () =>
        callback({
          webServer: {
            register(registration) {
              routes.push(registration);
              return () => {};
            },
          },
          effect(fn) {
            return fn();
          },
        });
    },
    effect(fn) {
      const disposer = fn();
      return disposer;
    },
  };
  apply(ctx, { path: "/_late", tokens: { late: "phone" }, pullTimeoutMs: 50, pollMs: 10 });
  try {
    assert.equal(typeof deferred, "function", "必须通过 ctx.inject 声明对 webServer 的依赖");
    assert.deepEqual(routes, [], "webServer 还没就绪时不该有路由");
    deferred();
    // 任务路由 + owner 设备管理路由；旧的会话同步路由已经移除。
    const paths = routes.map((candidate) => candidate.path).sort();
    assert.deepEqual(paths, ["/_astronexus/devices", "/_astronexus/tasks", "/_late"]);
    // 0.3 路由默认要求 live Peer；设备只有 bearer token、没有浏览器 cookie，必须显式匿名。
    assert.equal(routes.find((route) => route.path === "/_late")?.auth, "anonymous");
    assert.equal(routes.find((route) => route.path === "/_astronexus/devices")?.auth, "required");
  } finally {
    await store.close();
  }
});

test("device directory watchers fire on reachability changes and on gateway shutdown", async () => {
  const h = await harness();
  const events = [];
  const dispose = h.gateway.devices.watch("phone", (change) => events.push(change));
  assert.equal(typeof dispose, "function");
  try {
    assert.deepEqual(events, []);
    const hello = await h.call("hello", { agentId: "phone", declared: ["notify", "clipboard"] });
    assert.equal(hello.body.result.accepted, true);
    assert.equal(events.length > 0, true);
    assert.equal(events.every((event) => event.agentId === "phone"), true);
    assert.equal(events.every((event) => event.reason === "changed"), true);

    // The disposer removes exactly this listener; a later offline transition must not call it.
    const before = events.length;
    dispose();
    h.gateway.agents.markOffline("phone");
    assert.equal(events.length, before);

    // An in-flight waiter is woken with `shutdown` instead of hanging on a closed gateway.
    const shutdown = [];
    h.gateway.devices.watch("phone", (change) => shutdown.push(change));
    await h.close();
    assert.equal(shutdown.some((event) => event.reason === "shutdown"), true);
  } catch (error) {
    await h.close().catch(() => {});
    throw error;
  }
});

test("a hello that changes capabilities becomes online only after the new set is visible", async () => {
  const h = await harness();
  try {
    // phone starts offline with effective=[notify]; this hello takes notify away and comes online.
    h.registry.markOffline("phone");
    const snapshots = [];
    const dispose = h.gateway.devices.watch("phone", () => {
      const route = h.gateway.devices.routes().find((candidate) => candidate.agentId === "phone");
      snapshots.push({ online: route?.online === true, effective: [...(route?.effective ?? [])] });
    });
    const hello = await h.call("hello", { agentId: "phone", declared: ["clipboard"] });
    assert.equal(hello.body.result.accepted, true);
    assert.deepEqual(hello.body.result.granted, []);
    assert.equal(h.registry.effective("phone").includes("notify"), false);
    // A waiter woken by the online transition must never see the pre-hello capability set.
    assert.equal(
      snapshots.some((snapshot) => snapshot.online && snapshot.effective.includes("notify")),
      false,
      "no online notification may expose the stale capability set",
    );
    assert.equal(
      snapshots.some((snapshot) => snapshot.online && snapshot.effective.length === 0),
      true,
      "the online notification must expose the final capability set",
    );
    dispose();
  } finally {
    await h.close();
  }
});

/** 按最长前缀从已注册路由里挑一条。 */
function matchRoute(routes, url) {
  const path = String(url ?? "").split("?")[0];
  let best;
  for (const candidate of routes) {
    if (!path.startsWith(candidate.path)) continue;
    if (best === undefined || candidate.path.length > best.path.length) best = candidate;
  }
  return best;
}
