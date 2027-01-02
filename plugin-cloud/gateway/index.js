/**
 * Device gateway: the single connection layer for every device-cloud link.
 *
 * It owns four things that used to be scattered:
 *
 *   1. the device registry — who exists, what they can do, whether they are reachable;
 *   2. the task queue — one SQLite store, one writer, leases and reaping;
 *   3. device identity — durable devices, one-time pairing, token revocation and rotation;
 *   4. the inbound protocol — enroll / hello / pull / health / heartbeat / cancel-wait / report / event / log.
 *
 * Device identity no longer lives only in deployment config. At startup the old `tokens` /
 * `agents` rows are imported once into the device store; after that every bearer token is looked
 * up there. A rename, revocation, or new pairing therefore survives a restart, and changing the
 * config cannot resurrect a revoked device or overwrite an operator's rename.
 *
 * Everything that talks to a device depends on the service this plugin provides
 * (`astronexusGateway`) instead of opening its own store or connection state. That keeps one
 * authoritative answer to "who is online" and "what is queued", which is the whole point of
 * making this one plugin rather than a transport helper.
 *
 * The HTTP route is registered only when a web server exists: a headless profile has no
 * `webServer`, and there the gateway still serves its queue and registry to other plugins, it
 * just has no inbound door. That is why `webServer` is read optionally instead of injected.
 *
 * @module @astronexus/dsh-plugin-gateway
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { DeviceStoreError, SqliteDeviceStore } from "@astronexus/dsh-domain/executor/device-store.ts";
import { SqliteUpdateStore, UpdateStoreError } from "@astronexus/dsh-domain/executor/update-store.ts";
import {
  clientUpdateSupport,
  updateJobAction,
} from "@astronexus/dsh-domain/executor/update-types.ts";
import {
  DeviceRouteError,
  deviceRouteCandidates,
  resolveDeviceRoutes,
} from "@astronexus/dsh-domain/executor/device-routes.ts";
import { AgentRegistry } from "@astronexus/dsh-domain/executor/registry.ts";
import { SqliteTaskStore } from "@astronexus/dsh-domain/executor/sqlite-store.ts";
import {
  MAX_ENROLL_BODY_BYTES,
  ProtocolError,
  bearerToken,
  parseEnrollRequest,
  parseEvent,
  parseHealth,
  parseHello,
  parseLog,
  parsePull,
  parseReport,
  parseUpdateReport,
  parseUpdateStatus,
  parseUpdateWait,
} from "@astronexus/dsh-domain/executor/protocol.ts";

import { GATEWAY_SERVICE, WORKSPACE_SERVICE } from "@astronexus/dsh-domain/executor/services.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";

import {
  fetchVerifiedClientReleases,
  loadClientReleaseSigningKeys,
} from "./client-releases.js";
import { clientUpdateApproval, clientUpdateTools } from "./client-update-tools.js";
import { methodOf, readJson, send } from "./http.js";
import { syncManagedRouteOverlay } from "./route-overlay.js";
import { SqliteTemporaryApiKeyStore } from "@astronexus/dsh-domain/credentials/temporary-api-key-store.ts";

/** Stable Loader identity. */
const name = "astronexus-gateway";

/** Model tools are how the owner drives client updates in 0.2.5; `webServer` stays optional. */
const inject = ["tools"];

/** Methods the gateway itself owns. A plugin must not replace one of these through the hook. */
const BUILTIN_DEVICE_METHODS = new Set([
  "enroll",
  "hello",
  "pull",
  "health",
  "heartbeat",
  "cancel-wait",
  "report",
  "event",
  "log",
  "update-wait",
  "update-report",
  "update-status",
]);

/** Owner device-management API. Registered with the web server's default required auth. */
const OWNER_DEVICES_PATH = "/_astronexus/devices";
/** Owner task-management API: explicit stop for a queued or running delegation. */
const OWNER_TASKS_PATH = "/_astronexus/tasks";
const MAX_OWNER_BODY_BYTES = 16 * 1024;
const MAX_UPDATE_BODY_BYTES = 16 * 1024;
const DEFAULT_ROTATION_GRACE_MS = 10 * 60 * 1000;

/** Read a service without making it a hard activation requirement. */
function optionalService(ctx, service) {
  try {
    // `get` may be a real registry that knows nothing about property-style services
    // (a test harness, or a host that only sets ctx[name]); fall back before giving up.
    const viaGetter = typeof ctx.get === "function" ? ctx.get(service) : undefined;
    return viaGetter ?? ctx[service];
  } catch {
    return undefined;
  }
}

/**
 * Build the queue, the registry, the device store, and the plugin's service handle.
 * @param ctx - plugin context.
 * @param config - row configuration.
 */
