import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { AgentRegistry } from "@astronexus/dsh-domain/executor/registry.ts";
import { SqliteTaskStore } from "@astronexus/dsh-domain/executor/sqlite-store.ts";
import { apply } from "@astronexus/dsh-plugin-gateway";

const RUNNER = new URL("../device/runner/runner.mjs", import.meta.url).pathname;
const RUNNER_VERSION = "0.1.0";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

/** Wait for a child to exit, failing (and killing it) instead of hanging a test forever. */
function waitForExit(child, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("runner did not exit"));
    }, timeoutMs);
    once(child, "exit").then(([code]) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await waitForExit(child, 3000).catch(() => {});
}

/** A stand-in for `dsh`: it ignores its arguments and prints the answer on stdout. */
function fakeDsh(dir, body = `printf '已修好 README，测试通过。\\n'\n`) {
  const path = join(dir, "fake-dsh.sh");
  writeFileSync(path, `#!/bin/sh\n${body}`, { mode: 0o755 });
  return path;
}

/** A Node stand-in for `dsh` that needs async fetches (the permission-bridge tests). */
function fakeNodeDsh(dir, source) {
  const path = join(dir, "fake-dsh.mjs");
  writeFileSync(path, `#!/usr/bin/env node\n${source}`, { mode: 0o755 });
  return path;
}

/**
 * The shipped runner, driven as a real child process against the real gateway handler. This is
 * the device path end to end without a phone: protocol, token, claim, execute, report.
 */
test("the reference device runner completes a delegated worker task", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir, `printf '已收到并处理。\\n'\n`);
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "laptop", kind: "dsh", declared: ["shell"] },
  ]);
  const disposers = [];
  const routes = [];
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
  };
  apply(ctx, {
    dbPath: ":memory:",
    path: "/_runner",
    tokens: { "runner-token": "laptop" },
    pullTimeoutMs: 400,
    pollMs: 30,
  });

  const server = createServer((req, res) => {
    const pathname = (req.url ?? "").split("?")[0];
    const route = matchRoute(routes, pathname);
    if (route) {
      // The web server's auth layer normally attaches the human principal; this test server has
      // no login, so the owner route gets the owner peer directly (device routes stay anonymous).
      const peer = pathname.startsWith("/_astronexus/devices")
        ? { principal: { kind: "owner" } }
        : undefined;
      void route.handler(req, res, peer);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const origin = `${base}/_runner`;

  const task = await store.submit({
    agentId: "laptop",
    objective: "修一下 README",
    requires: ["shell"],
  });

  const child = spawn(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      ASTRO_EXECUTOR_URL: origin,
      ASTRO_TOKEN: "runner-token",
      ASTRO_AGENT_ID: "laptop",
      ASTRO_STATE_FILE: join(dir, "device-state.json"),
      ASTRO_PAIR_CODE: "",
      ASTRO_CAPS: "shell",
      // Existing device configs still pass this; only the worker path exists now.
      ASTRO_MODE: "dsh",
      ASTRO_DSH_COMMAND: fake,
      ASTRO_CWD: dir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  try {
    const done = await waitFor(async () => {
      const current = await store.get(task.taskId);
      return current && current.state === "done" ? current : undefined;
    });
    assert.ok(done, `task never finished; runner stderr:\n${stderr}`);
    assert.equal(done.attempts, 1);
    assert.match(JSON.stringify(done.outcome), /已收到并处理/);
    assert.equal(registry.get("laptop")?.online, true);
    assert.match(stderr, /registered as laptop \(mode=dsh\); granted=\[shell\]/);

    // The real gateway rotates credentials: the next successful response carries a top-level
    // rotationToken, the runner atomically swaps its state file, and the next request proves the
    // new token while the old one is revoked on first use.
    const rotate = await fetch(`${base}/_astronexus/devices/rotate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "laptop" }),
    });
    assert.equal(rotate.status, 200);
    const statePath = join(dir, "device-state.json");
    const rotated = await waitFor(async () => {
      try {
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        return state.token !== "runner-token" ? state : undefined;
      } catch {
        return undefined;
      }
    }, 8000);
    assert.ok(rotated, `runner never persisted the rotated token; stderr:\n${stderr}`);
    assert.equal(rotated.agentId, "laptop");
    assert.equal(statSync(statePath).mode & 0o777, 0o600);
    assert.equal(stderr.includes("runner-token"), false);
    assert.equal(stderr.includes(rotated.token), false);
    const helloWith = (token) =>
      fetch(`${origin}/hello`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ kind: "dsh", declared: ["shell"] }),
      });
    const oldTokenDead = await waitFor(async () => {
      const response = await helloWith("runner-token");
      return response.status === 401 ? true : undefined;
    }, 8000);
    assert.ok(oldTokenDead, "the old token should be revoked once the runner uses the new one");
    assert.equal((await helloWith(rotated.token)).status, 200);
  } finally {
    child.kill("SIGTERM");
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a default owner pairing code enrolls the shipped DSH runner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-pair-"));
  const fake = fakeDsh(dir, `printf 'ok\\n'\n`);
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([], { leaseTtlMs: 60_000 });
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
    dbPath: ":memory:",
    path: "/_pair",
    pullTimeoutMs: 400,
    pollMs: 30,
  });

  const server = createServer((req, res) => {
    const pathname = (req.url ?? "").split("?")[0];
    const route = matchRoute(routes, pathname);
    if (route) {
      const peer = pathname.startsWith("/_astronexus/devices")
        ? { principal: { kind: "owner" } }
        : undefined;
      void route.handler(req, res, peer);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const statePath = join(dir, "device-state.json");
  let child;
  let stderr = "";

  try {
    // No `kind` in this request: this is the default pair path an operator reaches in the Web UI
    // or through the CLI. It must match the current worker runner's hello/enroll kind (`dsh`).
    const pairResponse = await fetch(`${base}/_astronexus/devices/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Paired by default", allow: ["shell"] }),
    });
    assert.equal(pairResponse.status, 200);
    const paired = await pairResponse.json();
    assert.equal(paired.ok, true);
    assert.equal(paired.pairing.kind, "dsh");

    child = spawn(process.execPath, [RUNNER], {
      env: {
        ...process.env,
        ASTRO_EXECUTOR_URL: `${base}/_pair`,
        ASTRO_TOKEN: "",
        ASTRO_AGENT_ID: "",
        ASTRO_STATE_FILE: statePath,
        ASTRO_PAIR_CODE: paired.pairing.code,
        ASTRO_CAPS: "shell",
        ASTRO_MODE: "dsh",
        ASTRO_DSH_COMMAND: fake,
        ASTRO_CWD: dir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const device = await waitFor(() => {
      const found = gateway.devices.list().find((item) => item.label === "Paired by default");
      return found && found.lastSeenAt !== null && /registered as /.test(stderr)
        ? found
        : undefined;
    }, 8000);
    assert.ok(device, `runner never enrolled/helloed; stderr:\n${stderr}`);
    assert.equal(device.kind, "dsh");
    assert.equal(device.status, "active");
    assert.equal(device.source, "paired");
    assert.deepEqual(device.allow, ["shell"]);
    assert.equal(registry.get(device.agentId)?.kind, "dsh");
    assert.equal(registry.get(device.agentId)?.online, true);
    assert.match(stderr, /registered as .*\(mode=dsh\); granted=\[shell\]/);
    assert.equal(stderr.includes(paired.pairing.code), false);
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).agentId, device.agentId);
  } finally {
    await stopChild(child);
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worker task runs the local harness session and reports its answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir);
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "laptop", kind: "dsh", declared: ["shell"] },
  ]);
  const disposers = [];
  const routes = [];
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
  };
  apply(ctx, { dbPath: ":memory:", path: "/_runner3", tokens: { t3: "laptop" }, pullTimeoutMs: 400, pollMs: 30 });

  const server = createServer((req, res) => {
    const route = matchRoute(routes, req.url ?? "");
    if (route) {
      void route.handler(req, res);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}/_runner3`;

  const task = await store.submit({
    agentId: "laptop",
    objective: "修一下 README",
    requires: ["shell"],
  });
  const child = spawn(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      ASTRO_EXECUTOR_URL: origin,
      ASTRO_TOKEN: "t3",
      ASTRO_AGENT_ID: "laptop",
      ASTRO_STATE_FILE: join(dir, "device-state.json"),
      ASTRO_PAIR_CODE: "",
      ASTRO_CAPS: "shell",
      ASTRO_MODE: "dsh",
      ASTRO_DSH_COMMAND: fake,
      ASTRO_DSH_PROFILE: "headless",
      ASTRO_CWD: dir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const done = await waitFor(async () => {
      const current = await store.get(task.taskId);
      return current && current.state === "done" ? current : undefined;
    });
    assert.ok(done, "task never finished");
    assert.match(JSON.stringify(done.outcome), /已修好 README/);
    assert.equal(done.outcome.exitCode, 0);
  } finally {
    child.kill("SIGTERM");
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A stand-in cloud for the runner-as-client tests: it speaks the gateway protocol but answers
 * from a queue the test controls, so what the runner *asks for* is directly observable. The test
 * above uses the real gateway handler for the end-to-end path; these are about the runner's own
 * decisions (claim size, retries, root checks).
 */
async function fakeCloud({ granted = ["shell"], queue = [], answer } = {}) {
  const calls = [];
  const reports = [];
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-cloud-"));
  const server = createServer((req, res) => {
    const method = (req.url ?? "").split("?")[0].split("/").pop();
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      void (async () => {
        const payload = body === "" ? {} : JSON.parse(body);
        calls.push({ method, payload, authorization: req.headers.authorization });
        // The answerer may return a promise to hold a response open (rotation concurrency tests).
        const planned = await answer?.(method, payload, calls);
        if (planned?.status) {
          res.writeHead(planned.status, { "content-type": "text/plain" }).end(planned.body ?? "boom");
          return;
        }
        if (method === "hello") {
          send(res, { ok: true, result: { accepted: true, granted, leaseTtlMs: 60_000 } });
          return;
        }
        if (method === "pull") {
          // The real gateway long-polls; an empty answer here would spin the runner's loop.
          const tasks = queue.splice(0, payload.capacity ?? 1);
          if (tasks.length === 0) {
            setTimeout(() => send(res, { ok: true, result: { tasks: [] } }), 30);
            return;
          }
          send(res, { ok: true, result: { tasks } });
          return;
        }
        if (method === "report") {
          reports.push(payload);
          send(res, { ok: true, result: { accepted: true, state: payload.outcome?.kind } });
          return;
        }
        if (method === "heartbeat") {
          send(res, { ok: true, result: { accepted: true, expiresAt: Date.now() + 60_000 } });
          return;
        }
        send(res, { ok: true, result: {} });
      })().catch(() => {
        if (!res.writableEnded) res.writeHead(500).end();
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  const spawnRunner = (env = {}) => {
    const child = spawn(process.execPath, [RUNNER], {
      env: {
        ...process.env,
        ASTRO_EXECUTOR_URL: `http://127.0.0.1:${server.address().port}/_fake`,
        // A state file lives in this cloud's temp dir unless the test overrides it, so a
        // developer's real device credential can never influence a test.
        ASTRO_TOKEN: "fake-token",
        ASTRO_AGENT_ID: "laptop",
        ASTRO_PAIR_CODE: "",
        ASTRO_STATE_FILE: join(dir, "device.json"),
        ASTRO_CAPS: "shell",
        ASTRO_MODE: "dsh",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    return { child, stderr: () => stderr };
  };

  const close = async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  };

  return { calls, reports, dir, spawnRunner, close };
}

