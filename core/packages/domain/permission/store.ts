/**
 * Permissions: what the person has let a device-side agent do, and for how long.
 *
 * The model of record (docs/36 §三) is four answers, not a boolean:
 *
 *   - **permanent** — valid for this origin cloud conversation until it ends;
 *   - **single** — bound to one pending request, consumed atomically when the device takes the
 *     decision, and dead on the next user message or on its own TTL if nobody takes it;
 *   - **paragraph** — recorded with a human-confirmed `stopWhen`; the device is expected to end
 *     it through `permission_end`, and the person can revoke it or close the conversation;
 *   - **deny** — nothing granted, but the request is kept so the refusal is auditable.
 *
 * The grant key is `(originSessionId, deviceId, capability, scope)`. `session_id` here is the
 * **origin cloud conversation**, never a device worker's ephemeral session. `scope` is matched
 * exactly after canonical JSON normalization; an absent scope and `{}` are different keys.
 *
 * The store is append-biased: a grant is never deleted when it stops applying, it is marked
 * (`used_at` / `revoked_at` / `expires_at`), so "who allowed this, when, and why" survives. The
 * request/grant rows themselves are the audit record; there is no separate event table.
 *
 * Security boundaries enforced here (the caller checks task/lease liveness and human identity):
 *
 *   - `answer` requires a non-empty human actor and approvalId. There is no anonymous/legacy
 *     answer entry point and no model-facing self-approval path;
 *   - `single` is never allowed by `authorize`; it is only handed out (and consumed) by `wait`;
 *   - grants created before v2 (no `granted_by` / `approval_id`) remain readable for audit but are
 *     not honored by the new channel — the old path allowed the model to answer, so it cannot be
 *     evidence of a human decision.
 *
 * @module @astronexus/dsh-domain/permission/store
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_DOMAIN_ID, normalizeDomainId, resolveDomainQuery } from "../scope.ts";
import type { DomainQuery } from "../scope.ts";
import { ensureDomainColumn } from "../identity/schema.ts";
import {
  PROJECT_PERMISSIONS,
  isProjectPermissionName,
  type ProjectPermissionName,
} from "./file-policy.ts";

/** The grant kinds a requester may ask for; `deny` is an answer, not a grant. */
export type GrantKind = "permanent" | "single" | "paragraph" | "task";

/** Owner-overridable project-level permission policy. Unset uses the catalog default. */
export type ProjectPermissionPolicy = "allow" | "ask" | "deny";

/** Effective policy for a project: an override or the catalog default (which may be automatic). */
export type EffectiveProjectPermissionPolicy = ProjectPermissionPolicy | "automatic";

export interface ProjectPermissionPolicyInput {
  readonly projectId: string;
  readonly permission: ProjectPermissionName;
  /** `null` removes the override and returns the project to the catalog default. */
  readonly policy: ProjectPermissionPolicy | null;
  readonly actor: string;
}

export interface ProjectPermissionPolicyView {
  readonly projectId: string;
  readonly permission: ProjectPermissionName;
  readonly policy: EffectiveProjectPermissionPolicy;
  readonly defaultPolicy: EffectiveProjectPermissionPolicy;
  readonly override: boolean;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

/** Lifecycle of a permission request. */
export type RequestStatus = "pending" | "answered" | "delivered" | "expired" | "cancelled";

/** The person's answer to a request. */
export type AnswerDecision = "grant" | "deny";

/** What a request is actually about: the intent the person is asked to judge. */
export interface GrantIntent {
  /** What is being asked for, in the requester's words. */
  readonly what: string;
  /** Why it is needed for the current task. */
  readonly why: string;
  /** How it will be used (one line per step). */
  readonly how?: readonly string[];
  /** What it could change, and whether that can be undone. */
  readonly risk?: string;
  /** What the requester will do if the answer is no. */
  readonly fallback?: string;
}

/** Bounds for a human-reviewable intent; values are stored and shown on the approval card. */
export const INTENT_LIMITS = {
  /** Maximum length of `what`, `why`, `risk` and `fallback`. */
  text: 4_096,
  /** Maximum number of `how` steps. */
  howItems: 32,
  /** Maximum length of one `how` step. */
  howItem: 2_048,
} as const;

/**
 * Strictly validate and normalize the intent a person is asked to judge.
 *
 * Only the known fields are kept. Every provided string field must be a real string (no coercion
 * from numbers/objects/arrays), non-empty after trimming, and bounded; `how` must be an array of
 * such strings. This keeps malformed device payloads out of the approval card and the audit row.
 * @param value - untrusted intent from a request.
 * @returns a clean `GrantIntent` containing only the supported fields.
 */
export function normalizeIntent(value: unknown): GrantIntent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("permission intent must be an object");
  }
  const source = value as Record<string, unknown>;
  const what = intentText(source, "what", true)!;
  const why = intentText(source, "why", true)!;
  const risk = intentText(source, "risk", false);
  const fallback = intentText(source, "fallback", false);

  let how: readonly string[] | undefined;
  if (source.how !== undefined) {
    if (!Array.isArray(source.how)) throw new Error("intent.how must be an array of strings");
    if (source.how.length > INTENT_LIMITS.howItems) {
      throw new Error(`intent.how accepts at most ${INTENT_LIMITS.howItems} items`);
    }
    const steps: string[] = [];
    for (let index = 0; index < source.how.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(source.how, index)) {
        throw new Error(`intent.how[${index}] must be a non-empty string`);
      }
      const item = source.how[index];
      if (typeof item !== "string" || item.trim() === "") {
        throw new Error(`intent.how[${index}] must be a non-empty string`);
      }
      if (item.length > INTENT_LIMITS.howItem) {
        throw new Error(`intent.how[${index}] is too long (max ${INTENT_LIMITS.howItem} characters)`);
      }
      steps.push(item);
    }
    how = steps;
  }

  return {
    what,
    why,
    ...(how === undefined ? {} : { how }),
    ...(risk === undefined ? {} : { risk }),
    ...(fallback === undefined ? {} : { fallback }),
  };
}

function intentText(
  source: Record<string, unknown>,
  field: "what" | "why" | "risk" | "fallback",
  required: boolean,
): string | undefined {
  const value = source[field];
  if (value === undefined) {
    if (required) throw new Error(`intent.${field} must be a non-empty string`);
    return undefined;
  }
  if (typeof value !== "string") throw new Error(`intent.${field} must be a string`);
  if (value.trim() === "") throw new Error(`intent.${field} must be a non-empty string`);
  if (value.length > INTENT_LIMITS.text) {
    throw new Error(`intent.${field} is too long (max ${INTENT_LIMITS.text} characters)`);
  }
  return value;
}

/** A request awaiting an answer, or the recorded outcome of one. */
export interface PermissionRequest {
  readonly requestId: string;
  /** Origin cloud conversation (not the device worker's session). */
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability: string;
  /** Extra scope, e.g. which directory or which command. Absent and `{}` are distinct. */
  readonly scope?: Record<string, unknown>;
  readonly intent: GrantIntent;
  /** What the requester asked for; the answer may be narrower OR wider. */
  readonly requested: GrantKind;
  /** The requester's suggested end condition (for paragraph requests). */
  readonly stopWhen?: string;
  readonly createdAt: number;
  /** Task/lease the device named when it made the request. Null for v1 rows. */
  readonly taskId: string | null;
  readonly leaseId: string | null;
  readonly clientRequestId: string | null;
  readonly callId: string | null;
  readonly status: RequestStatus;
  readonly expiresAt: number | null;
  readonly deliveredAt: number | null;
  readonly answeredAt: number | null;
  readonly answeredBy: string | null;
  /** Server-side identifier of the human answer operation, not a credential. */
  readonly approvalId: string | null;
  readonly decision: AnswerDecision | null;
  /** When the request was cancelled (device revocation, session close, device cancel). */
  readonly cancelledAt: number | null;
  /** Who or what cancelled it: `device-revocation`, `session`, `device`, ... */
  readonly cancelledBy: string | null;
  /** Audit reason for the cancellation; never a credential. */
  readonly cancelReason: string | null;
}

/** A standing permission. */
export interface Grant {
  readonly grantId: string;
  readonly requestId: string | null;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability: string;
  readonly scope?: Record<string, unknown>;
  readonly kind: GrantKind;
  readonly stopWhen?: string;
  readonly createdAt: number;
  readonly usedAt: number | null;
  readonly revokedAt: number | null;
  readonly revokeReason: string | null;
  /** Human who granted it. Null on v1 rows, which the new channel does not honor. */
  readonly grantedBy: string | null;
  readonly revokedBy: string | null;
  readonly approvalId: string | null;
  /** Expiry for an unclaimed `single`; null for other kinds. */
  readonly expiresAt: number | null;
}

/** What the device sends when it asks for extra permission (docs/36 §4.3). */
export interface AuthorizeInput {
  readonly taskId: string;
  readonly leaseId: string;
  /** Idempotency key within `(taskId, leaseId)`. */
  readonly clientRequestId: string;
  readonly callId?: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability: string;
  readonly scope?: Record<string, unknown>;
  readonly intent: GrantIntent;
  readonly requested: GrantKind;
  /** Identity domain of the task; omitted means the store's configured default domain. */
  readonly domainId?: string;
  readonly stopWhen?: string;
  /** Absolute upper bound (e.g. the task deadline); the shorter of this and the store TTL wins. */
  readonly expiresAt?: number;
}