function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const leaseTtlMs = Number(config.leaseTtlMs ?? 5 * 60 * 1000);
  const reapIntervalMs = Number(config.reapIntervalMs ?? 15_000);
  const staleAfterMs = Number(config.staleAfterMs ?? 5 * 60 * 1000);
  const rotationGraceMs = positiveNumber(config.rotationGraceMs, DEFAULT_ROTATION_GRACE_MS);
  const deviceStreamPollMs = positiveNumber(config.deviceStreamPollMs, 2000);
  const deviceStreamHeartbeatMs = positiveNumber(config.deviceStreamHeartbeatMs, 15_000);
  // The task board stream polls a cheap indexed snapshot; it follows the device stream
  // intervals when the task-specific knobs are unset so one deployment setting tunes both.
  const taskStreamPollMs = positiveNumber(
    config.taskStreamPollMs ?? config.deviceStreamPollMs,
    2000,
  );
  const taskStreamHeartbeatMs = positiveNumber(
    config.taskStreamHeartbeatMs ?? config.deviceStreamHeartbeatMs,
    15_000,
  );
  const clock = typeof config.now === "function" ? config.now : () => Date.now();
  const log = (...args) => {
    if (config.debug === true) console.error("[astronexus-gateway]", ...args);
  };
  // Tests/embedded hosts can point the generated overlay at a temporary directory. The official
  // image uses the `$DSH_HOME/device-routes.patch.yml` default created by its entrypoint.
  const routeOverlayOptions = {
    ...(typeof config.routeOverlayPath === "string" && config.routeOverlayPath !== ""
      ? { overlayPath: config.routeOverlayPath }
      : {}),
    ...(typeof config.routeDeploymentPatchPath === "string" &&
    config.routeDeploymentPatchPath !== ""
      ? { deploymentPatchPath: config.routeDeploymentPatchPath }
      : {}),
  };

  // 嵌入接缝：组合方（组合部署或测试）可以把自己的队列与注册表交进来，
  // 这时网关只负责协议、不负责生命周期。默认自己建，自己管。
  const embedded = optionalService(ctx, "astronexus");
  // With an embedded queue and no explicit path, never touch the real home database: tests and
  // minimal hosts get an in-memory device store unless they name a file.
  const dbPath = config.dbPath || (embedded === undefined ? join(home, "memory", "memory.db") : ":memory:");
  const tasks = embedded?.tasks ?? new SqliteTaskStore(dbPath, { leaseTtlMs });
  const agents = embedded?.agents ?? new AgentRegistry([], { leaseTtlMs });

  // Conversation-scoped temporary credentials and their append-only audit. The gateway owns
  // the store and re-validates the model whitelist from its own config; a missing/empty
  // whitelist refuses every request. Delivery/revocation transport comes in a later step.
  const temporaryKeys = new SqliteTemporaryApiKeyStore(dbPath, {
    now: clock,
    providerConfig: config.temporaryApiKey,
    ...(config.temporaryApiKey?.ttlMs === undefined ? {} : { ttlMs: config.temporaryApiKey.ttlMs }),
  });
  ctx.effect(() => () => {
    try {
      temporaryKeys.close();
    } catch {
      // Closing an already-closed store is not worth failing shutdown for.
    }
  });

  // Shared append-only audit for owner-visible decisions made by cloud plugins that do not
  // own a database connection of their own (for example device delegation submissions).
  const sessionOpsAudit = new SqliteSessionOpsAuditStore(dbPath, { now: clock });
  ctx.effect(() => () => {
    sessionOpsAudit.close().catch(() => {});
  });
  const handleTemporaryKeyRequest = (request) => {
    if (disposed || request?.kind !== "temporary-api-key/issue-request") return;
    try {
      const scenario = request.scenario === "subagent" ? "subagent" : "user";
      temporaryKeys.issue({
        conversationId: request.sessionId,
        provider: request.provider,
        model: request.model,
        actor: typeof request.actor === "string" && request.actor.trim() !== ""
          ? request.actor
          : "astronexus-runtime",
        actorRole: "system",
        scenario,
        reason: request.reason === "no-usable-key" ? "NO_LOCAL_KEY" : String(request.reason ?? ""),
      });
      // The raw token is intentionally not logged or emitted; delivery is a later step.
    } catch (error) {
      log("temporary key issuance failed:", error?.code ?? "error");
    }
  };
  // The upstream provider key follows the same `apiKeyEnv` route as llm-pi-ai. The credentials
  // service exposes only an async `resolve`, while this synchronous resolver cannot await it;
  // read the configured environment variable instead and fail closed when it is absent/blank.
  const upstreamApiKeyFor = (provider) => {
    try {
      const providerConfig = config.temporaryApiKey;
      const providers =
        providerConfig && typeof providerConfig === "object" ? providerConfig.providers : undefined;
      const route =
        providers && typeof providers === "object" ? providers[provider] : undefined;
      const envName =
        route && typeof route.apiKeyEnv === "string" ? route.apiKeyEnv.trim() : "";
      if (envName === "") return undefined;
      const value = process.env[envName];
      return typeof value === "string" && value.trim() !== "" ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const resolveTemporaryKeyForSession = (sessionId, provider, model) => {
    if (disposed) return undefined;
    if (typeof sessionId !== "string" || sessionId.trim() === "") return undefined;
    try {
      const record = temporaryKeys.findActive(sessionId);
      if (record === undefined) return undefined;
      if (
        typeof provider === "string" &&
        provider.trim() !== "" &&
        record.provider !== provider
      ) {
        return undefined;
      }
      if (
        typeof model === "string" &&
        model.trim() !== "" &&
        !record.allowedModels.includes(model)
      ) {
        return undefined;
      }
      const apiKey = upstreamApiKeyFor(record.provider);
      if (apiKey === undefined) return undefined;
      // Never log or audit the resolved secret; it is returned to the caller only.
      return { apiKey, keyId: record.keyId, expiresAt: record.expiresAt };
    } catch (error) {
      log("temporary key resolution failed:", error?.code ?? "error");
      return undefined;
    }
  };
  const revokeSessionTemporaryKeys = (id, reason) => {
    try {
      temporaryKeys.revoke(id, reason);
      // Task-scoped keys carry the originating session as their parent. Closing that session
      // invalidates every task key it spawned, even if the task has not reported yet.
      temporaryKeys.revokeByParentConversation(id, reason);
    } catch (error) {
      log("temporary key revocation failed:", error?.code ?? "error");
    }
  };
  const handleSessionDisposed = (session) => {
    if (disposed) return;
    const id = typeof session === "string" ? session : session?.id;
    if (typeof id !== "string" || id.trim() === "") return;
    revokeSessionTemporaryKeys(id, "session-disposed");
  };
  // Permanent session deletion also ends any standing temporary credential. The session may
  // never have been live enough to emit session/disposed, so patch 0003's session/removed is a
  // separate close path.
  const handleSessionRemoved = (sessionId) => {
    if (disposed) return;
    if (typeof sessionId !== "string" || sessionId.trim() === "") return;
    revokeSessionTemporaryKeys(sessionId, "session-removed");
  };
  if (typeof ctx.on === "function") {
    const register = () => {
      const offIssue = ctx.on("temporary-api-key/issue-request", handleTemporaryKeyRequest);
      const offDisposed = ctx.on("session/disposed", handleSessionDisposed);
      const offRemoved = ctx.on("session/removed", handleSessionRemoved);
      return () => {
        if (typeof offIssue === "function") offIssue();
        if (typeof offDisposed === "function") offDisposed();
        if (typeof offRemoved === "function") offRemoved();
      };
    };
    if (typeof ctx.effect === "function") ctx.effect(register);
    else register();
  }

  // Device identity always has a store, even when the task queue is embedded. A composition that
  // owns its own device store may inject it; otherwise this plugin owns and closes it.
  const ownsDeviceStore = embedded?.deviceStore === undefined;
  const deviceStore = embedded?.deviceStore ?? new SqliteDeviceStore(dbPath, {
    now: clock,
    leaseTtlMs,
    ...(config.pairingCodeTtlMs === undefined
      ? {}
      : { pairingCodeTtlMs: positiveNumber(config.pairingCodeTtlMs, 10 * 60 * 1000) }),
  });
  // Update jobs/catalog/audit share memory.db but own separate tables. The store only receives
  // verified release records and device snapshots; it never accepts a URL/command/profile.
  const updateStore = new SqliteUpdateStore(dbPath, {
    now: clock,
    jobTtlMs: positiveNumber(config.updateJobTtlMs, 30 * 60 * 1000),
  });
  ctx.effect(() => () => {
    try {
      updateStore.close();
    } catch {
      // Closing an already-closed store is not worth failing shutdown for.
    }
  });
  // The owner approval pipeline turns these asks into the approval box. Without an answerer
  // (headless/no owner) DSH's approval seam fails closed, so the mutating tool bodies never run.
  if (typeof ctx.on === "function") {
    const registerApproval = () =>
      ctx.on("tools/pre-execute", async (exec, next) => {
        const decision = clientUpdateApproval(exec);
        return decision === undefined ? next() : decision;
      });
    if (typeof ctx.effect === "function") ctx.effect(registerApproval);
    else registerApproval();
  }
  // Tool-first update control: the same stores and validation the owner HTTP route uses, with
  // read-only tools ungated and the two mutating tools gated by the approval hook above.
  if (ctx.tools !== undefined && typeof ctx.tools.register === "function") {
    for (const tool of clientUpdateTools({ updateStore, deviceStore, clock })) {
      if (typeof ctx.effect === "function") ctx.effect(() => ctx.tools.register(tool));
      else ctx.tools.register(tool);
    }
  }
  const clientReleaseSigning = loadClientReleaseSigningKeys(config);
  if (clientReleaseSigning.error !== null) {
    log("client release signing keys:", clientReleaseSigning.error);
  }
  const clientReleaseFetch =
    typeof config.clientReleaseFetch === "function" ? config.clientReleaseFetch : globalThis.fetch;
  const clientReleaseMaxTarballBytes = positiveNumber(
    config.clientReleaseMaxTarballBytes,
    64 * 1024 * 1024,
  );
  // Last independent health report per device, exposed in the owner/CLI device view. This is
  // runtime observability, not identity: it is intentionally kept out of the durable device row
  // and is cleared naturally when the process restarts.
  const deviceHealth = new Map();

  // Deployment-only fields the identity store does not carry. The store is authoritative for
  // identity/capabilities/limits; `trusted` and `projectId` stay deployment policy, overlaid by
  // agentId so a store rebuild does not silently drop them.
  const configuredAgents = Array.isArray(config.agents) ? config.agents : [];
  const embeddedAgents = embedded?.agents;
  const embeddedDescriptors =
    embeddedAgents && typeof embeddedAgents.list === "function" ? embeddedAgents.list() : [];
  const configuredIds = new Set();
  const extras = new Map();
  const trustedAllow = new Map();
  for (const agent of configuredAgents) {
    if (!agent || typeof agent !== "object" || typeof agent.agentId !== "string") continue;
    configuredIds.add(agent.agentId);
    extras.set(agent.agentId, {
      projectId: agent.projectId,
      trusted: agent.trusted,
      online: agent.online,
    });
    if (agent.allow !== undefined) trustedAllow.set(agent.agentId, agent.allow);
  }
  for (const descriptor of embeddedDescriptors) {
    if (!extras.has(descriptor.agentId)) {
      extras.set(descriptor.agentId, {
        projectId: descriptor.projectId,
        trusted: descriptor.trusted,
      });
    }
  }

  // Import what the deployment config used to be the only record of. The store skips every
  // agentId that already has a row, so a rename/revocation survives the next boot.
  const derivedAgents = embeddedDescriptors
    .filter((descriptor) => !configuredIds.has(descriptor.agentId))
    .map((descriptor) => ({
      agentId: descriptor.agentId,
      kind: descriptor.kind,
      label: descriptor.label,
      declared: descriptor.declared,
      allow: descriptor.allow,
      maxConcurrency: descriptor.maxConcurrency,
      leaseTtlMs: descriptor.leaseTtlMs,
      ...(descriptor.version === undefined ? {} : { version: descriptor.version }),
    }));
  // Deployment config predates the device store and defaulted an agent without `kind` to `dsh`.
  // Keep that default on the import path so a running deployment does not turn its executors into
  // devices merely because the durable record now supplies the kind.
  const configuredForImport = configuredAgents.map((agent) => ({
    ...agent,
    kind: agent.kind ?? "dsh",
  }));
  const imported = deviceStore.importStaticDevices(
    {
      ...(config.tokens === undefined ? {} : { tokens: config.tokens }),
      agents: [...configuredForImport, ...derivedAgents],
    },
    clock(),
  );
  log(
    "static devices:",
    imported.imported.length,
    "imported,",
    imported.skipped.length,
    "already known",
  );

  /**
   * Rebuild/refresh the in-memory roster from the store. Identity, capabilities and limits come
   * from the device row; reachability is runtime state. At startup a configured static agent keeps
   * the deployment's `online` override / kind default (the pre-C1 behaviour), an embedded registry
   * keeps its reachability, and a freshly paired device starts offline until its hello. Later
   * passes preserve reachability and only pick up identity/config changes from the owner API/CLI.
   */
  const reconcileRegistry = (startup, devices) => {
    const active = new Set();
    for (const device of devices ?? deviceStore.listDevices(clock())) {
      if (device.status !== "active") continue;
      active.add(device.agentId);
      const existing = agents.get(device.agentId);
      const extra = extras.get(device.agentId);
      let online;
      if (startup) {
        if (extra && extra.online !== undefined) online = extra.online;
        else if (existing !== undefined) online = undefined;
        else if (device.source === "paired") online = false;
      } else {
        online = existing === undefined ? false : undefined;
      }
      agents.upsert({
        ...deviceToAgentConfig(device, extra),
        ...(online === undefined ? {} : { online }),
      });
    }
    for (const agent of agents.list()) {
      if (!active.has(agent.agentId)) agents.remove(agent.agentId);
    }
  };
  const startupDevices = deviceStore.listDevices(clock());
  reconcileRegistry(true, startupDevices);

  /** Apply one device row to the roster. Used after enrollment (new or re-paired devices). */
  const syncDeviceToRegistry = (device, online) => {
    if (device.status !== "active") {
      agents.remove(device.agentId);
      return;
    }
    agents.upsert({
      ...deviceToAgentConfig(device, extras.get(device.agentId)),
      ...(online === undefined ? {} : { online }),
    });
  };

  /**
   * Extra methods device-side plugins may expose over the same authenticated route.
   *
   * The permission channel is device → cloud and needs the same executor token mapping as
   * hello/pull, but it is not part of the queue protocol. This hook is deliberately narrow:
   * one named method, one handler, no new transport and no cloud tool surface.
   */
  const deviceMethods = new Map();

  // Listeners another plugin (permission) can register so a device revocation also withdraws its
  // grants and pending requests. The gateway does not touch permission rows itself.
  const revocationListeners = new Set();
  // Per-process delivery marker: agentId -> the revokedAt that was already announced. Keying by
  // revokedAt means a re-paired device that is revoked again (a new timestamp) is announced again,
  // while the same revoked row is skipped by every later reaper pass.
  const notifiedRevocations = new Map();
  let disposed = false;

  /** The event shape shared by owner-API and reconciliation notifications. Never any credential. */
  const revocationEvent = (device, fallbackReason, now) => ({
    agentId: device.agentId,
    label: device.label,
    kind: device.kind,
    source: device.source,
    revokedAt: device.revokedAt ?? now,
    reason: device.revokeReason ?? fallbackReason,
  });

  const notifyDeviceRevoked = async (event) => {
    if (disposed) return;
    for (const listener of [...revocationListeners]) {
      if (disposed) return;
      try {
        await listener(event);
      } catch {
        // One listener's failure must not block the owner response or the other listeners.
        log("device revocation listener failed");
      }
    }
  };

  // Announce one committed store revocation and remember it. If no listener exists yet, nothing
  // received the event, so it stays unmarked and a later reconciliation pass (or a listener
  // registration) delivers it.
  const notifyRevocation = async (device, fallbackReason) => {
    if (disposed || revocationListeners.size === 0) return;
    notifiedRevocations.set(device.agentId, device.revokedAt ?? 0);
    await notifyDeviceRevoked(revocationEvent(device, fallbackReason, clock()));
  };

  /**
   * Catch up revocations this process has not announced: a device revoked through the local CLI
   * or another process writes the store without calling this gateway's listeners. The caller may
   * pass an already-read device snapshot so the reaper reuses its registry read; otherwise the
   * store is read here. Only `status=revoked` rows are announced, each once per process.
   */
  const reconcileRevocations = async (devices) => {
    if (disposed || revocationListeners.size === 0) return;
    let rows = devices;
    if (rows === undefined) {
      try {
        rows = deviceStore.listDevices(clock());
      } catch {
        log("device revocation reconciliation failed");
        return;
      }
    }
    const pending = [];
    for (const device of rows) {
      if (device.status !== "revoked") {
        // The row was re-paired; a later revocation is a new event and must be announced.
        notifiedRevocations.delete(device.agentId);
        continue;
      }
      const stamp = device.revokedAt ?? 0;
      if (notifiedRevocations.get(device.agentId) === stamp) continue;
      notifiedRevocations.set(device.agentId, stamp);
      pending.push(revocationEvent(device, "device revoked", clock()));
    }
    for (const event of pending) {
      if (disposed) return;
      await notifyDeviceRevoked(event);
    }
  };

  // A device may have been revoked while this gateway was not running. If no listener has loaded
  // yet this is a no-op; registering the first listener catches the same rows up.
  void reconcileRevocations(startupDevices).catch(() => {
    log("device revocation reconciliation failed");
  });

  const deviceView = (device) => ({
    ...device,
    online: device.status === "active" && agents.get(device.agentId)?.online === true,
    ...(device.status === "active" && deviceHealth.has(device.agentId)
      ? { health: { ...deviceHealth.get(device.agentId) } }
      : {}),
    // Safe update summary for the owner list/SSE and any other directory consumer. It never
    // contains a report token, hash, URL, command, or profile.
    update: updateStore.deviceUpdateSummary(
      {
        agentId: device.agentId,
        kind: device.kind,
        status: device.status,
        version: device.version,
        dshVersion: device.dshVersion,
        declared: device.declared,
      },
      clock(),
    ),
  });

  /**
   * The one device→provider/tool mapping. The roster, owner/CLI views, and the deployment-config
   * generator all call this same domain function; only runtime reachability/effective
   * capabilities come from the live registry.
   */
  const resolveRoutes = () =>
    resolveDeviceRoutes(
      deviceRouteCandidates(deviceStore.listDevices(clock()), deviceStore.listRouteOverrides(), {
        online: (agentId) => agents.get(agentId)?.online === true,
        effective: (device) => agents.effective(device.agentId),
      }),
    );

  // Offline waiter seam: the device-provider waits on one device's directory/route state instead
  // of polling. Reachability and capabilities come from the registry's change events; route
  // enablement can also change in another process (CLI), so the resolved-route fingerprint is
  // compared on owner mutations and on each existing reconcile tick. A watcher is only told
  // "re-read", never "online": the directory stays the single source of truth for preflight.
  const deviceWatchers = new Map();
  const addDeviceWatcher = (agentId, listener) => {
    if (typeof agentId !== "string" || agentId === "") {
      throw new Error("device directory watcher needs an agentId");
    }
    if (typeof listener !== "function") {
      throw new Error("device directory watcher listener must be a function");
    }
    let listeners = deviceWatchers.get(agentId);
    if (listeners === undefined) {
      listeners = new Set();
      deviceWatchers.set(agentId, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = deviceWatchers.get(agentId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) deviceWatchers.delete(agentId);
    };
  };
  const notifyDeviceWatchers = (agentId, reason = "changed") => {
    if (disposed) return;
    const listeners = deviceWatchers.get(agentId);
    if (listeners === undefined) return;
    for (const listener of [...listeners]) {
      try {
        listener({ agentId, reason });
      } catch {
        log("device directory watcher failed");
      }
    }
  };
  const notifyAllDeviceWatchers = (reason = "changed") => {
    for (const agentId of [...deviceWatchers.keys()]) notifyDeviceWatchers(agentId, reason);
  };
  // Owner SSE streams subscribe here. The snapshot comparison lives in the stream itself, so
  // this signal may fire for any directory/route event without causing duplicate frames.
  const deviceDirectoryListeners = new Set();
  const subscribeDeviceDirectory = (listener) => {
    if (typeof listener !== "function") {
      throw new TypeError("device directory listener must be a function");
    }
    deviceDirectoryListeners.add(listener);
    return () => {
      deviceDirectoryListeners.delete(listener);
    };
  };
  const notifyDeviceDirectory = () => {
    if (disposed) return;
    for (const listener of [...deviceDirectoryListeners]) {
      try {
        listener();
      } catch {
        log("device directory listener failed");
      }
    }
  };
  const routeFingerprints = new Map();
  let routeFingerprintsSeeded = false;
  let routeOverlayDirty = true;
  const routeFingerprint = (route) =>
    JSON.stringify([
      route.status,
      route.enabled,
      route.enablement,
      route.advertised,
      route.online,
      route.effective,
      route.requires,
      route.providerName,
      route.toolName,
      route.label,
  ]);
  const publishRouteChanges = () => {
    notifyDeviceDirectory();
    let routes;
    try {
      routes = resolveRoutes();
    } catch (error) {
      // If the mapping is broken nobody can preflight it either; wake waiters so they re-read and
      // report the mapping error instead of silently sitting until their timeout.
      log(
        "device route watch unavailable:",
        error instanceof DeviceRouteError ? error.code : "mapping error",
      );
      notifyAllDeviceWatchers("changed");
      return;
    }
    const seen = new Set();
    for (const route of routes) {
      seen.add(route.agentId);
      const fingerprint = routeFingerprint(route);
      const previous = routeFingerprints.get(route.agentId);
      routeFingerprints.set(route.agentId, fingerprint);
      if (routeFingerprintsSeeded && previous !== fingerprint) {
        notifyDeviceWatchers(route.agentId, "changed");
        routeOverlayDirty = true;
      }
    }
    for (const agentId of [...routeFingerprints.keys()]) {
      if (seen.has(agentId)) continue;
      routeFingerprints.delete(agentId);
      if (routeFingerprintsSeeded) {
        notifyDeviceWatchers(agentId, "changed");
        routeOverlayDirty = true;
      }
    }
    routeFingerprintsSeeded = true;
    if (routeOverlayDirty) {
      try {
        const synced = syncManagedRouteOverlay(routes, {
          env: process.env,
          ...routeOverlayOptions,
          onlyIfExists: true,
        });
        if (synced.written) log("device route overlay updated:", synced.overlayPath);
        routeOverlayDirty = false;
      } catch (error) {
        log(
          "device route overlay sync failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  };
  // Seed without notifying: no watcher may be registered before the service exists anyway.
  publishRouteChanges();
  if (typeof agents.onChange === "function") {
    const disposeRegistryChanges = agents.onChange(() => publishRouteChanges());
    if (typeof disposeRegistryChanges === "function") {
      ctx.effect(() => disposeRegistryChanges);
    }
  }

  /**
   * The one handle every device-facing plugin reads: the task queue, the device registry, and the
   * read-only device directory. Plugins delegate whole tasks through `tasks`; there is no
   * cloud-side per-tool request path.
   */
  const service = {
    tasks,
    agents,
    /** Append-only session-ops audit shared by owner APIs and cloud delegation plugins. */
    sessionOpsAudit: {
      record: (input) => sessionOpsAudit.record(input),
      list: (options) => sessionOpsAudit.list(options),
    },
    devices: {
      list() {
        return deviceStore.listDevices(clock()).map(deviceView);
      },
      get(agentId) {
        const device = deviceStore.getDevice(agentId, clock());
        return device === undefined ? undefined : deviceView(device);
      },
      routes() {
        return resolveRoutes();
      },
      /**
       * Subscribe to changes that may affect this device's directory/route state. The listener
       * re-reads `get`/`routes`; it is fired for online/offline, capability and enrollment
       * changes, revocation, route enablement and gateway shutdown. Dispose on timeout, abort or
       * success; a late event after disposal is impossible.
       */
      watch(agentId, listener) {
        return addDeviceWatcher(agentId, listener);
      },
    },
    leaseTtlMs,
    staleAfterMs,
    /** Whether this deployment can accept inbound device connections at all. */
    inbound: false,
    /**
     * Register one additional device-facing method on this route.
     *
     * The handler receives the token-authenticated agentId and the parsed body and returns the
     * `result` of `{ok:true,result}`. It must not answer or expose human credentials. The call is
     * scoped to the caller's lifetime; dispose the returned function when the plugin unloads.
     * @param name - single path segment, e.g. `permission.authorize`.
     * @param handler - async (context) => result.
     * @returns disposer that removes exactly this registration.
     */
    registerDeviceMethod(name, handler) {
      if (typeof name !== "string" || name === "" || name.includes("/")) {
        throw new Error(`invalid device method name: ${String(name)}`);
      }
      if (BUILTIN_DEVICE_METHODS.has(name)) {
        throw new Error(`device method is reserved by the gateway: ${name}`);
      }
      if (typeof handler !== "function") throw new Error(`device method ${name} needs a handler`);
      if (deviceMethods.has(name)) throw new Error(`device method already registered: ${name}`);
      deviceMethods.set(name, handler);
      return () => {
        if (deviceMethods.get(name) === handler) deviceMethods.delete(name);
      };
    },
    /**
     * Be told after the owner revokes a device. The event contains no credentials. Errors in a
     * listener are logged and ignored; the revocation itself has already committed.
     */
    registerDeviceRevocationListener(listener) {
      if (typeof listener !== "function") {
        throw new Error("device revocation listener must be a function");
      }
      revocationListeners.add(listener);
      // A listener often loads after the gateway (the permission plugin does). Catch it up on
      // revocations recorded before it existed instead of waiting a reaper interval; already
      // announced rows are skipped by the per-process marker.
      void reconcileRevocations().catch(() => {
        log("device revocation reconciliation failed");
      });
      return () => {
        revocationListeners.delete(listener);
      };
    },
    /** Conversation-scoped temporary credentials (cloud-managed store; delivery later). */
    temporaryKeys: {
      issue: (input) => temporaryKeys.issue(input),
      getKey: (keyId) => temporaryKeys.getKey(keyId),
      listKeys: (conversationId) => temporaryKeys.listKeys(conversationId),
      listAudit: (conversationId) => temporaryKeys.listAudit(conversationId),
      allowedModels: () => temporaryKeys.allowedModels(),
      /**
       * Resolve the live temporary key for a conversation to its upstream provider key.
       * Fails closed (undefined) when no live key matches, the provider/model does not match
       * the issued scope, or the upstream key is not configured. Never logs the secret.
       */
      resolveForSession: (sessionId, provider, model) =>
        resolveTemporaryKeyForSession(sessionId, provider, model),
      ttlMs: temporaryKeys.activeTtlMs,
    },
  };

  // Device roster: one tool per device, distilled from the same mapping the owner API/CLI and
  // the deployment generator use. It is dynamic (read at prompt-render time) so an offline/
  // revoked/re-paired device is reflected without restarting the gateway. A profile without a
  // system prompt service simply skips this.
  const registerRoster = (host) => {
    const systemPrompt = host.systemPrompt;
    if (!systemPrompt || typeof systemPrompt.context !== "function") return;
    host.effect(() =>
      systemPrompt.context({
        name: "astronexus-devices",
        order: 1220,
        required: false,
        text: () => renderDeviceRoster(service, log),
      }),
    );
  };
  if (typeof ctx.inject === "function") {
    ctx.inject(["systemPrompt"], registerRoster);
  } else if (optionalService(ctx, "systemPrompt") !== undefined) {
    registerRoster(ctx);
  }

  // 测试或极简宿主可能没有 provide；此时网关仍可被嵌入方直接使用。
  // 名字来自 domain 的常量：提供方和消费方共用一个定义，改名不会再变成「静默不激活」。
  if (typeof ctx.provide === "function") {
    ctx.effect(() => ctx.provide(GATEWAY_SERVICE, service));
  }

  // Close the stores last: the reaper below is cleared first, so no write races the close.
  // An embedded queue belongs to its owner; closing it here would pull it out from under them.
  if (embedded === undefined) {
    ctx.effect(() => () => {
      tasks.close().catch(() => {});
    });
  }
  if (ownsDeviceStore) {
    ctx.effect(() => () => {
      try {
        deviceStore.close();
      } catch {
        // Closing an already-closed store is not worth failing shutdown for.
      }
    });
  }

  const timer = setInterval(() => {
    const now = Date.now();
    let devices;
    try {
      // One store read serves both the roster and the revocation catch-up pass.
      devices = deviceStore.listDevices(clock());
    } catch {
      log("device store reconciliation failed");
    }
    if (devices !== undefined) {
      try {
        // The CLI may rename/revoke in a different process; keep the roster aligned with the store.
        reconcileRegistry(false, devices);
      } catch {
        log("device roster reconciliation failed");
      }
      // A revocation written by another process never calls this process's listeners.
      void reconcileRevocations(devices).catch(() => {
        log("device revocation reconciliation failed");
      });
    }
    // Stale devices stop being routing candidates in the same pass that reclaims their leases.
    const dropped = agents.expireStale(now, staleAfterMs);
    if (dropped.length > 0) log("offline:", dropped.map((agent) => agent.agentId).join(","));
    // Route overrides can be changed by the CLI in another process; the fingerprint comparison
    // notices them here (and on owner mutations immediately) without polling from the waiter.
    publishRouteChanges();
    try {
      updateStore.expireJobs(now);
    } catch {
      log("update job expiry failed");
    }
    tasks.reapExpired(now).then(
      (reaped) => {
        if (reaped.length > 0) log("reaped", reaped.length);
        for (const task of reaped) {
          if (task.state !== "done" && task.state !== "failed" && task.state !== "cancelled") continue;
          try {
            temporaryKeys.revoke(`task:${task.taskId}`, "task-terminal");
          } catch (error) {
            log("temporary key task-terminal revocation failed:", error?.code ?? "error");
          }
          closeTaskPermissions(task.taskId);
        }
      },
      (error) => log("reap error", error && error.message ? error.message : error),
    );
  }, reapIntervalMs);
  if (typeof timer.unref === "function") timer.unref();
  ctx.effect(() => () => clearInterval(timer));
  ctx.effect(() => () => {
    // Shutdown must not deliver a revocation after listeners and stores have been torn down.
    notifyAllDeviceWatchers("shutdown");
    disposed = true;
    deviceWatchers.clear();
    deviceDirectoryListeners.clear();
    revocationListeners.clear();
  });

  /**
   * The inbound route needs a web server; a headless profile has none.
   *
   * `ctx.inject` is how this version of DSH expresses an optional dependency: the body runs when
   * the service exists and never otherwise. Reading `ctx.webServer` once during `apply` is NOT
   * equivalent, and this plugin paid for it — with no declared dependency the gateway activated
   * before the web server existed, read `undefined`, and never registered the route. The queue
   * looked healthy while every device got 405 on `hello` (2026-12-11).
   */
  /**
   * Task grants and undelivered requests have no meaning after the task ends. Called for a
   * terminal report, an owner cancel and tasks reaped as failed; the permission plugin is
   * optional so profiles without it keep working.
   */
  const closeTaskPermissions = (taskId) => {
    const permissions = optionalService(ctx, "astronexusPermissions");
    if (
      permissions === undefined
      || permissions === null
      || typeof permissions.closeTask !== "function"
    ) {
      return;
    }
    try {
      permissions.closeTask(taskId, "task-terminal");
    } catch (error) {
      log("permission task-terminal cleanup failed:", error?.message ?? "error");
    }
  };

  const registerInbound = (host) => {
    const webServer = host.webServer;
    if (!webServer || typeof webServer.register !== "function") return;
    service.inbound = true;
    const workspaceKeyIssuePolicy = (workspaceId) => {
      const workspaces = optionalService(ctx, WORKSPACE_SERVICE);
      if (
        workspaces === undefined
        || workspaces === null
        || typeof workspaces.workspacePolicy !== "function"
      ) {
        return undefined;
      }
      const policy = workspaces.workspacePolicy(workspaceId);
      return policy === undefined || policy === null ? undefined : policy.keyIssue;
    };
    host.effect(() =>
      webServer.register({
        kind: "prefix",
        path: String(config.path || "/_astronexus/executor").replace(/\/+$/, ""),
        // Devices authenticate with their executor bearer token, not a browser cookie, so the
        // route must admit anonymous requests; the handler still rejects every unknown token.
        auth: "anonymous",
        handler: inbound({
          config,
          service,
          log,
          deviceMethods,
          deviceStore,
          updateStore,
          clock,
          rotationGraceMs,
          trustedAllow,
          deviceHealth,
          temporaryKeys,
          upstreamApiKeyFor,
          workspaceKeyIssuePolicy,
          onTaskTerminal: closeTaskPermissions,
          onDeviceActivity: publishRouteChanges,
          onDeviceEnrolled: (device) => {
            syncDeviceToRegistry(device, false);
            publishRouteChanges();
          },
        }),
      }),
    );
    host.effect(() =>
      webServer.register({
        kind: "prefix",
        path: OWNER_DEVICES_PATH,
        // Defaults to required; be explicit so no device bearer token can ever be admitted here.
        auth: "required",
        handler: ownerDevices({
          config,
          service,
          log,
          deviceStore,
          updateStore,
          clock,
          notifyRevocation,
          onDirectoryChange: publishRouteChanges,
          subscribeDeviceDirectory,
          clientReleaseSigningKeys: clientReleaseSigning.keys,
          clientReleaseFetch,
          clientReleaseMaxTarballBytes,
          streamPollMs: deviceStreamPollMs,
          streamHeartbeatMs: deviceStreamHeartbeatMs,
        }),
      }),
    );
    host.effect(() =>
      webServer.register({
        kind: "prefix",
        path: OWNER_TASKS_PATH,
        // Same owner-only contract as the device API: no device bearer token may stop tasks.
        auth: "required",
        handler: ownerTasks({
          tasks,
          clock,
          log,
          temporaryKeys,
          onTaskTerminal: closeTaskPermissions,
          streamPollMs: taskStreamPollMs,
          streamHeartbeatMs: taskStreamHeartbeatMs,
        }),
      }),
    );
  };
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], registerInbound);
  } else if (optionalService(ctx, "webServer") !== undefined) {
    // A minimal host (a test harness) has no `inject`: treat the current context as the scope.
    registerInbound(ctx);
  } else {
    log("no web server: queue and registry stay available, inbound route not registered");
  }
}

/**
 * The inbound protocol handler.
 * @param options - gateway state.
 * @returns a `node:http` request handler.
 */
function inbound(options) {
  const {
    config,
    service,
    log,
    deviceMethods,
    deviceStore,
    updateStore,
    clock,
    rotationGraceMs,
    trustedAllow,
    deviceHealth,
    temporaryKeys,
    upstreamApiKeyFor,
    workspaceKeyIssuePolicy,
    onTaskTerminal,
    onDeviceActivity,
    onDeviceEnrolled,
  } = options;
  const basePath = String(config.path || "/_astronexus/executor").replace(/\/+$/, "");
  const pullTimeoutMs = Number(config.pullTimeoutMs ?? 15_000);
  const updateWaitTimeoutMs = positiveNumber(config.updateWaitTimeoutMs, pullTimeoutMs);
  const pollMs = Number(config.pollMs ?? 250);
  const tasks = service.tasks;
  const agents = service.agents;

  return (req, res) => {
    void dispatch(req, res).catch((error) => {
      log("unhandled", error && error.message ? error.message : error);
      if (!res.writableEnded) send(res, 500, { ok: false, error: { message: "internal error" } });
    });
  };

  function unauthorized(res) {
    // One message for unknown, expired, revoked and device-revoked tokens: no credential oracle.
    send(res, 401, { ok: false, error: { message: "device token is not valid" } });
  }

  function logAuthFailure(method, error) {
    if (error instanceof DeviceStoreError) log(method, "authentication failed:", error.code);
    else log(method, "authentication failed");
  }

  async function dispatch(req, res) {
    const method = methodOf(req.url, basePath);
    if (method === undefined) {
      send(res, 404, { ok: false, error: { message: "unknown method" } });
      return;
    }
    if (req.method !== "POST") {
      send(res, 405, { ok: false, error: { message: "POST only" } });
      return;
    }
    // Enrollment is the one anonymous operation: the pairing code is the credential. It is
    // validated and consumed atomically by the store; no bearer token is accepted or needed.
    if (method === "enroll") {
      await enroll(req, res);
      return;
    }
    // Job-token methods are deliberately outside the device-token path: a device bearer token
    // must never reach update-report/status, and a job token must never authenticate hello/pull.
    if (method === "update-report" || method === "update-status") {
      await handleJobTokenMethod(req, res, method);
      return;
    }

    const rawToken = bearerToken(req.headers.authorization);
    if (rawToken === undefined) {
      unauthorized(res);
      return;
    }
    let auth;
    try {
      auth = deviceStore.authenticateToken(rawToken, clock());
    } catch (error) {
      logAuthFailure(method, error);
      unauthorized(res);
      return;
    }
    const agentId = auth.device.agentId;
    try {
      // The store records usage separately from authentication so probes and real work differ.
      deviceStore.markTokenUsed(rawToken, clock());
    } catch (error) {
      logAuthFailure(method, error);
      unauthorized(res);
      return;
    }

    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      send(res, message === "payload too large" ? 413 : 400, { ok: false, error: { message } });
      return;
    }

    // A pull may stay open for a while; re-check the credential on each polling pass so a
    // revocation is observed while a request is already in flight.
    const revalidate = () => {
      try {
        deviceStore.authenticateToken(rawToken, clock());
        return true;
      } catch {
        return false;
      }
    };

    try {
      const extra = deviceMethods.get(method);
      let result;
      if (extra !== undefined) {
        result = await extra({ agentId, method, body });
      } else {
        switch (method) {
          case "hello":
            result = hello(agentId, body);
            break;
          case "pull":
            result = await pull(agentId, body, req, revalidate);
            break;
          case "health":
            result = health(agentId, body);
            break;
          case "heartbeat":
            result = await heartbeat(agentId, stringField(body, "leaseId"));
            break;
          case "cancel-wait":
            result = await cancelWait(agentId, body, req, revalidate);
            break;
          case "report": {
            const report = parseReport(body);
            if (report.taskId === "" || report.leaseId === "") {
              throw new ProtocolError("body", "incomplete");
            }
            const task = await tasks.report(report.leaseId, report.outcome, clock());
            if (task.state === "done" || task.state === "failed" || task.state === "cancelled") {
              try {
                temporaryKeys.revoke(`task:${task.taskId}`, "task-terminal");
              } catch (error) {
                log("temporary key task-terminal revocation failed:", error?.code ?? "error");
              }
              onTaskTerminal?.(task.taskId);
            }
            result = { accepted: true, state: task.state };
            break;
          }
          case "event": {
            const event = parseEvent(body);
            await tasks.appendEvent(event);
            // A progress event carrying text is by definition a rolling-log line; devices that
            // only speak `event` should not have to send the same sentence twice.
            if (event.kind === "progress" && typeof event.payload.text === "string") {
              const text = event.payload.text.trim();
              if (text !== "") {
                await tasks.appendLog({
                  taskId: event.taskId,
                  leaseId: event.leaseId,
                  at: event.at,
                  kind: "progress",
                  text: text.slice(0, 2000),
                });
              }
            }
            result = { accepted: true };
            break;
          }
          case "log": {
            const entry = parseLog(body);
            await tasks.appendLog(entry);
            result = { accepted: true };
            break;
          }
          case "update-wait":
            result = await updateWait(agentId, body, req, revalidate);
            break;
          default:
            send(res, 404, { ok: false, error: { message: "unknown method" } });
            return;
        }
      }
      // Reachability changes on hello/pull/health/heartbeat must wake directory waiters even on
      // hosts whose embedded registry has no change subscription.
      if (
        typeof onDeviceActivity === "function" &&
        (method === "hello" ||
          method === "pull" ||
          method === "health" ||
          method === "heartbeat" ||
          method === "cancel-wait" ||
          method === "update-wait")
      ) {
        onDeviceActivity();
      }
      sendSuccess(res, agentId, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A dead credential, revoked mid-request or in a long poll, is still a 401.
      if (
        error instanceof DeviceStoreError &&
        (error.code === "token-unknown" ||
          error.code === "token-revoked" ||
          error.code === "token-expired" ||
          error.code === "device-revoked" ||
          error.code === "device-not-found")
      ) {
        logAuthFailure(method, error);
        unauthorized(res);
        return;
      }
      // A hello that claims another device's identity is an authorization mismatch, not a
      // malformed frame: reject it without touching the roster or the device record.
      if (
        error instanceof ProtocolError &&
        error.field === "agentId" &&
        /does not match the authenticated device/.test(message)
      ) {
        send(res, 403, { ok: false, error: { message: "agentId does not match the authenticated device" } });
        return;
      }
      log(method, "rejected:", message);
      // A stale lease or an unknown task is a client-side fact, not a server fault.
      if (/lease is not live|task not found|does not own task/.test(message)) {
        send(res, 200, { ok: true, result: { accepted: false, reason: message } });
        return;
      }
      send(res, 400, { ok: false, error: { message } });
    }
  }

  /**
   * A successful authenticated response. If the owner asked for rotation, this response is the
   * moment the new token is handed to the device — at the JSON top level, never inside `result`,
   * where a device plugin or worker-facing bridge could mistake it for task data. The old token
   * keeps working until the device authenticates with the new one (or the grace window closes).
   */
  function sendSuccess(res, agentId, result) {
    const rotation = issueRequestedRotation(agentId);
    send(res, 200, {
      ok: true,
      result,
      ...(rotation === undefined
        ? {}
        : { rotationToken: rotation.token, rotationGraceUntil: rotation.graceUntil }),
    });
  }

  function issueRequestedRotation(agentId) {
    const now = clock();
    const device = deviceStore.getDevice(agentId, now);
    if (device === undefined || device.status !== "active") return undefined;
    // Only an operator's outstanding request triggers issuance. A pending token means the device
    // already received one; issueRotationToken would refuse anyway, and the raw value cannot be
    // recovered. Wait for the device to pick it up or for the grace window to close.
    if (device.rotationRequestedAt === null || device.rotationPending) return undefined;
    try {
      const issued = deviceStore.issueRotationToken(agentId, now, rotationGraceMs);
      log("rotation token issued for", agentId);
      return issued;
    } catch (error) {
      if (error instanceof DeviceStoreError) {
        log("rotation issued failed:", error.code);
        return undefined;
      }
      throw error;
    }
  }

  /**
   * update-report/update-status are authenticated by the one-time job token, not the device
   * token. The token is scoped to exactly one job; the body's jobId must name that same job.
   */
  async function handleJobTokenMethod(req, res, method) {
    const rawToken = bearerToken(req.headers.authorization);
    if (rawToken === undefined) {
      unauthorized(res);
      return;
    }
    let tokenJob;
    try {
      tokenJob = updateStore.authenticateJobToken(rawToken, clock());
    } catch (error) {
      if (error instanceof UpdateStoreError && error.code === "token-invalid") {
        unauthorized(res);
        return;
      }
      if (error instanceof UpdateStoreError && error.code === "invalid-input") {
        unauthorized(res);
        return;
      }
      throw error;
    }
    let body;
    try {
      body = await readJson(req, MAX_UPDATE_BODY_BYTES);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      send(res, message === "payload too large" ? 413 : 400, {
        ok: false,
        error: { message: message === "payload too large" ? "payload too large" : "invalid json" },
      });
      return;
    }
    try {
      if (method === "update-report") {
        const report = parseUpdateReport(body);
        const job = updateStore.report(report.jobId ?? tokenJob.jobId, rawToken, report, clock());
        send(res, 200, { ok: true, result: { accepted: true, state: job.state } });
        return;
      }
      const status = parseUpdateStatus(body);
      const job = updateStore.status(status.jobId ?? tokenJob.jobId, rawToken, clock());
      send(res, 200, {
        ok: true,
        result: {
          state: job.state,
          action: updateJobAction(job.state),
          targetVersion: job.targetVersion,
          fromVersion: job.fromVersion,
          reason: job.reason,
          lastResult: job.lastResult,
          expiresAt: job.expiresAt,
          updatedAt: job.updatedAt,
        },
      });
    } catch (error) {
      if (error instanceof ProtocolError) {
        send(res, 400, { ok: false, error: { message: error.message } });
        return;
      }
      if (error instanceof UpdateStoreError) {
        if (error.code === "token-invalid") {
          unauthorized(res);
          return;
        }
        const status =
          error.code === "state-transition" ||
          error.code === "not-active" ||
          error.code === "conflict" ||
          error.code === "cancel-after-acceptance"
            ? 409
            : 400;
        send(res, status, {
          ok: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }
      throw error;
    }
  }

  async function enroll(req, res) {
    let body;
    try {
      body = await readJson(req, MAX_ENROLL_BODY_BYTES);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const tooLarge = message === "payload too large";
      send(res, tooLarge ? 413 : 400, {
        ok: false,
        error: { message: tooLarge ? "payload too large" : "invalid json" },
      });
      return;
    }
    let parsed;
    try {
      parsed = parseEnrollRequest(body);
    } catch (error) {
      log("enroll", "rejected:", error instanceof ProtocolError ? error.field : "invalid request");
      send(res, 400, { ok: false, error: { message: "invalid enrollment request" } });
      return;
    }
    let redeemed;
    try {
      redeemed = deviceStore.redeemPairingCode(
        parsed.code,
        {
          ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
          ...(parsed.declared === undefined ? {} : { declared: parsed.declared }),
          ...(parsed.maxConcurrency === undefined
            ? {}
            : { maxConcurrency: parsed.maxConcurrency }),
          ...(parsed.leaseTtlMs === undefined ? {} : { leaseTtlMs: parsed.leaseTtlMs }),
          ...(parsed.version === undefined ? {} : { version: parsed.version }),
          ...(parsed.dshVersion === undefined ? {} : { dshVersion: parsed.dshVersion }),
        },
        clock(),
      );
    } catch (error) {
      if (error instanceof DeviceStoreError) {
        // Unknown, used, expired, and mismatched codes all look the same to an unauthenticated
        // caller; logging the store code must not include the raw code or a device identifier.
        log("enroll", "rejected:", error.code);
        if (error.code === "invalid-input") {
          send(res, 400, { ok: false, error: { message: "invalid enrollment request" } });
          return;
        }
        send(res, 401, {
          ok: false,
          error: { code: "enrollment_failed", message: "pairing code is not valid or has expired" },
        });
        return;
      }
      throw error;
    }
    // The new device can appear in the roster immediately, but stays offline until its hello.
    onDeviceEnrolled(redeemed.device);
    const device = redeemed.device;
    send(res, 200, {
      ok: true,
      result: {
        agentId: device.agentId,
        token: redeemed.token.token,
        tokenExpiresAt: redeemed.token.expiresAt,
        label: device.label,
        kind: device.kind,
        declared: device.declared,
        allow: device.allow,
        maxConcurrency: device.maxConcurrency,
        leaseTtlMs: device.leaseTtlMs,
        ...(device.version === null ? {} : { version: device.version }),
      },
    });
  }

  function hello(agentId, body) {
    const parsed = parseHello(body);
    // The body's self-claimed id is never trusted. Older runners send it for compatibility, so it
    // is accepted only when it matches the bearer token's identity.
    if (parsed.agentId !== undefined && parsed.agentId !== agentId) {
      throw new ProtocolError("agentId", "does not match the authenticated device");
    }
    const descriptor = agents.get(agentId);
    if (!descriptor) {
      return { accepted: false, granted: [], leaseTtlMs: service.leaseTtlMs, reason: "unknown executor" };
    }
    if (parsed.kind !== descriptor.kind) {
      return {
        accepted: false,
        granted: [],
        leaseTtlMs: service.leaseTtlMs,
        reason: `kind mismatch: configured ${descriptor.kind}, declared ${parsed.kind}`,
      };
    }
    const now = clock();
    const reportedAllow = trustedAllow.get(agentId);
    const device = deviceStore.markHello(
      agentId,
      {
        kind: parsed.kind,
        declared: parsed.declared,
        // A missing maxConcurrency means "no news"; a present one is a device limit we persist.
        ...(hasField(body, "maxConcurrency") ? { maxConcurrency: parsed.maxConcurrency } : {}),
        ...(parsed.version === undefined ? {} : { version: parsed.version }),
        ...(parsed.dshVersion === undefined ? {} : { dshVersion: parsed.dshVersion }),
        // `allow` is deployment data from config only, never from the hello body.
        ...(reportedAllow === undefined ? {} : { allow: reportedAllow }),
      },
      now,
    );
    // Keep the runtime roster in step with the durable record. Reachability is applied last:
    // a watcher woken by the online transition must see this hello's final capabilities, not the
    // pre-hello set while it is still being replaced. Otherwise an offline waiter can pass its
    // preflight against stale capabilities and enqueue work the device no longer declares.
    agents.setLimits(agentId, {
      maxConcurrency: device.maxConcurrency,
      leaseTtlMs: device.leaseTtlMs,
    });
    agents.setDeclared(agentId, device.declared);
    agents.setAllow(agentId, device.allow);
    agents.markSeen(agentId, now, device.version ?? undefined);
    // Success is confirmed by the device's new version in hello, never by the helper's report.
    if (parsed.version !== undefined) {
      try {
        updateStore.reconcileHello(agentId, parsed.version, now);
      } catch {
        log("update hello reconciliation failed");
      }
    }
    return { accepted: true, granted: [...agents.effective(agentId)], leaseTtlMs: device.leaseTtlMs };
  }

  async function pull(agentId, body, req, revalidate) {
    const { capacity } = parsePull(body);
    const descriptor = agents.get(agentId);
    if (!descriptor) throw new ProtocolError("agentId", "unknown executor");
    agents.markSeen(agentId, clock());

    const budget = Math.min(capacity, descriptor.maxConcurrency);
    const deadline = clock() + pullTimeoutMs;
    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    for (;;) {
      if (!revalidate()) {
        throw new DeviceStoreError("token-revoked", "device token is no longer valid");
      }
      // An active update job drains the device: do not claim new work until the job succeeds,
      // fails, rolls back, is cancelled, or expires. Queued tasks stay pending and run under
      // whichever version the device ends up on.
      if (updateStore.hasActiveJob(agentId, clock())) return { tasks: [] };
      const granted = await tasks.claim({
        agentId,
        capacity: budget,
        now: clock(),
        leaseTtlMs: descriptor.leaseTtlMs,
      });
      if (granted.length > 0) {
        const tasksWithKeys = [];
        for (const envelope of granted) {
          tasksWithKeys.push(await issueTaskTemporaryKey(agentId, envelope));
        }
        return { tasks: tasksWithKeys };
      }
      if (closed || clock() >= deadline) return { tasks: [] };
      await sleep(Math.min(pollMs, Math.max(0, deadline - clock())));
      if (closed) return { tasks: [] };
    }
  }

  /**
   * Offer a pending update job to an idle device. The device token authorizes the wait; a live
   * (running) task lease blocks the offer, because the helper must not replace files while a
   * task is executing. The report token is returned only here and only once per offer.
   */
  async function updateWait(agentId, body, req, revalidate) {
    parseUpdateWait(body);
    const descriptor = agents.get(agentId);
    if (!descriptor) throw new ProtocolError("agentId", "unknown executor");
    const now = clock();
    deviceStore.markSeen(agentId, now);
    agents.markSeen(agentId, now);
    const device = deviceStore.getDevice(agentId, now);
    const active = updateStore.getActiveJob(agentId, now);
    // A device that no longer announces automatic updater support must not be handed a job.
    if (device === undefined || clientUpdateSupport(device.declared) !== "auto") {
      if (active !== undefined) updateStore.failActiveJob(agentId, "updater-capability-lost", now);
      return { job: null };
    }
    if (active !== undefined && active.state !== "pending" && active.state !== "offered") {
      return { job: null };
    }
    const deadline = clock() + updateWaitTimeoutMs;
    let closed = false;
    req.on("close", () => {
      closed = true;
    });
    for (;;) {
      if (!revalidate()) {
        throw new DeviceStoreError("token-revoked", "device token is no longer valid");
      }
      // A running task is a live lease in practice: do not offer while it executes.
      const running = await tasks.list({
        agentId,
        states: ["running"],
        limit: 200,
      });
      if (running.length > 0) return { job: null };
      const offer = updateStore.offerJob(agentId, clock());
      if (offer !== null) {
        return { job: { ...offer.job, reportToken: offer.reportToken } };
      }
      if (closed || clock() >= deadline) return { job: null };
      await sleep(Math.min(pollMs, Math.max(0, deadline - clock())));
      if (closed) return { job: null };
    }
  }

  async function heartbeat(agentId, leaseId) {
    const now = clock();
    // Ownership is checked before extending anything. A device that learns another leaseId must
    // neither keep that lease alive nor mark itself seen by guessing it.
    const current = await tasks.getLease(leaseId);
    if (!current) {
      // A cancellation releases the lease so the runner can no longer report it. Still answer
      // the runner's next heartbeat explicitly: an owner cancellation is not a lost lease, and
      // an older runner will also abort because it sees `accepted: false`.
      const record = await tasks.getLeaseRecord(leaseId);
      if (record !== undefined && record.agentId === agentId) {
        const task = await tasks.get(record.taskId);
        if (task?.state === "cancelled") {
          return {
            accepted: false,
            reason: "task cancelled",
            cancel: cancelNotice(task),
          };
        }
      }
      throw new Error(`lease is not live: ${leaseId}`);
    }
    if (current.agentId !== agentId) {
      throw new ProtocolError("leaseId", "lease does not belong to this device");
    }
    const lease = await tasks.heartbeat(leaseId, now);
    // A healthy heartbeat is evidence the device is alive even when its task runs longer than
    // staleAfterMs. It happens only after the ownership check and a successful lease extension.
    agents.markSeen(agentId, now);
    return { accepted: true, expiresAt: lease.expiresAt };
  }

  /**
   * Hold a device's cancellation watch open for one task. A new runner calls this while the
   * local task runs, so an owner cancel reaches it without waiting for the next heartbeat.
   * Old gateways answer "unknown method"; old runners never call it and keep the heartbeat
   * path. The request is authorized by the device token and the exact lease/task pair.
   */
  async function cancelWait(agentId, body, req, revalidate) {
    const leaseId = stringField(body, "leaseId");
    const taskId = stringField(body, "taskId");
    const record = await tasks.getLeaseRecord(leaseId);
    if (!record) throw new ProtocolError("leaseId", "lease does not exist");
    if (record.agentId !== agentId) throw new ProtocolError("leaseId", "lease does not belong to this device");
    if (record.taskId !== taskId) throw new ProtocolError("leaseId", "lease does not belong to this task");
    agents.markSeen(agentId, clock());
    // Keep the watch shorter than the default client request timeout; the runner loops on a
    // normal timeout. This avoids a timeout race when both defaults are 15s.
    const deadline = clock() + Math.min(pullTimeoutMs, 10_000);
    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    for (;;) {
      if (!revalidate()) {
        throw new DeviceStoreError("token-revoked", "device token is no longer valid");
      }
      // Read the lease before the task. A cancel releases the lease and marks the task
      // cancelled in one transaction; reading the task after the lease closes the window
      // where a cancel lands between the two reads and would otherwise look terminal.
      const live = await tasks.getLease(leaseId);
      const task = await tasks.get(taskId);
      if (!task) throw new Error(`task not found: ${taskId}`);
      if (task.state === "cancelled") {
        return { cancel: cancelNotice(task) };
      }
      if (task.state === "done" || task.state === "failed") {
        return { cancel: null, terminal: true };
      }
      // A released/expired lease is no longer this runner's task; the heartbeat path owns
      // that decision (and can still observe a later cancellation). Do not turn it into a
      // second cancel signal here.
      if (!live) return { cancel: null, terminal: true };
      if (closed || clock() >= deadline) return { cancel: null };
      await sleep(Math.min(pollMs, Math.max(0, deadline - clock())));
      if (closed) return { cancel: null };
    }
  }

  function cancelNotice(task) {
    const reason =
      task.outcome?.kind === "cancelled" && task.outcome.reason !== ""
        ? task.outcome.reason
        : "task cancelled";
    return { taskId: task.taskId, reason };
  }

  /**
   * Independent liveness: record the runner's version and a small runtime summary, then mark it
   * seen. A malformed frame is rejected before anything is marked, exactly like a failed lease
   * heartbeat. This path never touches the task queue or any lease.
   */
  function health(agentId, body) {
    const report = parseHealth(body);
    const now = clock();
    deviceStore.markSeen(agentId, now, report.version);
    agents.markSeen(agentId, now, report.version);
    deviceHealth.set(agentId, {
      at: now,
      status: report.status,
      ...(report.version === undefined ? {} : { version: report.version }),
      ...(report.taskId === undefined ? {} : { taskId: report.taskId }),
      ...(report.taskStartedAt === undefined ? {} : { taskStartedAt: report.taskStartedAt }),
      ...(report.uptimeMs === undefined ? {} : { uptimeMs: report.uptimeMs }),
    });
    return { accepted: true, now };
  }

  /**
   * Issue the task-scoped upstream credential delivered with a claimed envelope. Each claim
   * (activation or retry) gets a fresh key: an existing live key for the same task is revoked
   * first. The raw upstream key travels only in the pull response and is never logged, audited,
   * or stored; a refusal is audited as a deny and leaves the task without a key.
   */
  async function issueTaskTemporaryKey(agentId, envelope) {
    const task = await tasks.get(envelope.taskId);
    if (task === undefined) return envelope;
    const conversationId = `task:${task.taskId}`;
    const model = typeof task.model === "string" ? task.model.trim() : "";
    const provider = typeof task.provider === "string" ? task.provider.trim() : "";
    const parentConversationId =
      typeof task.originSessionId === "string" && task.originSessionId.trim() !== ""
        ? task.originSessionId
        : undefined;
    const deny = (code) => {
      try {
        temporaryKeys.recordDeny({
          conversationId,
          ...(parentConversationId === undefined ? {} : { parentConversationId }),
          ...(model === "" ? {} : { model }),
          ...(provider === "" ? {} : { provider }),
          actor: agentId,
          actorRole: "device",
          deviceId: agentId,
          scenario: "device-task",
          reason: code,
          errorCode: code,
        });
      } catch (error) {
        log("temporary key deny audit failed:", error?.code ?? "error");
      }
      return envelope;
    };
    if (model === "") return deny("task-model-missing");
    if (provider === "") return deny("task-provider-missing");
    // Big-workspace `keyIssue` policy. This runtime trigger has no approval path for `ask`, so it
    // fails closed like deny; the device's own local key still works without the temporary key.
    // A task with a workspace but no readable policy fails closed. Legacy tasks without a
    // workspace keep the old automatic behavior.
    const workspaceId = typeof task.workspaceId === "string" ? task.workspaceId.trim() : "";
    if (workspaceId !== "") {
      let policy;
      try {
        policy = typeof workspaceKeyIssuePolicy === "function"
          ? workspaceKeyIssuePolicy(workspaceId)
          : undefined;
      } catch {
        policy = undefined;
      }
      if (policy !== "allow") {
        return deny(policy === "ask" ? "workspace-policy-ask" : "workspace-policy-denied");
      }
    }
    if (!temporaryKeys.allowedModels().includes(model)) return deny("model-not-allowed");
    const apiKey = upstreamApiKeyFor(provider);
    if (apiKey === undefined) return deny("upstream-key-unavailable");
    try {
      if (temporaryKeys.findActive(conversationId) !== undefined) {
        temporaryKeys.revoke(conversationId, "task-reissue");
      }
      const issued = temporaryKeys.issue({
        conversationId,
        provider,
        model,
        actor: agentId,
        actorRole: "device",
        deviceId: agentId,
        ...(parentConversationId === undefined ? {} : { parentConversationId }),
        scenario: "device-task",
        reason: "device-task",
      });
      if (!issued.issued || issued.key === undefined) {
        // issue() already recorded its own deny audit row with its refusal reason.
        return envelope;
      }
      return {
        ...envelope,
        temporaryKey: {
          apiKey,
          keyId: issued.key.keyId,
          expiresAt: issued.key.expiresAt,
        },
      };
    } catch (error) {
      log("temporary key issuance failed:", error?.code ?? "error");
      return envelope;
    }
  }
}

/**
 * The owner-only device management API. Authentication is the web server's default required
 * auth, and the handler independently requires an owner principal, exactly as the permission
 * plugin's owner route does. Device bearer tokens and non-owner principals never reach the body
 * of these handlers.
 */
function ownerDevices({
  config,
  service,
  log,
  deviceStore,
  updateStore,
  clock,
  notifyRevocation,
  onDirectoryChange,
  subscribeDeviceDirectory,
  clientReleaseSigningKeys,
  clientReleaseFetch,
  clientReleaseMaxTarballBytes,
  streamPollMs,
  streamHeartbeatMs,
}) {
  const directoryChanged = () => {
    if (typeof onDirectoryChange === "function") onDirectoryChange();
  };
  // The exact payload `/list` returns; the stream reuses it so both views stay identical.
  const listSnapshot = () => {
    let routes;
    try {
      routes = service.devices.routes();
    } catch (error) {
      routes = undefined;
      log("device route mapping unavailable:", error instanceof DeviceRouteError ? error.code : "mapping error");
    }
    const routeByAgent = new Map((routes ?? []).map((route) => [route.agentId, route]));
    return {
      ok: true,
      devices: service.devices.list().map((device) => ({
        ...device,
        ...(routeByAgent.has(device.agentId) ? { route: routeByAgent.get(device.agentId) } : {}),
      })),
      ...(routes === undefined ? { routeError: "device route mapping is unavailable" } : {}),
    };
  };
  return async (req, res, peer) => {
    try {
      if (peer?.principal?.kind !== "owner") {
        send(res, 403, { ok: false, error: { message: "owner access required" } });
        return;
      }
      const route = methodOf(req.url, OWNER_DEVICES_PATH);
      if (route === undefined) {
        send(res, 404, { ok: false, error: { message: "unknown route" } });
        return;
      }
      const verb = String(req.method ?? "GET").toUpperCase();
      switch (route) {
        case "list": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          send(res, 200, listSnapshot());
          return;
        }
        case "stream": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          serveDeviceStream(req, res, {
            snapshot: listSnapshot,
            subscribe: subscribeDeviceDirectory,
            pollMs: streamPollMs,
            heartbeatMs: streamHeartbeatMs,
          });
          return;
        }
        case "routes": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          send(res, 200, { ok: true, routes: service.devices.routes() });
          return;
        }
        case "route": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, [
            "agentId",
            "providerName",
            "toolName",
            "requires",
            "enabled",
            "primary",
            "clear",
          ]);
          const agentId = requiredTextField(input, "agentId");
          if (Object.hasOwn(input, "clear")) {
            if (typeof input.clear !== "boolean") {
              throw new OwnerHttpError(400, "clear must be a boolean");
            }
            if (input.clear === true) {
              deviceStore.clearRouteOverride(agentId);
              directoryChanged();
              send(res, 200, { ok: true, cleared: true, device: safeDevice(service, agentId, clock) });
              return;
            }
          }
          const record = deviceStore.setRouteOverride(
            agentId,
            {
              ...(Object.hasOwn(input, "providerName") ? { providerName: input.providerName } : {}),
              ...(Object.hasOwn(input, "toolName") ? { toolName: input.toolName } : {}),
              ...(Object.hasOwn(input, "requires") ? { requires: input.requires } : {}),
              ...(Object.hasOwn(input, "enabled") ? { enabled: input.enabled } : {}),
              ...(Object.hasOwn(input, "primary") ? { primary: input.primary } : {}),
            },
            clock(),
          );
          directoryChanged();
          const route = service.devices.routes().find((candidate) => candidate.agentId === agentId);
          send(res, 200, { ok: true, route: route ?? null, override: record });
          return;
        }
        case "pair": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["label", "kind", "allow", "agentId", "expiresInMs"]);
          const issued = deviceStore.createPairingCode(input, clock());
          const label = input.label ?? (issued.agentId ?? "Paired device");
          // Report the authoritative kind the store recorded; the default lives there so the
          // owner API, the CLI, and enroll can never disagree about what an omitted kind means.
          const kind = issued.kind;
          const allow = input.allow ?? [];
          // The raw code is returned here exactly once and never stored in plaintext.
          send(res, 200, {
            ok: true,
            pairing: {
              code: issued.code,
              expiresAt: issued.expiresAt,
              agentId: issued.agentId,
              label,
              kind,
              allow,
            },
          });
          return;
        }
        case "rename": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["agentId", "label"]);
          const agentId = requiredTextField(input, "agentId");
          const label = requiredTextField(input, "label");
          const device = deviceStore.rename(agentId, label);
          service.agents.rename(agentId, label);
          directoryChanged();
          send(res, 200, { ok: true, device: safeDevice(service, device.agentId, clock) });
          return;
        }
        case "revoke": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["agentId", "reason"]);
          const agentId = requiredTextField(input, "agentId");
          const reason = optionalReason(input, "owner revoked device");
          const before = deviceStore.getDevice(agentId, clock());
          if (before === undefined) throw new OwnerHttpError(404, "device not found");
          const revoked = deviceStore.revoke(agentId, reason, clock());
          service.agents.remove(agentId);
          directoryChanged();
          if (before.status === "active") {
            await notifyRevocation(revoked, reason);
          }
          send(res, 200, { ok: true, device: safeDevice(service, revoked.agentId, clock) });
          return;
        }
        case "delete": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["agentId", "reason"]);
          const agentId = requiredTextField(input, "agentId");
          const reason = optionalReason(input, "owner deleted device");
          const before = deviceStore.getDevice(agentId, clock());
          if (before === undefined) throw new OwnerHttpError(404, "device not found");
          deviceStore.delete(agentId, reason, clock());
          service.agents.remove(agentId);
          directoryChanged();
          if (before.status === "active") {
            await notifyRevocation(before, reason);
          }
          send(res, 200, { ok: true, deleted: true, agentId });
          return;
        }
        case "rotate": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["agentId"]);
          const agentId = requiredTextField(input, "agentId");
          // A rotation request only sets the marker. The next successful authentication of the
          // device receives the raw new token at the response's JSON top level.
          const device = deviceStore.requestRotation(agentId, clock());
          send(res, 200, { ok: true, device: safeDevice(service, device.agentId, clock) });
          return;
        }
        case "client-releases": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          send(res, 200, {
            ok: true,
            releases: updateStore.listReleases(),
            refreshedAt: updateStore.catalogRefreshedAt(),
          });
          return;
        }
        case "client-releases-refresh": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          // No URL, command, profile, channel, or repo may be supplied by the caller.
          rejectUnknownFields(input, []);
          const now = clock();
          const fetched = await fetchVerifiedClientReleases({
            fetchImpl: clientReleaseFetch,
            keys: clientReleaseSigningKeys,
            maxTarballBytes: clientReleaseMaxTarballBytes,
            now,
          });
          if (fetched.ok !== true) {
            updateStore.recordCatalogRefresh("owner", false, fetched.error ?? "refresh-failed", now);
            send(res, 502, {
              ok: false,
              error: {
                code: fetched.error ?? "refresh-failed",
                message: "client release catalog refresh failed",
              },
            });
            return;
          }
          let added = 0;
          let updated = 0;
          let skipped = 0;
          const errors = [...fetched.errors];
          for (const release of fetched.releases) {
            try {
              const existing = updateStore.getRelease(release.version);
              updateStore.upsertRelease(release, now);
              if (existing === undefined) added += 1;
              else updated += 1;
            } catch (error) {
              skipped += 1;
              errors.push({
                tag: release.tag,
                code: error instanceof UpdateStoreError ? error.code : "store-failed",
              });
            }
          }
          skipped += fetched.errors.length;
          updateStore.recordCatalogRefresh(
            "owner",
            true,
            `added=${added} updated=${updated} skipped=${skipped}`,
            now,
          );
          send(res, 200, {
            ok: true,
            added,
            updated,
            skipped,
            errors,
            releases: updateStore.listReleases(),
            refreshedAt: updateStore.catalogRefreshedAt(),
          });
          return;
        }
        case "update": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          // Target version only; no URL/command/profile/sha256/manifest is accepted.
          rejectUnknownFields(input, ["agentId", "targetVersion"]);
          const agentId = requiredTextField(input, "agentId");
          const targetVersion = requiredTextField(input, "targetVersion");
          const device = deviceStore.getDevice(agentId, clock());
          if (device === undefined) throw new OwnerHttpError(404, "device not found");
          const job = updateStore.requestUpdate({
            actor: "owner",
            device: {
              agentId: device.agentId,
              kind: device.kind,
              status: device.status,
              version: device.version,
              dshVersion: device.dshVersion,
              declared: device.declared,
            },
            targetVersion,
            now: clock(),
          });
          send(res, 200, { ok: true, job });
          return;
        }
        case "update-cancel": {
          if (verb !== "POST") return methodNotAllowed(res, "POST");
          const input = await readOwnerBody(req);
          rejectUnknownFields(input, ["jobId", "reason"]);
          const jobId = requiredTextField(input, "jobId");
          const reason = optionalReason(input, "owner cancelled update");
          const job = updateStore.cancel(jobId, "owner", reason, clock());
          send(res, 200, { ok: true, job });
          return;
        }
        case "update-status": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          const query = parseUpdateStatusQuery(req.url);
          if (query.jobId !== undefined) {
            const job = updateStore.getJob(query.jobId, clock());
            if (job === undefined) throw new OwnerHttpError(404, "update job not found");
            send(res, 200, { ok: true, job });
            return;
          }
          if (query.agentId !== undefined) {
            const job = updateStore.latestJobForAgent(query.agentId, clock());
            send(res, 200, { ok: true, job: job ?? null });
            return;
          }
          send(res, 200, { ok: true, jobs: updateStore.listJobs(clock(), { limit: query.limit }) });
          return;
        }
        case "update-audit": {
          if (verb !== "GET") return methodNotAllowed(res, "GET");
          const query = parseUpdateAuditQuery(req.url);
          send(res, 200, {
            ok: true,
            audit: updateStore.listAudit({
              ...(query.agentId === undefined ? {} : { agentId: query.agentId }),
              ...(query.jobId === undefined ? {} : { jobId: query.jobId }),
              ...(query.limit === undefined ? {} : { limit: query.limit }),
            }),
          });
          return;
        }
        default:
          send(res, 404, { ok: false, error: { message: "unknown route" } });
          return;
      }
    } catch (error) {
      if (error instanceof OwnerHttpError) {
        send(res, error.status, { ok: false, error: { message: error.message } });
        return;
      }
      if (error instanceof DeviceRouteError) {
        send(res, 409, { ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof DeviceStoreError) {
        // Do not echo store text or request values. The codes are the contract.
        const status =
          error.code === "device-not-found"
            ? 404
            : error.code === "device-revoked" ||
                error.code === "conflict" ||
                error.code === "rotation-pending"
              ? 409
              : 400;
        const message =
          error.code === "device-not-found"
            ? "device not found"
            : error.code === "device-revoked"
              ? "device is revoked"
              : error.code === "conflict" || error.code === "rotation-pending"
                ? "device state conflicts with the request"
                : "invalid request";
        send(res, status, { ok: false, error: { message } });
        return;
      }
      if (error instanceof UpdateStoreError) {
        const status =
          error.code === "job-not-found" || error.code === "release-not-found"
            ? 404
            : error.code === "active-job" ||
                error.code === "conflict" ||
                error.code === "state-transition" ||
                error.code === "cancel-after-acceptance" ||
                error.code === "not-active" ||
                error.code === "device-revoked"
              ? 409
              : 400;
        send(res, status, {
          ok: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }
      log("owner devices route failed");
      send(res, 500, { ok: false, error: { message: "internal error" } });
    }
  };
}

/**
 * Owner-authenticated SSE stream: an initial device-list snapshot, then only changed snapshots,
 * with keep-alive comments. Directory changes wake the stream immediately; a slow poll catches
 * anything written by another process. Each connection owns its timers and subscription, all
 * released when the response closes.
 */
function serveDeviceStream(
  req,
  res,
  { snapshot, subscribe, pollMs, heartbeatMs, eventName = "devices" },
) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });

  let closed = false;
  let lastData = null;
  let reading = false;
  let unsubscribe = null;
  let pollTimer = null;
  let heartbeatTimer = null;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (pollTimer !== null) clearInterval(pollTimer);
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    if (typeof unsubscribe === "function") {
      try {
        unsubscribe();
      } catch {
        // Unloading a listener must never prevent the remaining cleanup.
      }
      unsubscribe = null;
    }
    res.off?.("close", cleanup);
    res.off?.("error", cleanup);
    res.off?.("finish", cleanup);
  };
  const write = (chunk) => {
    if (closed || res.writableEnded) return;
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };
  const deliver = (value, force) => {
    if (closed) return;
    let data;
    try {
      data = JSON.stringify(value);
    } catch {
      // A transient serialisation failure must not tear down the stream.
      return;
    }
    if (!force && data === lastData) return;
    lastData = data;
    write(`event: ${eventName}\ndata: ${data}\n\n`);
  };
  const pushSnapshot = (force) => {
    // One read in flight at a time: a slow async store must not reorder snapshots.
    if (closed || reading) return;
    let value;
    try {
      value = snapshot();
    } catch {
      // A transient store read failure must not tear down the stream.
      return;
    }
    if (value !== null && typeof value === "object" && typeof value.then === "function") {
      reading = true;
      Promise.resolve(value).then(
        (resolved) => {
          reading = false;
          deliver(resolved, force);
        },
        () => {
          reading = false;
        },
      );
      return;
    }
    deliver(value, force);
  };

  pollTimer = setInterval(() => pushSnapshot(false), pollMs);
  heartbeatTimer = setInterval(() => write(": keep-alive\n\n"), heartbeatMs);
  res.on?.("close", cleanup);
  res.on?.("error", cleanup);
  res.on?.("finish", cleanup);
  pollTimer.unref?.();
  heartbeatTimer.unref?.();
  if (typeof subscribe === "function") {
    try {
      unsubscribe = subscribe(() => pushSnapshot(false));
    } catch {
      // A missing directory signal still leaves the initial snapshot and slow poll working.
    }
  }
  pushSnapshot(true);
}

