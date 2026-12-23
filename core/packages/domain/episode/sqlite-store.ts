import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  Episode,
  EpisodeInput,
  EpisodeMessage,
  EpisodeScope,
  EpisodeSource,
  EpisodeStore,
} from "./contracts.ts";
import {
  DEFAULT_EPISODE_VISIBILITY,
  normalizeEpisodeProjectId,
  normalizeEpisodeSource,
  normalizeEpisodeVisibility,
} from "./contracts.ts";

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
  external_id TEXT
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
}

export interface SqliteEpisodeStoreOptions {
  readonly now?: () => number;
}

export class SqliteEpisodeStore implements EpisodeStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(path: string, options: SqliteEpisodeStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec(EPISODE_SCHEMA_SQL);
    this.#ensureColumns();
    this.#now = options.now ?? (() => Date.now());
  }

  async record(input: EpisodeInput): Promise<Episode> {
    const externalId = `${input.sessionId}:${input.turn}`;
    const existing = this.#db
      .prepare("SELECT * FROM episode WHERE external_id = ? LIMIT 1")
      .get(externalId) as unknown as EpisodeRow | undefined;
    if (existing) return toEpisode(existing);

    const result = this.#db
      .prepare(
        `INSERT INTO episode
           (session_id, turn, transcript_json, started_at, ended_at, reflected_at, attempts, source, project_id, visibility, external_id)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)`,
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
      );
    const row = this.#db
      .prepare("SELECT * FROM episode WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as unknown as EpisodeRow;
    return toEpisode(row);
  }

  async recentUnreflected(
    limit = 20,
    maxAttempts = 5,
    scope?: EpisodeScope,
  ): Promise<readonly Episode[]> {
    // Mirrors domain/scope.ts isVisible(): global, unscoped, or same-project rows are readable.
    const scopeClause =
      scope === undefined
        ? ""
        : "AND (visibility = 'global' OR project_id IS NULL OR project_id = ?)";
    const parameters: (number | string | null)[] = [maxAttempts];
    if (scope !== undefined) parameters.push(normalizeEpisodeProjectId(scope.projectId));
    parameters.push(limit);
    const rows = this.#db
      .prepare(
        `SELECT * FROM episode
         WHERE reflected_at IS NULL AND attempts < ?
         ${scopeClause}
         ORDER BY id ASC
         LIMIT ?`,
      )
      .all(...parameters) as unknown as EpisodeRow[];
    return rows.map(toEpisode);
  }

  async markReflected(episodeIds: readonly number[]): Promise<void> {
    const statement = this.#db.prepare("UPDATE episode SET reflected_at = ? WHERE id = ?");
    const at = this.#now();
    for (const episodeId of episodeIds) statement.run(at, episodeId);
  }

  async markAttempt(episodeIds: readonly number[]): Promise<void> {
    const statement = this.#db.prepare("UPDATE episode SET attempts = attempts + 1 WHERE id = ?");
    for (const episodeId of episodeIds) statement.run(episodeId);
  }

  async countAbandoned(maxAttempts = 5): Promise<number> {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS n FROM episode WHERE reflected_at IS NULL AND attempts >= ?")
      .get(maxAttempts) as unknown as { n: number };
    return Number(row.n);
  }

  async pruneReflected(olderThanMs: number, now = this.#now()): Promise<number> {
    if (!(olderThanMs > 0)) return 0;
    const cutoff = now - olderThanMs;
    const result = this.#db
      .prepare("DELETE FROM episode WHERE reflected_at IS NOT NULL AND reflected_at < ?")
      .run(cutoff);
    return Number(result.changes);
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
  }
}

function toEpisode(row: EpisodeRow): Episode {
  return {
    episodeId: Number(row.id),
    sessionId: row.session_id,
    turn: Number(row.turn),
    transcript: parseTranscript(row.transcript_json),
    source: normalizeEpisodeSource(row.source),
    projectId: normalizeEpisodeProjectId(row.project_id),
    visibility: normalizeEpisodeVisibility(row.visibility),
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    reflectedAt: row.reflected_at === null ? null : Number(row.reflected_at),
    attempts: Number(row.attempts ?? 0),
  };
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