/** The device-visible outcome of `authorize`. */
export type AuthorizeStatus =
  | "granted"
  | "pending"
  | "denied"
  | "consumed"
  | "expired"
  | "cancelled"
  | "revoked";

export interface AuthorizeResult {
  readonly status: AuthorizeStatus;
  /** Present when a request was created or reused. */
  readonly requestId?: string;
  /** Present when a standing grant matched or an answered grant was delivered. */
  readonly grantId?: string;
  readonly kind?: GrantKind;
  readonly stopWhen?: string;
  readonly expiresAt?: number | null;
}

/** A human answer. Both `actor` and `approvalId` are mandatory audit fields. */
export interface AnswerInput {
  readonly requestId: string;
  readonly decision: AnswerDecision;
  /** Required when `decision` is `grant`; may differ from what was requested. */
  readonly kind?: GrantKind;
  /** Required when the granted kind is `paragraph`: the human-confirmed stop condition. */
  readonly stopWhen?: string;
  readonly actor: string;
  readonly approvalId: string;
}

/** One atomic poll of a request's decision. `waitMs` looping belongs to the caller. */
export interface WaitInput {
  readonly requestId: string;
  readonly taskId: string;
  readonly leaseId: string;
  /** Identity domain of the task; omitted means the store's configured default domain. */
  readonly domainId?: string;
}

export type WaitStatus = "pending" | "granted" | "denied" | "consumed" | "expired" | "cancelled";

export interface WaitResult {
  readonly status: WaitStatus;
  readonly requestId: string;
  readonly kind?: GrantKind;
  readonly grantId?: string;
  readonly stopWhen?: string;
  /** For a pending request: when the person's answer window closes. */
  readonly expiresAt?: number | null;
}

/** Which effective paragraph obligations apply to a task. */
export interface ContextQuery {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability?: string;
}

/** A paragraph obligation the device must inject into its agent's context. */
export interface ContextGrant {
  readonly grantId: string;
  readonly requestId: string | null;
  readonly capability: string;
  readonly scope?: Record<string, unknown>;
  readonly stopWhen: string;
  /** The original request's intent, so the device can remind the model why it has this grant. */
  readonly intent: GrantIntent;
}

/** The device reports it reached the paragraph's stop condition. */
export interface EndInput {
  readonly grantId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly reason?: string;
}

/** The device abandons waiting for a request. */
export interface CancelInput {
  readonly requestId: string;
  readonly taskId: string;
  readonly leaseId: string;
}

/** An owner withdraws a still-pending request (distinct from granting or denying it). */
export interface OwnerCancelInput {
  readonly requestId: string;
  readonly actor: string;
  readonly reason: string;
}

/** A person revokes a grant through the owner-authenticated API. */
export interface RevokeInput {
  readonly grantId: string;
  /** Human actor recorded in `revoked_by`. */
  readonly actor: string;
  readonly reason: string;
}

export interface GrantListOptions {
  /** Include consumed/revoked/expired grants for the audit view. Default: effective only. */
  readonly includeInactive?: boolean;
}

/** Options for reading a conversation's request history. */
export interface RequestListOptions {
  /** How many newest requests to return. Default 100; an integer in 1..500. */
  readonly limit?: number;
}

/** Which device-facing path recorded a use. */
export type UsageSource = "authorize" | "wait" | "backfill";

/** One successful device-facing use of a grant. Append-only; never updated or deleted. */
export interface PermissionUsage {
  readonly usageId: string;
  readonly domainId: string;
  readonly grantId: string;
  /** The request that created the grant, when this use is its delivery. Direct standing-grant matches have no request. */
  readonly requestId: string | null;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability: string;
  readonly scope?: Record<string, unknown>;
  readonly kind: GrantKind;
  readonly stopWhen?: string;
  readonly grantedBy: string;
  readonly approvalId: string;
  readonly taskId: string;
  readonly leaseId: string;
  readonly clientRequestId: string;
  readonly callId: string | null;
  readonly usedAt: number;
  readonly source: UsageSource;
}

/** Options for reading a conversation's per-use grant ledger. */
export interface UsageListOptions extends DomainQuery {
  /** How many newest uses to return. Default 100; an integer in 1..500. */
  readonly limit?: number;
  /** Only uses of this grant. */
  readonly grantId?: string;
  /** Only uses by this device. */
  readonly deviceId?: string;
}

export interface CloseSessionResult {
  readonly revokedGrants: number;
  readonly cancelledRequests: number;
}

/** What withdrawing one revoked device touched. Both counts only include rows changed now. */
export interface RevokeDeviceResult {
  readonly revokedGrants: number;
  readonly cancelledRequests: number;
}

/** What ending one device task touched. Both counts only include rows changed now. */
export interface CloseTaskResult {
  readonly revokedGrants: number;
  readonly cancelledRequests: number;
}

const DEFAULTS = {
  /** How long an unanswered request stays pending. */
  requestTtlMs: 10 * 60 * 1000,
  /** How long a human-answered, still unclaimed `single` remains available to `wait`. */
  singleMaxAgeMs: 15 * 60 * 1000,
};

/** Bounds of the owner-facing request history: newest first, never unbounded. */
export const REQUEST_HISTORY_DEFAULTS = {
  limit: 100,
  maxLimit: 500,
} as const;

const KINDS: readonly GrantKind[] = ["permanent", "single", "paragraph", "task"];

const PROJECT_POLICY_SCHEMA = `
CREATE TABLE IF NOT EXISTS permission_project_policy (
  project_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  policy TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (project_id, permission)
);
`;

const TABLES = `
CREATE TABLE IF NOT EXISTS permission_request (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  scope_json TEXT,
  intent_json TEXT NOT NULL,
  requested TEXT NOT NULL,
  stop_when TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  decision TEXT,
  task_id TEXT,
  lease_id TEXT,
  client_request_id TEXT,
  call_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at INTEGER,
  delivered_at INTEGER,
  answered_by TEXT,
  approval_id TEXT,
  cancelled_at INTEGER,
  cancelled_by TEXT,
  cancel_reason TEXT
);

CREATE TABLE IF NOT EXISTS permission_grant (
  grant_id TEXT PRIMARY KEY,
  request_id TEXT,
  session_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  scope_json TEXT,
  kind TEXT NOT NULL,
  stop_when TEXT,
  created_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER,
  revoke_reason TEXT,
  granted_by TEXT,
  revoked_by TEXT,
  approval_id TEXT,
  expires_at INTEGER
);
`;

/**
 * Tables that existed in v1 only had their original columns. `CREATE TABLE IF NOT EXISTS` does
 * nothing to an existing table, so each new column is added by a guarded `ALTER TABLE` (the same
 * explicit, idempotent pattern as the task store). We deliberately do not use a global
 * `PRAGMA user_version`: memory/task/permission stores share the default `memory.db`, and a single
 * global counter would make the stores fight over its meaning.
 */
const REQUEST_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "task_id", sql: "ALTER TABLE permission_request ADD COLUMN task_id TEXT" },
  { name: "lease_id", sql: "ALTER TABLE permission_request ADD COLUMN lease_id TEXT" },
  { name: "client_request_id", sql: "ALTER TABLE permission_request ADD COLUMN client_request_id TEXT" },
  { name: "call_id", sql: "ALTER TABLE permission_request ADD COLUMN call_id TEXT" },
  { name: "status", sql: "ALTER TABLE permission_request ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'" },
  { name: "expires_at", sql: "ALTER TABLE permission_request ADD COLUMN expires_at INTEGER" },
  { name: "delivered_at", sql: "ALTER TABLE permission_request ADD COLUMN delivered_at INTEGER" },
  { name: "answered_by", sql: "ALTER TABLE permission_request ADD COLUMN answered_by TEXT" },
  { name: "approval_id", sql: "ALTER TABLE permission_request ADD COLUMN approval_id TEXT" },
  { name: "cancelled_at", sql: "ALTER TABLE permission_request ADD COLUMN cancelled_at INTEGER" },
  { name: "cancelled_by", sql: "ALTER TABLE permission_request ADD COLUMN cancelled_by TEXT" },
  { name: "cancel_reason", sql: "ALTER TABLE permission_request ADD COLUMN cancel_reason TEXT" },
];

const GRANT_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "granted_by", sql: "ALTER TABLE permission_grant ADD COLUMN granted_by TEXT" },
  { name: "revoked_by", sql: "ALTER TABLE permission_grant ADD COLUMN revoked_by TEXT" },
  { name: "approval_id", sql: "ALTER TABLE permission_grant ADD COLUMN approval_id TEXT" },
  { name: "expires_at", sql: "ALTER TABLE permission_grant ADD COLUMN expires_at INTEGER" },
];

/** Created after the column migration, because the indexes reference v2 columns. */
const INDEXES = `
CREATE INDEX IF NOT EXISTS permission_grant_lookup
  ON permission_grant(session_id, device_id, capability, revoked_at);

CREATE INDEX IF NOT EXISTS permission_grant_request
  ON permission_grant(request_id);

CREATE INDEX IF NOT EXISTS permission_request_session_status
  ON permission_request(session_id, status, created_at);

-- authorize is idempotent per (task, lease, clientRequestId). Legacy rows have no task id and are
-- excluded, so v1 data can be migrated without inventing a key.
CREATE UNIQUE INDEX IF NOT EXISTS permission_request_client_key
  ON permission_request(task_id, lease_id, client_request_id)
  WHERE task_id IS NOT NULL AND client_request_id IS NOT NULL;
`;

