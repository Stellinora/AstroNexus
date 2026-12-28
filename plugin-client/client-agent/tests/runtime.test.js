import assert from "node:assert/strict";
import { test } from "node:test";

import { PLUGIN_VERSION, TASK_GRANT_SUPPORT_CAPABILITY } from "../lib/constants.js";
import { createClientAgentRuntime } from "../lib/runtime.js";
import {
  UPDATER_MANUAL_CAPABILITY,
  UPDATER_V1_CAPABILITY,
} from "../lib/updater.js";
import { delay, startFakeCloud, waitFor } from "./helpers.js";

function makeConfig(overrides = {}) {
  const state = {
    cloudBaseUrl: "",
    pairingCode: "",
    allowedRoots: [],
    workingDirectory: "",
    agentPreset: "",
    declaredCapabilities: [],
    approvalPolicy: "never",
    approvalWaitMs: 60_000,
    ...overrides,
  };
  const config = {};
  for (const key of Object.keys(state)) config[key] = { get: () => state[key] };
  return { config, state };
}

function makeCredentialStore(initialRecord) {
  let record = initialRecord;
  const calls = [];
  return {
    calls,
    get record() {
      return record;
    },
    async readRecord(key) {
      calls.push({ op: "read", key });
      return record;
    },
    async describeRecord() {
      return { configured: record !== undefined, kind: record?.kind, writable: true };
    },
    async modifyRecord(key, mutate) {
      calls.push({ op: "modify", key });
      const next = await mutate(record);
      if (next !== undefined) record = next;
      return record;
    },
  };
}

function makeConfigEditor(state) {
  const edits = [];
  return {
    edits,
    async edit(entry, change) {
      const current = { cloudBaseUrl: state.cloudBaseUrl, pairingCode: state.pairingCode };
      const next = change(current, {});
      edits.push({ entry, current, next });
      if (next !== null && typeof next === "object") {
        if (!Object.prototype.hasOwnProperty.call(next, "pairingCode")) state.pairingCode = "";
        if (typeof next.cloudBaseUrl === "string") state.cloudBaseUrl = next.cloudBaseUrl;
      }
    },
  };
}

function makeLogger() {
  const messages = [];
  const push = (level) => (...args) => {
    messages.push({ level, text: String(args[args.length - 1] ?? "") });
  };
  return { messages, info: push("info"), warn: push("warn"), error: push("error"), debug: push("debug") };
}

function makeExecutor() {
  const calls = [];
  return {
    calls,
    async execute(task, context) {
      calls.push({ task, context });
      return { kind: "done", summary: "fake answer", localSessionId: "session-local-1" };
    },
  };
}

function makeRuntime(options) {
  return createClientAgentRuntime({
    retryBaseMs: 10,
    retryMaxMs: 50,
    pollIdleMs: 5,
    heartbeatMinMs: 5,
    requestTimeoutMs: 1000,
    pullTimeoutMs: 1000,
    updater: {
      describe: () => ({
        mode: "manual",
        desktop: false,
        platform: "linux",
        helperPresent: false,
        helperFresh: false,
        dshVersion: null,
        reason: "helper-missing",
      }),
      async handoff() {
        throw new Error("no updater helper in this test");
      },
      readResult: () => null,
    },
    ...options,
  });
}

const taskEnvelope = {
  taskId: "task-1",
  lease: {
    leaseId: "lease-1",
    taskId: "task-1",
    agentId: "agent-1",
    attempt: 1,
    acquiredAt: 1,
    expiresAt: 2,
  },
  cwd: null,
  objective: "say hello",
  requires: [],
  projectId: null,
  deadlineAt: null,
  attempt: 1,
};