/** Enrollment returning one fixed device; the token is only ever a test value. */
function enrollAnswer({ agentId = "paired-device", token = "issued-device-token-1234567890" } = {}) {
  return (method) => {
    if (method !== "enroll") return undefined;
    return {
      status: 200,
      body: JSON.stringify({
        ok: true,
        result: {
          agentId,
          token,
          tokenExpiresAt: null,
          label: "Paired laptop",
          kind: "dsh",
          declared: ["shell"],
          allow: [],
          maxConcurrency: 1,
          leaseTtlMs: 60_000,
          version: RUNNER_VERSION,
        },
      }),
    };
  };
}

test("a pairing code enrolls once, stores a 0600 state file, and later starts prefer that file", async () => {
  const issuedToken = "issued-device-token-1234567890";
  const pairedAgent = "paired-device";
  const cloud = await fakeCloud({ answer: enrollAnswer({ agentId: pairedAgent, token: issuedToken }) });
  const statePath = join(cloud.dir, "state", "device.json");
  const pairingCode = "pair-code-abcdefghijklmnop";
  let first;
  let second;
  try {
    first = cloud.spawnRunner({
      ASTRO_TOKEN: "",
      ASTRO_AGENT_ID: "",
      ASTRO_PAIR_CODE: pairingCode,
      ASTRO_STATE_FILE: statePath,
    });
    const firstHello = await waitFor(() => cloud.calls.find((call) => call.method === "hello"));
    assert.ok(firstHello, `never helloed; stderr:\n${first.stderr()}`);

    const enrollCalls = cloud.calls.filter((call) => call.method === "enroll");
    assert.equal(enrollCalls.length, 1);
    assert.deepEqual(enrollCalls[0].payload, {
      code: pairingCode,
      kind: "dsh",
      declared: ["shell"],
      maxConcurrency: 1,
      version: RUNNER_VERSION,
    });
    assert.equal(enrollCalls[0].authorization, undefined);
    assert.equal(firstHello.authorization, `Bearer ${issuedToken}`);
    assert.equal(firstHello.payload.agentId, pairedAgent);
    assert.equal(firstHello.payload.version, RUNNER_VERSION);
    assert.equal("allow" in firstHello.payload, false);

    const stateText = readFileSync(statePath, "utf8");
    const state = JSON.parse(stateText);
    assert.equal(state.agentId, pairedAgent);
    assert.equal(state.token, issuedToken);
    assert.equal(state.schemaVersion, 1);
    assert.equal(stateText.includes(pairingCode), false, "the raw pairing code must never reach disk");
    assert.equal("code" in state, false);
    if (process.platform !== "win32") {
      assert.equal(statSync(statePath).mode & 0o777, 0o600);
      assert.equal(statSync(dirname(statePath)).mode & 0o777, 0o700);
    }
    assert.equal(first.stderr().includes(pairingCode), false);
    assert.equal(first.stderr().includes(issuedToken), false);
    await stopChild(first.child);

    // A restart with another pairing code and static credentials must still use the state file:
    // no second enroll, no code consumption, and the identity/token come from disk.
    second = cloud.spawnRunner({
      ASTRO_TOKEN: "static-token-should-lose-123",
      ASTRO_AGENT_ID: "static-agent-should-lose",
      ASTRO_PAIR_CODE: "another-pairing-code-must-be-ignored",
      ASTRO_STATE_FILE: statePath,
    });
    const secondHello = await waitFor(() => cloud.calls.filter((call) => call.method === "hello")[1]);
    assert.ok(secondHello, `second runner never helloed; stderr:\n${second.stderr()}`);
    assert.equal(cloud.calls.filter((call) => call.method === "enroll").length, 1);
    assert.equal(secondHello.authorization, `Bearer ${issuedToken}`);
    assert.equal(secondHello.payload.agentId, pairedAgent);
  } finally {
    await stopChild(first?.child);
    await stopChild(second?.child);
    await cloud.close();
  }
});

