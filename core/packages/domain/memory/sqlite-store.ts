import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { buildBootSnapshot, effectiveAccessScore } from "./boot.ts";
import { emptyKindCounts, emptyLifecycleCounts } from "./counts.ts";
import type {
  BootRequest,
  BootSnapshot,
  CorrectInput,
  CorrectResult,
  IngestInput,
  IngestResult,
  ListQuery,
  MemoryEvent,
  MemoryKind,
  MemoryLifecycle,
  MemoryStats,
  MemoryStore,
  MaintenanceOptions,
  MaintenanceResult,
  RetrieveQuery,
  RetrievalHit,
} from "./contracts.ts";
import { planMaintenance } from "./maintenance.ts";
import { planQuery } from "../search/lexical.ts";
import {
  DEFAULT_DOMAIN_ID,
  isProjectVisible,
  isVisible,
  normalizeDomainId,
  resolveDomainQuery,
} from "../scope.ts";
import type { DomainQuery } from "../scope.ts";
import { ensureDomainColumn } from "../identity/schema.ts";
import { headClause, MEMORY_SCHEMA_SQL } from "./schema.ts";

interface EventRow {
  id: number;
  memory_id: string;
  supersedes_id: number | null;
  kind: string;
  payload_json: string;
  search_text: string;
  event_time: number;
  ingested_at: number;
  lifecycle: string;
  project_id: string | null;
  visibility: string;
  source_ref: string | null;
  external_id: string | null;
  domain_id: string;
}

export interface SqliteStoreOptions {
  readonly now?: () => number;
  /** Domain used for omitted domain ids and the one-time legacy backfill. */
  readonly defaultDomainId?: string;
}

