import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  DomainBindingError,
  RESERVED_DEFAULT_DOMAIN_ID,
  RESERVED_QUARANTINE_DOMAIN_ID,
} from "./contracts.ts";
import type {
  BindScheduleInput,
  BindSessionInput,
  DomainBindingSource,
  DomainStore,
  QuarantineSessionInput,
  ResolveQuarantineInput,
  ScheduleDomainBinding,
  SessionDomainBinding,
} from "./contracts.ts";
import { isReservedDomainId, isValidDomainId, normalizeDomainBindingSource } from "./config.ts";
import { DOMAIN_SCHEMA_SQL } from "./schema.ts";

interface SessionDomainRow {
  session_id: string;
  domain_id: string;
  source: string;
  parent_session_id: string | null;
  schedule_id: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduleDomainRow {
  schedule_id: string;
  domain_id: string;
  actor_session_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface SqliteDomainStoreOptions {
  readonly now?: () => number;
  /**
   * Optional owner-config predicate. When supplied, a binding to a domain the owner did not
   * configure fails closed. The synthesized `default` domain is the provider's responsibility to
   * include. Without it, any syntactically valid real domain id is accepted.
   */
  readonly isKnownDomain?: (domainId: string) => boolean;
}

/**
 * SQLite storage for identity-domain bindings in the shared `memory.db`.
 *
 * Binding rules:
 *   - a real-domain binding is insert-only; a conflicting domain fails closed;
 *   - an existing real binding is never downgraded to quarantine;
 *   - quarantine can be resolved by the owner exactly once, and never again;
 *   - schedule bindings follow the same insert-only rule.
 */
export class SqliteDomainStore implements DomainStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #isKnownDomain: ((domainId: string) => boolean) | undefined;

  constructor(path: string, options: SqliteDomainStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec(DOMAIN_SCHEMA_SQL);
    this.#now = options.now ?? (() => Date.now());
    this.#isKnownDomain = options.isKnownDomain;
  }

  bindSession(input: BindSessionInput): SessionDomainBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const domainId = this.#realDomain(input.domainId);
    const source = requireSource(input.source);
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing !== undefined) {
        if (existing.domain_id === domainId) return toSessionBinding(existing);
        throw new DomainBindingError(
          `session ${sessionId} is already bound to another domain`,
          "DOMAIN_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_session_domain
             (session_id, domain_id, source, parent_session_id, schedule_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          domainId,
          source,
          normalizeOptionalId(input.parentSessionId),
          normalizeOptionalId(input.scheduleId),
          now,
          now,
        );
      return toSessionBinding(this.#sessionRow(sessionId) as SessionDomainRow);
    });
  }

