import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SqliteTaskStore } from "@astronexus/dsh-domain/executor/sqlite-store.ts";
import { apply, inject } from "@astronexus/dsh-plugin-permission";

const T0 = 1_000_000;
const OWNER_PATH = "/_astronexus/permissions";
const OWNER_PEER = { principal: { kind: "owner" } };
const LEASE_TTL_MS = 60_000;
const DEVICE_METHODS = [
  "permission.authorize",
  "permission.cancel",
  "permission.context",
  "permission.end",
  "permission.wait",
];
const INTENT = {
  what: "在 example-pc 上跑 shell",
  why: "跑数据库迁移并读回结果",
  how: ["npm run migrate"],
  risk: "会改 schema 文件，可用 git 回滚",
  fallback: "只列出将执行的命令",
};

function authorizeBody(taskId, leaseId, overrides = {}) {
  const body = {
    taskId,
    leaseId,
    clientRequestId: "client-1",
    callId: "call-1",
    capability: "dsh.tool.bash",
    scope: { cwd: "/srv/acme-api" },
    intent: INTENT,
    requested: "permanent",
    ...overrides,
  };
  if (overrides.scope === null) delete body.scope;
  return body;
}

function fakeDomainService({ bindings = {}, defaultDomainId = "default" } = {}) {
  return {
    defaultDomainId,
    config: { defaultDomainId, domains: [] },
    listDomains: () => [],
    getDomain: () => undefined,
    sessionDomain: (sessionId) => {
      const domainId = bindings[sessionId];
      if (domainId === undefined) return undefined;
      return {
        sessionId,
        domainId,
        source: domainId === "quarantine" ? "quarantine" : "owner",
        parentSessionId: null,
        scheduleId: null,
        createdAt: 1,
        updatedAt: 1,
      };
    },
  };
}

/** Seed one permanent grant and one recorded use for the given origin session/domain. */
async function usePermanentGrant(
  h,
  { agentId = "example-pc", sessionId, domainId, capability, tag },
) {
  const { task, lease } = await h.startTask({
    agentId,
    originSessionId: sessionId,
    ...(domainId === undefined ? {} : { domainId }),
  });
  const pending = await h.callDevice(
    "permission.authorize",
    agentId,
    authorizeBody(task.taskId, lease.leaseId, {
      capability,
      requested: "permanent",
      clientRequestId: `${tag}-request`,
    }),
  );
  assert.equal(pending.status, "pending");
  const answered = await h.owner("POST", "/answer", {
    body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
  });
  assert.equal(answered.status, 200);
  const delivered = await h.callDevice("permission.wait", agentId, {
    taskId: task.taskId,
    leaseId: lease.leaseId,
    requestId: pending.requestId,
  });
  assert.equal(delivered.status, "granted");
  h.advance(10);
  const used = await h.callDevice(
    "permission.authorize",
    agentId,
    authorizeBody(task.taskId, lease.leaseId, {
      capability,
      requested: "permanent",
      clientRequestId: `${tag}-use`,
    }),
  );
  assert.equal(used.status, "granted");
  await h.tasks.report(lease.leaseId, { kind: "done", summary: "usage seeded" }, h.now());
  return { task, lease, grantId: delivered.grantId };
}

/**
 * End-to-end harness: one real SQLite file shared by the real task store and the permission
 * plugin's store, plus a captured gateway hook, a fake web server route table, and a real HTTP
 * server for the owner API.
 */
