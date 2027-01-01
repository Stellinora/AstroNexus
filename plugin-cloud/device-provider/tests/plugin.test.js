import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply, inject } from "@astronexus/dsh-plugin-device-provider";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";
import {
  parseTaskGrantRef,
  parseWorkspaceTargetRef,
  taskGrantRef,
  WORKSPACE_TASK_GRANT_CAPABILITY,
  workspaceTargetRef,
} from "@astronexus/dsh-domain/executor/workspace-target.ts";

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

/** A mutable directory that supports the gateway's `watch` subscription and counts reads. */
function watchDirectory(routes) {
  let current = routes;
  const listeners = new Map();
  const state = { registered: 0, active: 0, disposals: 0, routeReads: 0 };
  const watch = (agentId, listener) => {
    let set = listeners.get(agentId);
    if (set === undefined) {
      set = new Set();
      listeners.set(agentId, set);
    }
    set.add(listener);
    state.registered += 1;
    state.active += 1;
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      set.delete(listener);
      state.active -= 1;
      state.disposals += 1;
    };
  };
  const emit = (agentId = undefined, reason = "changed") => {
    for (const [id, set] of listeners) {
      if (agentId !== undefined && id !== agentId) continue;
      for (const listener of [...set]) listener({ agentId: id, reason });
    }
  };
  const update = (next) => {
    current = typeof next === "function" ? next(current) : next;
    emit();
  };
  return {
    state,
    directory: {
      list: () => current,
      get: (agentId) => current.find((route) => route.agentId === agentId),
      routes: () => {
        state.routeReads += 1;
        return current;
      },
      watch,
    },
    emit,
    update,
  };
}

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

function boot({ config = {}, gw = gateway(), memory, workspace, defaultModel, domains } = {}) {
  const effectiveWorkspace =
    workspace === undefined
      ? defaultWorkspaceStandIn(config.agentId ?? "wsl")
      : workspace;
  const registered = [];
  const disposers = [];
  const tools = [];
  const modelSelection =
    defaultModel === undefined
      ? { provider: "opencode-go", model: "deepseek-v4.1-flash" }
      : defaultModel;
  const ctx = {
    astronexusGateway: gw,
    ...(memory === undefined ? {} : { astronexusMemory: memory }),
    ...(effectiveWorkspace === null ? {} : { astronexusWorkspaces: effectiveWorkspace }),
    ...(domains === undefined ? {} : { astronexusDomains: domains }),
    ...(modelSelection === null
      ? {}
      : { agentDefaultModel: { currentSelection: () => modelSelection } }),
    tools: {
      register(definition) {
        tools.push(definition);
        return () => {};
      },
    },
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
  return { registered, gw, ctx, disposers, tools };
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
  // The caller's cloud cwd is not a workspace reference, so the task uses the bound workspace's
  // primary writer root instead of forwarding the cloud path.
  assert.equal(input.cwd, "/srv/workspace-root");
  assert.notEqual(input.cwd, "/srv/acme-api");
  assert.equal(input.workspaceId, "ws-1");
  assert.ok(run.id);

  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  assert.deepEqual(result.output, [{ type: "text", text: "改好了" }]);
  assert.deepEqual(result.structured, { changed: 1 });
});

test("no cwd falls back to the device's primary writable root", async () => {
  const workspace = workspaceStandIn({ primary: { wsl: target() } });
  const { registered, gw } = boot({ workspace });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.deepEqual(workspace.calls.primaryRoot, ["wsl"]);
  assert.equal(workspace.calls.resolveTarget.length, 0);
  const [input] = gw.submitted;
  assert.equal(input.cwd, "/srv/acme-api");
  assert.deepEqual(input.workspaceTarget, target());
  assert.equal("taskGrant" in input, false);
});

test("a plain cloud cwd that is not a targetRef also uses the primary writable root", async () => {
  const workspace = workspaceStandIn({ primary: { wsl: target() } });
  const { registered, gw } = boot({ workspace });
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: "/srv/cloud-only",
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(workspace.calls.resolveTarget.length, 0);
  assert.equal(workspace.calls.primaryRoot.length, 1);
  assert.equal(gw.submitted[0].cwd, "/srv/acme-api");
  assert.notEqual(gw.submitted[0].cwd, "/srv/cloud-only");
  assert.deepEqual(gw.submitted[0].workspaceTarget, target());
});

test("a bound workspace with no primary writable root fails closed", async () => {
  const workspace = workspaceStandIn();
  const { registered, gw } = boot({ workspace });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /has no target for device wsl/,
  );
  assert.deepEqual(workspace.calls.primaryRoot, ["wsl"]);
  assert.equal(gw.submitted.length, 0);
});

test("start forwards a delegation modelRequest's provider and model to tasks.submit", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    agentOptions: { provider: "deepseek", model: "deepseek-v4", reasoningEffort: "high" },
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(registered[0].capabilities.agentOptions, true);
  const input = gw.submitted[0];
  assert.equal(input.model, "deepseek-v4");
  assert.equal(input.provider, "deepseek");
  assert.equal("reasoningEffort" in input, false);
});

test("start without a model request uses the cloud default provider and model", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(gw.submitted[0].model, "deepseek-v4.1-flash");
  assert.equal(gw.submitted[0].provider, "opencode-go");
});

