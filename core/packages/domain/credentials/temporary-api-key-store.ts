/**
 * Cloud-side temporary API key store: issuance records and append-only audit.
 *
 * A temporary key is a conversation-scoped bearer credential. Only its SHA-256 hash is stored;
 * the raw token is returned exactly once by `issue` and is never written to the database, the
 * audit table, or an error message. Every issuance or refusal first commits an audit row in the
 * same transaction as the credential insert (audit unavailable => no key).
 *
 * Scope of this step: the cloud can manage issued credentials and audit them. Cross-device
 * delivery, revocation transport and usage-time enforcement are later steps.
 *
 * @module @astronexus/dsh-domain/credentials/temporary-api-key-store
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  collectCloudModelWhitelist,
  isCloudModelAllowed,
} from "./temporary-api-key.ts";

export const DEFAULT_TEMPORARY_API_KEY_TTL_MS = 30 * 60 * 1000;
export const MAX_TEMPORARY_API_KEY_TTL_MS = 2 * 60 * 60 * 1000;
export const TEMPORARY_API_KEY_POLICY_VERSION = "temporary-api-key/v1";

export type TemporaryApiKeyAuditEvent =
  | "issue"
  | "deny"
  | "use-denied"
  | "revoke"
  | "expire"
  | "model-change";

export interface TemporaryApiKeyIssueInput {
  readonly conversationId: string;
  readonly provider: string;
  readonly model: string;
  readonly actor: string;
  readonly actorRole?: string;
  readonly deviceId?: string;
  readonly parentConversationId?: string;
  readonly scenario?: "user" | "subagent" | "device-task";
  readonly reason?: string;
}

export interface TemporaryApiKeyDenyInput {
  readonly conversationId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly actor: string;
  readonly actorRole?: string;
  readonly deviceId?: string;
  readonly parentConversationId?: string;
  readonly scenario?: "user" | "subagent" | "device-task";
  readonly reason: string;
  readonly errorCode: string;
}

export interface TemporaryApiKeyIssueResult {
  readonly issued: boolean;
  readonly reason?: string;
  readonly auditId?: number;
  readonly key?: TemporaryApiKeyRecord;
  /** Raw bearer token, returned only from a successful issue call. */
  readonly token?: string;
}

export interface TemporaryApiKeyRecord {
  readonly keyId: string;
  readonly conversationId: string;
  readonly provider: string;
  readonly model: string;
  readonly allowedModels: readonly string[];
  readonly actor: string;
  readonly actorRole: string | null;
  readonly deviceId: string | null;
  readonly parentConversationId: string | null;
  readonly scenario: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly absoluteExpiresAt: number;
  readonly ttlMs: number;
  readonly revokedAt: number | null;
  readonly revokeReason: string | null;
}

