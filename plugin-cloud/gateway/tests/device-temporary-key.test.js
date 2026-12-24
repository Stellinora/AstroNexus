import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply } from "@astronexus/dsh-plugin-gateway";

const EXECUTOR_PATH = "/_astronexus/executor";
const OWNER_TASKS_PATH = "/_astronexus/tasks";
const OWNER = { principal: { kind: "owner" } };
const SECRET = "sk-device-temporary-key-secret";

const providerConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: "OPENCODE_API_KEY",
      models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen3-coder" }],
    },
  },
};

function staticDevice(agentId) {
  return {
    agentId,
    kind: "device",
    label: agentId,
    declared: ["notify"],
    allow: ["notify"],
    leaseTtlMs: 60_000,
  };
}

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-temp-key-"));
  const routes = [];
  const disposers = [];
  const listeners = new Map();
  const previous = process.env.OPENCODE_API_KEY;
  process.env.OPENCODE_API_KEY = SECRET;
  let gateway;
  let now = 1_700_000_000_000;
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
    on(name, listener) {
      listeners.set(name, listener);
      return () => listeners.delete(name);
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
    dbPath: join(dir, "memory.db"),
    path: EXECUTOR_PATH,
    tokens: { "dev1-token": "dev1", "dev2-token": "dev2" },
    agents: [staticDevice("dev1"), staticDevice("dev2")],
    leaseTtlMs: 60_000,
    pullTimeoutMs: 50,
    pollMs: 10,
    debug: false,
    now: () => now,
    temporaryApiKey: providerConfig,
  });
  const server = createServer((req, res) => {
    const pathname = String(req.url ?? "").split("?")[0];
    const route = routes.find((candidate) => pathname.startsWith(candidate.path));
    if (route === undefined) {
      res.writeHead(404);
      res.end("no route");
      return;
    }
    route.handler(req, res, OWNER);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function device(method, body, token = "dev1-token") {
    const response = await fetch(`${origin}${EXECUTOR_PATH}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
  }
  async function ownerCancel(taskId) {
    const response = await fetch(`${origin}${OWNER_TASKS_PATH}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId, reason: "test stop" }),
    });
    return { status: response.status, body: await response.json() };
  }

  return {
    gateway,
    device,
    ownerCancel,
    emitDisposed(session) {
      listeners.get("session/disposed")?.(session);
    },
    setNow(value) {
      now = value;
    },
    async submit(overrides = {}) {
      return gateway.tasks.submit({
        agentId: "dev1",
        objective: "run the task",
        model: "deepseek-v4.1-flash",
        provider: "opencode-go",
        originSessionId: "session-1",
        ...overrides,
      });
    },
    async close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // keep closing the remaining effects
        }
      }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
      if (previous === undefined) delete process.env.OPENCODE_API_KEY;
      else process.env.OPENCODE_API_KEY = previous;
    },
  };
}

test("temporary-key returns the real upstream key and records an audited task key", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 200);
    assert.equal(res.body.result.apiKey, SECRET);
    assert.equal(res.body.result.keyId.startsWith("tpk_"), true);
    assert.deepEqual(res.body.result.allowedModels, ["deepseek-v4.1-flash", "qwen3-coder"]);
    assert.equal(typeof res.body.result.expiresAt, "number");

    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].scenario, "device-task");
    assert.equal(keys[0].actor, "dev1");
    assert.equal(keys[0].actorRole, "device");
    assert.equal(keys[0].deviceId, "dev1");
    assert.equal(keys[0].parentConversationId, "session-1");
    assert.equal(keys[0].model, "deepseek-v4.1-flash");
    assert.equal(keys[0].provider, "opencode-go");

    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, "issue");
    assert.equal(audit[0].decision, "allow");
    assert.equal(audit[0].actor, "dev1");
    assert.equal(audit[0].actorRole, "device");
    assert.equal(audit[0].deviceId, "dev1");
    // The upstream secret must never be written to stored metadata or audit rows.
    assert.equal(JSON.stringify(keys).includes(SECRET), false);
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("temporary-key denies a task that belongs to another device", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId }, "dev2-token");
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "task-not-owned");
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`).length, 0);
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, "deny");
    assert.equal(audit[0].decision, "deny");
    assert.equal(audit[0].errorCode, "task-not-owned");
  } finally {
    await h.close();
  }
});

test("temporary-key denies a task with no model and an out-of-whitelist model", async () => {
  const h = await harness();
  try {
    const noModel = await h.submit({ model: undefined });
    const first = await h.device("temporary-key", { taskId: noModel.taskId });
    assert.equal(first.status, 400);
    assert.equal(first.body.error.code, "task-model-missing");
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${noModel.taskId}`).length, 0);

    const badModel = await h.submit({ model: "not-a-cloud-model" });
    const second = await h.device("temporary-key", { taskId: badModel.taskId });
    assert.equal(second.status, 400);
    assert.equal(second.body.error.code, "model-not-allowed");
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${badModel.taskId}`).length, 0);
    const audit = h.gateway.temporaryKeys.listAudit(`task:${badModel.taskId}`);
    assert.equal(audit[0].event, "deny");
    assert.equal(audit[0].errorCode, "model-not-allowed");
  } finally {
    await h.close();
  }
});

test("temporary-key re-delivers the live key and audits the re-issue without a second key", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const first = await h.device("temporary-key", { taskId: task.taskId });
    const second = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(second.status, 200);
    assert.equal(second.body.result.apiKey, SECRET);
    assert.equal(second.body.result.keyId, first.body.result.keyId);
    assert.equal(second.body.result.expiresAt, first.body.result.expiresAt);
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`).length, 1);
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.length, 2);
    assert.equal(audit[1].event, "issue");
    assert.equal(audit[1].decision, "allow");
    assert.match(audit[1].reason, /re-issue/);
    assert.equal(audit[1].keyId, first.body.result.keyId);
  } finally {
    await h.close();
  }
});

test("temporary-key is revoked when the device reports a terminal outcome", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 200);
    const leases = await h.gateway.tasks.claim({
      agentId: "dev1",
      capacity: 1,
      leaseTtlMs: 60_000,
      now: 1_700_000_000_000,
    });
    assert.equal(leases.length, 1);
    const report = await h.device("report", {
      taskId: task.taskId,
      leaseId: leases[0].lease.leaseId,
      outcome: { kind: "done", summary: "finished" },
    });
    assert.equal(report.status, 200, JSON.stringify(report.body));
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "task-terminal");
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.at(-1).event, "revoke");
    assert.equal(audit.at(-1).reason, "task-terminal");

    const again = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(again.status, 400);
    assert.equal(again.body.error.code, "task-terminal");
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`).length, 1);
  } finally {
    await h.close();
  }
});

test("temporary-key is revoked when the owner cancels the task", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 200);
    const cancelled = await h.ownerCancel(task.taskId);
    assert.equal(cancelled.status, 200);
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "task-terminal");
  } finally {
    await h.close();
  }
});

test("temporary-key is revoked when the originating conversation is disposed", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 200);
    h.emitDisposed({ id: "session-1" });
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "session-disposed");
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.at(-1).event, "revoke");
    assert.equal(audit.at(-1).reason, "session-disposed");
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("temporary-key is revoked after expiry (findActive fails closed)", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 200);
    h.setNow(1_700_000_000_000 + 30 * 60 * 1000 + 1);
    assert.equal(h.gateway.temporaryKeys.resolveForSession(`task:${task.taskId}`) ?? undefined, undefined);
    const again = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(again.status, 200);
    assert.notEqual(again.body.result.keyId, res.body.result.keyId);
  } finally {
    await h.close();
  }
});
