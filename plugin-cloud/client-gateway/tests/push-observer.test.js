import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenStore } from "../lib/auth.js";
import { PushObserver } from "../lib/push-observer.js";
import { PushOutbox } from "../lib/push-outbox.js";
import { FakePushProvider, PushProviderRegistry } from "../lib/push-providers.js";
import { PushRegistry } from "../lib/push-registry.js";
import { startGateway } from "../lib/server.js";
import { UpstreamSession } from "../lib/upstream.js";
import {
  OWNER_COOKIE,
  OWNER_COOKIE_NAME,
  OWNER_COOKIE_VALUE,
  VALID_LAUNCH_TOKEN,
  startGatewayHarness,
} from "./helpers.js";

const SIGNING_SECRET = "token-signing-secret-0123456789abcdef";
const DEVICE_TOKEN = "fcm-token-observer-0123456789";

function hasOwnerCookie(header) {
  return typeof header === "string" && header.split(";").some((part) => part.trim() === OWNER_COOKIE);
}

async function waitFor(predicate, { timeoutMs = 3_000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  if (lastError !== undefined) throw lastError;
  throw new Error("timed out waiting for condition");
}

/** Small owner-visible upstream with controllable SSE channels and JSON snapshots. */
class FakeOwnerUpstream {
  constructor() {
    this.requests = [];
    this.sessions = [{ sessionId: "sess-1", archived: false, createdAt: 1 }];
    this.tasks = [];
    this.devices = [];
    this.updateJobs = [];
    this.permissions = new Map();
    this.streams = new Map();
    this.streamCounts = new Map();
    this.unauthorized = false;
    this.sockets = new Set();
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
  }

  async start() {
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.port = address.port;
    return this;
  }

  async close() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server.close(() => resolve()));
  }

  respondJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    });
    res.end(body);
  }

  openSse(req, res, channel, eventName, initial) {
    const set = this.streams.get(channel) ?? new Set();
    this.streams.set(channel, set);
    const record = { res, eventName };
    set.add(record);
    this.streamCounts.set(channel, (this.streamCounts.get(channel) ?? 0) + 1);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(initial)}\n\n`);
    const cleanup = () => set.delete(record);
    res.on("close", cleanup);
    req.on("aborted", cleanup);
  }

  emit(channel, data) {
    const set = this.streams.get(channel);
    if (set === undefined) return 0;
    for (const record of [...set]) {
      if (record.res.writableEnded || record.res.destroyed) continue;
      try {
        record.res.write(`event: ${record.eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // The observer disconnected between the snapshot and this emit.
      }
    }
    return set.size;
  }

  end(channel) {
    const set = this.streams.get(channel);
    if (set === undefined) return;
    for (const record of [...set]) {
      if (!record.res.writableEnded) record.res.end();
    }
  }

  handle(req, res) {
    const url = new URL(req.url ?? "/", "http://upstream.invalid");
    this.requests.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers });
    if (url.pathname === "/" && req.method === "GET" && url.searchParams.has("token")) {
      if (!this.unauthorized && url.searchParams.get("token") === VALID_LAUNCH_TOKEN) {
        res.writeHead(303, {
          location: "./",
          "set-cookie": `${OWNER_COOKIE_NAME}=${OWNER_COOKIE_VALUE}; Path=/; HttpOnly; Max-Age=3600`,
        });
        res.end();
      } else {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("unauthorized");
      }
      return;
    }
    if (this.unauthorized || !hasOwnerCookie(req.headers.cookie)) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("unauthorized");
      return;
    }
    if (url.pathname === "/_astronexus/sessions/list" && req.method === "GET") {
      this.respondJson(res, 200, { ok: true, sessions: this.sessions });
      return;
    }
    if (url.pathname === "/_astronexus/devices/update-status" && req.method === "GET") {
      this.respondJson(res, 200, { ok: true, jobs: this.updateJobs });
      return;
    }
    if (url.pathname === "/_astronexus/tasks/stream" && req.method === "GET") {
      this.openSse(req, res, "tasks", "tasks", { ok: true, tasks: this.tasks });
      return;
    }
    if (url.pathname === "/_astronexus/devices/stream" && req.method === "GET") {
      this.openSse(req, res, "devices", "devices", { ok: true, devices: this.devices });
      return;
    }
    if (url.pathname === "/_astronexus/permissions/stream" && req.method === "GET") {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const snapshot = this.permissions.get(sessionId) ?? {
        pending: [],
        grants: [],
        requests: [],
        usage: [],
      };
      this.openSse(req, res, `permissions:${sessionId}`, "permissions", snapshot);
      return;
    }
    this.respondJson(res, 404, { ok: false });
  }
}