test("without ASTRO_STATE_FILE the default per-user state path is used", async () => {
  const cloud = await fakeCloud({
    answer: enrollAnswer({ agentId: "default-path-device", token: "default-path-token-1234567890" }),
  });
  const home = join(cloud.dir, "home");
  const localAppData = join(cloud.dir, "localappdata");
  const expected =
    process.platform === "win32"
      ? join(localAppData, "AstroNexus", "device.json")
      : join(home, ".config", "astronexus", "device.json");
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_PAIR_CODE: "default-path-pairing-code-123456",
    ASTRO_STATE_FILE: "",
    HOME: home,
    XDG_CONFIG_HOME: "",
    LOCALAPPDATA: localAppData,
  });
  try {
    const hello = await waitFor(() => cloud.calls.find((call) => call.method === "hello"));
    assert.ok(hello, `never helloed; stderr:\n${runner.stderr()}`);
    assert.equal(existsSync(expected), true, `expected state at ${expected}`);
    assert.equal(JSON.parse(readFileSync(expected, "utf8")).token, "default-path-token-1234567890");
    if (process.platform !== "win32") {
      assert.equal(statSync(expected).mode & 0o777, 0o600);
    }
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a rejected pairing code fails fast and never falls back to static credentials", async () => {
  const pairingCode = "rejected-pairing-code-1234567890";
  const cloud = await fakeCloud({
    // A hostile/broken server echoes the request secret; the runner must still redact it.
    answer: (method, payload) => {
      if (method !== "enroll") return undefined;
      return {
        status: 401,
        body: JSON.stringify({
          ok: false,
          error: { code: "enrollment_failed", message: `pairing code ${payload.code} is not valid` },
        }),
      };
    },
  });
  const statePath = join(cloud.dir, "device.json");
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "static-token-must-not-rescue",
    ASTRO_AGENT_ID: "laptop",
    ASTRO_PAIR_CODE: pairingCode,
    ASTRO_STATE_FILE: statePath,
  });
  try {
    const exitCode = await waitForExit(runner.child, 8000);
    assert.equal(exitCode, 2);
    assert.equal(cloud.calls.filter((call) => call.method === "enroll").length, 1);
    assert.equal(cloud.calls.some((call) => call.method === "hello"), false);
    assert.match(runner.stderr(), /enroll failed: HTTP 401/);
    assert.equal(runner.stderr().includes(pairingCode), false);
    assert.equal(existsSync(statePath), false);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("an authentication 4xx from hello fails the runner instead of retrying forever", async () => {
  const cloud = await fakeCloud({
    answer: (method, _payload, calls) => {
      if (method !== "hello") return undefined;
      const bearer = String(calls.at(-1)?.authorization ?? "");
      // Reflect the credential in the body to prove errors are sanitized before logging.
      return {
        status: 401,
        body: JSON.stringify({ ok: false, error: { message: `device token ${bearer} is not valid` } }),
      };
    },
  });
  const statePath = join(cloud.dir, "device.json");
  const revokedToken = "revoked-token-abcdef123456";
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: revokedToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
  });
  try {
    const exitCode = await waitForExit(runner.child, 8000);
    assert.equal(exitCode, 2);
    assert.equal(cloud.calls.filter((call) => call.method === "hello").length, 1);
    assert.match(runner.stderr(), /hello failed: HTTP 401/);
    assert.equal(runner.stderr().includes(revokedToken), false);
    // A 401 does not delete or replace the credential: the operator decides whether to re-pair.
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).token, revokedToken);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a top-level rotationToken is persisted before use and never copied into task data", async () => {
  const oldToken = "old-rotation-token-abcdef123456";
  const newToken = "new-rotation-token-abcdef123456";
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-rotation", objective: "rotate while working", requires: ["shell"] })],
    answer: (method) => {
      if (method !== "hello") return undefined;
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { accepted: true, granted: ["shell"], leaseTtlMs: 60_000 },
          rotationToken: newToken,
          rotationGraceUntil: Date.now() + 60_000,
        }),
      };
    },
  });
  const fake = fakeDsh(cloud.dir, `printf 'ok\\n'\n`);
  const statePath = join(cloud.dir, "device.json");
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: oldToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
    ASTRO_DSH_COMMAND: fake,
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-rotation"),
      12_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);

    const hello = cloud.calls.find((call) => call.method === "hello");
    assert.equal(hello.authorization, `Bearer ${oldToken}`);
    const afterHello = cloud.calls.filter((call) => call.method !== "hello" && call.method !== "enroll");
    assert.ok(afterHello.length > 0);
    for (const call of afterHello) {
      assert.equal(call.authorization, `Bearer ${newToken}`, `${call.method} must use the rotated token`);
    }
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    assert.equal(state.agentId, "laptop");
    assert.equal(state.token, newToken);
    assert.equal(readFileSync(statePath, "utf8").includes(oldToken), false);
    if (process.platform !== "win32") {
      assert.equal(statSync(statePath).mode & 0o777, 0o600);
    }
    const reportsText = JSON.stringify(cloud.reports);
    assert.equal(reportsText.includes(oldToken), false);
    assert.equal(reportsText.includes(newToken), false);
    assert.equal(reportsText.includes("rotationToken"), false);
    assert.equal(JSON.stringify(cloud.calls.map((call) => call.payload)).includes(newToken), false);
    assert.equal(runner.stderr().includes(oldToken), false);
    assert.equal(runner.stderr().includes(newToken), false);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

const BRIDGE_ROTATION_SCRIPT = `
import { writeFileSync } from "node:fs";

const bridgeUrl = process.env.ASTRO_PERMISSION_BRIDGE_URL;
const secret = process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
const response = await fetch(bridgeUrl + "/permission.context", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: "Bearer " + secret },
  body: JSON.stringify({
    token: "worker-supplied-token",
    deviceToken: "worker-supplied-device",
    rotationToken: "worker-supplied-rotation",
    rotationGraceUntil: 1,
  }),
});
const body = await response.json();
writeFileSync(process.env.BRIDGE_TEST_RESULT_FILE, JSON.stringify({
  status: response.status,
  body,
  token: process.env.ASTRO_TOKEN ?? null,
  pairCode: process.env.ASTRO_PAIR_CODE ?? null,
  stateFile: process.env.ASTRO_STATE_FILE ?? null,
  astroKeys: Object.keys(process.env).filter((key) => key.startsWith("ASTRO_")).sort(),
}));
console.log("rotation-bridge-ok");
`;

