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
import {
  deviceRouteCandidates,
  formatOnlineDeviceTools,
  resolveDeviceRoutes,
} from "@astronexus/dsh-domain/executor/device-routes.ts";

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
  // D1f extension point only: absent by default, so delegation is unchanged unless a deployment
  // explicitly wires an approval. When present it must answer `true`; false/undefined/throw deny.
  const authorizeDelegation = config.authorizeDelegation;
  if (authorizeDelegation !== undefined && typeof authorizeDelegation !== "function") {
    throw new Error("device-provider config.authorizeDelegation must be a function when set");
  }

  /** One activation: queue a task, wait for its outcome, translate the result. */
  async function start(request) {
    const objective = textOf(request.prompt);
    // The spawning cloud session, per DSH 0.3 `ResolvedSubagentStartRequest.parent.id`. The
    // device cannot report this itself: permissions are scoped to the cloud session that owns
    // the delegation. DSH always supplies a parent, so a request without one is refused rather
    // than queued as an unattributable, permission-less task.
    const originSessionId = sessionIdOf(request?.parent);
    if (originSessionId === null) {
      throw new Error(
        "device-provider requires request.parent.id: the spawning cloud session owns the delegation",
      );
    }
    // Preflight before approval and before queueing. If the target is revoked/offline/lacks a
    // required capability, the model gets a diagnostic plus the tools it can actually call now;
    // no task is enqueued. A task that fails or times out after this point is reported as that
    // task's diagnostic and is never replayed on another device.
    await precheckDevice(gateway, agentId, requires);
    if (authorizeDelegation !== undefined && (await authorizeDelegation(request)) !== true) {
      throw new Error("device delegation was not authorized");
    }
    const deadlineAt = Date.now() + timeoutMs;
    const task = await gateway.tasks.submit({
      agentId,
      objective,
      requires,
      originSessionId,
      // 0.3 resolves `cwd` to an absolute cloud-side directory. The device must use its own
      // default/configured directory instead; forwarding this would leak the cloud filesystem.
      origin: "agent",
      deadlineAt,
    });

    // Fulfil as soon as the task is queued: the seam wants a published run with a *pending*
    // result, and awaiting the answer here would make `start()` block for the whole execution.
    const result = waitFor(task.taskId, request.signal, deadlineAt);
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
  async function waitFor(taskId, signal, deadlineAt) {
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
      // The gateway owns the task deadline too, but a queue that never reaps must not leave this
      // activation polling forever. Give up locally with a diagnostic; never queue the same work
      // on another device behind the caller's back.
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
        return {
          output: [],
          stopReason: "error",
          diagnostic:
            "device delegation timed out while the queued task was still active; " +
            "it was not replayed on another device",
        };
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

/**
 * Read routes from the gateway's read-only device directory, when this gateway provides one.
 * Older/minimal hosts (and unit-test stand-ins) may omit it: in that case preflight is skipped
 * rather than inventing a second source of truth. A present-but-broken mapping fails closed.
 */
async function readDeviceRoutes(gateway) {
  const directory = gateway?.devices;
  if (!directory || typeof directory !== "object") return undefined;
  if (typeof directory.routes === "function") return await directory.routes();
  if (typeof directory.list === "function") {
    const entries = await directory.list();
    const online = new Map(entries.map((entry) => [entry.agentId, entry.online === true]));
    return resolveDeviceRoutes(
      deviceRouteCandidates(entries, [], {
        online: (agentId) => online.get(agentId) === true,
      }),
    );
  }
  return undefined;
}

async function precheckDevice(gateway, agentId, requires) {
  let routes;
  try {
    routes = await readDeviceRoutes(gateway);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`device route preflight failed: ${message}`);
  }
  if (routes === undefined) return;
  const target = routes.find((route) => route.agentId === agentId);
  const available = () => formatOnlineDeviceTools(routes, requires);
  if (target === undefined) {
    throw new Error(
      `device ${agentId} is not in the device directory; currently selectable online device tools: ${available()}`,
    );
  }
  if (target.status !== "active") {
    throw new Error(
      `device ${agentId} is revoked and cannot receive delegations; currently selectable online device tools: ${available()}`,
    );
  }
  if (!target.enabled) {
    const detail =
      target.enablement === "disabled"
        ? "has its delegation route disabled"
        : "is not configured for delegation (route not enabled)";
    throw new Error(
      `device ${agentId} ${detail}; currently selectable online device tools: ${available()}`,
    );
  }
  if (!target.online) {
    throw new Error(
      `device ${agentId} is offline; currently selectable online device tools: ${available()}`,
    );
  }
  const missing = requires.filter((capability) => !target.effective.includes(capability));
  if (missing.length > 0) {
    throw new Error(
      `device ${agentId} lacks required capabilities: ${missing.join(", ")}; currently selectable online device tools: ${available()}`,
    );
  }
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

/** The cloud session that spawned this delegation; DSH's `Agent.id` is a SessionId. */
function sessionIdOf(parent) {
  const id = parent?.id;
  return typeof id === "string" && id.trim() !== "" ? id : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { apply, inject, name };