const TASK_LIST_STATES = new Set(["pending", "running", "done", "failed", "cancelled"]);

/**
 * Parse and validate the task list/stream query. Unknown keys, duplicates and malformed
 * values are rejected with 400 so a typo never silently widens a board query.
 */
function parseTaskListQuery(url) {
  let params;
  try {
    params = new URL(url, "http://astronexus.local").searchParams;
  } catch {
    throw new OwnerHttpError(400, "invalid query string");
  }
  const allowed = new Set(["states", "agentId", "sessionId", "limit", "offset"]);
  for (const key of params.keys()) {
    if (!allowed.has(key)) throw new OwnerHttpError(400, `unknown query parameter: ${key}`);
    if (params.getAll(key).length > 1) {
      throw new OwnerHttpError(400, `duplicate query parameter: ${key}`);
    }
  }
  const query = {};
  const statesRaw = params.get("states");
  if (statesRaw !== null) {
    const states = statesRaw.split(",").map((value) => value.trim());
    if (states.length === 0 || states.some((state) => state === "" || !TASK_LIST_STATES.has(state))) {
      throw new OwnerHttpError(400, "states must be a comma-separated list of task states");
    }
    query.states = [...new Set(states)];
  }
  for (const [param, field] of [
    ["agentId", "agentId"],
    ["sessionId", "originSessionId"],
  ]) {
    const value = params.get(param);
    if (value === null) continue;
    if (value.trim() === "") throw new OwnerHttpError(400, `${param} must be a non-empty string`);
    query[field] = value;
  }
  for (const param of ["limit", "offset"]) {
    const raw = params.get(param);
    if (raw === null) continue;
    if (!/^[0-9]+$/.test(raw)) throw new OwnerHttpError(400, `${param} must be an integer`);
    const value = Number(raw);
    if (param === "limit" && (value < 1 || value > 200)) {
      throw new OwnerHttpError(400, "limit must be between 1 and 200");
    }
    if (!Number.isSafeInteger(value)) throw new OwnerHttpError(400, `${param} is out of range`);
    query[param] = value;
  }
  return query;
}