/**
 * The per-use ledger. Requests and grants record decisions and lifecycle; this table records each
 * time a device was allowed to act under a grant. It is append-only at the database boundary and
 * uses the same `(task, lease, clientRequestId)` key as request creation so authorize/wait replays
 * cannot double-count a use. Legacy v1 grants never reach it.
 */
const USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS permission_usage (
  usage_id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  request_id TEXT,
  session_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  scope_json TEXT,
  kind TEXT NOT NULL,
  stop_when TEXT,
  granted_by TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  call_id TEXT,
  used_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  domain_id TEXT NOT NULL DEFAULT 'default'
);

CREATE UNIQUE INDEX IF NOT EXISTS permission_usage_use_key
  ON permission_usage(task_id, lease_id, client_request_id);

CREATE INDEX IF NOT EXISTS permission_usage_session
  ON permission_usage(session_id, used_at DESC, usage_id DESC);

CREATE INDEX IF NOT EXISTS permission_usage_grant
  ON permission_usage(grant_id, used_at DESC);

CREATE INDEX IF NOT EXISTS permission_usage_device
  ON permission_usage(device_id, used_at DESC);

CREATE INDEX IF NOT EXISTS permission_usage_request
  ON permission_usage(request_id);

-- Append-only: the ledger rejects updates and deletes at the database boundary.
CREATE TRIGGER IF NOT EXISTS permission_usage_no_update
  BEFORE UPDATE ON permission_usage
  BEGIN SELECT RAISE(ABORT, 'permission_usage is append-only'); END;
CREATE TRIGGER IF NOT EXISTS permission_usage_no_delete
  BEFORE DELETE ON permission_usage
  BEGIN SELECT RAISE(ABORT, 'permission_usage is append-only'); END;
