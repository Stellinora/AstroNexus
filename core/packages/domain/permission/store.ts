/**
 * Permissions: what the person has let the assistant do, and for how long.
 *
 * The model of record (docs/30 §三) is four answers, not a boolean:
 *
 *   - **permanent** — valid for this conversation until it ends;
 *   - **single** — once, or until the next message the person sends (whichever comes first);
 *   - **paragraph** — recorded with a `stopWhen`; the assistant is expected to close it itself;
 *   - **deny** — nothing granted, but the request is kept so the refusal is auditable.
 *
 * Two rules make the durations mean something rather than decorate a boolean:
 *
 *   1. a grant is always scoped to `(session, device, capability)` — granting shell on a laptop
 *      does not grant it on the server, and it does not survive into another conversation;
 *   2. a `single` grant dies on use *and* on the next user message, so "approve once" can never
 *      quietly turn into "approved for the afternoon".
 *
 * @module @astronexus/dsh-domain/permission/store
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The three kinds a requester may ask for. `deny` is an answer, not a grant. */
export type GrantKind = "permanent" | "single" | "paragraph";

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

/** A request awaiting an answer. */
export interface PermissionRequest {
  readonly requestId: string;
  readonly sessionId: string;
  readonly deviceId: string;
  readonly capability: string;
  /** Extra scope, e.g. which directory or which command. */
  readonly scope?: Record<string, unknown>;
  readonly intent: GrantIntent;
  /** What the requester asked for; the answer may grant less. */
  readonly requested: GrantKind;
  readonly stopWhen?: string;
  readonly createdAt: number;
  readonly answeredAt: number | null;
  readonly decision: "grant" | "deny" | null;
}

/** A standing permission. */
export interface Grant {
  readonly grantId: string;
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
}

/** The verdict for one capability check. */
export interface GrantDecision {
  readonly allowed: boolean;
  readonly reason: "granted" | "denied" | "none" | "expired" | "consumed";
  /** Which grant allowed it, when one did. */
  readonly grantId?: string;
  readonly kind?: GrantKind;
}

const DEFAULTS = {
  /** How long a `single` grant may be used at all; it also dies on the next user message. */
  singleMaxAgeMs: 15 * 60 * 1000,
};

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
  decision TEXT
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
  revoke_reason TEXT
);

CREATE INDEX IF NOT EXISTS permission_grant_lookup
  ON permission_grant(session_id, device_id, capability, revoked_at);
