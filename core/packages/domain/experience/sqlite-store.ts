import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { computeConfidence } from "./confidence.ts";
import { planSituation } from "../search/lexical.ts";
import {
  DEFAULT_DOMAIN_ID,
  isProjectVisible,
  isVisible,
  normalizeDomainId,
  resolveDomainQuery,
} from "../scope.ts";
import type { DomainQuery } from "../scope.ts";
import { ensureDomainColumn } from "../identity/schema.ts";
import type {
  ExperienceDraft,
  ExperienceEvent,
  ExperienceFeedbackInput,
  ExperienceFeedbackResult,
  ExperienceHit,
  ExperienceLifecycle,
  ExperienceListQuery,
  ExperienceMaintenanceOptions,
  ExperienceMaintenanceResult,
  ExperienceSearchQuery,
  ExperienceStore,
  ExperienceTransitionOptions,
  ExperienceVisibility,
} from "./contracts.ts";
import { EXPERIENCE_SCHEMA_SQL, experienceHeadClause } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

interface ExperienceRow {
  id: number;
  experience_id: string;
  supersedes_id: number | null;
  situation: string;
  action: string;
  outcome: string;
  lesson: string;
  conditions_json: string;
  tags_json: string;
  search_text: string;
  base_confidence: number;
  lifecycle: string;
  reason: string | null;
  project_id: string | null;
  visibility: string;
  source_refs_json: string;
  event_time: number;
  ingested_at: number;
  external_id: string | null;
  domain_id: string;
  success_count: number;
  failure_count: number;
  hit_count?: number;
  last_hit_at?: number | null;
  last_confidence_change_at?: number;
  promoted_at_hit_count?: number;
  fts_score?: number;
}

export interface SqliteExperienceStoreOptions {
  readonly now?: () => number;
  /** Domain used for omitted domain ids and the one-time legacy backfill. */
  readonly defaultDomainId?: string;
}

