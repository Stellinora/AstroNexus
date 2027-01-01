/**
 * The contracts between our own plugins.
 *
 * Cordis wires plugins together by *name*: one plugin calls `ctx.provide("something")`, another
 * lists `"something"` in its `inject`. That is a fine mechanism and a terrible source of truth —
 * the name is a bare string in two places, and when one side is renamed or removed nothing fails
 * loudly. It just never activates.
 *
 * This repository has already paid for that: a transport entry once injected `astronexus` long
 * after that service had moved, so it would silently never have mounted if it were switched on.
 * So the names
 * live here, once, as constants, and the reading side goes through a typed accessor:
 *
 *   - the providing plugin passes `GATEWAY_SERVICE` to `ctx.provide`;
 *   - the consuming plugin calls `readGatewayService(ctx)` and gets a typed handle;
 *   - `plugin-cloud/tests/plugin-wiring.test.ts` walks the composed patch and fails when an
 *     `inject` name is neither provided by one of our plugins nor known to come from DSH.
 *
 * Only plugin *services* belong here. Domain stores and pure logic keep their own modules.
 *
 * @module @astronexus/dsh-domain/executor/services
 */
import type { AgentRegistry } from "./registry.ts";
import type { TaskStore } from "./contracts.ts";
import type { AgentKind } from "./contracts.ts";
import type { Device, DeviceSource } from "./device-store.ts";
import type { DeviceToolRoute } from "./device-routes.ts";
import type { TaskScopedGrant, WorkspaceRootTarget } from "./workspace-target.ts";
import type { BootRequest, BootSnapshot } from "../memory/contracts.ts";
import type { ExperienceHit, ExperienceSearchQuery } from "../experience/contracts.ts";
import type {
  BindScheduleInput,
  DomainConfig,
  DomainDefinition,
  ScheduleDomainBinding,
  SessionDomainBinding,
} from "../identity/contracts.ts";
import type {
  ScheduleWorkspaceBinding,
  SessionWorkspaceBinding,
  WorkspaceCwdCheck,
  WorkspaceDefinition,
  WorkspacePolicy,
  WorkspaceToolDecision,
} from "../workspace/contracts.ts";
import type {
  AuthorizeInput,
  AuthorizeResult,
  CancelInput,
  CloseSessionResult,
  ContextGrant,
  ContextQuery,
  EndInput,
  Grant,
  GrantListOptions,
  PermissionRequest,
  PermissionUsage,
  RequestListOptions,
  RevokeDeviceResult,
  RevokeInput,
  UsageListOptions,
  WaitInput,
  WaitResult,
} from "../permission/store.ts";

/** The connection layer: task queue and device registry. */
export const GATEWAY_SERVICE = "astronexusGateway";

/** The memory plugin's read-mostly handle, used to build delegation briefs. */
export const MEMORY_SERVICE = "astronexusMemory";

/**
 * The subagent provider that reaches a device. One instance per device, so the provider *name* is
 * the address: `toolName: subagent_wsl` → `provider: device-wsl` → one machine.
 */
export const DEVICE_PROVIDER = "device";

/** The workspace trust root: which directories a workspace may reach, on which device. */
export const WORKSPACE_SERVICE = "astronexusWorkspaces";

/** What the person has allowed the assistant to do, and for how long. */
export const PERMISSION_SERVICE = "astronexusPermissions";

/**
 * The identity-domain service. Domains are owner-configured security/work scopes; bindings are
 * plugin-owned rows in the shared memory.db, never DSH session events.
 */
export const DOMAIN_SERVICE = "astronexusDomains";

/** A safe device view plus its current reachability. Never contains a token or hash. */
export interface DeviceDirectoryEntry extends Device {
  /** True only while the device is active and its registry entry is reachable. */
  readonly online: boolean;
}

/**
 * Why a directory watcher fired. `shutdown` asks an in-flight waiter to stop instead of
 * hanging on a gateway that is going away; all other notifications mean "re-read the
 * directory", never "the device is online".
 */
export type DeviceDirectoryChangeReason = "changed" | "shutdown";

/** The only thing a watcher may assume: the named device's directory state may have moved. */
export interface DeviceDirectoryChange {
  readonly agentId: string;
  readonly reason: DeviceDirectoryChangeReason;
}