`;

/**
 * Grants and requests in SQLite.
 *
 * The tables are append-biased: a grant is not deleted when it stops applying, it is marked
 * (`used_at` / `revoked_at`), so "who allowed this, when, and why" survives.
 */
export class SqlitePermissionStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #singleMaxAgeMs: number;

  constructor(path: string, options: { readonly now?: () => number; readonly singleMaxAgeMs?: number } = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec(TABLES);
    this.#now = options.now ?? (() => Date.now());
    this.#singleMaxAgeMs = Number(options.singleMaxAgeMs ?? DEFAULTS.singleMaxAgeMs);
  }

  /**
   * Record a request. Nothing is granted; the person still has to answer.
   * @param input - who asks for what, with the intent a person can judge.
   * @returns the stored request.
   */
  request(input: {
    readonly sessionId: string;
    readonly deviceId: string;
    readonly capability: string;
    readonly scope?: Record<string, unknown>;
    readonly intent: GrantIntent;
    readonly requested: GrantKind;
    readonly stopWhen?: string;
  }): PermissionRequest {
    if (String(input.sessionId ?? "") === "") throw new Error("request needs sessionId");
    if (String(input.deviceId ?? "") === "") throw new Error("request needs deviceId");
    if (String(input.capability ?? "") === "") throw new Error("request needs capability");
    if (String(input.intent?.what ?? "").trim() === "" || String(input.intent?.why ?? "").trim() === "") {
      throw new Error("request needs intent.what and intent.why — a permission name is not an intent");
    }
    if (!["permanent", "single", "paragraph"].includes(input.requested)) {
      throw new Error(`unknown requested kind: ${String(input.requested)}`);
    }
    if (input.requested === "paragraph" && String(input.stopWhen ?? "").trim() === "") {
      // A paragraph grant without an end condition is a permanent grant wearing another name.
      throw new Error("a paragraph grant needs stopWhen");
    }
    const requestId = randomId("req");
    const createdAt = this.#now();
    this.#db
      .prepare(
        `INSERT INTO permission_request (request_id, session_id, device_id, capability, scope_json,
           intent_json, requested, stop_when, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        requestId,
        input.sessionId,
        input.deviceId,
        input.capability,
        input.scope === undefined ? null : JSON.stringify(input.scope),
        JSON.stringify(input.intent),
        input.requested,
        input.stopWhen ?? null,
        createdAt,
      );
    return this.#request(requestId) as PermissionRequest;
  }

  /**
   * Answer a pending request. The answer may be narrower than the request (asked for permanent,
   * granted single) — that is the person's call, not an error.
   * @param requestId - the request being answered.
   * @param answer - `grant` with a kind, or `deny`.
   * @returns the created grant, or undefined for a deny.
   */
  answer(requestId: string, answer: { readonly kind?: GrantKind } | { readonly deny: true }): Grant | undefined {
    const request = this.#request(requestId);
    if (request === undefined) throw new Error(`permission request not found: ${requestId}`);
    if (request.decision !== null) throw new Error(`permission request already answered: ${requestId}`);
    const now = this.#now();
    if ("deny" in answer && answer.deny === true) {
      this.#db
        .prepare("UPDATE permission_request SET answered_at = ?, decision = 'deny' WHERE request_id = ?")
        .run(now, requestId);
      return undefined;
    }
    const kind = (answer as { kind?: GrantKind }).kind;
    if (kind === undefined || !["permanent", "single", "paragraph"].includes(kind)) {
      throw new Error(`a grant answer needs a kind`);
    }
    if (kind === "paragraph" && String(request.stopWhen ?? "").trim() === "") {
      throw new Error("a paragraph grant needs stopWhen");
    }
    const grantId = randomId("grant");
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db
        .prepare(
          `INSERT INTO permission_grant (grant_id, request_id, session_id, device_id, capability,
             scope_json, kind, stop_when, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          grantId,
          requestId,
          request.sessionId,
          request.deviceId,
          request.capability,
          request.scope === undefined ? null : JSON.stringify(request.scope),
          kind,
          request.stopWhen ?? null,
          now,
        );
      this.#db
        .prepare("UPDATE permission_request SET answered_at = ?, decision = 'grant' WHERE request_id = ?")
        .run(now, requestId);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return this.#grant(grantId) as Grant;
  }

  /**
   * May this session use this capability on this device right now?
   * @param query - the triple the grant is scoped to.
   * @returns the verdict, with the grant that decided it.
   */
  check(query: { readonly sessionId: string; readonly deviceId: string; readonly capability: string }): GrantDecision {
    const now = this.#now();
    const rows = this.#db
      .prepare(
        `SELECT * FROM permission_grant
         WHERE session_id = ? AND device_id = ? AND capability = ? AND revoked_at IS NULL
         ORDER BY created_at DESC`,
      )
      .all(query.sessionId, query.deviceId, query.capability) as unknown as GrantRow[];

    for (const row of rows) {
      const grant = toGrant(row);
      if (grant.kind === "single") {
        if (grant.usedAt !== null) continue;
        if (now - grant.createdAt > this.#singleMaxAgeMs) continue;
        return { allowed: true, reason: "granted", grantId: grant.grantId, kind: grant.kind };
      }
      return { allowed: true, reason: "granted", grantId: grant.grantId, kind: grant.kind };
    }
    return { allowed: false, reason: rows.length > 0 ? "consumed" : "none" };
  }

  /**
   * Mark a single-use grant as used. Called by whatever actually performed the action.
   * @param grantId - the grant that allowed it.
   * @returns the grant after the update, or undefined if it had already been used.
   */
  consume(grantId: string): Grant | undefined {
    const now = this.#now();
    const result = this.#db
      .prepare("UPDATE permission_grant SET used_at = ? WHERE grant_id = ? AND used_at IS NULL AND kind = 'single'")
      .run(now, grantId);
    if (result.changes === 0) return undefined;
    return this.#grant(grantId);
  }

  /**
   * The person sent another message: every `single` grant that was not used dies now.
   * @param sessionId - which conversation.
   * @returns how many grants were ended.
   */
  onUserMessage(sessionId: string): number {
    const now = this.#now();
    const result = this.#db
      .prepare(
        "UPDATE permission_grant SET revoked_at = ?, revoke_reason = 'next user message' WHERE session_id = ? AND kind = 'single' AND used_at IS NULL AND revoked_at IS NULL",
      )
      .run(now, sessionId);
    return Number(result.changes);
  }

  /** The conversation ended: nothing stays granted. */
  closeSession(sessionId: string): number {
    const now = this.#now();
    const result = this.#db
      .prepare(
        "UPDATE permission_grant SET revoked_at = ?, revoke_reason = 'session closed' WHERE session_id = ? AND revoked_at IS NULL",
      )
      .run(now, sessionId);
    return Number(result.changes);
  }

  /** Revoke one grant (the person changed their mind, or a paragraph ended). */
  revoke(grantId: string, reason: string): Grant | undefined {
    const now = this.#now();
    this.#db
      .prepare("UPDATE permission_grant SET revoked_at = ?, revoke_reason = ? WHERE grant_id = ? AND revoked_at IS NULL")
      .run(now, reason, grantId);
    return this.#grant(grantId);
  }

  /** Requests nobody answered yet, oldest first. */
  pending(sessionId?: string): readonly PermissionRequest[] {
    const rows = (
      sessionId === undefined
        ? this.#db.prepare("SELECT * FROM permission_request WHERE decision IS NULL ORDER BY created_at ASC").all()
        : this.#db
            .prepare("SELECT * FROM permission_request WHERE session_id = ? AND decision IS NULL ORDER BY created_at ASC")
            .all(sessionId)
    ) as unknown as RequestRow[];
    return rows.map(toRequest);
  }

  /** Every grant of one session — for the person's "what have I allowed" view. */
  grants(sessionId: string): readonly Grant[] {
    const rows = this.#db
      .prepare("SELECT * FROM permission_grant WHERE session_id = ? ORDER BY created_at DESC")
      .all(sessionId) as unknown as GrantRow[];
    return rows.map(toGrant);
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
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
    answeredAt: row.answered_at === null ? null : Number(row.answered_at),
    decision: (row.decision as "grant" | "deny" | null) ?? null,
  };
}

function toGrant(row: GrantRow): Grant {
  return {
    grantId: row.grant_id,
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
  };
}

function randomId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}