test("start without a model request and no default service leaves them unspecified", async () => {
  const { registered, gw } = boot({ defaultModel: null });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal("model" in gw.submitted[0], false);
  assert.equal("provider" in gw.submitted[0], false);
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
    /device client2 is offline; not queued; currently selectable online device tools: device_delegate → client1/,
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

test("delegation fails closed when the configured domain definition is missing", async () => {
  const domains = deviceDomainService(
    { "session-cloud-1": "scoped" },
    { scoped: undefined },
  );
  const { registered, gw } = boot({ domains });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /requires a configured identity domain/,
  );
  assert.equal(gw.submitted.length, 0);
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
  assert.match(
    result.diagnostic,
    /task stuck-task is still running \(state=running\); .*check the task board or cancel it/,
  );
  assert.deepEqual(result.structured, { taskId: "stuck-task", state: "running", timedOut: true });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].agentId, "client2");
});

test("a task that is already terminal at the deadline still returns its result", async () => {
  const gw = gateway();
  gw.devices = directory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2"),
  ]);
  const { registered } = boot({
    gw,
    config: { agentId: "client2", timeoutMs: 5, pollMs: 50 },
  });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  assert.deepEqual(result.structured, { changed: 1 });
  assert.equal(result.structured.timedOut, undefined);
});

test("an offline target waits on the directory subscription and queues one task when it comes online", async () => {
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  let startCalls = 0;
  const { registered } = boot({
    gw,
    config: { agentId: "client2", offlineWaitMs: 1_000, pollMs: 5 },
  });
  const startProvider = (request) => {
    startCalls += 1;
    return registered[0].start(request);
  };
  const start = startProvider({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await waitFor(() => watched.state.registered === 1 && watched.state.routeReads >= 2);
  const readsWhileOffline = watched.state.routeReads;
  await sleep(60);
  // The wait re-reads the directory only on events (initial preflight + post-subscribe check),
  // not on a timer, and it never writes to the queue while the device is offline.
  assert.equal(watched.state.routeReads, readsWhileOffline);
  assert.equal(gw.submitted.length, 0);

  watched.update((routes) =>
    routes.map((item) => (item.agentId === "client2" ? { ...item, online: true } : item)),
  );
  const run = await start;
  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  // One model-visible call, one queued task, and the subscription is gone when the wait ends.
  assert.equal(startCalls, 1);
  assert.equal(gw.submitted.length, 1);
  assert.equal(gw.submitted[0].agentId, "client2");
  assert.equal(watched.state.active, 0);
  assert.equal(watched.state.disposals, 1);
});

test("an offline wait times out with a clear diagnostic and unsubscribes without queueing", async () => {
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  const { registered } = boot({
    gw,
    config: { agentId: "client2", offlineWaitMs: 25, pollMs: 5 },
  });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /did not come online within 25ms while waiting to delegate; no task was queued/,
  );
  assert.equal(gw.submitted.length, 0);
  assert.equal(watched.state.active, 0);
  assert.equal(watched.state.disposals, 1);
});

test("aborting an offline wait unsubscribes and never queues a task", async () => {
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  const { registered } = boot({
    gw,
    config: { agentId: "client2", offlineWaitMs: 1_000, pollMs: 5 },
  });
  const controller = new AbortController();
  const start = registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: controller.signal,
  });
  const expectation = assert.rejects(
    start,
    /was aborted while waiting for it to come online; no task was queued/,
  );
  await waitFor(() => watched.state.registered === 1);
  controller.abort();
  await expectation;
  assert.equal(gw.submitted.length, 0);
  assert.equal(watched.state.active, 0);
  assert.equal(watched.state.disposals, 1);
});

test("disabling or revoking the target during an offline wait fails promptly and unsubscribes", async () => {
  for (const scenario of [
    {
      patch: { enabled: false, enablement: "disabled", advertised: false },
      pattern: /has its delegation route disabled.*no task was queued/,
    },
    {
      patch: { status: "revoked", enabled: false, advertised: false },
      pattern: /is revoked and cannot receive delegations.*no task was queued/,
    },
  ]) {
    const watched = watchDirectory([
      route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
      route("client2", { online: false }),
    ]);
    const gw = gateway();
    gw.devices = watched.directory;
    const { registered } = boot({
      gw,
      config: { agentId: "client2", offlineWaitMs: 1_000, pollMs: 5 },
    });
    const start = registered[0].start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    const expectation = assert.rejects(start, scenario.pattern);
    await waitFor(() => watched.state.registered === 1);
    watched.update((routes) =>
      routes.map((item) => (item.agentId === "client2" ? { ...item, ...scenario.patch } : item)),
    );
    await expectation;
    assert.equal(gw.submitted.length, 0);
    assert.equal(watched.state.active, 0);
  }
});

test("a target re-paired during the wait with a lost capability fails instead of proceeding", async () => {
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false, effective: ["shell"] }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  const { registered } = boot({
    gw,
    config: { agentId: "client2", requires: ["shell"], offlineWaitMs: 1_000, pollMs: 5 },
  });
  const start = registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const expectation = assert.rejects(
    start,
    /lacks required capabilities: shell.*no task was queued/,
  );
  await waitFor(() => watched.state.registered === 1);
  // Re-pairing can replace allow/declared while the device is offline; the waiter re-runs the
  // same preflight and stops when the new row can no longer run the requested work.
  watched.update((routes) =>
    routes.map((item) =>
      item.agentId === "client2" ? { ...item, effective: ["notify"] } : item,
    ),
  );
  await expectation;
  assert.equal(gw.submitted.length, 0);
  assert.equal(watched.state.active, 0);
});