`;

export interface SqlitePermissionStoreOptions {
  readonly now?: () => number;
  /** TTL of an unanswered pending request. Default 10 minutes. */
  readonly requestTtlMs?: number;
  /** TTL of an answered-but-unclaimed single grant. Default 15 minutes. */
  readonly singleMaxAgeMs?: number;
  /** Domain used for omitted domain ids and the one-time legacy backfill. */
  readonly defaultDomainId?: string;
}

/**
 * Permissions in SQLite.
 *
 * Every state-changing operation runs in `BEGIN IMMEDIATE`; with file-backed databases that is
 * what makes the human-answer race and the single-use claim race have exactly one winner.
 */
export class SqlitePermissionStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #requestTtlMs: number;
  readonly #singleMaxAgeMs: number;
  readonly #defaultDomainId: string;

  constructor(path: string, options: SqlitePermissionStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
    this.#db.exec(TABLES);
    this.#migrate();
    this.#db.exec(INDEXES);
    this.#db.exec(USAGE_SCHEMA);
    this.#migrateUsage();
    this.#db.exec(PROJECT_POLICY_SCHEMA);
    this.#now = options.now ?? (() => Date.now());
    const requestTtlMs = options.requestTtlMs ?? DEFAULTS.requestTtlMs;
    const singleMaxAgeMs = options.singleMaxAgeMs ?? DEFAULTS.singleMaxAgeMs;
    if (!(Number.isFinite(requestTtlMs) && requestTtlMs > 0)) {
      throw new Error("requestTtlMs must be a positive number");
    }
    if (!(Number.isFinite(singleMaxAgeMs) && singleMaxAgeMs > 0)) {
      throw new Error("singleMaxAgeMs must be a positive number");
    }
    this.#requestTtlMs = requestTtlMs;
    this.#singleMaxAgeMs = singleMaxAgeMs;
  }

  /** Bring a v1 database up to the v2 shape. Idempotent; uses column inspection only. */
  #migrate(): void {
    const requestColumns = this.#columns("permission_request");
    let addedStatus = false;
    for (const column of REQUEST_ADDED_COLUMNS) {
      if (requestColumns.has(column.name)) continue;
      this.#db.exec(column.sql);
      if (column.name === "status") addedStatus = true;
    }
    const grantColumns = this.#columns("permission_grant");
    for (const column of GRANT_ADDED_COLUMNS) {
      if (grantColumns.has(column.name)) continue;
      this.#db.exec(column.sql);
    }
    if (addedStatus) {
      // v1 rows had only `decision`; derive the lifecycle status once.
      this.#db.exec(
        "UPDATE permission_request SET status = CASE WHEN decision IS NULL THEN 'pending' ELSE 'answered' END",
      );
      // v1 pending requests predate task-scoped authorize and have no TTL. They could only be
      // answered by the retired model-facing path, so keep them readable but inert.
      this.#db.exec("UPDATE permission_request SET status = 'expired' WHERE status = 'pending' AND task_id IS NULL");
    }
  }

  /**
   * Add `domain_id` to the append-only usage ledger once. The no-update trigger must be dropped
   * for the one-time legacy backfill and recreated immediately; the ledger stays append-only.
   */
  #migrateUsage(): void {
    if (!this.#columns("permission_usage").has("domain_id")) {
      this.#db.exec("DROP TRIGGER IF EXISTS permission_usage_no_update");
      this.#db.exec("DROP TRIGGER IF EXISTS permission_usage_no_delete");
      ensureDomainColumn(this.#db, "permission_usage", this.#defaultDomainId);
      this.#db.exec(USAGE_SCHEMA);
    }
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS permission_usage_domain ON permission_usage(domain_id, session_id, used_at DESC, usage_id DESC)",
    );
  }

  #columns(table: string): Set<string> {
    const rows = this.#db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
    return new Set(rows.map((row) => String(row.name)));
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      throw error;
    }
  }

  /**
   * The atomic device-side entry point: either match a standing permanent/paragraph/task grant, reuse
   * the idempotent request for `(taskId, leaseId, clientRequestId)`, or create a new pending
   * request. A `single` grant is never handed out here — only `wait` can claim it.
   * @param input - subject, origin session/device, task/lease context, and idempotency key.
   * @returns granted (with the matching grant) or pending (with the request id).
   */
  authorize(input: AuthorizeInput): AuthorizeResult {
    const taskId = requireId(input.taskId, "taskId");
    const leaseId = requireId(input.leaseId, "leaseId");
    const clientRequestId = requireId(input.clientRequestId, "clientRequestId");
    const sessionId = requireId(input.sessionId, "sessionId");
    const deviceId = requireId(input.deviceId, "deviceId");
    const capability = requireId(input.capability, "capability");
    const domainId = this.#domainFor(input.domainId);
    const intent = normalizeIntent(input.intent);
    validateRequested(input.requested, input.stopWhen);
    if (input.callId !== undefined) requireId(input.callId, "callId");
    if (input.expiresAt !== undefined && !Number.isFinite(input.expiresAt)) {
      throw new Error("authorize needs a finite expiresAt when provided");
    }
    const scopeKey = scopeKeyOf(input.scope);

    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);

      const existing = this.#requestByClientKey(taskId, leaseId, clientRequestId);
      const matching = this.#matchingGrant({ sessionId, deviceId, capability, scopeKey, taskId, now });
      if (matching !== undefined) {
        // The idempotent retry may be the first time the device sees a permanent/paragraph/task answer
        // that a human gave after the original authorize response was lost. It just took the
        // decision, so mark that specific answered request delivered. A single is never delivered
        // here: only `wait` can consume it.
        let deliveredOwn = false;
        if (existing !== undefined && existing.status === "answered" && existing.decision === "grant") {
          const ownGrant = this.#grantByRequest(existing.requestId);
          if (ownGrant !== undefined && ownGrant.kind !== "single" && isEffectiveGrant(ownGrant, now)) {
            deliveredOwn = this.#markDelivered(existing.requestId, now);
          }
        }
        // A use is one device-facing grant decision, not one poll. A delivered request is a
        // replay; a fresh direct match (or the first delivery of an answered request) is a use.
        // The unique (task, lease, clientRequestId) key also dedupes concurrent retries.
        if (existing === undefined || existing.status !== "delivered") {
          this.#recordUsage({
            grant: toGrant(matching),
            requestId: deliveredOwn && existing !== undefined ? existing.requestId : null,
            domainId,
            taskId,
            leaseId,
            clientRequestId,
            callId: input.callId ?? existing?.callId ?? null,
            now,
            source: "authorize",
          });
        }
        return {
          status: "granted",
          kind: matching.kind as GrantKind,
          grantId: matching.grant_id,
          ...(matching.stop_when === null ? {} : { stopWhen: matching.stop_when }),
          expiresAt: matching.expires_at === null ? null : Number(matching.expires_at),
        };
      }

      if (existing !== undefined) return this.#authorizeExisting(existing, now);

      const ttlExpiry = now + this.#requestTtlMs;
      const expiresAt = input.expiresAt === undefined ? ttlExpiry : Math.min(ttlExpiry, input.expiresAt);
      if (expiresAt <= now) throw new Error("the permission request deadline has already passed");

      const requestId = randomId("req");
      this.#db
        .prepare(
          `INSERT INTO permission_request
             (request_id, session_id, device_id, capability, scope_json, intent_json, requested,
              stop_when, created_at, task_id, lease_id, client_request_id, call_id, status, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .run(
          requestId,
          sessionId,
          deviceId,
          capability,
          scopeKey,
          JSON.stringify(intent),
          input.requested,
          input.stopWhen ?? null,
          now,
          taskId,
          leaseId,
          clientRequestId,
          input.callId ?? null,
          expiresAt,
        );
      return { status: "pending", requestId, expiresAt };
    });
  }

  /**
   * Record a human answer. Requires a non-empty actor and approvalId; a grant kind may be narrower
   * or wider than requested, but a paragraph answer must carry the human-confirmed `stopWhen`.
   * Repeating the same decision is idempotent; a different decision is rejected.
   * @param input - request id, decision, optional kind/stopWhen, and human audit fields.
   * @returns the created (or existing) grant, or undefined for a deny.
   */
  answer(input: AnswerInput): Grant | undefined {
    const requestId = requireId(input.requestId, "requestId");
    const actor = requireText(input.actor, "actor");
    const approvalId = requireId(input.approvalId, "approvalId");
    if (input.decision !== "grant" && input.decision !== "deny") {
      throw new Error(`unknown answer decision: ${String(input.decision)}`);
    }

    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const request = this.#request(requestId);
      if (request === undefined) throw new Error(`permission request not found: ${requestId}`);
      if (request.taskId === null) {
        throw new Error(`legacy permission request has no task and cannot be answered: ${requestId}`);
      }
      if (request.status === "expired") throw new Error(`permission request already expired: ${requestId}`);
      if (request.status === "cancelled") throw new Error(`permission request already cancelled: ${requestId}`);

      // Already answered (and maybe delivered): only an identical replay is accepted.
      if (request.decision !== null) {
        const existing = this.#grantByRequest(requestId);
        if (!sameAnswer(input, request, existing)) {
          throw new Error(`permission request already answered differently: ${requestId}`);
        }
        if (request.decision === "deny") return undefined;
        if (existing === undefined) throw new Error(`permission request grants nothing: ${requestId}`);
        return existing;
      }
      if (request.status !== "pending") {
        throw new Error(`permission request is not answerable in status ${request.status}: ${requestId}`);
      }

      if (input.decision === "deny") {
        if (input.kind !== undefined) throw new Error("a deny answer takes no kind");
        const result = this.#db
          .prepare(
            `UPDATE permission_request
             SET status = 'answered', decision = 'deny', answered_at = ?, answered_by = ?, approval_id = ?
             WHERE request_id = ? AND status = 'pending' AND decision IS NULL`,
          )
          .run(now, actor, approvalId, requestId);
        if (Number(result.changes) !== 1) {
          throw new Error(`permission request changed while answering: ${requestId}`);
        }
        return undefined;
      }

      if (input.kind === undefined) throw new Error("a grant answer needs a kind");
      const kind = assertKind(input.kind, "answer kind");
      const stopWhen = kind === "paragraph" ? requireText(input.stopWhen, "a paragraph answer needs a human-confirmed stopWhen") : input.stopWhen;

      const result = this.#db
        .prepare(
          `UPDATE permission_request
           SET status = 'answered', decision = 'grant', answered_at = ?, answered_by = ?, approval_id = ?
           WHERE request_id = ? AND status = 'pending' AND decision IS NULL`,
        )
        .run(now, actor, approvalId, requestId);
      if (Number(result.changes) !== 1) {
        throw new Error(`permission request changed while answering: ${requestId}`);
      }

      const grantId = randomId("grant");
      this.#db
        .prepare(
          `INSERT INTO permission_grant
             (grant_id, request_id, session_id, device_id, capability, scope_json, kind, stop_when,
              created_at, granted_by, approval_id, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          grantId,
          requestId,
          request.sessionId,
          request.deviceId,
          request.capability,
          scopeKeyOf(request.scope),
          kind,
          kind === "paragraph" ? (stopWhen as string) : null,
          now,
          actor,
          approvalId,
          kind === "single" ? now + this.#singleMaxAgeMs : null,
        );
      return this.#grant(grantId) as Grant;
    });
  }

  /**
   * Take the decision for a request, atomically. This is one non-blocking poll; callers implement
   * `waitMs` by looping. A `single` decision is consumed by the same conditional update that marks
   * it delivered, so two concurrent waiters cannot both receive `granted`, and a retry after a lost
   * response sees `consumed` rather than a second grant.
   * @param input - request id and the task/lease it belongs to.
   * @returns the current status; `pending` means "poll again".
   */
  wait(input: WaitInput): WaitResult {
    const requestId = requireId(input.requestId, "requestId");
    const taskId = requireId(input.taskId, "taskId");
    const leaseId = requireId(input.leaseId, "leaseId");
    const domainId = this.#domainFor(input.domainId);

    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const request = this.#request(requestId);
      if (request === undefined) throw new Error(`permission request not found: ${requestId}`);
      if (request.taskId !== taskId || request.leaseId !== leaseId) {
        throw new Error(`permission request does not belong to this task/lease: ${requestId}`);
      }
      if (request.status === "pending") {
        return { status: "pending", requestId, expiresAt: request.expiresAt };
      }
      if (request.status === "expired") return { status: "expired", requestId };
      if (request.status === "cancelled") return { status: "cancelled", requestId };

      if (request.decision === "deny") {
        this.#markDelivered(requestId, now);
        return { status: "denied", requestId };
      }
      if (request.decision !== "grant") {
        throw new Error(`permission request has no decision to deliver: ${requestId}`);
      }

      const grant = this.#grantByRequest(requestId);
      if (grant === undefined) throw new Error(`permission request has no grant to deliver: ${requestId}`);

      if (grant.kind === "single") {
        if (grant.usedAt !== null) {
          this.#markDelivered(requestId, now);
          return { status: "consumed", requestId, kind: "single", grantId: grant.grantId };
        }
        if (grant.revokedAt !== null) {
          if (grant.revokeReason === "next user message") {
            this.#markRequestStatus(requestId, "expired");
            return { status: "expired", requestId };
          }
          this.#markRequestStatus(requestId, "cancelled");
          return { status: "cancelled", requestId };
        }
        if (grant.expiresAt !== null && grant.expiresAt <= now) {
          this.#markRequestStatus(requestId, "expired");
          return { status: "expired", requestId };
        }
        // The CAS: only a still-unused, still-live single can be consumed. It and the "delivered"
        // transition happen in the same transaction.
        const claimed = this.#db
          .prepare(
            `UPDATE permission_grant SET used_at = ?
             WHERE grant_id = ? AND kind = 'single' AND used_at IS NULL AND revoked_at IS NULL
               AND (expires_at IS NULL OR expires_at > ?)`,
          )
          .run(now, grant.grantId, now);
        if (Number(claimed.changes) !== 1) {
          return this.#waitFailedClaim(requestId, grant.grantId, now);
        }
        this.#recordUsage({
          grant,
          requestId,
          domainId,
          taskId,
          leaseId,
          clientRequestId: requireId(request.clientRequestId, "clientRequestId"),
          callId: request.callId,
          now,
          source: "wait",
        });
        this.#markDelivered(requestId, now);
        return {
          status: "granted",
          requestId,
          kind: "single",
          grantId: grant.grantId,
        };
      }

      if (grant.revokedAt !== null) {
        this.#markRequestStatus(requestId, "cancelled");
        return { status: "cancelled", requestId };
      }
      if (grant.expiresAt !== null && grant.expiresAt <= now) {
        return { status: "expired", requestId };
      }
      const delivered = this.#markDelivered(requestId, now);
      if (delivered) {
        this.#recordUsage({
          grant,
          requestId,
          domainId,
          taskId,
          leaseId,
          clientRequestId: requireId(request.clientRequestId, "clientRequestId"),
          callId: request.callId,
          now,
          source: "wait",
        });
      }
      return {
        status: "granted",
        requestId,
        kind: grant.kind,
        grantId: grant.grantId,
        ...(grant.stopWhen === undefined ? {} : { stopWhen: grant.stopWhen }),
      };
    });
  }

  /**
   * Effective paragraph obligations for the origin session/device. The device injects these into
   * its agent context and is expected to call `end` when the stop condition is reached.
   * @param query - the limited subject.
   * @returns standing paragraph grants, oldest first.
   */
  context(query: ContextQuery): readonly ContextGrant[] {
    const sessionId = requireId(query.sessionId, "sessionId");
    const deviceId = requireId(query.deviceId, "deviceId");
    if (query.capability !== undefined) requireId(query.capability, "capability");
    const now = this.#now();
    const rows = this.#db
      .prepare(
        `SELECT g.*, r.intent_json AS request_intent_json
         FROM permission_grant g
         JOIN permission_request r ON r.request_id = g.request_id
         WHERE g.session_id = ? AND g.device_id = ? AND g.kind = 'paragraph'
           AND (? IS NULL OR g.capability = ?)
         ORDER BY g.created_at ASC`,
      )
      .all(sessionId, deviceId, query.capability ?? null, query.capability ?? null) as unknown as ContextRow[];
    const result: ContextGrant[] = [];
    for (const row of rows) {
      if (!isEffectiveGrantRow(row, now)) continue;
      if (row.kind !== "paragraph" || row.stop_when === null) continue;
      let intent: GrantIntent;
      try {
        intent = JSON.parse(row.request_intent_json) as GrantIntent;
      } catch {
        continue;
      }
      if (String(intent?.what ?? "").trim() === "" || String(intent?.why ?? "").trim() === "") continue;
      result.push({
        grantId: row.grant_id,
        requestId: row.request_id,
        capability: row.capability,
        ...(row.scope_json === null ? {} : { scope: JSON.parse(row.scope_json) as Record<string, unknown> }),
        stopWhen: row.stop_when,
        intent,
      });
    }
    return result;
  }

  /** The device reports reaching a paragraph's stop condition; revoke it for audit. */
  end(input: EndInput): Grant {
    const grantId = requireId(input.grantId, "grantId");
    const sessionId = requireId(input.sessionId, "sessionId");
    const deviceId = requireId(input.deviceId, "deviceId");
    const rawReason = input.reason === undefined ? "stopWhen reached" : requireText(input.reason, "reason");
    const reason = rawReason.startsWith("device:") ? rawReason : `device: ${rawReason}`;

    return this.#transaction(() => {
      const now = this.#now();
      const grant = this.#grant(grantId);
      if (grant === undefined) throw new Error(`permission grant not found: ${grantId}`);
      if (grant.kind !== "paragraph") throw new Error(`only a paragraph grant can be ended by the device: ${grantId}`);
      if (grant.sessionId !== sessionId || grant.deviceId !== deviceId) {
        throw new Error(`permission grant does not belong to this session/device: ${grantId}`);
      }
      if (grant.revokedAt === null) {
        this.#db
          .prepare(
            `UPDATE permission_grant
             SET revoked_at = ?, revoked_by = 'device', revoke_reason = ?
             WHERE grant_id = ? AND revoked_at IS NULL`,
          )
          .run(now, reason, grantId);
        this.#cancelUndeliveredRequestForGrant(grant.requestId);
      }
      return this.#grant(grantId) as Grant;
    });
  }

  /** The device abandons waiting. Terminal requests are untouched. */
  cancel(input: CancelInput): PermissionRequest {
    const requestId = requireId(input.requestId, "requestId");
    const taskId = requireId(input.taskId, "taskId");
    const leaseId = requireId(input.leaseId, "leaseId");

    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const request = this.#request(requestId);
      if (request === undefined) throw new Error(`permission request not found: ${requestId}`);
      if (request.taskId !== taskId || request.leaseId !== leaseId) {
        throw new Error(`permission request does not belong to this task/lease: ${requestId}`);
      }
      if (request.status === "pending") {
        this.#markRequestStatus(requestId, "cancelled");
      } else if (request.status === "answered") {
        this.#markRequestStatus(requestId, "cancelled");
        this.#db
          .prepare(
            `UPDATE permission_grant
             SET revoked_at = ?, revoked_by = 'device', revoke_reason = 'request cancelled'
             WHERE request_id = ? AND revoked_at IS NULL AND used_at IS NULL`,
          )
          .run(now, requestId);
      }
      return this.#request(requestId) as PermissionRequest;
    });
  }

  /**
   * An owner withdraws one pending request. Already answered/delivered/expired/cancelled rows are
   * not rewritten: answered requests stay under the grant/revoke lifecycle instead.
   */
  ownerCancel(input: OwnerCancelInput): PermissionRequest {
    const requestId = requireId(input.requestId, "requestId");
    const actor = requireText(input.actor, "actor");
    const reason = requireText(input.reason, "reason");

    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const request = this.#request(requestId);
      if (request === undefined) throw new Error(`permission request not found: ${requestId}`);
      if (request.status !== "pending") {
        throw new Error(`permission request is already ${request.status}: ${requestId}`);
      }
      const changed = this.#db
        .prepare(
          `UPDATE permission_request
           SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?
           WHERE request_id = ? AND status = 'pending'`,
        )
        .run(now, actor, reason, requestId);
      if (Number(changed.changes) !== 1) {
        throw new Error(`permission request is already answered: ${requestId}`);
      }
      return this.#request(requestId) as PermissionRequest;
    });
  }

  /**
   * The device task ended (reported terminal, cancelled by the owner, or reaped). Undelivered
   * requests for that task are cancelled and their grants revoked; task-scoped grants already
   * delivered for that task are revoked too. Wider grants the owner chose explicitly (permanent,
   * paragraph, single) survive unless they were never delivered.
   */
  closeTask(taskId: string, reason?: string, now?: number): CloseTaskResult {
    const task = requireId(taskId, "taskId");
    const why = reason === undefined ? "task ended" : requireText(reason, "reason");
    const at = now ?? this.#now();
    return this.#transaction(() => {
      this.#sweep(at);
      const requests = this.#db
        .prepare(
          `UPDATE permission_request
           SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'task', cancel_reason = ?
           WHERE task_id = ? AND status IN ('pending', 'answered')`,
        )
        .run(at, why, task);
      const grants = this.#db
        .prepare(
          `UPDATE permission_grant
           SET revoked_at = ?, revoked_by = 'task', revoke_reason = ?
           WHERE revoked_at IS NULL AND used_at IS NULL
             AND (kind = 'task' OR request_id IN (
               SELECT request_id FROM permission_request
               WHERE task_id = ? AND status = 'cancelled' AND cancelled_by = 'task'
             ))`,
        )
        .run(at, why, task);
      return { revokedGrants: Number(grants.changes), cancelledRequests: Number(requests.changes) };
    });
  }

  /** A person revokes a grant (or a paragraph obligation) from the owner-authenticated API. */
  revoke(input: RevokeInput): Grant | undefined {
    const grantId = requireId(input.grantId, "grantId");
    const actor = requireText(input.actor, "actor");
    const reason = requireText(input.reason, "reason");

    return this.#transaction(() => {
      const now = this.#now();
      const grant = this.#grant(grantId);
      if (grant === undefined) return undefined;
      if (grant.revokedAt === null) {
        this.#db
          .prepare(
            `UPDATE permission_grant
             SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
             WHERE grant_id = ? AND revoked_at IS NULL`,
          )
          .run(now, actor, reason, grantId);
      }
      // An answer that created this grant but was never delivered is no longer deliverable.
      this.#cancelUndeliveredRequestForGrant(grant.requestId);
      return this.#grant(grantId) as Grant;
    });
  }

  /**
   * The origin conversation ended: every standing grant is revoked and every not-yet-delivered
   * request is cancelled. Delivered decisions stay for the audit record.
   * @param sessionId - the origin cloud conversation.
   */
  closeSession(sessionId: string): CloseSessionResult {
    const session = requireId(sessionId, "sessionId");
    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const grants = this.#db
        .prepare(
          `UPDATE permission_grant
           SET revoked_at = ?, revoked_by = 'session', revoke_reason = 'session closed'
           WHERE session_id = ? AND revoked_at IS NULL AND used_at IS NULL`,
        )
        .run(now, session);
      const requests = this.#db
        .prepare(
          `UPDATE permission_request SET status = 'cancelled'
           WHERE session_id = ? AND status IN ('pending', 'answered')`,
        )
        .run(session);
      return {
        revokedGrants: Number(grants.changes),
        cancelledRequests: Number(requests.changes),
      };
    });
  }

  /**
   * Withdraw one device completely, across every origin conversation it was granted in.
   *
   * Device revocation is stronger than closing one conversation: the device may be re-paired
   * with the same agentId and fresh credentials, so nothing keyed by that device may stay
   * effective. In one transaction this:
   *
   *   - revokes every unrevoked, unused grant of the device (permanent, paragraph, and any
   *     unclaimed single) with an explicit `revoked_by = 'device-revocation'` and audit reason;
   *     consumed singles keep their `used_at` and are not touched;
   *   - cancels every still-undelivered request of the device (pending or answered), keeping the
   *     rows and recording `cancelled_at` / `cancelled_by` / `cancel_reason`; terminal rows
   *     (delivered, expired, cancelled) are left untouched.
   *
   * It only filters by `device_id`, so grants and requests of other devices and of other
   * conversations belonging to other devices are unaffected. Revocation is idempotent: a second
   * call changes nothing and reports zero. Expiry is swept first so a due request is recorded as
   * `expired` rather than rewritten into `cancelled`.
   *
   * @param agentId - the revoked device's agent id (the device key on grants/requests).
   * @param reason - audit reason recorded on the grants and requests.
   * @param now - optional commit time (the gateway's revocation time); defaults to the store clock.
   * @returns counts of grants and requests changed by this call.
   */
  revokeDevice(agentId: string, reason: string, now?: number): RevokeDeviceResult {
    const device = requireId(agentId, "agentId");
    const revocationReason = requireText(reason, "reason");
    if (now !== undefined && (typeof now !== "number" || !Number.isFinite(now))) {
      throw new Error("revokeDevice needs a finite now when provided");
    }

    return this.#transaction(() => {
      const at = now === undefined ? this.#now() : now;
      this.#sweep(at);
      const grants = this.#db
        .prepare(
          `UPDATE permission_grant
           SET revoked_at = ?, revoked_by = 'device-revocation', revoke_reason = ?
           WHERE device_id = ? AND revoked_at IS NULL AND used_at IS NULL`,
        )
        .run(at, revocationReason, device);
      const requests = this.#db
        .prepare(
          `UPDATE permission_request
           SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'device-revocation',
               cancel_reason = ?
           WHERE device_id = ? AND status IN ('pending', 'answered')`,
        )
        .run(at, revocationReason, device);
      return {
        revokedGrants: Number(grants.changes),
        cancelledRequests: Number(requests.changes),
      };
    });
  }

  /**
   * The person sent another message in the origin conversation: every unclaimed single grant for
   * that session dies now. The event is only an optimization; TTL and atomic consumption are the
   * correctness guarantees.
   * @returns how many unclaimed single grants were ended.
   */
  onUserMessage(sessionId: string): number {
    const session = requireId(sessionId, "sessionId");
    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const result = this.#db
        .prepare(
          `UPDATE permission_grant
           SET revoked_at = ?, revoked_by = 'system', revoke_reason = 'next user message'
           WHERE session_id = ? AND kind = 'single' AND used_at IS NULL AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .run(now, session, now);
      // Make the affected request status accurate for anyone reading it by id.
      this.#db
        .prepare(
          `UPDATE permission_request SET status = 'expired'
           WHERE session_id = ? AND status = 'answered' AND decision = 'grant'
             AND EXISTS (
               SELECT 1 FROM permission_grant g
               WHERE g.request_id = permission_request.request_id
                 AND g.kind = 'single' AND g.used_at IS NULL
                 AND g.revoke_reason = 'next user message'
             )`,
        )
        .run(session);
      return Number(result.changes);
    });
  }

  /**
   * Lazy expiry sweep, also callable by a periodic timer. Marks due pending requests expired and
   * answered-but-unclaimed single requests whose grant expired (or whose grant died on a user
   * message) expired.
   * @returns how many requests transitioned to expired.
   */
  expire(): number {
    return this.#transaction(() => this.#sweep(this.#now()));
  }

  /**
   * All requests of one origin conversation, newest first, including pending and terminal ones
   * (answered, delivered, expired, cancelled). Lazy expiry is applied first so `status` is current.
   * This is a read path: it does not answer, deliver, consume or revoke anything.
   * @param sessionId - the origin cloud conversation.
   * @param options - row limit (default 100, maximum 500).
   * @returns newest-first requests, including their decision and lifecycle status.
   */
  requests(sessionId: string, options: RequestListOptions = {}): readonly PermissionRequest[] {
    const session = requireId(sessionId, "sessionId");
    const limit = historyLimit(options.limit);
    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const rows = this.#db
        .prepare(
          `SELECT * FROM permission_request
           WHERE session_id = ?
           ORDER BY created_at DESC, request_id DESC
           LIMIT ?`,
        )
        .all(session, limit) as unknown as RequestRow[];
      return rows.map(toRequest);
    });
  }

  /** Requests still waiting for a human answer (sweep applied), oldest first. */
  pending(sessionId?: string): readonly PermissionRequest[] {
    return this.#transaction(() => {
      const now = this.#now();
      this.#sweep(now);
      const rows = (
        sessionId === undefined
          ? this.#db
              .prepare("SELECT * FROM permission_request WHERE status = 'pending' ORDER BY created_at ASC")
              .all()
          : this.#db
              .prepare(
                "SELECT * FROM permission_request WHERE session_id = ? AND status = 'pending' ORDER BY created_at ASC",
              )
              .all(requireId(sessionId, "sessionId"))
      ) as unknown as RequestRow[];
      return rows.map(toRequest);
    });
  }

  /**
   * Grants of one origin conversation.
   * @param sessionId - the origin cloud conversation.
   * @param options - `includeInactive` returns consumed/revoked/expired rows too (audit view).
   */
  grants(sessionId: string, options: GrantListOptions = {}): readonly Grant[] {
    const session = requireId(sessionId, "sessionId");
    const now = this.#now();
    const rows = this.#db
      .prepare("SELECT * FROM permission_grant WHERE session_id = ? ORDER BY created_at DESC")
      .all(session) as unknown as GrantRow[];
    return rows
      .filter((row) => options.includeInactive === true || isEffectiveGrantRow(row, now))
      .map(toGrant);
  }

  /**
   * Per-use ledger of one origin conversation, newest first. This is a read path: it neither
   * consumes, delivers, revokes nor records a use.
   * @param sessionId - the origin cloud conversation.
   * @param options - row limit (default 100, maximum 500), optional grant/device filter.
   */
  usage(sessionId: string, options: UsageListOptions = {}): readonly PermissionUsage[] {
    const session = requireId(sessionId, "sessionId");
    const limit = historyLimit(options.limit);
    const grantId = options.grantId === undefined ? null : requireId(options.grantId, "grantId");
    const deviceId = options.deviceId === undefined ? null : requireId(options.deviceId, "deviceId");
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const rows = this.#db
      .prepare(
        `SELECT * FROM permission_usage
         WHERE session_id = ?
           AND (? IS NULL OR grant_id = ?)
           AND (? IS NULL OR device_id = ?)
           AND (? IS NULL OR domain_id = ?)
         ORDER BY used_at DESC, usage_id DESC
         LIMIT ?`,
      )
      .all(
        session,
        grantId,
        grantId,
        deviceId,
        deviceId,
        selection.domainId,
        selection.domainId,
        limit,
      ) as unknown as UsageRow[];
    return rows.map(toUsage);
  }

  /**
   * Distinct origin conversations that have any request or grant row. The lifecycle owners use
   * this for the startup sweep of conversations that are closed or no longer exist.
   * @returns origin session ids in lexical order.
   */
  sessions(): readonly string[] {
    const rows = this.#db
      .prepare(
        `SELECT session_id FROM permission_request
         UNION
         SELECT session_id FROM permission_grant
         ORDER BY session_id`,
      )
      .all() as unknown as { session_id: string }[];
    return rows.map((row) => String(row.session_id));
  }

  /** One request by id, with lazy expiry applied so `status` is current. */
  getRequest(requestId: string): PermissionRequest | undefined {
    const id = requireId(requestId, "requestId");
    return this.#transaction(() => {
      this.#sweep(this.#now());
      return this.#request(id);
    });
  }

  /** One grant by id, including consumed/revoked/expired rows. */
  getGrant(grantId: string): Grant | undefined {
    return this.#grant(requireId(grantId, "grantId"));
  }

  /** Effective project-level policy: an owner override, otherwise the catalog default. */
  projectPermissionPolicy(
    projectId: string,
    permission: ProjectPermissionName,
  ): EffectiveProjectPermissionPolicy {
    const id = projectPermissionId(projectId);
    const name = projectPermissionName(permission);
    const row = this.#db
      .prepare("SELECT policy FROM permission_project_policy WHERE project_id = ? AND permission = ?")
      .get(id, name) as unknown as { readonly policy: string } | undefined;
    return row === undefined ? PROJECT_PERMISSIONS[name].defaultPolicy : row.policy as ProjectPermissionPolicy;
  }

  /** Every project-level permission for one project, with defaults and override metadata. */
  projectPermissionPolicies(projectId: string): readonly ProjectPermissionPolicyView[] {
    const id = projectPermissionId(projectId);
    const rows = this.#db
      .prepare("SELECT permission, policy, updated_at, updated_by FROM permission_project_policy WHERE project_id = ?")
      .all(id) as unknown as {
        readonly permission: string;
        readonly policy: string;
        readonly updated_at: number;
        readonly updated_by: string;
      }[];
    const byPermission = new Map(rows.map((row) => [row.permission, row]));
    return (Object.keys(PROJECT_PERMISSIONS) as ProjectPermissionName[]).map((permission) => {
      const row = byPermission.get(permission);
      const defaultPolicy = PROJECT_PERMISSIONS[permission].defaultPolicy;
      return {
        projectId: id,
        permission,
        policy: row === undefined ? defaultPolicy : row.policy as ProjectPermissionPolicy,
        defaultPolicy,
        override: row !== undefined,
        updatedAt: row === undefined ? null : Number(row.updated_at),
        updatedBy: row === undefined ? null : row.updated_by,
      };
    });
  }

  /** Project ids that have at least one stored policy override. */
  projectPermissionProjectIds(): readonly string[] {
    const rows = this.#db
      .prepare("SELECT DISTINCT project_id FROM permission_project_policy ORDER BY project_id")
      .all() as unknown as { readonly project_id: string }[];
    return rows.map((row) => row.project_id);
  }

  /** Set or clear one project-level permission override. Only an owner-authenticated caller. */
  setProjectPermissionPolicy(input: ProjectPermissionPolicyInput): ProjectPermissionPolicyView {
    const projectId = projectPermissionId(input.projectId);
    const permission = projectPermissionName(input.permission);
    const actor = requireText(input.actor, "actor");
    if (input.policy === null) {
      return this.#transaction(() => {
        this.#db
          .prepare("DELETE FROM permission_project_policy WHERE project_id = ? AND permission = ?")
          .run(projectId, permission);
        return this.projectPermissionPolicies(projectId).find((row) => row.permission === permission)!;
      });
    }
    if (input.policy !== "allow" && input.policy !== "ask" && input.policy !== "deny") {
      throw new Error("project permission policy must be allow, ask, or deny");
    }
    const now = this.#now();
    return this.#transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO permission_project_policy (project_id, permission, policy, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(project_id, permission) DO UPDATE SET
             policy = excluded.policy, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .run(projectId, permission, input.policy, now, actor);
      return this.projectPermissionPolicies(projectId).find((row) => row.permission === permission)!;
    });
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  #sweep(now: number): number {
    const pending = this.#db
      .prepare(
        `UPDATE permission_request SET status = 'expired'
         WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .run(now);
    const singles = this.#db
      .prepare(
        `UPDATE permission_request SET status = 'expired'
         WHERE status = 'answered' AND decision = 'grant'
           AND EXISTS (
             SELECT 1 FROM permission_grant g
             WHERE g.request_id = permission_request.request_id
               AND g.kind = 'single' AND g.used_at IS NULL
               AND (
                 (g.expires_at IS NOT NULL AND g.expires_at <= ?)
                 OR g.revoke_reason = 'next user message'
               )
           )`,
      )
      .run(now);
    return Number(pending.changes) + Number(singles.changes);
  }

  #matchingGrant(query: {
    readonly sessionId: string;
    readonly deviceId: string;
    readonly capability: string;
    readonly scopeKey: string | null;
    readonly taskId: string;
    readonly now: number;
  }): GrantRow | undefined {
    const rows = this.#db
      .prepare(
        `SELECT g.* FROM permission_grant g
         LEFT JOIN permission_request r ON r.request_id = g.request_id
         WHERE g.session_id = ? AND g.device_id = ? AND g.capability = ? AND g.revoked_at IS NULL
           AND g.granted_by IS NOT NULL AND g.approval_id IS NOT NULL
           AND (g.expires_at IS NULL OR g.expires_at > ?)
           AND (
             g.kind IN ('permanent', 'paragraph')
             OR (g.kind = 'task' AND r.task_id = ?)
           )
         ORDER BY g.created_at DESC, g.grant_id DESC`,
      )
      .all(query.sessionId, query.deviceId, query.capability, query.now, query.taskId) as unknown as GrantRow[];
    for (const row of rows) {
      if (!isEffectiveGrantRow(row, query.now)) continue;
      if (scopeKeyFromJson(row.scope_json) !== query.scopeKey) continue;
      return row;
    }
    return undefined;
  }

  #authorizeExisting(request: PermissionRequest, now: number): AuthorizeResult {
    const requestId = request.requestId;
    if (request.status === "pending" || request.status === "answered") {
      return { status: "pending", requestId, expiresAt: request.expiresAt };
    }
    if (request.status === "expired") return { status: "expired", requestId };
    if (request.status === "cancelled") return { status: "cancelled", requestId };
    // delivered
    if (request.decision === "deny") return { status: "denied", requestId };
    if (request.decision !== "grant") return { status: "denied", requestId };
    const grant = this.#grantByRequest(requestId);
    if (grant === undefined) return { status: "denied", requestId };
    if (grant.revokedAt !== null) {
      return { status: "revoked", requestId, kind: grant.kind, grantId: grant.grantId };
    }
    if (grant.expiresAt !== null && grant.expiresAt <= now) {
      return { status: "expired", requestId, kind: grant.kind, grantId: grant.grantId };
    }
    if (grant.kind === "single") {
      // A delivered single must have been consumed by the wait that delivered it. Never grant it
      // a second time, even if the row were somehow left unused.
      return {
        status: "consumed",
        requestId,
        kind: "single",
        grantId: grant.grantId,
      };
    }
    if (!isEffectiveGrant(grant, now)) {
      return { status: "cancelled", requestId, kind: grant.kind, grantId: grant.grantId };
    }
    return {
      status: "granted",
      requestId,
      kind: grant.kind,
      grantId: grant.grantId,
      ...(grant.stopWhen === undefined ? {} : { stopWhen: grant.stopWhen }),
      expiresAt: grant.expiresAt,
    };
  }

  #waitFailedClaim(requestId: string, grantId: string, now: number): WaitResult {
    // We lost to a concurrent waiter or the grant died between read and CAS.
    const grant = this.#grant(grantId);
    if (grant !== undefined && grant.usedAt !== null) {
      this.#markDelivered(requestId, now);
      return { status: "consumed", requestId, kind: "single", grantId };
    }
    if (grant !== undefined && grant.revokedAt !== null) {
      if (grant.revokeReason === "next user message") {
        this.#markRequestStatus(requestId, "expired");
        return { status: "expired", requestId };
      }
      this.#markRequestStatus(requestId, "cancelled");
      return { status: "cancelled", requestId };
    }
    this.#markRequestStatus(requestId, "expired");
    return { status: "expired", requestId };
  }

  /**
   * Append one use. Runs inside the caller's transaction so a failed ledger write rolls back the
   * grant decision; the unique key makes authorize/wait replays a no-op.
   */
  #recordUsage(input: {
    readonly grant: Grant;
    readonly requestId: string | null;
    readonly domainId: string;
    readonly taskId: string;
    readonly leaseId: string;
    readonly clientRequestId: string;
    readonly callId: string | null;
    readonly now: number;
    readonly source: UsageSource;
  }): void {
    const grantedBy = input.grant.grantedBy;
    const approvalId = input.grant.approvalId;
    if (
      grantedBy === null ||
      grantedBy.trim() === "" ||
      approvalId === null ||
      approvalId.trim() === ""
    ) {
      throw new Error(`permission usage needs a human-approved grant: ${input.grant.grantId}`);
    }
    this.#db
      .prepare(
        `INSERT INTO permission_usage
           (usage_id, grant_id, request_id, session_id, device_id, capability, scope_json, kind,
            stop_when, granted_by, approval_id, task_id, lease_id, client_request_id, call_id,
            used_at, source, domain_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id, lease_id, client_request_id) DO NOTHING`,
      )
      .run(
        randomId("usage"),
        input.grant.grantId,
        input.requestId,
        input.grant.sessionId,
        input.grant.deviceId,
        input.grant.capability,
        scopeKeyOf(input.grant.scope),
        input.grant.kind,
        input.grant.stopWhen ?? null,
        grantedBy,
        approvalId,
        requireId(input.taskId, "taskId"),
        requireId(input.leaseId, "leaseId"),
        requireId(input.clientRequestId, "clientRequestId"),
        input.callId,
        input.now,
        input.source,
        requireId(input.domainId, "domainId"),
      );
  }

  #markDelivered(requestId: string, now: number): boolean {
    const result = this.#db
      .prepare(
        `UPDATE permission_request SET status = 'delivered', delivered_at = ?
         WHERE request_id = ? AND status = 'answered'`,
      )
      .run(now, requestId);
    return Number(result.changes) === 1;
  }

  #markRequestStatus(requestId: string, status: "expired" | "cancelled"): void {
    this.#db
      .prepare(
        `UPDATE permission_request SET status = ?
         WHERE request_id = ? AND status IN ('pending', 'answered')`,
      )
      .run(status, requestId);
  }

  #cancelUndeliveredRequestForGrant(requestId: string | null): void {
    if (requestId === null) return;
    this.#db
      .prepare(
        `UPDATE permission_request SET status = 'cancelled'
         WHERE request_id = ? AND status = 'answered'`,
      )
      .run(requestId);
  }

  #requestByClientKey(
    taskId: string,
    leaseId: string,
    clientRequestId: string,
  ): PermissionRequest | undefined {
    const row = this.#db
      .prepare(
        `SELECT * FROM permission_request
         WHERE task_id = ? AND lease_id = ? AND client_request_id = ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(taskId, leaseId, clientRequestId) as unknown as RequestRow | undefined;
    return row === undefined ? undefined : toRequest(row);
  }

  #request(id: string): PermissionRequest | undefined {
    const row = this.#db.prepare("SELECT * FROM permission_request WHERE request_id = ?").get(id) as unknown as
      | RequestRow
      | undefined;
    return row === undefined ? undefined : toRequest(row);
  }

  #grant(id: string): Grant | undefined {
    const row = this.#db.prepare("SELECT * FROM permission_grant WHERE grant_id = ?").get(id) as unknown as
      | GrantRow
      | undefined;
    return row === undefined ? undefined : toGrant(row);
  }

  #grantByRequest(requestId: string): Grant | undefined {
    const row = this.#db
      .prepare("SELECT * FROM permission_grant WHERE request_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(requestId) as unknown as GrantRow | undefined;
    return row === undefined ? undefined : toGrant(row);
  }
}

