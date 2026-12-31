import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { createLocalAgentExecutor, resolveExecutionCwd } from "../lib/local-agent-executor.js";

function createEventBus() {
  const listeners = new Map();
  return {
    on(event, listener, options) {
      let list = listeners.get(event);
      if (list === undefined) {
        list = [];
        listeners.set(event, list);
      }
      const entry = {
        listener,
        prepend: options === true || options?.prepend === true,
      };
      if (entry.prepend) list.unshift(entry);
      else list.push(entry);
      return () => {
        const index = list.indexOf(entry);
        if (index !== -1) list.splice(index, 1);
        if (list.length === 0) listeners.delete(event);
      };
    },
    emit(event, ...args) {
      const list = listeners.get(event);
      if (list === undefined) return;
      for (const { listener } of [...list]) listener(...args);
    },
    async waterfall(event, ...args) {
      const list = listeners.get(event);
      if (list === undefined) return "unavailable";
      let index = 0;
      const next = async () => {
        if (index >= list.length) return "unavailable";
        const { listener } = list[index];
        index += 1;
        return await listener(...args, next);
      };
      return await next();
    },
  };
}

/**
 * 假 DSH 宿主服务。Agent 的 followup 按固定脚本发出 turn/start、assistant/message、turn/end；
 * 也可切换到 waitForAbort 模式，在收到取消后才让 whenIdle 返回。
 */
function createFakeHost(options = {}) {
  const bus = createEventBus();
  const created = [];
  const messages = [];
  const resolutions = [];
  const mounts = [];
  const flushCalls = [];
  const approvalCalls = [];
  const permissionCalls = [];
  const subagentCalls = [];
  const selection = { provider: "fake-provider", model: "fake-model", reasoningEffort: "medium" };
  let resolveIdle = () => {};
  let idlePromise = Promise.resolve();
  if (options.waitForAbort === true) {
    idlePromise = new Promise((resolve) => {
      resolveIdle = resolve;
    });
  }
  let childWorkCalls = 0;

  const agents = {
    async create(agentOptions) {
      if (options.createError !== undefined) throw options.createError;
      const session = { seq: 270 };
      const agent = {
        id: agentOptions.sessionId,
        status: "idle",
        session,
        followupCalled: false,
        cancelled: undefined,
        ctx: { on: (event, listener, options) => bus.on(event, listener, options) },
        async whenIdle() {
          if (this.followupCalled !== true) return;
          await idlePromise;
        },
        cancel(cause) {
          this.cancelled = cause;
          resolveIdle();
        },
        followup(message) {
          this.followupCalled = true;
          this.messages = [...(this.messages ?? []), message];
          messages.push(message);
          if (options.waitForAbort === true) {
            if (typeof options.onFollowup === "function") options.onFollowup(message);
            return;
          }
          const emit = (type, data) => {
            session.seq += 1;
            bus.emit("session/event", session, { type, seq: session.seq, data });
          };
          emit("turn/start", { turn: 1 });
          emit("assistant/message", {
            turn: 1,
            step: 1,
            message: {
              role: "assistant",
              content: [{ type: "text", text: options.assistantText ?? "fake answer" }],
              source: { kind: "model", provider: "fake-provider", model: "fake-model" },
            },
            stream: [],
          });
          emit("turn/end", { turn: 1, reason: options.turnReason ?? { kind: "completed" } });
          if (options.errorAfterTurn === true) {
            bus.emit("agent/error", { agent, turn: 1, step: 2, error: new Error("late explosion") });
          }
          if (typeof options.onFollowup === "function") options.onFollowup(message);
        },
      };
      const entry = { agent, options: agentOptions, disposed: false };
      created.push(entry);
      if (typeof agentOptions.setup === "function") await agentOptions.setup(agent.ctx, agent);
      return {
        agent,
        async dispose() {
          entry.disposed = true;
        },
      };
    },
  };

  const sessions = {
    async flush(session) {
      if (options.flushError !== undefined) throw options.flushError;
      flushCalls.push(session);
    },
  };
  const agentDefaultModel = { currentSelection: () => selection };
  const agentPresets = {
    async resolve(id) {
      resolutions.push(id);
      return { id: id ?? "standard" };
    },
    async mount(agentCtx, id) {
      mounts.push({ agentCtx, id });
    },
  };
  const subagents = {
    async waitForTreeWork(agent) {
      subagentCalls.push(agent);
      if (typeof options.onChildWork === "function") options.onChildWork(agent);
      if (options.childWork === "once") {
        childWorkCalls += 1;
        return childWorkCalls === 1;
      }
      return options.childWork === true;
    },
  };
  const approval = {
    setPolicy(agent, policy) {
      approvalCalls.push({ agent, policy });
    },
  };
  const permissionPresets = {
    set(session, name) {
      if (options.permissionPresetsError !== undefined) throw options.permissionPresetsError;
      permissionCalls.push({ session, name });
    },
  };
  const services = {
    agents,
    sessions,
    agentDefaultModel,
    agentPresets,
    subagents,
    approval,
    permissionPresets,
  };
  if (options.agents === false) services.agents = undefined;
  if (options.approval === false) services.approval = undefined;
  if (options.permissionPresets === false) services.permissionPresets = undefined;
  if (options.credentials !== undefined) services.credentials = options.credentials;
  if (options.configEditor !== undefined) services.configEditor = options.configEditor;
  if (options.workingDirectory !== undefined) services.workingDirectory = options.workingDirectory;

  const loggerMessages = [];
  const logger = {
    info: (...args) => loggerMessages.push(args.join(" ")),
    warn: (...args) => loggerMessages.push(args.join(" ")),
    error: (...args) => loggerMessages.push(args.join(" ")),
    debug: (...args) => loggerMessages.push(args.join(" ")),
  };

  return {
    ctx: { get: (name) => services[name], logger },
    bus,
    logger,
    created,
    messages,
    resolutions,
    mounts,
    flushCalls,
    approvalCalls,
    permissionCalls,
    subagentCalls,
    loggerMessages,
  };
}