test("pairs, runs one delegated task, reports it and clears the pairing code", { timeout: 10_000 }, async () => {
  let pulled = false;
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "token-1",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 3000,
          },
        },
      };
    }
    if (request.headers.authorization !== "Bearer token-1") {
      return { status: 401, body: { ok: false, error: { message: "bad token" } } };
    }
    if (request.url === "/hello") {
      return { status: 200, body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 3000 } } };
    }
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: "done" } } };
    }
    if (request.url === "/heartbeat") {
      return { status: 200, body: { ok: true, result: { accepted: true, expiresAt: 1 } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });

  const { config, state } = makeConfig({
    cloudBaseUrl: cloud.url,
    pairingCode: "pair-code",
    allowedRoots: ["/local/host/root"],
    workingDirectory: "/local/host/root/work",
  });
  const store = makeCredentialStore();
  const editor = makeConfigEditor(state);
  const logger = makeLogger();
  const executor = makeExecutor();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: store,
    configEditor: editor,
    entry: { id: "astronexus-client-agent" },
    executor,
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/report"), {
      label: "report request",
    });

    const enroll = cloud.requests.find((request) => request.url === "/enroll");
    assert.equal(enroll.headers.authorization, undefined);
    assert.equal(enroll.body.code, "pair-code");
    assert.equal(enroll.body.kind, "dsh");
    assert.equal(enroll.body.maxConcurrency, 1);
    assert.equal(enroll.body.version, PLUGIN_VERSION);
    assert.deepEqual(enroll.body.declared, [
      TASK_GRANT_SUPPORT_CAPABILITY,
      UPDATER_V1_CAPABILITY,
      UPDATER_MANUAL_CAPABILITY,
    ]);

    const hello = cloud.requests.find((request) => request.url === "/hello");
    assert.equal(hello.headers.authorization, "Bearer token-1");
    assert.equal(hello.body.kind, "dsh");
    assert.equal(hello.body.maxConcurrency, 1);
    assert.equal(hello.body.version, PLUGIN_VERSION);
    assert.deepEqual(hello.body.declared, [
      TASK_GRANT_SUPPORT_CAPABILITY,
      UPDATER_V1_CAPABILITY,
      UPDATER_MANUAL_CAPABILITY,
    ]);

    const pull = cloud.requests.find((request) => request.url === "/pull");
    assert.equal(pull.headers.authorization, "Bearer token-1");
    assert.deepEqual(pull.body, { capacity: 1 });

    const report = cloud.requests.find((request) => request.url === "/report");
    assert.equal(report.headers.authorization, "Bearer token-1");
    assert.equal(report.body.taskId, "task-1");
    assert.equal(report.body.leaseId, "lease-1");
    assert.equal(report.body.outcome.kind, "done");
    assert.equal(report.body.outcome.summary, "fake answer");
    assert.match(report.body.outcome.localSessionId, /^session-/);

    assert.equal(executor.calls.length, 1);
    assert.equal(executor.calls[0].task.taskId, "task-1");
    assert.equal(executor.calls[0].context.settings.approvalPolicy, "never");
    assert.equal(typeof executor.calls[0].context.signal?.aborted, "boolean");

    assert.equal(store.record.kind, "grant");
    assert.equal(store.record.payload.agentId, "agent-1");
    assert.equal(store.record.payload.token, "token-1");
    assert.equal(store.record.payload.cloudBaseUrl, cloud.url);
    assert.equal(store.record.payload.deviceLabel, "Test device");
    assert.equal("pairingCode" in store.record.payload, false);
    assert.equal(JSON.stringify(store.record).includes("pair-code"), false);

    assert.equal(state.pairingCode, "");
    assert.equal(editor.edits.length, 1);

    const status = runtime.getStatus();
    assert.equal(status.state, "connected");
    assert.equal(status.connected, true);
    assert.equal(status.paired, true);
    assert.equal(status.agentId, "agent-1");
    assert.equal(status.deviceLabel, "Test device");
    assert.equal(status.pairingCodePresent, false);
    assert.equal(status.configured, true);
    assert.ok(!JSON.stringify(status).includes("token-1"));
    assert.ok(!JSON.stringify(status).includes("pair-code"));
    assert.ok(!JSON.stringify(status).includes("/local/host/root"));

    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.ok(!logText.includes("token-1"));
    assert.ok(!logText.includes("pair-code"));
    assert.ok(!logText.includes("/local/host/root"));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("a heartbeat cancel notice aborts only the running task and reports cancelled", { timeout: 10_000 }, async () => {
  let pulled = false;
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "token-1",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 300,
          },
        },
      };
    }
    if (request.url === "/hello") {
      return {
        status: 200,
        body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 300 } },
      };
    }
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/heartbeat") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            accepted: false,
            reason: "task cancelled",
            cancel: { taskId: "task-1", reason: "owner stopped it" },
          },
        },
      };
    }
    if (request.url === "/report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: "cancelled" } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });

  const { config, state } = makeConfig({
    cloudBaseUrl: cloud.url,
    pairingCode: "pair-code",
    allowedRoots: ["/local/host/root"],
    workingDirectory: "/local/host/root/work",
  });
  const logger = makeLogger();
  const executor = {
    async execute(task, context) {
      return await new Promise((resolve) => {
        const done = () => resolve({ kind: "cancelled", reason: "aborted by cloud" });
        if (context.signal.aborted) done();
        else context.signal.addEventListener("abort", done, { once: true });
      });
    },
  };
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(state),
    entry: { id: "astronexus-client-agent" },
    executor,
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/report"), {
      label: "report request",
    });
    const report = cloud.requests.find((request) => request.url === "/report");
    assert.equal(report.body.taskId, "task-1");
    assert.equal(report.body.outcome.kind, "cancelled");
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.match(logText, /cancelled by its owner/);
    assert.ok(!logText.includes("lease heartbeat failed"));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("a cancel-wait notice aborts the running task without a heartbeat cancel", { timeout: 10_000 }, async () => {
  let pulled = false;
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "token-1",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 300,
          },
        },
      };
    }
    if (request.url === "/hello") {
      return {
        status: 200,
        body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 300 } },
      };
    }
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/cancel-wait") {
      return {
        status: 200,
        body: { ok: true, result: { cancel: { taskId: "task-1", reason: "owner stopped it" } } },
      };
    }
    if (request.url === "/heartbeat") {
      return { status: 200, body: { ok: true, result: { accepted: true, expiresAt: 999999 } } };
    }
    if (request.url === "/report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: "cancelled" } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });

  const { config, state } = makeConfig({
    cloudBaseUrl: cloud.url,
    pairingCode: "pair-code",
    allowedRoots: ["/local/host/root"],
    workingDirectory: "/local/host/root/work",
  });
  const logger = makeLogger();
  const executor = {
    async execute(task, context) {
      return await new Promise((resolve) => {
        const done = () => resolve({ kind: "cancelled", reason: "aborted by cloud" });
        if (context.signal.aborted) done();
        else context.signal.addEventListener("abort", done, { once: true });
      });
    },
  };
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(state),
    entry: { id: "astronexus-client-agent" },
    executor,
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/report"), {
      label: "report request",
    });
    assert.ok(cloud.requests.some((request) => request.url === "/cancel-wait"));
    const report = cloud.requests.find((request) => request.url === "/report");
    assert.equal(report.body.taskId, "task-1");
    assert.equal(report.body.outcome.kind, "cancelled");
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.match(logText, /cancelled by its owner/);
    assert.ok(!logText.includes("lease heartbeat failed"));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("a transient cancel-wait failure retries and still cancels immediately", { timeout: 10_000 }, async () => {
  let pulled = false;
  let cancelWaitCalls = 0;
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "token-1",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 300,
          },
        },
      };
    }
    if (request.url === "/hello") {
      return { status: 200, body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 300 } } };
    }
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/cancel-wait") {
      cancelWaitCalls += 1;
      if (cancelWaitCalls === 1) {
        return { status: 500, body: { ok: false, error: { message: "temporary" } } };
      }
      return {
        status: 200,
        body: { ok: true, result: { cancel: { taskId: "task-1", reason: "owner stopped it" } } },
      };
    }
    if (request.url === "/heartbeat") {
      return { status: 200, body: { ok: true, result: { accepted: true, expiresAt: 999999 } } };
    }
    if (request.url === "/report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: "cancelled" } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });

  const { config, state } = makeConfig({
    cloudBaseUrl: cloud.url,
    pairingCode: "pair-code",
    allowedRoots: ["/local/host/root"],
    workingDirectory: "/local/host/root/work",
  });
  const logger = makeLogger();
  const executor = {
    async execute(task, context) {
      return await new Promise((resolve) => {
        const done = () => resolve({ kind: "cancelled", reason: "aborted by cloud" });
        if (context.signal.aborted) done();
        else context.signal.addEventListener("abort", done, { once: true });
      });
    },
  };
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(state),
    entry: { id: "astronexus-client-agent" },
    executor,
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/report"), {
      label: "report request",
    });
    assert.ok(cancelWaitCalls >= 2, `expected a retry, saw ${cancelWaitCalls} cancel-wait call(s)`);
    const report = cloud.requests.find((request) => request.url === "/report");
    assert.equal(report.body.outcome.kind, "cancelled");
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.match(logText, /cancel-wait transient failure/);
    assert.match(logText, /cancelled by its owner/);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("passes a per-task cloud approval bridge to the executor", { timeout: 10_000 }, async () => {
  let pulled = false;
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "token-1",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 3000,
          },
        },
      };
    }
    if (request.headers.authorization !== "Bearer token-1") {
      return { status: 401, body: { ok: false, error: { message: "bad token" } } };
    }
    if (request.url === "/hello") {
      return { status: 200, body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 3000 } } };
    }
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/permission.authorize") {
      return { status: 200, body: { ok: true, result: { status: "pending", requestId: "req-1" } } };
    }
    if (request.url === "/permission.wait") {
      return {
        status: 200,
        body: {
          ok: true,
          result: { status: "granted", requestId: "req-1", kind: "single", grantId: "grant-1" },
        },
      };
    }
    if (request.url === "/report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: "done" } } };
    }
    if (request.url === "/heartbeat") {
      return { status: 200, body: { ok: true, result: { accepted: true, expiresAt: 1 } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });

  const { config, state } = makeConfig({
    cloudBaseUrl: cloud.url,
    pairingCode: "pair-code",
    approvalPolicy: "ask",
    approvalWaitMs: 1_000,
  });
  const store = makeCredentialStore();
  const editor = makeConfigEditor(state);
  const logger = makeLogger();
  let approvalOutcome;
  const executor = {
    async execute(task, context) {
      if (task.taskId !== "task-1") throw new Error("unexpected task");
      if (context.settings.approvalPolicy !== "ask") throw new Error("approval policy was not passed through");
      if (context.settings.approvalWaitMs !== 1_000) throw new Error("approval wait was not passed through");
      approvalOutcome = await context.approvalBridge.answer(
        { toolName: "bash", callId: "call-1", reason: "run the migration" },
        { cwd: "/srv/project" },
      );
      return { kind: "done", summary: "asked the owner", localSessionId: "session-local-1" };
    },
  };
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: store,
    configEditor: editor,
    entry: { id: "astronexus-client-agent" },
    executor,
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/report"), {
      label: "report request",
    });

    assert.equal(approvalOutcome, "allowed-once");
    const authorize = cloud.requests.find((request) => request.url === "/permission.authorize");
    assert.equal(authorize.headers.authorization, "Bearer token-1");
    assert.equal(authorize.body.taskId, "task-1");
    assert.equal(authorize.body.leaseId, "lease-1");
    assert.equal(authorize.body.clientRequestId, "approval:call-1");
    assert.equal(authorize.body.capability, "bash");
    assert.equal(authorize.body.requested, "single");
    assert.deepEqual(authorize.body.scope, { cwd: "/srv/project" });
    assert.equal(authorize.body.intent.why, "run the migration");

    const wait = cloud.requests.find((request) => request.url === "/permission.wait");
    assert.equal(wait.headers.authorization, "Bearer token-1");
    assert.equal(wait.body.taskId, "task-1");
    assert.equal(wait.body.leaseId, "lease-1");
    assert.equal(wait.body.requestId, "req-1");

    const report = cloud.requests.find((request) => request.url === "/report");
    assert.equal(report.body.outcome.kind, "done");
    assert.equal(report.body.outcome.summary, "asked the owner");
    assert.match(report.body.outcome.localSessionId, /^session-/);
    const status = runtime.getStatus();
    assert.ok(!JSON.stringify(status).includes("token-1"));
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.ok(!logText.includes("token-1"));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("an invalid pairing code is reported without secrets and not retried on unrelated wakes", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return {
        status: 401,
        body: { ok: false, error: { message: "pairing code is not valid or has expired (pair-code-bad)" } },
      };
    }
    return { status: 404, body: { ok: false, error: { message: "unexpected endpoint" } } };
  });

  const { config, state } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code-bad" });
  const store = makeCredentialStore();
  const editor = makeConfigEditor(state);
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: store,
    configEditor: editor,
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => runtime.getStatus().state === "error", { label: "error status" });
    assert.equal(cloud.requests.filter((request) => request.url === "/enroll").length, 1);

    const status = runtime.getStatus();
    assert.equal(status.state, "error");
    assert.match(status.lastError ?? "", /HTTP 401/);
    assert.ok(!String(status.lastError).includes("pair-code-bad"));
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.ok(!logText.includes("pair-code-bad"));
    assert.equal(store.record, undefined);
    assert.equal(editor.edits.length, 0);

    runtime.wake();
    await delay(50);
    assert.equal(cloud.requests.filter((request) => request.url === "/enroll").length, 1);

    state.pairingCode = "";
    runtime.wake();
    await waitFor(() => runtime.getStatus().state === "unconfigured", { label: "unconfigured status" });
    assert.equal(store.record, undefined);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("reuses a stored device credential for the same endpoint without enrolling", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/hello") {
      if (request.headers.authorization !== "Bearer stored-token") {
        return { status: 401, body: { ok: false, error: { message: "bad token" } } };
      }
      return { status: 200, body: { ok: true, result: { accepted: true, leaseTtlMs: 3000 } } };
    }
    if (request.url === "/pull") {
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unexpected endpoint" } } };
  });

  const { config } = makeConfig({ cloudBaseUrl: cloud.url });
  const store = makeCredentialStore({
    kind: "grant",
    payload: {
      schemaVersion: 1,
      agentId: "stored-agent",
      token: "stored-token",
      tokenExpiresAt: null,
      cloudBaseUrl: cloud.url,
      deviceLabel: "Stored device",
    },
  });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: store,
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => cloud.requests.some((request) => request.url === "/hello"), { label: "hello request" });
    await waitFor(() => runtime.getStatus().state === "connected", { label: "stored credential connected" });
    assert.equal(cloud.requests.filter((request) => request.url === "/enroll").length, 0);
    const hello = cloud.requests.find((request) => request.url === "/hello");
    assert.equal(hello.headers.authorization, "Bearer stored-token");
    const status = runtime.getStatus();
    assert.equal(status.paired, true);
    assert.equal(status.agentId, "stored-agent");
    assert.equal(status.state, "connected");
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("redacts a stored device token from a cloud error message", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/hello") {
      return {
        status: 401,
        body: { ok: false, error: { message: "token stored-token is not valid" } },
      };
    }
    return { status: 404, body: { ok: false, error: { message: "unexpected endpoint" } } };
  });
  const { config } = makeConfig({ cloudBaseUrl: cloud.url });
  const store = makeCredentialStore({
    kind: "grant",
    payload: {
      schemaVersion: 1,
      agentId: "stored-agent",
      token: "stored-token",
      tokenExpiresAt: null,
      cloudBaseUrl: cloud.url,
      deviceLabel: "Stored device",
    },
  });
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: store,
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => runtime.getStatus().state === "error", { label: "stored token error" });
    const status = runtime.getStatus();
    assert.match(status.lastError ?? "", /HTTP 401/);
    assert.ok(!String(status.lastError).includes("stored-token"));
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.ok(!logText.includes("stored-token"));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("does not send a stored credential to a different cloudBaseUrl", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud(() => ({ status: 500, body: {} }));
  const { config } = makeConfig({ cloudBaseUrl: cloud.url });
  const store = makeCredentialStore({
    kind: "grant",
    payload: {
      schemaVersion: 1,
      agentId: "stored-agent",
      token: "stored-token",
      tokenExpiresAt: null,
      cloudBaseUrl: "https://other.example/_astronexus/executor",
      deviceLabel: "Stored device",
    },
  });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: store,
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => runtime.getStatus().state === "error", { label: "base mismatch status" });
    await delay(30);
    assert.equal(cloud.requests.length, 0);
    const status = runtime.getStatus();
    assert.equal(status.paired, false);
    assert.match(status.lastError ?? "", /different cloudBaseUrl/);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("reports pairing-code presence even when the configured URL is invalid", { timeout: 10_000 }, async () => {
  const { config } = makeConfig({ cloudBaseUrl: "not a url", pairingCode: "orphan-code" });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => runtime.getStatus().state === "error", { label: "invalid URL status" });
    const status = runtime.getStatus();
    assert.equal(status.configured, false);
    assert.equal(status.paired, false);
    assert.equal(status.pairingCodePresent, true);
    assert.match(status.configError ?? "", /cloudBaseUrl must be a valid http\(s\) URL/);
  } finally {
    await runtime.stop();
  }
});

