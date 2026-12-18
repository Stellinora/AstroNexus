import assert from "node:assert/strict";
import { test } from "node:test";

import { apply } from "@astronexus/dsh-plugin-device-provider";

/**
 * A gateway stand-in: the provider only needs `tasks.submit/get/cancel`. A tiny in-memory queue
 * keeps the test about the *translation* — activation → task → SubagentResult — not about SQLite.
 */
function gateway({ outcome = { kind: "done", summary: "改好了", value: { changed: 1 } } } = {}) {
  const submitted = [];
  const cancelled = [];
  const state = new Map();
  return {
    submitted,
    cancelled,
    tasks: {
      async submit(input) {
        submitted.push(input);
        const id = `task-${submitted.length}`;
        state.set(id, { taskId: id, state: "running", outcome: null });
        return { taskId: id };
      },
      async get(id) {
        const task = state.get(id);
        if (!task) return undefined;
        if (!task.outcome && outcome) {
          task.state = outcome.kind === "done" ? "done" : outcome.kind;
          task.outcome = outcome;
        }
        return task;
      },
      async cancel(id, reason) {
        cancelled.push({ id, reason });
        const task = state.get(id) ?? {};
        task.state = "cancelled";
        task.outcome = { kind: "cancelled", reason };
        state.set(id, task);
        return task;
      },
    },
  };
}

/** A read-only device directory stand-in exposing the shared route mapping. */
function directory(routes) {
  return {
    list: () => routes,
    get: (agentId) => routes.find((route) => route.agentId === agentId),
    routes: () => routes,
  };
}

function route(agentId, overrides = {}) {
  return {
    agentId,
    label: agentId,
    status: "active",
    createdAt: 1,
    primary: false,
    enabled: true,
    enablement: "enabled",
    providerName: `device-${agentId}`,
    toolName: `device_delegate_${agentId}`,
    requires: [],
    online: true,
    effective: ["shell"],
    providerRowId: `astronexus-device-provider-${agentId}`,
    toolRowId: `tool-subagent-device-${agentId}`,
    advertised: true,
    ...overrides,
  };
}

function boot({ config = {}, gw = gateway() } = {}) {
  const registered = [];
  const disposers = [];
  const ctx = {
    astronexusGateway: gw,
    subagents: {
      registerProvider(provider) {
        registered.push(provider);
        return () => {};
      },
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
  };
  apply(ctx, { agentId: "wsl", ...config });
  return { registered, gw, ctx, disposers };
}

const PROMPT = [{ type: "text", text: "把 README 里的端口改成 3080" }];
const PARENT = { id: "session-cloud-1" };

test("registers one provider under the configured name", () => {
  const { registered } = boot();
  assert.equal(registered.length, 1);
  const [provider] = registered;
  assert.equal(provider.name, "device");
  // A remote machine cannot honour a preset or a backstop, so DSH must be told the truth.
  assert.equal(provider.capabilities.agentPreset, false);
  assert.equal(provider.capabilities.outputSchema, true);
  assert.equal(provider.inheritsParentContext, false);
  assert.equal(typeof provider.start, "function");
});

test("a provider name can be per-device, so several devices coexist", () => {
  const { registered } = boot({ config: { providerName: "device-wsl" } });
  assert.equal(registered[0].name, "device-wsl");
});

test("start queues one task with the prompt and parent session and never forwards the caller's cwd", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: "/srv/acme-api",
    parent: PARENT,
    signal: new AbortController().signal,
  });
  assert.equal(gw.submitted.length, 1);
  const [input] = gw.submitted;
  assert.equal(input.agentId, "wsl");
  assert.equal(input.objective, "把 README 里的端口改成 3080");
  // The source session comes from DSH's spawning Agent, not from the prompt or device.
  assert.equal(input.originSessionId, PARENT.id);
  // 0.3 always supplies an absolute cloud cwd; the device keeps its own directory.
  assert.equal("cwd" in input, false);
  assert.ok(run.id);

  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  assert.deepEqual(result.output, [{ type: "text", text: "改好了" }]);
  assert.deepEqual(result.structured, { changed: 1 });
});