export interface TemporaryApiKeyAuditRecord {
  readonly id: number;
  readonly at: number;
  readonly event: TemporaryApiKeyAuditEvent;
  readonly actor: string;
  readonly actorRole: string | null;
  readonly deviceId: string | null;
  readonly parentConversationId: string | null;
  readonly scenario: string;
  readonly reason: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly allowedModels: readonly string[];
  readonly conversationId: string | null;
  readonly keyId: string | null;
  readonly ttlMs: number | null;
  readonly issuedAt: number | null;
  readonly expiresAt: number | null;
  readonly absoluteExpiresAt: number | null;
  readonly decision: "allow" | "deny";
  readonly errorCode: string | null;
  readonly policyVersion: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS temporary_api_key (
  key_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  conversation_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  allowed_models_json TEXT NOT NULL,
  actor TEXT NOT NULL,
  actor_role TEXT,
  device_id TEXT,
  parent_conversation_id TEXT,
  scenario TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  ttl_ms INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS temporary_api_key_conversation
  ON temporary_api_key(conversation_id);

CREATE TABLE IF NOT EXISTS temporary_api_key_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('issue','deny','use-denied','revoke','expire','model-change')),
  actor TEXT NOT NULL,
  actor_role TEXT,
  device_id TEXT,
  parent_conversation_id TEXT,
  scenario TEXT NOT NULL,
  reason TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  allowed_models_json TEXT NOT NULL,
  conversation_id TEXT,
  key_id TEXT,
  ttl_ms INTEGER,
  issued_at INTEGER,
  expires_at INTEGER,
  absolute_expires_at INTEGER,
  decision TEXT NOT NULL CHECK (decision IN ('allow','deny')),
  error_code TEXT,
  policy_version TEXT NOT NULL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS temporary_api_key_audit_conversation
  ON temporary_api_key_audit(conversation_id, id);

-- Append-only: the audit table rejects updates and deletes at the database boundary.
CREATE TRIGGER IF NOT EXISTS temporary_api_key_audit_no_update
  BEFORE UPDATE ON temporary_api_key_audit
  BEGIN SELECT RAISE(ABORT, 'temporary_api_key_audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS temporary_api_key_audit_no_delete
  BEFORE DELETE ON temporary_api_key_audit
  BEGIN SELECT RAISE(ABORT, 'temporary_api_key_audit is append-only'); END;
`;

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function parseAllowedModels(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function recordFromRow(row: Record<string, unknown>): TemporaryApiKeyRecord {
  return {
    keyId: String(row.key_id),
    conversationId: String(row.conversation_id),
    provider: String(row.provider),
    model: String(row.model),
    allowedModels: parseAllowedModels(row.allowed_models_json),
    actor: String(row.actor),
    actorRole: row.actor_role === null ? null : String(row.actor_role),
    deviceId: row.device_id === null ? null : String(row.device_id),
    parentConversationId:
      row.parent_conversation_id === null ? null : String(row.parent_conversation_id),
    scenario: String(row.scenario),
    issuedAt: Number(row.issued_at),
    expiresAt: Number(row.expires_at),
    absoluteExpiresAt: Number(row.absolute_expires_at),
    ttlMs: Number(row.ttl_ms),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
    revokeReason: row.revoke_reason === null ? null : String(row.revoke_reason),
  };
}

function auditFromRow(row: Record<string, unknown>): TemporaryApiKeyAuditRecord {
  return {
    id: Number(row.id),
    at: Number(row.at),
    event: String(row.event) as TemporaryApiKeyAuditEvent,
    actor: String(row.actor),
    actorRole: row.actor_role === null ? null : String(row.actor_role),
    deviceId: row.device_id === null ? null : String(row.device_id),
    parentConversationId:
      row.parent_conversation_id === null ? null : String(row.parent_conversation_id),
    scenario: String(row.scenario),
    reason: String(row.reason),
    provider: row.provider === null ? null : String(row.provider),
    model: row.model === null ? null : String(row.model),
    allowedModels: parseAllowedModels(row.allowed_models_json),
    conversationId:
      row.conversation_id === null ? null : String(row.conversation_id),
    keyId: row.key_id === null ? null : String(row.key_id),
    ttlMs: row.ttl_ms === null ? null : Number(row.ttl_ms),
    issuedAt: row.issued_at === null ? null : Number(row.issued_at),
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    absoluteExpiresAt:
      row.absolute_expires_at === null ? null : Number(row.absolute_expires_at),
    decision: row.decision === "allow" ? "allow" : "deny",
    errorCode: row.error_code === null ? null : String(row.error_code),
    policyVersion: String(row.policy_version),
  };
}

export interface TemporaryApiKeyStoreOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxTtlMs?: number;
  readonly providerConfig?: unknown;
}

export class SqliteTemporaryApiKeyStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #ttlMs: number;
  readonly #maxTtlMs: number;
  readonly #providerConfig: unknown;

  constructor(dbPath: string, options: TemporaryApiKeyStoreOptions = {}) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.#db = new DatabaseSync(dbPath);
    this.#db.exec(SCHEMA);
    this.#now = options.now ?? (() => Date.now());
    const ttl = Number(options.ttlMs ?? DEFAULT_TEMPORARY_API_KEY_TTL_MS);
    const maxTtl = Number(options.maxTtlMs ?? MAX_TEMPORARY_API_KEY_TTL_MS);
    this.#maxTtlMs = Math.min(
      Number.isFinite(maxTtl) && maxTtl > 0 ? maxTtl : MAX_TEMPORARY_API_KEY_TTL_MS,
      MAX_TEMPORARY_API_KEY_TTL_MS,
    );
    this.#ttlMs = Math.min(
      Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_TEMPORARY_API_KEY_TTL_MS,
      this.#maxTtlMs,
    );
    this.#providerConfig = options.providerConfig;
  }

  /** Re-validate the whitelist from the gateway's own configuration. */
  allowedModels(): readonly string[] {
    return [...collectCloudModelWhitelist(this.#providerConfig)];
  }

  get activeTtlMs(): number {
    return this.#ttlMs;
  }

  private audit(input: {
    readonly at: number;
    readonly event: TemporaryApiKeyAuditEvent;
    readonly actor: string;
    readonly actorRole?: string | null;
    readonly deviceId?: string | null;
    readonly parentConversationId?: string | null;
    readonly scenario: string;
    readonly reason: string;
    readonly provider: string | null;
    readonly model: string | null;
    readonly allowedModels: readonly string[];
    readonly conversationId: string | null;
    readonly keyId: string | null;
    readonly ttlMs: number | null;
    readonly issuedAt: number | null;
    readonly expiresAt: number | null;
    readonly absoluteExpiresAt: number | null;
    readonly decision: "allow" | "deny";
    readonly errorCode: string | null;
  }): number {
    const result = this.#db
      .prepare(
        `INSERT INTO temporary_api_key_audit
          (at, event, actor, actor_role, device_id, parent_conversation_id, scenario, reason,
           provider, model, allowed_models_json, conversation_id, key_id, ttl_ms, issued_at,
           expires_at, absolute_expires_at, decision, error_code, policy_version, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.at,
        input.event,
        input.actor,
        input.actorRole ?? null,
        input.deviceId ?? null,
        input.parentConversationId ?? null,
        input.scenario,
        input.reason,
        input.provider,
        input.model,
        JSON.stringify(input.allowedModels),
        input.conversationId,
        input.keyId,
        input.ttlMs,
        input.issuedAt,
        input.expiresAt,
        input.absoluteExpiresAt,
        input.decision,
        input.errorCode,
        TEMPORARY_API_KEY_POLICY_VERSION,
        null,
      );
    return Number(result.lastInsertRowid);
  }