test("health keeps the device online through a long task without any lease heartbeat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-health-"));
  const fake = fakeDsh(dir, `sleep 1.6\nprintf 'slow ok\\n'\n`);
  const store = new SqliteTaskStore(":memory:", { leaseTtlMs: 60_000 });
  const registry = new AgentRegistry([
    { agentId: "laptop", kind: "dsh", declared: ["shell"] },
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
    dbPath: ":memory:",
    path: "/_health",
    tokens: { "health-token": "laptop" },
    pullTimeoutMs: 400,
    pollMs: 30,
    leaseTtlMs: 60_000,
    // A device with no handshake for this long flips offline. The lease is 60s, so the lease
    // heartbeat interval is 20s: only the independent health loop can keep it online here.
    staleAfterMs: 150,
    reapIntervalMs: 20,
  });
  const server = createServer((req, res) => {
    const route = matchRoute(routes, req.url ?? "");
    if (route) {
      void route.handler(req, res);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}/_health`;

  const task = await store.submit({
    agentId: "laptop",
    objective: "run longer than the stale window",
    requires: ["shell"],
  });
  const child = spawn(process.execPath, [RUNNER], {
    env: {
      ...process.env,
      ASTRO_EXECUTOR_URL: origin,
      ASTRO_TOKEN: "health-token",
      ASTRO_AGENT_ID: "laptop",
      ASTRO_STATE_FILE: join(dir, "device-state.json"),
      ASTRO_PAIR_CODE: "",
      ASTRO_CAPS: "shell",
      ASTRO_MODE: "dsh",
      ASTRO_DSH_COMMAND: fake,
      ASTRO_CWD: dir,
      ASTRO_HEALTH_INTERVAL_MS: "100",
      ASTRO_RUNNER_VERSION: "9.8.7",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const busy = await waitFor(() => {
      const device = gateway?.devices.get("laptop");
      return device?.health?.status === "busy" && device.health.taskId === task.taskId
        ? device
        : undefined;
    }, 5_000);
    assert.ok(busy, `runner never reported a busy health state; stderr:\n${stderr}`);
    assert.equal(busy.version, "9.8.7");
    assert.equal(typeof busy.lastSeenAt, "number");
    assert.equal(registry.get("laptop")?.online, true);

    // Remain inside the stale window and keep checking while the worker is still running: the
    // health loop, not a lease heartbeat, is what refreshes lastSeenAt.
    const until = Date.now() + 400;
    while (Date.now() < until) {
      assert.equal((await store.get(task.taskId))?.state, "running");
      assert.equal(registry.get("laptop")?.online, true);
      await sleep(30);
    }

    const done = await waitFor(async () => {
      const current = await store.get(task.taskId);
      return current && current.state === "done" ? current : undefined;
    }, 5_000);
    assert.ok(done, `task never finished; stderr:\n${stderr}`);
    const idle = await waitFor(() => {
      const device = gateway?.devices.get("laptop");
      return device?.health?.status === "idle" ? device : undefined;
    }, 3_000);
    assert.ok(idle, `runner never reported idle after the task; stderr:\n${stderr}`);
    assert.equal("taskId" in idle.health, false);
    assert.equal(idle.version, "9.8.7");
    assert.equal(stderr.includes("health-token"), false);
  } finally {
    child.kill("SIGTERM");
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the bridge uses the rotated token while worker env and bridge bodies stay credential-free", async () => {
  const oldToken = "bridge-old-token-abcdef123456";
  const newToken = "bridge-new-token-abcdef123456";
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-bridge-rotation", objective: "bridge after rotation", requires: ["shell"] })],
    answer: (method) => {
      if (method !== "hello") return undefined;
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { accepted: true, granted: ["shell"], leaseTtlMs: 60_000 },
          rotationToken: newToken,
          rotationGraceUntil: Date.now() + 60_000,
        }),
      };
    },
  });
  const fake = fakeNodeDsh(cloud.dir, BRIDGE_ROTATION_SCRIPT);
  const statePath = join(cloud.dir, "device.json");
  const resultFile = join(cloud.dir, "worker-result.json");
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: oldToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
    ASTRO_DSH_COMMAND: fake,
    BRIDGE_TEST_RESULT_FILE: resultFile,
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-bridge-rotation"),
      12_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    const result = JSON.parse(readFileSync(resultFile, "utf8"));
    assert.equal(result.status, 200);
    assert.equal(result.token, null, "the worker must not see the device token env");
    assert.equal(result.pairCode, null);
    assert.equal(result.stateFile, null);
    assert.deepEqual(result.astroKeys, [
      "ASTRO_PERMISSION_BRIDGE_SECRET",
      "ASTRO_PERMISSION_BRIDGE_URL",
    ]);

    const permissionCall = cloud.calls.find((call) => call.method === "permission.context");
    assert.ok(permissionCall);
    assert.equal(permissionCall.authorization, `Bearer ${newToken}`);
    assert.equal(permissionCall.payload.taskId, "t-bridge-rotation");
    for (const field of ["token", "deviceToken", "rotationToken", "rotationGraceUntil"]) {
      assert.equal(field in permissionCall.payload, false, `${field} must not be forwarded by the bridge`);
    }
    const reportCall = cloud.calls.find((call) => call.method === "report");
    assert.equal(reportCall.authorization, `Bearer ${newToken}`);
    assert.equal(runner.stderr().includes(oldToken), false);
    assert.equal(runner.stderr().includes(newToken), false);
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).token, newToken);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a rotation issued on a bridge response stays above the worker and later calls use the new token", async () => {
  const oldToken = "bridge-response-old-token-abcdef123456";
  const newToken = "bridge-response-new-token-abcdef123456";
  let rotated = false;
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-bridge-response-rotation", objective: "rotate on bridge", requires: ["shell"] })],
    answer: (method) => {
      if (method !== "permission.context" || rotated) return undefined;
      rotated = true;
      return {
        status: 200,
        body: JSON.stringify({
          ok: true,
          result: { grants: [] },
          rotationToken: newToken,
          rotationGraceUntil: Date.now() + 60_000,
        }),
      };
    },
  });
  const fake = fakeNodeDsh(cloud.dir, BRIDGE_ROTATION_SCRIPT);
  const statePath = join(cloud.dir, "device.json");
  const resultFile = join(cloud.dir, "worker-result.json");
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: oldToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
    ASTRO_DSH_COMMAND: fake,
    BRIDGE_TEST_RESULT_FILE: resultFile,
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-bridge-response-rotation"),
      12_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    // The worker receives only the bridge result; the rotation token at the response's JSON top
    // level is consumed by the runner's call path and never appears in the bridge reply or env.
    const result = JSON.parse(readFileSync(resultFile, "utf8"));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { grants: [] });
    assert.equal(JSON.stringify(result).includes(newToken), false);
    assert.equal(JSON.stringify(result).includes("rotationToken"), false);
    assert.equal(result.token, null);
    assert.deepEqual(result.astroKeys, [
      "ASTRO_PERMISSION_BRIDGE_SECRET",
      "ASTRO_PERMISSION_BRIDGE_URL",
    ]);

    const permissionCall = cloud.calls.find((call) => call.method === "permission.context");
    assert.ok(permissionCall);
    assert.equal(permissionCall.authorization, `Bearer ${oldToken}`);
    const reportCall = cloud.calls.find((call) => call.method === "report");
    assert.ok(reportCall);
    assert.equal(reportCall.authorization, `Bearer ${newToken}`);
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).token, newToken);
    assert.equal(runner.stderr().includes(oldToken), false);
    assert.equal(runner.stderr().includes(newToken), false);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("an old-token request that gets 401 after a rotation retries once with the new token", async () => {
  const oldToken = "rotation-retry-old-token-abcdef123456";
  const newToken = "rotation-retry-new-token-abcdef123456";
  const oldAuth = `Bearer ${oldToken}`;
  const newAuth = `Bearer ${newToken}`;
  let rotationIssued = false;
  let newTokenUsed = false;
  let heldPull = null;
  let oldPullHeld = false;
  let newerPullCalls = 0;
  const cloud = await fakeCloud({
    answer: (method, _payload, calls) => {
      const auth = calls.at(-1)?.authorization;
      if (method === "health") {
        if (!rotationIssued && auth === oldAuth && heldPull !== null) {
          rotationIssued = true;
          return {
            status: 200,
            body: JSON.stringify({
              ok: true,
              result: { accepted: true },
              rotationToken: newToken,
              rotationGraceUntil: Date.now() + 60_000,
            }),
          };
        }
        if (rotationIssued && auth === newAuth && !newTokenUsed) {
          newTokenUsed = true;
          if (heldPull !== null) {
            const release = heldPull;
            heldPull = null;
            // The request was made with the old token and only answered now, after the new token
            // was promoted; the gateway's revalidation would reject it exactly like this.
            release({
              status: 401,
              body: JSON.stringify({ ok: false, error: { message: "device token is not valid" } }),
            });
          }
        }
        return undefined;
      }
      if (method === "pull") {
        if (!rotationIssued && auth === oldAuth && !oldPullHeld) {
          oldPullHeld = true;
          return new Promise((resolve) => {
            heldPull = resolve;
          });
        }
        if (auth === newAuth) newerPullCalls += 1;
      }
      return undefined;
    },
  });
  const statePath = join(cloud.dir, "device.json");
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: oldToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
    ASTRO_HEALTH_INTERVAL_MS: "100",
  });
  try {
    const retried = await waitFor(() => (newerPullCalls > 0 ? true : undefined), 8_000);
    assert.ok(
      retried,
      `the old-token pull was not retried with the rotated token; stderr:\n${runner.stderr()}`,
    );
    assert.equal(oldPullHeld, true);
    assert.equal(rotationIssued, true);
    assert.equal(newTokenUsed, true);
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).token, newToken);
    assert.equal(runner.stderr().includes(oldToken), false);
    assert.equal(runner.stderr().includes(newToken), false);
    // The 401 was absorbed by the one-shot retry, not surfaced as a pull failure.
    assert.equal(/pull 失败/.test(runner.stderr()), false);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("an out-of-order rotation response for a superseded credential cannot roll the token back", async () => {
  const oldToken = "rotation-order-old-token-abcdef123456";
  const newerToken = "rotation-order-newer-token-abcdef123456";
  const staleToken = "rotation-order-stale-token-abcdef123456";
  const oldAuth = `Bearer ${oldToken}`;
  const newerAuth = `Bearer ${newerToken}`;
  const staleAuth = `Bearer ${staleToken}`;
  let heldPull = null;
  let oldPullHeld = false;
  let newerIssued = false;
  let staleDelivered = false;
  let newerPullCalls = 0;
  const cloud = await fakeCloud({
    answer: (method, _payload, calls) => {
      const auth = calls.at(-1)?.authorization;
      if (method === "health") {
        if (auth === oldAuth && !newerIssued && heldPull !== null) {
          newerIssued = true;
          return {
            status: 200,
            body: JSON.stringify({
              ok: true,
              result: { accepted: true },
              rotationToken: newerToken,
              rotationGraceUntil: Date.now() + 60_000,
            }),
          };
        }
        if (auth === newerAuth && newerIssued && !staleDelivered && heldPull !== null) {
          staleDelivered = true;
          const release = heldPull;
          heldPull = null;
          // A delayed response to the old-token request: it still carries an older rotation token.
          release({
            status: 200,
            body: JSON.stringify({
              ok: true,
              result: { tasks: [] },
              rotationToken: staleToken,
              rotationGraceUntil: Date.now() + 60_000,
            }),
          });
        }
        return undefined;
      }
      if (method === "pull") {
        if (auth === oldAuth && !oldPullHeld) {
          oldPullHeld = true;
          return new Promise((resolve) => {
            heldPull = resolve;
          });
        }
        if (auth === newerAuth) newerPullCalls += 1;
      }
      return undefined;
    },
  });
  const statePath = join(cloud.dir, "device.json");
  writeFileSync(
    statePath,
    JSON.stringify({ schemaVersion: 1, agentId: "laptop", token: oldToken }),
    { mode: 0o600 },
  );
  const runner = cloud.spawnRunner({
    ASTRO_TOKEN: "",
    ASTRO_AGENT_ID: "",
    ASTRO_STATE_FILE: statePath,
    ASTRO_HEALTH_INTERVAL_MS: "100",
  });
  try {
    const keptNewer = await waitFor(
      () => (staleDelivered && newerPullCalls > 0 ? true : undefined),
      8_000,
    );
    assert.ok(
      keptNewer,
      `the older rotation token was not ignored; stderr:\n${runner.stderr()}`,
    );
    assert.equal(JSON.parse(readFileSync(statePath, "utf8")).token, newerToken);
    assert.equal(
      cloud.calls.some((call) => call.authorization === staleAuth),
      false,
      "no request may use the superseded rotation token",
    );
    assert.equal(
      runner.stderr().includes("superseded credential; ignored"),
      true,
      "the stale rotation should be rejected by generation, not applied",
    );
    assert.equal(
      (runner.stderr().match(/credential rotated/g) ?? []).length,
      1,
      "only the newer rotation may be applied",
    );
    assert.equal(runner.stderr().includes(oldToken), false);
    assert.equal(runner.stderr().includes(newerToken), false);
    assert.equal(runner.stderr().includes(staleToken), false);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

function send(res, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function envelope({ taskId, objective, requires, cwd, model, provider, temporaryKey, leaseId = `lease-${taskId}` }) {
  return {
    taskId,
    objective,
    requires,
    ...(cwd === undefined ? {} : { cwd }),
    ...(model === undefined ? {} : { model }),
    ...(provider === undefined ? {} : { provider }),
    ...(temporaryKey === undefined ? {} : { temporaryKey }),
    attempt: 1,
    lease: { leaseId, expiresAt: Date.now() + 60_000 },
  };
}

/** Run one short task and return the argv the fake worker actually received. */
async function runTaskWithDshArgs(dshArgsValue) {
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-args", objective: "do the thing", requires: ["shell"] })],
  });
  const argsFile = join(cloud.dir, "argv.txt");
  const fake = fakeDsh(
    cloud.dir,
    `printf '%s\\n' "$@" > "$DSH_ARGS_FILE"\nprintf 'ok\\n'\n`,
  );
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    ASTRO_DSH_ARGS: dshArgsValue,
    DSH_ARGS_FILE: argsFile,
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-args"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    return readFileSync(argsFile, "utf8").replace(/\n$/, "").split("\n");
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
}

test("a runner asks for one task at a time even when configured for more", async () => {
  const cloud = await fakeCloud({});
  const { child, stderr } = cloud.spawnRunner({ ASTRO_POLL_CAPACITY: "4" });

  try {
    const pulls = await waitFor(async () => {
      const seen = cloud.calls.filter((call) => call.method === "pull");
      return seen.length > 0 ? seen : undefined;
    });
    assert.ok(pulls, `never pulled; runner stderr:\n${stderr()}`);
    // Pulling four would start four lease clocks while one task runs; the rest expire, the cloud
    // reaps them, and the same work is dispatched twice.
    for (const call of pulls) assert.equal(call.payload.capacity, 1);
    assert.match(stderr(), /ASTRO_POLL_CAPACITY=4 已忽略/);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
  }
});

test("one failed pull does not end the process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir, `printf 'ok\\n'\n`);
  const cloud = await fakeCloud({
    queue: [
      envelope({ taskId: "t-retry", objective: "提醒我该喝水了", requires: ["shell"] }),
    ],
    // Fail exactly the first pull, the way a cloud restart does.
    answer: (method, _payload, calls) =>
      method === "pull" && calls.filter((call) => call.method === "pull").length === 1
        ? { status: 500, body: "upstream is restarting" }
        : undefined,
  });
  const { child, stderr } = cloud.spawnRunner({ ASTRO_DSH_COMMAND: fake });

  try {
    const reported = await waitFor(
      async () => cloud.reports.find((entry) => entry.taskId === "t-retry"),
      12_000,
    );
    assert.ok(reported, `task never finished after the failed pull; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.match(stderr(), /pull 失败（pull failed: HTTP 500/);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pull that hangs on a dropped network times out, logs, and retries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir, `printf 'ok\\n'\n`);
  const cloud = await fakeCloud({
    queue: [
      envelope({ taskId: "t-hung-pull", objective: "断网后重连继续干活", requires: ["shell"] }),
    ],
    // Hold the first pull open forever, like a fetch whose TCP connection was blackholed.
    answer: (method, _payload, calls) =>
      method === "pull" && calls.filter((call) => call.method === "pull").length === 1
        ? new Promise(() => {})
        : undefined,
  });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    ASTRO_PULL_TIMEOUT_MS: "150",
  });

  try {
    const reported = await waitFor(
      async () => cloud.reports.find((entry) => entry.taskId === "t-hung-pull"),
      12_000,
    );
    assert.ok(reported, `task never finished after the hung pull; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.match(
      stderr(),
      /pull 失败（[^）]*(?:timeout|abort)[^）]*），1000ms 后重试（第 1 次）/i,
    );
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cloud-supplied cwd inside the device roots is used for the worker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir, `printf 'ok\\n'\n`);
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-cwd", objective: "在根目录里跑", requires: ["shell"], cwd: dir })],
  });
  const { child, stderr } = cloud.spawnRunner({ ASTRO_DSH_COMMAND: fake, ASTRO_ROOTS: dir });

  try {
    const reported = await waitFor(async () => cloud.reports.find((entry) => entry.taskId === "t-cwd"));
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cloud-supplied cwd outside the device roots is denied, not run", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-outside", objective: "跑个命令", requires: ["shell"], cwd: "/etc" })],
  });
  const { child, stderr } = cloud.spawnRunner({ ASTRO_ROOTS: root });

  try {
    const reported = await waitFor(async () => cloud.reports.find((entry) => entry.taskId === "t-outside"));
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "failed");
    assert.match(reported.outcome.error, /^denied: cwd \/etc is outside this device's roots/);
    assert.equal(reported.outcome.retryable, false);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("an owner-approved workspace target allows its cwd outside local roots and passes ro mode to the worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const target = realpathSync(mkdtempSync(join(tmpdir(), "astronexus-runner-target-")));
  const resultFile = join(root, "worker-env.txt");
  const fake = fakeDsh(
    root,
    `printf '%s|%s' "$PWD" "$ASTRO_TASK_READ_ONLY_ROOT" > "$WORKER_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const task = {
    ...envelope({ taskId: "t-workspace-target", objective: "work in a cloud target", requires: ["shell"], cwd: target }),
    workspaceTarget: {
      workspaceId: "ws-1",
      workspaceName: "acme",
      device: "laptop",
      path: target,
      role: "primary",
      mode: "ro",
      name: "api",
    },
  };
  const cloud = await fakeCloud({ queue: [task] });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    ASTRO_ROOTS: root,
    WORKER_ENV_FILE: resultFile,
  });

  try {
    const reported = await waitFor(async () =>
      cloud.reports.find((entry) => entry.taskId === "t-workspace-target"),
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(resultFile, "utf8"), `${target}|${target}`);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

test("an unexpired task grant allows its cwd outside local roots and marks it read-only", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const target = realpathSync(mkdtempSync(join(tmpdir(), "astronexus-runner-grant-")));
  const resultFile = join(root, "worker-grant-env.txt");
  const fake = fakeDsh(
    root,
    `printf '%s|%s' "$PWD" "$ASTRO_TASK_READ_ONLY_ROOT" > "$WORKER_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const now = Date.now();
  const task = {
    ...envelope({ taskId: "t-task-grant", objective: "work in a task grant", requires: ["shell"], cwd: target }),
    taskGrant: {
      kind: "task-scoped",
      grantId: "grant-1",
      authorization: "user-explicit",
      device: "laptop",
      path: target,
      role: "scratch",
      mode: "ro",
      issuedAt: now,
      expiresAt: now + 60_000,
      issuedForSessionId: "session-1",
    },
  };
  const cloud = await fakeCloud({ queue: [task] });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    ASTRO_ROOTS: root,
    WORKER_ENV_FILE: resultFile,
  });

  try {
    const reported = await waitFor(async () =>
      cloud.reports.find((entry) => entry.taskId === "t-task-grant"),
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(resultFile, "utf8"), `${target}|${target}`);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

test("an expired task grant is rejected before the worker runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const target = realpathSync(mkdtempSync(join(tmpdir(), "astronexus-runner-grant-")));
  const now = Date.now();
  const task = {
    ...envelope({ taskId: "t-expired-grant", objective: "expired", requires: ["shell"], cwd: target }),
    taskGrant: {
      kind: "task-scoped",
      grantId: "grant-expired",
      authorization: "user-explicit",
      device: "laptop",
      path: target,
      role: "scratch",
      mode: "rw",
      issuedAt: now - 120_000,
      expiresAt: now - 60_000,
      issuedForSessionId: "session-1",
    },
  };
  const cloud = await fakeCloud({ queue: [task] });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fakeDsh(root),
    ASTRO_ROOTS: root,
  });
  try {
    const reported = await waitFor(async () =>
      cloud.reports.find((entry) => entry.taskId === "t-expired-grant"),
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "failed");
    assert.match(reported.outcome.error, /task grant has expired/);
    assert.equal(reported.outcome.retryable, false);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

test("a workspace target whose path does not match the task cwd is rejected before running", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const target = realpathSync(mkdtempSync(join(tmpdir(), "astronexus-runner-target-")));
  const task = {
    ...envelope({ taskId: "t-workspace-mismatch", objective: "wrong target", requires: ["shell"], cwd: root }),
    workspaceTarget: {
      workspaceId: "ws-1",
      device: "laptop",
      path: target,
      role: "primary",
      mode: "rw",
    },
  };
  const cloud = await fakeCloud({ queue: [task] });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fakeDsh(root),
    ASTRO_ROOTS: root,
  });
  try {
    const reported = await waitFor(async () =>
      cloud.reports.find((entry) => entry.taskId === "t-workspace-mismatch"),
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "failed");
    assert.match(reported.outcome.error, /task cwd does not match the cloud workspace target/);
    assert.equal(reported.outcome.retryable, false);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

test("a cloud-supplied cwd that is a symlink out of the device roots is denied", async () => {
  const root = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const outside = mkdtempSync(join(tmpdir(), "astronexus-runner-outside-"));
  const link = join(root, "escape");
  symlinkSync(outside, link, "dir");
  const cloud = await fakeCloud({
    queue: [
      envelope({ taskId: "t-symlink", objective: "从软链逃出根目录", requires: ["shell"], cwd: link }),
    ],
  });
  const { child, stderr } = cloud.spawnRunner({ ASTRO_ROOTS: root });

  try {
    const reported = await waitFor(async () =>
      cloud.reports.find((entry) => entry.taskId === "t-symlink"),
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "failed");
    assert.match(reported.outcome.error, /^denied: cwd /);
    assert.match(reported.outcome.error, /outside this device's roots/);
    assert.equal(reported.outcome.retryable, false);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a JSON ASTRO_DSH_ARGS preserves spaces and the legacy whitespace form still works", async () => {
  const jsonArgs = await runTaskWithDshArgs(
    JSON.stringify(["--patch", "/tmp/model dir/my patch.yml"]),
  );
  assert.deepEqual(jsonArgs, [
    "--profile",
    "worker",
    "--patch",
    "/tmp/model dir/my patch.yml",
    "do the thing",
  ]);
  const legacyArgs = await runTaskWithDshArgs("--patch /tmp/x.yml");
  assert.deepEqual(legacyArgs, [
    "--profile",
    "worker",
    "--patch",
    "/tmp/x.yml",
    "do the thing",
  ]);
});

test("a node ASTRO_DSH_COMMAND places the entry script before --profile", async () => {
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-node-entry", objective: "do the thing", requires: ["shell"] })],
  });
  const entryDir = join(cloud.dir, "fake entry dir");
  mkdirSync(entryDir, { recursive: true });
  const entry = join(entryDir, "fake dsh entry.mjs");
  const resultFile = join(cloud.dir, "node-entry-result.json");
  writeFileSync(
    entry,
    `import { writeFileSync } from "node:fs";
writeFileSync(process.env.NODE_ENTRY_RESULT_FILE, JSON.stringify({
  argv: process.argv,
  token: process.env.ASTRO_TOKEN ?? null,
  pairCode: process.env.ASTRO_PAIR_CODE ?? null,
  stateFile: process.env.ASTRO_STATE_FILE ?? null,
  bridgeUrl: process.env.ASTRO_PERMISSION_BRIDGE_URL ?? null,
  bridgeSecretPresent: typeof process.env.ASTRO_PERMISSION_BRIDGE_SECRET === "string" && process.env.ASTRO_PERMISSION_BRIDGE_SECRET.length > 0,
  astroKeys: Object.keys(process.env).filter((key) => key.startsWith("ASTRO_")).sort(),
}));
console.log("node-entry-ok");
`,
  );
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: process.execPath,
    ASTRO_DSH_ARGS: JSON.stringify([entry, "--patch", "/tmp/model dir/my patch.yml"]),
    NODE_ENTRY_RESULT_FILE: resultFile,
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-node-entry"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    const result = JSON.parse(readFileSync(resultFile, "utf8"));
    // process.argv is [node, entry, ...]: the entry must come before --profile, and the remaining
    // ASTRO_DSH_ARGS elements (including the space-containing path) keep their order before the
    // objective.
    assert.equal(result.argv[0], process.execPath);
    assert.equal(result.argv[1], entry);
    assert.equal(result.argv[2], "--profile");
    assert.equal(result.argv[3], "worker");
    assert.equal(result.argv[4], "--patch");
    assert.equal(result.argv[5], "/tmp/model dir/my patch.yml");
    assert.equal(result.argv[6], "do the thing");
    assert.equal(result.argv.length, 7);
    // The child sees the task-scoped bridge secret but no device token/pairing material.
    assert.equal(result.token, null);
    assert.equal(result.pairCode, null);
    assert.equal(result.stateFile, null);
    assert.match(result.bridgeUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(result.bridgeSecretPresent, true);
    assert.deepEqual(result.astroKeys, [
      "ASTRO_PERMISSION_BRIDGE_SECRET",
      "ASTRO_PERMISSION_BRIDGE_URL",
    ]);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a node ASTRO_DSH_COMMAND without an entry script fails before contacting the cloud", async () => {
  const cloud = await fakeCloud({});
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: process.execPath,
    ASTRO_DSH_ARGS: "",
  });
  try {
    const exitCode = await waitForExit(runner.child, 8_000);
    assert.equal(exitCode, 2);
    assert.match(runner.stderr(), /ASTRO_DSH_ARGS must start with the DSH CLI entry script/);
    assert.equal(cloud.calls.length, 0);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("malformed JSON ASTRO_DSH_ARGS fails fast without contacting the cloud", async () => {
  const cloud = await fakeCloud({});
  const runner = cloud.spawnRunner({ ASTRO_DSH_ARGS: '["--patch",]' });
  try {
    const exitCode = await waitForExit(runner.child, 8_000);
    assert.equal(exitCode, 2);
    assert.match(runner.stderr(), /ASTRO_DSH_ARGS/);
    assert.equal(cloud.calls.length, 0);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("optional file logging mirrors runner lines, rotates by size, and keeps credentials out", async () => {
  const cloud = await fakeCloud({
    queue: Array.from({ length: 4 }, (_, index) =>
      envelope({ taskId: `t-log-${index}`, objective: "log rotation", requires: ["shell"] }),
    ),
  });
  const fake = fakeDsh(cloud.dir, `printf 'ok\\n'\n`);
  const logPath = join(cloud.dir, "runner.log");
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    ASTRO_LOG_FILE: logPath,
    ASTRO_LOG_MAX_BYTES: "600",
    ASTRO_LOG_KEEP: "2",
    OPENCODE_API_KEY: "sk-log-secret-123456",
  });
  try {
    const finished = await waitFor(
      () => (cloud.reports.length >= 4 ? true : undefined),
      12_000,
    );
    assert.ok(finished, `tasks never finished; stderr:\n${runner.stderr()}`);
    await sleep(120);
    assert.equal(existsSync(logPath), true);
    assert.equal(existsSync(`${logPath}.1`), true, "the small threshold should have rotated once");
    assert.equal(existsSync(`${logPath}.3`), false, "ASTRO_LOG_KEEP=2 must keep only two copies");
    for (const path of [logPath, `${logPath}.1`, `${logPath}.2`]) {
      if (!existsSync(path)) continue;
      const content = readFileSync(path, "utf8");
      assert.equal(content.includes("fake-token"), false);
      assert.equal(content.includes("sk-log-secret-123456"), false);
      assert.equal(content.includes("ASTRO_TOKEN="), false);
      assert.ok(
        statSync(path).size <= 600,
        `${path} exceeded the configured rotation threshold`,
      );
    }
    if (process.platform !== "win32") {
      assert.equal(statSync(logPath).mode & 0o777, 0o600);
    }
    assert.match(readFileSync(logPath, "utf8"), /\[runner\]/);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("the runner forwards a task model/provider override to the worker environment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const envFile = join(dir, "task-env.txt");
  const fake = fakeDsh(
    dir,
    `printf '%s|%s' "$ASTRO_TASK_MODEL" "$ASTRO_TASK_PROVIDER" > "$TASK_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const cloud = await fakeCloud({
    queue: [
      envelope({
        taskId: "t-model",
        objective: "do the thing",
        requires: ["shell"],
        model: "task-model",
        provider: "task-provider",
      }),
    ],
  });
  const runner = cloud.spawnRunner({ ASTRO_DSH_COMMAND: fake, TASK_ENV_FILE: envFile });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-model"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(envFile, "utf8"), "task-model|task-provider");
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("the runner injects the envelope temporaryKey into the worker env without asking the gateway", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const envFile = join(dir, "task-key.txt");
  const fake = fakeDsh(
    dir,
    `printf '%s|%s|%s' "$ASTRO_TASK_API_KEY" "$OPENCODE_API_KEY" "$ASTRO_TASK_MODEL" > "$TASK_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const cloud = await fakeCloud({
    queue: [
      envelope({
        taskId: "t-key",
        objective: "do the thing",
        requires: ["shell"],
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-runner-temp-123456", keyId: "key-runner", expiresAt: Date.now() + 60_000 },
      }),
    ],
  });
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    TASK_ENV_FILE: envFile,
    ASTRO_TASK_API_KEY_ENV: "OPENCODE_API_KEY",
    OPENCODE_API_KEY: "",
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-key"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(envFile, "utf8"), "sk-runner-temp-123456|sk-runner-temp-123456|task-model");
    assert.equal(cloud.calls.filter((call) => call.method === "temporary-key").length, 0);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a task temporaryKey does not override a local provider env key in the runner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const envFile = join(dir, "task-key.txt");
  const fake = fakeDsh(
    dir,
    `printf '%s|%s' "$ASTRO_TASK_API_KEY" "$OPENCODE_API_KEY" > "$TASK_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const cloud = await fakeCloud({
    queue: [
      envelope({
        taskId: "t-local-override",
        objective: "do the thing",
        requires: ["shell"],
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-runner-temp-123456", keyId: "key-runner", expiresAt: Date.now() + 60_000 },
      }),
    ],
  });
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    TASK_ENV_FILE: envFile,
    ASTRO_TASK_API_KEY_ENV: "OPENCODE_API_KEY",
    OPENCODE_API_KEY: "sk-runner-local-env",
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-local-override"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(envFile, "utf8"), "|sk-runner-local-env");
    assert.equal(cloud.calls.filter((call) => call.method === "temporary-key").length, 0);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a task without an envelope temporaryKey keeps the worker's local provider key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const envFile = join(dir, "task-key.txt");
  const fake = fakeDsh(
    dir,
    `printf '%s|%s' "$ASTRO_TASK_API_KEY" "$OPENCODE_API_KEY" > "$TASK_ENV_FILE"\nprintf 'ok\n'\n`,
  );
  const cloud = await fakeCloud({
    queue: [
      envelope({
        taskId: "t-local-key",
        objective: "do the thing",
        requires: ["shell"],
        model: "task-model",
        provider: "task-provider",
      }),
    ],
  });
  const runner = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    TASK_ENV_FILE: envFile,
    ASTRO_TASK_API_KEY_ENV: "OPENCODE_API_KEY",
    OPENCODE_API_KEY: "sk-runner-local-env",
  });
  try {
    const reported = await waitFor(
      () => cloud.reports.find((entry) => entry.taskId === "t-local-key"),
      8_000,
    );
    assert.ok(reported, `task never reported; stderr:\n${runner.stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    assert.equal(readFileSync(envFile, "utf8"), "|sk-runner-local-env");
    assert.equal(cloud.calls.filter((call) => call.method === "temporary-key").length, 0);
  } finally {
    await stopChild(runner.child);
    await cloud.close();
  }
});

test("a failing worker command reports its diagnostics as a failed task", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeDsh(dir, `printf '模型挂了\\n' >&2\nexit 3\n`);
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-fail", objective: "修一下 README", requires: ["shell"] })],
  });
  const { child, stderr } = cloud.spawnRunner({ ASTRO_DSH_COMMAND: fake });

  try {
    const reported = await waitFor(async () => cloud.reports.find((entry) => entry.taskId === "t-fail"));
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "failed");
    assert.match(reported.outcome.error, /模型挂了/);
    assert.equal(reported.outcome.retryable, false);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The worker script for the bridge test. It records the environment it received and exercises
 * the five bridge actions exactly as a device plugin would: including a forged task/lease body,
 * a wrong secret, and a non-bridge path.
 */
const BRIDGE_ACTION_SCRIPT = `
import { writeFileSync } from "node:fs";

const bridgeUrl = process.env.ASTRO_PERMISSION_BRIDGE_URL;
const secret = process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
const astroKeys = Object.keys(process.env).filter((key) => key.startsWith("ASTRO_")).sort();
writeFileSync(process.env.BRIDGE_TEST_ENV_FILE, JSON.stringify({
  token: process.env.ASTRO_TOKEN ?? null,
  apiKey: process.env.OPENCODE_API_KEY ?? null,
  astroKeys,
  bridgeUrl,
  bridgeSecret: secret,
}));

async function post(action, body, auth = secret) {
  const response = await fetch(bridgeUrl + "/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + auth },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
}

const result = {};
result.authorize = await post("permission.authorize", {
  taskId: "forged-task",
  leaseId: "forged-lease",
  sessionId: "forged-session",
  deviceId: "forged-device",
  agentId: "forged-agent",
  clientRequestId: "client-1",
  callId: "call-1",
  capability: "dsh.tool.bash",
  scope: { cwd: "/work" },
  intent: { what: "x", why: "y" },
  requested: "single",
});
result.wait = await post("permission.wait", {
  requestId: "req-1",
  waitMs: 5,
  taskId: "forged-task",
  leaseId: "forged-lease",
});
result.context = await post("permission.context", {
  taskId: "forged-task",
  leaseId: "forged-lease",
});
result.end = await post("permission.end", {
  grantId: "grant-1",
  reason: "done",
  taskId: "forged-task",
  leaseId: "forged-lease",
});
result.cancel = await post("permission.cancel", {
  requestId: "req-2",
  taskId: "forged-task",
  leaseId: "forged-lease",
});
result.badSecret = await post("permission.authorize", {
  capability: "should-not-reach",
  clientRequestId: "bad",
  intent: { what: "x", why: "y" },
  requested: "single",
}, "wrong-secret");
result.badPath = await (async () => {
  const response = await fetch(bridgeUrl + "/hello", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + secret },
    body: "{}",
  });
  return { status: response.status };
})();
writeFileSync(process.env.BRIDGE_TEST_RESULT_FILE, JSON.stringify(result));
console.log("bridge-actions-ok");
`;

/** Per-task lifecycle worker: records its own bridge, fails one task on purpose. */
const BRIDGE_LIFECYCLE_SCRIPT = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const objective = String(process.argv.at(-1) ?? "");
const safe = objective.replace(/[^a-z0-9_-]+/gi, "_");
writeFileSync(join(process.env.BRIDGE_TEST_DIR, safe + ".json"), JSON.stringify({
  url: process.env.ASTRO_PERMISSION_BRIDGE_URL,
  secret: process.env.ASTRO_PERMISSION_BRIDGE_SECRET,
}));
if (safe.includes("fail")) {
  console.error("worker failed");
  process.exit(3);
}
console.log("ok " + safe);
`;

test("the permission bridge exposes only the five actions with task context and hides the device token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeNodeDsh(dir, BRIDGE_ACTION_SCRIPT);
  const envFile = join(dir, "worker-env.json");
  const resultFile = join(dir, "bridge-result.json");
  const cloud = await fakeCloud({
    queue: [
      envelope({
        taskId: "t-bridge",
        objective: "bridge actions",
        requires: ["shell"],
        leaseId: "lease-t-bridge",
      }),
    ],
    answer: (method) => {
      if (method === "permission.authorize") {
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            result: { status: "pending", requestId: "req-1", expiresAt: 123 },
          }),
        };
      }
      if (method === "permission.wait") {
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            result: { status: "granted", requestId: "req-1", kind: "single", grantId: "grant-1" },
          }),
        };
      }
      if (method === "permission.context") {
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            result: {
              grants: [
                {
                  grantId: "grant-1",
                  capability: "dsh.tool.bash",
                  stopWhen: "done",
                  intent: { what: "x", why: "y" },
                },
              ],
            },
          }),
        };
      }
      if (method === "permission.end") {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, result: { ok: true, revokedAt: 456 } }),
        };
      }
      if (method === "permission.cancel") {
        return {
          status: 200,
          body: JSON.stringify({ ok: true, result: { ok: true } }),
        };
      }
      return undefined;
    },
  });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    OPENCODE_API_KEY: "sk-local-test",
    BRIDGE_TEST_ENV_FILE: envFile,
    BRIDGE_TEST_RESULT_FILE: resultFile,
  });

  try {
    const reported = await waitFor(
      async () => cloud.reports.find((entry) => entry.taskId === "t-bridge"),
      12_000,
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");

    const env = JSON.parse(readFileSync(envFile, "utf8"));
    assert.equal(env.token, null, "the worker must not see ASTRO_TOKEN");
    assert.equal(env.apiKey, "sk-local-test", "local provider keys stay available");
    assert.deepEqual(env.astroKeys, [
      "ASTRO_PERMISSION_BRIDGE_SECRET",
      "ASTRO_PERMISSION_BRIDGE_URL",
    ]);
    assert.match(env.bridgeUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(typeof env.bridgeSecret, "string");
    assert.ok(env.bridgeSecret.length >= 20);

    const result = JSON.parse(readFileSync(resultFile, "utf8"));
    assert.deepEqual(result.authorize.body, { status: "pending", requestId: "req-1", expiresAt: 123 });
    assert.equal(result.wait.body.status, "granted");
    assert.equal(result.context.body.grants[0].grantId, "grant-1");
    assert.equal(result.end.body.revokedAt, 456);
    assert.equal(result.cancel.body.ok, true);
    assert.equal(result.badSecret.status, 401);
    assert.equal(result.badPath.status, 404);

    const permissionCalls = cloud.calls.filter((call) => call.method.startsWith("permission."));
    assert.deepEqual(
      permissionCalls.map((call) => call.method),
      [
        "permission.authorize",
        "permission.wait",
        "permission.context",
        "permission.end",
        "permission.cancel",
      ],
    );
    for (const call of permissionCalls) {
      assert.equal(call.payload.taskId, "t-bridge");
      assert.equal(call.payload.leaseId, "lease-t-bridge");
      assert.equal(call.authorization, "Bearer fake-token");
      assert.equal("sessionId" in call.payload, false);
      assert.equal("deviceId" in call.payload, false);
      assert.equal("agentId" in call.payload, false);
    }
    assert.equal(permissionCalls[0].payload.capability, "dsh.tool.bash");
    assert.equal(permissionCalls[1].payload.requestId, "req-1");
    assert.equal(permissionCalls[3].payload.grantId, "grant-1");
    assert.equal(permissionCalls[4].payload.requestId, "req-2");
    assert.equal(JSON.stringify(permissionCalls).includes("forged-task"), false);
    assert.equal(JSON.stringify(permissionCalls).includes("should-not-reach"), false);
    // The secret lives only in the worker's bridge environment.
    assert.equal(stderr().includes(env.bridgeSecret), false);
    assert.equal(JSON.stringify(cloud.calls).includes(env.bridgeSecret), false);
    assert.equal(JSON.stringify(cloud.reports).includes(env.bridgeSecret), false);
    // The bridge closes before the terminal report is observable.
    await assert.rejects(() =>
      fetch(env.bridgeUrl + "/permission.context", {
        method: "POST",
        headers: { authorization: "Bearer " + env.bridgeSecret },
        body: "{}",
      }),
    );
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each task gets its own bridge and the bridge closes on success and failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const fake = fakeNodeDsh(dir, BRIDGE_LIFECYCLE_SCRIPT);
  const cloud = await fakeCloud({
    queue: [
      envelope({ taskId: "t-ok", objective: "ok-one", requires: ["shell"] }),
      envelope({ taskId: "t-bad", objective: "fail-two", requires: ["shell"] }),
    ],
  });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    BRIDGE_TEST_DIR: dir,
  });

  try {
    const both = await waitFor(async () => {
      const first = cloud.reports.find((entry) => entry.taskId === "t-ok");
      const second = cloud.reports.find((entry) => entry.taskId === "t-bad");
      return first && second ? [first, second] : undefined;
    }, 12_000);
    assert.ok(both, `tasks never both finished; runner stderr:\n${stderr()}`);
    assert.equal(both[0].outcome.kind, "done");
    assert.equal(both[1].outcome.kind, "failed");
    const first = JSON.parse(readFileSync(join(dir, "ok-one.json"), "utf8"));
    const second = JSON.parse(readFileSync(join(dir, "fail-two.json"), "utf8"));
    assert.notEqual(first.secret, second.secret);
    assert.notEqual(first.url, second.url);
    for (const bridge of [first, second]) {
      await assert.rejects(() =>
        fetch(bridge.url + "/permission.context", {
          method: "POST",
          headers: { authorization: "Bearer " + bridge.secret },
          body: "{}",
        }),
      );
    }
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the runner redacts the task bridge secret from worker output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-runner-"));
  const secretFile = join(dir, "leaked-secret.txt");
  const fake = fakeDsh(dir, `printf '%s' "$ASTRO_PERMISSION_BRIDGE_SECRET" > "$BRIDGE_REDACT_FILE"\nprintf 'leaked %s\\n' "$ASTRO_PERMISSION_BRIDGE_SECRET"\n`);
  const cloud = await fakeCloud({
    queue: [envelope({ taskId: "t-redact", objective: "echo the bridge secret", requires: ["shell"] })],
  });
  const { child, stderr } = cloud.spawnRunner({
    ASTRO_DSH_COMMAND: fake,
    BRIDGE_REDACT_FILE: secretFile,
  });

  try {
    const reported = await waitFor(
      async () => cloud.reports.find((entry) => entry.taskId === "t-redact"),
      12_000,
    );
    assert.ok(reported, `no report; runner stderr:\n${stderr()}`);
    assert.equal(reported.outcome.kind, "done");
    const secret = readFileSync(secretFile, "utf8");
    assert.ok(secret.length >= 20, "the worker should have seen a real per-task secret");
    assert.equal(JSON.stringify(cloud.reports).includes(secret), false);
    assert.match(reported.outcome.summary, /\[redacted\]/);
  } finally {
    child.kill("SIGTERM");
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 网关现在注册一条任务路由；按最长前缀挑一条。 */
function matchRoute(routes, url) {
  const path = String(url ?? "").split("?")[0];
  let best;
  for (const candidate of routes) {
    if (!path.startsWith(candidate.path)) continue;
    if (best === undefined || candidate.path.length > best.path.length) best = candidate;
  }
  return best;
}
