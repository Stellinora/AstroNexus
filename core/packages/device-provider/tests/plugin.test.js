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

test("start queues one task with the prompt and the caller's cwd", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({
    prompt: PROMPT,
    cwd: "/srv/acme-api",
    signal: new AbortController().signal,
  });
  assert.equal(gw.submitted.length, 1);
  const [input] = gw.submitted;
  assert.equal(input.agentId, "wsl");
  assert.equal(input.objective, "把 README 里的端口改成 3080");
  // The directory is the executor's, not the cloud process's.
  assert.equal(input.cwd, "/srv/acme-api");
  assert.ok(run.id);

  const result = await run.result;
  assert.equal(result.stopReason, "completed");
  assert.deepEqual(result.output, [{ type: "text", text: "改好了" }]);
  assert.deepEqual(result.structured, { changed: 1 });
});

test("no cwd means the device's own default, not the cloud's directory", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({ prompt: PROMPT, signal: new AbortController().signal });
  await run.result;
  assert.equal("cwd" in gw.submitted[0], false);
});

test("a failed task becomes a diagnostic, not a thrown error", async () => {
  const { registered } = boot({
    gw: gateway({ outcome: { kind: "failed", error: "denied: /etc 不在白名单", retryable: false } }),
  });
  const run = await registered[0].start({ prompt: PROMPT, signal: new AbortController().signal });
  const result = await run.result;
  assert.equal(result.stopReason, "error");
  assert.deepEqual(result.output, []);
  assert.match(result.diagnostic, /denied/);
});

test("dispose cancels the queued task instead of abandoning it", async () => {
  const { registered, gw } = boot();
  const run = await registered[0].start({ prompt: PROMPT, signal: new AbortController().signal });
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
  const run = await registered[0].start({ prompt: PROMPT, signal: controller.signal });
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