function parseTaskGetQuery(url) {
  let params;
  try {
    params = new URL(url, "http://astronexus.local").searchParams;
  } catch {
    throw new OwnerHttpError(400, "invalid query string");
  }
  for (const key of params.keys()) {
    if (key !== "taskId") throw new OwnerHttpError(400, `unknown query parameter: ${key}`);
    if (params.getAll(key).length > 1) throw new OwnerHttpError(400, `duplicate query parameter: ${key}`);
  }
  const taskId = params.get("taskId");
  if (taskId === null || taskId.trim() === "") {
    throw new OwnerHttpError(400, "taskId must be a non-empty string");
  }
  return taskId.trim();
}

function readUpdateQuery(url, allowed) {
  let params;
  try {
    params = new URL(url, "http://astronexus.local").searchParams;
  } catch {
    throw new OwnerHttpError(400, "invalid query string");
  }
  for (const key of params.keys()) {
    if (!allowed.has(key)) throw new OwnerHttpError(400, `unknown query parameter: ${key}`);
    if (params.getAll(key).length > 1) {
      throw new OwnerHttpError(400, `duplicate query parameter: ${key}`);
    }
  }
  const query = {};
  for (const key of ["agentId", "jobId"]) {
    if (!allowed.has(key)) continue;
    const value = params.get(key);
    if (value === null) continue;
    if (value.trim() === "") throw new OwnerHttpError(400, `${key} must be a non-empty string`);
    query[key] = value;
  }
  const limitRaw = params.get("limit");
  if (limitRaw !== null) {
    if (!/^[0-9]+$/.test(limitRaw)) throw new OwnerHttpError(400, "limit must be an integer");
    const limit = Number(limitRaw);
    if (limit < 1 || limit > 500) throw new OwnerHttpError(400, "limit must be between 1 and 500");
    query.limit = limit;
  }
  return query;
}