function createPushEnvironment() {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-push-observer-"));
  const now = Date.now;
  const store = new TokenStore({
    signingSecret: SIGNING_SECRET,
    accessTtlSeconds: 60,
    refreshTtlSeconds: 3600,
    statePath: join(dir, "state.json"),
    now,
  });
  const pair = store.issuePair();
  const fake = new FakePushProvider();
  const providers = new PushProviderRegistry([fake]);
  const registry = new PushRegistry({ tokenStore: store, providers, now, ttlMs: 60_000 });
  const audit = [];
  const outbox = new PushOutbox({
    registry,
    providers,
    audit: { record(entry) { audit.push(entry); } },
    now,
    ttlMs: 60_000,
    dedupeWindowMs: 60_000,
  });
  registry.register({
    sessionId: pair.payload.sid,
    provider: "fcm",
    platform: "android",
    token: DEVICE_TOKEN,
  });
  return {
    dir,
    store,
    pair,
    fake,
    providers,
    registry,
    audit,
    outbox,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function createObserver(fake, env, config = {}) {
  const upstream = UpstreamSession.create(
    {
      protocol: "http:",
      host: "127.0.0.1",
      port: fake.port,
      authority: `127.0.0.1:${fake.port}`,
      origin: `http://127.0.0.1:${fake.port}`,
      launchToken: VALID_LAUNCH_TOKEN,
      rejectUnauthorized: true,
    },
    { now: Date.now },
  );
  return new PushObserver({
    upstream,
    outbox: env.outbox,
    now: Date.now,
    log: () => {},
    config: {
      enabled: true,
      updatePollMs: 30_000,
      sessionRefreshMs: 30_000,
      reconnectBaseMs: 10,
      reconnectMaxMs: 30,
      maxPermissionStreams: 8,
      ...config,
    },
  });
}

test("permission snapshot enqueues an approval, suppresses duplicates and leaks no content", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  const secret = "secret-permission-content-0123456789";
  fake.permissions.set("sess-1", {
    pending: [
      {
        requestId: "req-1",
        sessionId: "sess-1",
        deviceId: "dev-1",
        status: "pending",
        capability: secret,
        intent: secret,
        requested: { token: secret },
        deviceToken: secret,
      },
    ],
    grants: [],
    requests: [],
    usage: [],
  });
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => env.fake.sent.length === 1);
    const message = env.fake.sent[0];
    assert.equal(message.payload.kind, "approval.requested");
    assert.deepEqual(message.payload.target, {
      sessionId: "sess-1",
      requestId: "req-1",
      deviceId: "dev-1",
    });
    assert.equal(message.priority, "high");

    fake.emit("permissions:sess-1", fake.permissions.get("sess-1"));
    await waitFor(() => observer.status().counters.duplicates >= 1);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(env.fake.sent.length, 1);

    const statusText = JSON.stringify(observer.status());
    const auditText = JSON.stringify(env.audit);
    assert.equal(JSON.stringify(env.fake.sent).includes(secret), false);
    assert.equal(statusText.includes(secret), false);
    assert.equal(auditText.includes(secret), false);
    assert.equal(statusText.includes(OWNER_COOKIE), false);
    assert.equal(statusText.includes(VALID_LAUNCH_TOKEN), false);
    assert.equal(observer.status().sources.permissions.sessions, 1);
    assert.equal(observer.status().sources.permissions.snapshots >= 1, true);
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("task terminal transitions map to job kinds and cancelled tasks are ignored", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  const secret = "secret-task-objective-0123456789";
  fake.tasks = [
    { taskId: "task-done", state: "running", originSessionId: "sess-1", objective: secret },
    { taskId: "task-failed", state: "pending", originSessionId: "sess-1", objective: secret },
  ];
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => observer.status().sources.tasks.snapshots >= 1);
    const endedAt = Date.now();
    fake.tasks = [
      { taskId: "task-done", state: "done", originSessionId: "sess-1", objective: secret, endedAt },
      { taskId: "task-failed", state: "failed", originSessionId: "sess-1", objective: secret, endedAt },
      { taskId: "task-cancelled", state: "cancelled", originSessionId: "sess-1", endedAt },
      { taskId: "task-new", state: "done", originSessionId: "sess-1", endedAt: endedAt + 1_000 },
    ];
    fake.emit("tasks", { ok: true, tasks: fake.tasks });
    await waitFor(() => env.fake.sent.length === 3);
    const kinds = env.fake.sent.map((message) => message.payload.kind).sort();
    assert.deepEqual(kinds, ["job.completed", "job.completed", "job.failed"]);
    const completed = env.fake.sent.filter((message) => message.payload.kind === "job.completed");
    assert.deepEqual(
      completed.map((message) => message.payload.target.jobId).sort(),
      ["task-done", "task-new"],
    );
    assert.equal(
      env.fake.sent.some((message) => message.payload.target?.jobId === "task-cancelled"),
      false,
    );
    assert.equal(JSON.stringify(env.fake.sent).includes(secret), false);
    assert.equal(JSON.stringify(env.audit).includes(secret), false);
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("the first task snapshot pushes only recent terminal results", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  fake.tasks = [
    {
      taskId: "task-recent",
      state: "done",
      originSessionId: "sess-1",
      endedAt: Date.now(),
    },
    {
      taskId: "task-recent-fail",
      state: "failed",
      originSessionId: "sess-1",
      endedAt: Date.now(),
    },
    {
      taskId: "task-old",
      state: "done",
      originSessionId: "sess-1",
      endedAt: Date.now() - 60 * 60 * 1000,
    },
  ];
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => env.fake.sent.length === 2);
    const kinds = env.fake.sent.map((message) => message.payload.kind).sort();
    assert.deepEqual(kinds, ["job.completed", "job.failed"]);
    assert.equal(
      env.fake.sent.some((message) => message.payload.target?.jobId === "task-old"),
      false,
    );
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("a reconnect resyncs tasks and still pushes the terminal transition", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  fake.tasks = [{ taskId: "task-r", state: "running", originSessionId: "sess-1" }];
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => observer.status().sources.tasks.snapshots >= 1);
    fake.tasks = [
      { taskId: "task-r", state: "done", originSessionId: "sess-1", endedAt: Date.now() },
    ];
    fake.end("tasks");
    await waitFor(() => (fake.streamCounts.get("tasks") ?? 0) >= 2);
    await waitFor(() => observer.status().sources.tasks.snapshots >= 2);
    await waitFor(() => env.fake.sent.length === 1);
    assert.equal(env.fake.sent[0].payload.kind, "job.completed");
    assert.equal(env.fake.sent[0].payload.target.jobId, "task-r");
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("an owner-auth failure fails closed and enqueues nothing", async () => {
  const fake = new FakeOwnerUpstream();
  fake.unauthorized = true;
  await fake.start();
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => observer.status().counters.errors > 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(env.fake.sent.length, 0);
    assert.equal(env.outbox.entries.size, 0);
    assert.equal(observer.status().running, true);
    assert.match(
      observer.status().sources.tasks.lastErrorCode ?? "",
      /gateway\/(invalid-owner-credential|upstream-unauthorized|push-observer)/u,
    );
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("invalid snapshots and oversized SSE frames are never processed", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  const env = createPushEnvironment();
  const observer = createObserver(fake, env, { maxEventBytes: 1_024 });
  try {
    observer.start();
    await waitFor(() => observer.status().sources.tasks.snapshots >= 1);
    fake.emit("tasks", { ok: true, tasks: "not-an-array" });
    await waitFor(() => observer.status().counters.errors > 0);
    assert.equal(env.fake.sent.length, 0);
    fake.emit("tasks", {
      ok: true,
      tasks: [
        {
          taskId: "task-huge",
          state: "done",
          endedAt: Date.now(),
          objective: "x".repeat(4_096),
        },
      ],
    });
    await waitFor(() => (fake.streamCounts.get("tasks") ?? 0) >= 2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(env.fake.sent.length, 0);
    assert.equal(observer.status().sources.tasks.snapshots >= 1, true);
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("client-update terminal results are polled from update-status", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  fake.updateJobs = [
    { jobId: "upd-ok", agentId: "dev-1", state: "accepted", updatedAt: 1 },
    { jobId: "upd-fail", agentId: "dev-2", state: "accepted", updatedAt: 1 },
    { jobId: "upd-rollback", agentId: "dev-3", state: "accepted", updatedAt: 1 },
    { jobId: "upd-cancel", agentId: "dev-4", state: "accepted", updatedAt: 1 },
  ];
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => observer.status().sources.updates.snapshots >= 1);
    const terminalAt = Date.now();
    fake.updateJobs = [
      { jobId: "upd-ok", agentId: "dev-1", state: "succeeded", terminalAt, updatedAt: terminalAt },
      { jobId: "upd-fail", agentId: "dev-2", state: "failed", terminalAt, updatedAt: terminalAt },
      {
        jobId: "upd-rollback",
        agentId: "dev-3",
        state: "rolled_back",
        terminalAt,
        updatedAt: terminalAt,
      },
      {
        jobId: "upd-cancel",
        agentId: "dev-4",
        state: "cancelled",
        terminalAt,
        updatedAt: terminalAt,
      },
    ];
    await observer.pollUpdates();
    await waitFor(() => env.fake.sent.length === 3);
    const kinds = env.fake.sent.map((message) => message.payload.kind).sort();
    assert.deepEqual(kinds, [
      "client.update.completed",
      "client.update.failed",
      "client.update.failed",
    ]);
    assert.equal(
      env.fake.sent.some((message) => message.payload.target?.updateId === "upd-cancel"),
      false,
    );
    assert.deepEqual(
      env.fake.sent.find((message) => message.payload.target?.updateId === "upd-ok").payload.target,
      { deviceId: "dev-1", updateId: "upd-ok" },
    );
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("the first update snapshot pushes a recent terminal result and ignores old ones", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  fake.updateJobs = [
    {
      jobId: "upd-recent",
      agentId: "dev-1",
      state: "succeeded",
      terminalAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      jobId: "upd-old",
      agentId: "dev-2",
      state: "failed",
      terminalAt: Date.now() - 60 * 60 * 1000,
      updatedAt: Date.now() - 60 * 60 * 1000,
    },
    {
      jobId: "upd-cancel",
      agentId: "dev-3",
      state: "cancelled",
      terminalAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];
  const env = createPushEnvironment();
  const observer = createObserver(fake, env);
  try {
    observer.start();
    await waitFor(() => env.fake.sent.length === 1);
    assert.equal(env.fake.sent[0].payload.kind, "client.update.completed");
    assert.equal(env.fake.sent[0].payload.target.updateId, "upd-recent");
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("a disabled observer never connects and reports a safe disabled status", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  const env = createPushEnvironment();
  const observer = createObserver(fake, env, { enabled: false });
  try {
    assert.equal(observer.start(), false);
    assert.equal(observer.status().enabled, false);
    assert.equal(observer.status().running, false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fake.requests.length, 0);
  } finally {
    observer.stop();
    await fake.close();
    env.cleanup();
  }
});

test("the gateway observer is disabled by default and opens no upstream owner stream", async () => {
  const h = await startGatewayHarness();
  try {
    const status = h.gateway.push.observerStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.running, false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(
      h.fake.requests.some((request) => request.path === "/_astronexus/devices/stream"),
      false,
    );
  } finally {
    await h.close();
  }
});

test("the gateway starts the observer with the private owner cookie and stops it on close", async () => {
  const h = await startGatewayHarness({
    push: {
      observer: {
        enabled: true,
        updatePollMs: 5_000,
        sessionRefreshMs: 5_000,
        reconnectBaseMs: 20,
        reconnectMaxMs: 50,
        maxPermissionStreams: 4,
      },
    },
  });
  try {
    await waitFor(() => h.gateway.push.observerStatus().running === true);
    await waitFor(() => h.gateway.push.observerStatus().sources.devices.snapshots >= 1);
    const deviceStream = h.fake.requests.find(
      (request) => request.path === "/_astronexus/devices/stream",
    );
    assert.ok(deviceStream, "the observer must subscribe to the owner device stream");
    assert.equal(typeof deviceStream.headers.cookie, "string");
    assert.equal(deviceStream.headers.cookie.includes(OWNER_COOKIE), true);
    assert.equal(deviceStream.headers.authorization, undefined);
    const statusText = JSON.stringify(h.gateway.push.observerStatus());
    assert.equal(statusText.includes(OWNER_COOKIE), false);
    assert.equal(statusText.includes(VALID_LAUNCH_TOKEN), false);
    assert.equal(statusText.includes("owner-secret-0123456789"), false);
  } finally {
    await h.close();
  }
  assert.equal(h.gateway.push.observerStatus().running, false);
});

test("the gateway observer drives the push outbox through FakePushProvider", async () => {
  const fake = new FakeOwnerUpstream();
  await fake.start();
  fake.tasks = [{ taskId: "task-gateway", state: "running", originSessionId: "sess-1" }];
  const dir = mkdtempSync(join(tmpdir(), "astronexus-push-observer-gateway-"));
  const provider = new FakePushProvider();
  let gateway;
  try {
    gateway = await startGateway(
      {
        bind: { host: "127.0.0.1", port: 0 },
        upstream: {
          protocol: "http",
          host: "127.0.0.1",
          port: fake.port,
          launchToken: VALID_LAUNCH_TOKEN,
        },
        ownerAuth: { secret: "owner-secret-0123456789", allowLaunchToken: true },
        token: {
          signingSecret: SIGNING_SECRET,
          accessTtlSeconds: 60,
          refreshTtlSeconds: 3600,
        },
        cookies: { secure: false, sameSite: "Strict" },
        allowedHosts: ["127.0.0.1"],
        allowedOrigins: ["https://client.example"],
        rpcAllowlist: ["session/list"],
        ownerRouteAllowlist: ["sessions/*", "devices/*"],
        audit: { path: join(dir, "audit.jsonl") },
        state: { path: join(dir, "state.json") },
        push: {
          observer: {
            enabled: true,
            updatePollMs: 30_000,
            sessionRefreshMs: 30_000,
            reconnectBaseMs: 20,
            reconnectMaxMs: 50,
            maxPermissionStreams: 4,
          },
        },
      },
      { providers: [provider] },
    );
    const pair = gateway.tokenStore.issuePair();
    gateway.pushRegistry.register({
      sessionId: pair.payload.sid,
      provider: "fcm",
      platform: "android",
      token: DEVICE_TOKEN,
    });
    await waitFor(() => gateway.pushObserver.status().sources.tasks.snapshots >= 1);
    fake.tasks = [
      {
        taskId: "task-gateway",
        state: "done",
        originSessionId: "sess-1",
        endedAt: Date.now(),
      },
    ];
    fake.emit("tasks", { ok: true, tasks: fake.tasks });
    await waitFor(() => provider.sent.length === 1);
    assert.equal(provider.sent[0].payload.kind, "job.completed");
    assert.equal(provider.sent[0].token, DEVICE_TOKEN);
    await gateway.close();
    assert.equal(gateway.pushObserver.status().running, false);
  } finally {
    if (gateway !== undefined) await gateway.close().catch(() => {});
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
