/**
 * The permission plugin: the device-facing request channel and the human owner API.
 *
 * The cloud model has no permission tools. A device-side agent asks for extra permission through
 * its authenticated executor route; a logged-in owner records the decision through the owner
 * route; the device retrieves/claims the decision through the same executor route.
 *
 * Security boundaries:
 *
 *   - device methods use only the token-authenticated `agentId` supplied by the gateway; task,
 *     lease and origin session come from the task store, never from the body;
 *   - an origin session that is archived or no longer stored is rejected at creation/claim time
 *     when the 0.3 session services are composed;
 *   - the owner API requires `peer.principal.kind === "owner"` and registers with the web
 *     server's default required auth;
 *   - the only model tool is the read-only `permission_usage_list`; no request/answer/list
 *     mutation tool is registered anywhere in this plugin, and the usage tool is scoped to the
 *     calling session and its trusted identity domain (never all-domain owner data).
 *
 * @module @astronexus/dsh-plugin-permission
 */
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";
import {
  normalizeIntent,
  REQUEST_HISTORY_DEFAULTS,
  SqlitePermissionStore,
} from "@astronexus/dsh-domain/permission/store.ts";
import {
  GATEWAY_SERVICE,
  PERMISSION_SERVICE,
  readDomainService,
  WORKSPACE_SERVICE,
} from "@astronexus/dsh-domain/executor/services.ts";
import {
  isAbsoluteWorkspacePath,
  workspacePathWithin,
} from "@astronexus/dsh-domain/identity/workspace-roots.ts";
import { validateOutsideRequest } from "@astronexus/dsh-domain/permission/file-policy.ts";
import { DEFAULT_DOMAIN_ID, QUARANTINE_DOMAIN_ID, normalizeDomainId } from "@astronexus/dsh-domain/scope.ts";

import { HttpError, readJson, sendJson, splitRoute } from "./http.js";

/** Stable Loader identity. */
const name = "astronexus-permission";

/** `tools` is required for the read-only usage tool; gateway, webServer and 0.3 services are optional. */
const inject = ["tools"];

const OWNER_PATH = "/_astronexus/permissions";
const OWNER_ACTOR = "owner";
const TEXT_BLOCK = "text";
const GRANT_KINDS = new Set(["permanent", "single", "paragraph", "task"]);

function renderText(value) {
  return [{ type: TEXT_BLOCK, text: JSON.stringify(value, null, 2) }];
}

// DSH 0.3 services used to verify that an origin cloud conversation still exists and is usable.
// They are optional reads: minimal hosts and worker profiles do not compose them.
const SESSIONS_SERVICE = "sessions";
const SESSION_PERSISTENCE_SERVICE = "sessionPersistence";
const WORKSPACE_REGISTRY_SERVICE = "workspaceRegistry";

const DEVICE_METHODS = [
  "permission.authorize",
  "permission.wait",
  "permission.context",
  "permission.end",
  "permission.cancel",
];

/**
 * @param ctx - plugin context.
 * @param config - `{ dbPath?, requestTtlMs?, singleMaxAgeMs?, waitPollMs?, waitDefaultMs?,
 *   waitMaxMs?, maxBodyBytes?, now?, debug? }`.
 */
