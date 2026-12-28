import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PLUGIN_VERSION, TASK_GRANT_SUPPORT_CAPABILITY } from "../lib/constants.js";
import { createClientAgentRuntime } from "../lib/runtime.js";
import {
  UPDATER_AUTO_CAPABILITY,
  UPDATER_DESKTOP_CAPABILITY,
  UPDATER_MANUAL_CAPABILITY,
  UPDATER_V1_CAPABILITY,
  announcedCapabilities,
  createUpdaterBridge,
  updaterCapabilities,
} from "../lib/updater.js";
import { writeResult } from "../updater/lib/request.js";
import { delay, startFakeCloud, waitFor } from "./helpers.js";

// Derive a future target from the current plugin version so these tests stay valid when the
// release owner bumps package.json/PLUGIN_VERSION.
const UPDATE_TARGET = (() => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(PLUGIN_VERSION);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
})();

function makeConfig(overrides = {}) {
  const state = {
    cloudBaseUrl: "",
    pairingCode: "",
    allowedRoots: ["/local/host/root"],
    workingDirectory: "/local/host/root/work",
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
  return {
    get record() {
      return record;
    },
    async readRecord() {
      return record;
    },
    async describeRecord() {
      return { configured: record !== undefined, writable: true };
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(record);
      if (next !== undefined) record = next;
      return record;
    },
  };
}

function makeConfigEditor(state) {
  return {
    async edit(entry, change) {
      const current = { cloudBaseUrl: state.cloudBaseUrl, pairingCode: state.pairingCode };
      const next = change(current, {});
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

function makeExecutor({ onStart, onFinish, blockMs = 0 } = {}) {
  const calls = [];
  return {
    calls,
    async execute(task, context) {
      calls.push({ task, context });
      onStart?.(task, context);
      if (blockMs > 0) await delay(blockMs);
      onFinish?.(task, context);
      return { kind: "done", summary: "fake answer", localSessionId: "session-local-1" };
    },
  };
}

function makeUpdater(overrides = {}) {
  const calls = { handoff: [] };
  let result = overrides.result ?? null;
  return {
    calls,
    setResult(next) {
      result = next;
    },
    describe: () => ({
      mode: overrides.mode ?? "auto",
      desktop: overrides.desktop ?? false,
      platform: "linux",
      helperPresent: true,
      helperFresh: true,
      dshVersion: overrides.dshVersion === undefined ? "0.3.0-rc.4" : overrides.dshVersion,
      reason: "ok",
    }),
    async handoff(job, context) {
      calls.handoff.push({ job, context });
      if (overrides.handoffError !== undefined) throw overrides.handoffError;
      return { jobId: job.jobId, targetVersion: job.targetVersion };
    },
    readResult: () => result,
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
    updateWaitTimeoutMs: 500,
    updateResultPollMs: 10,
    updateHandoffTimeoutMs: 1000,
    ...options,
  });
}

function baseCloud(state) {
  return async (request) => {
    // Older clouds have no job-token update-status route; callers that need it register a
    // handler before delegating here.
    if (request.url === "/update-status") {
      return { status: 404, body: { ok: false, error: { message: "unknown method" } } };
    }
    if (request.url === "/enroll") {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            agentId: "agent-1",
            token: "device-token-secret",
            tokenExpiresAt: null,
            label: "Test device",
            leaseTtlMs: 3000,
          },
        },
      };
    }
    if (request.headers.authorization !== "Bearer device-token-secret") {
      return { status: 401, body: { ok: false, error: { message: "bad token" } } };
    }
    if (request.url === "/hello") {
      return { status: 200, body: { ok: true, result: { accepted: true, granted: [], leaseTtlMs: 3000 } } };
    }
    if (request.url === "/heartbeat") {
      return { status: 200, body: { ok: true, result: { accepted: true, expiresAt: 1 } } };
    }
    if (request.url === "/cancel-wait") {
      return { status: 200, body: { ok: true, result: { terminal: true } } };
    }
    if (request.url === "/report") {
      state.reports.push(request);
      return { status: 200, body: { ok: true, result: { accepted: true, state: "done" } } };
    }
    return undefined;
  };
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

function hangUntilClosed(req, fallbackMs = 2000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve({ status: 200, body: { ok: true, result: { tasks: [] } } });
    };
    req.on("close", finish);
    const timer = setTimeout(finish, fallbackMs);
    timer.unref?.();
  });
}

