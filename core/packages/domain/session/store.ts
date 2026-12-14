/**
 * The session log: what a conversation looked like, portable enough to continue elsewhere.
 *
 * The cloud is the authority for this log (one assistant identity, one history), and the entry
 * machine is only the place the conversation happens right now. That is why a turn is stored as
 * **data plus the execution context it ran in**: without the context, "continue this conversation
 * on another machine" is a lie — the next machine would not know which machine was doing the work,
 * which workspace directory it meant, or which tools were actually available.
 *
 * Two identifiers, for two different jobs:
 *
 *   - `turnId` — the producer's identity for the turn. Append is idempotent on
 *     `(sessionId, turnId)`, so a client that lost the response can resend it and get
 *     `duplicates` back instead of a second copy.
 *   - `cursor` — the cloud's own monotonic position. Readers pull `cursor > since`, which is
 *     what lets another machine ask for "everything since the last thing I saw" without
 *     depending on anyone's local sequence numbering.
 *
 * `seq` is kept as *the producer's* sequence number. It is not an ordering key across machines:
 * two machines resuming the same conversation each have their own log and their own numbering.
 *
 * @module @astronexus/dsh-domain/session/store
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Who produced one turn. `tool` carries a call or its result, not a model utterance. */
export type TurnRole = "user" | "assistant" | "tool";

/**
 * Where a turn ran.
 *
 * Every field is optional because not every turn has one (a user message produced no execution),
 * and because an old client may not send them. What matters is that when they are present, they
 * are *the truth of that turn*: the machine, the workspace directory alias, the tools that were
 * effective, and the grants in force.
 */
export interface TurnContext {
  /** Machine that executed this turn, when a turn executed anything. */
  readonly device?: string;
  readonly workspaceId?: string;
  /** Alias, never an absolute path: the path is per machine and resolved on resume. */
  readonly workspaceAlias?: string;
  /** Tools that were effective for this turn, after machine ∩ workspace ∩ session. */
  readonly tools?: readonly string[];
  /** Grants in force, including paragraph grants and their obligations. */
  readonly grants?: readonly unknown[];
  readonly modelRoute?: { readonly provider: string; readonly model: string } | null;
}

/** One appendable turn. */
export interface SessionTurn {
  readonly sessionId: string;
  /** Producer-assigned stable id; the idempotency key. */
  readonly turnId: string;
  /** Producer's own sequence number, for reading the log in the order it was written. */
  readonly seq: number;
  readonly at: number;
  readonly role: TurnRole;
  readonly content: unknown;
  readonly context?: TurnContext | null;
}

/** Where a session stands. */
export interface SessionHead {
  readonly sessionId: string;
  readonly title: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Highest producer seq seen; informational, not a pull cursor. */
  readonly lastSeq: number;
  /** Highest cursor in this session; what a reader persists to pull incrementally. */
  readonly cursor: number;
}

/** What an append did. `duplicates` is not an error: it is how a retry reports itself. */
export interface AppendResult {
  readonly accepted: readonly string[];
  readonly duplicates: readonly string[];
  /** Cursor the client should persist after this append. */
  readonly cursor: number;
  readonly head: SessionHead;
}

/** One turn as read back from the log. */
export interface StoredTurn {
  readonly sessionId: string;
  readonly turnId: string;
  readonly cursor: number;
  readonly seq: number;
  readonly at: number;
  readonly role: TurnRole;
  readonly content: unknown;
  readonly context: TurnContext | null;
}

const TABLES = `
CREATE TABLE IF NOT EXISTS session_head (
  session_id TEXT PRIMARY KEY,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  cursor INTEGER NOT NULL DEFAULT 0
);

-- Append-only. A retried turn hits the unique key and is reported as a duplicate.
-- \`cursor\` is assigned by SQLite and never reused; it is the pull position.
CREATE TABLE IF NOT EXISTS session_turn (
  cursor INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  role TEXT NOT NULL,
  content_json TEXT NOT NULL,
  context_json TEXT,
  UNIQUE (session_id, turn_id)
);

`;