function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = config.dbPath || join(home, "memory", "memory.db");
  const clock = typeof config.now === "function" ? config.now : () => Date.now();
  const debug = config.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-permission]", ...args);
  };
  const waitPollMs = positiveNumber(config.waitPollMs, 250);
  const waitMaxMs = positiveNumber(config.waitMaxMs, 60_000);
  const waitDefaultMs = Math.min(positiveNumber(config.waitDefaultMs, 20_000), waitMaxMs);
  const maxBodyBytes = positiveNumber(config.maxBodyBytes, MAX_BODY_BYTES);
  const streamPollMs = positiveNumber(config.streamPollMs, 1000);
  const streamHeartbeatMs = positiveNumber(config.streamHeartbeatMs, 15_000);

  const initialDefaultDomainId = normalizeDomainId(
    config.defaultDomainId ?? config.domainId,
    readDomainService(ctx)?.defaultDomainId ?? DEFAULT_DOMAIN_ID,
  );
  const currentDefaultDomainId = () => {
    const service = readDomainService(ctx);
    const candidate =
      service && typeof service.defaultDomainId === "string"
        ? service.defaultDomainId.trim()
        : "";
    return candidate !== "" ? candidate : initialDefaultDomainId;
  };
  const resolveTaskDomain = (active) => {
    const task = active && active.task ? active.task : undefined;
    const explicit =
      task && typeof task.domainId === "string" && task.domainId.trim() !== ""
        ? task.domainId.trim()
        : undefined;
    if (explicit !== undefined) return explicit;
    const service = readDomainService(ctx);
    if (service !== undefined) {
      let binding;
      try {
        binding =
          typeof service.sessionDomain === "function"
            ? service.sessionDomain(active.sessionId)
            : undefined;
      } catch {
        binding = undefined;
      }
      const id =
        binding && typeof binding.domainId === "string" ? binding.domainId.trim() : "";
      if (id === "" || id === QUARANTINE_DOMAIN_ID) {
        throw new Error("permission task origin session has no trusted identity domain");
      }
      return id;
    }
    const identity = readService(ctx, "astronexusIdentity");
    if (identity !== undefined) {
      let snapshot;
      try {
        snapshot =
          typeof identity.get === "function"
            ? identity.get({ id: active.sessionId })
            : undefined;
      } catch {
        snapshot = undefined;
      }
      const id =
        snapshot && typeof snapshot.domainId === "string"
          ? snapshot.domainId.trim()
          : "";
      if (id === "" || id === QUARANTINE_DOMAIN_ID) {
        throw new Error("permission task origin session has no trusted identity domain");
      }
      return id;
    }
    return undefined;
  };
  /**
   * Resolve the big workspace that owns a device task. The origin session's immutable binding is
   * authoritative when the workspace service exposes it; a legacy task's recorded field is used
   * only when no service is composed. A missing/quarantined binding fails closed.
   */
  const resolveTaskWorkspace = (active) => {
    const task = active && active.task ? active.task : undefined;
    const explicit =
      task && typeof task.workspaceId === "string" && task.workspaceId.trim() !== ""
        ? task.workspaceId.trim()
        : undefined;
    const service = readService(ctx, WORKSPACE_SERVICE);
    if (service !== undefined && typeof service.sessionWorkspace === "function") {
      let binding;
      try {
        binding = service.sessionWorkspace(active.sessionId);
      } catch {
        binding = undefined;
      }
      const id =
        binding && typeof binding.workspaceId === "string" ? binding.workspaceId.trim() : "";
      if (id === "" || id === "quarantine") {
        throw new Error("permission task origin session has no trusted big workspace");
      }
      if (explicit !== undefined && explicit !== "quarantine" && explicit !== id) {
        throw new Error("permission task workspace does not match the origin session binding");
      }
      return id;
    }
    if (explicit !== undefined && explicit !== "quarantine") return explicit;
    return undefined;
  };
  /**
   * Resolve the model tool's current cloud session and trusted identity domain.
   *
   * The session comes only from `exec.agent`; a tool argument can never name another session
   * or domain. The domain comes from the identity plugin's binding store (or its frozen snapshot
   * when only that service is composed). A missing session, an unbound/quarantined domain, or a
   * deployment with no trusted resolver fails closed rather than widening to every domain.
   */
  const resolveToolSession = (exec) => {
    const agent = exec && exec.agent ? exec.agent : undefined;
    const session = agent && agent.session ? agent.session : undefined;
    const sessionId =
      session && typeof session.id === "string" && session.id.trim() !== ""
        ? session.id.trim()
        : agent && typeof agent.id === "string" && agent.id.trim() !== ""
          ? agent.id.trim()
          : "";
    if (sessionId === "") {
      throw new Error("permission_usage_list requires the current cloud session.");
    }
    const domainService = readDomainService(ctx);
    if (domainService !== undefined) {
      let binding;
      try {
        binding =
          typeof domainService.sessionDomain === "function"
            ? domainService.sessionDomain(sessionId)
            : undefined;
      } catch {
        binding = undefined;
      }
      const id =
        binding && typeof binding.domainId === "string" ? binding.domainId.trim() : "";
      if (id === "" || id === QUARANTINE_DOMAIN_ID) {
        throw new Error(
          "Current session has no trusted identity domain; permission usage is blocked.",
        );
      }
      return { sessionId, domainId: id };
    }
    const identity = readService(ctx, "astronexusIdentity");
    if (identity !== undefined) {
      let snapshot;
      try {
        snapshot =
          typeof identity.get === "function"
            ? identity.get(session ?? agent ?? { id: sessionId })
            : undefined;
      } catch {
        snapshot = undefined;
      }
      const id =
        snapshot && typeof snapshot.domainId === "string" ? snapshot.domainId.trim() : "";
      if (id === "" || id === QUARANTINE_DOMAIN_ID) {
        throw new Error(
          "Current session has no trusted identity domain; permission usage is blocked.",
        );
      }
      return { sessionId, domainId: id };
    }
    throw new Error(
      "No trusted identity domain service is available; permission usage is blocked.",
    );
  };
  const store = new SqlitePermissionStore(dbPath, {
    now: clock,
    defaultDomainId: initialDefaultDomainId,
    ...(config.requestTtlMs === undefined ? {} : { requestTtlMs: Number(config.requestTtlMs) }),
    ...(config.singleMaxAgeMs === undefined ? {} : { singleMaxAgeMs: Number(config.singleMaxAgeMs) }),
  });

  /**
   * The service handle consumed by sibling plugins. It is the same store API; there are no old
   * `request/check/consume` entry points, and no `answer`: recording a human decision is
   * structurally confined to the owner-authenticated route below.
   */
  const service = {
    authorize: (input) => store.authorize(input),
    wait: (input) => store.wait(input),
    context: (query) => store.context(query),
    end: (input) => store.end(input),
    cancel: (input) => store.cancel(input),
    revoke: (input) => store.revoke(input),
    expire: () => store.expire(),
    pending: (sessionId) => store.pending(sessionId),
    requests: (sessionId, options) => store.requests(sessionId, options),
    grants: (sessionId, options) => store.grants(sessionId, options),
    usage: (sessionId, options = {}) => {
      const next = { ...options };
      if (next.domainId === undefined && next.allDomains !== true) {
        next.domainId = currentDefaultDomainId();
      }
      return store.usage(sessionId, next);
    },
    closeSession: (sessionId) => store.closeSession(sessionId),
    closeTask: (taskId, reason, now) => store.closeTask(taskId, reason, now),
    revokeDevice: (agentId, reason, now) => store.revokeDevice(agentId, reason, now),
    onUserMessage: (sessionId) => store.onUserMessage(sessionId),
    getRequest: (requestId) => store.getRequest(requestId),
    getGrant: (grantId) => store.getGrant(grantId),
  };

  if (typeof ctx.provide === "function") {
    effect(ctx, () => ctx.provide(PERMISSION_SERVICE, service));
  }
  if (ctx.tools && typeof ctx.tools.register === "function") {
    effect(ctx, () => ctx.tools.register(permissionUsageListTool(store, resolveToolSession)));
  }
  effect(ctx, () => () => store.close());

  let gatewayService;
  const resolveGateway = () => readService(ctx, GATEWAY_SERVICE) ?? gatewayService;

  const requireActiveTask = createTaskGuard(resolveGateway, clock);
  const assertOriginSessionUsable = createSessionGuard(ctx);
  const deviceHandlers = buildDeviceHandlers({
    store,
    requireActiveTask,
    assertOriginSessionUsable,
    resolveTaskDomain,
    resolveTaskWorkspace,
    clock,
    waitPollMs,
    waitDefaultMs,
    waitMaxMs,
  });

  /**
   * Owner revocation is the primary path that removes a device's permissions. The gateway has
   * already committed the device revocation when it calls this; withdraw every grant and
   * undelivered request for exactly that agentId. The event carries no credential, and the debug
   * line below names only the agent id and counts, never any secret or event label/reason.
   */
  const onDeviceRevoked = (event) => {
    try {
      const agentId = typeof event?.agentId === "string" ? event.agentId : "";
      if (agentId.trim() === "") return;
      const reason =
        typeof event?.reason === "string" && event.reason.trim() !== ""
          ? event.reason.trim()
          : "device revoked";
      const revokedAt =
        typeof event?.revokedAt === "number" && Number.isFinite(event.revokedAt)
          ? event.revokedAt
          : clock();
      const result = store.revokeDevice(agentId, reason, revokedAt);
      if (result.revokedGrants > 0 || result.cancelledRequests > 0) {
        log(
          `device ${agentId} revoked: ${result.revokedGrants} grant(s) revoked, ${result.cancelledRequests} request(s) cancelled`,
        );
      }
    } catch {
      // A malformed event or a closed store must not destabilize the gateway response.
      log("device revocation cleanup failed");
    }
  };

  const installDeviceMethods = (host) => {
    const gateway = readService(host, GATEWAY_SERVICE) ?? readService(ctx, GATEWAY_SERVICE);
    if (!gateway || typeof gateway.registerDeviceMethod !== "function") return;
    gatewayService = gateway;
    const disposers = [];
    for (const method of DEVICE_METHODS) {
      const handler = deviceHandlers[method];
      if (typeof handler !== "function") continue;
      const dispose = gateway.registerDeviceMethod(method, handler);
      if (typeof dispose === "function") disposers.push(dispose);
    }
    if (typeof gateway.registerDeviceRevocationListener === "function") {
      const dispose = gateway.registerDeviceRevocationListener(onDeviceRevoked);
      if (typeof dispose === "function") disposers.push(dispose);
    }
    effect(host, () => () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          // Unloading one registration must not prevent the others from being removed.
        }
      }
    });
  };

  const installOwnerRoutes = (host) => {
    const webServer = host?.webServer ?? readService(ctx, "webServer");
    if (!webServer || typeof webServer.register !== "function") return;
    const handler = createOwnerHandler({
      store,
      clock,
      maxBodyBytes,
      streamPollMs,
      streamHeartbeatMs,
      requireActiveTask,
      assertOriginSessionUsable,
      defaultDomainId: currentDefaultDomainId,
      resolveWorkspaceService: () => readService(ctx, WORKSPACE_SERVICE),
    });
    const dispose = webServer.register({
      kind: "prefix",
      path: OWNER_PATH,
      // Defaults to required; be explicit so no device bearer token can ever be admitted here.
      auth: "required",
      handler,
    });
    if (typeof dispose === "function") effect(host, () => dispose);
  };

  // Lifecycle: human message is only a fast path for unclaimed single grants; TTL/consumption
  // remain the correctness guarantees. Archiving the origin cloud session ends all its grants.
  const onSessionEvent = (session, event) => {
    try {
      if (!event || event.type !== "user/message") return;
      const sourceKind = event?.data?.source?.kind;
      if (sourceKind !== undefined && sourceKind !== "user") return;
      const sessionId = typeof session?.id === "string" ? session.id : "";
      if (sessionId === "") return;
      const ended = store.onUserMessage(sessionId);
      if (ended > 0) log(`${ended} single grant(s) ended by a user message`);
    } catch {
      // A malformed session event must never break the session feed.
    }
  };
  // DSH's Session Controller emits `session/removed` after a permanent delete (patch 0003).
  // Close the deleted session's unused grants and undelivered/pending requests now instead of
  // waiting for the next startup sweep; the sweep remains a safety net for deletes that bypass
  // this event.
  const onSessionRemoved = (sessionId) => {
    try {
      if (typeof sessionId !== "string" || sessionId === "") return;
      const result = store.closeSession(sessionId);
      if (result.revokedGrants > 0 || result.cancelledRequests > 0) {
        log(
          `session removed: revoked ${result.revokedGrants} grant(s), cancelled ${result.cancelledRequests} request(s)`,
        );
      }
    } catch {
      // The event is an optimization/callback; it must not destabilize the host.
    }
  };
  const onSessionArchived = (request) => {
    try {
      const sessionId = archivedSessionId(request);
      if (sessionId === undefined) return;
      const result = store.closeSession(sessionId);
      if (result.revokedGrants > 0 || result.cancelledRequests > 0) {
        log(
          `session archived: revoked ${result.revokedGrants} grant(s), cancelled ${result.cancelledRequests} request(s)`,
        );
      }
    } catch {
      // The event is an optimization/callback; it must not destabilize the host.
    }
  };
  listen(ctx, "session/event", onSessionEvent);
  listen(ctx, "session/removed", onSessionRemoved);
  listen(ctx, "workspace/session-archived", onSessionArchived);

  // Startup cleanup of conversations that are archived or no longer stored. DSH 0.3 exposes
  // both facts through optional services; each arrival schedules the idempotent sweep.
  const scheduleSessionSweep = createSessionSweep({ store, host: ctx, log });

  // `ctx.inject` is how DSH 0.3 declares optional dependencies. Minimal test hosts may not have it:
  // then read whatever is already in the context, as the gateway plugin does.
  if (typeof ctx.inject === "function") {
    ctx.inject([GATEWAY_SERVICE], installDeviceMethods);
    ctx.inject(["webServer"], installOwnerRoutes);
    ctx.inject([SESSION_PERSISTENCE_SERVICE], () => {
      void scheduleSessionSweep();
    });
    ctx.inject([WORKSPACE_REGISTRY_SERVICE], () => {
      void scheduleSessionSweep();
    });
  } else {
    installDeviceMethods(ctx);
    installOwnerRoutes(ctx);
    void scheduleSessionSweep();
  }
}