interface RequestRow {
  request_id: string;
  session_id: string;
  device_id: string;
  capability: string;
  scope_json: string | null;
  intent_json: string;
  requested: string;
  stop_when: string | null;
  created_at: number;
  answered_at: number | null;
  decision: string | null;
  task_id: string | null;
  lease_id: string | null;
  client_request_id: string | null;
  call_id: string | null;
  status: string;
  expires_at: number | null;
  delivered_at: number | null;
  answered_by: string | null;
  approval_id: string | null;
  cancelled_at: number | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
}

interface GrantRow {
  grant_id: string;
  request_id: string | null;
  session_id: string;
  device_id: string;
  capability: string;
  scope_json: string | null;
  kind: string;
  stop_when: string | null;
  created_at: number;
  used_at: number | null;
  revoked_at: number | null;
  revoke_reason: string | null;
  granted_by: string | null;
  revoked_by: string | null;
  approval_id: string | null;
  expires_at: number | null;
}

interface ContextRow extends GrantRow {
  request_intent_json: string;
}

interface UsageRow {
  usage_id: string;
  domain_id: string;
  grant_id: string;
  request_id: string | null;
  session_id: string;
  device_id: string;
  capability: string;
  scope_json: string | null;
  kind: string;
  stop_when: string | null;
  granted_by: string;
  approval_id: string;
  task_id: string;
  lease_id: string;
  client_request_id: string;
  call_id: string | null;
  used_at: number;
  source: string;
}