test("offlineWaitMs: 0 keeps the C8 immediate offline refusal and never subscribes", async () => {
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  const { registered } = boot({
    gw,
    config: { agentId: "client2", offlineWaitMs: 0, pollMs: 5 },
  });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /device client2 is offline; not queued; currently selectable online device tools: device_delegate → client1/,
  );
  assert.equal(watched.state.registered, 0);
  assert.equal(gw.submitted.length, 0);
});

test("unknown, disabled, revoked and capability-missing targets fail immediately without subscribing", async () => {
  const scenarios = [
    {
      target: undefined,
      requires: [],
      pattern: /device client2 is not in the device directory; currently selectable online device tools/,
    },
    {
      target: { enabled: false, enablement: "disabled", advertised: false },
      requires: [],
      pattern: /device client2 has its delegation route disabled; currently selectable online device tools/,
    },
    {
      target: { status: "revoked", enabled: false, advertised: false },
      requires: [],
      pattern: /device client2 is revoked and cannot receive delegations; currently selectable online device tools/,
    },
    {
      target: { effective: ["notify"] },
      requires: ["shell"],
      pattern: /device client2 lacks required capabilities: shell; currently selectable online device tools/,
    },
  ];
  for (const scenario of scenarios) {
    const routes = [
      route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    ];
    if (scenario.target !== undefined) routes.push(route("client2", scenario.target));
    const watched = watchDirectory(routes);
    const gw = gateway();
    gw.devices = watched.directory;
    const { registered } = boot({
      gw,
      config: {
        agentId: "client2",
        requires: scenario.requires,
        offlineWaitMs: 1_000,
        pollMs: 5,
      },
    });
    await assert.rejects(
      () =>
        registered[0].start({
          prompt: PROMPT,
          parent: PARENT,
          signal: new AbortController().signal,
        }),
      scenario.pattern,
    );
    assert.equal(watched.state.registered, 0);
    assert.equal(gw.submitted.length, 0);
  }
});

test("the D1f hook runs only after an offline wait succeeds and never when the wait fails", async () => {
  const order = [];
  const watched = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const gw = gateway();
  gw.devices = watched.directory;
  const submit = gw.tasks.submit;
  gw.tasks.submit = async (input) => {
    order.push("submit");
    return submit(input);
  };
  let authorized = 0;
  const { registered } = boot({
    gw,
    config: {
      agentId: "client2",
      offlineWaitMs: 1_000,
      pollMs: 5,
      authorizeDelegation: async () => {
        authorized += 1;
        order.push("authorize");
        return true;
      },
    },
  });
  const start = registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await waitFor(() => watched.state.registered === 1);
  assert.equal(authorized, 0);
  watched.update((routes) =>
    routes.map((item) => (item.agentId === "client2" ? { ...item, online: true } : item)),
  );
  const run = await start;
  await run.result;
  assert.equal(authorized, 1);
  assert.deepEqual(order, ["authorize", "submit"]);

  const failing = watchDirectory([
    route("client1", { providerName: "device", toolName: "device_delegate", primary: true }),
    route("client2", { online: false }),
  ]);
  const failedGateway = gateway();
  failedGateway.devices = failing.directory;
  let failedAuthorized = 0;
  const failed = boot({
    gw: failedGateway,
    config: {
      agentId: "client2",
      offlineWaitMs: 20,
      pollMs: 5,
      authorizeDelegation: async () => {
        failedAuthorized += 1;
        return true;
      },
    },
  });
  await assert.rejects(
    () =>
      failed.registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /did not come online within 20ms/,
  );
  assert.equal(failedAuthorized, 0);
  assert.equal(failedGateway.submitted.length, 0);
});


test("the provider is a subagent-provider seam, not a second model-facing polling tool", () => {
  const { tools, registered } = boot();
  assert.deepEqual(inject, ["subagents", "astronexusGateway"]);
  // The cloud model keeps calling the native subagent tool once; this plugin contributes the
  // provider behind it and registers no status/list/poll tool of its own.
  assert.deepEqual(tools, []);
  assert.equal(typeof registered[0].start, "function");
});