/**
 * The device-side method handlers. All identity and task context comes from the gateway's
 * token-authenticated `agentId` and the task/lease store.
 */
function buildDeviceHandlers({
  store,
  requireActiveTask,
  assertOriginSessionUsable,
  resolveTaskDomain,
  resolveTaskWorkspace,
  clock,
  waitPollMs,
  waitDefaultMs,
  waitMaxMs,
}) {
  const authorize = async ({ agentId, body }) => {
    const input = recordOf(body);
    const taskId = textField(input, "taskId");
    const leaseId = textField(input, "leaseId");
    const clientRequestId = textField(input, "clientRequestId");
    const capability = textField(input, "capability");
    const requested = textField(input, "requested");
    if (!GRANT_KINDS.has(requested)) {
      throw new Error("requested must be permanent, single, paragraph, or task");
    }
    const callId = optionalTextField(input, "callId");
    const stopWhen = optionalTextField(input, "stopWhen");
    const scope = optionalScope(input.scope);
    // Validate the untrusted HTTP intent strictly here too; the store repeats the validation so
    // another caller cannot bypass it.
    const intent = normalizeIntent(input.intent);
    // File requests carry their access mode in the capability: fs.read is read-only, fs.write is
    // read-write. A read-write request must explain itself; the DSH justification fills intent.why.
    const outsideMode = capability === "fs.write" ? "rw" : capability === "fs.read" ? "ro" : undefined;
    if (outsideMode !== undefined) {
      const checked = validateOutsideRequest({ mode: outsideMode, reason: intent.why });
      if (!checked.ok) throw new Error(checked.message);
    }

    const active = await requireActiveTask(agentId, taskId, leaseId);
    await assertOriginSessionUsable(active.sessionId);
    const domainId = resolveTaskDomain(active);
    const workspaceId = resolveTaskWorkspace(active);
    return store.authorize({
      taskId,
      leaseId,
      clientRequestId,
      ...(callId === undefined ? {} : { callId }),
      sessionId: active.sessionId,
      deviceId: agentId,
      capability,
      ...(scope === undefined ? {} : { scope }),
      intent,
      requested,
      ...(domainId === undefined ? {} : { domainId }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(stopWhen === undefined ? {} : { stopWhen }),
      ...(active.task.deadlineAt === null || active.task.deadlineAt === undefined
        ? {}
        : { expiresAt: active.task.deadlineAt }),
    });
  };

  const wait = async ({ agentId, body }) => {
    const input = recordOf(body);
    const requestId = textField(input, "requestId");
    const taskId = textField(input, "taskId");
    const leaseId = textField(input, "leaseId");
    const waitMs = parseWaitMs(input.waitMs, waitDefaultMs, waitMaxMs);

    let active = await requireActiveTask(agentId, taskId, leaseId);
    await assertOriginSessionUsable(active.sessionId);
    const request = store.getRequest(requestId);
    if (request === undefined) throw new Error("permission request not found");
    if (
      request.taskId !== taskId ||
      request.leaseId !== leaseId ||
      request.deviceId !== agentId ||
      request.sessionId !== active.sessionId
    ) {
      throw new Error("permission request does not belong to this task");
    }

    const deadline = clock() + waitMs;
    for (;;) {
      // Re-check immediately before the claim: an archived or vanished origin must not let this
      // poll consume a single grant.
      await assertOriginSessionUsable(active.sessionId);
      const domainId = resolveTaskDomain(active);
      const workspaceId = resolveTaskWorkspace(active);
      const result = store.wait({
        requestId,
        taskId,
        leaseId,
        ...(domainId === undefined ? {} : { domainId }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
      });
      if (result.status !== "pending") return result;
      const remaining = deadline - clock();
      if (remaining <= 0) return result;
      await sleep(Math.min(waitPollMs, remaining));
      // A liveness poll, not a decision: if the lease died while waiting, fail closed instead of
      // later consuming a decision on an old attempt.
      active = await requireActiveTask(agentId, taskId, leaseId);
      if (active.sessionId !== request.sessionId) {
        throw new Error("permission task origin session mismatch");
      }
    }
  };

  const context = async ({ agentId, body }) => {
    const input = recordOf(body);
    const taskId = textField(input, "taskId");
    const leaseId = textField(input, "leaseId");
    const active = await requireActiveTask(agentId, taskId, leaseId);
    await assertOriginSessionUsable(active.sessionId);
    return {
      grants: store.context({ sessionId: active.sessionId, deviceId: agentId }),
    };
  };

  const end = async ({ agentId, body }) => {
    const input = recordOf(body);
    const grantId = textField(input, "grantId");
    const taskId = textField(input, "taskId");
    const leaseId = textField(input, "leaseId");
    const reason = optionalTextField(input, "reason");
    const active = await requireActiveTask(agentId, taskId, leaseId);
    await assertOriginSessionUsable(active.sessionId);
    const grant = store.getGrant(grantId);
    if (grant === undefined) throw new Error("permission grant not found");
    if (grant.sessionId !== active.sessionId || grant.deviceId !== agentId) {
      throw new Error("permission grant does not belong to this task");
    }
    const ended = store.end({
      grantId,
      sessionId: active.sessionId,
      deviceId: agentId,
      ...(reason === undefined ? {} : { reason }),
    });
    return { ok: true, revokedAt: ended.revokedAt };
  };

  const cancel = async ({ agentId, body }) => {
    const input = recordOf(body);
    const requestId = textField(input, "requestId");
    const taskId = textField(input, "taskId");
    const leaseId = textField(input, "leaseId");
    const active = await requireActiveTask(agentId, taskId, leaseId);
    await assertOriginSessionUsable(active.sessionId);
    const request = store.getRequest(requestId);
    if (request === undefined) throw new Error("permission request not found");
    if (request.sessionId !== active.sessionId || request.deviceId !== agentId) {
      throw new Error("permission request does not belong to this task");
    }
    store.cancel({ requestId, taskId, leaseId });
    return { ok: true };
  };

  return {
    "permission.authorize": authorize,
    "permission.wait": wait,
    "permission.context": context,
    "permission.end": end,
    "permission.cancel": cancel,
  };
}

/**
 * Task/lease guard shared by device methods and the owner answer route.
 *
 * `expectedSessionId` is supplied only when the caller already knows the origin session (owner
 * answer); device methods derive it from the task row instead.
 */
function createTaskGuard(getGateway, clock) {
  return async function requireActiveTask(agentId, taskId, leaseId, expectedSessionId) {
    const gateway = getGateway();
    const tasks = gateway?.tasks;
    if (!tasks || typeof tasks.get !== "function" || typeof tasks.getLease !== "function") {
      throw new Error("permission gateway is unavailable");
    }
    const task = await tasks.get(taskId);
    if (task === undefined) throw new Error("permission task is unknown");
    if (task.agentId !== agentId) throw new Error("permission task does not belong to this device");
    if (task.state !== "running") throw new Error("permission task is not running");
    const sessionId = task.originSessionId;
    if (typeof sessionId !== "string" || sessionId.trim() === "") {
      throw new Error("permission task has no origin session");
    }
    if (expectedSessionId !== undefined && expectedSessionId !== sessionId) {
      throw new Error("permission task origin session mismatch");
    }

    const lease = await tasks.getLease(leaseId);
    if (lease === undefined) throw new Error("permission lease is not active");
    if (lease.taskId !== taskId) throw new Error("permission lease does not match task");
    if (lease.agentId !== agentId) throw new Error("permission lease does not belong to this device");
    if (lease.attempt !== task.attempts) throw new Error("permission lease attempt is stale");
    const now = clock();
    if (!(lease.expiresAt > now)) throw new Error("permission lease has expired");
    if (task.deadlineAt !== null && task.deadlineAt !== undefined && task.deadlineAt <= now) {
      throw new Error("permission task deadline has passed");
    }
    return { task, lease, sessionId };
  };
}

/**
 * The origin cloud conversation must still exist and must not be archived. DSH 0.3 exposes the
 * archive set through `workspaceRegistry.archivedSessionIds` and stored sessions through
 * `sessionPersistence.stat`, while `sessions.get` covers live (possibly not yet listed) sessions.
 * Compositions without those optional services retain the older non-empty-only check.
 */
function createSessionGuard(host) {
  return async function assertOriginSessionUsable(sessionId) {
    if (typeof sessionId !== "string" || sessionId.trim() === "") {
      throw new Error("permission origin session is required");
    }
    const archived = archivedSessionIds(host);
    if (archived !== undefined && archived.has(sessionId)) {
      throw new Error("permission origin session is archived");
    }
    if (await liveSessionExists(host, sessionId)) return;
    const persistence = readService(host, SESSION_PERSISTENCE_SERVICE);
    if (persistence !== undefined && persistence !== null && typeof persistence.stat === "function") {
      let stored;
      try {
        stored = await persistence.stat(sessionId);
      } catch {
        throw new Error("permission origin session could not be verified");
      }
      if (stored !== undefined && stored !== null) return;
      throw new Error("permission origin session does not exist");
    }
  };
}

function archivedSessionIds(host) {
  const registry = readService(host, WORKSPACE_REGISTRY_SERVICE);
  if (registry === undefined || registry === null) return undefined;
  try {
    const ids = registry.archivedSessionIds;
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === "string"));
    if (ids instanceof Set) return new Set([...ids].filter((id) => typeof id === "string"));
  } catch {
    // An unavailable registry is not evidence that a session is archived.
  }
  return undefined;
}