function toRequest(row: RequestRow): PermissionRequest {
  return {
    requestId: row.request_id,
    sessionId: row.session_id,
    deviceId: row.device_id,
    capability: row.capability,
    ...(row.scope_json === null ? {} : { scope: JSON.parse(row.scope_json) as Record<string, unknown> }),
    intent: JSON.parse(row.intent_json) as GrantIntent,
    requested: row.requested as GrantKind,
    ...(row.stop_when === null ? {} : { stopWhen: row.stop_when }),
    createdAt: Number(row.created_at),
    taskId: row.task_id,
    leaseId: row.lease_id,
    clientRequestId: row.client_request_id,
    callId: row.call_id,
    status: row.status as RequestStatus,
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    answeredAt: row.answered_at === null ? null : Number(row.answered_at),
    answeredBy: row.answered_by,
    approvalId: row.approval_id,
    decision: (row.decision as AnswerDecision | null) ?? null,
    cancelledAt: row.cancelled_at === null ? null : Number(row.cancelled_at),
    cancelledBy: row.cancelled_by,
    cancelReason: row.cancel_reason,
  };
}

function toGrant(row: GrantRow): Grant {
  return {
    grantId: row.grant_id,
    requestId: row.request_id,
    sessionId: row.session_id,
    deviceId: row.device_id,
    capability: row.capability,
    ...(row.scope_json === null ? {} : { scope: JSON.parse(row.scope_json) as Record<string, unknown> }),
    kind: row.kind as GrantKind,
    ...(row.stop_when === null ? {} : { stopWhen: row.stop_when }),
    createdAt: Number(row.created_at),
    usedAt: row.used_at === null ? null : Number(row.used_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
    revokeReason: row.revoke_reason,
    grantedBy: row.granted_by,
    revokedBy: row.revoked_by,
    approvalId: row.approval_id,
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
  };
}

function toUsage(row: UsageRow): PermissionUsage {
  return {
    usageId: row.usage_id,
    domainId: row.domain_id ?? DEFAULT_DOMAIN_ID,
    grantId: row.grant_id,
    requestId: row.request_id,
    sessionId: row.session_id,
    deviceId: row.device_id,
    capability: row.capability,
    ...(row.scope_json === null ? {} : { scope: JSON.parse(row.scope_json) as Record<string, unknown> }),
    kind: row.kind as GrantKind,
    ...(row.stop_when === null ? {} : { stopWhen: row.stop_when }),
    grantedBy: row.granted_by,
    approvalId: row.approval_id,
    taskId: row.task_id,
    leaseId: row.lease_id,
    clientRequestId: row.client_request_id,
    callId: row.call_id,
    usedAt: Number(row.used_at),
    source: row.source as UsageSource,
  };
}

/** A grant is effective only with human provenance, not used, not revoked, and not expired. */
function isEffectiveGrantRow(row: GrantRow, now: number): boolean {
  if (row.revoked_at !== null) return false;
  if (row.used_at !== null) return false;
  if (row.granted_by === null || row.granted_by.trim() === "") return false;
  if (row.approval_id === null || row.approval_id.trim() === "") return false;
  if (row.expires_at !== null && Number(row.expires_at) <= now) return false;
  if (row.kind === "paragraph" && (row.stop_when === null || row.stop_when.trim() === "")) return false;
  return true;
}

function isEffectiveGrant(grant: Grant, now: number): boolean {
  if (grant.revokedAt !== null) return false;
  if (grant.usedAt !== null) return false;
  if (grant.grantedBy === null || grant.grantedBy.trim() === "") return false;
  if (grant.approvalId === null || grant.approvalId.trim() === "") return false;
  if (grant.expiresAt !== null && grant.expiresAt <= now) return false;
  if (grant.kind === "paragraph" && (grant.stopWhen === undefined || grant.stopWhen.trim() === "")) return false;
  return true;
}

function sameAnswer(input: AnswerInput, request: PermissionRequest, grant: Grant | undefined): boolean {
  if (request.decision !== input.decision) return false;
  if (input.decision === "deny") return true;
  if (input.kind === undefined) return false;
  if (grant === undefined) return false;
  if (grant.kind !== input.kind) return false;
  if (input.kind === "paragraph") return grant.stopWhen !== undefined && grant.stopWhen === input.stopWhen;
  return true;
}

function validateRequested(requested: GrantKind, stopWhen: string | undefined): void {
  assertKind(requested, "requested");
  if (requested === "paragraph" && String(stopWhen ?? "").trim() === "") {
    // A paragraph request without a suggested end condition is a permanent grant wearing another name.
    throw new Error("a paragraph request needs a suggested stopWhen");
  }
}

function historyLimit(value: unknown): number {
  if (value === undefined) return REQUEST_HISTORY_DEFAULTS.limit;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > REQUEST_HISTORY_DEFAULTS.maxLimit
  ) {
    throw new Error(
      `limit must be an integer between 1 and ${REQUEST_HISTORY_DEFAULTS.maxLimit}`,
    );
  }
  return value;
}

