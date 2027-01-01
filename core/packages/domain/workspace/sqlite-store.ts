import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  RESERVED_QUARANTINE_WORKSPACE_ID,
  WorkspaceBindingError,
} from "./contracts.ts";
import type {
  BindScheduleInput,
  BindSessionInput,
  QuarantineSessionInput,
  ResolveQuarantineInput,
  ScheduleWorkspaceBinding,
  SessionWorkspaceBinding,
  WorkspaceBindingSource,
  WorkspaceStore,
} from "./contracts.ts";
import {
  isValidWorkspaceId,
  normalizeWorkspaceBindingSource,
} from "./config.ts";
import { WORKSPACE_SCHEMA_SQL } from "./schema.ts";

interface SessionWorkspaceRow {
  session_id: string;
  workspace_id: string;
  source: string;
  parent_session_id: string | null;
  schedule_id: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduleWorkspaceRow {
  schedule_id: string;
  workspace_id: string;
  actor_session_id: string | null;
  created_at: number;
  updated_at: number;
}

interface LegacyWorkspaceRow {
  domain_id: string;
  workspace_id: string;
}

export interface SqliteWorkspaceStoreOptions {
  readonly now?: () => number;
  /**
   * Owner-config predicate. When supplied, assigning a session or schedule to a
   * workspace the owner did not define (or whose definition disappeared) fails closed.
   */
  readonly isKnownWorkspace?: (workspaceId: string) => boolean;
}

/**
 * SQLite storage for immutable session/schedule workspace bindings.
 *
 * Binding rules mirror identity domains:
 *   - real workspace bindings are insert-only; conflicts fail closed;
 *   - an existing real binding is never downgraded to quarantine;
 *   - quarantine can be resolved by the owner exactly once;
 *   - schedule bindings follow the same insert-only rule.
 */
export class SqliteWorkspaceStore implements WorkspaceStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #isKnownWorkspace: ((workspaceId: string) => boolean) | undefined;

  constructor(path: string, options: SqliteWorkspaceStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec(WORKSPACE_SCHEMA_SQL);
    this.#now = options.now ?? (() => Date.now());
    this.#isKnownWorkspace = options.isKnownWorkspace;
  }

