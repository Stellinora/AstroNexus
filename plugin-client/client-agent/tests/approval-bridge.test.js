import assert from "node:assert/strict";
import { test } from "node:test";

import { createCloudApprovalBridge } from "../lib/approval-bridge.js";

function makeBridge(handler, options = {}) {
  const calls = [];
  const warnings = [];
  const bridge = createCloudApprovalBridge({
    taskId: "task-1",
    leaseId: "lease-1",
    waitMs: 1_000,
    logger: {
      warn: (message) => warnings.push(message),
      debug: () => {},
    },
    call: async (method, body, callOptions = {}) => {
      calls.push({ method, body, signal: callOptions.signal, timeoutMs: callOptions.timeoutMs });
      return handler(method, body, callOptions);
    },
    ...options,
  });
  return { bridge, calls, warnings };
}

const approvalRequest = {
  toolName: "bash",
  callId: "call-1",
  reason: "run the database migration",
};

test("asks for a single grant and allows one tool call after the owner answers", async () => {
  const { bridge, calls, warnings } = makeBridge((method) => {
    if (method === "permission.authorize") return { status: "pending", requestId: "req-1" };
    if (method === "permission.wait") {
      return { status: "granted", requestId: "req-1", kind: "single", grantId: "grant-1" };
    }
    throw new Error(`unexpected method ${method}`);
  });

  const outcome = await bridge.answer(approvalRequest, { cwd: "/srv/project" });

  assert.equal(outcome, "allowed-once");
  assert.equal(calls.length, 2);
  const authorize = calls[0];
  assert.equal(authorize.method, "permission.authorize");
  assert.equal(authorize.body.taskId, "task-1");
  assert.equal(authorize.body.leaseId, "lease-1");
  assert.equal(authorize.body.clientRequestId, "approval:call-1");
  assert.equal(authorize.body.callId, "call-1");
  assert.equal(authorize.body.capability, "bash");
  assert.deepEqual(authorize.body.scope, { cwd: "/srv/project" });
  assert.equal(authorize.body.requested, "single");
  assert.equal(authorize.body.intent.what.includes("bash"), true);
  assert.equal(authorize.body.intent.why, "run the database migration");
  assert.equal(Array.isArray(authorize.body.intent.how), true);

  const wait = calls[1];
  assert.equal(wait.method, "permission.wait");
  assert.equal(wait.body.taskId, "task-1");
  assert.equal(wait.body.leaseId, "lease-1");
  assert.equal(wait.body.requestId, "req-1");
  assert.equal(typeof wait.body.waitMs, "number");
  assert.ok(wait.body.waitMs > 0);
  assert.equal(warnings.length, 0);
});

test("explicit file capability, target paths, and what replace the generic tool request", async () => {
  const { bridge, calls } = makeBridge(() => ({
    status: "granted",
    kind: "single",
    grantId: "grant-1",
  }));

  const outcome = await bridge.answer(approvalRequest, {
    cwd: "/srv/project",
    capability: "fs.write",
    scope: { paths: ["/srv/outside/report.md"] },
    what: "Write outside the task workspace: /srv/outside/report.md",
  });

  assert.equal(outcome, "allowed-once");
  assert.equal(calls[0].body.capability, "fs.write");
  assert.deepEqual(calls[0].body.scope, { paths: ["/srv/outside/report.md"] });
  assert.equal(calls[0].body.intent.what, "Write outside the task workspace: /srv/outside/report.md");
  assert.equal(calls[0].body.intent.why, "run the database migration");
  assert.equal(calls[0].body.requested, "single");
});

test("an existing permanent grant allows the call without a new pending request", async () => {
  const { bridge, calls } = makeBridge(() => ({
    status: "granted",
    kind: "permanent",
    grantId: "grant-permanent",
  }));

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "allowed-once");
  assert.deepEqual(calls.map((call) => call.method), ["permission.authorize"]);
});

test("a task grant is accepted for this tool call; the cloud enforces its task binding", async () => {
  const { bridge, calls } = makeBridge(() => ({
    status: "granted",
    kind: "task",
    grantId: "grant-task",
  }));

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "allowed-once");
  assert.deepEqual(calls.map((call) => call.method), ["permission.authorize"]);
  assert.equal(calls[0].body.requested, "single");
});

test("an owner-created permanent grant returned by wait allows only this tool call", async () => {
  const { bridge } = makeBridge((method) =>
    method === "permission.authorize"
      ? { status: "pending", requestId: "req-1" }
      : { status: "granted", requestId: "req-1", kind: "permanent", grantId: "grant-2" },
  );

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "allowed-once");
});