export class SqliteExperienceStore implements ExperienceStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #defaultDomainId: string;

  constructor(path: string, options: SqliteExperienceStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
    this.#db.exec(EXPERIENCE_SCHEMA_SQL);
    const columns = this.#db
      .prepare("PRAGMA table_info(experience_event)")
      .all() as unknown as { name: string }[];
    if (!columns.some((column) => column.name === "reason")) {
      this.#db.exec("ALTER TABLE experience_event ADD COLUMN reason TEXT");
    }
    ensureDomainColumn(this.#db, "experience_event", this.#defaultDomainId);
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS experience_event_domain ON experience_event(domain_id, lifecycle, id)",
    );
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS experience_event_domain_experience ON experience_event(domain_id, experience_id, id)",
    );
    this.#ensureHitColumns();
    this.#now = options.now ?? (() => Date.now());
  }

  async remember(
    draft: ExperienceDraft,
  ): Promise<{ experience: ExperienceEvent; created: boolean }> {
    const domainId = this.#domainFor(draft.domainId);
    if (draft.externalId) {
      const existing = this.#byExternalId(draft.externalId);
      if (existing) {
        if (existing.domain_id !== domainId) {
          throw new Error(`externalId belongs to another domain: ${draft.externalId}`);
        }
        return { experience: this.#view(existing), created: false };
      }
    }
    if (!draft.experienceId) {
      const existing = this.#bySituation(draft.situation, draft.projectId ?? null, domainId);
      if (existing) {
        return { experience: this.#mergeDuplicate(existing, draft), created: false };
      }
    }
    const experienceId = draft.experienceId ?? randomUUID();
    let supersedesId: number | null = null;
    if (draft.experienceId) {
      const head = this.#head(draft.experienceId, domainId);
      if (!head && this.#experienceExistsInOtherDomain(draft.experienceId, domainId)) {
        throw new Error(`experienceId belongs to another domain: ${draft.experienceId}`);
      }
      if (!head) throw new Error(`experience not found: ${draft.experienceId}`);
      supersedesId = head.id;
    }
    const row = this.#insert({
      experienceId,
      domainId,
      supersedesId,
      situation: draft.situation.trim(),
      action: (draft.action ?? "").trim(),
      outcome: (draft.outcome ?? "").trim(),
      lesson: draft.lesson.trim(),
      conditions: normalizeList(draft.conditions),
      tags: normalizeList(draft.tags),
      baseConfidence: clamp(draft.baseConfidence ?? 0.6),
      lifecycle: "active",
      reason: null,
      projectId: draft.projectId ?? null,
      visibility: draft.visibility ?? "private",
      sourceRefs: [...(draft.sourceRefs ?? [])],
      eventTime: draft.eventTime ?? this.#now(),
      externalId: draft.externalId ?? null,
    });
    return { experience: this.#view(row), created: true };
  }

  async search(query: ExperienceSearchQuery): Promise<readonly ExperienceHit[]> {
    return this.#search(query);
  }

  searchSync(query: ExperienceSearchQuery): readonly ExperienceHit[] {
    return this.#search(query);
  }

  #search(query: ExperienceSearchQuery): readonly ExperienceHit[] {
    const plan = planSituation(query.situation.trim());
    if (plan.kind === "none") return [];
    const tags = normalizeList(query.tags);
    const limit = query.limit ?? 10;
    const lifecycles = query.includeDeprecated ? ["active", "deprecated"] : ["active"];
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const placeholders = lifecycles.map(() => "?").join(", ");
    const params: (string | number)[] = [...lifecycles];
    const conditions = [
      `e.lifecycle IN (${placeholders})`,
      experienceHeadClause("e"),
    ];
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }
    let sql: string;

    if (plan.kind === "fts") {
      sql = `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}, -bm25(experience_fts) AS fts_score
             FROM experience_event e
             JOIN experience_fts ON experience_fts.rowid = e.id
             WHERE experience_fts MATCH ?
               AND ${conditions.join(" AND ")}`;
      params.unshift(plan.expression);
    } else {
      sql = `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
             FROM experience_event e
             WHERE e.search_text LIKE ? ESCAPE '\\'
               AND ${conditions.join(" AND ")}`;
      params.unshift(plan.pattern);
    }

    const rows = this.#db.prepare(`${sql} LIMIT 200`).all(...params) as unknown as ExperienceRow[];
    const hits: ExperienceHit[] = [];
    for (const row of rows) {
      const event = this.#view(row);
      if (!matchesDomainVisibility(event, query, selection, this.#defaultDomainId)) continue;
      if (!tags.every((tag) => event.tags.includes(tag))) continue;
      const tagScore = tags.length === 0 ? 0 : tags.length / Math.max(1, event.tags.length);
      hits.push({
        experience: event,
        score: Number(row.fts_score ?? 1) + tagScore + event.confidence,
      });
    }
    hits.sort((left, right) => right.score - left.score);
    const at = this.#now();
    return hits.slice(0, limit).map((hit) => {
      this.#recordHit(hit.experience.experienceId, at);
      return {
        experience: {
          ...hit.experience,
          hitCount: (hit.experience.hitCount ?? 0) + 1,
          lastHitAt: at,
        },
        score: hit.score,
      };
    });
  }

  async list(query: ExperienceListQuery = {}): Promise<readonly ExperienceEvent[]> {
    const lifecycles = query.lifecycle ?? ["active"];
    const tags = normalizeList(query.tags);
    const limit = query.limit ?? 50;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const placeholders = lifecycles.map(() => "?").join(", ");
    const conditions = [
      `e.lifecycle IN (${placeholders})`,
      experienceHeadClause("e"),
    ];
    const params: (string | number)[] = [...lifecycles];
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }
    const rows = this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.event_time DESC
         LIMIT 200`,
      )
      .all(...params) as unknown as ExperienceRow[];
    return rows
      .map((row) => this.#view(row))
      .filter((event) => matchesDomainVisibility(event, query, selection, this.#defaultDomainId))
      .filter((event) => tags.every((tag) => event.tags.includes(tag)))
      .slice(0, limit);
  }

  async feedback(input: ExperienceFeedbackInput): Promise<ExperienceFeedbackResult> {
    const domainId = this.#domainFor(input.domainId);
    const head = this.#head(input.experienceId, domainId);
    if (!head) throw new Error(`experience not found: ${input.experienceId}`);
    this.#db
      .prepare(
        "INSERT INTO experience_feedback(experience_id, success, source_ref, at) VALUES (?, ?, ?, ?)",
      )
      .run(input.experienceId, input.success ? 1 : 0, input.sourceRef ?? null, this.#now());
    const counts = this.#counts(input.experienceId);
    return {
      experienceId: input.experienceId,
      successCount: counts.success,
      failureCount: counts.failure,
      confidence: computeConfidence(
        Number(head.base_confidence),
        counts.success,
        counts.failure,
      ),
      lifecycle: head.lifecycle as ExperienceLifecycle,
    };
  }

  async transition(
    experienceId: string,
    to: ExperienceLifecycle,
    options: ExperienceTransitionOptions = {},
  ): Promise<ExperienceEvent> {
    const domainId = this.#domainFor(options.domainId);
    const head = this.#head(experienceId, domainId);
    if (!head) throw new Error(`experience not found: ${experienceId}`);
    if (head.lifecycle === to) return this.#view(head);
    const row = this.#insert({
      experienceId,
      domainId: head.domain_id,
      supersedesId: head.id,
      situation: head.situation,
      action: head.action,
      outcome: head.outcome,
      lesson: head.lesson,
      conditions: parseList(head.conditions_json),
      tags: parseList(head.tags_json),
      baseConfidence: Number(head.base_confidence),
      lifecycle: to,
      reason: normalizeReason(options.reason),
      projectId: head.project_id,
      visibility: head.visibility as ExperienceVisibility,
      sourceRefs: parseList(head.source_refs_json),
      eventTime: this.#now(),
      externalId: null,
    });
    return this.#view(this.#rowById(row.id) ?? row);
  }

  /** Current head event for one experience id, or undefined when it does not exist. */
  async get(experienceId: string, options?: DomainQuery): Promise<ExperienceEvent | undefined> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const head = this.#head(experienceId, selection.domainId);
    return head ? this.#view(head) : undefined;
  }

  async maintenance(
    options: ExperienceMaintenanceOptions = {},
  ): Promise<ExperienceMaintenanceResult> {
    const now = options.now ?? this.#now();
    const domainId = this.#domainFor(options.domainId);
    const minFeedback = options.minFeedback ?? 5;
    const minConfidence = options.minConfidence ?? 0.3;
    const archiveAfterMs = options.archiveAfterMs ?? 180 * DAY_MS;
    const decayAfterMs = options.decayAfterMs ?? 30 * DAY_MS;
    const decayStep = options.decayStep ?? 0.05;
    const decayFloor = options.decayFloor ?? 0.05;
    const decayMinFeedback = options.decayMinFeedback ?? 3;
    const promotionHits = options.promotionHits ?? 5;
    const promotionStep = options.promotionStep ?? 0.05;
    const promotionCap = options.promotionCap ?? 0.95;
    const heads = this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE e.domain_id = ? AND ${experienceHeadClause("e")}
         ORDER BY e.id ASC`,
      )
      .all(domainId) as unknown as ExperienceRow[];

    let deprecated = 0;
    let archived = 0;
    let decayed = 0;
    let promoted = 0;
    for (const row of heads) {
      const successCount = Number(row.success_count);
      const failureCount = Number(row.failure_count);
      const total = successCount + failureCount;
      const baseConfidence = Number(row.base_confidence);
      const confidence = computeConfidence(baseConfidence, successCount, failureCount);
      if (row.lifecycle === "active" && total >= minFeedback && confidence < minConfidence) {
        await this.transition(row.experience_id, "deprecated", { domainId });
        deprecated += 1;
        continue;
      }
      if (row.lifecycle === "deprecated" && now - Number(row.event_time) > archiveAfterMs) {
        await this.transition(row.experience_id, "archived", { domainId });
        archived += 1;
        continue;
      }
      if (row.lifecycle !== "active") continue;

      const hitCount = Number(row.hit_count ?? 0);
      const lastHitAt = row.last_hit_at == null ? null : Number(row.last_hit_at);
      const lastChangedAt = Number(row.last_confidence_change_at ?? 0);
      const lastActivity = lastHitAt ?? Number(row.event_time);

      // Decay long-unhit, low-feedback experiences; one step per decay window.
      if (
        total < decayMinFeedback &&
        now - lastActivity > decayAfterMs &&
        now - lastChangedAt > decayAfterMs
      ) {
        const next = Math.max(decayFloor, baseConfidence - decayStep);
        if (next < baseConfidence) {
          this.#setBaseConfidence(row, next, now, Number(row.promoted_at_hit_count ?? 0));
          decayed += 1;
          continue;
        }
      }

      // Promote well-hit experiences with net positive feedback.
      const promotedAtHitCount = Number(row.promoted_at_hit_count ?? 0);
      if (
        hitCount >= promotionHits &&
        successCount > failureCount &&
        hitCount - promotedAtHitCount >= promotionHits
      ) {
        const next = Math.min(promotionCap, baseConfidence + promotionStep);
        if (next > baseConfidence) {
          this.#setBaseConfidence(row, next, now, hitCount);
          promoted += 1;
        }
      }
    }
    return { deprecated, archived, decayed, promoted };
  }

  async close(): Promise<void> {
    this.#db.close();
  }

  async *exportJsonl(
    query?: { readonly projectId?: string | null } & DomainQuery,
  ): AsyncIterable<string> {
    const projectId = query?.projectId;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (projectId !== undefined && projectId !== null) {
      conditions.push("e.project_id = ?");
      params.push(projectId);
    }
    if (selection.domainId !== null) {
      conditions.push("e.domain_id = ?");
      params.push(selection.domainId);
    }
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         ${where}
         ORDER BY e.id ASC`,
      )
      .all(...params) as unknown as ExperienceRow[];
    for (const row of rows) yield `${JSON.stringify(this.#view(row))}\n`;
  }

  #view(row: ExperienceRow): ExperienceEvent {
    const successCount = Number(row.success_count ?? 0);
    const failureCount = Number(row.failure_count ?? 0);
    const baseConfidence = Number(row.base_confidence);
    return {
      eventId: Number(row.id),
      experienceId: row.experience_id,
      domainId: row.domain_id ?? DEFAULT_DOMAIN_ID,
      supersedesId: row.supersedes_id === null ? null : Number(row.supersedes_id),
      situation: row.situation,
      action: row.action,
      outcome: row.outcome,
      lesson: row.lesson,
      conditions: parseList(row.conditions_json),
      tags: parseList(row.tags_json),
      baseConfidence,
      confidence: computeConfidence(baseConfidence, successCount, failureCount),
      successCount,
      failureCount,
      hitCount: Number(row.hit_count ?? 0),
      lastHitAt: row.last_hit_at == null ? null : Number(row.last_hit_at),
      lifecycle: row.lifecycle as ExperienceLifecycle,
      reason: row.reason ?? null,
      projectId: row.project_id,
      visibility: row.visibility as ExperienceVisibility,
      sourceRefs: parseList(row.source_refs_json),
      eventTime: Number(row.event_time),
      ingestedAt: Number(row.ingested_at),
      externalId: row.external_id,
    };
  }

  #insert(input: {
    experienceId: string;
    domainId: string;
    supersedesId: number | null;
    situation: string;
    action: string;
    outcome: string;
    lesson: string;
    conditions: string[];
    tags: string[];
    baseConfidence: number;
    lifecycle: ExperienceLifecycle;
    reason: string | null;
    projectId: string | null;
    visibility: ExperienceVisibility;
    sourceRefs: string[];
    eventTime: number;
    externalId: string | null;
  }): ExperienceRow {
    const searchText = `${input.situation}\n${input.lesson}\n${input.tags.join(" ")}`;
    const ingestedAt = this.#now();
    this.#db.exec("BEGIN");
    try {
      const result = this.#db
        .prepare(
          `INSERT INTO experience_event
             (experience_id, supersedes_id, situation, action, outcome, lesson,
              conditions_json, tags_json, search_text, base_confidence, lifecycle, reason,
              project_id, visibility, source_refs_json, event_time, ingested_at, external_id,
              domain_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.experienceId,
          input.supersedesId,
          input.situation,
          input.action,
          input.outcome,
          input.lesson,
          JSON.stringify(input.conditions),
          JSON.stringify(input.tags),
          searchText,
          input.baseConfidence,
          input.lifecycle,
          input.reason,
          input.projectId,
          input.visibility,
          JSON.stringify(input.sourceRefs),
          input.eventTime,
          ingestedAt,
          input.externalId,
          input.domainId,
        );
      const eventId = Number(result.lastInsertRowid);
      this.#db
        .prepare("INSERT INTO experience_fts(rowid, search_text) VALUES (?, ?)")
        .run(eventId, searchText);
      this.#db.exec("COMMIT");
      return {
        id: eventId,
        experience_id: input.experienceId,
        domain_id: input.domainId,
        supersedes_id: input.supersedesId,
        situation: input.situation,
        action: input.action,
        outcome: input.outcome,
        lesson: input.lesson,
        conditions_json: JSON.stringify(input.conditions),
        tags_json: JSON.stringify(input.tags),
        search_text: searchText,
        base_confidence: input.baseConfidence,
        lifecycle: input.lifecycle,
        reason: input.reason,
        project_id: input.projectId,
        visibility: input.visibility,
        source_refs_json: JSON.stringify(input.sourceRefs),
        event_time: input.eventTime,
        ingested_at: ingestedAt,
        external_id: input.externalId,
        success_count: 0,
        failure_count: 0,
        hit_count: 0,
        last_hit_at: null,
        last_confidence_change_at: 0,
        promoted_at_hit_count: 0,
      };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #byExternalId(externalId: string): ExperienceRow | undefined {
    return this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE e.external_id = ?
         LIMIT 1`,
      )
      .get(externalId) as unknown as ExperienceRow | undefined;
  }

  #head(experienceId: string, domainId: string | null): ExperienceRow | undefined {
    const domainClause = domainId === null ? "" : "AND e.domain_id = ?";
    const params = domainId === null ? [experienceId] : [experienceId, domainId];
    return this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE e.experience_id = ? ${domainClause} AND ${experienceHeadClause("e")}
         ORDER BY e.id DESC LIMIT 1`,
      )
      .get(...params) as unknown as ExperienceRow | undefined;
  }

  #ensureHitColumns(): void {
    const columns = this.#db
      .prepare("PRAGMA table_info(experience_hit)")
      .all()
      .map((column) => String(column.name));
    const additions: [string, string][] = [
      ["last_confidence_change_at", "ALTER TABLE experience_hit ADD COLUMN last_confidence_change_at INTEGER"],
      ["promoted_at_hit_count", "ALTER TABLE experience_hit ADD COLUMN promoted_at_hit_count INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [name, sql] of additions) {
      if (!columns.includes(name)) this.#db.exec(sql);
    }
  }

  #recordHit(experienceId: string, at: number): void {
    this.#db
      .prepare(
        `INSERT INTO experience_hit(experience_id, hit_count, last_hit_at)
         VALUES (?, 1, ?)
         ON CONFLICT(experience_id) DO UPDATE SET
           hit_count = hit_count + 1,
           last_hit_at = excluded.last_hit_at`,
      )
      .run(experienceId, at);
  }

  #setBaseConfidence(
    row: ExperienceRow,
    baseConfidence: number,
    at: number,
    promotedAtHitCount: number,
  ): void {
    this.#db
      .prepare("UPDATE experience_event SET base_confidence = ? WHERE id = ?")
      .run(baseConfidence, row.id);
    this.#db
      .prepare(
        `INSERT INTO experience_hit(experience_id, hit_count, last_hit_at, last_confidence_change_at, promoted_at_hit_count)
         VALUES (?, 0, NULL, ?, ?)
         ON CONFLICT(experience_id) DO UPDATE SET
           last_confidence_change_at = excluded.last_confidence_change_at,
           promoted_at_hit_count = excluded.promoted_at_hit_count`,
      )
      .run(row.experience_id, at, promotedAtHitCount);
  }

  #rowById(id: number): ExperienceRow | undefined {
    return this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE e.id = ?`,
      )
      .get(id) as unknown as ExperienceRow | undefined;
  }

  #bySituation(
    situation: string,
    projectId: string | null,
    domainId: string,
  ): ExperienceRow | undefined {
    const key = normalizeSituation(situation);
    if (key === "") return undefined;
    const rows = this.#db
      .prepare(
        `SELECT e.*, ${COUNT_COLUMNS}, ${HIT_COLUMNS}
         FROM experience_event e
         WHERE e.lifecycle = 'active'
           AND e.project_id IS ?
           AND e.domain_id = ?
           AND ${experienceHeadClause("e")}
         ORDER BY e.id ASC`,
      )
      .all(projectId, domainId) as unknown as ExperienceRow[];
    return rows.find((row) => normalizeSituation(row.situation) === key);
  }

  #mergeDuplicate(row: ExperienceRow, draft: ExperienceDraft): ExperienceEvent {
    const sourceRefs = normalizeList([
      ...parseList(row.source_refs_json),
      ...(draft.sourceRefs ?? []),
    ]);
    const tags = normalizeList([...parseList(row.tags_json), ...(draft.tags ?? [])]);
    const conditions = normalizeList([
      ...parseList(row.conditions_json),
      ...(draft.conditions ?? []),
    ]);
    const eventTime = Math.max(Number(row.event_time), draft.eventTime ?? this.#now());
    this.#db
      .prepare(
        `UPDATE experience_event
         SET source_refs_json = ?, tags_json = ?, conditions_json = ?, event_time = ?
         WHERE id = ?`,
      )
      .run(
        JSON.stringify(sourceRefs),
        JSON.stringify(tags),
        JSON.stringify(conditions),
        eventTime,
        row.id,
      );
    return this.#view(this.#rowById(row.id) ?? row);
  }

  #counts(experienceId: string): { success: number; failure: number } {
    const row = this.#db
      .prepare(
        `SELECT
           SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS success,
           SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failure
         FROM experience_feedback WHERE experience_id = ?`,
      )
      .get(experienceId) as unknown as { success: number | null; failure: number | null };
    return { success: Number(row?.success ?? 0), failure: Number(row?.failure ?? 0) };
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }

  #experienceExistsInOtherDomain(experienceId: string, domainId: string): boolean {
    const row = this.#db
      .prepare(
        "SELECT 1 AS found FROM experience_event WHERE experience_id = ? AND domain_id <> ? LIMIT 1",
      )
      .get(experienceId, domainId) as unknown as { found: number } | undefined;
    return row !== undefined;
  }
}

