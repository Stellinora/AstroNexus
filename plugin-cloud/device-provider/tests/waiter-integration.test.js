import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";
import { apply as applyDeviceProvider } from "@astronexus/dsh-plugin-device-provider";

const EXECUTOR_PATH = "/_astronexus/executor";
const OWNER_PATH = "/_astronexus/devices";
const OWNER = { principal: { kind: "owner" } };
const PROMPT = [{ type: "text", text: "在 client2 上把 waiter 做完" }];
const PARENT = { id: "session-cloud-waiter" };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.equal(predicate(), true, "condition was not met before the test deadline");
}

function matchRoute(routes, url) {
  const path = String(url ?? "").split("?")[0];
  let best;
  for (const candidate of routes) {
    if (!path.startsWith(candidate.path)) continue;
    if (best === undefined || candidate.path.length > best.path.length) best = candidate;
  }
  return best;
}

/**
 * Real gateway plugin, real SQLite task/device stores, real HTTP inbound and owner routes.
 * The provider under test is the real plugin too; only the device side is a test HTTP client.
 */
async function harness() {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-waiter-"));
  const dbPath = join(dir, "memory.db");
  const routes = [];
  const disposers = [];
  let gateway;
  const ctx = {
    webServer: {
      register(registration) {
        routes.push(registration);
        return () => {
          const index = routes.indexOf(registration);
          if (index >= 0) routes.splice(index, 1);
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
    dbPath,
    path: EXECUTOR_PATH,
    tokens: { "client2-token": "client2" },
    agents: [
      {
        agentId: "client2",
        kind: "device",
        label: "client2",
        declared: ["shell"],
        allow: ["shell"],
        leaseTtlMs: 60_000,
      },
    ],
    leaseTtlMs: 60_000,
    pullTimeoutMs: 1_500,
    pollMs: 10,
    staleAfterMs: 60_000,
    reapIntervalMs: 60_000,
    debug: false,
  });
  const server = createServer((req, res) => {
    const pathname = String(req.url ?? "").split("?")[0];
    const route = matchRoute(routes, pathname);
    if (route === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no route");
      return;
    }
    void route.handler(req, res, OWNER);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function device(method, body = {}, token = "client2-token") {
    const response = await fetch(`${origin}${EXECUTOR_PATH}/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function enroll(body) {
    const response = await fetch(`${origin}${EXECUTOR_PATH}/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function owner(route, body = {}) {
    const response = await fetch(`${origin}${OWNER_PATH}/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  return {
    gateway,
    device,
    enroll,
    owner,
    async close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // Keep closing after a failed disposer.
        }
      }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function mountProvider(gateway, config = {}) {
  const registered = [];
  const workspace = {
    sessionWorkspace(sessionId) {
      return { sessionId, workspaceId: "ws-waiter", source: "owner" };
    },
    workspaceDefinition(workspaceId) {
      if (workspaceId !== "ws-waiter") return undefined;
      return {
        version: 2,
        workspaceId,
        name: "waiter",
        cloudRoots: ["/workspace"],
        roots: [{ device: "client2", path: "/srv/waiter", role: "primary", mode: "rw" }],
      };
    },
    async primaryRoot(deviceId) {
      if (deviceId !== "client2") return null;
      return {
        workspaceId: "ws-waiter",
        workspaceName: "waiter",
        device: "client2",
        path: "/srv/waiter",
        role: "primary",
        mode: "rw",
      };
    },
    async resolveTarget() {
      return null;
    },
  };
  const ctx = {
    astronexusGateway: gateway,
    astronexusWorkspaces: workspace,
    subagents: {
      registerProvider(provider) {
        registered.push(provider);
        return () => {};
      },
    },
    effect(fn) {
      fn();
    },
  };
  applyDeviceProvider(ctx, {
    agentId: "client2",
    offlineWaitMs: 1_000,
    timeoutMs: 2_000,
    pollMs: 5,
    ...config,
  });
  return { provider: registered[0] };
}

function trackSubmissions(gateway) {
  let count = 0;
  const submit = gateway.tasks.submit.bind(gateway.tasks);
  gateway.tasks.submit = async (input) => {
    count += 1;
    return submit(input);
  };
  return {
    get count() {
      return count;
    },
  };
}

function trackWatches(gateway) {
  const state = { registered: 0, active: 0 };
  const watch = gateway.devices.watch.bind(gateway.devices);
  gateway.devices.watch = (agentId, listener) => {
    state.registered += 1;
    state.active += 1;
    const dispose = watch(agentId, listener);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      state.active -= 1;
      dispose();
    };
  };
  return state;
}

test("real gateway + provider: an offline target waits, comes online and one task completes", async () => {
  const h = await harness();
  try {
    const enabled = await h.owner("route", { agentId: "client2", enabled: true });
    assert.equal(enabled.status, 200);
    const submissions = trackSubmissions(h.gateway);
    const watches = trackWatches(h.gateway);
    const { provider } = mountProvider(h.gateway);
    const start = provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    await waitFor(() => watches.registered === 1);
    await sleep(30);
    assert.equal(submissions.count, 0, "nothing is queued while the target is offline");

    // The device comes back through the real authenticated inbound route.
    const hello = await h.device("hello", { kind: "device", declared: ["shell"] });
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);

    // The same single provisioning call continues: the task is now queued and the device pulls
    // it without the model issuing another delegation or polling a status tool.
    const pulled = await h.device("pull", { capacity: 1 });
    assert.equal(pulled.status, 200);
    const envelope = pulled.body.result.tasks[0];
    assert.ok(envelope, "the waiter should queue the task once the device is online");
    const reported = await h.device("report", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "waiter-ok" },
    });
    assert.equal(reported.status, 200);

    const run = await start;
    const result = await run.result;
    assert.equal(result.stopReason, "completed");
    assert.deepEqual(result.output, [{ type: "text", text: "waiter-ok" }]);
    assert.equal(submissions.count, 1);
    assert.equal(watches.registered, 1);
    assert.equal(watches.active, 0, "the online subscription is disposed after the wait");
  } finally {
    await h.close();
  }
});

test("real gateway + provider: aborting an offline wait unsubscribes and never executes the task", async () => {
  const h = await harness();
  try {
    assert.equal((await h.owner("route", { agentId: "client2", enabled: true })).status, 200);
    const submissions = trackSubmissions(h.gateway);
    const watches = trackWatches(h.gateway);
    const { provider } = mountProvider(h.gateway);
    const controller = new AbortController();
    const start = provider.start({ prompt: PROMPT, parent: PARENT, signal: controller.signal });
    const expectation = assert.rejects(
      start,
      /was aborted while waiting for it to come online; no task was queued/,
    );
    await waitFor(() => watches.registered === 1);
    controller.abort();
    await expectation;
    assert.equal(submissions.count, 0);
    assert.equal(watches.active, 0);

    // A later hello must not resurrect the aborted delegation.
    const hello = await h.device("hello", { kind: "device", declared: ["shell"] });
    assert.equal(hello.status, 200);
    await sleep(30);
    assert.equal(submissions.count, 0);
  } finally {
    await h.close();
  }
});

test("real gateway + provider: revoking or disabling the target during the wait fails clearly", async () => {
  for (const scenario of [
    {
      owner: (h) => h.owner("revoke", { agentId: "client2", reason: "lost" }),
      pattern: /is revoked and cannot receive delegations.*no task was queued/,
    },
    {
      owner: (h) => h.owner("route", { agentId: "client2", enabled: false }),
      pattern: /has its delegation route disabled.*no task was queued/,
    },
  ]) {
    const h = await harness();
    try {
      assert.equal((await h.owner("route", { agentId: "client2", enabled: true })).status, 200);
      const submissions = trackSubmissions(h.gateway);
      const watches = trackWatches(h.gateway);
      const { provider } = mountProvider(h.gateway);
      const start = provider.start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      });
      const expectation = assert.rejects(start, scenario.pattern);
      await waitFor(() => watches.registered === 1);
      const changed = await scenario.owner(h);
      assert.equal(changed.status, 200);
      await expectation;
      assert.equal(submissions.count, 0);
      assert.equal(watches.active, 0);
    } finally {
      await h.close();
    }
  }
});


/** Enable the primary route and let the device hello through the real authenticated route. */
async function enableOnlineDevice(h) {
  const enabled = await h.owner("route", { agentId: "client2", enabled: true });
  assert.equal(enabled.status, 200);
  const hello = await h.device("hello", { kind: "device", declared: ["shell"] });
  assert.equal(hello.status, 200);
  assert.equal(hello.body.result.accepted, true);
}

/**
 * Pull one envelope, failing the test if the waiter did not queue it. The device side is the
 * only test-owned HTTP client; the provider, gateway, store and provider seam are all real.
 */
async function pullOne(h) {
  const pulled = await h.device("pull", { capacity: 1 });
  assert.equal(pulled.status, 200);
  const envelope = pulled.body.result.tasks[0];
  assert.ok(envelope, "expected one queued task envelope");
  return envelope;
}

test("real gateway + provider: re-pairing the target during the wait is re-evaluated", async () => {
  const h = await harness();
  try {
    assert.equal((await h.owner("route", { agentId: "client2", enabled: true })).status, 200);
    const submissions = trackSubmissions(h.gateway);
    const watches = trackWatches(h.gateway);
    const { provider } = mountProvider(h.gateway, { requires: ["shell"] });
    const start = provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    const expectation = assert.rejects(
      start,
      /lacks required capabilities: shell.*no task was queued/,
    );
    await waitFor(() => watches.registered === 1);

    // Re-pairing keeps the agentId but replaces the device row's allow/declared capabilities.
    // The waiter must re-run the same preflight against the new row, not trust its first read.
    const paired = await h.owner("pair", {
      agentId: "client2",
      label: "client2",
      kind: "device",
      allow: ["notify"],
      expiresInMs: 60_000,
    });
    assert.equal(paired.status, 200);
    const enrolled = await h.enroll({
      code: paired.body.pairing.code,
      kind: "device",
      declared: ["notify"],
    });
    assert.equal(enrolled.status, 200);
    await expectation;
    assert.equal(submissions.count, 0);
    assert.equal(watches.active, 0);
  } finally {
    await h.close();
  }
});


test("real gateway + provider: completion is the task result returned to the spawning session", async () => {
  const h = await harness();
  try {
    await enableOnlineDevice(h);
    const submissions = trackSubmissions(h.gateway);
    const { provider } = mountProvider(h.gateway);
    const run = await provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    const envelope = await pullOne(h);
    const reported = await h.device("report", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "delegation-ok", value: { files: ["a"] } },
    });
    assert.equal(reported.status, 200);
    assert.equal(reported.body.result.accepted, true);

    // DSH's native subagent manager owns the completion notice to the spawning session. This
    // provider only has to hand it the settled result; the task records the same cloud session.
    const stored = await h.gateway.tasks.get(run.id);
    assert.equal(stored?.originSessionId, PARENT.id);
    assert.equal(stored?.state, "done");
    const result = await run.result;
    assert.equal(result.stopReason, "completed");
    assert.deepEqual(result.output, [{ type: "text", text: "delegation-ok" }]);
    assert.deepEqual(result.structured, { files: ["a"] });
    assert.equal(submissions.count, 1);

    // The native subagent manager disposes an external handle after its result settles. That
    // cleanup must not turn an already completed task into a cancellation.
    await run.dispose();
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "done");
  } finally {
    await h.close();
  }
});

test("real gateway + provider: dispose cancels a queued task before it can execute", async () => {
  const h = await harness();
  try {
    await enableOnlineDevice(h);
    const submissions = trackSubmissions(h.gateway);
    const { provider } = mountProvider(h.gateway);
    const run = await provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "pending");
    const resultPromise = run.result;
    await run.dispose();
    const result = await resultPromise;
    assert.equal(result.stopReason, "aborted");
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");

    // The queued task was cancelled, not left for the device to pick up later.
    const pulled = await h.device("pull", { capacity: 1 });
    assert.equal(pulled.status, 200);
    assert.deepEqual(pulled.body.result.tasks, []);
    assert.equal(submissions.count, 1);
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");
  } finally {
    await h.close();
  }
});

test("real gateway + provider: aborting the caller signal cancels a queued task", async () => {
  const h = await harness();
  try {
    await enableOnlineDevice(h);
    const { provider } = mountProvider(h.gateway);
    const controller = new AbortController();
    const run = await provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: controller.signal,
    });
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "pending");
    controller.abort();
    const result = await run.result;
    assert.equal(result.stopReason, "aborted");
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");
  } finally {
    await h.close();
  }
});

test("real gateway + provider: cancelling a running task rejects a late report and stays cancelled", async () => {
  const h = await harness();
  try {
    await enableOnlineDevice(h);
    const { provider } = mountProvider(h.gateway);
    const run = await provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    const envelope = await pullOne(h);
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "running");
    const resultPromise = run.result;
    await run.dispose();
    const result = await resultPromise;
    assert.equal(result.stopReason, "aborted");
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");

    // The device keeps running the branch and reports late. The lease was released by cancel, so
    // the report is refused and the task is not resurrected as done.
    const late = await h.device("report", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "too late" },
    });
    assert.equal(late.status, 200);
    assert.equal(late.body.result.accepted, false);
    assert.match(late.body.result.reason, /lease is not live/);
    const stored = await h.gateway.tasks.get(run.id);
    assert.equal(stored?.state, "cancelled");
    assert.equal(stored?.outcome?.kind, "cancelled");
  } finally {
    await h.close();
  }
});

test("real gateway + provider: aborting the caller signal cancels the running task and refuses its result", async () => {
  const h = await harness();
  try {
    await enableOnlineDevice(h);
    const { provider } = mountProvider(h.gateway);
    const controller = new AbortController();
    const run = await provider.start({
      prompt: PROMPT,
      parent: PARENT,
      signal: controller.signal,
    });
    const envelope = await pullOne(h);
    controller.abort();
    const result = await run.result;
    assert.equal(result.stopReason, "aborted");
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");

    const late = await h.device("report", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "aborted result must not come back" },
    });
    assert.equal(late.status, 200);
    assert.equal(late.body.result.accepted, false);
    assert.equal((await h.gateway.tasks.get(run.id))?.state, "cancelled");
  } finally {
    await h.close();
  }
});
