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
import { createHash } from "node:crypto";

import {
  DEVICE_PROVIDER,
  GATEWAY_SERVICE,
  readGatewayService,
  readMemoryService,
  readDomainService,
  readWorkspaceServiceOptional,
} from "@astronexus/dsh-domain/executor/services.ts";
import {
  deviceRouteCandidates,
  formatOnlineDeviceTools,
  resolveDeviceRoutes,
} from "@astronexus/dsh-domain/executor/device-routes.ts";
import { buildDelegationBrief } from "@astronexus/dsh-domain/executor/delegation-brief.ts";
import {
  parseTaskGrantRef,
  parseWorkspaceTargetRef,
  WORKSPACE_TASK_GRANT_CAPABILITY,
} from "@astronexus/dsh-domain/executor/workspace-target.ts";

/** Stable Loader identity. */
const name = "astronexus-device-provider";

/** Services this plugin needs: the delegation seam and the queue it delegates through. */
const inject = ["subagents", GATEWAY_SERVICE];

/** How long one activation may take before the provider gives up on the device. */
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * How long one activation may wait for an offline target to become routable before it fails.
 * The default is an immediate refusal: a model must not sit in an empty 300s wait when the
 * target is offline. A deployment that explicitly wants a wait sets `offlineWaitMs > 0`.
 */
