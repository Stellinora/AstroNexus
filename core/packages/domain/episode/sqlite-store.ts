import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  Episode,
  EpisodeForgetOptions,
  EpisodeForgetResult,
  EpisodeInput,
  EpisodeListPage,
  EpisodeListQuery,
  EpisodeMessage,
  EpisodeScope,
  EpisodeSource,
  EpisodeStore,
  EpisodeToolOutcome,
} from "./contracts.ts";
import {
  DEFAULT_EPISODE_VISIBILITY,
  normalizeEpisodeProjectId,
  normalizeEpisodeSource,
  normalizeEpisodeVisibility,
} from "./contracts.ts";
import { DEFAULT_DOMAIN_ID, normalizeDomainId, resolveDomainQuery } from "../scope.ts";
import type { DomainQuery } from "../scope.ts";
import { ensureDomainColumn } from "../identity/schema.ts";

const EPISODE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS episode (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  transcript_json TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  reflected_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'unknown',
  project_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'project',
  external_id TEXT,
  end_reason TEXT,
  tool_outcomes_json TEXT NOT NULL DEFAULT '[]',
  forgotten_at INTEGER,
  forgotten_reason TEXT,
  domain_id TEXT NOT NULL DEFAULT 'default'
);

CREATE UNIQUE INDEX IF NOT EXISTS episode_external
  ON episode(external_id) WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS episode_unreflected
  ON episode(reflected_at, id);