export class SqliteMemoryStore implements MemoryStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #defaultDomainId: string;

  constructor(path: string, options: SqliteStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
    this.#applySchema();
    this.#ensureColumns();
    this.#now = options.now ?? (() => Date.now());
  }

  async ingest(input: IngestInput): Promise<IngestResult> {
    const domainId = this.#domainFor(input.domainId);
    if (input.externalId) {
      const existing = this.#byExternalId(input.externalId);
      if (existing) {
        if (existing.domainId !== domainId) {
          throw new Error(`externalId belongs to another domain: ${input.externalId}`);
        }
        return { event: existing, created: false };
      }
    }
    if (input.memoryId && this.#memoryExistsInOtherDomain(input.memoryId, domainId)) {
      throw new Error(`memoryId belongs to another domain: ${input.memoryId}`);
    }
    const row = this.#insert({
      memoryId: input.memoryId ?? randomUUID(),
      domainId,
      supersedesId: null,
      kind: input.kind,
      payload: input.payload,
      searchText: input.searchText ?? JSON.stringify(input.payload),
      eventTime: input.eventTime ?? this.#now(),
      lifecycle: "active",
      projectId: input.projectId ?? null,
      visibility: input.visibility ?? "private",
      sourceRef: input.sourceRef ?? null,
      externalId: input.externalId ?? null,
    });
    return { event: row, created: true };
  }

  async correct(input: CorrectInput): Promise<CorrectResult> {
    const domainId = this.#domainFor(input.domainId);
    const current = this.#head(input.memoryId, domainId);
    if (!current) throw new Error(`memory not found: ${input.memoryId}`);
    if (input.externalId) {
      const existing = this.#byExternalId(input.externalId);
      if (existing && existing.domainId !== current.domainId) {
        throw new Error(`externalId belongs to another domain: ${input.externalId}`);
      }
    }
    const event = this.#insert({
      memoryId: input.memoryId,
      domainId: current.domainId,
      supersedesId: current.eventId,
      kind: input.kind ?? current.kind,
      payload: input.payload ?? current.payload,
      searchText: input.searchText ?? current.searchText,
      eventTime: this.#now(),
      lifecycle: "active",
      projectId: input.projectId !== undefined ? input.projectId : current.projectId,
      visibility: input.visibility ?? current.visibility,
      sourceRef: input.sourceRef ?? current.sourceRef,
      externalId: input.externalId ?? null,
    });
    return { event, previousEventId: current.eventId };
  }

  async transition(
    memoryId: string,
    to: MemoryLifecycle,
    options: { readonly domainId?: string } = {},
  ): Promise<MemoryEvent> {
    const domainId = this.#domainFor(options.domainId);
    const current = this.#head(memoryId, domainId);
    if (!current) throw new Error(`memory not found: ${memoryId}`);
    if (current.lifecycle === to) return current;
    return this.#insert({
      memoryId,
      domainId: current.domainId,
      supersedesId: current.eventId,
      kind: current.kind,
      payload: current.payload,
      searchText: current.searchText,
      eventTime: this.#now(),
      lifecycle: to,
      projectId: current.projectId,
      visibility: current.visibility,
      sourceRef: current.sourceRef,
      externalId: null,
    });
  }

  /** Current head event for one memory id, or undefined when it does not exist. */
  async get(memoryId: string, options?: DomainQuery): Promise<MemoryEvent | undefined> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    return this.#head(memoryId, selection.domainId);
  }

  async retrieve(query: RetrieveQuery): Promise<readonly RetrievalHit[]> {
    const plan = planQuery(query.text);
    if (plan.kind === "none") return [];
    const limit = query.limit ?? 10;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const conditions: string[] = [
      "e.lifecycle = 'active'",
      headClause("e"),
    ];
    const params: (string | number)[] = [];
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }

    if (query.kind) {
      conditions.push("e.kind = ?");
      params.push(query.kind);
    }
    if (query.sourceRefPrefix) {
      conditions.push("e.source_ref LIKE ?");
      params.push(`${query.sourceRefPrefix}%`);
    }

    if (plan.kind === "fts") {
      conditions.push("memory_fts MATCH ?");
      params.push(plan.expression);
      const rows = this.#db
        .prepare(
          `SELECT e.*, -bm25(memory_fts) AS score
           FROM memory_event e
           JOIN memory_fts ON memory_fts.rowid = e.id
           WHERE ${conditions.join(" AND ")}
           ORDER BY score DESC, e.event_time DESC
           LIMIT ?`,
        )
        .all(...params, 200) as unknown as (EventRow & { score: number })[];
      const hits = rows
        .map((row) => ({ event: toEvent(row), score: Number(row.score) }))
        .filter((hit) => matchesDomainVisibility(hit.event, query, selection, this.#defaultDomainId))
        .slice(0, limit);
      for (const hit of hits) this.#recordAccess(hit.event.memoryId);
      return hits;
    }

    conditions.push("e.search_text LIKE ? ESCAPE '\\'");
    params.push(plan.pattern);
    const rows = this.#db
      .prepare(
        `SELECT e.*
         FROM memory_event e
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.event_time DESC
         LIMIT ?`,
      )
      .all(...params, 200) as unknown as EventRow[];
    const hits = rows
      .map((row) => ({ event: toEvent(row), score: 1 }))
      .filter((hit) => matchesDomainVisibility(hit.event, query, selection, this.#defaultDomainId))
      .slice(0, limit);
    for (const hit of hits) this.#recordAccess(hit.event.memoryId);
    return hits;
  }

  boot(request: BootRequest = {}): BootSnapshot {
    const domainId = this.#domainFor(request.domainId);
    const rows = this.#db
      .prepare(
        `SELECT e.*, COALESCE(a.access_count, 0) AS access_count,
                COALESCE(a.last_accessed_at, 0) AS last_accessed_at
         FROM memory_event e
         LEFT JOIN memory_access a ON a.memory_id = e.memory_id
         WHERE e.lifecycle = 'active' AND e.domain_id = ? AND ${headClause("e")}
         ORDER BY e.event_time DESC
         LIMIT 200`,
      )
      .all(domainId) as unknown as (EventRow & { access_count: number; last_accessed_at: number })[];
    const now = this.#now();
    const scores = new Map(
      rows.map(
        (row) =>
          [
            row.memory_id,
            effectiveAccessScore(Number(row.access_count), Number(row.last_accessed_at), now),
          ] as const,
      ),
    );
    return buildBootSnapshot(rows.map(toEvent), { ...request, domainId }, scores);
  }

  async list(query: ListQuery = {}): Promise<readonly MemoryEvent[]> {
    const lifecycles = query.lifecycles ?? ["active"];
    const limit = query.limit ?? 50;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const placeholders = lifecycles.map(() => "?").join(", ");
    const conditions = [`e.lifecycle IN (${placeholders})`, headClause("e")];
    const params: (string | number)[] = [...lifecycles];
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }
    if (query.kind) {
      conditions.push("e.kind = ?");
      params.push(query.kind);
    }
    const rows = this.#db
      .prepare(
        `SELECT e.* FROM memory_event e
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.event_time DESC
         LIMIT ?`,
      )
      .all(...params, 200) as unknown as EventRow[];
    return rows
      .map(toEvent)
      .filter((event) => matchesDomainVisibility(event, query, selection, this.#defaultDomainId))
      .slice(0, limit);
  }

  async recentUnreflected(
    limit = 50,
    options?: DomainQuery,
  ): Promise<readonly MemoryEvent[]> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const conditions = [
      "e.source_ref IS NOT NULL",
      "e.source_ref NOT LIKE 'reflection:%'",
      "e.kind IN ('fact', 'reflection')",
      "NOT EXISTS (SELECT 1 FROM memory_reflection r WHERE r.event_id = e.id)",
    ];
    const params: (string | number)[] = [];
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }
    const rows = this.#db
      .prepare(
        `SELECT e.* FROM memory_event e
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.id ASC
         LIMIT ?`,
      )
      .all(...params, limit) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  async markReflected(eventIds: readonly number[], options?: DomainQuery): Promise<void> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const statement =
      selection.domainId === null
        ? this.#db.prepare(
            `INSERT OR IGNORE INTO memory_reflection(event_id, reflected_at)
             SELECT id, ? FROM memory_event WHERE id = ?`,
          )
        : this.#db.prepare(
            `INSERT OR IGNORE INTO memory_reflection(event_id, reflected_at)
             SELECT id, ? FROM memory_event WHERE id = ? AND domain_id = ?`,
          );
    const at = this.#now();
    for (const eventId of eventIds) {
      if (selection.domainId === null) statement.run(at, eventId);
      else statement.run(at, eventId, selection.domainId);
    }
  }

  async maintenance(options: MaintenanceOptions = {}): Promise<MaintenanceResult> {
    const domainId = this.#domainFor(options.domainId);
    const heads = this.#db
      .prepare(
        `SELECT e.* FROM memory_event e
         WHERE e.domain_id = ? AND ${headClause("e")}
         ORDER BY e.id ASC`,
      )
      .all(domainId) as unknown as EventRow[];
    const accessRows = this.#db
      .prepare("SELECT memory_id, access_count, last_accessed_at FROM memory_access")
      .all() as unknown as {
      memory_id: string;
      access_count: number;
      last_accessed_at: number;
    }[];
    const accessStats = new Map(
      accessRows.map((row) => [
        row.memory_id,
        { count: Number(row.access_count), last: Number(row.last_accessed_at) },
      ]),
    );
    const plan = planMaintenance(heads.map(toEvent), options, accessStats);
    for (const action of plan.actions) {
      await this.transition(action.memoryId, action.to, { domainId });
    }
    return plan.result;
  }

  async stats(options?: DomainQuery): Promise<MemoryStats> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const domainClause = selection.domainId === null ? "" : "WHERE domain_id = ?";
    const domainParams = selection.domainId === null ? [] : [selection.domainId];
    const total = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM memory_event ${domainClause}`)
      .get(...domainParams) as unknown as { n: number };
    const headConditions = [headClause("e")];
    if (selection.domainId !== null) headConditions.push("e.domain_id = ?");
    const rows = this.#db
      .prepare(
        `SELECT e.kind AS kind, e.lifecycle AS lifecycle, COUNT(*) AS n
         FROM memory_event e
         WHERE ${headConditions.join(" AND ")}
         GROUP BY e.kind, e.lifecycle`,
      )
      .all(...domainParams) as unknown as { kind: string; lifecycle: string; n: number }[];

    const byKind = emptyKindCounts();
    const byLifecycle = emptyLifecycleCounts();
    for (const row of rows) {
      byKind[row.kind as MemoryKind] += Number(row.n);
      byLifecycle[row.lifecycle as MemoryLifecycle] += Number(row.n);
    }
    return {
      totalEvents: Number(total.n),
      active: byLifecycle.active,
      byKind,
      byLifecycle,
    };
  }

  async *exportJsonl(
    query?: { readonly projectId?: string | null } & DomainQuery,
  ): AsyncIterable<string> {
    const projectId = query?.projectId;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (projectId !== undefined && projectId !== null) {
      conditions.push("project_id = ?");
      params.push(projectId);
    }
    if (selection.domainId !== null) {
      conditions.push("domain_id = ?");
      params.push(selection.domainId);
    }
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = this.#db
      .prepare(`SELECT * FROM memory_event ${where} ORDER BY id ASC`)
      .all(...params) as unknown as EventRow[];
    for (const row of rows) yield `${JSON.stringify(toEvent(row))}\n`;
  }

  async close(): Promise<void> {
    this.#db.close();
  }

  #applySchema(): void {
    try {
      this.#db.exec(MEMORY_SCHEMA_SQL);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("trigram")) throw error;
      this.#db.exec(MEMORY_SCHEMA_SQL.replace(", tokenize='trigram'", ""));
    }
  }

  #recordAccess(memoryId: string): void {
    this.#db
      .prepare(
        `INSERT INTO memory_access(memory_id, access_count, last_accessed_at)
         VALUES (?, 1, ?)
         ON CONFLICT(memory_id) DO UPDATE SET
           access_count = access_count + 1,
           last_accessed_at = excluded.last_accessed_at`,
      )
      .run(memoryId, this.#now());
  }

  #ensureColumns(): void {
    const columns = this.#db
      .prepare("PRAGMA table_info(memory_event)")
      .all()
      .map((row) => String(row.name));
    if (!columns.includes("project_id")) {
      this.#db.exec("ALTER TABLE memory_event ADD COLUMN project_id TEXT");
    }
    if (!columns.includes("visibility")) {
      this.#db.exec(
        "ALTER TABLE memory_event ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'",
      );
    }
    ensureDomainColumn(this.#db, "memory_event", this.#defaultDomainId);
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS memory_event_domain ON memory_event(domain_id, lifecycle, id)",
    );
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS memory_event_domain_memory ON memory_event(domain_id, memory_id, id)",
    );
  }

  #insert(input: {
    memoryId: string;
    domainId: string;
    supersedesId: number | null;
    kind: MemoryKind;
    payload: Readonly<Record<string, unknown>>;
    searchText: string;
    eventTime: number;
    lifecycle: MemoryLifecycle;
    projectId: string | null;
    visibility: string;
    sourceRef: string | null;
    externalId: string | null;
  }): MemoryEvent {
    this.#db.exec("BEGIN");
    try {
      const result = this.#db
        .prepare(
          `INSERT INTO memory_event
             (memory_id, supersedes_id, kind, payload_json, search_text,
              event_time, ingested_at, lifecycle, project_id, visibility,
              source_ref, external_id, domain_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.memoryId,
          input.supersedesId,
          input.kind,
          JSON.stringify(input.payload),
          input.searchText,
          input.eventTime,
          this.#now(),
          input.lifecycle,
          input.projectId,
          input.visibility,
          input.sourceRef,
          input.externalId,
          input.domainId,
        );
      const eventId = Number(result.lastInsertRowid);
      this.#db
        .prepare("INSERT INTO memory_fts(rowid, search_text) VALUES (?, ?)")
        .run(eventId, input.searchText);
      this.#db.exec("COMMIT");
      return {
        eventId,
        memoryId: input.memoryId,
        domainId: input.domainId,
        supersedesId: input.supersedesId,
        kind: input.kind,
        payload: input.payload,
        searchText: input.searchText,
        eventTime: input.eventTime,
        ingestedAt: this.#now(),
        lifecycle: input.lifecycle,
        projectId: input.projectId,
        visibility: input.visibility as MemoryEvent["visibility"],
        sourceRef: input.sourceRef,
        externalId: input.externalId,
      };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #byExternalId(externalId: string): MemoryEvent | undefined {
    const row = this.#db
      .prepare("SELECT * FROM memory_event WHERE external_id = ? LIMIT 1")
      .get(externalId) as unknown as EventRow | undefined;
    return row ? toEvent(row) : undefined;
  }

  #head(memoryId: string, domainId: string | null): MemoryEvent | undefined {
    const domainClause = domainId === null ? "" : "AND e.domain_id = ?";
    const params = domainId === null ? [memoryId] : [memoryId, domainId];
    const row = this.#db
      .prepare(
        `SELECT e.* FROM memory_event e
         WHERE e.memory_id = ? ${domainClause} AND ${headClause("e")}
         ORDER BY e.id DESC LIMIT 1`,
      )
      .get(...params) as unknown as EventRow | undefined;
    return row ? toEvent(row) : undefined;
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }

  #memoryExistsInOtherDomain(memoryId: string, domainId: string): boolean {
    const row = this.#db
      .prepare(
        "SELECT 1 AS found FROM memory_event WHERE memory_id = ? AND domain_id <> ? LIMIT 1",
      )
      .get(memoryId, domainId) as unknown as { found: number } | undefined;
    return row !== undefined;
  }
}

function toEvent(row: EventRow): MemoryEvent {
  return {
    eventId: Number(row.id),
    memoryId: row.memory_id,
    domainId: row.domain_id ?? DEFAULT_DOMAIN_ID,
    supersedesId: row.supersedes_id === null ? null : Number(row.supersedes_id),
    kind: row.kind as MemoryKind,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    searchText: row.search_text,
    eventTime: Number(row.event_time),
    ingestedAt: Number(row.ingested_at),
    lifecycle: row.lifecycle as MemoryLifecycle,
    projectId: row.project_id,
    visibility: row.visibility as MemoryEvent["visibility"],
    sourceRef: row.source_ref,
    externalId: row.external_id,
  };
}

function matchesDomainVisibility(
  event: MemoryEvent,
  query: { readonly projectId?: string | null },
  selection: { readonly domainId: string | null; readonly allDomains: boolean },
  defaultDomainId: string,
): boolean {
  if (selection.allDomains) return isProjectVisible(event, query.projectId ?? null);
  return isVisible(event, query.projectId ?? null, selection.domainId ?? defaultDomainId);
}