const DEFAULT_OFFLINE_WAIT_MS = 0;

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
  const gateway = readGatewayService(ctx);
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
  // The cloud's memory service is optional: a profile with no memory still mounts this provider,
  // and then the objective is exactly the model's prompt. `injectMemory: false` is the explicit
  // deployment switch for keeping briefs off while memory is composed.
  const memory = readMemoryService(ctx);
  // Optional: profiles without the workspace plugin keep ignoring the cloud cwd. A delegation
  // that actually carries one of our virtual target references fails closed instead.
  const workspaceService = readWorkspaceServiceOptional(ctx);
  // Optional cloud default model: when a delegation does not name one, the queued task still
  // carries the deployment's selected provider/model so the cloud can issue its key. An explicit
  // per-provider config wins, then the host's agentDefaultModel service.
  const agentDefaultModel = readOptionalService(ctx, "agentDefaultModel");
  const configuredDefaultProvider =
    typeof config.defaultProvider === "string" ? config.defaultProvider.trim() : "";
  const configuredDefaultModel =
    typeof config.defaultModel === "string" ? config.defaultModel.trim() : "";
  const cloudDefaultModel = () => {
    if (configuredDefaultProvider !== "" && configuredDefaultModel !== "") {
      return { provider: configuredDefaultProvider, model: configuredDefaultModel };
    }
    try {
      const selection = agentDefaultModel?.currentSelection?.();
      const provider = typeof selection?.provider === "string" ? selection.provider.trim() : "";
      const model = typeof selection?.model === "string" ? selection.model.trim() : "";
      if (provider !== "" && model !== "") return { provider, model };
    } catch {
      // A broken host default model must not make delegation fail; the task simply omits it.
    }
    return undefined;
  };
  const injectMemory = config.injectMemory !== false;
  const projectId = config.projectId ?? null;
  const offlineWaitMs =
    config.offlineWaitMs === undefined ? DEFAULT_OFFLINE_WAIT_MS : Number(config.offlineWaitMs);
  if (!Number.isFinite(offlineWaitMs) || offlineWaitMs < 0) {
    throw new Error("device-provider config.offlineWaitMs must be a non-negative finite number");
  }
  const startedLabel = String(config.label ?? agentId);
  // D1f extension point only: absent by default, so delegation is unchanged unless a deployment
  // explicitly wires an approval. When present it must answer `true`; false/undefined/throw deny.
  const authorizeDelegation = config.authorizeDelegation;
  if (authorizeDelegation !== undefined && typeof authorizeDelegation !== "function") {
    throw new Error("device-provider config.authorizeDelegation must be a function when set");
  }

  /**
   * Append-only delegation audit, written through the gateway's shared session-ops audit store.
   * Only metadata and a digest of the objective are recorded: prompt text and memory content
   * never enter the audit row. A missing sink (minimal test hosts) or a failed write must not
   * change the delegation outcome.
   */
  const auditSink = gateway.sessionOpsAudit;
  const recordDelegationAudit = (entry) => {
    if (typeof auditSink?.record !== "function") return;
    try {
      auditSink.record(entry);
    } catch {
      // Auditing is best-effort here: the task submission/refusal has already been decided.
    }
  };

  /** One activation: audit the submission or refusal around the queued-task path. */
  async function start(request) {
    const originSessionId = sessionIdOf(request?.parent);
    const createdAt = Date.now();
    let objective = textOf(request?.prompt);
    let taskId = null;
    let workspaceId = null;
    let domainId = null;
    const audit = (outcome, reason = null) => {
      recordDelegationAudit({
        actor: originSessionId ?? "unknown",
        action: "device.delegate",
        sessionId: originSessionId,
        outcome,
        reason,
        at: createdAt,
        detail: {
          agentId,
          device: agentId,
          taskId,
          workspaceId: workspaceId ?? null,
          domainId: domainId ?? null,
          objectiveDigest: createHash("sha256").update(objective, "utf8").digest("hex"),
          objectiveChars: objective.length,
          createdAt,
        },
      });
    };
    try {
      const run = await startTask(
        request,
        (value) => {
          objective = value;
        },
        (value) => {
          workspaceId = value;
        },
        (value) => {
          domainId = value;
        },
      );
      taskId = run.id;
      audit("submitted");
      return run;
    } catch (error) {
      audit(
        "rejected",
        messageOf(error).replace(/\s+/g, " ").trim().slice(0, 300) || "delegation rejected",
      );
      throw error;
    }
  }

  /** One activation: queue a task, wait for its outcome, translate the result. */
  async function startTask(
    request,
    onObjective = () => {},
    onWorkspaceId = () => {},
    onDomainId = () => {},
  ) {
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
    // The task's identity domain follows the origin session's trusted binding. With the domain
    // service composed an unbound or quarantined session fails closed before any grant is
    // consumed or task is queued. Legacy profiles without the service keep their default domain.
    const delegation = resolveDelegationDomain(ctx, originSessionId, config, memory);
    const domainId = delegation.id;
    onDomainId(domainId);
    const binding = resolveDelegationWorkspace(workspaceService, originSessionId);
    const workspaceId = binding.id;
    onWorkspaceId(workspaceId);
    // A workspace target is supplied as a virtual reference in DSH's per-call `cwd` (see
    // @astronexus/dsh-domain/executor/workspace-target). It is a lookup key, never a directory
    // to forward: resolve it through the cloud trust root and, if it is a task grant, ensure the
    // grant belongs to this conversation and that this device advertises grant support. A plain
    // cloud cwd that is not one of our references stays ignored, as before.
    const targetReference = typeof request?.cwd === "string" ? request.cwd : undefined;
    const grantId = parseTaskGrantRef(targetReference);
    const permanentReference = parseWorkspaceTargetRef(targetReference);
    let resolvedTarget;
    if (grantId !== undefined || permanentReference !== undefined) {
      if (workspaceService === undefined || typeof workspaceService.resolveTarget !== "function") {
        throw new Error(
          "device delegation carries a workspace target reference, but the workspace service is not composed; no task was queued",
        );
      }
      const resolution = await workspaceService.resolveTarget(targetReference, { originSessionId });
      if (resolution === null || typeof resolution !== "object" || resolution.ok !== true) {
        const reason = resolution?.reason ?? "unknown workspace target reference";
        throw new Error(`device delegation target was refused: ${reason}; no task was queued`);
      }
      if (resolution.target.device !== agentId) {
        throw new Error(
          `device delegation target belongs to device ${resolution.target.device}, not ${agentId}; no task was queued`,
        );
      }
      if (resolution.target.mode !== "rw") {
        throw new Error(
          `device delegation target ${resolution.target.device}:${resolution.target.path} is read-only; ` +
            "the device cannot enforce mode=ro for a task yet; no task was queued",
        );
      }
      resolvedTarget = resolution;
    }
    // No explicit workspace target (no cwd, or a plain cloud cwd that is not one of our virtual
    // references): fall back to the device's primary writable root from the cloud workspace
    // registry, if there is one. An explicit targetRef above keeps its resolveTarget behaviour,
    // and a device without a primary rw root keeps the device's own default directory.
    if (
      resolvedTarget === undefined &&
      workspaceService !== undefined &&
      typeof workspaceService.primaryRoot === "function"
    ) {
      const primary = await workspaceService.primaryRoot(
        agentId,
        { workspaceId },
      );
      if (
        primary !== null &&
        typeof primary === "object" &&
        primary.device === agentId &&
        primary.mode === "rw"
      ) {
        resolvedTarget = { target: primary };
      }
    }
    // The delegation must resolve within the big workspace bound to the origin session. A
    // task-scoped grant is the one explicit per-task exception; it is still validated by the
    // workspace service and must belong to this conversation.
    if (
      typeof workspaceService.workspaceDefinition !== "function"
    ) {
      throw new Error(
        `device delegation requires the big workspace definition for "${workspaceId}"; no task was queued`,
      );
    }
    const definition = workspaceService.workspaceDefinition(workspaceId);
    if (definition === undefined || definition === null) {
      throw new Error(
        `device delegation requires a readable big workspace definition for "${workspaceId}"; no task was queued`,
      );
    }
    if (resolvedTarget === undefined) {
      throw new Error(
        `device delegation workspace "${workspaceId}" has no target for device ${agentId}; no task was queued`,
      );
    }
    if (resolvedTarget.grant !== undefined) {
      const issuedFor =
        typeof resolvedTarget.grant.issuedForSessionId === "string"
          ? resolvedTarget.grant.issuedForSessionId
          : "";
      if (issuedFor !== originSessionId) {
        throw new Error(
          "device delegation task grant does not belong to the spawning session; no task was queued",
        );
      }
    } else {
      const target = resolvedTarget.target;
      if (
        typeof target.workspaceId === "string"
        && target.workspaceId !== ""
        && target.workspaceId !== workspaceId
      ) {
        throw new Error(
          `device delegation target belongs to workspace "${target.workspaceId}", not the session workspace "${workspaceId}"; no task was queued`,
        );
      }
      const roots = Array.isArray(definition.roots) ? definition.roots : [];
      const inWorkspace = roots.some(
        (root) =>
          root !== null
          && typeof root === "object"
          && root.device === target.device
          && root.path === target.path
          && root.mode === target.mode,
      );
      if (!inWorkspace) {
        throw new Error(
          `device delegation target ${target.device}:${String(target.path)} is outside the roots of big workspace "${workspaceId}"; no task was queued`,
        );
      }
    }
    // A task-scoped grant needs device support beyond its ordinary allowedRoots boundary. The
    // client advertises x-astronexus-task-grant when it can enforce the grant; the device route's
    // allow list must also include that capability, so an unsupported target still fails closed.
    const preflightRequires =
      grantId === undefined || requires.includes(WORKSPACE_TASK_GRANT_CAPABILITY)
        ? requires
        : [...requires, WORKSPACE_TASK_GRANT_CAPABILITY];

    // Preflight before approval and before queueing. If the target is revoked/disabled/lacks a
    // required capability, the model gets a diagnostic plus the tools it can actually call now;
    // no task is enqueued. An offline target is not a dead end: the provider waits on the
    // gateway's directory event subscription (not model polling) until it becomes routable,
    // the wait timeout passes, the caller aborts or the target changes state. Only once the
    // target is routable does the D1f hook run and the one task get submitted. A task that fails
    // or times out after this point is reported as that task's diagnostic and is never replayed
    // on another device.
    const waited = await ensureTargetRoutable(gateway, agentId, preflightRequires, {
      signal: request?.signal,
      offlineWaitMs,
      label: startedLabel,
    });
    const abortedBeforeQueue = () =>
      new Error(
        `device delegation to ${agentId} was aborted before the task was queued; no task was queued`,
      );
    if (request?.signal?.aborted === true) throw abortedBeforeQueue();
    if (authorizeDelegation !== undefined && (await authorizeDelegation(request)) !== true) {
      throw new Error("device delegation was not authorized");
    }
    if (request?.signal?.aborted === true) throw abortedBeforeQueue();
    if (grantId !== undefined) {
      if (
        workspaceService === undefined ||
        typeof workspaceService.consumeTaskGrant !== "function"
      ) {
        throw new Error(
          "device delegation carries a task-scoped grant, but the workspace service cannot consume it; no task was queued",
        );
      }
      const consumed = await workspaceService.consumeTaskGrant(grantId, { originSessionId });
      if (consumed !== true) {
        throw new Error(
          "task-scoped grant could not be consumed for this conversation; it may be expired or already used; no task was queued",
        );
      }
    }
    if (request?.signal?.aborted === true) throw abortedBeforeQueue();
    const prompt = textOf(request.prompt);
    // Bounded memory floor shared with the other delegation path. The helper is optional-service
    // safe: without memory (or with `injectMemory: false`) the objective is the prompt as-is.
    const objective = injectMemory
      ? buildDelegationBrief(memory, prompt, projectId, domainId ?? undefined)
      : prompt;
    onObjective(objective);
    const deadlineAt = Date.now() + timeoutMs;
    // DSH's tool-subagent resolves the model-facing `provider`/`model`/`reasoning_effort`
    // arguments into `agentOptions` on the start request. Only the provider/model labels are
    // meaningful to the target device; absent or blank values leave its own default in place.
    const requestedModel = typeof request?.agentOptions?.model === "string"
      ? request.agentOptions.model.trim()
      : "";
    const requestedProvider = typeof request?.agentOptions?.provider === "string"
      ? request.agentOptions.provider.trim()
      : "";
    const cloudDefault = cloudDefaultModel();
    const taskModel = requestedModel !== "" ? requestedModel : cloudDefault?.model ?? "";
    const taskProvider =
      requestedProvider !== ""
        ? requestedProvider
        : cloudDefault?.provider ?? "";
    const task = await gateway.tasks.submit({
      agentId,
      objective,
      requires,
      originSessionId,
      ...(domainId === null ? {} : { domainId }),
      workspaceId,
      ...(taskModel === "" ? {} : { model: taskModel }),
      ...(taskProvider === "" ? {} : { provider: taskProvider }),
      ...(resolvedTarget === undefined
        ? {}
        : {
            // The resolved device-side directory comes from the cloud workspace/grant. It is not
            // the spawning session's cloud cwd; the device validates the target and its realpath.
            cwd: resolvedTarget.target.path,
            workspaceTarget: resolvedTarget.target,
            ...(resolvedTarget.grant === undefined ? {} : { taskGrant: resolvedTarget.grant }),
          }),
      // 0.3 resolves `cwd` to an absolute cloud-side directory. The device must use its own
      // default/configured directory instead; forwarding this would leak the cloud filesystem.
      origin: "agent",
      deadlineAt,
    });

    // Cancellation is one idempotent task cancel: caller abort and dispose both route through it,
    // so a lease is released exactly once and a late device report cannot resurrect the task.
    let cancelPromise = null;
    const cancelTask = (reason) => {
      if (cancelPromise === null) {
        cancelPromise = Promise.resolve()
          .then(() => gateway.tasks.cancel(task.taskId, reason, Date.now()))
          .catch(() => undefined);
      }
      return cancelPromise;
    };
    const disposal = new AbortController();
    // Fulfil as soon as the task is queued: the seam wants a published run with a *pending*
    // result, and awaiting the answer here would make `start()` block for the whole execution.
    // Completion notification is owned by DSH's native subagent manager: it observes `result`
    // and reports the settled child to the spawning session. This provider only resolves the
    // result; it never writes a worker transcript into the cloud session and creates no local
    // continuable child (`continuable` is deliberately absent).
    const result = waitFor(task.taskId, {
      signal: request.signal,
      disposalSignal: disposal.signal,
      deadlineAt,
      cancel: () => cancelTask("delegation was aborted before the task finished"),
    });
    return {
      id: task.taskId,
      result,
      dispose: async () => {
        // There is no down-channel for "stop now" yet: cancelling the task releases the lease,
        // so a late report is refused instead of resurrecting a finished run.
        const cancellation = cancelTask("subagent disposed");
        disposal.abort();
        await cancellation;
      },
    };
  }

  /**
   * Poll the queue until the task is terminal, the caller aborts/disposes, or the deadline passes.
   * Abort and dispose first cancel the task and wait for the cancel to commit; only then does the
   * result settle as aborted, so a caller can never observe a result after it asked to stop.
   */
  async function waitFor(taskId, { signal, disposalSignal, deadlineAt, cancel }) {
    const combined = combineAbortSignals([signal, disposalSignal]);
    const stop = combined.signal;
    try {
      for (;;) {
        if (stop.aborted) {
          await cancel().catch(() => {});
          return { output: [], stopReason: "aborted" };
        }
        const task = await gateway.tasks.get(taskId);
        if (stop.aborted) {
          await cancel().catch(() => {});
          return { output: [], stopReason: "aborted" };
        }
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
          const state = task.state;
          return {
            output: [],
            stopReason: "error",
            diagnostic:
              `device delegation timed out: task ${taskId} is still ${state} (state=${state}); ` +
              "it was not replayed on another device; check the task board or cancel it",
            structured: { taskId, state, timedOut: true },
          };
        }
        await sleep(pollMs, stop);
      }
    } finally {
      combined.dispose();
    }
  }

  const provider = {
    name: providerName,
    capabilities: {
      // Only provider/model route labels travel to the device via the task payload; the cloud
      // cannot enforce a preset or backstop on a remote machine, so those capabilities stay false.
      agentOptions: true,
      // A device task may carry a cloud workspace targetRef as its cwd; the provider resolves
      // that virtual reference and the device re-validates the resulting path.
      cwd: true,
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

/**
 * Preflight one target against the resolved route directory. No I/O happens here: callers read
 * the directory and re-run this after every change event, so the same rules decide the initial
 * attempt and the resumed one.
 *
 * Order matters: identity and route problems are permanent; a missing capability is not fixed by
 * waiting, so it is reported before the transient offline state instead of making the model wait
 * until the timeout for an answer that was already known. Only "the device is offline" becomes a
 * wait.
 */
function evaluateTarget(routes, agentId, requires) {
  const target = routes.find((route) => route.agentId === agentId);
  if (target === undefined) return { kind: "failure", code: "unknown" };
  if (target.status !== "active") return { kind: "failure", code: "revoked" };
  if (!target.enabled) {
    return {
      kind: "failure",
      code: target.enablement === "disabled" ? "disabled" : "unconfigured",
    };
  }
  const missing = requires.filter((capability) => !target.effective.includes(capability));
  if (missing.length > 0) return { kind: "failure", code: "capability", missing };
  if (!target.online) return { kind: "offline", code: "offline" };
  return { kind: "ok" };
}

/** The C8 diagnostic for one preflight failure, plus the tools the model can call right now. */
function describeFailure(agentId, decision, routes, requires, label = agentId) {
  let base;
  switch (decision.code) {
    case "unknown":
      base = `device ${agentId} is not in the device directory`;
      break;
    case "revoked":
      base = `device ${agentId} is revoked and cannot receive delegations`;
      break;
    case "disabled":
      base = `device ${agentId} has its delegation route disabled`;
      break;
    case "unconfigured":
      base = `device ${agentId} is not configured for delegation (route not enabled)`;
      break;
    case "capability":
      base = `device ${agentId} lacks required capabilities: ${decision.missing.join(", ")}`;
      break;
    case "offline":
      base = `device ${label} is offline; not queued`;
      break;
    default:
      base = `device ${agentId} cannot receive delegations`;
      break;
  }
  const hint =
    decision.code === "offline"
      ? "; check the device panel or device list for its online status"
      : "";
  return `${base}; currently selectable online device tools: ${formatOnlineDeviceTools(routes, requires)}${hint}`;
}

async function readRoutesOrThrow(gateway) {
  try {
    return await readDeviceRoutes(gateway);
  } catch (error) {
    throw new Error(`device route preflight failed: ${messageOf(error)}`);
  }
}

/**
 * Preflight, and when the only blocker is an offline target, wait on the gateway directory's
 * change subscription until it becomes routable. Returns true only when this activation waited,
 * so the caller can do a final abort check immediately before queueing.
 */
async function ensureTargetRoutable(gateway, agentId, requires, { signal, offlineWaitMs, label }) {
  const routes = await readRoutesOrThrow(gateway);
  if (routes === undefined) return false;
  const decision = evaluateTarget(routes, agentId, requires);
  if (decision.kind === "ok") return false;
  if (decision.kind !== "offline") {
    throw new Error(describeFailure(agentId, decision, routes, requires, label));
  }
  const immediate = describeFailure(agentId, decision, routes, requires, label);
  const directory = gateway?.devices;
  const canWatch = directory !== null && typeof directory === "object" &&
    typeof directory.watch === "function";
  // Minimal hosts without a directory watcher keep the C8 immediate refusal; `offlineWaitMs: 0`
  // is the explicit deployment switch back to it.
  if (offlineWaitMs <= 0 || !canWatch) throw new Error(immediate);
  await waitForTargetRoutable(gateway, agentId, requires, { signal, offlineWaitMs, label });
  return true;
}

/**
 * Wait for one offline target without polling. The gateway's directory subscription fires when
 * the target's online/capability/route state changes; each event re-runs the same preflight. The
 * promise settles exactly once and every exit path (became online, hard preflight failure,
 * timeout, abort, gateway shutdown) disposes the subscription first. A late event cannot run
 * after `settled`, and no task is submitted from this function.
 */
function waitForTargetRoutable(gateway, agentId, requires, { signal, offlineWaitMs, label }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let dispose = null;
    const cleanup = () => {
      if (typeof dispose === "function") {
        try {
          dispose();
        } catch {
          // A watcher that cannot remove itself must not mask the real outcome.
        }
        dispose = null;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
    };
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      settle(value);
    };
    const fail = (message) => finish(reject, new Error(message));
    const abortMessage = () =>
      `device delegation to ${agentId} was aborted while waiting for it to come online; no task was queued`;
    const onAbort = () => fail(abortMessage());
    const check = async () => {
      if (settled) return;
      let routes;
      try {
        routes = await readDeviceRoutes(gateway);
      } catch (error) {
        fail(
          `device route preflight failed while waiting for device ${agentId} to come online: ` +
            `${messageOf(error)}; no task was queued`,
        );
        return;
      }
      if (settled) return;
      if (routes === undefined) {
        fail(
          `device directory became unavailable while waiting for device ${agentId} to come online; ` +
            "no task was queued",
        );
        return;
      }
      const decision = evaluateTarget(routes, agentId, requires);
      if (decision.kind === "ok") {
        if (signal?.aborted === true) {
          fail(abortMessage());
          return;
        }
        finish(resolve, undefined);
        return;
      }
      if (decision.kind === "offline") return;
      fail(
        `device delegation to ${agentId} cannot continue while waiting for it to come online: ` +
          `${describeFailure(agentId, decision, routes, requires, label)}; no task was queued`,
      );
    };
    const onChange = (change) => {
      if (settled) return;
      if (change?.reason === "shutdown") {
        fail(
          `gateway shut down while device delegation to ${agentId} was waiting for it to come online; ` +
            "no task was queued",
        );
        return;
      }
      void check();
    };
    if (signal?.aborted === true) {
      fail(abortMessage());
      return;
    }
    try {
      const unsubscribe = gateway.devices.watch(agentId, onChange);
      dispose = typeof unsubscribe === "function" ? unsubscribe : null;
    } catch (error) {
      fail(
        `device delegation to ${agentId} could not subscribe to device online events: ` +
          `${messageOf(error)}; no task was queued`,
      );
      return;
    }
    // Close the gap between the initial preflight and subscribing: the device may have come
    // online (or been disabled) before this listener existed.
    void check();
    timer = setTimeout(() => {
      const waitedSeconds = Math.round(offlineWaitMs / 100) / 10;
      fail(
        `device ${label} did not come online within ${offlineWaitMs}ms while waiting to delegate; ` +
          `no task was queued (waited ${waitedSeconds}s); ` +
          "check the device panel or device list for its online status",
      );
    }, offlineWaitMs);
    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (signal?.aborted === true) onAbort();
  });
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Resolve the trusted identity domain for one delegation.
 *
 * @returns `{ id, domain }`: the bound real domain id and its configured definition. `id` is
 *   null when no domain service is composed and no explicit default was configured (the task
 *   store then applies its own default); `domain` is undefined in that legacy composition.
 * @throws when the domain service is composed but the origin session has no trusted binding or
 *   is quarantined, or when the bound domain cannot be read. A delegation must never silently
 *   cross into the default domain or delegate an invalid domain.
 */
function resolveDelegationDomain(ctx, sessionId, config, memory) {
  const service = readDomainService(ctx);
  if (service !== undefined) {
    let binding;
    try {
      binding =
        typeof service.sessionDomain === "function"
          ? service.sessionDomain(sessionId)
          : undefined;
    } catch {
      binding = undefined;
    }
    const id =
      binding && typeof binding.domainId === "string" ? binding.domainId.trim() : "";
    if (id === "" || id === "quarantine") {
      throw new Error(
        "device delegation requires a trusted identity domain for the spawning session; no task was queued",
      );
    }
    // A binding whose configured domain cannot be read must not be delegated as if it were valid.
    if (typeof service.getDomain !== "function") {
      throw new Error(
        "device delegation requires the identity-domain service to resolve the domain definition; no task was queued",
      );
    }
    let domain;
    try {
      domain = service.getDomain(id);
    } catch {
      domain = undefined;
    }
    if (domain === undefined || domain === null) {
      throw new Error(
        `device delegation requires a configured identity domain for the spawning session (${id}); no task was queued`,
      );
    }
    return { id, domain };
  }
  // A composition with the identity service but without the domain handle still carries the
  // trusted binding on the immutable snapshot. Null/quarantine fails closed like above, and
  // without the domain handle the bound domain cannot be validated, so delegation fails closed.
  const identity = readOptionalService(ctx, "astronexusIdentity");
  if (identity !== undefined) {
    let snapshot;
    try {
      snapshot =
        typeof identity.get === "function" ? identity.get({ id: sessionId }) : undefined;
    } catch {
      snapshot = undefined;
    }
    const id =
      snapshot && typeof snapshot.domainId === "string" ? snapshot.domainId.trim() : "";
    if (id === "" || id === "quarantine") {
      throw new Error(
        "device delegation requires a trusted identity domain for the spawning session; no task was queued",
      );
    }
    throw new Error(
      "device delegation requires the identity-domain service to validate the domain; no task was queued",
    );
  }
  const configured = [config.defaultDomainId, config.domainId]
    .filter((value) => typeof value === "string" && value.trim() !== "")
    .map((value) => value.trim())[0];
  if (configured !== undefined) return { id: configured, domain: undefined };
  const memoryDefault =
    memory && typeof memory.defaultDomainId === "string"
      ? memory.defaultDomainId.trim()
      : "";
  if (memoryDefault !== "" && memoryDefault !== "default") {
    return { id: memoryDefault, domain: undefined };
  }
  return { id: null, domain: undefined };
}

/**
 * Resolve the immutable big-workspace binding for one delegation. The workspace service is a
 * hard dependency: a missing service/method, or a missing, quarantined, or unreadable binding,
 * fails closed instead of allowing an unconstrained device task.
 */
function resolveDelegationWorkspace(workspaceService, sessionId) {
  if (
    workspaceService === undefined
    || workspaceService === null
    || typeof workspaceService.sessionWorkspace !== "function"
  ) {
    throw new Error(
      "device delegation requires the big-workspace service for the spawning session; no task was queued",
    );
  }
  let binding;
  try {
    binding = workspaceService.sessionWorkspace(sessionId);
  } catch {
    binding = undefined;
  }
  const id =
    binding && typeof binding.workspaceId === "string" ? binding.workspaceId.trim() : "";
  if (id === "" || id === "quarantine") {
    throw new Error(
      "device delegation requires a trusted big workspace for the spawning session; no task was queued",
    );
  }
  return { id };
}

/** Read a host service without declaring it as a hard dependency. */
function readOptionalService(ctx, service) {
  try {
    if (typeof ctx.get === "function") {
      const viaGetter = ctx.get(service);
      if (viaGetter !== undefined && viaGetter !== null) return viaGetter;
    }
    return ctx[service];
  } catch {
    return undefined;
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

/**
 * Combine cancellation sources into one signal and remove every listener when the run settles.
 * A disposed/aborted no longer needs a poll timer to fire before the loop notices.
 */
function combineAbortSignals(signals) {
  const controller = new AbortController();
  const cleanups = [];
  for (const signal of signals) {
    if (!signal || typeof signal.addEventListener !== "function") continue;
    if (signal.aborted) {
      controller.abort();
      break;
    }
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => signal.removeEventListener("abort", onAbort));
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

/** Wait one poll interval, or wake immediately when the run is aborted/disposed. */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export { apply, inject, name };