/**
 * Indexes are created after migration on purpose: an index over a column that an older table
 * shape does not have would fail at startup, before the migration had a chance to run.
 */
const INDEXES = `
CREATE INDEX IF NOT EXISTS session_turn_by_session ON session_turn(session_id, cursor);
`;

/**
 * Append-only session log in SQLite.
 *
 * It opens its own connection to the same file the task queue uses. SQLite in WAL mode allows
 * that, and the two stores touch disjoint tables; the single-writer rule is about *task* state,
 * which this store never writes.
 */
export class SqliteSessionStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(path: string, options: { readonly now?: () => number } = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec(TABLES);
    this.#migrate();
    this.#db.exec(INDEXES);
    this.#now = options.now ?? (() => Date.now());
  }

  /**
   * Append turns for one session, ignoring ones already stored.
   *
   * Idempotent by `(sessionId, turnId)` so a client that lost the response can simply resend.
   * The head's `lastSeq` moves only forward, which keeps it meaningful when two machines append
   * interleaved.
   * @param sessionId - which conversation.
   * @param turns - turns to store, in any order.
   * @param options.title - set once, on first append.
   * @returns what was stored, what was already there, and the new head.
   */
  append(
    sessionId: string,
    turns: readonly SessionTurn[],
    options: { readonly title?: string | null } = {},
  ): AppendResult {
    if (turns.length === 0) throw new Error("append needs at least one turn");
    const now = this.#now();
    const accepted: string[] = [];
    const duplicates: string[] = [];

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.#head(sessionId);
      const insert = this.#db.prepare(
        `INSERT OR IGNORE INTO session_turn (session_id, turn_id, seq, at, role, content_json, context_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      let maxSeq = existing?.lastSeq ?? 0;
      for (const turn of turns) {
        if (!Number.isSafeInteger(turn.seq) || turn.seq < 1) {
          throw new Error(`turn seq must be a positive integer, got ${String(turn.seq)}`);
        }
        if (turn.sessionId !== sessionId) {
          throw new Error(`turn belongs to ${turn.sessionId}, not ${sessionId}`);
        }
        const turnId = String(turn.turnId ?? "");
        if (turnId === "") throw new Error("turn needs a turnId");
        const result = insert.run(
          sessionId,
          turnId,
          turn.seq,
          Number(turn.at ?? now),
          String(turn.role),
          JSON.stringify(turn.content ?? null),
          turn.context === undefined || turn.context === null ? null : JSON.stringify(turn.context),
        );
        if (result.changes === 1) {
          accepted.push(turnId);
          maxSeq = Math.max(maxSeq, turn.seq);
        } else {
          duplicates.push(turnId);
        }
      }
      const title = existing?.title ?? options.title ?? null;
      const cursor = Number(this.#maxCursor(sessionId));
      this.#db
        .prepare(
          `INSERT INTO session_head (session_id, title, created_at, updated_at, last_seq, cursor)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             title = COALESCE(session_head.title, excluded.title),
             updated_at = excluded.updated_at,
             last_seq = MAX(session_head.last_seq, excluded.last_seq),
             cursor = MAX(session_head.cursor, excluded.cursor)`,
        )
        .run(sessionId, title, existing?.createdAt ?? now, now, maxSeq, cursor);
      this.#db.exec("COMMIT");
      return { accepted, duplicates, cursor, head: this.head(sessionId) as SessionHead };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** One session's head, or undefined when it has never been appended to. */
  head(sessionId: string): SessionHead | undefined {
    return this.#head(sessionId);
  }

  /** Sessions, most recently updated first. */
  list(limit = 50): readonly SessionHead[] {
    const rows = this.#db
      .prepare("SELECT * FROM session_head ORDER BY updated_at DESC LIMIT ?")
      .all(Math.max(1, Math.floor(limit))) as unknown as HeadRow[];
    return rows.map(toHead);
  }

  /**
   * Turns after a cursor, for the machine that just picked this conversation up.
   * @param sessionId - which conversation.
   * @param options.sinceCursor - return turns with a greater cursor; 0 (default) returns all.
   * @param options.limit - page size, default 500.
   * @returns the head and the page of turns.
   */
  pull(
    sessionId: string,
    options: { readonly sinceCursor?: number; readonly limit?: number } = {},
  ): { readonly head: SessionHead | undefined; readonly turns: readonly StoredTurn[] } {
    const since = Number(options.sinceCursor ?? 0);
    const limit = Math.max(1, Math.floor(options.limit ?? 500));
    const rows = this.#db
      .prepare(
        `SELECT * FROM session_turn WHERE session_id = ? AND cursor > ?
         ORDER BY cursor ASC LIMIT ?`,
      )
      .all(sessionId, Number.isFinite(since) ? since : 0, limit) as unknown as TurnRow[];
    return { head: this.#head(sessionId), turns: rows.map(toTurn) };
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  /**
   * Bring an older table shape up to date in place.
   *
   * The first version keyed turns by `(session_id, seq)` and had no cloud cursor. A cross-machine
   * conversation cannot be ordered by a per-machine seq, so the key became `(session_id, turn_id)`
   * and ordering moved to an auto-incrementing `cursor`. Existing rows are carried over with
   * `turnId = session:seq`, which is exactly what the old client fallback produces.
   */
  #migrate(): void {
    const turnColumns = this.#db.prepare("PRAGMA table_info(session_turn)").all() as unknown as { name: string }[];
    const turnNames = new Set(turnColumns.map((column) => column.name));
    if (turnNames.size > 0 && (!turnNames.has("turn_id") || !turnNames.has("cursor"))) {
      this.#db.exec("ALTER TABLE session_turn RENAME TO session_turn_legacy");
      this.#db.exec(TABLES);
      this.#db.exec(
        `INSERT OR IGNORE INTO session_turn (session_id, turn_id, seq, at, role, content_json, context_json)
         SELECT session_id, session_id || ':' || seq, seq, at, role, content_json, context_json
         FROM session_turn_legacy`,
      );
      this.#db.exec("DROP TABLE session_turn_legacy");
    }

    const headColumns = this.#db.prepare("PRAGMA table_info(session_head)").all() as unknown as { name: string }[];
    if (!headColumns.some((column) => column.name === "cursor")) {
      this.#db.exec("ALTER TABLE session_head ADD COLUMN cursor INTEGER NOT NULL DEFAULT 0");
    }
    // The head's cursor is a cache of the log's maximum; recompute it after any migration.
    this.#db.exec(
      `UPDATE session_head SET cursor = COALESCE(
         (SELECT MAX(cursor) FROM session_turn WHERE session_turn.session_id = session_head.session_id), 0)`,
    );
  }

  #maxCursor(sessionId: string): number {
    const row = this.#db
      .prepare("SELECT MAX(cursor) AS cursor FROM session_turn WHERE session_id = ?")
      .get(sessionId) as unknown as { cursor: number | null } | undefined;
    return Number(row?.cursor ?? 0);
  }

  #head(sessionId: string): SessionHead | undefined {
    const row = this.#db
      .prepare("SELECT * FROM session_head WHERE session_id = ?")
      .get(sessionId) as unknown as HeadRow | undefined;
    return row === undefined ? undefined : toHead(row);
  }
}

interface HeadRow {
  session_id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  last_seq: number;
  cursor: number;
}

interface TurnRow {
  cursor: number;
  session_id: string;
  turn_id: string;
  seq: number;
  at: number;
  role: string;
  content_json: string;
  context_json: string | null;
}

function toHead(row: HeadRow): SessionHead {
  return {
    sessionId: row.session_id,
    title: row.title,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastSeq: Number(row.last_seq),
    cursor: Number(row.cursor),
  };
}

function toTurn(row: TurnRow): StoredTurn {
  return {
    sessionId: row.session_id,
    turnId: row.turn_id,
    cursor: Number(row.cursor),
    seq: Number(row.seq),
    at: Number(row.at),
    role: row.role as TurnRole,
    content: JSON.parse(row.content_json) as unknown,
    context: row.context_json === null ? null : (JSON.parse(row.context_json) as TurnContext),
  };
}