  bindSession(input: BindSessionInput): SessionWorkspaceBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const workspaceId = this.#realWorkspace(input.workspaceId);
    const source = requireSource(input.source);
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing !== undefined) {
        if (existing.workspace_id === workspaceId) return toSessionBinding(existing);
        throw new WorkspaceBindingError(
          `session ${sessionId} is already bound to another workspace`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_session_workspace
             (session_id, workspace_id, source, parent_session_id, schedule_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          workspaceId,
          source,
          normalizeOptionalId(input.parentSessionId),
          normalizeOptionalId(input.scheduleId),
          now,
          now,
        );
      return toSessionBinding(this.#sessionRow(sessionId) as SessionWorkspaceRow);
    });
  }

  quarantineSession(input: QuarantineSessionInput): SessionWorkspaceBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const source = requireSource(input.source ?? "quarantine");
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing !== undefined) {
        if (existing.workspace_id === RESERVED_QUARANTINE_WORKSPACE_ID) {
          return toSessionBinding(existing);
        }
        throw new WorkspaceBindingError(
          `session ${sessionId} already has a real workspace binding`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_session_workspace
             (session_id, workspace_id, source, parent_session_id, schedule_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          RESERVED_QUARANTINE_WORKSPACE_ID,
          source,
          normalizeOptionalId(input.parentSessionId),
          normalizeOptionalId(input.scheduleId),
          now,
          now,
        );
      return toSessionBinding(this.#sessionRow(sessionId) as SessionWorkspaceRow);
    });
  }

  resolveQuarantine(input: ResolveQuarantineInput): SessionWorkspaceBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const workspaceId = this.#realWorkspace(input.workspaceId);
    const source = requireSource(input.source ?? "resolve");
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing === undefined) {
        throw new WorkspaceBindingError(
          `session ${sessionId} has no quarantine binding to resolve`,
          "WORKSPACE_BINDING_NOT_FOUND",
        );
      }
      if (existing.workspace_id !== RESERVED_QUARANTINE_WORKSPACE_ID) {
        throw new WorkspaceBindingError(
          `session ${sessionId} is not quarantined; a binding can be resolved only once`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      const result = this.#db
        .prepare(
          `UPDATE astronexus_session_workspace
           SET workspace_id = ?, source = ?, updated_at = ?
           WHERE session_id = ? AND workspace_id = ?`,
        )
        .run(
          workspaceId,
          source,
          now,
          sessionId,
          RESERVED_QUARANTINE_WORKSPACE_ID,
        );
      if (Number(result.changes) !== 1) {
        throw new WorkspaceBindingError(
          `session ${sessionId} changed while resolving quarantine`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
      return toSessionBinding(this.#sessionRow(sessionId) as SessionWorkspaceRow);
    });
  }

  inheritFork(childSessionId: string, sourceSessionId: string): SessionWorkspaceBinding {
    const childId = requireText(childSessionId, "childSessionId");
    const sourceId = requireText(sourceSessionId, "sourceSessionId");
    const source = this.#sessionRow(sourceId);
    if (source === undefined) {
      throw new WorkspaceBindingError(
        `fork source session ${sourceId} has no workspace binding`,
        "WORKSPACE_BINDING_NOT_FOUND",
      );
    }
    if (source.workspace_id === RESERVED_QUARANTINE_WORKSPACE_ID) {
      throw new WorkspaceBindingError(
        `fork source session ${sourceId} is quarantined`,
        "WORKSPACE_BINDING_CONFLICT",
      );
    }
    return this.bindSession({
      sessionId: childId,
      workspaceId: source.workspace_id,
      source: "fork",
      parentSessionId: sourceId,
    });
  }

  getSession(sessionId: string): SessionWorkspaceBinding | undefined {
    const row = this.#sessionRow(requireText(sessionId, "sessionId"));
    return row === undefined ? undefined : toSessionBinding(row);
  }

  bindSchedule(input: BindScheduleInput): ScheduleWorkspaceBinding {
    const scheduleId = requireText(input.scheduleId, "scheduleId");
    const workspaceId = this.#realWorkspace(input.workspaceId);
    return this.#transaction(() => {
      const existing = this.#scheduleRow(scheduleId);
      if (existing !== undefined) {
        if (existing.workspace_id === workspaceId) return toScheduleBinding(existing);
        throw new WorkspaceBindingError(
          `schedule ${scheduleId} is already bound to another workspace`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_schedule_workspace
             (schedule_id, workspace_id, actor_session_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(scheduleId, workspaceId, normalizeOptionalId(input.actorSessionId), now, now);
      return toScheduleBinding(this.#scheduleRow(scheduleId) as ScheduleWorkspaceRow);
    });
  }

  getSchedule(scheduleId: string): ScheduleWorkspaceBinding | undefined {
    const row = this.#scheduleRow(requireText(scheduleId, "scheduleId"));
    return row === undefined ? undefined : toScheduleBinding(row);
  }

  getLegacyWorkspace(domainId: string): string | undefined {
    const row = this.#db
      .prepare(
        "SELECT workspace_id FROM astronexus_workspace_legacy_map WHERE domain_id = ? LIMIT 1",
      )
      .get(requireText(domainId, "domainId")) as unknown as { workspace_id: string } | undefined;
    return row === undefined ? undefined : row.workspace_id;
  }

  setLegacyWorkspace(domainId: string, workspaceId: string): void {
    const domain = requireText(domainId, "domainId");
    const workspace = this.#realWorkspace(workspaceId);
    this.#db
      .prepare(
        `INSERT INTO astronexus_workspace_legacy_map(domain_id, workspace_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(domain_id) DO UPDATE SET workspace_id = excluded.workspace_id`,
      )
      .run(domain, workspace, this.#now());
  }

  legacyWorkspaces(): readonly { readonly domainId: string; readonly workspaceId: string }[] {
    const rows = this.#db
      .prepare(
        "SELECT domain_id, workspace_id FROM astronexus_workspace_legacy_map ORDER BY domain_id",
      )
      .all() as unknown as LegacyWorkspaceRow[];
    return rows.map((row) => ({ domainId: row.domain_id, workspaceId: row.workspace_id }));
  }

  countSessionBindings(workspaceId: string): number {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS count FROM astronexus_session_workspace WHERE workspace_id = ?",
      )
      .get(requireText(workspaceId, "workspaceId")) as unknown as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  countScheduleBindings(workspaceId: string): number {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS count FROM astronexus_schedule_workspace WHERE workspace_id = ?",
      )
      .get(requireText(workspaceId, "workspaceId")) as unknown as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  listWorkspaceIds(): readonly string[] {
    const rows = this.#db
      .prepare(
        `SELECT workspace_id FROM astronexus_session_workspace
         UNION
         SELECT workspace_id FROM astronexus_schedule_workspace
         ORDER BY workspace_id`,
      )
      .all() as unknown as { workspace_id: string }[];
    return rows.map((row) => row.workspace_id);
  }

  getMeta(key: string): string | undefined {
    const row = this.#db
      .prepare("SELECT value FROM astronexus_meta WHERE key = ? LIMIT 1")
      .get(requireText(key, "key")) as unknown as { value: string } | undefined;
    return row === undefined ? undefined : row.value;
  }

  setMeta(key: string, value: string): void {
    if (typeof value !== "string") throw new Error("meta value must be a string");
    this.#db
      .prepare(
        `INSERT INTO astronexus_meta(key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(requireText(key, "key"), value);
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  #realWorkspace(value: string): string {
    const workspaceId = requireText(value, "workspaceId");
    if (!isValidWorkspaceId(workspaceId)) {
      throw new Error(`invalid workspaceId: ${workspaceId}`);
    }
    if (workspaceId === RESERVED_QUARANTINE_WORKSPACE_ID) {
      throw new Error("quarantine is a binding state, not a real workspace");
    }
    if (this.#isKnownWorkspace !== undefined && !this.#isKnownWorkspace(workspaceId)) {
      throw new WorkspaceBindingError(
        `workspace is not configured: ${workspaceId}`,
        "WORKSPACE_UNKNOWN",
      );
    }
    return workspaceId;
  }

  #sessionRow(sessionId: string): SessionWorkspaceRow | undefined {
    return this.#db
      .prepare(
        "SELECT * FROM astronexus_session_workspace WHERE session_id = ? LIMIT 1",
      )
      .get(sessionId) as unknown as SessionWorkspaceRow | undefined;
  }

  #scheduleRow(scheduleId: string): ScheduleWorkspaceRow | undefined {
    return this.#db
      .prepare(
        "SELECT * FROM astronexus_schedule_workspace WHERE schedule_id = ? LIMIT 1",
      )
      .get(scheduleId) as unknown as ScheduleWorkspaceRow | undefined;
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") throw new Error(`${field} must be a non-empty string`);
  return trimmed;
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return requireText(value, "id");
}

function requireSource(value: unknown): WorkspaceBindingSource {
  if (typeof value !== "string") throw new Error("source must be a string");
  const normalized = normalizeWorkspaceBindingSource(value);
  if (normalized === "unknown") throw new Error(`invalid workspace binding source: ${value}`);
  return normalized;
}

function toSessionBinding(row: SessionWorkspaceRow): SessionWorkspaceBinding {
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    source: normalizeWorkspaceBindingSource(row.source),
    parentSessionId: row.parent_session_id,
    scheduleId: row.schedule_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toScheduleBinding(row: ScheduleWorkspaceRow): ScheduleWorkspaceBinding {
  return {
    scheduleId: row.schedule_id,
    workspaceId: row.workspace_id,
    actorSessionId: row.actor_session_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}
