import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";

const OWNER_PATH = "/_astronexus/devices";

class FakeStreamResponse extends EventEmitter {
  constructor() {
    super();
    this.status = 0;
    this.headers = {};
    this.chunks = [];
    this.writableEnded = false;
  }

  writeHead(status, headers = {}) {
    this.status = status;
    this.headers = { ...headers };
  }

  write(chunk) {
    if (this.writableEnded) return false;
    this.chunks.push(String(chunk));
    return true;
  }

  end(body) {
    if (body !== undefined) this.chunks.push(String(body));
    this.writableEnded = true;
    this.emit("finish");
    return this;
  }

  get text() {
    return this.chunks.join("");
  }
}

function streamDataEvents(text, event = "devices") {
  return text
    .split("\n\n")
    .filter((frame) => frame.startsWith(`event: ${event}\n`))
    .map((frame) => JSON.parse(frame.slice(frame.indexOf("data: ") + 6)));
}

async function waitUntil(predicate, timeoutMs = 1000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-stream-"));
  const registrations = [];
  const disposers = [];
  let gateway;
  const ctx = {
    webServer: {
      register(registration) {
        registrations.push(registration);
        return () => {
          const index = registrations.indexOf(registration);
          if (index >= 0) registrations.splice(index, 1);
        };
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
  applyGateway(ctx, {
    dbPath: join(dir, "memory.db"),
    tokens: {},
    agents: [
      {
        agentId: "client1",
        kind: "dsh",
        label: "主设备",
        allow: ["shell"],
        online: true,
      },
    ],
    leaseTtlMs: 60_000,
    pullTimeoutMs: 100,
    pollMs: 20,
    staleAfterMs: 5 * 60 * 1000,
    reapIntervalMs: 100_000,
    deviceStreamPollMs: 5,
    deviceStreamHeartbeatMs: 100_000,
    taskStreamPollMs: 5,
    taskStreamHeartbeatMs: 100_000,
    debug: false,
  });
  const route = registrations.find((item) => item.path === OWNER_PATH);
  assert.ok(route, "owner device route was not registered");
  const taskRoute = registrations.find((item) => item.path === "/_astronexus/tasks");
  assert.ok(taskRoute, "owner task route was not registered");
  return {
    route,
    taskRoute,
    gateway,
    async close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // Keep closing the remaining registrations.
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("owner device SSE pushes an initial snapshot, only changes and cleans up on close", async () => {
  const h = await harness();
  try {
    const handler = h.route.handler;

    const denied = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream`, method: "GET" },
      denied,
      { principal: { kind: "device" } },
    );
    assert.equal(denied.status, 403);

    const res = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream`, method: "GET" },
      res,
      { principal: { kind: "owner" } },
    );
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /^text\/event-stream/);
    assert.equal(res.headers["cache-control"], "no-cache, no-transform");

    const initial = streamDataEvents(res.text);
    assert.equal(initial.length, 1);
    assert.equal(initial[0].ok, true);
    assert.ok(Array.isArray(initial[0].devices));
    const initialDevice = initial[0].devices.find((device) => device.agentId === "client1");
    assert.ok(initialDevice, "configured device must appear in the initial snapshot");
    assert.equal(initialDevice.online, true);

    h.gateway.agents.markOffline("client1");
    await waitUntil(() => streamDataEvents(res.text).length === 2);
    const changed = streamDataEvents(res.text)[1];
    assert.equal(changed.devices.find((device) => device.agentId === "client1").online, false);

    // Unchanged polls do not push duplicate frames.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(streamDataEvents(res.text).length, 2);

    // Disconnect releases the timers and directory subscription.
    res.emit("close");
    h.gateway.agents.markSeen("client1", Date.now(), "runner-2");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(streamDataEvents(res.text).length, 2);

    const wrongMethod = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream`, method: "POST" },
      wrongMethod,
      { principal: { kind: "owner" } },
    );
    assert.equal(wrongMethod.status, 405);
  } finally {
    await h.close();
  }
});

test("owner task SSE pushes an initial snapshot, only changes and cleans up on close", async () => {
  const h = await harness();
  try {
    const handler = h.taskRoute.handler;
    const task = await h.gateway.tasks.submit({
      agentId: "client1",
      objective: "stream me",
      origin: "agent",
      originSessionId: "session-a",
    });

    const denied = new FakeStreamResponse();
    await handler(
      { url: "/_astronexus/tasks/stream", method: "GET" },
      denied,
      { principal: { kind: "device" } },
    );
    assert.equal(denied.status, 403);

    const res = new FakeStreamResponse();
    await handler(
      { url: "/_astronexus/tasks/stream", method: "GET" },
      res,
      { principal: { kind: "owner" } },
    );
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /^text\/event-stream/);
    assert.equal(res.headers["cache-control"], "no-cache, no-transform");

    await waitUntil(() => streamDataEvents(res.text, "tasks").length === 1);
    const initial = streamDataEvents(res.text, "tasks")[0];
    assert.equal(initial.ok, true);
    assert.ok(Array.isArray(initial.tasks));
    const initialTask = initial.tasks.find((candidate) => candidate.taskId === task.taskId);
    assert.ok(initialTask, "submitted task must appear in the initial snapshot");
    assert.equal(initialTask.state, "pending");
    assert.equal(Object.hasOwn(initialTask, "taskGrant"), false);
    assert.equal(Object.hasOwn(initialTask, "workspaceTarget"), false);

    await h.gateway.tasks.cancel(task.taskId, "stop", Date.now());
    await waitUntil(() => streamDataEvents(res.text, "tasks").length === 2);
    const changed = streamDataEvents(res.text, "tasks")[1];
    assert.equal(changed.tasks.find((candidate) => candidate.taskId === task.taskId).state, "cancelled");

    // Unchanged polls do not push duplicate frames.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(streamDataEvents(res.text, "tasks").length, 2);

    // Disconnect releases the timers; later task changes are not pushed.
    res.emit("close");
    await h.gateway.tasks.submit({ agentId: "client1", objective: "after close", origin: "agent" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(streamDataEvents(res.text, "tasks").length, 2);

    const wrongMethod = new FakeStreamResponse();
    await handler(
      { url: "/_astronexus/tasks/stream", method: "POST" },
      wrongMethod,
      { principal: { kind: "owner" } },
    );
    assert.equal(wrongMethod.status, 405);
  } finally {
    await h.close();
  }
});