async function liveSessionExists(host, sessionId) {
  const sessions = readService(host, SESSIONS_SERVICE);
  if (sessions === undefined || sessions === null || typeof sessions.get !== "function") {
    return undefined;
  }
  try {
    const found = await sessions.get(sessionId);
    return found !== undefined && found !== null;
  } catch {
    return undefined;
  }
}

/**
 * Serialize startup sweeps so service arrival order cannot close a session concurrently. Only
 * archived conversations and conversations absent from both live sessions and session storage
 * are closed; a live or stored unarchived conversation is left alone.
 */
function createSessionSweep({ store, host, log }) {
  let chain = Promise.resolve();
  return function scheduleSessionSweep() {
    chain = chain
      .then(() => sweepClosedSessions({ store, host, log }))
      .catch(() => {
        // Sweep failures must not destabilize the host; per-operation guards still enforce.
      });
    return chain;
  };
}

async function sweepClosedSessions({ store, host, log }) {
  const persistence = readService(host, SESSION_PERSISTENCE_SERVICE);
  const registry = readService(host, WORKSPACE_REGISTRY_SERVICE);
  if ((persistence === undefined || persistence === null) &&
      (registry === undefined || registry === null)) {
    return;
  }
  const sessions = store.sessions();
  if (sessions.length === 0) return;
  const archived = archivedSessionIds(host);
  const listed = await persistedSessionIds(persistence);
  for (const sessionId of sessions) {
    let closed = archived !== undefined && archived.has(sessionId);
    if (!closed && listed !== undefined) {
      const live = await liveSessionExists(host, sessionId);
      if (live !== true) closed = !listed.has(sessionId);
    }
    if (!closed) continue;
    const result = store.closeSession(sessionId);
    if (result.revokedGrants > 0 || result.cancelledRequests > 0) {
      log(
        `startup session cleanup: session ${sessionId} revoked ${result.revokedGrants} grant(s), cancelled ${result.cancelledRequests} request(s)`,
      );
    }
  }
}