  quarantineSession(input: QuarantineSessionInput): SessionDomainBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const source = requireSource(input.source ?? "quarantine");
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing !== undefined) {
        if (existing.domain_id === RESERVED_QUARANTINE_DOMAIN_ID) {
          return toSessionBinding(existing);
        }
        throw new DomainBindingError(
          `session ${sessionId} already has a real domain binding`,
          "DOMAIN_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_session_domain
             (session_id, domain_id, source, parent_session_id, schedule_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          RESERVED_QUARANTINE_DOMAIN_ID,
          source,
          normalizeOptionalId(input.parentSessionId),
          normalizeOptionalId(input.scheduleId),
          now,
          now,
        );
      return toSessionBinding(this.#sessionRow(sessionId) as SessionDomainRow);
    });
  }

  resolveQuarantine(input: ResolveQuarantineInput): SessionDomainBinding {
    const sessionId = requireText(input.sessionId, "sessionId");
    const domainId = this.#realDomain(input.domainId);
    const source = requireSource(input.source ?? "resolve");
    return this.#transaction(() => {
      const existing = this.#sessionRow(sessionId);
      if (existing === undefined) {
        throw new DomainBindingError(
          `session ${sessionId} has no quarantine binding to resolve`,
          "DOMAIN_BINDING_NOT_FOUND",
        );
      }
      if (existing.domain_id !== RESERVED_QUARANTINE_DOMAIN_ID) {
        throw new DomainBindingError(
          `session ${sessionId} is not quarantined; a binding can be resolved only once`,
          "DOMAIN_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      const result = this.#db
        .prepare(
          `UPDATE astronexus_session_domain
           SET domain_id = ?, source = ?, updated_at = ?
           WHERE session_id = ? AND domain_id = ?`,
        )
        .run(domainId, source, now, sessionId, RESERVED_QUARANTINE_DOMAIN_ID);
      if (Number(result.changes) !== 1) {
        throw new DomainBindingError(
          `session ${sessionId} changed while resolving quarantine`,
          "DOMAIN_BINDING_CONFLICT",
        );
      }
      return toSessionBinding(this.#sessionRow(sessionId) as SessionDomainRow);
    });
  }

  inheritFork(childSessionId: string, sourceSessionId: string): SessionDomainBinding {
    const childId = requireText(childSessionId, "childSessionId");
    const sourceId = requireText(sourceSessionId, "sourceSessionId");
    const source = this.#sessionRow(sourceId);
    if (source === undefined) {
      throw new DomainBindingError(
        `fork source session ${sourceId} has no domain binding`,
        "DOMAIN_BINDING_NOT_FOUND",
      );
    }
    if (source.domain_id === RESERVED_QUARANTINE_DOMAIN_ID) {
      throw new DomainBindingError(
        `fork source session ${sourceId} is quarantined`,
        "DOMAIN_BINDING_CONFLICT",
      );
    }
    return this.bindSession({
      sessionId: childId,
      domainId: source.domain_id,
      source: "fork",
      parentSessionId: sourceId,
    });
  }

  getSession(sessionId: string): SessionDomainBinding | undefined {
    const row = this.#sessionRow(requireText(sessionId, "sessionId"));
    return row === undefined ? undefined : toSessionBinding(row);
  }

  bindSchedule(input: BindScheduleInput): ScheduleDomainBinding {
    const scheduleId = requireText(input.scheduleId, "scheduleId");
    const domainId = this.#realDomain(input.domainId);
    return this.#transaction(() => {
      const existing = this.#scheduleRow(scheduleId);
      if (existing !== undefined) {
        if (existing.domain_id === domainId) return toScheduleBinding(existing);
        throw new DomainBindingError(
          `schedule ${scheduleId} is already bound to another domain`,
          "DOMAIN_BINDING_CONFLICT",
        );
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO astronexus_schedule_domain
             (schedule_id, domain_id, actor_session_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(scheduleId, domainId, normalizeOptionalId(input.actorSessionId), now, now);
      return toScheduleBinding(this.#scheduleRow(scheduleId) as ScheduleDomainRow);
    });
  }

  getSchedule(scheduleId: string): ScheduleDomainBinding | undefined {
    const row = this.#scheduleRow(requireText(scheduleId, "scheduleId"));
    return row === undefined ? undefined : toScheduleBinding(row);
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

  #realDomain(value: string): string {
    const domainId = requireText(value, "domainId");
    if (!isValidDomainId(domainId)) throw new Error(`invalid domainId: ${domainId}`);
    if (domainId === RESERVED_QUARANTINE_DOMAIN_ID) {
      throw new Error("quarantine is a binding state, not a real domain");
    }
    if (isReservedDomainId(domainId) && domainId !== RESERVED_DEFAULT_DOMAIN_ID) {
      throw new Error(`domainId is reserved: ${domainId}`);
    }
    if (
      domainId !== RESERVED_DEFAULT_DOMAIN_ID &&
      this.#isKnownDomain !== undefined &&
      !this.#isKnownDomain(domainId)
    ) {
      throw new DomainBindingError(
        `domain is not configured: ${domainId}`,
        "DOMAIN_UNKNOWN",
      );
    }
    return domainId;
  }

  #sessionRow(sessionId: string): SessionDomainRow | undefined {
    return this.#db
      .prepare("SELECT * FROM astronexus_session_domain WHERE session_id = ? LIMIT 1")
      .get(sessionId) as unknown as SessionDomainRow | undefined;
  }

  #scheduleRow(scheduleId: string): ScheduleDomainRow | undefined {
    return this.#db
      .prepare("SELECT * FROM astronexus_schedule_domain WHERE schedule_id = ? LIMIT 1")
      .get(scheduleId) as unknown as ScheduleDomainRow | undefined;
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
  const trimmed = requireText(value, "id");
  return trimmed;
}

function requireSource(value: unknown): DomainBindingSource {
  if (typeof value !== "string") throw new Error("source must be a string");
  const normalized = normalizeDomainBindingSource(value);
  if (normalized === "unknown") throw new Error(`invalid domain binding source: ${value}`);
  return normalized;
}

function toSessionBinding(row: SessionDomainRow): SessionDomainBinding {
  return {
    sessionId: row.session_id,
    domainId: row.domain_id,
    source: normalizeDomainBindingSource(row.source),
    parentSessionId: row.parent_session_id,
    scheduleId: row.schedule_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toScheduleBinding(row: ScheduleDomainRow): ScheduleDomainBinding {
  return {
    scheduleId: row.schedule_id,
    domainId: row.domain_id,
    actorSessionId: row.actor_session_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}
