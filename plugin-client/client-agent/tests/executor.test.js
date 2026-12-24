import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createLocalAgentExecutor, resolveExecutionCwd } from "../lib/local-agent-executor.js";
import { createTemporaryKeyRegistry } from "../lib/temporary-keys.js";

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
  const services = {
    agents,
    sessions,
    agentDefaultModel,
    agentPresets,
    subagents,
    approval,
  };
  if (options.agents === false) services.agents = undefined;
  if (options.approval === false) services.approval = undefined;
  if (options.credentials !== undefined) services.credentials = options.credentials;
  if (options.configEditor !== undefined) services.configEditor = options.configEditor;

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

test("rejects a read-only cloud workspace target on this device", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "write in a read-only target",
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
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /read-only cloud workspace targets/);
    assert.equal(host.created.length, 0);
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

test("rejects a read-only task grant on this device", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    const outcome = await executor.execute(
      {
        objective: "use a read-only grant",
        cwd: tree.outside,
        taskGrant: taskGrantFor(tree, { mode: "ro" }),
      },
      { settings: settingsFor(tree.root, { allowedRoots: [], workingDirectory: "" }) },
    );
    assert.equal(outcome.kind, "failed");
    assert.match(outcome.error, /read-only cloud task grants/);
    assert.equal(host.created.length, 0);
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

test("a task with model/provider registers a temporary key for its session and clears it afterwards", async () => {
  const tree = makeTempTree();
  try {
    const registry = createTemporaryKeyRegistry();
    const fetched = [];
    let seenDuringAgent;
    let seenSessionId;
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx, {
      temporaryKeys: registry,
      hooks: {
        prepareAgent: ({ agent }) => {
          seenSessionId = agent.id;
          seenDuringAgent = registry.resolveForSession(agent.id, "task-provider");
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
      },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async (input) => {
          fetched.push(input);
          return { apiKey: "sk-temporary-123456", keyId: "key-1", expiresAt: Date.now() + 60_000 };
        },
      },
    );

    assert.equal(outcome.kind, "done");
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0].taskId, "task-temp");
    assert.equal(fetched[0].provider, "task-provider");
    assert.equal(fetched[0].model, "task-model");
    assert.equal(seenDuringAgent?.apiKey, "sk-temporary-123456");
    assert.equal(registry.resolveForSession(seenSessionId, "task-provider"), undefined);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task with a local provider env key does not request a temporary key", async () => {
  const tree = makeTempTree();
  const envName = "ASTRO_TEST_LOCAL_PROVIDER_KEY";
  const previous = process.env[envName];
  process.env[envName] = "sk-local-env";
  try {
    const registry = createTemporaryKeyRegistry();
    let calls = 0;
    const host = createFakeHost({ configEditor: makePiAiConfigEditor("task-provider", envName) });
    const executor = createLocalAgentExecutor(host.ctx, { temporaryKeys: registry });
    const outcome = await executor.execute(
      { taskId: "task-local-env", objective: "say hello", cwd: null, model: "task-model", provider: "task-provider" },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async () => {
          calls += 1;
          return { apiKey: "sk-should-not-be-used" };
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(calls, 0);
  } finally {
    if (previous === undefined) delete process.env[envName];
    else process.env[envName] = previous;
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task with a local provider key in credentials does not request a temporary key", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_CREDENTIAL_PROVIDER_KEY";
  const resolvedRefs = [];
  try {
    const registry = createTemporaryKeyRegistry();
    let calls = 0;
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: {
        async resolve(key) {
          resolvedRefs.push(key);
          return key === ref ? { value: "sk-local-credential" } : undefined;
        },
      },
    });
    const executor = createLocalAgentExecutor(host.ctx, { temporaryKeys: registry });
    const outcome = await executor.execute(
      { taskId: "task-local-credential", objective: "say hello", cwd: null, model: "task-model", provider: "task-provider" },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async () => {
          calls += 1;
          return { apiKey: "sk-should-not-be-used" };
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(calls, 0);
    assert.deepEqual(resolvedRefs, [ref]);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task without a local key for a configured provider requests a temporary key", async () => {
  const tree = makeTempTree();
  const ref = "ASTRO_TEST_MISSING_PROVIDER_KEY";
  const previous = process.env[ref];
  delete process.env[ref];
  try {
    const registry = createTemporaryKeyRegistry();
    const fetched = [];
    const host = createFakeHost({
      configEditor: makePiAiConfigEditor("task-provider", ref),
      credentials: { async resolve() { return undefined; } },
    });
    const executor = createLocalAgentExecutor(host.ctx, { temporaryKeys: registry });
    const outcome = await executor.execute(
      { taskId: "task-missing-key", objective: "say hello", cwd: null, model: "task-model", provider: "task-provider" },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async (input) => {
          fetched.push(input);
          return { apiKey: "sk-temporary-123456" };
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0].provider, "task-provider");
  } finally {
    if (previous !== undefined) process.env[ref] = previous;
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task for an unknown provider requests a temporary key", async () => {
  const tree = makeTempTree();
  try {
    const registry = createTemporaryKeyRegistry();
    let calls = 0;
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx, { temporaryKeys: registry });
    const outcome = await executor.execute(
      { taskId: "task-unknown-provider", objective: "say hello", cwd: null, model: "task-model", provider: "unknown-provider" },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async () => {
          calls += 1;
          return { apiKey: "sk-temporary-123456" };
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(calls, 1);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a task without model/provider never requests a temporary key", async () => {
  const tree = makeTempTree();
  try {
    const registry = createTemporaryKeyRegistry();
    let calls = 0;
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx, { temporaryKeys: registry });
    const outcome = await executor.execute(
      { taskId: "task-plain", objective: "say hello", cwd: null },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async () => {
          calls += 1;
          return { apiKey: "sk-should-not-be-used" };
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(calls, 0);
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("a rejected temporary key falls back to the local key", async () => {
  const tree = makeTempTree();
  try {
    const registry = createTemporaryKeyRegistry();
    let rejected = 0;
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx, {
      temporaryKeys: registry,
      logger: host.logger,
    });
    const outcome = await executor.execute(
      { taskId: "task-fallback", objective: "say hello", cwd: null, model: "m", provider: "p" },
      {
        settings: settingsFor(tree.root),
        fetchTemporaryKey: async () => {
          rejected += 1;
          throw new Error("temporary-key denied: task-not-owned");
        },
      },
    );
    assert.equal(outcome.kind, "done");
    assert.equal(rejected, 1);
    assert.ok(host.loggerMessages.some((line) => line.includes("falling back to the local key")));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});

test("temporary key registry expires entries and enforces the provider", () => {
  let now = 1000;
  const registry = createTemporaryKeyRegistry({ now: () => now });
  const remove = registry.register("session-1", {
    apiKey: "sk-temp",
    provider: "opencode-go",
    expiresAt: 2000,
  });
  assert.equal(registry.resolveForSession("session-1", "opencode-go")?.apiKey, "sk-temp");
  assert.equal(registry.resolveForSession("session-1", "other-provider"), undefined);
  now = 2000;
  assert.equal(registry.resolveForSession("session-1", "opencode-go"), undefined);
  remove();
});