async function persistedSessionIds(persistence) {
  if (persistence === undefined || persistence === null || typeof persistence.list !== "function") {
    return undefined;
  }
  try {
    const snapshots = await persistence.list();
    if (!Array.isArray(snapshots)) return undefined;
    const ids = new Set();
    for (const snapshot of snapshots) {
      const id = snapshot?.header?.id;
      if (typeof id === "string" && id.trim() !== "") ids.add(id);
    }
    return ids;
  } catch {
    // A failing store must not be read as "every session disappeared".
    return undefined;
  }
}

/** The owner-authenticated HTTP route. */
function createOwnerHandler({
  store,
  clock,
  maxBodyBytes,
  streamPollMs,
  streamHeartbeatMs,
  requireActiveTask,
  assertOriginSessionUsable,
  defaultDomainId,
  resolveWorkspaceService,
}) {
  return async (req, res, peer) => {
    try {
      if (peer?.principal?.kind !== "owner") {
        sendJson(res, 403, { ok: false, error: { message: "owner access required" } });
        return;
      }
      const route = splitRoute(req.url, OWNER_PATH);
      if (route === undefined || route.tail === "" || route.tail.includes("/")) {
        sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
        return;
      }
      const method = String(req.method ?? "GET").toUpperCase();
      switch (route.tail) {
        case "workspaces": {
          const workspaces = resolveWorkspaceService();
          if (method === "GET") {
            if (workspaces === undefined || workspaces === null || typeof workspaces.list !== "function") {
              throw new HttpError(503, "workspace service is unavailable");
            }
            const list = await workspaces.list();
            sendJson(res, 200, { ok: true, workspaces: Array.isArray(list) ? list : [] });
            return;
          }
          if (method === "POST") {
            if (
              workspaces === undefined
              || workspaces === null
              || typeof workspaces.ownerCreateWorkspace !== "function"
            ) {
              throw new HttpError(503, "workspace service is unavailable");
            }
            let name;
            try {
              const input = recordOf(await readJson(req, maxBodyBytes));
              name = textField(input, "name");
            } catch (error) {
              if (error instanceof HttpError) throw error;
              throw new HttpError(400, error instanceof Error ? error.message : "invalid request");
            }
            let created;
            try {
              const createInput = { name };
              // A workspace created from the permission panel must be usable for
              // cloud sessions too. The workspace service exposes the DSH default
              // cloud directory; older/compatibility services may not, so keep the
              // legacy {name} path only for them.
              if (typeof workspaces.defaultCloudRoot === "function") {
                const cloudRoot = String(workspaces.defaultCloudRoot() ?? "").trim();
                if (cloudRoot !== "") {
                  createInput.version = 2;
                  createInput.cloudRoots = [cloudRoot];
                }
              }
              created = await workspaces.ownerCreateWorkspace(createInput);
            } catch (error) {
              throw new HttpError(400, error instanceof Error ? error.message : "the workspace was not created");
            }
            const workspaceId = typeof created?.workspaceId === "string" ? created.workspaceId : "";
            if (workspaceId === "") throw new HttpError(500, "workspace service returned no workspace id");
            sendJson(res, 200, {
              ok: true,
              workspace: {
                workspaceId,
                name: typeof created.name === "string" ? created.name : name,
                created: created.created === true,
                rootCount: Number.isInteger(created.rootCount) ? created.rootCount : 0,
              },
            });
            return;
          }
          return methodNotAllowed(res, "GET, POST");
        }
        case "cancel": {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          let requestId;
          let reason = "owner cancelled request";
          try {
            const input = recordOf(await readJson(req, maxBodyBytes));
            requestId = textField(input, "requestId");
            if (input.reason !== undefined && input.reason !== null) {
              if (typeof input.reason !== "string") throw new Error("reason must be a string");
              if (input.reason.trim() !== "") reason = input.reason.trim();
              if (reason.length > 500) throw new Error("reason is too long (max 500 characters)");
            }
          } catch (error) {
            if (error instanceof HttpError) throw error;
            throw new HttpError(400, error instanceof Error ? error.message : "invalid request");
          }
          let cancelled;
          try {
            cancelled = store.ownerCancel({ requestId, actor: OWNER_ACTOR, reason });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/not found/.test(message)) throw new HttpError(404, message);
            throw new HttpError(409, message);
          }
          sendJson(res, 200, { ok: true, request: requestHistoryView(cancelled) });
          return;
        }
        case "pending": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = queryField(route.query, "sessionId");
          const requests = store.pending(sessionId).map(requestView);
          sendJson(res, 200, { ok: true, requests });
          return;
        }
        case "requests": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = queryField(route.query, "sessionId");
          const limit = queryLimit(route.query);
          const requests = store.requests(sessionId, { limit }).map(requestHistoryView);
          sendJson(res, 200, { ok: true, requests });
          return;
        }
        case "grants": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = queryField(route.query, "sessionId");
          const now = clock();
          const grants = ownerGrants(store, sessionId, now);
          sendJson(res, 200, { ok: true, grants });
          return;
        }
        case "usage": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = queryField(route.query, "sessionId");
          const limit = queryLimit(route.query);
          const grantId = optionalQueryField(route.query, "grantId");
          const deviceId = optionalQueryField(route.query, "deviceId");
          const workspaceId = optionalQueryField(route.query, "workspaceId");
          const domainScope = queryDomainScope(route.query, defaultDomainId);
          const usage = store
            .usage(sessionId, {
              limit,
              ...(grantId === undefined ? {} : { grantId }),
              ...(deviceId === undefined ? {} : { deviceId }),
              ...(workspaceId === undefined ? {} : { workspaceId }),
              ...domainScope,
            })
            .map(usageView);
          sendJson(res, 200, { ok: true, usage });
          return;
        }
        case "stream": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = queryField(route.query, "sessionId");
          const workspaceId = optionalQueryField(route.query, "workspaceId");
          const domainScope = queryDomainScope(route.query, defaultDomainId);
          servePermissionStream(req, res, {
            store,
            clock,
            sessionId,
            limit: queryLimit(route.query),
            pollMs: streamPollMs,
            heartbeatMs: streamHeartbeatMs,
            domainScope,
            ...(workspaceId === undefined ? {} : { workspaceId }),
          });
          return;
        }
        case "answer": {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await answerHandler(req, res, {
            store,
            requireActiveTask,
            assertOriginSessionUsable,
            maxBodyBytes,
            resolveWorkspaceService,
          });
          return;
        }
        case "revoke": {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          let grantId;
          let reason;
          try {
            const input = recordOf(await readJson(req, maxBodyBytes));
            grantId = textField(input, "grantId");
            reason = "owner revoked permission";
            if (input.reason !== undefined && input.reason !== null) {
              if (typeof input.reason !== "string") throw new Error("reason must be a string");
              if (input.reason.trim() !== "") reason = input.reason.trim();
            }
          } catch (error) {
            if (error instanceof HttpError) throw error;
            throw new HttpError(400, error instanceof Error ? error.message : "invalid request");
          }
          const revoked = store.revoke({ grantId, actor: OWNER_ACTOR, reason });
          if (revoked === undefined) throw new HttpError(404, "permission grant not found");
          sendJson(res, 200, { ok: true });
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
          return;
      }
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { ok: false, error: { message: error.message } });
        return;
      }
      // Do not echo unexpected errors: they may contain data from the request or store.
      sendJson(res, 500, { ok: false, error: { message: "internal error" } });
    }
  };
}