test("a denial is rejected and does not start a wait", async () => {
  const { bridge, calls } = makeBridge(() => ({ status: "denied", requestId: "req-1" }));

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "rejected");
  assert.deepEqual(calls.map((call) => call.method), ["permission.authorize"]);
});

test("expired, consumed, revoked and cancelled decisions never grant the tool call", async () => {
  for (const status of ["expired", "consumed", "revoked", "cancelled"]) {
    const { bridge } = makeBridge((method) =>
      method === "permission.authorize"
        ? { status: "pending", requestId: "req-1" }
        : { status, requestId: "req-1" },
    );
    assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "cancelled", status);
  }
});

test("a wait timeout leaves the pending request to the cloud TTL and fails closed", async () => {
  const waitCalls = [];
  const { bridge, calls, warnings } = makeBridge(
    async (method, body) => {
      if (method === "permission.authorize") return { status: "pending", requestId: "req-1" };
      if (method === "permission.wait") {
        waitCalls.push(body);
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { status: "pending", requestId: "req-1" };
      }
      if (method === "permission.cancel") return { ok: true };
      throw new Error(`unexpected method ${method}`);
    },
    { waitMs: 20 },
  );

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "unavailable");
  assert.ok(waitCalls.length >= 1);
  assert.equal(calls.some((call) => call.method === "permission.cancel"), false);
  assert.ok(warnings.some((line) => line.includes("did not answer")));
});

test("an aborted request returns cancelled and cancels the pending request", async () => {
  const controller = new AbortController();
  let markWaiting;
  const waiting = new Promise((resolve) => {
    markWaiting = resolve;
  });
  const { bridge, calls } = makeBridge(
    (method) => {
      if (method === "permission.authorize") return { status: "pending", requestId: "req-1" };
      if (method === "permission.wait") {
        markWaiting();
        return new Promise((resolve, reject) => {
          const signal = controller.signal;
          const fail = () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        });
      }
      if (method === "permission.cancel") return { ok: true };
      throw new Error(`unexpected method ${method}`);
    },
    { waitMs: 5_000 },
  );

  const answering = bridge.answer({ ...approvalRequest, signal: controller.signal }, { cwd: "/srv/project" });
  await waiting;
  controller.abort();

  assert.equal(await answering, "cancelled");
  assert.equal(calls.some((call) => call.method === "permission.cancel"), true);
});

test("an owner-granted paragraph is revoked and the tool call fails closed", async () => {
  const { bridge, calls, warnings } = makeBridge((method) => {
    if (method === "permission.authorize") return { status: "pending", requestId: "req-1" };
    if (method === "permission.wait") {
      return { status: "granted", requestId: "req-1", kind: "paragraph", grantId: "grant-p", stopWhen: "done" };
    }
    if (method === "permission.end") return { ok: true };
    throw new Error(`unexpected method ${method}`);
  });

  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "unavailable");
  const end = calls.find((call) => call.method === "permission.end");
  assert.equal(end.body.grantId, "grant-p");
  assert.equal(end.body.taskId, "task-1");
  assert.equal(end.body.leaseId, "lease-1");
  assert.match(end.body.reason, /paragraph/);
  assert.ok(warnings.some((line) => line.includes("unsupported grant kind")));
});

test("a cloud failure fails the tool call closed and logs no intent", async () => {
  const secretReason = "token-secret-should-not-be-logged";
  const { bridge, warnings } = makeBridge(() => {
    throw new Error("network exploded");
  });

  assert.equal(
    await bridge.answer({ ...approvalRequest, reason: secretReason }, { cwd: "/srv/project" }),
    "unavailable",
  );
  const logText = warnings.join("\n");
  assert.match(logText, /network exploded/);
  assert.equal(logText.includes(secretReason), false);
});

test("a pending response without a request id fails closed", async () => {
  const { bridge, calls } = makeBridge(() => ({ status: "pending" }));
  assert.equal(await bridge.answer(approvalRequest, { cwd: "/srv/project" }), "unavailable");
  assert.deepEqual(calls.map((call) => call.method), ["permission.authorize"]);
});

test("the request id is random when the DSH request has no call id", async () => {
  const first = makeBridge((method) =>
    method === "permission.authorize" ? { status: "denied" } : { status: "pending" },
  );
  const second = makeBridge((method) =>
    method === "permission.authorize" ? { status: "denied" } : { status: "pending" },
  );
  await first.bridge.answer({ toolName: "bash" }, {});
  await second.bridge.answer({ toolName: "bash" }, {});
  assert.notEqual(
    first.calls[0].body.clientRequestId,
    second.calls[0].body.clientRequestId,
  );
});