/**
 * Read-only device directory. The gateway's owner API and CLI/UI read this; writes go through the
 * owner API or the management CLI, never through a sibling plugin.
 */
export interface DeviceDirectory {
  /** Every device record, revoked ones included, with runtime reachability. */
  list(): readonly DeviceDirectoryEntry[];
  /** One device as a safe view, or undefined. */
  get(agentId: string): DeviceDirectoryEntry | undefined;
  /**
   * The shared device→provider/tool mapping, resolved from the device directory plus explicit
   * route overrides. Routes are unconfigured (not advertised/generated) until explicitly
   * enabled. Includes revoked/disabled routes with their status; callers advertise only
   * `active && explicitly enabled` entries. Throws DeviceRouteError when the mapping is ambiguous.
   */
  routes(): readonly DeviceToolRoute[];
  /**
   * Subscribe to changes that may affect one device's directory/route state (online/offline,
   * capabilities, revocation, enrollment, route enablement). The listener receives no state: it
   * re-reads `get`/`routes` and decides. This is what an offline waiter uses instead of polling.
   * The returned disposer removes exactly this listener; call it on timeout, abort and success.
   * A gateway that cannot emit changes may omit this method, in which case waiters fail closed.
   */
  watch?(agentId: string, listener: (change: DeviceDirectoryChange) => void): () => void;
}

/** What a revocation listener receives. Deliberately no credentials or hashes. */
export interface DeviceRevocationEvent {
  readonly agentId: string;
  readonly label: string;
  readonly kind: AgentKind;
  readonly source: DeviceSource;
  readonly revokedAt: number;
  readonly reason: string;
}

/**
 * What the gateway plugin provides. Anything that talks to a device reads this instead of opening
 * its own store: one writer, one notion of "online", one place leases are reaped.
 */
export interface GatewayService {
  /** The task queue. Single writer: this plugin owns the lifecycle, not the consumer. */
  readonly tasks: TaskStore;
  /** The device registry: who exists, what they were granted, whether they are reachable. */
  readonly agents: AgentRegistry;
  /** Read-only device identities, safe views, and online state. */
  readonly devices: DeviceDirectory;
  readonly leaseTtlMs: number;
  /** After this long without a `hello` or `pull`, a device stops being a routing candidate. */
  readonly staleAfterMs: number;
  /** Whether this deployment can accept inbound device connections at all. */
  readonly inbound: boolean;
  /**
   * Expose one additional method on the executor's authenticated route. The handler receives the
   * token-authenticated `agentId`, the method name and the parsed body; it returns the `result`
   * that the gateway wraps in `{ok:true,result}`. Device-facing plugins register here rather than
   * adding a transport of their own.
   */
  registerDeviceMethod(
    name: string,
    handler: (context: {
      readonly agentId: string;
      readonly method: string;
      readonly body: unknown;
    }) => unknown | Promise<unknown>,
  ): () => void;
  /**
   * Be told when the owner revokes a device so another plugin can withdraw that device's grants
   * and pending requests. The listener runs after the durable revocation commits; its errors are
   * logged and ignored so one listener cannot block the response. Dispose the returned function
   * when the plugin unloads. The gateway does not itself know about permission rows.
   */
  registerDeviceRevocationListener(
    listener: (event: DeviceRevocationEvent) => void | Promise<void>,
  ): () => void;
}

/**
 * What the memory plugin provides to its siblings.
 *
 * Deliberately narrow: `store` and the event stores stay inside the memory plugin so a sibling
 * cannot start writing memory rows behind the single-writer rule. A consumer may read the prompt
 * snapshot and search experience; nothing else is part of the contract.
 */
export interface MemoryService {
  readonly projectId: string | null;
  /** The startup snapshot: the text injected at `order 1200`, rebuilt on demand. */
  boot(request?: BootRequest): BootSnapshot;
  /** Situational experience lookup used to brief an executor. */
  searchSync(query: ExperienceSearchQuery): readonly ExperienceHit[];
}

/** One directory of a workspace, as the trust root records it. */
export interface WorkspaceRoot {
  readonly device: string;
  readonly path: string;
  readonly name?: string;
  readonly role: string;
  readonly mode: string;
}