function ownerGrants(store, sessionId, now) {
  return store
    .grants(sessionId, { includeInactive: true })
    // v1 grants have no granted_by/approval_id and are not honored by the new channel;
    // they stay readable through the store/service for audit, but must not look active
    // in the new approval UI.
    .filter((grant) => grant.grantedBy !== null && grant.approvalId !== null)
    .map((grant) => grantView(grant, now));
}

function ownerSnapshot({ store, clock, sessionId, limit, domainScope, workspaceId }) {
  return {
    pending: store.pending(sessionId).map(requestView),
    grants: ownerGrants(store, sessionId, clock()),
    requests: store.requests(sessionId, { limit }).map(requestHistoryView),
    usage: store
      .usage(sessionId, {
        limit,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...domainScope,
      })
      .map(usageView),
  };
}

/**
 * Owner-authenticated SSE stream: an initial snapshot, then only changed snapshots, with
 * keep-alive comments. Each connection owns two timers, released when the response closes.
 */
function servePermissionStream(
  req,
  res,
  { store, clock, sessionId, limit, pollMs, heartbeatMs, domainScope, workspaceId },
) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });

  let closed = false;
  let lastData = null;
  const write = (chunk) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };
  const pushSnapshot = (force) => {
    let data;
    try {
      data = JSON.stringify(
        ownerSnapshot({ store, clock, sessionId, limit, domainScope, ...(workspaceId === undefined ? {} : { workspaceId }) }),
      );
    } catch {
      // A transient store read failure must not tear down the stream.
      return;
    }
    if (!force && data === lastData) return;
    lastData = data;
    write(`event: permissions\ndata: ${data}\n\n`);
  };

  const pollTimer = setInterval(() => pushSnapshot(false), pollMs);
  const heartbeatTimer = setInterval(() => write(": keep-alive\n\n"), heartbeatMs);
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    res.off?.("close", cleanup);
    res.off?.("error", cleanup);
    res.off?.("finish", cleanup);
  };
  res.on?.("close", cleanup);
  res.on?.("error", cleanup);
  res.on?.("finish", cleanup);
  pollTimer.unref?.();
  heartbeatTimer.unref?.();
  pushSnapshot(true);
}