`;

interface EpisodeRow {
  id: number;
  session_id: string;
  turn: number;
  transcript_json: string;
  started_at: number;
  ended_at: number;
  reflected_at: number | null;
  attempts: number;
  source: string | null;
  project_id: string | null;
  visibility: string | null;
  end_reason: string | null;
  tool_outcomes_json: string | null;
  forgotten_at: number | null;
  forgotten_reason: string | null;
  domain_id: string;
}

export interface SqliteEpisodeStoreOptions {
  readonly now?: () => number;
  /** Domain used for omitted domain ids and the one-time legacy backfill. */
  readonly defaultDomainId?: string;
}

export class SqliteEpisodeStore implements EpisodeStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #defaultDomainId: string;

  constructor(path: string, options: SqliteEpisodeStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
    this.#db.exec(EPISODE_SCHEMA_SQL);
    this.#ensureColumns();
    this.#db.exec("CREATE INDEX IF NOT EXISTS episode_forgotten ON episode(forgotten_at)");
    this.#db.exec("CREATE INDEX IF NOT EXISTS episode_domain ON episode(domain_id, id)");
    this.#now = options.now ?? (() => Date.now());
  }

  async record(input: EpisodeInput): Promise<Episode> {
    const domainId = this.#domainFor(input.domainId);
    const externalId = `${input.sessionId}:${input.turn}`;
    const existing = this.#db
      .prepare("SELECT * FROM episode WHERE external_id = ? LIMIT 1")
      .get(externalId) as unknown as EpisodeRow | undefined;
    if (existing) {
      if ((existing.domain_id ?? DEFAULT_DOMAIN_ID) !== domainId) {
        throw new Error(`externalId belongs to another domain: ${externalId}`);
      }
      return toEpisode(existing);
    }

    const result = this.#db
      .prepare(
        `INSERT INTO episode
           (session_id, turn, transcript_json, started_at, ended_at, reflected_at, attempts, source, project_id, visibility, external_id, end_reason, tool_outcomes_json, domain_id)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sessionId,
        input.turn,
        JSON.stringify(input.transcript),
        input.startedAt,
        input.endedAt,
        normalizeEpisodeSource(input.source),
        normalizeEpisodeProjectId(input.projectId),
        normalizeEpisodeVisibility(input.visibility),
        externalId,
        normalizeEndReason(input.endReason),
        JSON.stringify(normalizeToolOutcomes(input.toolOutcomes)),
        domainId,
      );
    const row = this.#db
      .prepare("SELECT * FROM episode WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as unknown as EpisodeRow;
    return toEpisode(row);
  }

  async get(episodeId: number, options?: DomainQuery): Promise<Episode | undefined> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const row = this.#db
      .prepare("SELECT * FROM episode WHERE id = ?")
      .get(episodeId) as unknown as EpisodeRow | undefined;
    if (
      row !== undefined &&
      selection.domainId !== null &&
      (row.domain_id ?? DEFAULT_DOMAIN_ID) !== selection.domainId
    ) {
      return undefined;
    }
    return row === undefined ? undefined : toEpisode(row);
  }

  async recentUnreflected(
    limit = 20,
    maxAttempts = 5,
    scope?: EpisodeScope,
  ): Promise<readonly Episode[]> {
    const selection = resolveDomainQuery(scope, this.#defaultDomainId);
    // Mirrors domain/scope.ts isVisible(): global, unscoped, or same-project rows are readable.
    const conditions = ["reflected_at IS NULL", "attempts < ?", "forgotten_at IS NULL"];
    const parameters: (number | string | null)[] = [maxAttempts];
    if (selection.domainId !== null) {
      conditions.push("domain_id = ?");
      parameters.push(selection.domainId);
    }
    // A domain-only scope must not narrow project visibility: omitting `projectId` is the legacy
    // project-agnostic read, while an explicit `null` keeps the unscoped/global-only filter.
    if (scope !== undefined && scope.projectId !== undefined) {
      conditions.push("(visibility = 'global' OR project_id IS NULL OR project_id = ?)");
      parameters.push(normalizeEpisodeProjectId(scope.projectId));
    }
    parameters.push(limit);
    const rows = this.#db
      .prepare(
        `SELECT * FROM episode
         WHERE ${conditions.join(" AND ")}
         ORDER BY id ASC
         LIMIT ?`,
      )
      .all(...parameters) as unknown as EpisodeRow[];
    return rows.map(toEpisode);
  }

  async markReflected(
    episodeIds: readonly number[],
    options?: DomainQuery,
  ): Promise<void> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const domainClause = selection.domainId === null ? "" : "AND domain_id = ?";
    const statement = this.#db.prepare(
      `UPDATE episode SET reflected_at = ? WHERE id = ? AND forgotten_at IS NULL ${domainClause}`,
    );
    const at = this.#now();
    for (const episodeId of episodeIds) {
      if (selection.domainId === null) statement.run(at, episodeId);
      else statement.run(at, episodeId, selection.domainId);
    }
  }

  async markAttempt(
    episodeIds: readonly number[],
    options?: DomainQuery,
  ): Promise<void> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const domainClause = selection.domainId === null ? "" : "AND domain_id = ?";
    const statement = this.#db.prepare(
      `UPDATE episode SET attempts = attempts + 1 WHERE id = ? AND forgotten_at IS NULL ${domainClause}`,
    );
    for (const episodeId of episodeIds) {
      if (selection.domainId === null) statement.run(episodeId);
      else statement.run(episodeId, selection.domainId);
    }
  }

  async countAbandoned(maxAttempts = 5, options?: DomainQuery): Promise<number> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const conditions = [
      "reflected_at IS NULL",
      "forgotten_at IS NULL",
      "attempts >= ?",
    ];
    const params: (number | string)[] = [maxAttempts];
    if (selection.domainId !== null) {
      conditions.push("domain_id = ?");
      params.push(selection.domainId);
    }
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM episode WHERE ${conditions.join(" AND ")}`)
      .get(...params) as unknown as { n: number };
    return Number(row.n);
  }

  async list(query: EpisodeListQuery = {}): Promise<EpisodeListPage> {
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
    if (
      query.beforeId !== undefined &&
      (!Number.isSafeInteger(query.beforeId) || query.beforeId < 1)
    ) {
      throw new RangeError("beforeId must be a positive integer");
    }
    const conditions: string[] = [];
    const parameters: (string | number)[] = [];
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    if (selection.domainId !== null) {
      conditions.push("domain_id = ?");
      parameters.push(selection.domainId);
    }
    if (query.projectId !== undefined && query.projectId !== null) {
      conditions.push("project_id = ?");
      parameters.push(query.projectId);
    }
    if (query.includeForgotten !== true) conditions.push("forgotten_at IS NULL");
    if (query.beforeId !== undefined) {
      conditions.push("id < ?");
      parameters.push(query.beforeId);
    }
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = this.#db
      .prepare(`SELECT * FROM episode ${where} ORDER BY id DESC LIMIT ?`)
      .all(...parameters, limit + 1) as unknown as EpisodeRow[];
    const hasMore = rows.length > limit;
    const episodes = (hasMore ? rows.slice(0, limit) : rows).map(toEpisode);
    const last = episodes[episodes.length - 1];
    return {
      episodes,
      nextBeforeId: hasMore && last !== undefined ? last.episodeId : null,
    };
  }

  async forget(
    episodeId: number,
    options: EpisodeForgetOptions = {},
  ): Promise<EpisodeForgetResult> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const current = this.#db
      .prepare("SELECT * FROM episode WHERE id = ?")
      .get(episodeId) as unknown as EpisodeRow | undefined;
    if (current === undefined) throw new Error(`episode not found: ${episodeId}`);
    if (
      selection.domainId !== null &&
      (current.domain_id ?? DEFAULT_DOMAIN_ID) !== selection.domainId
    ) {
      throw new Error(`episode not found: ${episodeId}`);
    }
    if (current.forgotten_at !== null) {
      return { episode: toEpisode(current), alreadyForgotten: true };
    }
    const result = this.#db
      .prepare(
        `UPDATE episode
         SET forgotten_at = ?, forgotten_reason = ?, transcript_json = '[]',
             tool_outcomes_json = '[]', end_reason = NULL
         WHERE id = ? AND forgotten_at IS NULL`,
      )
      .run(this.#now(), normalizeForgetReason(options.reason), episodeId);
    const row = this.#db
      .prepare("SELECT * FROM episode WHERE id = ?")
      .get(episodeId) as unknown as EpisodeRow | undefined;
    if (row === undefined) throw new Error(`episode not found: ${episodeId}`);
    return { episode: toEpisode(row), alreadyForgotten: Number(result.changes) === 0 };
  }

  async unforgottenIds(
    episodeIds: readonly number[],
    options?: DomainQuery,
  ): Promise<readonly number[]> {
    if (episodeIds.length === 0) return [];
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const placeholders = episodeIds.map(() => "?").join(", ");
    const domainClause = selection.domainId === null ? "" : "AND domain_id = ?";
    const params: (number | string)[] = [...episodeIds];
    if (selection.domainId !== null) params.push(selection.domainId);
    const rows = this.#db
      .prepare(
        `SELECT id FROM episode WHERE id IN (${placeholders}) AND forgotten_at IS NULL ${domainClause}`,
      )
      .all(...params) as unknown as { id: number }[];
    const active = new Set(rows.map((row) => Number(row.id)));
    return episodeIds.filter((episodeId) => active.has(episodeId));
  }

  async pruneReflected(
    olderThanMs: number,
    now = this.#now(),
    options?: DomainQuery,
  ): Promise<number> {
    if (!(olderThanMs > 0)) return 0;
    const cutoff = now - olderThanMs;
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const domainClause = selection.domainId === null ? "" : "AND domain_id = ?";
    const params: (number | string)[] = [cutoff];
    if (selection.domainId !== null) params.push(selection.domainId);
    const result = this.#db
      .prepare(
        `DELETE FROM episode WHERE reflected_at IS NOT NULL AND forgotten_at IS NULL AND reflected_at < ? ${domainClause}`,
      )
      .run(...params);
    return Number(result.changes);
  }

  async *exportJsonl(query?: {
    readonly projectId?: string | null;
    readonly includeForgotten?: boolean;
  } & DomainQuery): AsyncIterable<string> {
    const projectId = query?.projectId;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const conditions: string[] = [];
    const parameters: (string | number)[] = [];
    if (selection.domainId !== null) {
      conditions.push("domain_id = ?");
      parameters.push(selection.domainId);
    }
    if (projectId !== undefined && projectId !== null) {
      conditions.push("project_id = ?");
      parameters.push(projectId);
    }
    if (query?.includeForgotten !== true) conditions.push("forgotten_at IS NULL");
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    const rows = this.#db
      .prepare(`SELECT * FROM episode ${where} ORDER BY id ASC`)
      .all(...parameters) as unknown as EpisodeRow[];
    for (const row of rows) yield `${JSON.stringify(toEpisode(row))}\n`;
  }

  async close(): Promise<void> {
    this.#db.close();
  }

  #ensureColumns(): void {
    const columns = this.#db
      .prepare("PRAGMA table_info(episode)")
      .all()
      .map((row) => String(row.name));
    if (!columns.includes("attempts")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
    }
    // Legacy rows predate provenance: they are `unknown`, never assumed to be human.
    if (!columns.includes("source")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN source TEXT NOT NULL DEFAULT 'unknown'");
    }
    // Legacy rows predate scope: unscoped (NULL) with default `project`, visible to every reader.
    if (!columns.includes("project_id")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN project_id TEXT");
    }
    if (!columns.includes("visibility")) {
      this.#db.exec(
        `ALTER TABLE episode ADD COLUMN visibility TEXT NOT NULL DEFAULT '${DEFAULT_EPISODE_VISIBILITY}'`,
      );
    }
    // Legacy rows predate turn-end reasons and mechanical tool outcomes.
    if (!columns.includes("end_reason")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN end_reason TEXT");
    }
    if (!columns.includes("tool_outcomes_json")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN tool_outcomes_json TEXT NOT NULL DEFAULT '[]'");
    }
    // Legacy rows predate owner forget: they are active episodes with no tombstone.
    if (!columns.includes("forgotten_at")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN forgotten_at INTEGER");
    }
    if (!columns.includes("forgotten_reason")) {
      this.#db.exec("ALTER TABLE episode ADD COLUMN forgotten_reason TEXT");
    }
    ensureDomainColumn(this.#db, "episode", this.#defaultDomainId);
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }
}

function toEpisode(row: EpisodeRow): Episode {
  return {
    episodeId: Number(row.id),
    sessionId: row.session_id,
    turn: Number(row.turn),
    domainId: row.domain_id ?? DEFAULT_DOMAIN_ID,
    transcript: parseTranscript(row.transcript_json),
    source: normalizeEpisodeSource(row.source),
    projectId: normalizeEpisodeProjectId(row.project_id),
    visibility: normalizeEpisodeVisibility(row.visibility),
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    reflectedAt: row.reflected_at === null ? null : Number(row.reflected_at),
    attempts: Number(row.attempts ?? 0),
    lifecycle: row.forgotten_at === null ? "active" : "soft_deleted",
    forgottenAt: row.forgotten_at === null ? null : Number(row.forgotten_at),
    forgottenReason: row.forgotten_reason ?? null,
    endReason: normalizeEndReason(row.end_reason),
    toolOutcomes: parseToolOutcomes(row.tool_outcomes_json),
  };
}

function normalizeEndReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text === "" ? null : text.slice(0, 500);
}

function normalizeForgetReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text === "" ? null : text.slice(0, 500);
}

function normalizeToolOutcomes(value: unknown): EpisodeToolOutcome[] {
  if (!Array.isArray(value)) return [];
  const outcomes: EpisodeToolOutcome[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.tool !== "string" || item.tool === "") continue;
    if (typeof item.ok !== "boolean") continue;
    const outcome: { tool: string; ok: boolean; error?: string; code?: string; exitCode?: number } = {
      tool: item.tool,
      ok: item.ok,
    };
    if (typeof item.error === "string" && item.error !== "") outcome.error = item.error.slice(0, 500);
    if (typeof item.code === "string" && item.code !== "") outcome.code = item.code.slice(0, 100);
    if (typeof item.exitCode === "number" && Number.isFinite(item.exitCode)) {
      outcome.exitCode = item.exitCode;
    }
    outcomes.push(outcome);
  }
  return outcomes;
}

function parseToolOutcomes(json: string | null): EpisodeToolOutcome[] {
  if (typeof json !== "string" || json === "") return [];
  try {
    return normalizeToolOutcomes(JSON.parse(json));
  } catch {
    return [];
  }
}

function parseTranscript(json: string): EpisodeMessage[] {
  try {
    const value = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item) =>
          item &&
          typeof item === "object" &&
          (item.role === "user" || item.role === "assistant") &&
          typeof item.text === "string" &&
          typeof item.seq === "number",
      )
      .map((item) => {
        const message: EpisodeMessage = { role: item.role, text: item.text, seq: item.seq };
        return item.source === undefined || item.source === null
          ? message
          : { ...message, source: normalizeEpisodeSource(item.source) as EpisodeSource };
      });
  } catch {
    return [];
  }
}
