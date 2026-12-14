/**
 * The session log: what a conversation looked like, portable enough to continue elsewhere.
 *
 * The cloud is the authority for this log (one assistant identity, one history), and the entry
 * machine is only the place the conversation happens right now. That is why a turn is stored as
 * **data plus the execution context it ran in**: without the context, "continue this conversation
 * on another machine" is a lie — the next machine would not know which machine was doing the work,
 * which workspace directory it meant, or which tools were actually available.
 *
 * Append-only and keyed by `(sessionId, seq)`: a client retries after a dropped connection, and
 * the retry must not duplicate a turn. The sequence number is the client's, not ours, because the
 * client is the only one that knows the order in which it produced them.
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
  /** Client-assigned, monotonic within the session, starting at 1. */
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
  readonly lastSeq: number;
}

/** What an append did. `duplicates` is not an error: it is how a retry reports itself. */
export interface AppendResult {
  readonly accepted: readonly number[];
  readonly duplicates: readonly number[];
  readonly head: SessionHead;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_head (
  session_id TEXT PRIMARY KEY,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0
);

-- Append-only. A retried turn hits the primary key and is reported as a duplicate.
CREATE TABLE IF NOT EXISTS session_turn (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  role TEXT NOT NULL,
  content_json TEXT NOT NULL,
  context_json TEXT,
  PRIMARY KEY (session_id, seq)
);

CREATE INDEX IF NOT EXISTS session_turn_recent ON session_turn(session_id, seq DESC);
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
    this.#db.exec(SCHEMA);
    this.#now = options.now ?? (() => Date.now());
  }

  /**
   * Append turns for one session, ignoring ones already stored.
   *
   * Idempotent by `(sessionId, seq)` so a client that lost the response can simply resend. The
   * head's `lastSeq` moves only forward, which keeps the pull cursor meaningful when two
   * machines append out of order.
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
    const accepted: number[] = [];
    const duplicates: number[] = [];

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.#head(sessionId);
      const insert = this.#db.prepare(
        `INSERT OR IGNORE INTO session_turn (session_id, seq, at, role, content_json, context_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      let maxSeq = existing?.lastSeq ?? 0;
      for (const turn of turns) {
        if (!Number.isSafeInteger(turn.seq) || turn.seq < 1) {
          throw new Error(`turn seq must be a positive integer, got ${String(turn.seq)}`);
        }
        if (turn.sessionId !== sessionId) {
          throw new Error(`turn belongs to ${turn.sessionId}, not ${sessionId}`);
        }
        const result = insert.run(
          sessionId,
          turn.seq,
          Number(turn.at ?? now),
          String(turn.role),
          JSON.stringify(turn.content ?? null),
          turn.context === undefined || turn.context === null ? null : JSON.stringify(turn.context),
        );
        if (result.changes === 1) {
          accepted.push(turn.seq);
          maxSeq = Math.max(maxSeq, turn.seq);
        } else {
          duplicates.push(turn.seq);
        }
      }
      const title = existing?.title ?? options.title ?? null;
      this.#db
        .prepare(
          `INSERT INTO session_head (session_id, title, created_at, updated_at, last_seq)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             title = COALESCE(session_head.title, excluded.title),
             updated_at = excluded.updated_at,
             last_seq = MAX(session_head.last_seq, excluded.last_seq)`,
        )
        .run(sessionId, title, existing?.createdAt ?? now, now, maxSeq);
      this.#db.exec("COMMIT");
      return { accepted, duplicates, head: this.head(sessionId) as SessionHead };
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
   * @param options.sinceSeq - return turns with a greater seq; 0 (default) returns all.
   * @param options.limit - page size, default 500.
   * @returns the head and the page of turns.
   */
  pull(
    sessionId: string,
    options: { readonly sinceSeq?: number; readonly limit?: number } = {},
  ): { readonly head: SessionHead | undefined; readonly turns: readonly StoredTurn[] } {
    const since = Number(options.sinceSeq ?? 0);
    const limit = Math.max(1, Math.floor(options.limit ?? 500));
    const rows = this.#db
      .prepare(
        "SELECT * FROM session_turn WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      )
      .all(sessionId, Number.isFinite(since) ? since : 0, limit) as unknown as TurnRow[];
    return { head: this.#head(sessionId), turns: rows.map(toTurn) };
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  #head(sessionId: string): SessionHead | undefined {
    const row = this.#db
      .prepare("SELECT * FROM session_head WHERE session_id = ?")
      .get(sessionId) as unknown as HeadRow | undefined;
    return row === undefined ? undefined : toHead(row);
  }
}

/** One turn as read back from the log. */
export interface StoredTurn {
  readonly sessionId: string;
  readonly seq: number;
  readonly at: number;
  readonly role: TurnRole;
  readonly content: unknown;
  readonly context: TurnContext | null;
}

interface HeadRow {
  session_id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  last_seq: number;
}

interface TurnRow {
  session_id: string;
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
  };
}

function toTurn(row: TurnRow): StoredTurn {
  return {
    sessionId: row.session_id,
    seq: Number(row.seq),
    at: Number(row.at),
    role: row.role as TurnRole,
    content: JSON.parse(row.content_json) as unknown,
    context: row.context_json === null ? null : (JSON.parse(row.context_json) as TurnContext),
  };
}