async function answerHandler(
  req,
  res,
  { store, requireActiveTask, assertOriginSessionUsable, maxBodyBytes, resolveWorkspaceService },
) {
  let input;
  let requestId;
  let decision;
  let kind;
  let stopWhen;
  let workspaceRoot;
  try {
    input = recordOf(await readJson(req, maxBodyBytes));
    requestId = textField(input, "requestId");
    decision = textField(input, "decision");
    if (decision !== "grant" && decision !== "deny") {
      throw new HttpError(400, "decision must be grant or deny");
    }
    const wantsWorkspaceRoot = input.workspaceRoot !== undefined && input.workspaceRoot !== null;
    if (wantsWorkspaceRoot && decision !== "grant") {
      throw new HttpError(400, "workspaceRoot requires a grant answer");
    }
    if (decision === "grant") {
      if (typeof input.kind !== "string" || !GRANT_KINDS.has(input.kind)) {
        throw new HttpError(400, "answer kind must be permanent, single, paragraph, or task");
      }
      kind = input.kind;
      if (kind === "paragraph") {
        // A human must submit/confirm the stop condition; never fall back to the device's suggestion.
        if (typeof input.stopWhen !== "string" || input.stopWhen.trim() === "") {
          throw new HttpError(400, "a paragraph answer needs stopWhen");
        }
        stopWhen = input.stopWhen.trim();
      }
      if (wantsWorkspaceRoot) {
        if (kind !== "task") {
          throw new HttpError(400, "adding a workspace root requires a task grant");
        }
        workspaceRoot = parseWorkspaceRootInput(input.workspaceRoot);
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, error instanceof Error ? error.message : "invalid request");
  }

  const request = store.getRequest(requestId);
  if (request === undefined) throw new HttpError(404, "permission request not found");
  if (request.status === "expired") throw new HttpError(409, "permission request already expired");
  if (request.status === "cancelled") throw new HttpError(409, "permission request already cancelled");
  if (request.taskId === null || request.leaseId === null) {
    throw new HttpError(409, "permission request has no task");
  }

  try {
    await requireActiveTask(request.deviceId, request.taskId, request.leaseId, request.sessionId);
    await assertOriginSessionUsable(request.sessionId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(/unavailable/.test(message) ? 503 : 409, message);
  }

  if (workspaceRoot !== undefined && !workspaceRootCoversRequest(workspaceRoot.path, request)) {
    throw new HttpError(
      400,
      "the workspace root must be a parent directory of at least one requested path for fs.read or fs.write",
    );
  }
  if (workspaceRoot !== undefined) {
    const checked = validateOutsideRequest({ mode: workspaceRoot.mode, reason: request.intent.why });
    if (!checked.ok) throw new HttpError(400, checked.message);
  }

  let workspaceService;
  let addedWorkspace = false;
  if (workspaceRoot !== undefined) {
    workspaceService = resolveWorkspaceService();
    if (
      workspaceService === undefined
      || workspaceService === null
      || typeof workspaceService.ownerAddRoot !== "function"
    ) {
      throw new HttpError(503, "workspace service is unavailable");
    }
    try {
      const added = await workspaceService.ownerAddRoot({
        workspace: workspaceRoot.workspace,
        device: request.deviceId,
        path: workspaceRoot.path,
        mode: workspaceRoot.mode,
        ...(workspaceRoot.name === undefined ? {} : { name: workspaceRoot.name }),
      });
      addedWorkspace = added?.changed === true;
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "the workspace root was not added");
    }
  }

  try {
    store.answer({
      requestId,
      decision,
      ...(kind === undefined ? {} : { kind }),
      ...(stopWhen === undefined ? {} : { stopWhen }),
      actor: OWNER_ACTOR,
      approvalId: `appr_${randomUUID()}`,
    });
  } catch (error) {
    if (workspaceRoot !== undefined && addedWorkspace) {
      try {
        await workspaceService.ownerRemoveRoot({
          workspace: workspaceRoot.workspace,
          device: request.deviceId,
          path: workspaceRoot.path,
        });
      } catch {
        // Best effort: keep the original answer error; the workspace root remains auditable.
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/not found/.test(message)) throw new HttpError(404, message);
    throw new HttpError(409, message);
  }
  sendJson(res, 200, { ok: true });
}

function parseWorkspaceRootInput(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "workspaceRoot must be an object");
  }
  const workspace = typeof value.workspace === "string" ? value.workspace.trim() : "";
  if (workspace === "") throw new HttpError(400, "workspaceRoot.workspace is required");
  const path = typeof value.path === "string" ? value.path.trim() : "";
  if (path === "" || !isAbsoluteWorkspacePath(path)) {
    throw new HttpError(400, "workspaceRoot.path must be an absolute directory path");
  }
  if (value.mode !== "ro" && value.mode !== "rw") {
    throw new HttpError(400, "workspaceRoot.mode must be ro or rw");
  }
  let name;
  if (value.name !== undefined && value.name !== null) {
    if (typeof value.name !== "string") throw new HttpError(400, "workspaceRoot.name must be a string");
    if (value.name.trim() !== "") name = value.name.trim();
  }
  return { workspace, path, mode: value.mode, ...(name === undefined ? {} : { name }) };
}

function workspaceRootCoversRequest(rootPath, request) {
  if (request.capability !== "fs.read" && request.capability !== "fs.write") return false;
  const scope = request.scope !== null && typeof request.scope === "object" ? request.scope : undefined;
  const paths = scope !== undefined && Array.isArray(scope.paths) ? scope.paths : [];
  const rawKinds = scope !== undefined && scope.pathKinds !== null && typeof scope.pathKinds === "object"
    && !Array.isArray(scope.pathKinds)
    ? scope.pathKinds
    : undefined;
  for (const value of paths) {
    if (typeof value !== "string" || !isAbsoluteWorkspacePath(value)) continue;
    if (!workspacePathWithin(rootPath, value)) continue;
    if (workspacePathWithin(value, rootPath)) {
      // A file target cannot itself become a root; a directory search target can,
      // but only when the device classified that exact target as a directory.
      const kind = rawKinds !== undefined && Object.prototype.hasOwnProperty.call(rawKinds, value)
        ? rawKinds[value]
        : undefined;
      if (kind === "directory") return true;
      continue;
    }
    return true;
  }
  return false;
}

function requestView(request) {
  return {
    requestId: request.requestId,
    sessionId: request.sessionId,
    workspaceId: request.workspaceId,
    domainId: request.domainId,
    deviceId: request.deviceId,
    taskId: request.taskId,
    leaseId: request.leaseId,
    capability: request.capability,
    ...(request.scope === undefined ? {} : { scope: request.scope }),
    intent: request.intent,
    requested: request.requested,
    ...(request.stopWhen === undefined ? {} : { stopWhen: request.stopWhen }),
    createdAt: request.createdAt,
    expiresAt: request.expiresAt,
    status: request.status,
    decision: request.decision,
    answeredAt: request.answeredAt,
    answeredBy: request.answeredBy,
    deliveredAt: request.deliveredAt,
  };
}

/**
 * The history view always carries `scope` and `stopWhen`, using null when the requester supplied
 * neither. The older `/pending` view keeps its original omit-if-absent shape for compatibility;
 * both views expose the same non-secret request fields.
 */
function requestHistoryView(request) {
  return {
    ...requestView(request),
    scope: request.scope ?? null,
    stopWhen: request.stopWhen ?? null,
    cancelledAt: request.cancelledAt,
    cancelledBy: request.cancelledBy,
    cancelReason: request.cancelReason,
  };
}

function grantView(grant, now) {
  return {
    grantId: grant.grantId,
    requestId: grant.requestId,
    sessionId: grant.sessionId,
    workspaceId: grant.workspaceId,
    domainId: grant.domainId,
    deviceId: grant.deviceId,
    capability: grant.capability,
    ...(grant.scope === undefined ? {} : { scope: grant.scope }),
    kind: grant.kind,
    ...(grant.stopWhen === undefined ? {} : { stopWhen: grant.stopWhen }),
    createdAt: grant.createdAt,
    usedAt: grant.usedAt,
    revokedAt: grant.revokedAt,
    revokeReason: grant.revokeReason,
    expiresAt: grant.expiresAt,
    state: grantState(grant, now),
  };
}

const NULLABLE_STRING = { oneOf: [{ type: "string" }, { type: "null" }] };

/**
 * The read-only model tool for D5. It is scoped to the calling cloud session and its trusted
 * identity domain; it cannot list another session or the owner's all-domain ledger. The view
 * reuses the owner's explicit safe field list (no request/device credentials exist in the usage
 * store and none are added here).
 */
