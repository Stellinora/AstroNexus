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
const START_NOW = 1_700_000_000_000;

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

async function harness(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-temp-key-"));
  const routes = [];
  const disposers = [];
  const listeners = new Map();
  const previous = process.env.OPENCODE_API_KEY;
  process.env.OPENCODE_API_KEY = SECRET;
  let gateway;
  let now = START_NOW;
  const ctx = {
    ...(options.permissions === undefined ? {} : { astronexusPermissions: options.permissions }),
    ...(options.workspaces === undefined ? {} : { astronexusWorkspaces: options.workspaces }),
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
    ...(options.reapIntervalMs === undefined ? {} : { reapIntervalMs: options.reapIntervalMs }),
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
    emitRemoved(sessionId) {
      listeners.get("session/removed")?.(sessionId);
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
    async claim() {
      const res = await device("pull", { capacity: 1 });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.result.tasks.length, 1);
      return res.body.result.tasks[0];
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

test("claim delivers the real upstream key in the envelope and records an audited task key", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const envelope = await h.claim();
    assert.equal(envelope.taskId, task.taskId);
    assert.equal(envelope.temporaryKey.apiKey, SECRET);
    assert.equal(envelope.temporaryKey.keyId.startsWith("tpk_"), true);
    assert.equal(typeof envelope.temporaryKey.expiresAt, "number");
    assert.equal(envelope.model, "deepseek-v4.1-flash");
    assert.equal(envelope.provider, "opencode-go");

    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].keyId, envelope.temporaryKey.keyId);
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
    // The upstream secret must never be written to stored metadata, audit rows, or the task.
    assert.equal(JSON.stringify(keys).includes(SECRET), false);
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
    assert.equal(JSON.stringify(await h.gateway.tasks.get(task.taskId)).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("workspace keyIssue policy can deny or fail closed before a temporary key is issued", async () => {
  const policies = {
    "ws-deny": { keyIssue: "deny" },
    "ws-ask": { keyIssue: "ask" },
    "ws-allow": { keyIssue: "allow" },
  };
  const h = await harness({
    workspaces: {
      workspacePolicy: (workspaceId) => policies[workspaceId],
    },
  });
  try {
    const denied = await h.submit({ workspaceId: "ws-deny" });
    assert.equal(denied.workspaceId, "ws-deny");
    const deniedEnvelope = await h.claim();
    assert.equal(deniedEnvelope.taskId, denied.taskId);
    assert.equal(deniedEnvelope.workspaceId, "ws-deny");
    assert.equal("temporaryKey" in deniedEnvelope, false);
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${denied.taskId}`).length, 0);
    const denyAudit = h.gateway.temporaryKeys.listAudit(`task:${denied.taskId}`);
    assert.equal(denyAudit.at(-1)?.decision, "deny");
    assert.equal(denyAudit.at(-1)?.reason, "workspace-policy-denied");

    const ask = await h.submit({ workspaceId: "ws-ask" });
    const askEnvelope = await h.claim();
    assert.equal(askEnvelope.taskId, ask.taskId);
    assert.equal("temporaryKey" in askEnvelope, false);
    assert.equal(
      h.gateway.temporaryKeys.listAudit(`task:${ask.taskId}`).at(-1)?.reason,
      "workspace-policy-ask",
    );

    const allowed = await h.submit({ workspaceId: "ws-allow" });
    const allowedEnvelope = await h.claim();
    assert.equal(allowedEnvelope.taskId, allowed.taskId);
    assert.equal(allowedEnvelope.temporaryKey.apiKey, SECRET);

    // A workspace-bound task with no readable policy fails closed.
    const missing = await h.submit({ workspaceId: "ws-missing" });
    const missingEnvelope = await h.claim();
    assert.equal("temporaryKey" in missingEnvelope, false);
    assert.equal(
      h.gateway.temporaryKeys.listAudit(`task:${missing.taskId}`).at(-1)?.reason,
      "workspace-policy-denied",
    );
  } finally {
    await h.close();
  }
});

test("every claim issues a fresh key and revokes the previous one", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const first = await h.claim();
    h.setNow(START_NOW + 60_001);
    const reaped = await h.gateway.tasks.reapExpired(START_NOW + 60_001);
    assert.equal(reaped.length, 1);
    const second = await h.claim();
    assert.equal(second.taskId, task.taskId);
    assert.notEqual(second.temporaryKey.keyId, first.temporaryKey.keyId);
    assert.equal(second.temporaryKey.apiKey, SECRET);

    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys.length, 2);
    const oldKey = keys.find((key) => key.keyId === first.temporaryKey.keyId);
    const newKey = keys.find((key) => key.keyId === second.temporaryKey.keyId);
    assert.equal(oldKey.revokedAt !== null, true);
    assert.equal(oldKey.revokeReason, "task-reissue");
    assert.equal(newKey.revokedAt, null);

    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.deepEqual(
      audit.map((row) => row.event),
      ["issue", "revoke", "issue"],
    );
    assert.equal(audit[1].reason, "task-reissue");
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("claim refuses an out-of-whitelist model without a key and audits the deny", async () => {
  const h = await harness();
  try {
    const task = await h.submit({ model: "not-a-cloud-model" });
    const envelope = await h.claim();
    assert.equal("temporaryKey" in envelope, false);
    assert.equal(h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`).length, 0);
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, "deny");
    assert.equal(audit[0].decision, "deny");
    assert.equal(audit[0].errorCode, "model-not-allowed");
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("the device temporary-key protocol method has been removed", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const res = await h.device("temporary-key", { taskId: task.taskId });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.message, "unknown method");
  } finally {
    await h.close();
  }
});