function updateJob(overrides = {}) {
  return {
    jobId: "job-1",
    targetVersion: UPDATE_TARGET,
    fromVersion: PLUGIN_VERSION,
    reportToken: "job-token-secret",
    tag: `client-v${UPDATE_TARGET}`,
    minimumClientVersion: PLUGIN_VERSION,
    dshCompatibility: "^0.3.0-rc.2",
    requiresUpdater: true,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

function tempUpdaterDir() {
  const dir = mkdtempSync(join(tmpdir(), "astro-client-updater-"));
  mkdirSync(join(dir, "requests"), { mode: 0o700 });
  mkdirSync(join(dir, "results"), { mode: 0o700 });
  return dir;
}

function writeHealth(dir, overrides = {}) {
  writeFileSync(
    join(dir, "health.json"),
    JSON.stringify({
      schemaVersion: 1,
      helperVersion: "0.1.0",
      mode: "auto",
      reason: "ok",
      platform: "linux",
      dshVersion: "0.3.0-rc.4",
      pid: process.pid,
      updatedAt: Date.now(),
      ...overrides,
    }),
    { mode: 0o600 },
  );
}

test("updater capability flags are v1 + exactly one auto/manual, with optional desktop marker", () => {
  const auto = updaterCapabilities({ mode: "auto", desktop: false }, [
    "custom.flag",
    UPDATER_MANUAL_CAPABILITY,
  ]);
  assert.deepEqual(auto, [UPDATER_V1_CAPABILITY, UPDATER_AUTO_CAPABILITY, "custom.flag"]);
  const manual = updaterCapabilities({ mode: "manual", desktop: false }, []);
  assert.deepEqual(manual, [UPDATER_V1_CAPABILITY, UPDATER_MANUAL_CAPABILITY]);
  const desktop = updaterCapabilities({ mode: "manual", desktop: true }, []);
  assert.deepEqual(desktop, [
    UPDATER_V1_CAPABILITY,
    UPDATER_MANUAL_CAPABILITY,
    UPDATER_DESKTOP_CAPABILITY,
  ]);
  assert.deepEqual(announcedCapabilities([], { mode: "auto", desktop: false }), [
    TASK_GRANT_SUPPORT_CAPABILITY,
    UPDATER_V1_CAPABILITY,
    UPDATER_AUTO_CAPABILITY,
  ]);
});

test("bridge downgrades to manual for missing/stale helper, missing DSH version, desktop and non-Linux", () => {
  const dir = tempUpdaterDir();
  try {
    assert.equal(createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} }).describe().mode, "manual");
    writeHealth(dir, { updatedAt: Date.now() - 120_000 });
    assert.equal(createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} }).describe().reason, "helper-stale");
    writeHealth(dir, { dshVersion: null });
    assert.equal(createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} }).describe().mode, "manual");
    writeHealth(dir);
    assert.equal(createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} }).describe().mode, "auto");
    assert.equal(createUpdaterBridge({ dir, platform: "win32", env: {}, processVersions: {} }).describe().mode, "manual");
    assert.equal(
      createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: { electron: "30.0.0" } }).describe().mode,
      "manual",
    );
    assert.equal(
      createUpdaterBridge({ dir, platform: "linux", env: { DSH_DESKTOP: "1" } }).describe().mode,
      "manual",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto updater announces flags and hello includes the local DSH version, but enroll does not", { timeout: 10_000 }, async () => {
  const state = { reports: [] };
  const base = baseCloud(state);
  let pulled = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/update-wait") return { status: 404, body: { ok: false, error: { message: "unknown" } } };
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater: makeUpdater({ mode: "auto" }),
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report" });
    const enroll = cloud.requests.find((request) => request.url === "/enroll");
    const hello = cloud.requests.find((request) => request.url === "/hello");
    assert.equal(enroll.body.dshVersion, undefined);
    assert.ok(enroll.body.declared.includes(UPDATER_AUTO_CAPABILITY));
    assert.ok(!enroll.body.declared.includes(UPDATER_MANUAL_CAPABILITY));
    assert.equal(hello.body.dshVersion, "0.3.0-rc.4");
    assert.ok(hello.body.declared.includes(UPDATER_AUTO_CAPABILITY));
    assert.ok(hello.body.declared.includes(UPDATER_V1_CAPABILITY));
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("update-wait job is accepted with the job token, handed off privately, and drains pull", { timeout: 10_000 }, async () => {
  const dir = tempUpdaterDir();
  writeHealth(dir);
  const bridge = createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} });
  const state = { reports: [], updateReports: [], pullCalls: 0 };
  const base = baseCloud(state);
  let offered = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    if (request.url === "/update-report") {
      state.updateReports.push(request);
      return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
    }
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      state.pullCalls += 1;
      return await hangUntilClosed(req);
    }
    if (request.url === "/update-wait") {
      if (!offered) {
        offered = true;
        await delay(10);
        return { status: 200, body: { ok: true, result: { job: updateJob() } } };
      }
      return { status: 200, body: { ok: true, result: { job: null } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater: bridge,
  });
  try {
    runtime.start();
    const requestPath = join(dir, "requests", "job-1.json");
    await waitFor(() => {
      try {
        return statSync(requestPath).isFile();
      } catch {
        return false;
      }
    }, { label: "private handoff request" });
    const requestFile = JSON.parse(readFileSync(requestPath, "utf8"));
    assert.equal(requestFile.jobId, "job-1");
    assert.equal(requestFile.targetVersion, UPDATE_TARGET);
    assert.equal(requestFile.reportToken, "job-token-secret");
    assert.equal(requestFile.cloudBaseUrl, cloud.url);
    assert.equal(JSON.stringify(requestFile).includes("device-token-secret"), false);
    for (const forbidden of ["url", "command", "profile", "dshHome", "dshBin", "restart"]) {
      assert.equal(Object.prototype.hasOwnProperty.call(requestFile, forbidden), false);
    }
    if (process.platform !== "win32") {
      assert.equal(statSync(requestPath).mode & 0o077, 0);
      assert.equal(statSync(join(dir, "requests")).mode & 0o077, 0);
    }

    await waitFor(() => state.updateReports.length > 0, { label: "accepted update report" });
    const accepted = state.updateReports[0];
    assert.equal(accepted.headers.authorization, "Bearer job-token-secret");
    assert.notEqual(accepted.headers.authorization, "Bearer device-token-secret");
    assert.equal(accepted.body.jobId, "job-1");
    assert.equal(accepted.body.state, "accepted");
    assert.equal(JSON.stringify(accepted.body).includes("job-token-secret"), false);

    const pullsAtHandoff = state.pullCalls;
    await delay(80);
    assert.equal(state.pullCalls, pullsAtHandoff, "no pull while drained after handoff");
    assert.equal(runtime.getStatus().updater.state, "handoff");
    const statusText = JSON.stringify(runtime.getStatus());
    assert.equal(statusText.includes("device-token-secret"), false);
    assert.equal(statusText.includes("job-token-secret"), false);
  } finally {
    await runtime.stop();
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pulled task aborts update-wait and no update-wait runs while the task is active", { timeout: 10_000 }, async () => {
  const state = { reports: [], updateWaitCalls: 0, updateWaitDuringTask: false, taskActive: false, events: [] };
  const base = baseCloud(state);
  let pulled = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        // Wait for the concurrent update-wait to reach the server first, so any later
        // update-wait observed while the task is active is a genuinely new call.
        for (let tries = 0; tries < 100 && state.updateWaitCalls === 0; tries += 1) {
          await delay(2);
        }
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/update-wait") {
      state.updateWaitCalls += 1;
      state.events.push({ event: "update-wait", active: state.taskActive, at: Date.now() });
      if (state.taskActive) state.updateWaitDuringTask = true;
      return await hangUntilClosed(req, 500);
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const executor = makeExecutor({
    blockMs: 30,
    onStart: () => {
      state.taskActive = true;
      state.events.push({ event: "task-start", at: Date.now() });
    },
    onFinish: () => {
      state.taskActive = false;
      state.events.push({ event: "task-finish", at: Date.now() });
    },
  });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor,
    updater: makeUpdater({ mode: "auto" }),
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report" });
    assert.ok(state.updateWaitCalls >= 1, "update-wait was attempted while idle");
    assert.equal(
      state.updateWaitDuringTask,
      false,
      `no update-wait while a task was active: ${JSON.stringify(state.events)}`,
    );
    assert.equal(cloud.requests.some((request) => request.url === "/update-report"), false);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("update-wait 404 disables update and falls back to pull for the rest of the session", { timeout: 10_000 }, async () => {
  const state = { reports: [], updateWaitCalls: 0 };
  const base = baseCloud(state);
  let pulled = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        await delay(40);
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/update-wait") {
      state.updateWaitCalls += 1;
      return { status: 404, body: { ok: false, error: { message: "unknown method" } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const logger = makeLogger();
  const runtime = makeRuntime({
    ctx: { logger },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater: makeUpdater({ mode: "auto" }),
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report after fallback" });
    await delay(50);
    assert.equal(state.updateWaitCalls, 1, "update-wait must not be retried after 404");
    assert.equal(cloud.requests.some((request) => request.url === "/update-report"), false);
    assert.match(logger.messages.map((m) => m.text).join("\n"), /update-wait is not available/);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("manual updater never calls update-wait", { timeout: 10_000 }, async () => {
  const state = { reports: [], updateWaitCalls: 0 };
  const base = baseCloud(state);
  let pulled = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      if (!pulled) {
        pulled = true;
        return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
      }
      return { status: 200, body: { ok: true, result: { tasks: [] } } };
    }
    if (request.url === "/update-wait") {
      state.updateWaitCalls += 1;
      return { status: 200, body: { ok: true, result: { job: null } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater: makeUpdater({ mode: "manual" }),
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report" });
    assert.equal(state.updateWaitCalls, 0);
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

for (const [name, job] of [
  ["a job with a cloud-supplied URL", updateJob({ url: "https://evil.example/client.tgz" })],
  ["a job that would downgrade the client", updateJob({ targetVersion: "0.1.0" })],
]) {
  test(`${name} is rejected without handoff or acceptance`, { timeout: 10_000 }, async () => {
    const state = { reports: [] };
    const base = baseCloud(state);
    let pulled = false;
    const cloud = await startFakeCloud(async (request, requests, req) => {
      const handled = await base(request, requests, req);
      if (handled !== undefined) return handled;
      if (request.url === "/pull") {
        if (!pulled) {
          pulled = true;
          await delay(60);
          return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
        }
        return { status: 200, body: { ok: true, result: { tasks: [] } } };
      }
      if (request.url === "/update-wait") {
        return { status: 200, body: { ok: true, result: { job } } };
      }
      return { status: 404, body: { ok: false, error: { message: "unknown" } } };
    });
    const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
    const updater = makeUpdater({ mode: "auto" });
    const runtime = makeRuntime({
      ctx: { logger: makeLogger() },
      config,
      credentials: makeCredentialStore(),
      configEditor: makeConfigEditor(configState),
      entry: { id: "astronexus-client-agent" },
      executor: makeExecutor(),
      updater,
    });
    try {
      runtime.start();
      await waitFor(() => state.reports.length > 0, { label: "task report after rejected job" });
      assert.equal(updater.calls.handoff.length, 0);
      assert.equal(cloud.requests.some((request) => request.url === "/update-report"), false);
    } finally {
      await runtime.stop();
      await cloud.close();
    }
  });
}

test("a handoff failure reports failed with the job token and resumes pull", { timeout: 10_000 }, async () => {
  const state = { reports: [], updateReports: [], pullCalls: 0 };
  const base = baseCloud(state);
  let offered = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    if (request.url === "/update-report") {
      state.updateReports.push(request);
      return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
    }
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      state.pullCalls += 1;
      if (state.pullCalls === 1) return await hangUntilClosed(req);
      return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
    }
    if (request.url === "/update-wait") {
      if (!offered) {
        offered = true;
        return { status: 200, body: { ok: true, result: { job: updateJob() } } };
      }
      return { status: 200, body: { ok: true, result: { job: null } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const updater = makeUpdater({ mode: "auto", handoffError: new Error("request directory is read-only") });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater,
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report after handoff failure" });
    const states = state.updateReports.map((request) => request.body.state);
    assert.deepEqual(states, ["accepted", "failed"]);
    assert.ok(state.updateReports.every((request) => request.headers.authorization === "Bearer job-token-secret"));
    assert.equal(updater.calls.handoff.length, 1);
    assert.ok(state.pullCalls >= 2, "pull resumed after handoff failure");
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("a cancelled job discovered by update-status is not accepted or handed off", { timeout: 10_000 }, async () => {
  const state = { reports: [], updateStatusCalls: [], updateReports: [], pullCalls: 0 };
  const base = baseCloud(state);
  let offered = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    if (request.url === "/update-status") {
      state.updateStatusCalls.push(request);
      return { status: 200, body: { ok: true, result: { state: "cancelled", targetVersion: UPDATE_TARGET } } };
    }
    if (request.url === "/update-report") {
      state.updateReports.push(request);
      return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
    }
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      state.pullCalls += 1;
      if (state.pullCalls === 1) return await hangUntilClosed(req);
      return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
    }
    if (request.url === "/update-wait") {
      if (!offered) {
        offered = true;
        return { status: 200, body: { ok: true, result: { job: updateJob() } } };
      }
      return { status: 200, body: { ok: true, result: { job: null } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const updater = makeUpdater({ mode: "auto" });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater,
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report after cancelled job" });
    assert.equal(updater.calls.handoff.length, 0);
    assert.equal(state.updateReports.length, 0);
    assert.equal(state.updateStatusCalls.length, 1);
    assert.equal(state.updateStatusCalls[0].headers.authorization, "Bearer job-token-secret");
    assert.equal(state.updateStatusCalls[0].body.jobId, "job-1");
    assert.equal(runtime.getStatus().updater.state, "failed");
  } finally {
    await runtime.stop();
    await cloud.close();
  }
});

test("a helper result of failed resumes pull after draining", { timeout: 10_000 }, async () => {
  const dir = tempUpdaterDir();
  writeHealth(dir);
  writeResult(join(dir, "results"), {
    jobId: "job-1",
    targetVersion: UPDATE_TARGET,
    outcome: "failed",
    reason: "manifest-invalid",
  });
  const bridge = createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} });
  const state = { reports: [], updateReports: [], pullCalls: 0 };
  const base = baseCloud(state);
  let offered = false;
  const cloud = await startFakeCloud(async (request, requests, req) => {
    if (request.url === "/update-report") {
      state.updateReports.push(request);
      return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
    }
    const handled = await base(request, requests, req);
    if (handled !== undefined) return handled;
    if (request.url === "/pull") {
      state.pullCalls += 1;
      if (state.pullCalls === 1) return await hangUntilClosed(req);
      return { status: 200, body: { ok: true, result: { tasks: [taskEnvelope] } } };
    }
    if (request.url === "/update-wait") {
      if (!offered) {
        offered = true;
        return { status: 200, body: { ok: true, result: { job: updateJob() } } };
      }
      return { status: 200, body: { ok: true, result: { job: null } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  const { config, state: configState } = makeConfig({ cloudBaseUrl: cloud.url, pairingCode: "pair-code" });
  const runtime = makeRuntime({
    ctx: { logger: makeLogger() },
    config,
    credentials: makeCredentialStore(),
    configEditor: makeConfigEditor(configState),
    entry: { id: "astronexus-client-agent" },
    executor: makeExecutor(),
    updater: bridge,
  });
  try {
    runtime.start();
    await waitFor(() => state.reports.length > 0, { label: "task report after failed helper result" });
    assert.ok(state.pullCalls >= 2, "pull resumed after helper failure result");
    assert.deepEqual(state.updateReports.map((request) => request.body.state), ["accepted"]);
  } finally {
    await runtime.stop();
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