function parseUpdateStatusQuery(url) {
  const query = readUpdateQuery(url, new Set(["agentId", "jobId", "limit"]));
  if (query.agentId !== undefined && query.jobId !== undefined) {
    throw new OwnerHttpError(400, "agentId and jobId cannot be combined");
  }
  return query;
}

function parseUpdateAuditQuery(url) {
  return readUpdateQuery(url, new Set(["agentId", "jobId", "limit"]));
}

/**
 * The owner-only task API. `POST cancel` is the explicit stop entry for queued or running
 * delegations: it calls `tasks.cancel`, which marks the task cancelled and releases its lease,
 * so a late device report is refused and the device's next heartbeat receives the cancel notice.
 *
 * When the caller scopes the request with `sessionId`, a task that records an
 * `originSessionId` may only be stopped by that same session; the owner may still cancel any
 * task when no session scope is supplied. Tasks without an origin session (pre-field legacy
 * tasks) are owner-cancellable. Unknown and already-terminal tasks fail explicitly.
 */
function ownerTasks({ tasks, clock, log, temporaryKeys, onTaskTerminal, streamPollMs, streamHeartbeatMs }) {
  const terminal = new Set(["done", "failed", "cancelled"]);
  // Both the list and the stream expose the same safe projection: no task-scoped grant,
  // workspace target, cwd, dedupe key, or attempt bookkeeping leaves the gateway.
  const projectTask = (task) => ({
    taskId: task.taskId,
    agentId: task.agentId,
    projectId: task.projectId,
    objective: task.objective,
    state: task.state,
    origin: task.origin,
    originSessionId: task.originSessionId,
    model: task.model,
    provider: task.provider,
    deadlineAt: task.deadlineAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    outcome: task.outcome,
  });
  const listSnapshot = async (query) => ({
    ok: true,
    tasks: (await tasks.list(query)).map(projectTask),
  });
  return async (req, res, peer) => {
    try {
      if (peer?.principal?.kind !== "owner") {
        send(res, 403, { ok: false, error: { message: "owner access required" } });
        return;
      }
      const route = methodOf(req.url, OWNER_TASKS_PATH);
      if (route === undefined || !["list", "stream", "cancel", "get"].includes(route)) {
        send(res, 404, { ok: false, error: { message: "unknown route" } });
        return;
      }
      const verb = String(req.method ?? "GET").toUpperCase();
      if (route === "get") {
        if (verb !== "GET") return methodNotAllowed(res, "GET");
        const taskId = parseTaskGetQuery(req.url);
        const task = await tasks.get(taskId);
        if (task === undefined) throw new OwnerHttpError(404, `task not found: ${taskId}`);
        send(res, 200, { ok: true, task: projectTask(task) });
        return;
      }
      if (route === "list" || route === "stream") {
        if (verb !== "GET") return methodNotAllowed(res, "GET");
        const query = parseTaskListQuery(req.url);
        if (route === "list") {
          send(res, 200, await listSnapshot(query));
          return;
        }
        serveDeviceStream(req, res, {
          snapshot: () => listSnapshot(query),
          subscribe: undefined,
          pollMs: streamPollMs,
          heartbeatMs: streamHeartbeatMs,
          eventName: "tasks",
        });
        return;
      }
      if (verb !== "POST") return methodNotAllowed(res, "POST");
      const input = await readOwnerBody(req);
      rejectUnknownFields(input, ["taskId", "reason", "sessionId"]);
      const taskId = requiredTextField(input, "taskId");
      const reason = optionalReason(input, "owner cancelled task");
      let sessionId;
      if (input.sessionId !== undefined && input.sessionId !== null) {
        if (typeof input.sessionId !== "string" || input.sessionId.trim() === "") {
          throw new OwnerHttpError(400, "sessionId must be a non-empty string");
        }
        sessionId = input.sessionId;
      }
      const task = await tasks.get(taskId);
      if (task === undefined) throw new OwnerHttpError(404, `task not found: ${taskId}`);
      if (task.originSessionId !== null && sessionId !== undefined && task.originSessionId !== sessionId) {
        throw new OwnerHttpError(403, "task belongs to another session");
      }
      if (terminal.has(task.state)) {
        throw new OwnerHttpError(409, `task is already terminal: ${task.state}`);
      }
      const cancelled = await tasks.cancel(taskId, reason, clock());
      try {
        temporaryKeys.revoke(`task:${taskId}`, "task-terminal");
      } catch (error) {
        log("temporary key task-terminal revocation failed:", error?.code ?? "error");
      }
      onTaskTerminal?.(taskId);
      send(res, 200, { ok: true, task: cancelled });
    } catch (error) {
      if (error instanceof OwnerHttpError) {
        send(res, error.status, { ok: false, error: { message: error.message } });
        return;
      }
      log("owner tasks route failed");
      send(res, 500, { ok: false, error: { message: "internal error" } });
    }
  };
}