function assertKind(value: unknown, label: string): GrantKind {
  if (typeof value !== "string" || !KINDS.includes(value as GrantKind)) {
    throw new Error(`unknown ${label}: ${String(value)}`);
  }
  return value as GrantKind;
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} is required`);
  return value;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} is required`);
  return value.trim();
}

function projectPermissionId(value: unknown): string {
  const id = requireText(value, "projectId");
  if (id.length > 200) throw new Error("projectId is too long (max 200 characters)");
  return id;
}

function projectPermissionName(value: unknown): ProjectPermissionName {
  if (!isProjectPermissionName(value)) throw new Error("unknown project permission name");
  return value;
}

/**
 * Stable, injective JSON for scope comparison.
 *
 * The old implementation copied objects into `{}` and assigned keys in sorted order, which dropped
 * an own `__proto__` key (it hit the prototype setter) and silently turned non-finite numbers into
 * `null` through `JSON.stringify`. This encoder walks the value directly with descriptors: object
 * keys are sorted, every own key name is preserved (including `__proto__`), arrays keep their
 * order, and anything JSON cannot represent faithfully is rejected instead of coerced.
 */
function canonicalScope(scope: Record<string, unknown>): string {
  return encodeScopeValue(scope, new WeakSet<object>());
}

function encodeScopeValue(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) {
        throw new Error("scope numbers must be finite; NaN and Infinity are not JSON values");
      }
      // JSON.stringify(-0) is "0"; keep the sign so -0 and 0 are not the same canonical key.
      return Object.is(value, -0) ? "-0" : JSON.stringify(value);
    case "undefined":
      throw new Error("scope values must not be undefined");
    case "bigint":
    case "function":
    case "symbol":
      throw new Error(`scope values must be JSON-safe (got ${typeof value})`);
    case "object": {
      if (ancestors.has(value)) throw new Error("scope must not contain circular references");
      if (Array.isArray(value)) {
        if (Object.getOwnPropertySymbols(value).length > 0) {
          throw new Error("scope arrays must not contain symbol properties");
        }
        const expected = new Set<string>(["length"]);
        for (let index = 0; index < value.length; index += 1) expected.add(String(index));
        for (const name of Object.getOwnPropertyNames(value)) {
          if (!expected.has(name)) throw new Error("scope arrays must not have extra named properties");
        }
        ancestors.add(value);
        try {
          const parts: string[] = [];
          for (let index = 0; index < value.length; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
            if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true) {
              throw new Error("scope arrays must not be sparse or have accessor entries");
            }
            parts.push(encodeScopeValue(descriptor.value, ancestors));
          }
          return `[${parts.join(",")}]`;
        } finally {
          ancestors.delete(value);
        }
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error("scope values must be plain JSON objects, arrays, or primitives");
      }
      if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new Error("scope objects must not contain symbol keys");
      }
      const ownNames = Object.getOwnPropertyNames(value);
      const keys = Object.keys(value);
      if (ownNames.length !== keys.length) {
        throw new Error("scope objects must contain only enumerable own string properties");
      }
      keys.sort();
      ancestors.add(value);
      try {
        const parts: string[] = [];
        for (const key of keys) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (descriptor === undefined || !("value" in descriptor)) {
            throw new Error("scope objects must contain plain data properties");
          }
          parts.push(`${JSON.stringify(key)}:${encodeScopeValue(descriptor.value, ancestors)}`);
        }
        return `{${parts.join(",")}}`;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      throw new Error(`scope values must be JSON-safe (got ${typeof value})`);
  }
}

/** Absent scope is the null sentinel; `{}` is a distinct, canonical `{}` key. */
function scopeKeyOf(scope: Record<string, unknown> | undefined): string | null {
  if (scope === undefined) return null;
  if (scope === null || typeof scope !== "object" || Array.isArray(scope)) {
    throw new Error("scope must be an object when provided");
  }
  return canonicalScope(scope);
}

/** Normalize a stored scope, including v1 rows written before keys were sorted. */
function scopeKeyFromJson(scopeJson: string | null): string | null {
  if (scopeJson === null) return null;
  try {
    const parsed = JSON.parse(scopeJson) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return scopeJson;
    return canonicalScope(parsed as Record<string, unknown>);
  } catch {
    return scopeJson;
  }
}

function randomId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}