test("a cloud memory service prefixes the delegated objective with the shared bounded brief", async () => {
  const calls = [];
  const memory = {
    projectId: "p1",
    boot(request) {
      calls.push(["boot", request]);
      return {
        items: [],
        text:
          "Known long-term memory:\n- [fact] 部署端口是 3080\n" +
          "- [fact] API_KEY=sk-device-provider-brief-secret-1234567890",
        tokenEstimate: 10,
      };
    },
    searchSync(query) {
      calls.push(["search", query]);
      return [
        {
          experience: {
            experienceId: "e1",
            lifecycle: "active",
            confidence: 0.8,
            situation: "部署后端口冲突",
            lesson: "先确认旧实例已停止",
            action: "查端口占用",
          },
          score: 1,
        },
        {
          experience: {
            experienceId: "e2",
            lifecycle: "active",
            confidence: 0.7,
            situation: "部署后端口冲突",
            lesson: "再检查监听端口",
            action: "查端口占用",
          },
          score: 1,
        },
        {
          experience: {
            experienceId: "e3",
            lifecycle: "active",
            confidence: 0.9,
            situation: "部署后端口冲突",
            lesson: "第三条经验不应进入简报",
            action: "查端口占用",
          },
          score: 1,
        },
      ];
    },
  };
  const { registered, gw } = boot({ memory, config: { projectId: "p1" } });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  const [input] = gw.submitted;
  assert.match(input.objective, /把 README 里的端口改成 3080/);
  assert.match(input.objective, /部署端口是 3080/);
  assert.match(input.objective, /先确认旧实例已停止/);
  assert.match(input.objective, /再检查监听端口/);
  assert.equal(input.objective.includes("第三条经验不应进入简报"), false);
  assert.equal(input.objective.includes("sk-device-provider-brief-secret-1234567890"), false);
  assert.match(input.objective, /API_KEY=\[redacted\]/);
  assert.match(input.objective, /执行器无权访问/);
  assert.equal(calls[0][0], "boot");
  assert.equal(calls[0][1].tokenBudget, 300);
  assert.equal(calls[0][1].projectId, "p1");
  assert.equal(calls[1][0], "search");
  assert.equal(calls[1][1].situation, "把 README 里的端口改成 3080");
  assert.equal(calls[1][1].limit, 10);
  assert.equal(calls[1][1].projectId, "p1");
});

test("without memory, or with injectMemory disabled, the delegated objective is untouched", async () => {
  for (const extra of [{}, { memory: { boot() { throw new Error("must not be read"); }, searchSync() { throw new Error("must not be read"); } }, config: { injectMemory: false } }]) {
    const { registered, gw } = boot(extra);
    const run = await registered[0].start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    await run.result;
    assert.equal(gw.submitted[0].objective, "把 README 里的端口改成 3080");
  }
});

test("a failing memory service never fails the delegation", async () => {
  const memory = {
    projectId: "p1",
    boot() {
      throw new Error("memory database unavailable");
    },
    searchSync() {
      throw new Error("experience index unavailable");
    },
  };
  const { registered, gw } = boot({ memory, config: { projectId: "p1" } });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  assert.equal(gw.submitted[0].objective, "把 README 里的端口改成 3080");
});

test("memory visibility filters the brief and delegation payloads carry no config or parent secrets", async () => {
  const store = new SqliteMemoryStore(":memory:");
  try {
    await store.ingest({
      kind: "fact",
      payload: { text: "全局可见的部署端口是 3080" },
      searchText: "全局可见的部署端口是 3080",
      visibility: "global",
      projectId: null,
    });
    await store.ingest({
      kind: "fact",
      payload: { text: "项目一的部署约定" },
      searchText: "项目一的部署约定",
      visibility: "project",
      projectId: "p1",
    });
    await store.ingest({
      kind: "fact",
      payload: { text: "OTHER-PROJECT-TOKEN 不应泄露" },
      searchText: "OTHER-PROJECT-TOKEN 不应泄露",
      visibility: "project",
      projectId: "p2",
    });
    const memory = {
      projectId: "p1",
      boot: (request) => store.boot(request),
      searchSync: () => [],
    };
    const gw = gateway();
    gw.deviceToken = "DEVICE-TOKEN-SENTINEL";
    const { registered } = boot({ gw, memory });
    const parent = { id: "session-cloud-1", token: "PARENT-SECRET-SENTINEL" };
    const run = await registered[0].start({
      prompt: PROMPT,
      parent,
      signal: new AbortController().signal,
    });
    await run.result;
    const [input] = gw.submitted;
    assert.match(input.objective, /全局可见的部署端口是 3080/);
    assert.match(input.objective, /项目一的部署约定/);
    assert.equal(input.objective.includes("OTHER-PROJECT-TOKEN"), false);
    assert.equal(input.objective.includes("不应泄露"), false);
    // Only the documented task fields travel; credentials from the gateway or parent object do not.
    assert.deepEqual(
      Object.keys(input).sort(),
      [
        "agentId",
        "cwd",
        "deadlineAt",
        "model",
        "objective",
        "origin",
        "originSessionId",
        "provider",
        "requires",
        "workspaceId",
        "workspaceTarget",
      ],
    );
    const serialized = JSON.stringify(input);
    assert.equal(serialized.includes("DEVICE-TOKEN-SENTINEL"), false);
    assert.equal(serialized.includes("PARENT-SECRET-SENTINEL"), false);
  } finally {
    await store.close();
  }
});

test("completion is a native subagent-seam result, not a worker transcript merged into the cloud session", async () => {
  const { registered, gw } = boot();
  const provider = registered[0];
  // External execution, not a local continuable child: DSH creates no local child session for
  // this provider and its native manager owns the completion notice to the spawning session.
  assert.equal(provider.continuable, undefined);
  assert.equal(provider.inheritsParentContext, false);
  const run = await provider.start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.deepEqual(result, {
    output: [{ type: "text", text: "改好了" }],
    structured: { changed: 1 },
    stopReason: "completed",
  });
  // Only the settled summary/structured value crosses back; the worker's conversation stays on
  // the device branch and the task is attributable to the spawning cloud session.
  assert.equal(JSON.stringify(result).includes("README"), false);
  assert.equal(gw.submitted[0].originSessionId, PARENT.id);
});