  /**
   * Issue one single-conversation credential (or record a refusal).
   * Re-validates the model whitelist and refuses an existing live key for the conversation.
   */
  issue(input: TemporaryApiKeyIssueInput): TemporaryApiKeyIssueResult {
    const now = this.#now();
    const conversationId = nonEmptyString(input.conversationId);
    const provider = nonEmptyString(input.provider);
    const model = nonEmptyString(input.model);
    const actor = nonEmptyString(input.actor);
    const scenario =
      input.scenario === "subagent"
        ? "subagent"
        : input.scenario === "device-task"
          ? "device-task"
          : "user";
    const reason = nonEmptyString(input.reason) ?? "NO_LOCAL_KEY";
    const allowedModels = this.allowedModels();

    const baseAudit = {
      at: now,
      actor: actor ?? "unknown",
      actorRole: input.actorRole ?? null,
      deviceId: input.deviceId ?? null,
      parentConversationId: input.parentConversationId ?? null,
      scenario,
      provider: provider ?? null,
      model: model ?? null,
      allowedModels,
      conversationId: conversationId ?? null,
    };

    const deny = (errorCode: string): TemporaryApiKeyIssueResult => {
      const auditId = this.audit({
        ...baseAudit,
        event: "deny",
        reason,
        keyId: null,
        ttlMs: null,
        issuedAt: null,
        expiresAt: null,
        absoluteExpiresAt: null,
        decision: "deny",
        errorCode,
      });
      return { issued: false, reason: errorCode, auditId };
    };

    if (
      conversationId === undefined ||
      provider === undefined ||
      model === undefined ||
      actor === undefined
    ) {
      return deny("missing-fields");
    }
    if (allowedModels.length === 0) return deny("whitelist-empty");
    if (!isCloudModelAllowed(model, this.#providerConfig)) return deny("model-not-allowed");

    const existing = this.#db
      .prepare(
        `SELECT key_id FROM temporary_api_key
         WHERE conversation_id = ? AND revoked_at IS NULL AND expires_at > ?
         LIMIT 1`,
      )
      .get(conversationId, now);
    if (existing !== undefined) return deny("already-issued");

    const keyId = `tpk_${randomUUID()}`;
    const token = `tpk_${randomBytes(32).toString("base64url")}`;
    const expiresAt = Math.min(now + this.#ttlMs, now + this.#maxTtlMs);
    const allowedJson = JSON.stringify(allowedModels);

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const auditId = this.audit({
        ...baseAudit,
        event: "issue",
        reason,
        keyId,
        ttlMs: this.#ttlMs,
        issuedAt: now,
        expiresAt,
        absoluteExpiresAt: expiresAt,
        decision: "allow",
        errorCode: null,
      });
      this.#db
        .prepare(
          `INSERT INTO temporary_api_key
            (key_id, token_hash, conversation_id, provider, model, allowed_models_json, actor,
             actor_role, device_id, parent_conversation_id, scenario, issued_at, expires_at,
             absolute_expires_at, ttl_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          keyId,
          hashToken(token),
          conversationId,
          provider,
          model,
          allowedJson,
          actor,
          input.actorRole ?? null,
          input.deviceId ?? null,
          input.parentConversationId ?? null,
          scenario,
          now,
          expiresAt,
          expiresAt,
          this.#ttlMs,
        );
      this.#db.exec("COMMIT");
      return {
        issued: true,
        auditId,
        token,
        key: {
          keyId,
          conversationId,
          provider,
          model,
          allowedModels: [...allowedModels],
          actor,
          actorRole: input.actorRole ?? null,
          deviceId: input.deviceId ?? null,
          parentConversationId: input.parentConversationId ?? null,
          scenario,
          issuedAt: now,
          expiresAt,
          absoluteExpiresAt: expiresAt,
          ttlMs: this.#ttlMs,
          revokedAt: null,
          revokeReason: null,
        },
      };
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The transaction may already be closed by SQLite.
      }
      throw error;
    }
  }

  /** Safe metadata view; never includes the token hash or raw token. */
  getKey(keyId: string): TemporaryApiKeyRecord | undefined {
    const row = this.#db.prepare("SELECT * FROM temporary_api_key WHERE key_id = ?").get(keyId);
    return row === undefined ? undefined : recordFromRow(row as Record<string, unknown>);
  }

  /**
   * Record a denied temporary-key request that never reached issuance (for example a device
   * asking for another device's task). The audit row is the only trace; no credential exists.
   */
  recordDeny(input: TemporaryApiKeyDenyInput): number {
    const now = this.#now();
    const actor = nonEmptyString(input.actor) ?? "unknown";
    const scenario =
      input.scenario === "subagent"
        ? "subagent"
        : input.scenario === "device-task"
          ? "device-task"
          : "user";
    return this.audit({
      at: now,
      event: "deny",
      actor,
      actorRole: input.actorRole ?? null,
      deviceId: input.deviceId ?? null,
      parentConversationId: input.parentConversationId ?? null,
      scenario,
      reason: nonEmptyString(input.reason) ?? "denied",
      provider: nonEmptyString(input.provider) ?? null,
      model: nonEmptyString(input.model) ?? null,
      allowedModels: this.allowedModels(),
      conversationId: nonEmptyString(input.conversationId) ?? null,
      keyId: null,
      ttlMs: null,
      issuedAt: null,
      expiresAt: null,
      absoluteExpiresAt: null,
      decision: "deny",
      errorCode: input.errorCode,
    });
  }

  /**
   * Audit a repeat delivery of an already-live key for the same conversation. The token is never
   * stored, so this records the decision against the existing key metadata; nothing is issued.
   */
  recordReissue(
    keyId: string,
    input: { readonly actor: string; readonly actorRole?: string; readonly reason?: string },
  ): number | undefined {
    const record = this.getKey(keyId);
    if (record === undefined) return undefined;
    const now = this.#now();
    return this.audit({
      at: now,
      event: "issue",
      actor: nonEmptyString(input.actor) ?? "unknown",
      actorRole: input.actorRole ?? null,
      deviceId: record.deviceId,
      parentConversationId: record.parentConversationId,
      scenario: record.scenario,
      reason: nonEmptyString(input.reason) ?? "re-issue",
      provider: record.provider,
      model: record.model,
      allowedModels: record.allowedModels,
      conversationId: record.conversationId,
      keyId: record.keyId,
      ttlMs: record.ttlMs,
      issuedAt: record.issuedAt,
      expiresAt: record.expiresAt,
      absoluteExpiresAt: record.absoluteExpiresAt,
      decision: "allow",
      errorCode: null,
    });
  }

  /**
   * The single live (not revoked, not yet expired) key for a conversation, if any.
   * Returns safe metadata only; the raw token is never stored and cannot be recovered.
   */
  findActive(conversationId: string, now = this.#now()): TemporaryApiKeyRecord | undefined {
    const conversation = nonEmptyString(conversationId);
    if (conversation === undefined) return undefined;
    const row = this.#db
      .prepare(
        `SELECT * FROM temporary_api_key
         WHERE conversation_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY issued_at DESC, key_id DESC
         LIMIT 1`,
      )
      .get(conversation, now);
    return row === undefined ? undefined : recordFromRow(row as Record<string, unknown>);
  }

  /**
   * Revoke every still-unrevoked key for a conversation and audit each revocation.
   * Idempotent: already-revoked keys are skipped and the count of newly revoked keys is returned.
   */
  revoke(conversationId: string, reason = "session-disposed"): number {
    const conversation = nonEmptyString(conversationId);
    if (conversation === undefined) return 0;
    const why = nonEmptyString(reason) ?? "session-disposed";
    const rows = this.#db
      .prepare(
        `SELECT * FROM temporary_api_key
         WHERE conversation_id = ? AND revoked_at IS NULL
         ORDER BY issued_at, key_id`,
      )
      .all(conversation);
    return this.#revokeRows(rows, why);
  }

  /**
   * Revoke every still-unrevoked key issued for tasks that belong to a parent conversation.
   * Used when that conversation is disposed: its tasks can no longer run, so their keys die.
   */
  revokeByParentConversation(parentConversationId: string, reason = "session-disposed"): number {
    const parent = nonEmptyString(parentConversationId);
    if (parent === undefined) return 0;
    const rows = this.#db
      .prepare(
        `SELECT * FROM temporary_api_key
         WHERE parent_conversation_id = ? AND revoked_at IS NULL
         ORDER BY issued_at, key_id`,
      )
      .all(parent);
    return this.#revokeRows(rows, nonEmptyString(reason) ?? "session-disposed");
  }

  #revokeRows(rows: unknown[], reasonOverride?: string): number {
    if (rows.length === 0) return 0;
    const now = this.#now();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      let revoked = 0;
      for (const raw of rows) {
        const key = recordFromRow(raw as Record<string, unknown>);
        const why = nonEmptyString(reasonOverride) ?? "session-disposed";
        const updated = this.#db
          .prepare(
            `UPDATE temporary_api_key
             SET revoked_at = ?, revoke_reason = ?
             WHERE key_id = ? AND revoked_at IS NULL`,
          )
          .run(now, why, key.keyId);
        if (Number(updated.changes) === 0) continue;
        this.audit({
          at: now,
          event: "revoke",
          actor: "astronexus-runtime",
          actorRole: "system",
          deviceId: key.deviceId,
          parentConversationId: key.parentConversationId,
          scenario: key.scenario,
          reason: why,
          provider: key.provider,
          model: key.model,
          allowedModels: key.allowedModels,
          conversationId: key.conversationId,
          keyId: key.keyId,
          ttlMs: key.ttlMs,
          issuedAt: key.issuedAt,
          expiresAt: key.expiresAt,
          absoluteExpiresAt: key.absoluteExpiresAt,
          decision: "allow",
          errorCode: null,
        });
        revoked += 1;
      }
      this.#db.exec("COMMIT");
      return revoked;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The transaction may already be closed by SQLite.
      }
      throw error;
    }
  }

  listKeys(conversationId?: string): TemporaryApiKeyRecord[] {
    const rows =
      conversationId === undefined
        ? this.#db.prepare("SELECT * FROM temporary_api_key ORDER BY issued_at, key_id").all()
        : this.#db
            .prepare(
              "SELECT * FROM temporary_api_key WHERE conversation_id = ? ORDER BY issued_at, key_id",
            )
            .all(conversationId);
    return rows.map((row) => recordFromRow(row as Record<string, unknown>));
  }

  listAudit(conversationId?: string): TemporaryApiKeyAuditRecord[] {
    const rows =
      conversationId === undefined
        ? this.#db.prepare("SELECT * FROM temporary_api_key_audit ORDER BY id").all()
        : this.#db
            .prepare(
              "SELECT * FROM temporary_api_key_audit WHERE conversation_id = ? ORDER BY id",
            )
            .all(conversationId);
    return rows.map((row) => auditFromRow(row as Record<string, unknown>));
  }

  close(): void {
    this.#db.close();
  }
}