test("a reaped terminal task also releases its permission grants and temporary key", async () => {
  const closed = [];
  const h = await harness({
    reapIntervalMs: 20,
    permissions: {
      closeTask: (taskId, reason) => {
        closed.push({ taskId, reason });
      },
    },
  });
  try {
    const task = await h.submit({ maxAttempts: 1 });
    const envelope = await h.claim();
    h.setNow(START_NOW + 60_001);

    const deadline = Date.now() + 3000;
    while (closed.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(closed, [{ taskId: task.taskId, reason: "task-terminal" }]);
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "task-terminal");
    const reaped = await h.gateway.tasks.get(task.taskId);
    assert.equal(reaped.state, "failed");
    assert.equal(envelope.taskId, task.taskId);
  } finally {
    await h.close();
  }
});

test("claim key is revoked when the device reports a terminal outcome", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const envelope = await h.claim();
    const report = await h.device("report", {
      taskId: task.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "finished" },
    });
    assert.equal(report.status, 200, JSON.stringify(report.body));
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "task-terminal");
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.at(-1).event, "revoke");
    assert.equal(audit.at(-1).reason, "task-terminal");
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("task terminal transitions ask the permission plugin to release task grants", async () => {
  const closed = [];
  const h = await harness({
    permissions: {
      closeTask: (taskId, reason) => {
        closed.push({ taskId, reason });
      },
    },
  });
  try {
    const reported = await h.submit({ objective: "report terminal" });
    const reportedEnvelope = await h.claim();
    const report = await h.device("report", {
      taskId: reported.taskId,
      leaseId: reportedEnvelope.lease.leaseId,
      outcome: { kind: "done", summary: "finished" },
    });
    assert.equal(report.status, 200, JSON.stringify(report.body));

    const cancelled = await h.submit({ objective: "owner cancel" });
    await h.claim();
    const cancellation = await h.ownerCancel(cancelled.taskId);
    assert.equal(cancellation.status, 200, JSON.stringify(cancellation.body));

    assert.deepEqual(closed, [
      { taskId: reported.taskId, reason: "task-terminal" },
      { taskId: cancelled.taskId, reason: "task-terminal" },
    ]);
  } finally {
    await h.close();
  }
});

test("claim key is revoked when the owner cancels the task", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    await h.claim();
    const cancelled = await h.ownerCancel(task.taskId);
    assert.equal(cancelled.status, 200);
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "task-terminal");
  } finally {
    await h.close();
  }
});

test("claim key is revoked when the originating conversation is disposed", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    await h.claim();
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

test("claim key is revoked when the originating conversation is permanently deleted", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    await h.claim();
    h.emitRemoved("session-1");
    const keys = h.gateway.temporaryKeys.listKeys(`task:${task.taskId}`);
    assert.equal(keys[0].revokedAt !== null, true);
    assert.equal(keys[0].revokeReason, "session-removed");
    const audit = h.gateway.temporaryKeys.listAudit(`task:${task.taskId}`);
    assert.equal(audit.at(-1).event, "revoke");
    assert.equal(audit.at(-1).reason, "session-removed");
    assert.equal(JSON.stringify(audit).includes(SECRET), false);
  } finally {
    await h.close();
  }
});

test("an expired key is not re-delivered: the next claim issues a fresh key", async () => {
  const h = await harness();
  try {
    const task = await h.submit();
    const first = await h.claim();
    const afterExpiry = START_NOW + 30 * 60 * 1000 + 1;
    h.setNow(afterExpiry);
    await h.gateway.tasks.reapExpired(afterExpiry);
    assert.equal(h.gateway.temporaryKeys.resolveForSession(`task:${task.taskId}`), undefined);
    const second = await h.claim();
    assert.notEqual(second.temporaryKey.keyId, first.temporaryKey.keyId);
    assert.equal(second.temporaryKey.apiKey, SECRET);
  } finally {
    await h.close();
  }
});
