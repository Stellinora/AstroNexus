import type { DomainQuery, DomainScoped } from "../scope.ts";
export { DEFAULT_DOMAIN_ID, QUARANTINE_DOMAIN_ID } from "../scope.ts";

/** The built-in domain that always exists and cannot be declared by the owner. */
export const RESERVED_DEFAULT_DOMAIN_ID = "default";
/** The binding state for sessions without a trusted owner/fork/schedule binding. */
export const RESERVED_QUARANTINE_DOMAIN_ID = "quarantine";

export const DOMAIN_MODES = ["plan", "chat", "build"] as const;
export type DomainMode = (typeof DOMAIN_MODES)[number];

export const APPROVAL_POLICIES = ["ask", "never"] as const;
export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];

export interface DomainToolsConfig {
  /** Tools explicitly allowed in this domain. Deny always wins over allow. */
  readonly allow: readonly string[];
  /** Tools removed in this domain. This is additive and never grants anything. */
  readonly deny: readonly string[];
}

/** One owner-configured identity domain. The id is immutable; deletion means archiving. */
export interface DomainDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultMode: DomainMode;
  readonly allowedModes: readonly DomainMode[];
  readonly agentPreset: string | null;
  readonly permissionPreset: string | null;
  readonly approvalPolicy: ApprovalPolicy | null;
  readonly workspaceRoots: readonly string[];
  readonly tools: DomainToolsConfig;
  readonly autoMemory: boolean;
  readonly archived: boolean;
}

/** The normalized owner config. `domains` always includes the synthesized `default` domain. */
export interface DomainConfig {
  readonly defaultDomainId: string;
  readonly domains: readonly DomainDefinition[];
}

export const DOMAIN_BINDING_SOURCES = [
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
export type DomainBindingSource = (typeof DOMAIN_BINDING_SOURCES)[number];

export interface SessionDomainBinding extends DomainScoped {
  readonly sessionId: string;
  readonly source: DomainBindingSource;
  readonly parentSessionId: string | null;
  readonly scheduleId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ScheduleDomainBinding extends DomainScoped {
  readonly scheduleId: string;
  readonly actorSessionId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BindSessionInput {
  readonly sessionId: string;
  /** A real domain (including `default`), never `quarantine`. */
  readonly domainId: string;
  readonly source: DomainBindingSource;
  readonly parentSessionId?: string | null;
  readonly scheduleId?: string | null;
}

export interface QuarantineSessionInput {
  readonly sessionId: string;
  readonly source?: DomainBindingSource;
  readonly parentSessionId?: string | null;
  readonly scheduleId?: string | null;
}

export interface ResolveQuarantineInput {
  readonly sessionId: string;
  /** The real domain the owner chose. A quarantined binding can be resolved only once. */
  readonly domainId: string;
  readonly source?: DomainBindingSource;
}

export interface BindScheduleInput {
  readonly scheduleId: string;
  /** A real domain (including `default`), never `quarantine`. */
  readonly domainId: string;
  readonly actorSessionId?: string | null;
}

export interface DomainStore {
  bindSession(input: BindSessionInput): SessionDomainBinding;
  /** Insert a quarantine binding. An existing real binding is never downgraded. */
  quarantineSession(input: QuarantineSessionInput): SessionDomainBinding;
  /** Owner-only, single transition: quarantine -> a real domain. */
  resolveQuarantine(input: ResolveQuarantineInput): SessionDomainBinding;
  /** Fork seam: child inherits the source session's real domain. */
  inheritFork(childSessionId: string, sourceSessionId: string): SessionDomainBinding;
  getSession(sessionId: string): SessionDomainBinding | undefined;
  bindSchedule(input: BindScheduleInput): ScheduleDomainBinding;
  getSchedule(scheduleId: string): ScheduleDomainBinding | undefined;
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  close(): void;
}

/** Domain binding conflicts fail closed and are distinguishable from validation errors. */
export class DomainBindingError extends Error {
  readonly code: string;

  constructor(message: string, code = "DOMAIN_BINDING_CONFLICT") {
    super(message);
    this.name = "DomainBindingError";
    this.code = code;
  }
}

export type { DomainQuery };