async function harness(options = {}) {
  const {
    config = {},
    useInject = false,
    withWebServer = true,
    leaseTtlMs = LEASE_TTL_MS,
    realtime = false,
    extraServices = {},
  } = options;
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-plugin-"));
  const dbPath = join(dir, "memory.db");
  const wallStart = Date.now();
  let now = T0;
  const clock = realtime ? () => now + (Date.now() - wallStart) : () => now;
  const tasks = new SqliteTaskStore(dbPath, { now: clock, leaseTtlMs });

  const services = new Map();
  const deviceMethods = new Map();
  const revocationListeners = new Set();
  const routes = [];
  const listeners = new Map();
  const disposers = [];
  const tools = [];
  const injectWaiters = [];
  let currentPeer = OWNER_PEER;
  let server;

  const gateway = {
    tasks,
    leaseTtlMs,
    staleAfterMs: 5 * 60_000,
    inbound: true,
    registerDeviceMethod(method, handler) {
      if (deviceMethods.has(method)) throw new Error(`device method already registered: ${method}`);
      deviceMethods.set(method, handler);
      return () => {
        if (deviceMethods.get(method) === handler) deviceMethods.delete(method);
      };
    },
    registerDeviceRevocationListener(listener) {
      if (typeof listener !== "function") {
        throw new Error("device revocation listener must be a function");
      }
      revocationListeners.add(listener);
      return () => {
        revocationListeners.delete(listener);
      };
    },
  };
  const webServer = {
    register(registration) {
      routes.push(registration);
      return () => {
        const index = routes.indexOf(registration);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  };

  function runInjections() {
    for (let index = injectWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = injectWaiters[index];
      if (!waiter.deps.every((dep) => services.has(dep))) continue;
      injectWaiters.splice(index, 1);
      const scope = {
        effect: (fn) => ctx.effect(fn),
        get: (name) => ctx.get(name),
      };
      for (const dep of waiter.deps) scope[dep] = services.get(dep);
      waiter.callback(scope);
    }
  }

  const ctx = {
    get(name) {
      return services.get(name);
    },
    provide(name, service) {
      services.set(name, service);
      runInjections();
      return () => {
        services.delete(name);
      };
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
      };
    },
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
  };
  if (useInject) {
    ctx.inject = (deps, callback) => {
      injectWaiters.push({ deps: [...deps], callback });
      runInjections();
    };
  }

  for (const [name, service] of Object.entries(extraServices)) services.set(name, service);
  services.set("astronexusGateway", gateway);
  if (withWebServer) services.set("webServer", webServer);

  apply(ctx, {
    dbPath,
    now: clock,
    requestTtlMs: 60_000,
    singleMaxAgeMs: 120_000,
    waitPollMs: 5,
    waitDefaultMs: 100,
    waitMaxMs: 500,
    debug: false,
    ...config,
  });

  server = createServer((req, res) => {
    const path = String(req.url ?? "").split("?")[0];
    const route = pickRoute(routes, path);
    if (route === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no route");
      return;
    }
    void Promise.resolve(route.handler(req, res, currentPeer)).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { message: "internal error" } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  async function callDevice(method, agentId, body) {
    const handler = deviceMethods.get(method);
    if (handler === undefined) throw new Error(`device method not registered: ${method}`);
    return handler({ agentId, method, body });
  }

  async function owner(method, route, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    let body;
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.body);
    } else if (options.rawBody !== undefined) {
      headers["content-type"] = "application/json";
      body = options.rawBody;
    }
    const response = await fetch(`${origin}${OWNER_PATH}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, headers: response.headers, text, body: parsed };
  }

  async function startTask(options = {}) {
    const {
      agentId = "example-pc",
      originSessionId = "session-1",
      deadlineAt,
      objective = "probe /srv/acme-api",
      domainId,
      workspaceId,
    } = options;
    const task = await tasks.submit({
      agentId,
      objective,
      ...(domainId === undefined ? {} : { domainId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(originSessionId === null || originSessionId === undefined ? {} : { originSessionId }),
      ...(deadlineAt === undefined ? {} : { deadlineAt }),
    });
    const envelopes = await tasks.claim({ agentId, capacity: 1, now: clock(), leaseTtlMs });
    const envelope = envelopes[0];
    if (envelope === undefined) throw new Error("task was not claimed");
    return { task, lease: envelope.lease };
  }

  return {
    dbPath,
    gateway,
    webServer,
    services,
    deviceMethods,
    revocationListeners,
    routes,
    tools,
    listeners,
    origin,
    tasks,
    leaseTtlMs,
    callDevice,
    owner,
    startTask,
    now: clock,
    advance(ms) {
      now += ms;
    },
    setPeer(peer) {
      currentPeer = peer;
    },
    async emit(event, ...args) {
      const list = listeners.get(event) ?? [];
      for (const listener of [...list]) await listener(...args);
    },
    async emitDeviceRevocation(event) {
      for (const listener of [...revocationListeners]) await listener(event);
    },
    addWebServer() {
      ctx.provide("webServer", webServer);
    },
    provideService(name, service) {
      return ctx.provide(name, service);
    },
    async close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // best-effort cleanup
        }
      }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await tasks.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function pickRoute(routes, path) {
  let best;
  for (const route of routes) {
    if (route.kind === "exact") {
      if (path === route.path) return route;
      continue;
    }
    if (path === route.path || path.startsWith(`${route.path}/`)) {
      if (best === undefined || route.path.length > best.path.length) best = route;
    }
  }
  return best;
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("one read-only usage model tool, new service shape, device methods and required-auth owner route", async () => {
  const h = await harness();
  try {
    assert.deepEqual(inject, ["tools"], "only the model tool registry is a hard dependency");
    assert.equal(h.tools.length, 1, "only the read-only usage tool may be registered");
    assert.equal(h.tools[0]?.name, "permission_usage_list");
    assert.equal(
      JSON.stringify(h.tools[0]?.output?.schema ?? {}).includes('"anyOf"'),
      false,
      "DSH tool schema subset does not support anyOf",
    );
    for (const forbidden of ["permission_request", "permission_answer", "permission_list"]) {
      assert.equal(
        h.tools.some((tool) => tool.name === forbidden),
        false,
        `${forbidden} must not be a model tool`,
      );
    }
    assert.equal(
      h.listeners.get("tools/pre-execute"),
      undefined,
      "the read-only usage tool must not be gated by an approval hook",
    );
    assert.deepEqual([...h.deviceMethods.keys()].sort(), DEVICE_METHODS);
    assert.equal(h.deviceMethods.has("permission.answer"), false, "devices cannot answer");

    const service = h.services.get("astronexusPermissions");
    assert.ok(service);
    for (const method of [
      "authorize",
      "wait",
      "context",
      "end",
      "cancel",
      "revoke",
      "revokeDevice",
      "expire",
      "pending",
      "requests",
      "grants",
      "usage",
      "closeSession",
      "closeTask",
      "onUserMessage",
      "getRequest",
      "getGrant",
    ]) {
      assert.equal(typeof service[method], "function", `${method} must be exposed`);
    }
    assert.equal(service.check, undefined);
    assert.equal(service.consume, undefined);
    assert.equal(service.request, undefined);
    assert.equal(service.answer, undefined, "answer must only be reachable through the owner route");
    assert.equal(h.revocationListeners.size, 1, "the plugin listens for gateway device revocations");

    assert.equal(h.routes.length, 1);
    assert.equal(h.routes[0].path, OWNER_PATH);
    assert.equal(h.routes[0].kind, "prefix");
    assert.equal(h.routes[0].auth, "required");
    assert.notEqual(h.routes[0].auth, "anonymous");
  } finally {
    await h.close();
  }
});

test("optional injection waits for webServer without blocking the store, service or device methods", async () => {
  const h = await harness({ useInject: true, withWebServer: false });
  try {
    assert.equal(h.routes.length, 0);
    assert.ok(h.services.get("astronexusPermissions"));
    assert.deepEqual([...h.deviceMethods.keys()].sort(), DEVICE_METHODS);
    h.addWebServer();
    assert.equal(h.routes.length, 1);
    assert.equal(h.routes[0].auth, "required");
  } finally {
    await h.close();
  }
});

test("the legacy no-inject test host still gets device methods even without a webServer", async () => {
  const h = await harness({ useInject: false, withWebServer: false });
  try {
    assert.equal(h.routes.length, 0);
    assert.ok(h.services.get("astronexusPermissions"));
    assert.deepEqual([...h.deviceMethods.keys()].sort(), DEVICE_METHODS);
  } finally {
    await h.close();
  }
});

test("a gateway device revocation withdraws that device's grants and pending requests, and the listener is disposed", async () => {
  const h = await harness();
  try {
    const examplePc = await h.startTask({ agentId: "example-pc", originSessionId: "session-1" });
    const make = (started, capability, clientRequestId) =>
      authorizeBody(started.task.taskId, started.lease.leaseId, {
        capability,
        clientRequestId,
      });

    // example-pc: one active permanent grant and one still-pending request.
    const permanent = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make(examplePc, "cap.permanent", "device-revoke-permanent"),
    );
    assert.equal(permanent.status, "pending");
    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: permanent.requestId, decision: "grant", kind: "permanent" },
      })).status,
      200,
    );
    const permanentWait = await h.callDevice("permission.wait", "example-pc", {
      taskId: examplePc.task.taskId,
      leaseId: examplePc.lease.leaseId,
      requestId: permanent.requestId,
    });
    assert.equal(permanentWait.status, "granted");
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make(examplePc, "cap.pending", "device-revoke-pending"),
    );
    assert.equal(pending.status, "pending");

    // A different device is not touched by example-pc's revocation.
    const desktop = await h.startTask({ agentId: "desktop", originSessionId: "session-1" });
    const desktopRequest = await h.callDevice(
      "permission.authorize",
      "desktop",
      make(desktop, "cap.desktop", "device-revoke-desktop"),
    );
    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: desktopRequest.requestId, decision: "grant", kind: "permanent" },
      })).status,
      200,
    );
    const desktopWait = await h.callDevice("permission.wait", "desktop", {
      taskId: desktop.task.taskId,
      leaseId: desktop.lease.leaseId,
      requestId: desktopRequest.requestId,
    });
    assert.equal(desktopWait.status, "granted");

    const service = h.services.get("astronexusPermissions");
    assert.equal(h.revocationListeners.size, 1);
    const revokedAt = h.now() + 5;
    const event = {
      agentId: "example-pc",
      label: "Example Device",
      kind: "device",
      source: "paired",
      revokedAt,
      reason: "stolen",
    };
    await h.emitDeviceRevocation(event);

    const revokedGrant = service.getGrant(permanentWait.grantId);
    assert.equal(revokedGrant.revokedAt, revokedAt);
    assert.equal(revokedGrant.revokedBy, "device-revocation");
    assert.equal(revokedGrant.revokeReason, "stolen");
    const cancelledRequest = service.getRequest(pending.requestId);
    assert.equal(cancelledRequest.status, "cancelled");
    assert.equal(cancelledRequest.cancelledAt, revokedAt);
    assert.equal(cancelledRequest.cancelledBy, "device-revocation");
    assert.equal(cancelledRequest.cancelReason, "stolen");

    // The other device keeps its grant and can still authorize.
    assert.equal(service.getGrant(desktopWait.grantId).revokedAt, null);
    assert.equal(
      (await h.callDevice(
        "permission.authorize",
        "desktop",
        make(desktop, "cap.desktop", "device-revoke-desktop-after"),
      )).status,
      "granted",
    );

    // A fresh request under the same agentId cannot resurrect the revoked grant.
    const fresh = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make(examplePc, "cap.permanent", "device-revoke-after"),
    );
    assert.equal(fresh.status, "pending");
    assert.notEqual(fresh.requestId, permanent.requestId);

    // A duplicate event is idempotent and preserves the first revocation audit.
    await h.emitDeviceRevocation({ ...event, revokedAt: revokedAt + 1_000, reason: "again" });
    assert.equal(service.getGrant(permanentWait.grantId).revokedAt, revokedAt);
    assert.equal(service.getGrant(permanentWait.grantId).revokeReason, "stolen");
  } finally {
    await h.close();
  }
  assert.equal(h.revocationListeners.size, 0, "disposing the plugin removes the revocation listener");
});

test("authorize uses the token agentId and task origin session, ignores forged identity and clamps TTL to the task deadline", async () => {
  const h = await harness();
  try {
    const deadlineAt = T0 + 5_000;
    const { task, lease } = await h.startTask({ deadlineAt });
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.permanent",
      scope: { cwd: "/srv/acme-api", host: "example-pc" },
      // These are ignored: identity must come from the token/task row, never the body.
      agentId: "attacker",
      deviceId: "attacker",
      sessionId: "forged-session",
      expiresAt: T0 + 1,
    });
    const first = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(first.status, "pending");
    assert.ok(first.requestId);
    const retry = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(retry.status, "pending");
    assert.equal(retry.requestId, first.requestId, "authorize is idempotent per task/lease/clientRequestId");

    const request = h.services.get("astronexusPermissions").getRequest(first.requestId);
    assert.equal(request.sessionId, "session-1");
    assert.equal(request.deviceId, "example-pc");
    assert.equal(request.taskId, task.taskId);
    assert.equal(request.leaseId, lease.leaseId);
    assert.equal(request.clientRequestId, "client-1");
    assert.equal(request.callId, "call-1");
    assert.equal(request.capability, "cap.permanent");
    assert.deepEqual(request.scope, { cwd: "/srv/acme-api", host: "example-pc" });
    assert.deepEqual(request.intent, INTENT);
    assert.equal(request.requested, "permanent");
    assert.equal(request.status, "pending");
    assert.equal(request.expiresAt, deadlineAt, "body expiresAt is ignored; task deadline is authoritative");

    // Absent scope stays absent in the store and in the owner pending view.
    const noScope = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "client-no-scope",
        capability: "cap.no-scope",
        scope: null,
      }),
    );
    const noScopeRequest = h.services.get("astronexusPermissions").getRequest(noScope.requestId);
    assert.equal("scope" in noScopeRequest, false);
    const pending = await h.owner("GET", "/pending?sessionId=session-1");
    assert.equal(pending.status, 200);
    const view = pending.body.requests.find((item) => item.requestId === noScope.requestId);
    assert.ok(view);
    assert.equal("scope" in view, false);
  } finally {
    await h.close();
  }
});

test("device methods reject tasks for other devices, unknown tasks, mismatched leases, missing origin sessions and past deadlines", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask({ deadlineAt: T0 + 10_000 });
    const body = authorizeBody(task.taskId, lease.leaseId, { capability: "cap.guard" });

    await assert.rejects(
      () => h.callDevice("permission.authorize", "desktop", body),
      /does not belong to this device/,
    );
    await assert.rejects(
      () => h.callDevice("permission.authorize", "example-pc", { ...body, taskId: "task_missing" }),
      /task is unknown/,
    );

    // A live lease that belongs to a different task.
    const other = await h.startTask({ agentId: "desktop", originSessionId: "session-2" });
    await assert.rejects(
      () =>
        h.callDevice("permission.authorize", "example-pc", {
          ...body,
          leaseId: other.lease.leaseId,
        }),
      /lease does not match task/,
    );

    // A task submitted without an origin session cannot be used by the new channel.
    const noSession = await h.startTask({ agentId: "tablet", originSessionId: null });
    await assert.rejects(
      () =>
        h.callDevice(
          "permission.authorize",
          "tablet",
          authorizeBody(noSession.task.taskId, noSession.lease.leaseId, {
            capability: "cap.guard",
            sessionId: "forged-session",
          }),
        ),
      /origin session/,
    );

    // The task deadline is enforced even though the lease is still live.
    h.advance(10_001);
    await assert.rejects(() => h.callDevice("permission.authorize", "example-pc", body), /deadline/);

    // Error messages never echo a token/body secret.
    const secret = "super-secret-device-token-123";
    await assert.rejects(
      () =>
        h.callDevice("permission.authorize", "example-pc", {
          ...body,
          capability: "",
          token: secret,
        }),
      (error) => {
        assert.equal(String(error.message).includes(secret), false);
        return true;
      },
    );
  } finally {
    await h.close();
  }
});

test("device methods reject expired leases, released leases, stale attempts and terminal tasks", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, { capability: "cap.guard2" });
    h.advance(h.leaseTtlMs + 1);
    await assert.rejects(() => h.callDevice("permission.authorize", "example-pc", body), /expired/);

    // Reap and re-claim: the old lease id must not be usable on the new attempt.
    await h.tasks.reapExpired(h.now());
    const claimed = await h.tasks.claim({
      agentId: "example-pc",
      capacity: 1,
      now: h.now(),
      leaseTtlMs: h.leaseTtlMs,
    });
    const refreshed = claimed[0];
    assert.ok(refreshed);
    assert.equal(refreshed.lease.attempt, 2);
    await assert.rejects(
      () => h.callDevice("permission.authorize", "example-pc", body),
      /lease is not active/,
    );

    const accepted = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, leaseId: refreshed.lease.leaseId },
    );
    assert.equal(accepted.status, "pending");

    await h.tasks.report(refreshed.lease.leaseId, { kind: "done", summary: "done" }, h.now());
    await assert.rejects(
      () =>
        h.callDevice("permission.authorize", "example-pc", {
          ...body,
          leaseId: refreshed.lease.leaseId,
        }),
      /not running/,
    );
  } finally {
    await h.close();
  }
});

test("device authorize rejects malformed intent types instead of coercing them to strings", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const base = authorizeBody(task.taskId, lease.leaseId, { capability: "cap.intent" });
    const badIntents = [
      { what: {}, why: "because" },
      { what: "ask", why: ["because"] },
      { what: "ask", why: "because", how: "one step" },
      { what: "ask", why: "because", how: ["ok", 7] },
      { what: "ask", why: "because", risk: 1 },
      { what: "ask", why: "because", fallback: [] },
      { what: " ", why: "because" },
    ];
    for (const [index, intent] of badIntents.entries()) {
      await assert.rejects(
        () =>
          h.callDevice("permission.authorize", "example-pc", {
            ...base,
            intent,
          }),
        /intent/,
        `malformed HTTP intent case ${index}`,
      );
    }
    assert.equal(
      h.services.get("astronexusPermissions").pending("session-1").length,
      0,
      "rejected intents must not create a pending request",
    );

    const accepted = await h.callDevice("permission.authorize", "example-pc", {
      ...base,
      intent: {
        what: "ask",
        why: "because",
        how: ["one step"],
        risk: "low",
        fallback: "skip",
      },
    });
    assert.equal(accepted.status, "pending");
    assert.deepEqual(
      h.services.get("astronexusPermissions").getRequest(accepted.requestId).intent,
      {
        what: "ask",
        why: "because",
        how: ["one step"],
        risk: "low",
        fallback: "skip",
      },
    );
  } finally {
    await h.close();
  }
});

test("permanent path: pending -> owner answer -> wait -> automatic allow; revoke stops the next authorize", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.permanent",
      scope: { cwd: "/srv/permanent" },
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(pending.status, "pending");

    const pendingResponse = await h.owner("GET", "/pending?sessionId=session-1", {
      headers: { authorization: "Bearer very-secret-owner-token" },
    });
    assert.equal(pendingResponse.status, 200);
    assert.equal(pendingResponse.body.ok, true);
    const listed = pendingResponse.body.requests.find((item) => item.requestId === pending.requestId);
    assert.ok(listed);
    assert.equal(listed.sessionId, "session-1");
    assert.equal(listed.deviceId, "example-pc");
    assert.equal(listed.taskId, task.taskId);
    assert.equal(listed.capability, "cap.permanent");
    assert.deepEqual(listed.scope, { cwd: "/srv/permanent" });
    assert.equal(listed.intent.what, INTENT.what);
    assert.equal(listed.intent.why, INTENT.why);
    assert.equal(listed.requested, "permanent");
    assert.equal(listed.status, "pending");
    assert.equal(typeof listed.createdAt, "number");
    assert.ok(listed.expiresAt > listed.createdAt);
    assert.equal(pendingResponse.text.includes("very-secret-owner-token"), false);

    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    assert.deepEqual(answered.body, { ok: true });
    const storedRequest = h.services.get("astronexusPermissions").getRequest(pending.requestId);
    assert.equal(storedRequest.answeredBy, "owner");
    assert.match(storedRequest.approvalId, /^appr_/);

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "granted");
    assert.equal(decision.kind, "permanent");

    const again = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, clientRequestId: "client-2" },
    );
    assert.equal(again.status, "granted");
    assert.equal(again.kind, "permanent");
    assert.equal(again.grantId, decision.grantId);

    const grants = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(grants.status, 200);
    assert.equal(grants.body.grants.length, 1);
    const grantView = grants.body.grants[0];
    assert.equal(grantView.grantId, decision.grantId);
    assert.equal(grantView.requestId, pending.requestId);
    assert.equal(grantView.sessionId, "session-1");
    assert.equal(grantView.deviceId, "example-pc");
    assert.equal(grantView.capability, "cap.permanent");
    assert.deepEqual(grantView.scope, { cwd: "/srv/permanent" });
    assert.equal(grantView.kind, "permanent");
    assert.equal(grantView.createdAt, T0);
    assert.equal(grantView.usedAt, null);
    assert.equal(grantView.revokedAt, null);
    assert.equal(grantView.revokeReason, null);
    assert.equal(grantView.expiresAt, null);
    assert.equal(grantView.state, "active");

    const revoked = await h.owner("POST", "/revoke", { body: { grantId: decision.grantId } });
    assert.equal(revoked.status, 200);
    const afterRevoke = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(afterRevoke.body.grants[0].state, "revoked");
    assert.equal(afterRevoke.body.grants[0].revokeReason, "owner revoked permission");
    assert.notEqual(afterRevoke.body.grants[0].revokedAt, null);

    const next = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, clientRequestId: "client-3" },
    );
    assert.equal(next.status, "pending", "a revoked grant must not allow the next authorize");
  } finally {
    await h.close();
  }
});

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

async function waitUntil(predicate, timeoutMs = 1000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function streamDataEvents(text) {
  return text
    .split("\n\n")
    .filter((frame) => frame.startsWith("event: permissions\n"))
    .map((frame) => JSON.parse(frame.slice(frame.indexOf("data: ") + 6)));
}

test("owner SSE stream sends an initial snapshot, pushes only changes and cleans up on close", async () => {
  const h = await harness({ config: { streamPollMs: 5, streamHeartbeatMs: 100_000 } });
  try {
    const handler = h.routes[0].handler;

    const denied = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream?sessionId=session-1`, method: "GET" },
      denied,
      { principal: { kind: "device" } },
    );
    assert.equal(denied.status, 403);
    assert.equal(denied.headers["content-type"], "application/json");

    const res = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream?sessionId=session-1`, method: "GET" },
      res,
      OWNER_PEER,
    );
    assert.equal(res.status, 200);
    assert.match(res.headers["content-type"], /^text\/event-stream/);
    assert.equal(res.headers["cache-control"], "no-cache, no-transform");
    const initial = streamDataEvents(res.text);
    assert.equal(initial.length, 1);
    assert.deepEqual(initial[0], { pending: [], grants: [], requests: [], usage: [] });

    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, { capability: "cap.stream" }),
    );
    assert.equal(pending.status, "pending");
    await waitUntil(() => streamDataEvents(res.text).length === 2);
    const changed = streamDataEvents(res.text)[1];
    assert.equal(changed.pending.length, 1);
    assert.equal(changed.pending[0].requestId, pending.requestId);

    // Unchanged polls do not push duplicates.
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(streamDataEvents(res.text).length, 2);

    // Disconnect releases the timers: later state changes produce no further writes.
    res.emit("close");
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(res.text.split("event: permissions").length - 1, 2);
  } finally {
    await h.close();
  }
});

test("owner SSE stream pushes when a standing grant is used without a new request", async () => {
  const h = await harness({ config: { streamPollMs: 5, streamHeartbeatMs: 100_000 } });
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "stream-first",
        requested: "permanent",
      }),
    );
    assert.equal(pending.status, "pending");
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const delivered = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(delivered.status, "granted");
    assert.equal(h.services.get("astronexusPermissions").usage("session-1").length, 1);

    const handler = h.routes[0].handler;
    const res = new FakeStreamResponse();
    await handler(
      { url: `${OWNER_PATH}/stream?sessionId=session-1`, method: "GET" },
      res,
      OWNER_PEER,
    );
    const initial = streamDataEvents(res.text);
    assert.equal(initial.length, 1);
    assert.equal(initial[0].usage.length, 1);
    assert.equal(initial[0].pending.length, 0);
    assert.equal(initial[0].grants.length, 1);
    assert.equal(initial[0].requests.length, 1);

    h.advance(10);
    const used = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "stream-second",
        requested: "permanent",
      }),
    );
    assert.equal(used.status, "granted");
    await waitUntil(() => streamDataEvents(res.text).length === 2);
    const changed = streamDataEvents(res.text)[1];
    assert.equal(changed.usage.length, 2);
    assert.equal(changed.usage[0].clientRequestId, "stream-second");
    assert.equal(changed.usage[0].requestId, null);
    assert.equal(changed.pending.length, 0, "a standing-grant use creates no new request");
    assert.equal(changed.grants.length, 1);
    assert.equal(changed.requests.length, 1);
    res.emit("close");
  } finally {
    await h.close();
  }
});

test("owner usage route is owner-only, session-scoped, filterable and bounded", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "usage-first",
        requested: "permanent",
      }),
    );
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const delivered = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(delivered.status, "granted");
    h.advance(10);
    const used = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "usage-second",
        callId: "call-2",
        requested: "permanent",
      }),
    );
    assert.equal(used.status, "granted");

    const response = await h.owner("GET", "/usage?sessionId=session-1");
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.equal(response.body.usage.length, 2);
    const [newest, oldest] = response.body.usage;
    assert.equal(newest.clientRequestId, "usage-second");
    assert.equal(newest.requestId, null);
    assert.equal(newest.source, "authorize");
    assert.equal(newest.callId, "call-2");
    assert.equal(newest.grantId, oldest.grantId);
    assert.equal(newest.deviceId, "example-pc");
    assert.equal(newest.capability, "dsh.tool.bash");
    assert.deepEqual(newest.scope, { cwd: "/srv/acme-api" });
    assert.equal(newest.kind, "permanent");
    assert.equal(newest.grantedBy, "owner");
    assert.ok(newest.approvalId);
    assert.equal(newest.taskId, task.taskId);
    assert.equal(newest.leaseId, lease.leaseId);
    assert.equal(oldest.clientRequestId, "usage-first");
    assert.equal(oldest.requestId, pending.requestId);
    assert.equal(oldest.source, "wait");
    assert.equal(oldest.callId, "call-1");
    assert.equal(oldest.usedAt, T0);
    assert.equal(newest.usedAt, T0 + 10);

    const limited = await h.owner("GET", "/usage?sessionId=session-1&limit=1");
    assert.equal(limited.status, 200);
    assert.equal(limited.body.usage.length, 1);
    assert.equal(limited.body.usage[0].clientRequestId, "usage-second");

    const byGrant = await h.owner(
      "GET",
      `/usage?sessionId=session-1&grantId=${encodeURIComponent(newest.grantId)}`,
    );
    assert.equal(byGrant.status, 200);
    assert.equal(byGrant.body.usage.length, 2);

    const byDevice = await h.owner("GET", "/usage?sessionId=session-1&deviceId=example-pc");
    assert.equal(byDevice.status, 200);
    assert.equal(byDevice.body.usage.length, 2);
    const otherDevice = await h.owner("GET", "/usage?sessionId=session-1&deviceId=other-pc");
    assert.equal(otherDevice.status, 200);
    assert.equal(otherDevice.body.usage.length, 0);
    const otherSession = await h.owner("GET", "/usage?sessionId=session-2");
    assert.equal(otherSession.status, 200);
    assert.equal(otherSession.body.usage.length, 0);

    assert.equal((await h.owner("GET", "/usage")).status, 400);
    assert.equal((await h.owner("GET", "/usage?sessionId=session-1&limit=0")).status, 400);
    assert.equal((await h.owner("GET", "/usage?sessionId=session-1&grantId=")).status, 400);
    const wrongMethod = await h.owner("POST", "/usage?sessionId=session-1");
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET");

    h.setPeer({ principal: { kind: "device" } });
    assert.equal((await h.owner("GET", "/usage?sessionId=session-1")).status, 403);
    h.setPeer(OWNER_PEER);

    assert.equal(h.services.get("astronexusPermissions").usage("session-1").length, 2);
  } finally {
    await h.close();
  }
});

test("audit chain: task, origin session, request and grant stay linked through answer and completion", async () => {
  const h = await harness();
  try {
    const originSessionId = "session-cloud-link";
    const { task, lease } = await h.startTask({ originSessionId });
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.audit-link",
        clientRequestId: "audit-link",
        callId: "call-audit-link",
      }),
    );
    assert.equal(pending.status, "pending");
    const service = h.services.get("astronexusPermissions");
    const request = service.getRequest(pending.requestId);
    assert.equal(request.sessionId, originSessionId);
    assert.equal(request.sessionId, (await h.tasks.get(task.taskId))?.originSessionId);
    assert.equal(request.deviceId, "example-pc");
    assert.equal(request.taskId, task.taskId);
    assert.equal(request.leaseId, lease.leaseId);
    assert.equal(request.clientRequestId, "audit-link");
    assert.equal(request.callId, "call-audit-link");
    assert.equal(request.status, "pending");
    assert.equal(typeof request.createdAt, "number");
    assert.equal((await h.tasks.get(task.taskId))?.agentId, "example-pc");

    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "granted");
    const grant = service.getGrant(decision.grantId);
    assert.equal(grant.requestId, pending.requestId);
    assert.equal(grant.sessionId, originSessionId);
    assert.equal(grant.deviceId, "example-pc");
    assert.equal(grant.grantedBy, "owner");
    assert.equal(grant.approvalId, service.getRequest(pending.requestId).approvalId);
    assert.notEqual(grant.approvalId, null);
    assert.equal(typeof grant.createdAt, "number");

    // Completing the delegated task must not erase the record that ties the human decision to
    // the cloud conversation and device task it was made for.
    const reported = await h.tasks.report(
      lease.leaseId,
      { kind: "done", summary: "link-ok" },
      h.now(),
    );
    assert.equal(reported.state, "done");
    assert.equal(reported.originSessionId, originSessionId);
    assert.equal(service.getRequest(pending.requestId).status, "delivered");
    assert.equal(service.getGrant(decision.grantId).requestId, pending.requestId);

    const history = await h.owner("GET", `/requests?sessionId=${originSessionId}`);
    assert.equal(history.status, 200);
    const row = history.body.requests.find((item) => item.requestId === pending.requestId);
    assert.ok(row);
    assert.equal(row.sessionId, originSessionId);
    assert.equal(row.deviceId, "example-pc");
    assert.equal(row.taskId, task.taskId);
    assert.equal(row.leaseId, lease.leaseId);
    assert.equal(row.answeredBy, "owner");
    assert.equal(row.decision, "grant");
    assert.equal(row.status, "delivered");
  } finally {
    await h.close();
  }
});

test("single path: wait consumes once, a retry sees consumed, and the next authorize needs a new decision", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.single",
      requested: "single",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "single" },
    });
    assert.equal(answered.status, 200);

    const first = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(first.status, "granted");
    assert.equal(first.kind, "single");
    const retry = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(retry.status, "consumed");

    const next = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, clientRequestId: "client-after-single" },
    );
    assert.equal(next.status, "pending", "a consumed single must not authorize another action");

    const grants = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(grants.body.grants.length, 1);
    assert.equal(grants.body.grants[0].state, "consumed");
    assert.equal(grants.body.grants[0].usedAt, T0);
    assert.equal(grants.body.grants[0].kind, "single");
    assert.equal(grants.body.grants[0].expiresAt, T0 + 120_000);
  } finally {
    await h.close();
  }
});

test("task path: the owner can grant for this task only and the device receives the task kind", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.task",
      scope: { paths: ["/srv/outside/report.md"] },
      requested: "task",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(pending.status, "pending");

    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "task" },
    });
    assert.equal(answered.status, 200);

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "granted");
    assert.equal(decision.kind, "task");

    const again = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, clientRequestId: "client-2" },
    );
    assert.equal(again.status, "granted");
    assert.equal(again.kind, "task");
    assert.equal(again.grantId, decision.grantId);
  } finally {
    await h.close();
  }
});

test("outside file requests enforce the rw reason bound and workspace-root rw uses the request reason", async () => {
  const added = [];
  const workspaceService = {
    ownerAddRoot: async (input) => {
      added.push(input);
      return { workspaceId: "ws-1", workspaceName: "acme", changed: true, rootCount: 1 };
    },
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    await assert.rejects(
      () => h.callDevice("permission.authorize", "example-pc", authorizeBody(task.taskId, lease.leaseId, {
        capability: "fs.write",
        scope: { paths: ["/srv/outside/report.md"] },
        intent: { ...INTENT, why: "x".repeat(600) },
        requested: "single",
        clientRequestId: "outside-long-reason",
      })),
      /at most 500 characters/,
    );
    assert.equal(added.length, 0);

    // A request stored before the reason bound still reaches the owner; choosing an rw
    // workspace root then re-validates the reason it would rely on.
    const service = h.services.get("astronexusPermissions");
    const legacy = service.authorize({
      taskId: task.taskId,
      leaseId: lease.leaseId,
      clientRequestId: "outside-legacy-long-reason",
      sessionId: "session-1",
      deviceId: "example-pc",
      capability: "fs.write",
      scope: { paths: ["/srv/outside/report.md"] },
      intent: { ...INTENT, why: "y".repeat(600) },
      requested: "single",
    });
    assert.equal(legacy.status, "pending");
    const refused = await h.owner("POST", "/answer", {
      body: {
        requestId: legacy.requestId,
        decision: "grant",
        kind: "task",
        workspaceRoot: { workspace: "acme", path: "/srv/outside", mode: "rw" },
      },
    });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error.message, /at most 500 characters/);
    assert.equal(added.length, 0);
  } finally {
    await h.close();
  }
});

test("owner can create an empty workspace before adding a requested path", async () => {
  const names = [];
  const inputs = [];
  const workspaceService = {
    list: async () => [{ workspaceId: "ws-fresh", name: "fresh", rootCount: 0 }],
    defaultCloudRoot: () => "/workspace",
    ownerCreateWorkspace: async (input) => {
      const { name } = input;
      inputs.push(input);
      names.push(name);
      return { workspaceId: "ws-fresh", name, created: true, rootCount: 0 };
    },
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const created = await h.owner("POST", "/workspaces", { body: { name: "fresh" } });
    assert.equal(created.status, 200);
    assert.deepEqual(created.body, {
      ok: true,
      workspace: { workspaceId: "ws-fresh", name: "fresh", created: true, rootCount: 0 },
    });
    const listed = await h.owner("GET", "/workspaces");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, {
      ok: true,
      workspaces: [{ workspaceId: "ws-fresh", name: "fresh", rootCount: 0 }],
    });
    const missing = await h.owner("POST", "/workspaces", { body: {} });
    assert.equal(missing.status, 400);
    assert.deepEqual(names, ["fresh"]);
    assert.deepEqual(inputs[0], { name: "fresh", version: 2, cloudRoots: ["/workspace"] });
  } finally {
    await h.close();
  }
});

test("owner can cancel a pending request and the device observes cancelled", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice("permission.authorize", "example-pc", authorizeBody(task.taskId, lease.leaseId, {
      capability: "fs.read",
      scope: { paths: ["/srv/outside/report.md"] },
      requested: "single",
      clientRequestId: "owner-cancel-request",
    }));
    assert.equal(pending.status, "pending");

    const cancelled = await h.owner("POST", "/cancel", {
      body: { requestId: pending.requestId, reason: "user withdrew" },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.request.status, "cancelled");
    assert.equal(cancelled.body.request.cancelledBy, "owner");
    assert.equal(cancelled.body.request.cancelReason, "user withdrew");

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "cancelled");

    const again = await h.owner("POST", "/cancel", { body: { requestId: pending.requestId } });
    assert.equal(again.status, 409);
    const missing = await h.owner("POST", "/cancel", { body: { requestId: "missing-request" } });
    assert.equal(missing.status, 404);
    const noBody = await h.owner("POST", "/cancel", { body: {} });
    assert.equal(noBody.status, 400);
    const listed = await h.owner("GET", "/pending?sessionId=session-1");
    assert.deepEqual(listed.body.requests, []);
  } finally {
    await h.close();
  }
});

test("project-level permission routes and service are removed", async () => {
  const h = await harness();
  try {
    await h.tasks.submit({
      agentId: "example-pc",
      objective: "list projects",
      projectId: "proj-a",
      originSessionId: "session-1",
    });
    assert.equal((await h.owner("GET", "/project-ids")).status, 404);
    assert.equal((await h.owner("GET", "/project-policy?projectId=proj-a")).status, 404);
    assert.equal(
      (await h.owner("POST", "/project-policy", {
        body: { projectId: "proj-a", permission: "key.issue", policy: "deny" },
      })).status,
      404,
    );
    assert.equal(
      typeof h.services.get("astronexusPermissions").projectPermissionPolicy,
      "undefined",
    );
  } finally {
    await h.close();
  }
});

test("workspace bindings flow into permission requests, grants, uses and owner filters", async () => {
  const workspaceService = {
    sessionWorkspace: (sessionId) =>
      sessionId === "session-1"
        ? { sessionId, workspaceId: "ws-1", source: "owner" }
        : undefined,
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "dsh.tool.bash",
        clientRequestId: "workspace-first",
        requested: "permanent",
      }),
    );
    assert.equal(pending.status, "pending");
    const requests = await h.owner("GET", "/requests?sessionId=session-1");
    assert.equal(requests.status, 200);
    assert.equal(requests.body.requests[0].workspaceId, "ws-1");
    assert.equal(requests.body.requests[0].domainId, "default");

    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const grants = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(grants.status, 200);
    assert.equal(grants.body.grants[0].workspaceId, "ws-1");
    assert.equal(grants.body.grants[0].domainId, "default");

    const delivered = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(delivered.status, "granted");
    h.advance(10);
    const used = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "dsh.tool.bash",
        clientRequestId: "workspace-second",
        requested: "permanent",
      }),
    );
    assert.equal(used.status, "granted");

    const scoped = await h.owner("GET", "/usage?sessionId=session-1&workspaceId=ws-1");
    assert.equal(scoped.status, 200);
    assert.equal(scoped.body.usage.length, 2);
    for (const row of scoped.body.usage) {
      assert.equal(row.workspaceId, "ws-1");
      assert.equal(row.domainId, "default");
    }
    assert.equal(
      (await h.owner("GET", "/usage?sessionId=session-1&workspaceId=ws-2")).body.usage.length,
      0,
    );
    assert.equal((await h.owner("GET", "/usage?sessionId=session-1&workspaceId=")).status, 400);

    const service = h.services.get("astronexusPermissions");
    assert.equal(service.usage("session-1", { workspaceId: "ws-1" }).length, 2);
    assert.equal(service.usage("session-1", { workspaceId: "ws-2" }).length, 0);
  } finally {
    await h.close();
  }
});

test("a composed workspace service fails closed when the origin session has no trusted binding", async () => {
  const workspaceService = {
    sessionWorkspace: () => undefined,
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    await assert.rejects(
      () =>
        h.callDevice(
          "permission.authorize",
          "example-pc",
          authorizeBody(task.taskId, lease.leaseId, {
            clientRequestId: "missing-workspace-binding",
          }),
        ),
      /no trusted big workspace/,
    );
  } finally {
    await h.close();
  }
});

test("a task workspace that disagrees with the origin session binding is rejected", async () => {
  const workspaceService = {
    sessionWorkspace: (sessionId) => ({ sessionId, workspaceId: "ws-1", source: "owner" }),
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask({ workspaceId: "ws-other" });
    await assert.rejects(
      () =>
        h.callDevice(
          "permission.authorize",
          "example-pc",
          authorizeBody(task.taskId, lease.leaseId, {
            clientRequestId: "workspace-mismatch",
          }),
        ),
      /does not match the origin session binding/,
    );
  } finally {
    await h.close();
  }
});

test("owner can add a file request's parent to a workspace and grant it for this task", async () => {
  const added = [];
  const removed = [];
  const workspaceService = {
    list: async () => [{ workspaceId: "ws-1", name: "acme", rootCount: 2 }],
    ownerAddRoot: async (input) => {
      added.push(input);
      return { workspaceId: "ws-1", workspaceName: "acme", changed: true, rootCount: 3 };
    },
    ownerRemoveRoot: async (input) => {
      removed.push(input);
      return { workspaceId: "ws-1", changed: true, removed: true, rootCount: 2 };
    },
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "fs.write",
      scope: { paths: ["/srv/outside/report.md"] },
      requested: "single",
      clientRequestId: "add-workspace-1",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(pending.status, "pending");

    const listed = await h.owner("GET", "/workspaces");
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body, {
      ok: true,
      workspaces: [{ workspaceId: "ws-1", name: "acme", rootCount: 2 }],
    });

    const answered = await h.owner("POST", "/answer", {
      body: {
        requestId: pending.requestId,
        decision: "grant",
        kind: "task",
        workspaceRoot: { workspace: "acme", path: "/srv/outside", mode: "rw", name: "outside" },
      },
    });
    assert.equal(answered.status, 200);
    assert.deepEqual(added, [
      { workspace: "acme", device: "example-pc", path: "/srv/outside", mode: "rw", name: "outside" },
    ]);
    assert.equal(removed.length, 0);

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "granted");
    assert.equal(decision.kind, "task");
  } finally {
    await h.close();
  }
});

test("a failed workspace answer rolls back the root and a file itself is not accepted as a root", async () => {
  const added = [];
  const removed = [];
  const workspaceService = {
    list: async () => [{ workspaceId: "ws-1", name: "acme", rootCount: 2 }],
    ownerAddRoot: async (input) => {
      added.push(input);
      return { workspaceId: "ws-1", changed: true, rootCount: 3 };
    },
    ownerRemoveRoot: async (input) => {
      removed.push(input);
      return { workspaceId: "ws-1", removed: true, rootCount: 2 };
    },
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    const base = authorizeBody(task.taskId, lease.leaseId, {
      capability: "fs.write",
      scope: { paths: ["/srv/outside/report.md"] },
      requested: "single",
      clientRequestId: "add-workspace-reject",
    });
    const rejected = await h.callDevice("permission.authorize", "example-pc", base);
    assert.equal(rejected.status, "pending");
    const fileAsRoot = await h.owner("POST", "/answer", {
      body: {
        requestId: rejected.requestId,
        decision: "grant",
        kind: "task",
        workspaceRoot: { workspace: "acme", path: "/srv/outside/report.md", mode: "rw" },
      },
    });
    assert.equal(fileAsRoot.status, 400);
    assert.equal(added.length, 0);

    const second = authorizeBody(task.taskId, lease.leaseId, {
      capability: "fs.write",
      scope: { paths: ["/srv/outside/report.md"] },
      requested: "single",
      clientRequestId: "add-workspace-rollback",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", second);
    assert.equal(pending.status, "pending");
    const firstAnswer = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "single" },
    });
    assert.equal(firstAnswer.status, 200);
    const conflicting = await h.owner("POST", "/answer", {
      body: {
        requestId: pending.requestId,
        decision: "grant",
        kind: "task",
        workspaceRoot: { workspace: "acme", path: "/srv/outside", mode: "rw" },
      },
    });
    assert.equal(conflicting.status, 409);
    assert.equal(added.length, 1);
    assert.deepEqual(removed, [{ workspace: "acme", device: "example-pc", path: "/srv/outside" }]);
  } finally {
    await h.close();
  }
});

test("a directory search target can itself be added to a workspace", async () => {
  const added = [];
  const workspaceService = {
    ownerAddRoot: async (input) => {
      added.push(input);
      return { workspaceId: "ws-1", workspaceName: "acme", changed: true, rootCount: 3 };
    },
  };
  const h = await harness({ extraServices: { astronexusWorkspaces: workspaceService } });
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "fs.read",
      scope: {
        paths: ["/srv/outside/reports"],
        pathKinds: { "/srv/outside/reports": "directory" },
      },
      requested: "single",
      clientRequestId: "add-workspace-directory",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    assert.equal(pending.status, "pending");
    const answered = await h.owner("POST", "/answer", {
      body: {
        requestId: pending.requestId,
        decision: "grant",
        kind: "task",
        workspaceRoot: { workspace: "acme", path: "/srv/outside/reports", mode: "ro" },
      },
    });
    assert.equal(answered.status, 200);
    assert.deepEqual(added, [{
      workspace: "acme",
      device: "example-pc",
      path: "/srv/outside/reports",
      mode: "ro",
    }]);
  } finally {
    await h.close();
  }
});

test("paragraph path: human stopWhen, context obligation, device-scoped end, and next authorize denied", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.paragraph",
      requested: "paragraph",
      stopWhen: "设备建议的停止条件",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);
    const pendingView = await h.owner("GET", "/pending?sessionId=session-1");
    assert.equal(pendingView.body.requests[0].stopWhen, "设备建议的停止条件");

    const missingStop = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "paragraph" },
    });
    assert.equal(missingStop.status, 400);
    assert.equal(missingStop.body.ok, false);
    assert.match(missingStop.body.error.message, /stopWhen/);
    assert.equal(
      h.services.get("astronexusPermissions").getRequest(pending.requestId).status,
      "pending",
      "a rejected answer must not consume the request",
    );

    const answered = await h.owner("POST", "/answer", {
      body: {
        requestId: pending.requestId,
        decision: "grant",
        kind: "paragraph",
        stopWhen: "迁移完成",
      },
    });
    assert.equal(answered.status, 200);

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "granted");
    assert.equal(decision.kind, "paragraph");
    assert.equal(decision.stopWhen, "迁移完成");

    const context = await h.callDevice("permission.context", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      // Device-supplied identity is ignored.
      sessionId: "forged-session",
      deviceId: "attacker",
    });
    assert.equal(context.grants.length, 1);
    assert.equal(context.grants[0].grantId, decision.grantId);
    assert.equal(context.grants[0].capability, "cap.paragraph");
    assert.deepEqual(context.grants[0].scope, { cwd: "/srv/acme-api" });
    assert.equal(context.grants[0].stopWhen, "迁移完成");
    assert.deepEqual(context.grants[0].intent, INTENT);

    // Another device/session cannot end this paragraph.
    const other = await h.startTask({ agentId: "desktop", originSessionId: "session-2" });
    await assert.rejects(
      () =>
        h.callDevice("permission.end", "desktop", {
          grantId: decision.grantId,
          taskId: other.task.taskId,
          leaseId: other.lease.leaseId,
        }),
      /does not belong to this task/,
    );

    const ended = await h.callDevice("permission.end", "example-pc", {
      grantId: decision.grantId,
      taskId: task.taskId,
      leaseId: lease.leaseId,
      reason: "stopWhen reached",
    });
    assert.equal(ended.ok, true);
    assert.notEqual(ended.revokedAt, null);
    const endedGrant = h.services.get("astronexusPermissions").getGrant(decision.grantId);
    assert.equal(endedGrant.revokedBy, "device");
    assert.equal(endedGrant.revokeReason, "device: stopWhen reached");

    const contextAfterEnd = await h.callDevice("permission.context", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
    });
    assert.equal(contextAfterEnd.grants.length, 0);

    const next = await h.callDevice(
      "permission.authorize",
      "example-pc",
      { ...body, clientRequestId: "client-after-paragraph" },
    );
    assert.equal(next.status, "pending");
  } finally {
    await h.close();
  }
});

test("deny is audited and leaves no grant; a conflicting second owner answer is rejected", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const body = authorizeBody(task.taskId, lease.leaseId, {
      capability: "cap.deny",
      requested: "single",
    });
    const pending = await h.callDevice("permission.authorize", "example-pc", body);

    const badKind = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "forever" },
    });
    assert.equal(badKind.status, 400);

    const denied = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "deny" },
    });
    assert.equal(denied.status, 200);

    const decision = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
    });
    assert.equal(decision.status, "denied");
    const stored = h.services.get("astronexusPermissions").getRequest(pending.requestId);
    assert.equal(stored.decision, "deny");
    assert.equal(stored.answeredBy, "owner");
    const grants = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(grants.body.grants.length, 0);
    const pendingList = await h.owner("GET", "/pending?sessionId=session-1");
    assert.equal(pendingList.body.requests.length, 0);

    const second = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(second.status, 409);
    assert.equal(second.body.ok, false);
  } finally {
    await h.close();
  }
});

test("owner request history lists pending and terminal states newest first, bounded, with no token leak", async () => {
  const h = await harness({ config: { requestTtlMs: 1_000 } });
  try {
    const { task, lease } = await h.startTask();
    const make = (capability, clientRequestId, overrides = {}) =>
      authorizeBody(task.taskId, lease.leaseId, { capability, clientRequestId, ...overrides });

    const expired = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.history-expired", "history-expired"),
    );
    h.advance(1_000);
    const denied = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.history-denied", "history-denied", {
        requested: "paragraph",
        stopWhen: "迁移完成",
      }),
    );
    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: denied.requestId, decision: "deny" },
      })).status,
      200,
    );
    h.advance(10);
    const cancelled = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.history-cancelled", "history-cancelled"),
    );
    await h.callDevice("permission.cancel", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: cancelled.requestId,
    });
    h.advance(10);
    const delivered = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.history-delivered", "history-delivered"),
    );
    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: delivered.requestId, decision: "grant", kind: "permanent" },
      })).status,
      200,
    );
    assert.equal(
      (await h.callDevice("permission.wait", "example-pc", {
        taskId: task.taskId,
        leaseId: lease.leaseId,
        requestId: delivered.requestId,
      })).status,
      "granted",
    );
    h.advance(10);
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.history-pending", "history-pending"),
    );

    const response = await h.owner("GET", "/requests?sessionId=session-1", {
      headers: { authorization: "Bearer owner-secret-token" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.deepEqual(
      response.body.requests.map((request) => request.requestId),
      [
        pending.requestId,
        delivered.requestId,
        cancelled.requestId,
        denied.requestId,
        expired.requestId,
      ],
      "newest first, including pending and every terminal row",
    );
    assert.deepEqual(
      response.body.requests.map((request) => request.status),
      ["pending", "delivered", "cancelled", "answered", "expired"],
    );
    for (const request of response.body.requests) {
      for (const field of [
        "requestId",
        "sessionId",
        "deviceId",
        "taskId",
        "capability",
        "scope",
        "intent",
        "requested",
        "stopWhen",
        "createdAt",
        "expiresAt",
        "status",
        "decision",
        "answeredAt",
        "answeredBy",
        "deliveredAt",
      ]) {
        assert.equal(Object.hasOwn(request, field), true, `request history is missing ${field}`);
      }
      assert.equal(request.sessionId, "session-1");
      assert.equal(request.deviceId, "example-pc");
      assert.equal(request.taskId, task.taskId);
      assert.equal(request.leaseId, lease.leaseId);
      assert.equal(Object.hasOwn(request, "approvalId"), false);
      assert.equal(Object.hasOwn(request, "token"), false);
    }
    const deniedView = response.body.requests.find(
      (request) => request.requestId === denied.requestId,
    );
    assert.equal(deniedView.decision, "deny");
    assert.equal(deniedView.answeredBy, "owner");
    assert.equal(deniedView.answeredAt, T0 + 1_000);
    assert.equal(deniedView.stopWhen, "迁移完成");
    assert.deepEqual(deniedView.scope, { cwd: "/srv/acme-api" });
    assert.deepEqual(deniedView.intent, INTENT);
    const deliveredView = response.body.requests.find(
      (request) => request.requestId === delivered.requestId,
    );
    assert.equal(deliveredView.decision, "grant");
    assert.equal(typeof deliveredView.deliveredAt, "number");
    const expiredView = response.body.requests.find(
      (request) => request.requestId === expired.requestId,
    );
    assert.equal(expiredView.status, "expired");
    assert.equal(expiredView.decision, null);
    assert.equal(expiredView.stopWhen, null, "history exposes absent optional fields as null");
    assert.equal(response.text.includes("owner-secret-token"), false);

    // The old pending route still lists only unanswered requests.
    const pendingView = await h.owner("GET", "/pending?sessionId=session-1");
    assert.deepEqual(
      pendingView.body.requests.map((request) => request.requestId),
      [pending.requestId],
    );
    // The history limit is part of the read contract, not a client hint.
    const limited = await h.owner("GET", "/requests?sessionId=session-1&limit=2");
    assert.deepEqual(
      limited.body.requests.map((request) => request.requestId),
      [pending.requestId, delivered.requestId],
    );

    assert.equal((await h.owner("GET", "/requests")).status, 400);
    for (const limit of ["0", "-1", "1.5", "abc", "501", ""]) {
      assert.equal(
        (await h.owner("GET", `/requests?sessionId=session-1&limit=${limit}`)).status,
        400,
        `invalid limit ${limit} must be rejected`,
      );
    }
    const wrongMethod = await h.owner("POST", "/requests?sessionId=session-1", { body: {} });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET");
    assert.equal(h.routes[0].auth, "required");
    h.setPeer({ principal: { kind: "guest" } });
    const forbidden = await h.owner("GET", "/requests?sessionId=session-1", {
      headers: { authorization: "Bearer device-token" },
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.ok, false);
    assert.equal(forbidden.text.includes("device-token"), false);
    h.setPeer(undefined);
    assert.equal((await h.owner("GET", "/requests?sessionId=session-1")).status, 403);
  } finally {
    await h.close();
  }
});

test("owner answer rejects cancelled, expired and terminal-task requests", async () => {
  const h = await harness({ config: { requestTtlMs: 1_000 } });
  try {
    const { task, lease } = await h.startTask();
    const make = (capability, clientRequestId) =>
      authorizeBody(task.taskId, lease.leaseId, { capability, clientRequestId });

    const cancelledRequest = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.cancelled", "client-cancelled"),
    );
    await h.callDevice("permission.cancel", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: cancelledRequest.requestId,
    });
    const cancelledAnswer = await h.owner("POST", "/answer", {
      body: { requestId: cancelledRequest.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(cancelledAnswer.status, 409);
    assert.match(cancelledAnswer.body.error.message, /cancelled/);

    const expiringRequest = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.expiring", "client-expiring"),
    );
    h.advance(1_000);
    const expiredAnswer = await h.owner("POST", "/answer", {
      body: { requestId: expiringRequest.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(expiredAnswer.status, 409);
    assert.match(expiredAnswer.body.error.message, /expired/);

    const terminalRequest = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.terminal", "client-terminal"),
    );
    await h.tasks.report(lease.leaseId, { kind: "done", summary: "done" }, h.now());
    const terminalAnswer = await h.owner("POST", "/answer", {
      body: { requestId: terminalRequest.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(terminalAnswer.status, 409);
    assert.match(terminalAnswer.body.error.message, /not running/);
  } finally {
    await h.close();
  }
});

test("concurrent owner answers with different decisions have exactly one winner", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.concurrent",
        clientRequestId: "client-concurrent",
      }),
    );
    const [grantAnswer, denyAnswer] = await Promise.all([
      h.owner("POST", "/answer", {
        body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
      }),
      h.owner("POST", "/answer", {
        body: { requestId: pending.requestId, decision: "deny" },
      }),
    ]);
    const statuses = [grantAnswer.status, denyAnswer.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const stored = h.services.get("astronexusPermissions").getRequest(pending.requestId);
    assert.equal(stored.status, "answered");
    assert.ok(stored.decision === "grant" || stored.decision === "deny");
    const grants = await h.owner("GET", "/grants?sessionId=session-1");
    assert.equal(grants.body.grants.length, stored.decision === "grant" ? 1 : 0);
  } finally {
    await h.close();
  }
});

test("owner API: owner-only, no anonymous route, 404/405, bad JSON, oversized body, no token echo", async () => {
  const h = await harness({ config: { maxBodyBytes: 256 } });
  try {
    const route = h.routes[0];
    assert.equal(route.auth, "required");
    assert.notEqual(route.auth, "anonymous");

    h.setPeer(undefined);
    let response = await h.owner("GET", "/pending?sessionId=session-1");
    assert.equal(response.status, 403);
    assert.equal(response.body.ok, false);

    h.setPeer({ principal: { kind: "guest" } });
    response = await h.owner("POST", "/answer", {
      body: { requestId: "req_any", decision: "deny" },
      headers: { authorization: "Bearer device-secret-token" },
    });
    assert.equal(response.status, 403);
    assert.equal(response.text.includes("device-secret-token"), false);

    h.setPeer(OWNER_PEER);
    response = await h.owner("GET", "/nope?sessionId=session-1");
    assert.equal(response.status, 404);
    response = await h.owner("GET", "/");
    assert.equal(response.status, 404);

    response = await h.owner("POST", "/pending?sessionId=session-1", { body: {} });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
    response = await h.owner("GET", "/answer");
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");

    response = await h.owner("GET", "/pending");
    assert.equal(response.status, 400);
    response = await h.owner("POST", "/answer", { rawBody: "{not json" });
    assert.equal(response.status, 400);
    assert.equal(response.body.ok, false);
    response = await h.owner("POST", "/answer", { body: {} });
    assert.equal(response.status, 400);
    response = await h.owner("POST", "/revoke", { body: {} });
    assert.equal(response.status, 400);

    response = await h.owner("POST", "/answer", {
      rawBody: JSON.stringify({ requestId: "x", decision: "deny", padding: "a".repeat(1000) }),
    });
    assert.equal(response.status, 413);
    assert.equal(response.body.ok, false);

    response = await h.owner("GET", "/pending?sessionId=session-1", {
      headers: { authorization: "Bearer secret-owner-cookie" },
    });
    assert.equal(response.text.includes("secret-owner-cookie"), false);
  } finally {
    await h.close();
  }
});

test("device authorization and claim reject a missing or archived origin session", async () => {
  const h = await harness({ useInject: true });
  try {
    const { task, lease } = await h.startTask();
    const state = { stored: new Set(["session-1"]), archived: [] };
    const persistence = {
      async stat(id) {
        return state.stored.has(id) ? { header: { id } } : undefined;
      },
      async list() {
        return [...state.stored].map((id) => ({ header: { id } }));
      },
    };
    const registry = {
      get archivedSessionIds() {
        return [...state.archived];
      },
    };
    h.provideService("sessionPersistence", persistence);
    h.provideService("workspaceRegistry", registry);
    const service = h.services.get("astronexusPermissions");
    const make = (capability, clientRequestId) =>
      authorizeBody(task.taskId, lease.leaseId, { capability, clientRequestId });

    const first = await h.callDevice(
      "permission.authorize",
      "example-pc",
      make("cap.session", "session-first"),
    );
    assert.equal(first.status, "pending");

    state.stored.delete("session-1");
    await assert.rejects(
      () =>
        h.callDevice(
          "permission.authorize",
          "example-pc",
          make("cap.session-missing", "session-missing"),
        ),
      /does not exist/,
    );
    assert.equal(
      service.requests("session-1").filter((request) => request.capability === "cap.session-missing")
        .length,
      0,
      "a rejected authorize must not leave a pending request",
    );

    state.stored.add("session-1");
    state.archived.push("session-1");
    await assert.rejects(
      () =>
        h.callDevice(
          "permission.authorize",
          "example-pc",
          make("cap.session-archived", "session-archived"),
        ),
      /archived/,
    );
    state.archived.length = 0;

    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: first.requestId, decision: "grant", kind: "permanent" },
      })).status,
      200,
    );
    const grant = service.grants("session-1")[0];
    state.archived.push("session-1");
    await assert.rejects(
      () =>
        h.callDevice("permission.wait", "example-pc", {
          taskId: task.taskId,
          leaseId: lease.leaseId,
          requestId: first.requestId,
        }),
      /archived/,
    );
    assert.equal(
      service.getGrant(grant.grantId).usedAt,
      null,
      "a rejected claim must not consume the grant",
    );
    state.archived.length = 0;
    const delivered = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: first.requestId,
    });
    assert.equal(delivered.status, "granted");
    assert.equal(delivered.kind, "permanent");
  } finally {
    await h.close();
  }
});

test("startup session sweep closes archived or missing origins without touching active ones", async () => {
  const h = await harness({ useInject: true });
  try {
    const state = {
      stored: new Set(["session-active", "session-archived"]),
      archived: [],
      live: new Set(["session-live"]),
    };
    h.provideService("sessions", {
      get(id) {
        return state.live.has(id) ? { id } : undefined;
      },
    });

    const authorizeFor = async (sessionId, capability, clientRequestId, overrides = {}) => {
      const { task, lease } = await h.startTask({ originSessionId: sessionId });
      return h.callDevice(
        "permission.authorize",
        "example-pc",
        authorizeBody(task.taskId, lease.leaseId, { capability, clientRequestId, ...overrides }),
      );
    };
    const grant = (requestId, kind, stopWhen) =>
      h.owner("POST", "/answer", {
        body: {
          requestId,
          decision: "grant",
          kind,
          ...(stopWhen === undefined ? {} : { stopWhen }),
        },
      });

    const active = await authorizeFor("session-active", "cap.sweep-active", "sweep-active");
    assert.equal((await grant(active.requestId, "permanent")).status, 200);
    const activePending = await authorizeFor(
      "session-active",
      "cap.sweep-active-pending",
      "sweep-active-pending",
    );
    const live = await authorizeFor("session-live", "cap.sweep-live", "sweep-live");
    assert.equal((await grant(live.requestId, "permanent")).status, 200);
    const missing = await authorizeFor("session-missing", "cap.sweep-missing", "sweep-missing");
    assert.equal((await grant(missing.requestId, "permanent")).status, 200);
    const archived = await authorizeFor(
      "session-archived",
      "cap.sweep-archived",
      "sweep-archived",
      { requested: "paragraph", stopWhen: "部署完成" },
    );
    assert.equal((await grant(archived.requestId, "paragraph", "部署完成")).status, 200);
    const archivedPending = await authorizeFor(
      "session-archived",
      "cap.sweep-archived-pending",
      "sweep-archived-pending",
    );

    const service = h.services.get("astronexusPermissions");
    const activeGrant = service.grants("session-active").find(
      (item) => item.capability === "cap.sweep-active",
    );
    const liveGrant = service.grants("session-live").find(
      (item) => item.capability === "cap.sweep-live",
    );
    const missingGrant = service.grants("session-missing").find(
      (item) => item.capability === "cap.sweep-missing",
    );
    const archivedGrant = service.grants("session-archived").find(
      (item) => item.capability === "cap.sweep-archived",
    );
    assert.ok(activeGrant && liveGrant && missingGrant && archivedGrant);

    // Session storage lists active/archived but not the live-only or missing sessions; the archive
    // set separately marks session-archived. Both service arrivals schedule the same sweep.
    state.archived.push("session-archived");
    h.provideService("sessionPersistence", {
      async stat(id) {
        return state.stored.has(id) ? { header: { id } } : undefined;
      },
      async list() {
        return [...state.stored].map((id) => ({ header: { id } }));
      },
    });
    h.provideService("workspaceRegistry", {
      get archivedSessionIds() {
        return [...state.archived];
      },
    });

    await waitFor(
      () =>
        service.getGrant(missingGrant.grantId).revokedAt !== null &&
        service.getGrant(archivedGrant.grantId).revokedAt !== null &&
        service.getRequest(archivedPending.requestId).status === "cancelled",
    );
    assert.equal(service.getGrant(missingGrant.grantId).revokedBy, "session");
    assert.equal(service.getGrant(missingGrant.grantId).revokeReason, "session closed");
    assert.equal(service.getGrant(archivedGrant.grantId).revokedBy, "session");
    assert.equal(service.getGrant(archivedGrant.grantId).revokeReason, "session closed");
    assert.equal(service.getGrant(activeGrant.grantId).revokedAt, null, "stored active stays");
    assert.equal(service.getGrant(liveGrant.grantId).revokedAt, null, "live active stays");
    assert.equal(service.getRequest(activePending.requestId).status, "pending");
  } finally {
    await h.close();
  }
});

test("workspace/session-archived ends the session's grants and cancel/liveness keep wait honest", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask();
    const permanent = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.archive-permanent",
        clientRequestId: "client-perm",
      }),
    );
    await h.owner("POST", "/answer", {
      body: { requestId: permanent.requestId, decision: "grant", kind: "permanent" },
    });
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.archive-pending",
        clientRequestId: "client-pending",
      }),
    );

    // A human message ends an unclaimed single grant; a non-human injected message does not.
    const single = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.message-single",
        clientRequestId: "client-single",
        requested: "single",
      }),
    );
    await h.owner("POST", "/answer", {
      body: { requestId: single.requestId, decision: "grant", kind: "single" },
    });
    await h.emit("session/event", { id: "session-1" }, {
      type: "user/message",
      data: { source: { kind: "agent.inject" } },
    });
    assert.equal(
      h.services.get("astronexusPermissions").getRequest(single.requestId).status,
      "answered",
    );
    await h.emit("session/event", { id: "session-1" }, {
      type: "user/message",
      data: { source: { kind: "user" } },
    });
    assert.equal(
      h.services.get("astronexusPermissions").getRequest(single.requestId).status,
      "expired",
    );
    const expiredWait = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: single.requestId,
    });
    assert.equal(expiredWait.status, "expired");

    const grantId = h.services.get("astronexusPermissions").grants("session-1")[0].grantId;
    await h.emit("workspace/session-archived", { sessionId: "session-1" });
    assert.notEqual(
      h.services.get("astronexusPermissions").getGrant(grantId).revokedAt,
      null,
    );
    assert.equal(
      h.services.get("astronexusPermissions").getRequest(pending.requestId).status,
      "cancelled",
    );
    const next = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.archive-permanent",
        clientRequestId: "client-after-archive",
      }),
    );
    assert.equal(next.status, "pending");
  } finally {
    await h.close();
  }
});

test("session/removed ends the deleted session's grants and cancels pending requests", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask({ originSessionId: "session-remove" });
    const granted = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.remove-grant",
        clientRequestId: "remove-grant",
      }),
    );
    assert.equal(
      (await h.owner("POST", "/answer", {
        body: { requestId: granted.requestId, decision: "grant", kind: "permanent" },
      })).status,
      200,
    );
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.remove-pending",
        clientRequestId: "remove-pending",
      }),
    );
    assert.equal(pending.status, "pending");

    const service = h.services.get("astronexusPermissions");
    const grant = service.grants("session-remove")[0];
    assert.ok(grant);

    await h.emit("session/removed", "session-remove");
    assert.notEqual(service.getGrant(grant.grantId).revokedAt, null);
    assert.equal(service.getRequest(pending.requestId).status, "cancelled");
  } finally {
    await h.close();
  }
});

test("wait polls until its timeout and returns pending when nobody answered; an answer during wait is delivered", async () => {
  const h = await harness({
    realtime: true,
    config: { waitPollMs: 5, waitDefaultMs: 40, waitMaxMs: 500 },
  });
  try {
    const { task, lease } = await h.startTask();
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        capability: "cap.wait",
        clientRequestId: "client-wait",
      }),
    );
    const started = Date.now();
    const noAnswer = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
      waitMs: 40,
    });
    const elapsed = Date.now() - started;
    assert.equal(noAnswer.status, "pending", "no answer must stay pending, never a fake denial");
    assert.ok(elapsed >= 20, `wait should poll, elapsed ${elapsed}ms`);
    assert.equal(
      h.services.get("astronexusPermissions").getRequest(pending.requestId).status,
      "pending",
    );

    const waiting = h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
      waitMs: 500,
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const delivered = await waiting;
    assert.equal(delivered.status, "granted");
    assert.equal(delivered.kind, "permanent");
  } finally {
    await h.close();
  }
});

test("device task domain flows into authorize/wait usage and owner domain filters", async () => {
  const h = await harness();
  try {
    const { task, lease } = await h.startTask({ domainId: "oss" });
    assert.equal((await h.tasks.get(task.taskId)).domainId, "oss");
    const pending = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "domain-first",
        requested: "permanent",
        // Device-supplied domain is ignored: the task/origin session owns the domain.
        domainId: "closed",
      }),
    );
    assert.equal(pending.status, "pending");
    const answered = await h.owner("POST", "/answer", {
      body: { requestId: pending.requestId, decision: "grant", kind: "permanent" },
    });
    assert.equal(answered.status, 200);
    const delivered = await h.callDevice("permission.wait", "example-pc", {
      taskId: task.taskId,
      leaseId: lease.leaseId,
      requestId: pending.requestId,
      domainId: "closed",
    });
    assert.equal(delivered.status, "granted");
    h.advance(10);
    const used = await h.callDevice(
      "permission.authorize",
      "example-pc",
      authorizeBody(task.taskId, lease.leaseId, {
        clientRequestId: "domain-second",
        requested: "permanent",
        domainId: "closed",
      }),
    );
    assert.equal(used.status, "granted");

    const scoped = await h.owner("GET", "/usage?sessionId=session-1&domainId=oss");
    assert.equal(scoped.status, 200);
    assert.equal(scoped.body.usage.length, 2);
    for (const row of scoped.body.usage) {
      assert.equal(row.domainId, "oss");
    }
    const defaultOnly = await h.owner("GET", "/usage?sessionId=session-1");
    assert.equal(defaultOnly.status, 200);
    assert.equal(defaultOnly.body.usage.length, 0);
    const all = await h.owner("GET", "/usage?sessionId=session-1&allDomains=1");
    assert.equal(all.status, 200);
    assert.equal(all.body.usage.length, 2);
    assert.equal(
      (await h.owner("GET", "/usage?sessionId=session-1&domainId=oss&allDomains=1")).status,
      400,
    );
    assert.equal(
      (await h.owner("GET", "/usage?sessionId=session-1&allDomains=maybe")).status,
      400,
    );

    const service = h.services.get("astronexusPermissions");
    assert.equal(service.usage("session-1", { domainId: "oss" }).length, 2);
    assert.equal(service.usage("session-1").length, 0);
  } finally {
    await h.close();
  }
});

test("permission_usage_list is read-only and scoped to the current session and trusted domain", async () => {
  const domains = fakeDomainService({ bindings: { "session-1": "oss" } });
  const h = await harness({ extraServices: { astronexusDomains: domains } });
  try {
    await usePermanentGrant(h, {
      sessionId: "session-1",
      domainId: "oss",
      capability: "cap.oss.one",
      tag: "oss-one",
    });
    await usePermanentGrant(h, {
      sessionId: "session-1",
      domainId: "oss",
      capability: "cap.oss.two",
      tag: "oss-two",
    });
    await usePermanentGrant(h, {
      sessionId: "session-1",
      domainId: "closed",
      capability: "cap.closed",
      tag: "closed",
    });
    await usePermanentGrant(h, {
      sessionId: "session-2",
      domainId: "oss",
      capability: "cap.other-session",
      tag: "session-two",
    });

    const service = h.services.get("astronexusPermissions");
    const before = service.usage("session-1", { domainId: "oss" }).length;
    assert.equal(before, 4);
    const tool = h.tools.find((candidate) => candidate.name === "permission_usage_list");
    assert.ok(tool, "permission_usage_list must be registered");
    const exec = { agent: { id: "session-1", session: { id: "session-1" } } };

    const result = await tool.execute({}, exec);
    assert.equal(result.items.length, 4);
    for (const item of result.items) {
      assert.equal(item.sessionId, "session-1");
      assert.equal(item.domainId, "oss");
      assert.match(item.capability, /^cap\.oss\./);
      assert.equal(
        Object.keys(item).some((key) => /token|secret|password|credential/i.test(key)),
        false,
        "usage output must not carry credentials",
      );
    }
    // Read-only: the ledger is unchanged, and no approval hook is registered by this plugin.
    assert.equal(service.usage("session-1", { domainId: "oss" }).length, before);
    assert.equal(h.listeners.get("tools/pre-execute"), undefined);

    const filtered = await tool.execute({ deviceId: "example-pc", limit: 1 }, exec);
    assert.equal(filtered.items.length, 1);
    await assert.rejects(() => tool.execute({ domainId: "closed" }, exec), /does not accept/);
    await assert.rejects(() => tool.execute({ sessionId: "session-2" }, exec), /does not accept/);
    await assert.rejects(() => tool.execute({ allDomains: true }, exec), /does not accept/);
    await assert.rejects(
      () =>
        tool.execute(
          {},
          { agent: { id: "session-unbound", session: { id: "session-unbound" } } },
        ),
      /no trusted identity domain/,
    );
    await assert.rejects(() => tool.execute({}, {}), /requires the current cloud session/);
  } finally {
    await h.close();
  }
});

test("permission_usage_list uses the identity snapshot when no domain service is composed and fails closed when unresolved", async () => {
  const identity = {
    get: (target) => ({
      domainId: target?.id === "session-1" ? "oss" : null,
    }),
  };
  const h = await harness({ extraServices: { astronexusIdentity: identity } });
  try {
    await usePermanentGrant(h, {
      sessionId: "session-1",
      domainId: "oss",
      capability: "cap.snapshot",
      tag: "snapshot",
    });
    const tool = h.tools.find((candidate) => candidate.name === "permission_usage_list");
    const result = await tool.execute(
      {},
      { agent: { id: "session-1", session: { id: "session-1" } } },
    );
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].domainId, "oss");
    await assert.rejects(
      () =>
        tool.execute(
          {},
          { agent: { id: "session-2", session: { id: "session-2" } } },
        ),
      /no trusted identity domain/,
    );
  } finally {
    await h.close();
  }

  // No domain service and no identity snapshot: fail closed instead of widening to a default.
  const bare = await harness();
  try {
    const tool = bare.tools.find((candidate) => candidate.name === "permission_usage_list");
    await assert.rejects(
      () =>
        tool.execute(
          {},
          { agent: { id: "session-1", session: { id: "session-1" } } },
        ),
      /No trusted identity domain service/,
    );
  } finally {
    await bare.close();
  }
});