function makeTempTree() {
  const temp = mkdtempSync(join(tmpdir(), "astronexus-client-agent-"));
  const root = join(temp, "root");
  const inside = join(root, "inside");
  const outside = join(temp, "outside");
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  return { temp, root, inside, outside };
}

function settingsFor(root, overrides = {}) {
  return {
    allowedRoots: [root],
    workingDirectory: root,
    agentPreset: "",
    permissionPreset: "danger-full-access",
    approvalPolicy: "never",
    ...overrides,
  };
}

function makePiAiConfigEditor(provider, apiKeyEnv) {
  return {
    entries: () => [
      {
        options: {
          name: "@deepseek-ai/dsh-llm-pi-ai",
          config: { providers: { [provider]: { apiKeyEnv } } },
        },
      },
    ],
  };
}

function makeWritableCredentialStore(initial) {
  let stored = initial;
  const calls = [];
  return {
    calls,
    get stored() {
      return stored;
    },
    async resolve(ref) {
      calls.push({ op: "resolve", ref });
      return stored === undefined ? undefined : { value: stored, source: "file" };
    },
    async describe(ref) {
      calls.push({ op: "describe", ref });
      return stored === undefined
        ? { configured: false, writable: true }
        : { configured: true, source: "file", writable: true };
    },
    async set(ref, value) {
      calls.push({ op: "set", ref, value });
      stored = value;
    },
    async unset(ref) {
      calls.push({ op: "unset", ref });
      stored = undefined;
    },
  };
}

function workspaceTargetFor(tree, overrides = {}) {
  return {
    workspaceId: "ws-1",
    workspaceName: "acme",
    device: "device-a",
    path: tree.outside,
    role: "primary",
    mode: "rw",
    name: "api",
    ...overrides,
  };
}

function taskGrantFor(tree, overrides = {}) {
  const now = Date.now();
  return {
    kind: "task-scoped",
    grantId: "grant-1",
    authorization: "user-explicit",
    device: "device-a",
    path: tree.outside,
    role: "scratch",
    mode: "rw",
    issuedAt: now,
    expiresAt: now + 60_000,
    issuedForSessionId: "session-1",
    ...overrides,
  };
}