/**
 * Prompt text for the current device tools. Only active, explicitly enabled routes appear;
 * unconfigured and disabled rows stay hidden, and revoked rows are never advertised even if
 * their historical override still carries an enabled flag. A mapping conflict is logged and
 * omitted rather than injected as an instruction to the model.
 */
function renderDeviceRoster(service, log) {
  let routes;
  try {
    routes = service.devices.routes();
  } catch (error) {
    log("device roster unavailable:", error instanceof DeviceRouteError ? error.code : "mapping error");
    return "";
  }
  const lines = routes
    .filter((route) => route.status === "active" && route.enabled)
    .map((route) => {
      // An empty `declared` list means the device never reported capabilities, not that it has
      // none: it runs as the local user on that machine. Only claim "none" when the device did
      // declare capabilities and the deployment allow list withholds all of them.
      const capabilities =
        route.effective.length > 0
          ? route.effective.join(", ")
          : route.declared.length === 0
            ? "undeclared by device (executes with the local user's permissions)"
            : `none permitted by deployment (declared: ${route.declared.join(", ")})`;
      const state = route.online ? "online" : "offline";
      return (
        `- ${route.toolName} → "${route.label}" (${route.agentId}) [${state}] ` +
        `capabilities: ${capabilities} (provider: ${route.providerName})`
      );
    });
  if (lines.length === 0) return "";
  return [
    "Device delegation tools (one tool per device; use a tool only when the work must happen on that device):",
    ...lines,
    "Tasks default to the device's registered primary workspace root (else its own default " +
      "directory); to use another directory, pass the targetRef returned by workspace_resolve " +
      "as cwd. Directory access follows the local user's permissions.",
  ].join("\n");
}