function permissionUsageListTool(store, resolveToolSession) {
  return {
    name: "permission_usage_list",
    description:
      "List how this conversation's granted permissions were used, newest first. Read-only; scoped to the current session and its trusted identity domain. Never returns credentials.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Maximum rows, default 100.",
        },
        grantId: { type: "string", description: "Only uses of this grant." },
        deviceId: { type: "string", description: "Only uses by this device." },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "usageId",
                "domainId",
                "workspaceId",
                "grantId",
                "requestId",
                "sessionId",
                "deviceId",
                "capability",
                "kind",
                "grantedBy",
                "approvalId",
                "taskId",
                "leaseId",
                "clientRequestId",
                "callId",
                "usedAt",
                "source",
              ],
              properties: {
                usageId: { type: "string" },
                domainId: { type: "string" },
                workspaceId: NULLABLE_STRING,
                grantId: { type: "string" },
                requestId: NULLABLE_STRING,
                sessionId: { type: "string" },
                deviceId: { type: "string" },
                capability: { type: "string" },
                scope: { type: "object", additionalProperties: true },
                kind: { type: "string" },
                stopWhen: NULLABLE_STRING,
                grantedBy: { type: "string" },
                approvalId: { type: "string" },
                taskId: { type: "string" },
                leaseId: { type: "string" },
                clientRequestId: { type: "string" },
                callId: NULLABLE_STRING,
                usedAt: { type: "number" },
                source: { type: "string" },
              },
            },
          },
        },
      },
      render: (_args, value) => renderText(value),
    },
    execute: async (args = {}, exec) => {
      const input = args !== null && typeof args === "object" ? args : {};
      if (
        Object.prototype.hasOwnProperty.call(input, "domainId") ||
        Object.prototype.hasOwnProperty.call(input, "allDomains") ||
        Object.prototype.hasOwnProperty.call(input, "sessionId")
      ) {
        throw new Error(
          "permission_usage_list does not accept a session or domain override; the current session's trusted identity domain is used.",
        );
      }
      const { sessionId, domainId } = resolveToolSession(exec);
      const options = { domainId };
      if (input.limit !== undefined && input.limit !== null) {
        const limit = Number(input.limit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
          throw new Error("limit must be an integer between 1 and 500");
        }
        options.limit = limit;
      }
      for (const key of ["grantId", "deviceId"]) {
        const value = input[key];
        if (value === undefined || value === null) continue;
        if (typeof value !== "string" || value.trim() === "") {
          throw new Error(`${key} must be a non-empty string`);
        }
        options[key] = value;
      }
      return { items: store.usage(sessionId, options).map(usageView) };
    },
  };
}

function usageView(usage) {
  return {
    usageId: usage.usageId,
    domainId: usage.domainId,
    workspaceId: usage.workspaceId,
    grantId: usage.grantId,
    requestId: usage.requestId,
    sessionId: usage.sessionId,
    deviceId: usage.deviceId,
    capability: usage.capability,
    ...(usage.scope === undefined ? {} : { scope: usage.scope }),
    kind: usage.kind,
    ...(usage.stopWhen === undefined ? {} : { stopWhen: usage.stopWhen }),
    grantedBy: usage.grantedBy,
    approvalId: usage.approvalId,
    taskId: usage.taskId,
    leaseId: usage.leaseId,
    clientRequestId: usage.clientRequestId,
    callId: usage.callId,
    usedAt: usage.usedAt,
    source: usage.source,
  };
}

function grantState(grant, now) {
  if (grant.revokedAt !== null) return "revoked";
  if (grant.kind === "single" && grant.usedAt !== null) return "consumed";
  if (grant.expiresAt !== null && grant.expiresAt <= now) return "expired";
  return "active";
}

function methodNotAllowed(res, allow) {
  res.setHeader?.("allow", allow);
  sendJson(res, 405, { ok: false, error: { message: "method not allowed" } });
}

function recordOf(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("body must be a JSON object");
  }
  return value;
}

function textField(input, field) {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is required`);
  return value;
}

function optionalTextField(input, field) {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalScope(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("scope must be an object");
  return value;
}

function queryField(query, field) {
  const value = query.get(field);
  if (value === null || value.trim() === "") throw new HttpError(400, `${field} is required`);
  return value;
}

function optionalQueryField(query, field) {
  const value = query.get(field);
  if (value === null) return undefined;
  if (value.trim() === "") throw new HttpError(400, `${field} must not be empty`);
  return value;
}

function queryAllDomains(query) {
  const raw = query.get("allDomains");
  if (raw === null) return false;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new HttpError(400, "allDomains must be true/false or 1/0");
}

function queryDomainScope(query, defaultDomainId) {
  const raw = query.get("domainId");
  const domainId = raw === null || raw.trim() === "" ? undefined : raw.trim();
  const allDomains = queryAllDomains(query);
  if (allDomains && domainId !== undefined) {
    throw new HttpError(400, "domainId and allDomains cannot be combined");
  }
  if (allDomains) return { allDomains: true };
  const fallback =
    typeof defaultDomainId === "function"
      ? defaultDomainId()
      : typeof defaultDomainId === "string" && defaultDomainId.trim() !== ""
        ? defaultDomainId.trim()
        : "default";
  return { domainId: domainId ?? fallback };
}

function queryLimit(query) {
  const raw = query.get("limit");
  if (raw === null) return REQUEST_HISTORY_DEFAULTS.limit;
  const value = raw.trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new HttpError(
      400,
      `limit must be an integer between 1 and ${REQUEST_HISTORY_DEFAULTS.maxLimit}`,
    );
  }
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 1 ||
    parsed > REQUEST_HISTORY_DEFAULTS.maxLimit
  ) {
    throw new HttpError(
      400,
      `limit must be an integer between 1 and ${REQUEST_HISTORY_DEFAULTS.maxLimit}`,
    );
  }
  return parsed;
}

function parseWaitMs(value, defaultMs, maxMs) {
  if (value === undefined || value === null) return Math.min(defaultMs, maxMs);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("waitMs must be a non-negative number");
  }
  return Math.min(value, maxMs);
}

function archivedSessionId(request) {
  if (typeof request === "string") return request.trim() === "" ? undefined : request;
  if (request === null || typeof request !== "object") return undefined;
  for (const candidate of [request.sessionId, request.session?.id, request.id]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return undefined;
}

/** Read a service without making it a hard `inject`, for minimal test hosts. */
function readService(host, serviceName) {
  if (host === null || host === undefined) return undefined;
  try {
    if (typeof host.get === "function") {
      const found = host.get(serviceName);
      if (found !== undefined && found !== null) return found;
    }
  } catch {
    // Fall through to property-style hosts.
  }
  try {
    return host[serviceName];
  } catch {
    return undefined;
  }
}

/** Run an effect on hosts that support it; execute now on minimal hosts without `effect`. */
function effect(host, fn) {
  if (host && typeof host.effect === "function") {
    host.effect(fn);
    return;
  }
  fn();
}

/** Register an event listener on hosts that support it; unknown events are harmless. */
function listen(host, event, handler) {
  if (!host || typeof host.on !== "function") return;
  try {
    effect(host, () => host.on(event, handler));
  } catch {
    // The event may not exist on this host; the permission store still works without it.
  }
}

function positiveNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export { apply, inject, name };