test("executes the objective in an isolated agent and disposes it", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    let hookArgs;
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent: (args) => {
          hookArgs = args;
        },
      },
    });
    const outcome = await executor.execute(
      { taskId: "task-1", lease: { leaseId: "lease-1" }, objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(outcome.summary, "fake answer");
    assert.equal(host.created.length, 1);
    const entry = host.created[0];
    assert.match(outcome.localSessionId, /^session-/);
    assert.equal(outcome.localSessionId, entry.options.sessionId);
    assert.equal(entry.disposed, true);
    assert.equal(entry.options.meta.cwd, realpathSync(tree.root));
    assert.equal(entry.options.meta.agentPreset, "standard");
    assert.equal(entry.options.agentOptions.provider, "fake-provider");
    assert.equal(entry.options.agentOptions.model, "fake-model");
    assert.equal(entry.options.agentOptions.reasoningEffort, "medium");
    assert.deepEqual(host.mounts.map((mount) => mount.id), ["standard"]);
    assert.deepEqual(host.resolutions, [undefined]);
    assert.equal(host.flushCalls.length, 1);
    assert.equal(host.approvalCalls.length, 1);
    assert.equal(host.approvalCalls[0].policy, "never");
    assert.equal(host.permissionCalls.length, 1);
    assert.equal(host.permissionCalls[0].name, "danger-full-access");
    assert.equal(host.permissionCalls[0].session, entry.agent.session);
    assert.equal(host.subagentCalls.length, 1);
    assert.equal(hookArgs.agent, entry.agent);
    assert.equal(hookArgs.task.objective, "say hello");
    assert.equal(hookArgs.context.settings.approvalPolicy, "never");

    assert.equal(host.messages.length, 1);
    const message = host.messages[0];
    assert.equal(message.role, "user");
    assert.deepEqual(message.content, [{ type: "text", text: "say hello" }]);
    assert.deepEqual(message.source, { kind: "user" });
    assert.equal(typeof message.id, "string");
    assert.equal(Object.isFrozen(message), true);
    assert.equal(Object.isFrozen(message.content), true);
    assert.equal(Object.isFrozen(message.content[0]), true);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("applies a configured permission preset other than the default", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { permissionPreset: "  read-only  " }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(outcome.summary, "fake answer");
    assert.deepEqual(host.permissionCalls.map((call) => call.name), ["read-only"]);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("defaults to workspace-write when no permission preset is configured", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { permissionPreset: undefined }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(outcome.summary, "fake answer");
    assert.deepEqual(host.permissionCalls.map((call) => call.name), ["workspace-write"]);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("an empty permission preset leaves the deployment default untouched", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { permissionPreset: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(outcome.summary, "fake answer");
    assert.equal(host.permissionCalls.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a missing permissionPresets service warns but lets the task finish", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ permissionPresets: false });
    const executor = createLocalAgentExecutor(host.ctx, { logger: host.logger });
    const outcome = await executor.execute(
      { taskId: "task-no-presets", objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.match(outcome.summary, /fake answer/);
    assert.match(outcome.summary, /permissionPresets service is unavailable/);
    assert.ok(host.loggerMessages.some((line) => line.includes("permission preset")));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a failing permission preset switch warns but lets the task finish", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ permissionPresetsError: new Error("unknown permission preset") });
    const executor = createLocalAgentExecutor(host.ctx, { logger: host.logger });
    const outcome = await executor.execute(
      { taskId: "task-bad-presets", objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.match(outcome.summary, /fake answer/);
    assert.match(outcome.summary, /unknown permission preset/);
    assert.ok(host.loggerMessages.some((line) => line.includes("permission preset")));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task model/provider override wins over the default selection", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        taskId: "task-model",
        lease: { leaseId: "lease-model" },
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
      },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    const entry = host.created[0];
    assert.equal(entry.options.agentOptions.provider, "task-provider");
    assert.equal(entry.options.agentOptions.model, "task-model");
    // Dimensions the task did not override still follow the default selection.
    assert.equal(entry.options.agentOptions.reasoningEffort, "medium");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task with only a model override keeps the default provider", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { taskId: "task-model-only", objective: "say hello", cwd: null, model: "task-model" },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    const entry = host.created[0];
    assert.equal(entry.options.agentOptions.model, "task-model");
    assert.equal(entry.options.agentOptions.provider, "fake-provider");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task with no model fields falls back to the default selection", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { taskId: "task-default", objective: "say hello", cwd: null, model: "  " },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    const entry = host.created[0];
    assert.equal(entry.options.agentOptions.model, "fake-model");
    assert.equal(entry.options.agentOptions.provider, "fake-provider");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a malformed task model override is rejected before creating an agent", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { taskId: "task-bad-model", objective: "say hello", cwd: null, model: 42 },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "failed");
    assert.equal(outcome.retryable, false);
    assert.match(outcome.error, /task model must be a string/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("honors the configured agent preset", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { agentPreset: "review" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.deepEqual(host.resolutions, ["review"]);
    assert.deepEqual(host.mounts.map((mount) => mount.id), ["review"]);
    assert.equal(host.created[0].options.meta.agentPreset, "review");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("rejects a task cwd outside allowedRoots before creating an agent", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: tree.outside },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.equal(outcome.retryable, false);
    assert.match(outcome.error, /outside this host's allowedRoots/);
    assert.ok(!outcome.error.includes(tree.root));
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts a cloud workspace target outside local allowedRoots", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "write in the selected root",
        cwd: tree.outside,
        workspaceTarget: {
          workspaceId: "ws-1",
          workspaceName: "acme",
          device: "device-a",
          path: tree.outside,
          role: "primary",
          mode: "rw",
          name: "api",
        },
      },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts a cloud workspace target without local allowedRoots or workingDirectory", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "write in the cloud-approved root",
        cwd: tree.outside,
        workspaceTarget: {
          workspaceId: "ws-1",
          workspaceName: "acme",
          device: "device-a",
          path: tree.outside,
          role: "primary",
          mode: "rw",
          name: "api",
        },
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("rejects a cloud workspace target that does not match the task cwd", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "wrong directory",
        cwd: tree.outside,
        workspaceTarget: {
          workspaceId: "ws-1",
          workspaceName: "acme",
          device: "device-a",
          path: tree.root,
          role: "primary",
          mode: "rw",
          name: "api",
        },
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /does not match the cloud workspace target/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts a read-only cloud workspace target", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "inspect a read-only target",
        cwd: tree.outside,
        workspaceTarget: {
          workspaceId: "ws-1",
          workspaceName: "acme",
          device: "device-a",
          path: tree.outside,
          role: "primary",
          mode: "ro",
          name: "api",
        },
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("writes inside a read-only workspace root ask the cloud for fs.write approval", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let failure;
    let insideAsk;
    let insideApproval;
    let outsideResult;
    let writePath;
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void (async () => {
          try {
            writePath = join(tree.outside, "report.md");
            insideAsk = await host.bus.waterfall(
              "tools/pre-execute",
              { callId: "write-inside", name: "write", arguments: { file_path: writePath } },
              async () => ({ kind: "allow" }),
            );
            insideApproval = await host.bus.waterfall("approval/request", {
              toolName: "write",
              callId: "write-inside",
              reason: insideAsk.reason,
            });
            outsideResult = await host.bus.waterfall(
              "tools/pre-execute",
              { callId: "write-outside", name: "write", arguments: { file_path: join(tree.root, "outside.md") } },
              async () => ({ kind: "allow" }),
            );
          } catch (error) {
            failure = error;
          } finally {
            controller.abort();
          }
        })();
      },
    });
    const bridgeCalls = [];
    const approvalBridge = {
      async answer(request, options) {
        bridgeCalls.push({ request, options });
        return "rejected";
      },
    };
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "write in a read-only root",
        cwd: tree.outside,
        workspaceTarget: {
          workspaceId: "ws-1",
          workspaceName: "acme",
          device: "device-a",
          path: tree.outside,
          role: "primary",
          mode: "ro",
          name: "api",
        },
      },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask", allowedRoots: [], workingDirectory: "" }),
        approvalBridge,
      },
    );

    if (failure !== undefined) throw failure;
    assert.equal(outcome.kind, "cancelled");
    assert.equal(insideAsk.kind, "ask");
    assert.match(insideAsk.reason, /read-only workspace root requires cloud approval/);
    assert.match(insideAsk.reason, /report\.md/);
    assert.equal(insideApproval, "rejected");
    assert.deepEqual(outsideResult, { kind: "allow" }, "writes outside the read-only root are not this guard's concern");
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].options.capability, "fs.write");
    assert.deepEqual(bridgeCalls[0].options.scope, { paths: [writePath] });
    assert.match(bridgeCalls[0].options.what, /read-only workspace root/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts an unexpired task grant with no local allowedRoots or workingDirectory", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const target = workspaceTargetFor(tree);
    const outcome = await executor.execute(
      {
        objective: "work in the temporary root",
        cwd: tree.outside,
        workspaceTarget: target,
        taskGrant: taskGrantFor(tree),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts a task grant even without a workspace target", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "work in the temporary root",
        cwd: tree.outside,
        taskGrant: taskGrantFor(tree),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("rejects an expired task grant", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "use an expired grant",
        cwd: tree.outside,
        taskGrant: taskGrantFor(tree, { expiresAt: Date.now() - 1_000 }),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /task grant has expired/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("rejects a task grant whose path does not match the task cwd", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "use the wrong directory",
        cwd: tree.outside,
        taskGrant: taskGrantFor(tree, { path: tree.root }),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /does not match the cloud task grant/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("accepts a read-only task grant", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "read from a read-only grant",
        cwd: tree.outside,
        taskGrant: taskGrantFor(tree, { mode: "ro" }),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.outside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("resolves symlinks before the allowedRoots check", async (t) => {
  const tree = makeTempTree();
  try {
    const link = join(tree.root, "link-to-outside");
    try {
      symlinkSync(tree.outside, link, "dir");
    } catch {
      t.skip("directory symlinks are unavailable in this environment");
      return;
    }
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: link },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /outside this host's allowedRoots/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("uses the first allowed root when workingDirectory is empty", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.root));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("fails closed without creating anything when both allowedRoots and workingDirectory are empty", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.equal(outcome.retryable, false);
    assert.match(outcome.error, /no allowedRoots or workingDirectory is configured/);
    assert.ok(!outcome.error.includes(tree.root));
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("resolveExecutionCwd refuses relative allowed roots and workingDirectory", () => {
  const relativeRoot = resolveExecutionCwd(null, {
    allowedRoots: ["relative/root"],
    workingDirectory: "",
  });
  assert.match(relativeRoot.error, /an allowed root is not an absolute path/);
  assert.equal(relativeRoot.cwd, undefined);

  const relativeWorking = resolveExecutionCwd(null, {
    allowedRoots: [],
    workingDirectory: "relative/work",
  });
  assert.match(relativeWorking.error, /workingDirectory must be an absolute path/);
  assert.equal(relativeWorking.cwd, undefined);
});

test("allows an explicit task cwd when the default workingDirectory is missing", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: tree.inside },
      { settings: settingsFor(tree.root, { workingDirectory: join(tree.root, "missing-default") }) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.created[0].options.meta.cwd, realpathSync(tree.inside));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("fails when the default workingDirectory is missing and no task cwd is given", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root, { workingDirectory: join(tree.root, "missing-default") }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /workingDirectory does not exist or is not a directory/);
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("resolveExecutionCwd refuses a workingDirectory outside allowedRoots", () => {
  const tree = makeTempTree();
  try {
    const result = resolveExecutionCwd(null, {
      allowedRoots: [tree.root],
      workingDirectory: tree.outside,
    });
    assert.match(result.error, /workingDirectory is outside the configured allowedRoots/);
    assert.equal(result.cwd, undefined);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("maps a failed turn to a retryable failure", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({
      turnReason: {
        kind: "error",
        error: { code: "llm/rate-limit", message: "too many requests" },
      },
    });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.equal(outcome.retryable, true);
    assert.match(outcome.error, /llm\/rate-limit: too many requests/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("returns cancelled before creating an agent when already aborted", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const controller = new AbortController();
    controller.abort();
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { signal: controller.signal, settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "cancelled");
    assert.equal(host.created.length, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("cancels the local agent when the task signal aborts", async () => {
  const tree = makeTempTree();
  try {
    let releaseFollowup = () => {};
    const followed = new Promise((resolve) => {
      releaseFollowup = resolve;
    });
    const host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => releaseFollowup(),
    });
    const executor = createLocalAgentExecutor(host.ctx);
    const controller = new AbortController();
    const execution = executor.execute(
      { objective: "say hello", cwd: null },
      { signal: controller.signal, settings: settingsFor(tree.root) },
    );
    await followed;
    controller.abort();
    const outcome = await execution;
    assert.equal(outcome.kind, "cancelled");
    assert.equal(host.created[0].agent.cancelled.kind, "hook");
    assert.equal(host.created[0].disposed, true);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("reports a late agent error as a failure", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ errorAfterTurn: true });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /late explosion/);
    assert.equal(outcome.retryable, false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("calls the prepareAgent hook and fails when it throws", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent() {
          throw new Error("hook boom");
        },
      },
    });
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /hook boom/);
    assert.equal(host.created.length, 1);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("fails clearly when the agents service is unavailable", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ agents: false });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /agents service is unavailable/);
    assert.equal(outcome.retryable, false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("waits for child tree work before returning", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ childWork: "once" });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(host.subagentCalls.length, 2);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a session flush failure is non-fatal", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost({ flushError: new Error("disk full") });
    const executor = createLocalAgentExecutor(host.ctx, { logger: host.logger });
    const outcome = await executor.execute(
      { objective: "say hello", cwd: null },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(outcome.summary, "fake answer");
    assert.match(outcome.localSessionId, /^session-/);
    assert.ok(host.loggerMessages.some((line) => line.includes("could not flush")));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("under ask, forwards tool approvals to the cloud bridge and beats a local answerer", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let approvalOutcome;
    let finishApproval;
    const approvalFinished = new Promise((resolve) => {
      finishApproval = resolve;
    });
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void host.bus
          .waterfall("approval/request", {
            toolName: "bash",
            callId: "call-9",
            reason: "needs extra permission",
            signal: controller.signal,
          })
          .then((outcome) => {
            approvalOutcome = outcome;
            finishApproval();
          });
      },
    });
    // A local interactive answerer must never get to answer a cloud task first.
    host.bus.on("approval/request", () => Promise.resolve("allowed-once"));
    const bridgeCalls = [];
    const approvalBridge = {
      async answer(request, options) {
        bridgeCalls.push({ request, options });
        return "rejected";
      },
    };
    const executor = createLocalAgentExecutor(host.ctx);
    const execution = executor.execute(
      { objective: "say hello", cwd: null },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask" }),
        approvalBridge,
      },
    );

    await approvalFinished;
    assert.equal(approvalOutcome, "rejected");
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].request.toolName, "bash");
    assert.equal(bridgeCalls[0].request.signal, controller.signal);
    assert.equal(bridgeCalls[0].options.cwd, realpathSync(tree.root));

    controller.abort();
    const outcome = await execution;
    assert.equal(outcome.kind, "cancelled");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("outside file reads ask the cloud with an fs.read capability and the real target path", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let failure;
    let bridgeCalls = [];
    let askResult;
    let approvalResult;
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void (async () => {
          try {
            askResult = await host.bus.waterfall(
              "tools/pre-execute",
              {
                callId: "read-outside",
                name: "read",
                arguments: { file_path: "/etc/passwd" },
              },
              async () => ({ kind: "allow" }),
            );
            const approvalRequest = {
              toolName: "read",
              callId: "read-outside",
              reason: askResult.reason,
            };
            approvalResult = await host.bus.waterfall("approval/request", approvalRequest);
          } catch (error) {
            failure = error;
          } finally {
            controller.abort();
          }
        })();
      },
    });
    const approvalBridge = {
      async answer(request, options) {
        bridgeCalls.push({ request, options });
        return "rejected";
      },
    };
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "read a system file", cwd: null },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask" }),
        approvalBridge,
      },
    );

    if (failure !== undefined) throw failure;
    assert.equal(outcome.kind, "cancelled");
    assert.equal(askResult.kind, "ask");
    assert.match(askResult.reason, /requires cloud approval/);
    assert.match(askResult.reason, /\/etc\/passwd/);
    assert.equal(approvalResult, "rejected");
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].options.cwd, realpathSync(tree.root));
    assert.equal(bridgeCalls[0].options.capability, "fs.read");
    assert.deepEqual(bridgeCalls[0].options.scope, { paths: ["/etc/passwd"] });
    assert.match(bridgeCalls[0].options.what, /Read outside the task workspace/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("outside directory searches carry the classified search directory to the cloud", async () => {
  const tree = makeTempTree();
  try {
    const outsideDirectory = realpathSync(resolve("/"));
    const controller = new AbortController();
    let host;
    let failure;
    let bridgeCalls = [];
    let askResult;
    let approvalResult;
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void (async () => {
          try {
            askResult = await host.bus.waterfall(
              "tools/pre-execute",
              {
                callId: "search-outside",
                name: "glob",
                arguments: { pattern: "**/*", path: outsideDirectory },
              },
              async () => ({ kind: "allow" }),
            );
            approvalResult = await host.bus.waterfall("approval/request", {
              toolName: "glob",
              callId: "search-outside",
              reason: askResult.reason,
            });
          } catch (error) {
            failure = error;
          } finally {
            controller.abort();
          }
        })();
      },
    });
    const approvalBridge = {
      async answer(request, options) {
        bridgeCalls.push({ request, options });
        return "rejected";
      },
    };
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "search a system directory", cwd: null },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask" }),
        approvalBridge,
      },
    );

    if (failure !== undefined) throw failure;
    assert.equal(outcome.kind, "cancelled");
    assert.equal(askResult.kind, "ask");
    assert.match(askResult.reason, /requires cloud approval/);
    assert.equal(approvalResult, "rejected");
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].options.capability, "fs.read");
    assert.deepEqual(bridgeCalls[0].options.scope, {
      paths: [outsideDirectory],
      pathKinds: { [outsideDirectory]: "directory" },
    });
    assert.match(bridgeCalls[0].options.what, /Read outside the task workspace/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("outside write escalations carry fs.write and the target paths to the cloud", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let failure;
    let bridgeCalls = [];
    let preExecuteResult;
    let approvalResult;
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void (async () => {
          try {
            preExecuteResult = await host.bus.waterfall(
              "tools/pre-execute",
              {
                callId: "write-outside",
                name: "write",
                arguments: {
                  file_path: "/etc/astronexus-write-test.txt",
                  content: "x",
                  sandbox_permissions: "danger-full-access",
                  justification: "need to publish the report outside the workspace",
                },
              },
              async () => ({ kind: "allow" }),
            );
            approvalResult = await host.bus.waterfall("approval/request", {
              toolName: "write",
              callId: "write-outside",
              reason: "escalate sandbox to danger-full-access: need to publish the report outside the workspace",
            });
          } catch (error) {
            failure = error;
          } finally {
            controller.abort();
          }
        })();
      },
    });
    const approvalBridge = {
      async answer(request, options) {
        bridgeCalls.push({ request, options });
        return "rejected";
      },
    };
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "write outside the workspace", cwd: null },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask" }),
        approvalBridge,
      },
    );

    if (failure !== undefined) throw failure;
    assert.equal(outcome.kind, "cancelled");
    assert.deepEqual(preExecuteResult, { kind: "allow" });
    assert.equal(approvalResult, "rejected");
    assert.equal(bridgeCalls.length, 1);
    assert.equal(bridgeCalls[0].options.capability, "fs.write");
    assert.deepEqual(bridgeCalls[0].options.scope, {
      paths: ["/etc/astronexus-write-test.txt"],
    });
    assert.match(bridgeCalls[0].options.what, /Write outside the task workspace/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("relative file targets resolve against the execution session's working directory", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let failure;
    let askResult;
    host = createFakeHost({
      waitForAbort: true,
      workingDirectory: { get: () => "/etc" },
      onFollowup: () => {
        void (async () => {
          try {
            askResult = await host.bus.waterfall(
              "tools/pre-execute",
              {
                callId: "read-relative",
                name: "read",
                arguments: { file_path: "passwd" },
                agent: host.created[0].agent,
              },
              async () => ({ kind: "allow" }),
            );
          } catch (error) {
            failure = error;
          } finally {
            controller.abort();
          }
        })();
      },
    });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      { objective: "read a relative system file", cwd: null },
      { signal: controller.signal, settings: settingsFor(tree.root) },
    );

    if (failure !== undefined) throw failure;
    assert.equal(outcome.kind, "cancelled");
    assert.equal(askResult.kind, "ask");
    assert.match(askResult.reason, /\/etc\/passwd/);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("under ask without a bridge, approvals fail closed and a local answerer cannot approve", async () => {
  const tree = makeTempTree();
  try {
    const controller = new AbortController();
    let host;
    let approvalOutcome;
    let finishApproval;
    const approvalFinished = new Promise((resolve) => {
      finishApproval = resolve;
    });
    host = createFakeHost({
      waitForAbort: true,
      onFollowup: () => {
        void host.bus
          .waterfall("approval/request", {
            toolName: "bash",
            callId: "call-10",
            reason: "needs extra permission",
            signal: controller.signal,
          })
          .then((outcome) => {
            approvalOutcome = outcome;
            finishApproval();
          });
      },
    });
    host.bus.on("approval/request", () => Promise.resolve("allowed-once"));
    const executor = createLocalAgentExecutor(host.ctx);
    const execution = executor.execute(
      { objective: "say hello", cwd: null },
      {
        signal: controller.signal,
        settings: settingsFor(tree.root, { approvalPolicy: "ask" }),
      },
    );

    await approvalFinished;
    assert.equal(approvalOutcome, "unavailable");

    controller.abort();
    const outcome = await execution;
    assert.equal(outcome.kind, "cancelled");
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task temporaryKey is applied to the provider credential for the run and cleared afterwards", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_TASK_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore();
    let seenDuringAgent;
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
    });
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent: () => {
          seenDuringAgent = store.stored;
        },
      },
    });
    const outcome = await executor.execute(
      {
        taskId: "task-temp",
        lease: { leaseId: "lease-temp" },
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-temporary-123456", keyId: "key-1", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(seenDuringAgent, "sk-temporary-123456");
    assert.equal(store.stored, undefined);
    assert.deepEqual(
      store.calls.filter((call) => call.op === "set" || call.op === "unset").map((call) => [call.op, call.ref]),
      [["set", ref], ["unset", ref]],
    );
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task temporaryKey stays available while subagent tree work runs and is cleared after the task", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_SUBAGENT_TASK_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore();
    const seenDuringChildWork = [];
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
      // The DSH subagent tool shares the provider credential store with its parent. The parent
      // waits for tree work before the executor clears the key, so this is the window in which a
      // child reads the same temporary credential.
      onChildWork: () => {
        seenDuringChildWork.push(store.stored);
      },
    });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        taskId: "task-temp-subagent",
        objective: "delegate to a child",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-temporary-subagent", keyId: "key-sub", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(host.subagentCalls.length, 1);
    assert.deepEqual(seenDuringChildWork, ["sk-temporary-subagent"]);
    assert.equal(store.stored, undefined);
    assert.deepEqual(
      store.calls.filter((call) => call.op === "set" || call.op === "unset").map((call) => [call.op, call.ref]),
      [["set", ref], ["unset", ref]],
    );
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task temporaryKey does not override a usable local provider credential", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_RESTORE_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore("sk-local-file");
    let seenDuringAgent;
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
    });
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent: () => {
          seenDuringAgent = store.stored;
        },
      },
    });
    const outcome = await executor.execute(
      {
        taskId: "task-restore",
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-temporary-123456", keyId: "key-1", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(seenDuringAgent, "sk-local-file");
    assert.equal(store.stored, "sk-local-file");
    assert.equal(store.calls.some((call) => call.op === "set" || call.op === "unset"), false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a temporaryKey is not applied when the local credential state cannot be checked", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_UNREADABLE_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore("sk-local-file");
    store.describe = async (source) => {
      store.calls.push({ op: "describe", ref: source });
      throw new Error("credential store unavailable");
    };
    let seenDuringAgent;
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
    });
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent: () => {
          seenDuringAgent = store.stored;
        },
      },
    });
    const outcome = await executor.execute(
      {
        taskId: "task-describe-failure",
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-temporary-123456", keyId: "key-1", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root) },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(seenDuringAgent, "sk-local-file");
    assert.equal(store.stored, "sk-local-file");
    assert.equal(store.calls.some((call) => call.op === "set" || call.op === "unset"), false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task temporaryKey is cleared after a failed or cancelled task", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_FAIL_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore();
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
      turnReason: { kind: "error", error: { code: "provider", message: "model failed" } },
    });
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        taskId: "task-fail",
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "task-provider",
        temporaryKey: { apiKey: "sk-temporary-fail", keyId: "key-2", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root, { approvalPolicy: "never" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.equal(store.stored, undefined);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task without temporaryKey falls back to the local provider key without touching credentials", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_LOCAL_PROVIDER_KEY";
  try {
    const store = makeWritableCredentialStore("sk-local-credential");
    let seenDuringAgent;
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: store,
    });
    const executor = createLocalAgentExecutor(host.ctx, {
      hooks: {
        prepareAgent: () => {
          seenDuringAgent = store.stored;
        },
      },
    });
    const outcome = await executor.execute(
      { taskId: "task-local", objective: "say hello", cwd: null, model: "task-model", provider: "task-provider" },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(seenDuringAgent, "sk-local-credential");
    assert.equal(store.stored, "sk-local-credential");
    assert.equal(store.calls.some((call) => call.op === "set" || call.op === "unset"), false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task temporaryKey is ignored when the provider has no apiKeyEnv mapping", async () => {
  const tree = makeTempTree();
  try {
    const store = makeWritableCredentialStore();
    const host = createFakeHost({ credentials: store });
    const executor = createLocalAgentExecutor(host.ctx, { logger: host.logger });
    const outcome = await executor.execute(
      {
        taskId: "task-unknown-provider",
        objective: "say hello",
        cwd: null,
        model: "task-model",
        provider: "unknown-provider",
        temporaryKey: { apiKey: "sk-temporary-123456", keyId: "key-1", expiresAt: Date.now() + 60_000 },
      },
      { settings: settingsFor(tree.root) },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(store.stored, undefined);
    assert.equal(store.calls.some((call) => call.op === "set" || call.op === "unset"), false);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});