test("no cwd means the device's own default, not the cloud's directory", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal("cwd" in gw.submitted[0], false);
});

test("a failed task becomes a diagnostic, not a thrown error", async () => {
  const { registered } = boot({
    gw: gateway({ outcome: { kind: "failed", error: "denied: /etc 不在白名单", retryable: false } }),
  });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "error");
  assert.deepEqual(result.output, []);
  assert.match(result.diagnostic, /denied/);
});

test("dispose cancels the queued task instead of abandoning it", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.dispose();
  assert.equal(gw.cancelled.length, 1);
  assert.equal(gw.cancelled[0].id, run.id);
  // Cancelling is idempotent at the seam's level; a second dispose must not throw.
  await run.dispose();
});

test("an aborted caller signal ends the activation as aborted", async () => {
  const controller = new AbortController();
  const slow = {
    submitted: [],
    tasks: {
      async submit() {
        return { taskId: "never-finishes" };
      },
      async get() {
        return { taskId: "never-finishes", state: "running", outcome: null };
      },
      async cancel() {
        return undefined;
      },
    },
  };
  const { registered } = boot({ gw: slow, config: { pollMs: 20 } });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: controller.signal,
  });
  controller.abort();
  const result = await run.result;
  assert.equal(result.stopReason, "aborted");
});

test("a delegation without a config.agentId is refused at activation", () => {
  const ctx = {
    astronexusGateway: gateway(),
    subagents: { registerProvider() {} },
    effect() {},
  };
  assert.throws(() => apply(ctx, {}), /needs config\.agentId/);
});

test("start refuses a delegation without the parent cloud session", async () => {
  const { registered, gw } = boot();
  const signal = new AbortController().signal;
  await assert.rejects(
    () => registered[0].start({ prompt: PROMPT, signal }),
    /request\.parent\.id/,
  );
  await assert.rejects(
    () => registered[0].start({ prompt: PROMPT, parent: { id: "  " }, signal }),
    /request\.parent\.id/,
  );
  assert.equal(gw.submitted.length, 0);
});

test("an explicitly enabled delegation approval hook runs before the task is queued", async () => {
  const gw = gateway();
  const order = [];
  const submit = gw.tasks.submit;
  gw.tasks.submit = async (input) => {
    order.push("submit");
    return submit(input);
  };
  const request = {
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  };
  const { registered } = boot({
    gw,
    config: {
      authorizeDelegation: async (seen) => {
        assert.equal(seen, request);
        order.push("authorize");
        return true;
      },
    },
  });
  const run = await registered[0].start(request);
  await run.result;
  assert.deepEqual(order, ["authorize", "submit"]);
  assert.equal(gw.submitted[0].originSessionId, PARENT.id);
});

test("a configured delegation approval hook fails closed on a negative or throwing answer", async () => {
  const signal = new AbortController().signal;
  const denied = boot({ config: { authorizeDelegation: async () => false } });
  await assert.rejects(
    () => denied.registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /delegation was not authorized/,
  );
  assert.equal(denied.gw.submitted.length, 0);

  const broken = boot({
    config: {
      authorizeDelegation: async () => {
        throw new Error("approval backend unavailable");
      },
    },
  });
  await assert.rejects(
    () => broken.registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /approval backend unavailable/,
  );
  assert.equal(broken.gw.submitted.length, 0);
});

test("preflight refuses an offline target before queueing and names an online tool", async () => {
  const gw = gateway();
  gw.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const { registered } = boot({ gw, config: { agentId: "client2" } });
  const signal = new AbortController().signal;
  await assert.rejects(
    () => registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /device client2 is offline; currently selectable online device tools: device_delegate → client1/,
  );
  assert.equal(gw.submitted.length, 0);
});

test("preflight refuses a target missing a required capability and lists what can run it", async () => {
  const gw = gateway();
  gw.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { effective: ["notify"] }),
  ]);
  const { registered } = boot({
    gw,
    config: { agentId: "client2", requires: ["shell"] },
  });
  const signal = new AbortController().signal;
  await assert.rejects(
    () => registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /device client2 lacks required capabilities: shell; currently selectable online device tools: device_delegate → client1/,
  );
  assert.equal(gw.submitted.length, 0);
});