/** A workspace service stand-in: permanent targets and/or task grants, with observable calls. */
function workspaceStandIn({ targets = {}, grants = {}, primary = {}, consumeResult = true } = {}) {
  const calls = { resolveTarget: [], consume: [], primaryRoot: [], primaryRootOptions: [] };
  const roots = new Map();
  const addRoot = (entry) => {
    if (!entry || typeof entry !== "object") return;
    const device = typeof entry.device === "string" ? entry.device : "";
    const path = typeof entry.path === "string" ? entry.path : "";
    if (device === "" || path === "") return;
    const mode = entry.mode === "ro" ? "ro" : "rw";
    roots.set(`${device}\u0000${path}\u0000${mode}`, {
      device,
      path,
      role: typeof entry.role === "string" ? entry.role : "primary",
      mode,
    });
  };
  for (const value of Object.values(targets)) {
    if (value && value.grant === undefined && value.ok === true) addRoot(value.target);
  }
  for (const value of Object.values(primary)) addRoot(value);
  return {
    calls,
    sessionWorkspace(sessionId) {
      return { sessionId, workspaceId: "ws-1", source: "owner" };
    },
    workspaceDefinition(workspaceId) {
      return workspaceId === "ws-1"
        ? { version: 2, workspaceId, name: "acme", roots: [...roots.values()] }
        : undefined;
    },
    async primaryRoot(deviceId, options = {}) {
      calls.primaryRoot.push(deviceId);
      calls.primaryRootOptions.push(options);
      return primary[deviceId] ?? null;
    },
    async resolveTarget(reference, options = {}) {
      calls.resolveTarget.push({ reference, options });
      const permanent = parseWorkspaceTargetRef(reference);
      if (permanent !== undefined) {
        const key = `${permanent.workspaceId}\u0000${permanent.device}\u0000${permanent.path}`;
        return targets[key] ?? { ok: false, reason: "unknown workspace root" };
      }
      const grantId = parseTaskGrantRef(reference);
      if (grantId !== undefined) return grants[grantId] ?? { ok: false, reason: "unknown task grant" };
      return { ok: false, reason: "unrecognized workspace target reference" };
    },
    async consumeTaskGrant(grantId, options = {}) {
      calls.consume.push({ grantId, options });
      return consumeResult;
    },
  };
}

/** The default test workspace: one bound session and a primary root for the provider's device. */
function defaultWorkspaceStandIn(agentId) {
  return workspaceStandIn({
    primary: {
      [agentId]: target({
        workspaceId: "ws-1",
        workspaceName: "test-workspace",
        device: agentId,
        path: "/srv/workspace-root",
      }),
    },
  });
}

/** A bound big-workspace service stand-in: immutable sessions plus readable definitions. */
function boundWorkspaceStandIn({
  bindings = {},
  definitions = {},
  targets = {},
  grants = {},
  primary = {},
  consumeResult = true,
} = {}) {
  const base = workspaceStandIn({ targets, grants, primary, consumeResult });
  return {
    ...base,
    sessionWorkspace(sessionId) {
      const workspaceId = bindings[sessionId];
      if (workspaceId === undefined) return undefined;
      return { sessionId, workspaceId, source: "owner" };
    },
    workspaceDefinition(workspaceId) {
      return definitions[workspaceId];
    },
  };
}

function target(overrides = {}) {
  return {
    workspaceId: "ws-1",
    workspaceName: "acme",
    device: "wsl",
    path: "/srv/acme-api",
    role: "primary",
    mode: "rw",
    name: "api",
    ...overrides,
  };
}

function grant(overrides = {}) {
  return {
    kind: "task-scoped",
    grantId: "grant-1",
    authorization: "user-explicit",
    device: "wsl",
    path: "/srv/one-off",
    role: "scratch",
    mode: "rw",
    issuedAt: 1,
    expiresAt: Date.now() + 60_000,
    issuedForSessionId: PARENT.id,
    ...overrides,
  };
}

test("workspace target references round-trip and are not cloud directories", () => {
  const ref = workspaceTargetRef({ workspaceId: "ws-1", device: "wsl", path: "D:\\code\\acme-api" });
  assert.ok(ref.startsWith("/.astronexus/workspace-target/"));
  assert.deepEqual(parseWorkspaceTargetRef(ref), {
    workspaceId: "ws-1",
    device: "wsl",
    path: "D:\\code\\acme-api",
  });
  assert.equal(parseWorkspaceTargetRef("/srv/acme-api"), undefined);
  assert.equal(parseWorkspaceTargetRef(ref.slice(0, -1)), undefined);
  assert.equal(parseTaskGrantRef(taskGrantRef("grant-1")), "grant-1");
  assert.equal(parseTaskGrantRef("/.astronexus/task-grant/../x"), undefined);
});