const COUNT_COLUMNS = `
  (SELECT COUNT(*) FROM experience_feedback f WHERE f.experience_id = e.experience_id AND f.success = 1) AS success_count,
  (SELECT COUNT(*) FROM experience_feedback f WHERE f.experience_id = e.experience_id AND f.success = 0) AS failure_count
`;

const HIT_COLUMNS = `
  (SELECT h.hit_count FROM experience_hit h WHERE h.experience_id = e.experience_id) AS hit_count,
  (SELECT h.last_hit_at FROM experience_hit h WHERE h.experience_id = e.experience_id) AS last_hit_at,
  (SELECT h.last_confidence_change_at FROM experience_hit h WHERE h.experience_id = e.experience_id) AS last_confidence_change_at,
  (SELECT h.promoted_at_hit_count FROM experience_hit h WHERE h.experience_id = e.experience_id) AS promoted_at_hit_count
`;

function normalizeList(values: readonly string[] | undefined): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeReason(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function parseList(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function normalizeSituation(situation: string): string {
  return situation
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function matchesDomainVisibility(
  event: Pick<ExperienceEvent, "domainId" | "projectId" | "visibility">,
  query: { readonly projectId?: string | null },
  selection: { readonly domainId: string | null; readonly allDomains: boolean },
  defaultDomainId: string,
): boolean {
  if (selection.allDomains) return isProjectVisible(event, query.projectId ?? null);
  return isVisible(event, query.projectId ?? null, selection.domainId ?? defaultDomainId);
}