test("preflight distinguishes an unconfigured route from an explicitly disabled one", async () => {
  const signal = new AbortController().signal;
  for (const [enablement, pattern] of [
    ["unconfigured", /is not configured for delegation \(route not enabled\)/],
    ["disabled", /has its delegation route disabled/],
  ]) {
    const gw = gateway();
    gw.devices = directory([
      route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
      route("client2", { enabled: false, enablement, advertised: false }),
    ]);
    const { registered } = boot({ gw, config: { agentId: "client2" } });
    await assert.rejects(
      () =>
        registered[0].start({
          prompt: PROMPT,
          parent: PARENT,
          signal,
        }),
      pattern,
    );
    assert.equal(gw.submitted.length, 0);
  }
});

test("preflight refuses an unknown or revoked target and lists the online alternatives", async () => {
  const signal = new AbortController().signal;
  const unknownGateway = gateway();
  unknownGateway.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
  ]);
  const unknown = boot({ gw: unknownGateway, config: { agentId: "client2" } });
  await assert.rejects(
    () => unknown.registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /device client2 is not in the device directory; currently selectable online device tools: device_delegate → client1/,
  );
  assert.equal(unknownGateway.submitted.length, 0);

  const revokedGateway = gateway();
  revokedGateway.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { status: "revoked", enabled: false, advertised: false }),
  ]);
  const revoked = boot({ gw: revokedGateway, config: { agentId: "client2" } });
  await assert.rejects(
    () => revoked.registered[0].start({ prompt: PROMPT, parent: PARENT, signal }),
    /device client2 is revoked and cannot receive delegations; currently selectable online device tools: device_delegate → client1/,
  );
  assert.equal(revokedGateway.submitted.length, 0);
});

test("preflight failure does not call the D1f approval hook", async () => {
  const gw = gateway();
  gw.devices = directory([
    route("client2", { online: false }),
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
  ]);
  let authorized = 0;
  const { registered } = boot({
    gw,
    config: {
      agentId: "client2",
      authorizeDelegation: async () => {
        authorized += 1;
        return true;
      },
    },
  });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /is offline/,
  );
  assert.equal(authorized, 0);
  assert.equal(gw.submitted.length, 0);
});

test("with a healthy directory the D1f hook still runs before submit", async () => {
  const gw = gateway();
  gw.devices = directory([route("client2")]);
  const order = [];
  const submit = gw.tasks.submit;
  gw.tasks.submit = async (input) => {
    order.push("submit");
    return submit(input);
  };
  const { registered } = boot({
    gw,
    config: {
      agentId: "client2",
      authorizeDelegation: async () => {
        order.push("authorize");
        return true;
      },
    },
  });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.deepEqual(order, ["authorize", "submit"]);
});

test("a task that fails after submit is never replayed on another device", async () => {
  const gw = gateway({
    outcome: { kind: "failed", error: "worker crashed", retryable: true },
  });
  gw.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2"),
  ]);
  const { registered } = boot({ gw, config: { agentId: "client2" } });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "error");
  assert.match(result.diagnostic, /worker crashed/);
  assert.equal(gw.submitted.length, 1);
  assert.equal(gw.submitted[0].agentId, "client2");
});

test("a locally timed-out activation returns a diagnostic and never replays elsewhere", async () => {
  const submitted = [];
  const stuck = {
    devices: directory([
      route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
      route("client2"),
    ]),
    tasks: {
      async submit(input) {
        submitted.push(input);
        return { taskId: "stuck-task" };
      },
      async get() {
        return { taskId: "stuck-task", state: "running", outcome: null };
      },
      async cancel() {
        return undefined;
      },
    },
  };
  const { registered } = boot({
    gw: stuck,
    config: { agentId: "client2", timeoutMs: 20, pollMs: 5 },
  });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "error");
  assert.match(result.diagnostic, /timed out/);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].agentId, "client2");
});
