/**
 * Big-workspace contracts.
 *
 * A big workspace is the shared place (“office/workshop”) a session works in: its
 * cloud and device roots, local/device tools, permission ceiling and approval
 * policy. Identity domains stay in `../identity`; a session binds one workspace
 * and one identity domain, both immutably.
 */

export const WORKSPACE_ROLES = ["primary", "mirror", "archive", "scratch"] as const;
export type WorkspaceRootRole = (typeof WORKSPACE_ROLES)[number];

export const WORKSPACE_ROOT_MODES = ["ro", "rw"] as const;
export type WorkspaceRootMode = (typeof WORKSPACE_ROOT_MODES)[number];

export const WORKSPACE_APPROVAL_POLICIES = ["ask", "never"] as const;
export type WorkspaceApprovalPolicy = (typeof WORKSPACE_APPROVAL_POLICIES)[number];

/** Network/key issuance policy for a workspace. `ask` is reserved for the policy layer. */
export const WORKSPACE_SERVICE_POLICIES = ["allow", "ask", "deny"] as const;
export type WorkspaceServicePolicy = (typeof WORKSPACE_SERVICE_POLICIES)[number];

/** A binding state, never a real workspace definition. */
export const RESERVED_QUARANTINE_WORKSPACE_ID = "quarantine";

export const WORKSPACE_BINDING_SOURCES = [
  "owner",
  "fork",
  "schedule",
  "subagent",
  "device",
  "legacy",
  "quarantine",
  "resolve",
  "unknown",
] as const;
export type WorkspaceBindingSource = (typeof WORKSPACE_BINDING_SOURCES)[number];

export const WORKSPACE_ENABLED_AT_META_KEY = "workspace_enabled_at";

/** The workspace a deployment's new ordinary sessions bind to when no config default is set. */
export const WORKSPACE_DEFAULT_ID_META_KEY = "workspace_default_id";

export interface WorkspaceRoot {
  readonly device: string;
  readonly path: string;
  readonly role: WorkspaceRootRole;
  readonly mode: WorkspaceRootMode;
  readonly name?: string;
}

export interface WorkspaceToolsConfig {
  /** Empty allow means no extra whitelist; deny always wins. */
  readonly allow: readonly string[];
  readonly deny: readonly string[];
}

/** A normalized v1/v2 workspace definition. */
export interface WorkspaceDefinition {
  readonly version: 1 | 2;
  readonly workspaceId: string;
  readonly name: string;
  readonly tenant: string;
  /** Legacy v1 tool preset. Kept for read compatibility; never an enforced policy. */
  readonly preset: string;
  readonly cloudRoots: readonly string[];
  readonly roots: readonly WorkspaceRoot[];
  readonly tools: WorkspaceToolsConfig;
  readonly permissionPreset: string | null;
  readonly approvalPolicy: WorkspaceApprovalPolicy | null;
  readonly network: WorkspaceServicePolicy;
  readonly keyIssue: WorkspaceServicePolicy;
  readonly archived: boolean;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface WorkspacePolicy {
  readonly permissionPreset: string | null;
  readonly approvalPolicy: WorkspaceApprovalPolicy | null;
  readonly tools: WorkspaceToolsConfig;
  readonly network: WorkspaceServicePolicy;
  readonly keyIssue: WorkspaceServicePolicy;
}

export interface SessionWorkspaceBinding {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly source: WorkspaceBindingSource;
  readonly parentSessionId: string | null;
  readonly scheduleId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ScheduleWorkspaceBinding {
  readonly scheduleId: string;
  readonly workspaceId: string;
  readonly actorSessionId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BindSessionInput {
  readonly sessionId: string;
  /** A real workspace id, never `quarantine`. */
  readonly workspaceId: string;
  readonly source: WorkspaceBindingSource;
  readonly parentSessionId?: string | null;
  readonly scheduleId?: string | null;
}

export interface QuarantineSessionInput {
  readonly sessionId: string;
  readonly source?: WorkspaceBindingSource;
  readonly parentSessionId?: string | null;
  readonly scheduleId?: string | null;
}

export interface ResolveQuarantineInput {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly source?: WorkspaceBindingSource;
}

export interface BindScheduleInput {
  readonly scheduleId: string;
  readonly workspaceId: string;
  readonly actorSessionId?: string | null;
}

export interface WorkspaceStore {
  bindSession(input: BindSessionInput): SessionWorkspaceBinding;
  /** Insert a quarantine binding. An existing real binding is never downgraded. */
  quarantineSession(input: QuarantineSessionInput): SessionWorkspaceBinding;
  /** Owner-only, single transition: quarantine -> a real workspace. */
  resolveQuarantine(input: ResolveQuarantineInput): SessionWorkspaceBinding;
  /** Fork seam: child inherits the source session's real workspace. */
  inheritFork(childSessionId: string, sourceSessionId: string): SessionWorkspaceBinding;
  getSession(sessionId: string): SessionWorkspaceBinding | undefined;
  bindSchedule(input: BindScheduleInput): ScheduleWorkspaceBinding;
  getSchedule(scheduleId: string): ScheduleWorkspaceBinding | undefined;
  getLegacyWorkspace(domainId: string): string | undefined;
  setLegacyWorkspace(domainId: string, workspaceId: string): void;
  legacyWorkspaces(): readonly { readonly domainId: string; readonly workspaceId: string }[];
  countSessionBindings(workspaceId: string): number;
  countScheduleBindings(workspaceId: string): number;
  listWorkspaceIds(): readonly string[];
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  close(): void;
}

export class WorkspaceError extends Error {
  readonly code: string;

  constructor(message: string, code = "WORKSPACE_ERROR") {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export class WorkspaceBindingError extends WorkspaceError {
  constructor(message: string, code = "WORKSPACE_BINDING_CONFLICT") {
    super(message, code);
    this.name = "WorkspaceBindingError";
  }
}

export interface WorkspaceCwdCheck {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
}

export interface WorkspaceToolDecision {
  readonly allowed: boolean;
  readonly code?: string;
  readonly reason?: string;
}