/** A safe device view for an owner mutation response. Never reads a raw credential or a hash. */
function safeDevice(service, agentId, clock) {
  return service.devices.get(agentId);
}

async function readOwnerBody(req) {
  try {
    const body = await readJson(req, MAX_OWNER_BODY_BYTES);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new OwnerHttpError(400, "body must be a JSON object");
    }
    return body;
  } catch (error) {
    if (error instanceof OwnerHttpError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (message === "payload too large") throw new OwnerHttpError(413, "payload too large");
    throw new OwnerHttpError(400, "invalid json");
  }
}

function rejectUnknownFields(input, allowed) {
  const known = new Set(allowed);
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new OwnerHttpError(400, `unexpected field: ${key}`);
  }
}

function requiredTextField(input, field) {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new OwnerHttpError(400, `${field} must be a non-empty string`);
  }
  return value;
}

function optionalReason(input, fallback) {
  if (input.reason === undefined || input.reason === null) return fallback;
  if (typeof input.reason !== "string" || input.reason.trim() === "") {
    throw new OwnerHttpError(400, "reason must be a non-empty string");
  }
  return input.reason;
}

function methodNotAllowed(res, allow) {
  res.setHeader?.("allow", allow);
  send(res, 405, { ok: false, error: { message: "method not allowed" } });
}

class OwnerHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "OwnerHttpError";
    this.status = status;
  }
}

/** Build the registry's configuration record from the durable device row. */
function deviceToAgentConfig(device, extra) {
  return {
    agentId: device.agentId,
    kind: device.kind,
    label: device.label,
    declared: [...device.declared],
    allow: [...device.allow],
    maxConcurrency: device.maxConcurrency,
    leaseTtlMs: device.leaseTtlMs,
    ...(extra && extra.projectId !== undefined ? { projectId: extra.projectId } : {}),
    ...(extra && extra.trusted !== undefined ? { trusted: extra.trusted } : {}),
    ...(device.version === null ? {} : { version: device.version }),
  };
}

function stringField(body, field) {
  const value = body && typeof body === "object" ? body[field] : undefined;
  if (typeof value !== "string" || value === "") {
    throw new ProtocolError(field, "expected a non-empty string");
  }
  return value;
}

function hasField(body, field) {
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    body[field] !== undefined &&
    body[field] !== null
  );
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