/** A workspace as listed for a caller that only needs to know it exists. */
export interface WorkspaceSummary {
  readonly workspaceId: string;
  readonly name: string;
  readonly rootCount: number;
}

/**
 * Picking one directory out of a workspace.
 *
 * `ok: false` is not an error: "this workspace has no root matching what you asked for" is a
 * fact the caller must report as such (docs/25 §选目录确定性). The reasons stay separate so a
 * tool can say "no such root" instead of "something failed".
 */
export type WorkspaceResolution =
  | {
      readonly ok: true;
      readonly intent: "read" | "write";
      readonly root: WorkspaceRoot;
      readonly workspaceId: string;
      readonly workspaceName: string;
      /** More than one root matched: the pick is still deterministic, but worth reporting. */
      readonly ambiguous: boolean;
      readonly candidates: readonly string[];
    }
  | {
      readonly ok: false;
      readonly intent: "read" | "write";
      readonly reason: string;
      readonly candidates: readonly string[];
    };

/**
 * One dispatch target, resolved from a virtual workspace reference.
 *
 * `grant` is present only for a task-scoped grant. A permanent root has no grant because the
 * user already made that directory reachable through `workspace.json`; the device still has to
 * allow it under its own roots.
 */
export type WorkspaceTargetResolution =
  | {
      readonly ok: true;
      readonly target: WorkspaceRootTarget;
      readonly grant?: TaskScopedGrant;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/**
 * What the workspace plugin provides. Read-only on purpose: a sibling must not write the trust
 * root behind the plugin's back (that is what the workspace_* tools are for).
 */
export interface WorkspaceService {
  /** Resolve one directory of one workspace by id, name or unique id prefix. */
  resolve(
    reference: string,
    options?: {
      readonly name?: string;
      readonly device?: string;
      readonly intent?: "read" | "write";
    },
  ): Promise<WorkspaceResolution>;
  /** Every workspace in the trust root, for tools that list them. */
  list(): Promise<readonly WorkspaceSummary[]>;
  /**
   * One device's primary writable root across the stored workspaces, used when a task has no
   * explicit workspace target. Only role=primary and mode=rw roots are eligible; when several
   * match, workspaces are ordered by id and the first declared root wins. Null when none exists.
   * Passing `{ workspaceId }` restricts the search to that one big workspace.
   */
  primaryRoot(
    deviceId: string,
    options?: { readonly workspaceId?: string },
  ): Promise<WorkspaceRootTarget | null>;
  /**
   * Resolve a virtual workspace reference (permanent root or in-memory task grant) into one
   * concrete target. A task grant is also checked against the session that claimed it.
   */
  resolveTarget(
    reference: string,
    options?: { readonly originSessionId?: string },
  ): Promise<WorkspaceTargetResolution>;
  /**
   * Consume a task grant for the one dispatch that will carry it. Returns false when the grant
   * is unknown, expired, belongs to another session, or was already consumed.
   */
  consumeTaskGrant(
    grantId: string,
    options: { readonly originSessionId?: string },
  ): Promise<boolean>;
  /** The configured/migrated default big workspace; throws when it cannot be resolved. */
  defaultWorkspaceId(): string;
  /** The immutable workspace binding of one session, if it has been created. */
  sessionWorkspace(sessionId: string): SessionWorkspaceBinding | undefined;
  /** The normalized v1/v2 definition of one big workspace. */
  workspaceDefinition(workspaceId: string): WorkspaceDefinition | undefined;
  /** The policy subset siblings need for permission/approval decisions. */
  workspacePolicy(workspaceId: string): WorkspacePolicy | undefined;
  /** Synchronous cwd containment check against the workspace cloud roots. */
  validateSessionCwd(workspaceId: string, cwd: string): WorkspaceCwdCheck;
  /** Workspace-owned tool allow/deny check; identity/mode/preset policy stays elsewhere. */
  workspaceToolDecision(workspaceId: string, toolName: string): WorkspaceToolDecision;
  /** Fork seam: inherit the source session's workspace before the child is created. */
  inheritFork(childSessionId: string, sourceSessionId: string): SessionWorkspaceBinding;
  /** Schedule seam: record the workspace of a schedule task. */
  bindSchedule(
    input:
      | { readonly scheduleId: string; readonly actorSessionId?: string | null; readonly workspaceId?: string }
      | string,
    actorSessionId?: string | null,
    workspaceId?: string,
  ): ScheduleWorkspaceBinding;
  /** Schedule seam: inherit the task's workspace before creating its session. */
  inheritSchedule(sessionId: string, scheduleId: string): SessionWorkspaceBinding;
  scheduleWorkspace(scheduleId: string): ScheduleWorkspaceBinding | undefined;
  /** Owner pre-bind for a session that is about to be created. */
  ownerBindSession(sessionId: string, workspaceId?: string): SessionWorkspaceBinding;
  readonly supportsSessionWorkspaceInheritance?: boolean;
}

/**
 * What the permission plugin provides.
 *
 * The grants live in one store; every other plugin asks through this handle, so there is exactly
 * one place that decides what "granted" means. Device routes use `authorize/wait/context/end/
 * cancel`; human owner routes use `pending`/`revoke` and answer through the store's owner-only
 * path. `answer` is deliberately not on this service handle, so no sibling plugin or model tool
 * can reach self-approval through it. Task/lease liveness and the human identity are validated by
 * the caller, beyond what the store can see.
 */
export interface PermissionService {
  /** Match a standing grant against the subject or idempotently create/reuse a pending request. */
  authorize(input: AuthorizeInput): AuthorizeResult;
  /** Atomically take a request's decision; a single grant is consumed here. */
  wait(input: WaitInput): WaitResult;
  /** Effective paragraph obligations for the task's origin session/device. */
  context(query: ContextQuery): readonly ContextGrant[];
  /** Device reports reaching a paragraph's stop condition. */
  end(input: EndInput): Grant;
  /** Device abandons a request. */
  cancel(input: CancelInput): PermissionRequest;
  /** Human revocation of one grant. */
  revoke(input: RevokeInput): Grant | undefined;
  /** Lazy expiry sweep (also safe to call from a timer). */
  expire(): number;
  /** Requests nobody answered yet. */
  pending(sessionId?: string): readonly PermissionRequest[];
  /** Every request of one origin conversation, newest first, pending and terminal rows included. */
  requests(sessionId: string, options?: RequestListOptions): readonly PermissionRequest[];
  /** Effective grants of one session by default; `includeInactive` for the audit view. */
  grants(sessionId: string, options?: GrantListOptions): readonly Grant[];
  /** Per-use ledger of one origin conversation, newest first. */
  usage(sessionId: string, options?: UsageListOptions): readonly PermissionUsage[];
  /** The origin conversation ended: revoke its grants and cancel undelivered requests. */
  closeSession(sessionId: string): CloseSessionResult;
  /** A device was revoked: withdraw all its grants and cancel its undelivered requests. */
  revokeDevice(agentId: string, reason: string, now?: number): RevokeDeviceResult;
  /** Next user message in the origin conversation: unclaimed single grants die. */
  onUserMessage(sessionId: string): number;
  /** One request by id, with lazy expiry applied. */
  getRequest(requestId: string): PermissionRequest | undefined;
  /** One grant by id, including consumed/revoked/expired rows. */
  getGrant(grantId: string): Grant | undefined;
}

/**
 * What the identity plugin provides to its siblings and to the DSH fork/schedule patches.
 *
 * A consumer resolves the domain from the session/binding it already holds; model tools never
 * accept a `domainId` argument. The fork patch calls `inheritFork` before creating the child
 * session. The schedule patch pre-binds `new`/`new_once` through `bindSchedule` and uses
 * `supportsSessionDomainInheritance` to decide whether a non-default domain may be scheduled.
 */
export interface DomainService {
  /** The configured default domain id; legacy rows were backfilled to it on first enable. */
  readonly defaultDomainId: string;
  /** Normalized owner config, including the synthesized `default` domain. */
  readonly config: DomainConfig;
  /** Whether the composed schedule patch can inherit/pre-bind session domains. */
  readonly supportsSessionDomainInheritance: boolean;
  listDomains(): readonly DomainDefinition[];
  getDomain(domainId: string): DomainDefinition | undefined;
  /** Current binding for one session, or undefined when it has no trusted binding yet. */
  sessionDomain(sessionId: string): SessionDomainBinding | undefined;
  /** Current binding for one schedule, or undefined. */
  scheduleDomain(scheduleId: string): ScheduleDomainBinding | undefined;
  /** Fork seam: bind the child to the source session's domain before the child starts. */
  inheritFork(childSessionId: string, sourceSessionId: string): SessionDomainBinding;
  /** Schedule seam: bind a schedule before a `new`/`new_once` task is created. */
  bindSchedule(input: BindScheduleInput): ScheduleDomainBinding;
}

/** The shape a Cordis plugin context has for our purposes; a subset, not DSH's type. */
interface ServiceContext {
  get?(service: string): unknown;
  readonly [service: string]: unknown;
}

/**
 * Read a service without making it a hard `inject`.
 *
 * Some consumers live in profiles that omit the provider (a worker profile has no approval chain,
 * a headless profile has no web server). A hard `inject` would keep them from mounting at all, so
 * they read optionally and decide what to do when it is missing.
 * @param ctx - plugin context.
 * @param service - service name.
 * @returns the service, or undefined when nobody provides it.
 */
function readOptional(ctx: unknown, service: string): unknown {
  const context = ctx as ServiceContext;
  try {
    if (typeof context.get === "function") return context.get(service) ?? context[service];
    return context[service];
  } catch {
    return undefined;
  }
}

/**
 * The gateway service, or a thrown error naming the missing dependency.
 *
 * Failing here is better than half-working without a queue: a plugin that delegates tasks with no
 * gateway would accept calls and drop them.
 * @param ctx - plugin context.
 * @returns the gateway service.
 * @throws when no gateway is composed with this plugin.
 */
export function readGatewayService(ctx: unknown): GatewayService {
  const service = readOptional(ctx, GATEWAY_SERVICE);
  if (service === undefined || service === null) {
    throw new Error(
      `this plugin requires the gateway service (${GATEWAY_SERVICE}); compose @astronexus/dsh-plugin-gateway before it`,
    );
  }
  return service as GatewayService;
}

/**
 * The memory service, or undefined when the profile has no memory plugin.
 * @param ctx - plugin context.
 * @returns the memory service, if composed.
 */
export function readMemoryService(ctx: unknown): MemoryService | undefined {
  const service = readOptional(ctx, MEMORY_SERVICE);
  if (service === undefined || service === null) return undefined;
  return service as MemoryService;
}

/**
 * The permission service, or undefined when the profile has no permission plugin.
 * Consumers that only gate on it should use this optional read.
 * @param ctx - plugin context.
 * @returns the permission service, if composed.
 */
export function readPermissionService(ctx: unknown): PermissionService | undefined {
  const service = readOptional(ctx, PERMISSION_SERVICE);
  if (service === undefined || service === null) return undefined;
  return service as PermissionService;
}

/**
 * The identity-domain service, or undefined when the profile has no identity plugin.
 * @param ctx - plugin context.
 * @returns the domain service, if composed.
 */
export function readDomainService(ctx: unknown): DomainService | undefined {
  const service = readOptional(ctx, DOMAIN_SERVICE);
  if (service === undefined || service === null) return undefined;
  return service as DomainService;
}

/**
 * The workspace service, or a thrown error naming the missing dependency.
 * @param ctx - plugin context.
 * @returns the workspace trust root service.
 * @throws when no workspace plugin is composed with this plugin.
 */
export function readWorkspaceService(ctx: unknown): WorkspaceService {
  const service = readOptional(ctx, WORKSPACE_SERVICE);
  if (service === undefined || service === null) {
    throw new Error(
      `this plugin requires the workspace service (${WORKSPACE_SERVICE}); compose @astronexus/dsh-plugin-workspace before it`,
    );
  }
  return service as WorkspaceService;
}

/**
 * The workspace service when composed, or undefined. Device delegation treats it as optional so
 * profiles without the workspace plugin keep their previous "ignore the cloud cwd" behavior; a
 * delegation that actually carries a workspace reference fails closed instead.
 * @param ctx - plugin context.
 * @returns the workspace service, if composed.
 */
export function readWorkspaceServiceOptional(ctx: unknown): WorkspaceService | undefined {
  const service = readOptional(ctx, WORKSPACE_SERVICE);
  if (service === undefined || service === null) return undefined;
  return service as WorkspaceService;
}