test("a workspace target reference resolves to the device path, never the virtual cloud path", async () => {
  const ref = workspaceTargetRef({ workspaceId: "ws-1", device: "wsl", path: "/srv/acme-api" });
  const workspace = workspaceStandIn({
    targets: { "ws-1\u0000wsl\u0000/srv/acme-api": { ok: true, target: target() } },
  });
  const { registered, gw } = boot({ workspace });
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: ref,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(workspace.calls.resolveTarget.length, 1);
  assert.equal(workspace.calls.resolveTarget[0].reference, ref);
  assert.equal(workspace.calls.resolveTarget[0].options.originSessionId, PARENT.id);
  assert.equal(workspace.calls.primaryRoot.length, 0);
  const [input] = gw.submitted;
  assert.equal(input.cwd, "/srv/acme-api");
  assert.notEqual(input.cwd, ref);
  assert.deepEqual(input.workspaceTarget, target());
  assert.equal("taskGrant" in input, false);
});

test("delegation without the workspace service fails closed and queues nothing", async () => {
  const ref = workspaceTargetRef({ workspaceId: "ws-1", device: "wsl", path: "/srv/acme-api" });
  const { registered, gw } = boot({ workspace: null });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        cwd: ref,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /requires the big-workspace service/,
  );
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /requires the big-workspace service/,
  );
  assert.equal(gw.submitted.length, 0);
});

