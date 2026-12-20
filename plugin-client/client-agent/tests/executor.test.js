import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createLocalAgentExecutor, resolveExecutionCwd } from "../lib/local-agent-executor.js";

function createEventBus() {
  const listeners = new Map();
  return {
    on(event, listener) {
      let set = listeners.get(event);
      if (set === undefined) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(event);
      };
    },
    emit(event, ...args) {
      const set = listeners.get(event);
      if (set === undefined) return;
      for (const listener of [...set]) listener(...args);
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
        ctx: { on: (event, listener) => bus.on(event, listener) },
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

  const loggerMessages = [];
  const logger = {
    info: (...args) => loggerMessages.push(args.join(" ")),
    warn: (...args) => loggerMessages.push(args.join(" ")),
    error: (...args) => loggerMessages.push(args.join(" ")),
    debug: (...args) => loggerMessages.push(args.join(" ")),
  };

  return {
    ctx: { get: (name) => services[name], logger },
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

    assert.deepEqual(outcome, { kind: "done", summary: "fake answer" });
    assert.equal(host.created.length, 1);
    const entry = host.created[0];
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

test("still validates a cloud workspace target path against this device's allowedRoots", async () => {
  const tree = makeTempTree();
  try {
    const host = createFakeHost();
    const executor = createLocalAgentExecutor(host.ctx);
    // The cloud may attach target metadata, but the device's own roots are the boundary: a path
    // outside them is refused before any Agent/session is created.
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
    assert.equal(outcome.kind, "failed");
    assert.equal(outcome.retryable, false);
    assert.match(outcome.error, /outside this host's allowedRoots/);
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
    assert.deepEqual(outcome, { kind: "done", summary: "fake answer" });
    assert.ok(host.loggerMessages.some((line) => line.includes("could not flush")));
  } finally {
    rmSync(tree.temp, { recursive: true, force: true });
  }
});
