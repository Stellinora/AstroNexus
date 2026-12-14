/**
 * Device subagent provider: one mounted instance per device, so the cloud's own `subagent` tool
 * can delegate to a machine that only dials out.
 *
 * Why a provider and not a delegation tool of our own: DSH already has the delegation seam
 * (`ctx.subagents`) with child ids, completion notices, cancellation through `dispose()`,
 * structured results via `outputSchema`, and per-call `cwd`. A tool of our own would re-implement
 * all of that, in parallel with the harness, and the model would see two different ways to
 * delegate. This provider makes a device look exactly like a `spawn` child from the model's side;
 * the only difference is that the work happens on another machine.
 *
 * The wire underneath stays the one gateways owns (reverse long-poll, task + lease). This plugin
 * is the adapter between the two vocabularies:
 *
 *   subagent activation  →  one queued task
 *   agent_message_chunk  →  the task's events (the device streams them)
 *   stopReason           →  the task's outcome
 *
 * It deliberately does not import DSH: the provider is a plain object registered on the
 * `subagents` service, and everything else arrives through the gateway service.
 *
 * @module @astronexus/dsh-plugin-device-provider
 */
import { DEVICE_PROVIDER } from "@astronexus/dsh-domain/executor/services.ts";

/** Stable Loader identity. */
const name = "astronexus-device-provider";

/** Services this plugin needs: the delegation seam and the queue it delegates through. */
const inject = ["subagents", "astronexusGateway"];

/** How long one activation may take before the provider gives up on the device. */
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * ACP stop reasons mapped to the harness vocabulary, mirroring the shipped ACP provider so the
 * two backends report the same way. Unknown values become `error` rather than inventing one.
 */
const STOP_REASON = {
  end_turn: "completed",
  max_tokens: "max-tokens",
  refusal: "refusal",
  cancelled: "aborted",
};

/**
 * Register one provider instance for one device.
 * @param ctx - plugin context carrying `subagents` and the gateway service.
 * @param config - row configuration: `agentId`, optional `providerName`, `requires`, timeouts.
 */
function apply(ctx, config = {}) {
  const gateway = ctx.astronexusGateway;
  if (!gateway || typeof gateway.tasks?.submit !== "function") {
    throw new Error("device-provider requires the gateway service (astronexusGateway)");
  }
  const agentId = String(config.agentId ?? "");
  if (agentId === "") {
    throw new Error("device-provider needs config.agentId: which device this provider delegates to");
  }
  const providerName = String(config.providerName ?? DEVICE_PROVIDER);
  const requires = Array.isArray(config.requires) ? config.requires.map(String) : [];
  const timeoutMs = Number(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = Number(config.pollMs ?? 200);
  const startedLabel = String(config.label ?? agentId);

  /** One activation: queue a task, wait for its outcome, translate the result. */
  async function start(request) {
    const objective = textOf(request.prompt);
    const task = await gateway.tasks.submit({
      agentId,
      objective,
      requires,
      // The device is a full agent: the directory it should work in comes from the caller
      // (the model passes `cwd`), never from the cloud process's own working directory.
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      origin: "agent",
      deadlineAt: Date.now() + timeoutMs,
    });

    // Fulfil as soon as the task is queued: the seam wants a published run with a *pending*
    // result, and awaiting the answer here would make `start()` block for the whole execution.
    const result = waitFor(task.taskId, request.signal);
    return {
      id: task.taskId,
      result,
      dispose: async () => {
        // There is no down-channel for "stop now" yet: cancelling the task releases the lease,
        // so a late report is refused instead of resurrecting a finished run.
        await gateway.tasks.cancel(task.taskId, "subagent disposed", Date.now()).catch(() => {});
      },
    };
  }

  /** Poll the queue until the task is terminal, the caller aborts, or the deadline passes. */
  async function waitFor(taskId, signal) {
    for (;;) {
      if (signal?.aborted === true) {
        return { output: [], stopReason: "aborted" };
      }
      const task = await gateway.tasks.get(taskId);
      if (task === undefined) {
        return { output: [], stopReason: "error", diagnostic: "task vanished from the queue" };
      }
      if (task.state === "cancelled") return { output: [], stopReason: "aborted" };
      if (task.state === "done") {
        const outcome = task.outcome;
        const text = outcome !== null && outcome.kind === "done" ? outcome.summary : "";
        return {
          output: text === "" ? [] : [{ type: "text", text }],
          ...(outcome !== null && outcome.kind === "done" && outcome.value !== undefined
            ? { structured: outcome.value }
            : {}),
          stopReason: "completed",
        };
      }
      if (task.state === "failed") {
        const diagnostic = task.outcome !== null && task.outcome.kind === "failed" ? task.outcome.error : "";
        return { output: [], stopReason: "error", diagnostic: diagnostic.slice(0, 4096) };
      }
      await sleep(pollMs);
    }
  }

  const provider = {
    name: providerName,
    capabilities: {
      // The cloud cannot enforce a preset or a backstop on a remote machine, and DSH is right to
      // refuse the pretence: an explicit tool filter has to travel in our own payload.
      agentOptions: false,
      agentPreset: false,
      outputSchema: true,
      depthLimit: false,
    },
    // A remote agent starts fresh: no conversation crosses the machine boundary.
    inheritsParentContext: false,
    start,
  };

  ctx.effect(() => ctx.subagents.registerProvider(provider));
  return { label: startedLabel, providerName };
}

/** The prompt is a content-block list; the task objective is one string. */
function textOf(prompt) {
  const blocks = Array.isArray(prompt) ? prompt : [];
  const parts = [];
  for (const block of blocks) {
    if (block !== null && typeof block === "object" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n\n");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { apply, inject, name };