test("a workspace target for another device or a read-only root is refused before queueing", async () => {
  const ref = workspaceTargetRef({ workspaceId: "ws-1", device: "wsl", path: "/srv/acme-api" });
  const otherDevice = workspaceStandIn({
    targets: { "ws-1\u0000wsl\u0000/srv/acme-api": { ok: true, target: target({ device: "other" }) } },
  });
  const wrong = boot({ workspace: otherDevice });
  await assert.rejects(
    () =>
      wrong.registered[0].start({
        prompt: PROMPT,
        cwd: ref,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /belongs to device other/,
  );
  assert.equal(wrong.gw.submitted.length, 0);

  const readOnly = workspaceStandIn({
    targets: { "ws-1\u0000wsl\u0000/srv/acme-api": { ok: true, target: target({ mode: "ro" }) } },
  });
  const ro = boot({ workspace: readOnly });
  await assert.rejects(
    () =>
      ro.registered[0].start({
        prompt: PROMPT,
        cwd: ref,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /read-only/,
  );
  assert.equal(ro.gw.submitted.length, 0);
});

test("parallel subagents on several devices and roots each carry their own target", async () => {
  const roots = [
    ["devA", "/srv/a-api", target({ workspaceId: "ws-1", workspaceName: "acme", device: "devA", path: "/srv/a-api", name: "api" })],
    ["devA", "/srv/a-web", target({ workspaceId: "ws-1", workspaceName: "acme", device: "devA", path: "/srv/a-web", name: "web" })],
    ["devB", "D:\\code\\b-api", target({ workspaceId: "ws-1", workspaceName: "acme", device: "devB", path: "D:\\code\\b-api", name: "api" })],
  ];
  const targets = {};
  for (const [device, path, entry] of roots) {
    targets[`ws-1\u0000${device}\u0000${path}`] = { ok: true, target: entry };
  }
  const workspace = workspaceStandIn({ targets });
  const bootA = boot({ config: { agentId: "devA" }, workspace });
  const bootB = boot({ config: { agentId: "devB" }, workspace });
  const starts = [
    [bootA.registered[0], roots[0]],
    [bootA.registered[0], roots[1]],
    [bootB.registered[0], roots[2]],
  ];
  const runs = await Promise.all(
    starts.map(([provider, [device, path]]) =>
      provider.start({
        prompt: PROMPT,
        cwd: workspaceTargetRef({ workspaceId: "ws-1", device, path }),
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    ),
  );
  await Promise.all(runs.map((run) => run.result));
  assert.deepEqual(bootA.gw.submitted.map((input) => input.cwd), ["/srv/a-api", "/srv/a-web"]);
  assert.deepEqual(bootB.gw.submitted.map((input) => input.cwd), ["D:\\code\\b-api"]);
  assert.deepEqual(
    bootA.gw.submitted.map((input) => input.workspaceTarget.name),
    ["api", "web"],
  );
  assert.equal(bootA.gw.submitted[0].workspaceTarget.device, "devA");
  assert.equal(bootB.gw.submitted[0].workspaceTarget.device, "devB");
});

test("delegation resolves the origin session's big workspace and carries it on the task", async () => {
  const ref = workspaceTargetRef({ workspaceId: "ws-1", device: "wsl", path: "/srv/acme-api" });
  const workspace = boundWorkspaceStandIn({
    bindings: { [PARENT.id]: "ws-1" },
    definitions: {
      "ws-1": {
        workspaceId: "ws-1",
        roots: [{ device: "wsl", path: "/srv/acme-api", role: "primary", mode: "rw" }],
      },
    },
    targets: { "ws-1\u0000wsl\u0000/srv/acme-api": { ok: true, target: target() } },
  });
  const { registered, gw } = boot({ workspace });
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: ref,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(gw.submitted.length, 1);
  assert.equal(gw.submitted[0].workspaceId, "ws-1");
  assert.equal(gw.submitted[0].cwd, "/srv/acme-api");
});

test("delegation limits primaryRoot to the bound workspace", async () => {
  const workspace = boundWorkspaceStandIn({
    bindings: { [PARENT.id]: "ws-1" },
    definitions: {
      "ws-1": {
        workspaceId: "ws-1",
        roots: [{ device: "wsl", path: "/srv/acme-api", role: "primary", mode: "rw" }],
      },
    },
    primary: { wsl: target() },
  });
  const { registered, gw } = boot({ workspace });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.deepEqual(workspace.calls.primaryRoot, ["wsl"]);
  assert.deepEqual(workspace.calls.primaryRootOptions, [{ workspaceId: "ws-1" }]);
  assert.equal(gw.submitted[0].workspaceId, "ws-1");
  assert.equal(gw.submitted[0].cwd, "/srv/acme-api");
});

test("delegation refuses a target outside the bound workspace's roots", async () => {
  const outside = boundWorkspaceStandIn({
    bindings: { [PARENT.id]: "ws-1" },
    definitions: {
      "ws-1": {
        workspaceId: "ws-1",
        roots: [{ device: "wsl", path: "/srv/acme-api", role: "primary", mode: "rw" }],
      },
    },
    primary: { wsl: target({ path: "/srv/other" }) },
  });
  const outsideBoot = boot({ workspace: outside });
  await assert.rejects(
    () =>
      outsideBoot.registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /outside the roots of big workspace "ws-1"/,
  );
  assert.equal(outsideBoot.gw.submitted.length, 0);

  const missingTarget = boundWorkspaceStandIn({
    bindings: { [PARENT.id]: "ws-1" },
    definitions: { "ws-1": { workspaceId: "ws-1", roots: [] } },
  });
  const missingBoot = boot({ workspace: missingTarget });
  await assert.rejects(
    () =>
      missingBoot.registered[0].start({
        prompt: PROMPT,
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /has no target for device wsl/,
  );
  assert.equal(missingBoot.gw.submitted.length, 0);
});

test("delegation fails closed when the big workspace binding is missing or quarantined", async () => {
  for (const bindings of [{}, { [PARENT.id]: "quarantine" }]) {
    const workspace = boundWorkspaceStandIn({
      bindings,
      definitions: {
        "ws-1": {
          workspaceId: "ws-1",
          roots: [{ device: "wsl", path: "/srv/acme-api", role: "primary", mode: "rw" }],
        },
      },
      primary: { wsl: target() },
    });
    const { registered, gw } = boot({ workspace });
    await assert.rejects(
      () =>
        registered[0].start({
          prompt: PROMPT,
          parent: PARENT,
          signal: new AbortController().signal,
        }),
      /trusted big workspace/,
    );
    assert.equal(gw.submitted.length, 0);
  }
});

test("a task-scoped grant remains an explicit exception under a bound workspace", async () => {
  const resolved = {
    ok: true,
    target: { device: "wsl", path: "/srv/one-off", role: "scratch", mode: "rw" },
    grant: grant(),
  };
  const workspace = boundWorkspaceStandIn({
    bindings: { [PARENT.id]: "ws-1" },
    definitions: { "ws-1": { workspaceId: "ws-1", roots: [] } },
    grants: { "grant-1": resolved },
  });
  const gw = gateway();
  gw.devices = directory([
    route("wsl", { effective: ["shell", WORKSPACE_TASK_GRANT_CAPABILITY] }),
  ]);
  const { registered } = boot({ gw, workspace, config: { agentId: "wsl" } });
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: taskGrantRef("grant-1"),
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(gw.submitted[0].workspaceId, "ws-1");
  assert.equal(gw.submitted[0].cwd, "/srv/one-off");
  assert.equal(workspace.calls.consume.length, 1);
});

test("a task-scoped grant is refused unless the device advertises grant support", async () => {
  const resolved = {
    ok: true,
    target: target({ workspaceId: undefined, workspaceName: undefined, device: "wsl", path: "/srv/one-off", role: "scratch", name: undefined }),
    grant: grant(),
  };
  const workspace = workspaceStandIn({ grants: { "grant-1": resolved } });
  const gw = gateway();
  gw.devices = directory([route("wsl", { effective: ["shell"] })]);
  const { registered } = boot({ gw, workspace, config: { agentId: "wsl" } });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        cwd: taskGrantRef("grant-1"),
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    new RegExp(`lacks required capabilities: ${WORKSPACE_TASK_GRANT_CAPABILITY}`),
  );
  assert.equal(gw.submitted.length, 0);
  assert.equal(workspace.calls.consume.length, 0);
});

test("a task-scoped grant is consumed once and carried on its task", async () => {
  const resolved = {
    ok: true,
    // Optional keys are omitted here the same way the workspace service omits absent aliases.
    target: { device: "wsl", path: "/srv/one-off", role: "scratch", mode: "rw" },
    grant: grant(),
  };
  const workspace = workspaceStandIn({ grants: { "grant-1": resolved } });
  const gw = gateway();
  gw.devices = directory([
    route("wsl", { effective: ["shell", WORKSPACE_TASK_GRANT_CAPABILITY] }),
  ]);
  const { registered } = boot({ gw, workspace, config: { agentId: "wsl" } });
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: taskGrantRef("grant-1"),
    parent: PARENT,
    signal: new AbortController().signal,
  });
  await run.result;
  assert.equal(workspace.calls.consume.length, 1);
  assert.deepEqual(workspace.calls.consume[0], {
    grantId: "grant-1",
    options: { originSessionId: PARENT.id },
  });
  const [input] = gw.submitted;
  assert.equal(input.cwd, "/srv/one-off");
  assert.equal(input.taskGrant.grantId, "grant-1");
  assert.equal(input.taskGrant.kind, "task-scoped");
  assert.equal(input.taskGrant.authorization, "user-explicit");
});

test("a task-scoped grant that cannot be consumed is not queued", async () => {
  const resolved = {
    ok: true,
    target: { device: "wsl", path: "/srv/one-off", role: "scratch", mode: "rw" },
    grant: grant(),
  };
  const workspace = workspaceStandIn({
    grants: { "grant-1": resolved },
    consumeResult: false,
  });
  const gw = gateway();
  gw.devices = directory([
    route("wsl", { effective: ["shell", WORKSPACE_TASK_GRANT_CAPABILITY] }),
  ]);
  const { registered } = boot({ gw, workspace, config: { agentId: "wsl" } });
  await assert.rejects(
    () =>
      registered[0].start({
        prompt: PROMPT,
        cwd: taskGrantRef("grant-1"),
        parent: PARENT,
        signal: new AbortController().signal,
      }),
    /grant could not be consumed/,
  );
  assert.equal(gw.submitted.length, 0);
});

test("delegation submissions and refusals are audited without prompt content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-delegation-audit-"));
  const store = new SqliteSessionOpsAuditStore(join(dir, "memory.db"));
  try {
    const gw = gateway();
    gw.sessionOpsAudit = { record: (entry) => store.record(entry) };
    const { registered } = boot({ gw });
    const run = await registered[0].start({
      prompt: PROMPT,
      parent: PARENT,
      signal: new AbortController().signal,
    });
    await run.result;
    const submitted = store.list().find((row) => row.outcome === "submitted");
    assert.ok(submitted, "submitted delegation must be audited");
    assert.equal(submitted.actor, PARENT.id);
    assert.equal(submitted.sessionId, PARENT.id);
    assert.equal(submitted.action, "device.delegate");
    assert.equal(submitted.detail.agentId, "wsl");
    assert.equal(submitted.detail.device, "wsl");
    assert.equal(submitted.detail.taskId, run.id);
    assert.match(submitted.detail.objectiveDigest, /^[0-9a-f]{64}$/);
    assert.equal(submitted.detail.objectiveChars, "把 README 里的端口改成 3080".length);
    assert.equal(typeof submitted.detail.createdAt, "number");
    assert.equal(JSON.stringify(submitted).includes("README"), false);

    const deniedGw = gateway();
    deniedGw.sessionOpsAudit = { record: (entry) => store.record(entry) };
    const denied = boot({ gw: deniedGw, config: { authorizeDelegation: async () => false } });
    await assert.rejects(
      () =>
        denied.registered[0].start({
          prompt: PROMPT,
          parent: PARENT,
          signal: new AbortController().signal,
        }),
      /not authorized/,
    );
    assert.equal(deniedGw.submitted.length, 0);
    const rejected = store.list().find((row) => row.outcome === "rejected");
    assert.ok(rejected, "refused delegation must be audited");
    assert.equal(rejected.actor, PARENT.id);
    assert.equal(rejected.action, "device.delegate");
    assert.equal(rejected.detail.taskId, null);
    assert.match(rejected.reason, /not authorized/);
    assert.equal(JSON.stringify(rejected).includes("README"), false);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function deviceDomainService(bindings, domains = {}) {
  return {
    defaultDomainId: "default",
    config: { defaultDomainId: "default", domains: [] },
    listDomains: () => [],
    getDomain(domainId) {
      if (Object.prototype.hasOwnProperty.call(domains, domainId)) return domains[domainId];
      return { id: domainId };
    },
    sessionDomain(sessionId) {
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

test("delegation resolves the origin session domain and carries it on the task and brief", async () => {
  const calls = [];
  const memory = {
    projectId: "p1",
    defaultDomainId: "default",
    boot(request) {
      calls.push(["boot", request]);
      return {
        items: [],
        text: "Known long-term memory:\n- [fact] OSS 专属部署端口是 3080",
        tokenEstimate: 10,
      };
    },
    searchSync(query) {
      calls.push(["search", query]);
      return [];
    },
  };
  const { registered, gw } = boot({
    memory,
    config: { projectId: "p1" },
    domains: deviceDomainService({ "session-cloud-1": "oss" }),
  });
  const run = await registered[0].start({
    prompt: PROMPT,
    parent: PARENT,
    signal: new AbortController().signal,
  });
  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  const [input] = gw.submitted;
  assert.equal(input.domainId, "oss");
  assert.match(input.objective, /OSS 专属部署端口是 3080/);
  assert.equal(calls[0][0], "boot");
  assert.equal(calls[0][1].domainId, "oss");
  assert.equal(calls[0][1].projectId, "p1");
  assert.equal(calls[1][0], "search");
  assert.equal(calls[1][1].domainId, "oss");
});

test("delegation fails closed when the origin session has no trusted domain binding", async () => {
  for (const bindings of [{}, { "session-cloud-1": "quarantine" }]) {
    const { registered, gw } = boot({
      domains: deviceDomainService(bindings),
    });
    await assert.rejects(
      () =>
        registered[0].start({
          prompt: PROMPT,
          parent: PARENT,
          signal: new AbortController().signal,
        }),
      /trusted identity domain/,
    );
    assert.equal(gw.submitted.length, 0);
  }
});