test("persists a top-level rotation token before the next authenticated call", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/hello") {
      if (request.headers.authorization !== "Bearer token-1") {
        return { status: 401, body: { ok: false, error: { message: "bad token" } } };
      }
      return {
        status: 200,
        body: {
          ok: true,
          result: { accepted: true, leaseTtlMs: 3000 },
          rotationToken: "token-2",
          rotationGraceUntil: Date.now() + 60_000,
        },
      };
    }
    if (request.headers.authorization !== "Bearer token-2") {
      return { status: 401, body: { ok: false, error: { message: "bad token" } } };
    }
    if (request.url === "/pull") {
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unexpected endpoint" } } };
  });

  const { config } = makeConfig({ cloudBaseUrl: cloud.url });
  const store = makeCredentialStore({
    kind: "grant",
    payload: {
      schemaVersion: 1,
      agentId: "agent-1",
      token: "token-1",
      tokenExpiresAt: null,
      cloudBaseUrl: cloud.url,
      deviceLabel: "Test device",
    },
  });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: store,
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(
      () =>
        cloud.requests.some(
          (request) => request.url === "/pull" && request.headers.authorization === "Bearer token-2",
        ),
      { label: "pull with rotated token" },
    );
    assert.equal(store.record.payload.token, "token-2");
    assert.equal(
      cloud.requests.filter(
        (request) => request.url === "/pull" && request.headers.authorization === "Bearer token-1",
      ).length,
      0,
    );
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("falls back to a stored credential when a new pairing code is rejected", { timeout: 10_000 }, async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.url === "/enroll") {
      return { status: 401, body: { ok: false, error: { message: "stale-code is not valid" } } };
    }
    if (request.url === "/hello") {
      if (request.headers.authorization !== "Bearer stored-token") {
        return { status: 401, body: { ok: false, error: { message: "bad token" } } };
      }
      return { status: 200, body: { ok: true, result: { accepted: true, leaseTtlMs: 3000 } } };
    }
    if (request.url === "/pull") {
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unexpected endpoint" } } };
  });

  const { config, state } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "stale-code" });
  const store = makeCredentialStore({
    kind: "grant",
    payload: {
      schemaVersion: 1,
      agentId: "stored-agent",
      token: "stored-token",
      tokenExpiresAt: null,
      cloudBaseUrl: cloud.url,
      deviceLabel: "Stored device",
    },
  });
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: store,
    configEditor: makeConfigEditor(state),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
  });

  try {
    runtime.start();
    await waitFor(() => runtime.getStatus().state === "connected", { label: "fallback connection" });
    assert.equal(cloud.requests.filter((request) => request.url === "/enroll").length, 1);
    const firstHello = cloud.requests.find((request) => request.url === "/hello");
    assert.equal(firstHello.headers.authorization, "Bearer stored-token");
    assert.equal(runtime.getStatus().pairingCodePresent, true);
    assert.equal(runtime.getStatus().agentId, "stored-agent");
    const logText = logger.messages.map((message) => message.text).join("\n");
    assert.ok(!logText.includes("stale-code"));

    state.pairingCode = "";
    runtime.wake();
    await waitFor(
      () => cloud.requests.filter((request) => request.url === "/hello").length >= 2,
      { label: "second hello after clearing the pairing code" },
    );
    await waitFor(
      () => runtime.getStatus().state === "connected" && runtime.getStatus().pairingCodePresent === false,
      { label: "reconnected without pairing code" },
    );
    assert.equal(cloud.requests.filter((request) => request.url === "/enroll").length, 1);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});
