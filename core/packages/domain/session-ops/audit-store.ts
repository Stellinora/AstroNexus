import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Owner-only session operations audit.
 *
 * B3 defines export/archive (and the refusal to delete) as owner-visible data operations. This
 * store is the durable record of who attempted what, on which cloud conversation, and with what
 * outcome. It lives in the shared `memory.db` so the B6/B7 online snapshot covers it with the
 * same SQLite backup API as memory, device and permission rows. It is append-only: there is no
 * update or delete method, and no session log is ever touched here.
 */
const AUDIT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_ops_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  session_id TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  detail_json TEXT
);

CREATE INDEX IF NOT EXISTS session_ops_audit_session
  ON session_ops_audit(session_id, id);

-- Append-only: the audit table rejects updates and deletes at the database boundary.
-- The triggers are created with the schema on every open, so an existing database gains them
-- without a destructive migration.
CREATE TRIGGER IF NOT EXISTS session_ops_audit_no_update
  BEFORE UPDATE ON session_ops_audit
  BEGIN SELECT RAISE(ABORT, 'session_ops_audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS session_ops_audit_no_delete
  BEFORE DELETE ON session_ops_audit
  BEGIN SELECT RAISE(ABORT, 'session_ops_audit is append-only'); END;
`;

export type SessionOpsAuditOutcome =
  | "ok"
  | "denied"
  | "conflict"
  | "unsupported"
  | "error";

export interface SessionOpsAuditInput {
  readonly actor: string;
  readonly action: string;
  readonly outcome: SessionOpsAuditOutcome | string;
  readonly sessionId?: string | null;
  readonly reason?: string | null;
  readonly detail?: unknown;
  readonly at?: number;
}

export interface SessionOpsAuditRecord {
  readonly id: number;
  readonly at: number;
  readonly actor: string;
  readonly action: string;
  readonly sessionId: string | null;
  readonly outcome: string;
  readonly reason: string | null;
  readonly detail: unknown;
}

export interface SessionOpsAuditListOptions {
  readonly sessionId?: string;
  readonly limit?: number;
}

interface AuditRow {
  id: number;
  at: number;
  actor: string;
  action: string;
  session_id: string | null;
  outcome: string;
  reason: string | null;
  detail_json: string | null;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export interface SqliteSessionOpsAuditStoreOptions {
  readonly now?: () => number;
}

export class SqliteSessionOpsAuditStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(path: string, options: SqliteSessionOpsAuditStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec(AUDIT_SCHEMA_SQL);
    this.#now = options.now ?? (() => Date.now());
  }

  record(input: SessionOpsAuditInput): SessionOpsAuditRecord {
    const actor = requiredText(input.actor, "actor");
    const action = requiredText(input.action, "action");
    const outcome = requiredText(input.outcome, "outcome");
    const sessionId = optionalText(input.sessionId, "sessionId");
    const reason = optionalText(input.reason, "reason");
    let detailJson: string | null = null;
    if (input.detail !== undefined) {
      try {
        detailJson = JSON.stringify(input.detail);
      } catch {
        throw new Error("detail must be JSON-serializable");
      }
    }
    const at = Number.isFinite(input.at) ? Number(input.at) : this.#now();
    const result = this.#db
      .prepare(
        `INSERT INTO session_ops_audit (at, actor, action, session_id, outcome, reason, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(at, actor, action, sessionId, outcome, reason, detailJson);
    return {
      id: Number(result.lastInsertRowid),
      at,
      actor,
      action,
      sessionId,
      outcome,
      reason,
      detail: detailJson === null ? null : JSON.parse(detailJson),
    };
  }

  list(options: SessionOpsAuditListOptions = {}): readonly SessionOpsAuditRecord[] {
    const limit = Math.min(500, Math.max(1, Math.trunc(Number(options.limit) || 100)));
    const sessionId = options.sessionId;
    const rows =
      sessionId === undefined
        ? (this.#db
            .prepare("SELECT * FROM session_ops_audit ORDER BY id DESC LIMIT ?")
            .all(limit) as unknown as AuditRow[])
        : (this.#db
            .prepare(
              "SELECT * FROM session_ops_audit WHERE session_id = ? ORDER BY id DESC LIMIT ?",
            )
            .all(sessionId, limit) as unknown as AuditRow[]);
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      actor: row.actor,
      action: row.action,
      sessionId: row.session_id,
      outcome: row.outcome,
      reason: row.reason,
      detail: row.detail_json === null ? null : JSON.parse(row.detail_json),
    }));
  }

  async close(): Promise<void> {
    this.#db.close();
  }
}
