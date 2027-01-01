import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  AgentCapability,
  AgentId,
  ClaimRequest,
  Lease,
  Task,
  TaskEnvelope,
  TaskEvent,
  TaskEventKind,
  TaskListQuery,
  TaskLogEntry,
  TaskLogKind,
  TaskOrigin,
  TaskOutcome,
  TaskState,
  TaskStore,
  TaskSubmit,
} from "./contracts.ts";
import type { TaskScopedGrant, WorkspaceRootTarget } from "./workspace-target.ts";
import { DEFAULT_DOMAIN_ID, normalizeDomainId, resolveDomainQuery } from "../scope.ts";
import { ensureDomainColumn } from "../identity/schema.ts";

const TASK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS task (
  task_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  project_id TEXT,
  workspace_id TEXT,
  domain_id TEXT NOT NULL DEFAULT 'default',
  objective TEXT NOT NULL,
  requires_json TEXT NOT NULL DEFAULT '[]',
  -- Cloud session that delegated the task; NULL for tasks created before the column existed.
  origin_session_id TEXT,
  -- Absolute directory on the executor; NULL keeps the executor's own default.
  cwd TEXT,
  -- Workspace target metadata for attribution; never a device permission decision.
  workspace_target_json TEXT,
  task_grant_json TEXT,
  -- Requested model/provider for the target; NULL means the target's own default.
  model TEXT,
  provider TEXT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  dedupe_key TEXT,
  origin TEXT NOT NULL DEFAULT 'agent',
  deadline_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  outcome_json TEXT
);

-- At most one active task per (agent, dedupe key); replays must return the existing task.
CREATE UNIQUE INDEX IF NOT EXISTS task_dedupe
  ON task(agent_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND state IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS task_claimable
  ON task(agent_id, state, created_at);

CREATE TABLE IF NOT EXISTS task_lease (
  lease_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER
);

-- Exactly one live lease per task: this is what makes a report authoritative.
CREATE UNIQUE INDEX IF NOT EXISTS task_lease_live
  ON task_lease(task_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS task_event (
  task_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  lease_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (task_id, seq)
);

CREATE TABLE IF NOT EXISTS task_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS task_log_task ON task_log(task_id, id);
`;

/**
 * Columns added after the first deployed database. `CREATE TABLE IF NOT EXISTS` says nothing
 * about a table that already exists, so an old file would silently keep the old shape and every
 * insert would fail on the unknown column. SQLite can add a column with a default in place, so
 * the migration is a guarded ALTER rather than a table rewrite.
 */
const TASK_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "workspace_id", sql: "ALTER TABLE task ADD COLUMN workspace_id TEXT" },
  { name: "origin_session_id", sql: "ALTER TABLE task ADD COLUMN origin_session_id TEXT" },
  { name: "cwd", sql: "ALTER TABLE task ADD COLUMN cwd TEXT" },
  { name: "workspace_target_json", sql: "ALTER TABLE task ADD COLUMN workspace_target_json TEXT" },
  { name: "task_grant_json", sql: "ALTER TABLE task ADD COLUMN task_grant_json TEXT" },
  { name: "model", sql: "ALTER TABLE task ADD COLUMN model TEXT" },
  { name: "provider", sql: "ALTER TABLE task ADD COLUMN provider TEXT" },
];

interface TaskRow {
  task_id: string;
  agent_id: string;
  project_id: string | null;
  workspace_id: string | null;
  domain_id: string;
  objective: string;
  requires_json: string;
  origin_session_id: string | null;
  cwd: string | null;
  workspace_target_json: string | null;
  task_grant_json: string | null;
  model: string | null;
  provider: string | null;
  state: string;
  attempts: number;
  max_attempts: number;
  dedupe_key: string | null;
  origin: string;
  deadline_at: number | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  ended_at: number | null;
  outcome_json: string | null;
}

interface LeaseRow {
  lease_id: string;
  task_id: string;
  agent_id: string;
  attempt: number;
  acquired_at: number;
  expires_at: number;
  released_at: number | null;
}

interface EventRow {
  task_id: string;
  seq: number;
  lease_id: string;
  at: number;
  kind: string;
  payload_json: string;
}

interface LogRow {
  task_id: string;
  lease_id: string;
  at: number;
  kind: string;
  text: string;
}

export interface SqliteTaskStoreOptions {
  readonly now?: () => number;
  /** Default lease lifetime when a claim does not override it. */
  readonly leaseTtlMs?: number;
  /** Domain used for omitted domain ids and the one-time legacy backfill. */
  readonly defaultDomainId?: string;
}

/**
 * SQLite task store: the single writer of task state.
 *
 * Transactions use `BEGIN IMMEDIATE` because every write path here races another writer —
 * the reaper and the device pull all touch the same rows.
 */
export class SqliteTaskStore implements TaskStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #leaseTtlMs: number;
  readonly #defaultDomainId: string;

  constructor(path: string, options: SqliteTaskStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
    this.#db.exec(TASK_SCHEMA_SQL);
    this.#migrate();
    this.#now = options.now ?? (() => Date.now());
    this.#leaseTtlMs = options.leaseTtlMs ?? 5 * 60 * 1000;
  }

  /** Bring a database created by an older image up to the current shape. Idempotent. */
  #migrate(): void {
    const columns = new Set(
      (this.#db.prepare("PRAGMA table_info(task)").all() as unknown as { name: string }[]).map(
        (column) => column.name,
      ),
    );
    for (const column of TASK_ADDED_COLUMNS) {
      if (!columns.has(column.name)) this.#db.exec(column.sql);
    }
    ensureDomainColumn(this.#db, "task", this.#defaultDomainId);
    this.#db.exec(
      "CREATE INDEX IF NOT EXISTS task_domain ON task(domain_id, created_at DESC)",
    );
  }

  async submit(input: TaskSubmit): Promise<Task> {
    const agentId = input.agentId;
    if (!agentId) {
      throw new Error("submit requires an assigned agentId; routing belongs to the registry");
    }
    const now = this.#now();
    const domainId = this.#domainFor(input.domainId);
    const dedupeKey = input.dedupeKey ?? null;
    const origin = normalizeOrigin(input.origin);
    const model = normalizeOptionalLabel(input.model, "model");
    const provider = normalizeOptionalLabel(input.provider, "provider");
    const workspaceId = normalizeOptionalWorkspaceId(input.workspaceId);

    return this.#transaction(() => {
      if (dedupeKey !== null) {
        const existing = this.#db
          .prepare(
            `SELECT * FROM task
             WHERE agent_id = ? AND dedupe_key = ? AND state IN ('pending', 'running')
             LIMIT 1`,
          )
          .get(agentId, dedupeKey) as unknown as TaskRow | undefined;
        if (existing) {
          if ((existing.domain_id ?? DEFAULT_DOMAIN_ID) !== domainId) {
            throw new Error(`dedupeKey belongs to another domain: ${dedupeKey}`);
          }
          if ((existing.workspace_id ?? null) !== workspaceId) {
            throw new Error(`dedupeKey belongs to another workspace: ${dedupeKey}`);
          }
          return toTask(existing);
        }
      }
      const row: TaskRow = {
        task_id: randomUUID(),
        agent_id: agentId,
        project_id: input.projectId ?? null,
        workspace_id: workspaceId,
        domain_id: domainId,
        objective: input.objective,
        requires_json: JSON.stringify(input.requires ?? []),
        origin_session_id: input.originSessionId ?? null,
        cwd: input.cwd ?? null,
        workspace_target_json:
          input.workspaceTarget === undefined ? null : JSON.stringify(input.workspaceTarget),
        task_grant_json: input.taskGrant === undefined ? null : JSON.stringify(input.taskGrant),
        model,
        provider,
        state: "pending",
        attempts: 0,
        max_attempts: input.maxAttempts ?? 3,
        dedupe_key: dedupeKey,
        origin,
        deadline_at: input.deadlineAt ?? null,
        created_at: now,
        updated_at: now,
        started_at: null,
        ended_at: null,
        outcome_json: null,
      };
      this.#db
        .prepare(
          `INSERT INTO task (task_id, agent_id, project_id, workspace_id, objective, requires_json,
                             origin_session_id, cwd, workspace_target_json, task_grant_json,
                             model, provider, state, attempts, max_attempts, dedupe_key, origin,
                             deadline_at, created_at, updated_at, started_at, ended_at,
                             outcome_json, domain_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.task_id,
          row.agent_id,
          row.project_id,
          row.workspace_id,
          row.objective,
          row.requires_json,
          row.origin_session_id,
          row.cwd,
          row.workspace_target_json,
          row.task_grant_json,
          row.model,
          row.provider,
          row.state,
          row.attempts,
          row.max_attempts,
          row.dedupe_key,
          row.origin,
          row.deadline_at,
          row.created_at,
          row.updated_at,
          row.started_at,
          row.ended_at,
          row.outcome_json,
          row.domain_id,
        );
      return toTask(row);
    });
  }

  async claim(request: ClaimRequest): Promise<readonly TaskEnvelope[]> {
    const capacity = Math.max(0, Math.floor(request.capacity));
    if (capacity === 0) return [];
    const ttl = request.leaseTtlMs > 0 ? request.leaseTtlMs : this.#leaseTtlMs;

    return this.#transaction(() => {
      const rows = this.#db
        .prepare(
          `SELECT * FROM task
           WHERE agent_id = ? AND state = 'pending'
             AND (deadline_at IS NULL OR deadline_at > ?)
           ORDER BY created_at ASC
           LIMIT ?`,
        )
        .all(request.agentId, request.now, capacity) as unknown as TaskRow[];

      const envelopes: TaskEnvelope[] = [];
      for (const row of rows) {
        const attempt = Number(row.attempts) + 1;
        const lease: LeaseRow = {
          lease_id: randomUUID(),
          task_id: row.task_id,
          agent_id: row.agent_id,
          attempt,
          acquired_at: request.now,
          expires_at: request.now + ttl,
          released_at: null,
        };
        this.#db
          .prepare(
            `UPDATE task SET state = 'running', attempts = ?, updated_at = ?,
                             started_at = COALESCE(started_at, ?)
             WHERE task_id = ?`,
          )
          .run(attempt, request.now, request.now, row.task_id);
        this.#db
          .prepare(
            `INSERT INTO task_lease (lease_id, task_id, agent_id, attempt, acquired_at, expires_at, released_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            lease.lease_id,
            lease.task_id,
            lease.agent_id,
            lease.attempt,
            lease.acquired_at,
            lease.expires_at,
          );
        envelopes.push({
          taskId: row.task_id,
          lease: toLease(lease),
          cwd: row.cwd,
          ...(row.workspace_target_json === null
            ? {}
            : { workspaceTarget: parseJsonObject<WorkspaceRootTarget>(row.workspace_target_json) }),
          ...(row.task_grant_json === null
            ? {}
            : { taskGrant: parseJsonObject<TaskScopedGrant>(row.task_grant_json) }),
          ...(row.model === null ? {} : { model: row.model }),
          ...(row.provider === null ? {} : { provider: row.provider }),
          objective: row.objective,
          requires: parseList(row.requires_json),
          projectId: row.project_id,
          workspaceId: row.workspace_id ?? null,
          deadlineAt: row.deadline_at,
          attempt,
        });
      }
      return envelopes;
    });
  }

  async heartbeat(leaseId: string, now: number): Promise<Lease> {
    return this.#transaction(() => {
      const lease = this.#liveLease(leaseId);
      if (!lease) throw new Error(`lease is not live: ${leaseId}`);
      // Extend from the later of the current expiry and now, so an early heartbeat never
      // shortens a lease while a late one still recovers from a missed window.
      const expiresAt = Math.max(Number(lease.expires_at), now) + this.#leaseTtlMs;
      this.#db
        .prepare("UPDATE task_lease SET expires_at = ? WHERE lease_id = ?")
        .run(expiresAt, leaseId);
      return toLease({ ...lease, expires_at: expiresAt });
    });
  }

  /** Read the live lease row without extending it; expiry is the caller's check. */
  async getLease(leaseId: string): Promise<Lease | undefined> {
    const row = this.#liveLease(leaseId);
    return row === undefined ? undefined : toLease(row);
  }

  /** Read a lease row regardless of release state, without extending or validating it. */
  async getLeaseRecord(leaseId: string): Promise<Lease | undefined> {
    const row = this.#db
      .prepare("SELECT * FROM task_lease WHERE lease_id = ? LIMIT 1")
      .get(leaseId) as unknown as LeaseRow | undefined;
    return row === undefined ? undefined : toLease(row);
  }

  async report(leaseId: string, outcome: TaskOutcome, now: number): Promise<Task> {
    return this.#transaction(() => {
      const lease = this.#liveLease(leaseId);
      if (!lease) throw new Error(`lease is not live: ${leaseId}`);
      const row = this.#taskRow(lease.task_id);
      if (!row) throw new Error(`task not found: ${lease.task_id}`);
      // A late report on an expired-but-unreaped lease is accepted on purpose: the work did
      // happen, and rejecting it would throw away real results over a scheduling race.
      const state = outcomeState(outcome);
      this.#db
        .prepare(
          `UPDATE task SET state = ?, outcome_json = ?, ended_at = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(state, JSON.stringify(outcome), now, now, lease.task_id);
      this.#releaseLease(leaseId, now);
      return toTask({
        ...row,
        state,
        outcome_json: JSON.stringify(outcome),
        ended_at: now,
        updated_at: now,
      });
    });
  }

  async cancel(taskId: string, reason: string, now: number): Promise<Task> {
    return this.#transaction(() => {
      const row = this.#taskRow(taskId);
      if (!row) throw new Error(`task not found: ${taskId}`);
      if (isTerminal(row.state)) return toTask(row);
      const outcome: TaskOutcome = { kind: "cancelled", reason };
      this.#db
        .prepare(
          `UPDATE task SET state = 'cancelled', outcome_json = ?, ended_at = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(JSON.stringify(outcome), now, now, taskId);
      this.#db
        .prepare("UPDATE task_lease SET released_at = ? WHERE task_id = ? AND released_at IS NULL")
        .run(now, taskId);
      return toTask({
        ...row,
        state: "cancelled",
        outcome_json: JSON.stringify(outcome),
        ended_at: now,
        updated_at: now,
      });
    });
  }

  async get(taskId: string): Promise<Task | undefined> {
    const row = this.#taskRow(taskId);
    return row ? toTask(row) : undefined;
  }

  async list(query: TaskListQuery = {}): Promise<readonly Task[]> {
    const requestedLimit = Number(query.limit ?? 50);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(200, Math.max(1, Math.floor(requestedLimit)))
      : 50;
    const requestedOffset = Number(query.offset ?? 0);
    const offset = Number.isFinite(requestedOffset)
      ? Math.max(0, Math.floor(requestedOffset))
      : 0;

    const clauses: string[] = [];
    const params: (string | number)[] = [];
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    if (selection.domainId !== null) {
      clauses.push("domain_id = ?");
      params.push(selection.domainId);
    }
    if (query.states !== undefined) {
      const states = Array.isArray(query.states)
        ? [...new Set(query.states.filter((state): state is string => typeof state === "string"))]
        : [];
      if (states.length === 0) return [];
      clauses.push(`state IN (${states.map(() => "?").join(", ")})`);
      params.push(...states);
    }
    if (typeof query.agentId === "string") {
      clauses.push("agent_id = ?");
      params.push(query.agentId);
    }
    if (typeof query.originSessionId === "string") {
      clauses.push("origin_session_id = ?");
      params.push(query.originSessionId);
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    const rows = this.#db
      .prepare(
        `SELECT * FROM task ${where}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as TaskRow[];
    return rows.map(toTask);
  }

  async appendEvent(event: TaskEvent): Promise<void> {
    this.#transaction(() => {
      const lease = this.#liveLease(event.leaseId);
      if (!lease) throw new Error(`lease is not live: ${event.leaseId}`);
      if (lease.task_id !== event.taskId) {
        throw new Error(`lease ${event.leaseId} does not own task ${event.taskId}`);
      }
      this.#db
        .prepare(
          `INSERT INTO task_event (task_id, seq, lease_id, at, kind, payload_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (task_id, seq) DO NOTHING`,
        )
        .run(event.taskId, event.seq, event.leaseId, event.at, event.kind, JSON.stringify(event.payload));
    });
  }

  async events(taskId: string, afterSeq = 0): Promise<readonly TaskEvent[]> {
    const rows = this.#db
      .prepare("SELECT * FROM task_event WHERE task_id = ? AND seq > ? ORDER BY seq ASC")
      .all(taskId, afterSeq) as unknown as EventRow[];
    return rows.map((row) => ({
      taskId: row.task_id,
      leaseId: row.lease_id,
      seq: Number(row.seq),
      at: Number(row.at),
      kind: row.kind as TaskEventKind,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    }));
  }

  async appendLog(entry: TaskLogEntry): Promise<void> {
    this.#transaction(() => {
      const lease = this.#liveLease(entry.leaseId);
      if (!lease) throw new Error(`lease is not live: ${entry.leaseId}`);
      this.#db
        .prepare("INSERT INTO task_log (task_id, lease_id, at, kind, text) VALUES (?, ?, ?, ?, ?)")
        .run(entry.taskId, entry.leaseId, entry.at, entry.kind, entry.text);
    });
  }

  async readLog(taskId: string, limit = 20): Promise<readonly TaskLogEntry[]> {
    const rows = this.#db
      .prepare("SELECT * FROM task_log WHERE task_id = ? ORDER BY id DESC LIMIT ?")
      .all(taskId, Math.max(1, Math.floor(limit))) as unknown as LogRow[];
    return rows
      .map((row) => ({
        taskId: row.task_id,
        leaseId: row.lease_id,
        at: Number(row.at),
        kind: row.kind as TaskLogKind,
        text: row.text,
      }))
      .reverse();
  }

  async reapExpired(now: number): Promise<readonly Task[]> {
    return this.#transaction(() => {
      const touched: Task[] = [];
      const expired = this.#db
        .prepare("SELECT * FROM task_lease WHERE released_at IS NULL AND expires_at <= ?")
        .all(now) as unknown as LeaseRow[];

      for (const lease of expired) {
        const row = this.#taskRow(lease.task_id);
        this.#releaseLease(lease.lease_id, now);
        if (!row || row.state !== "running") continue;

        if (Number(row.attempts) < Number(row.max_attempts)) {
          this.#db
            .prepare("UPDATE task SET state = 'pending', updated_at = ? WHERE task_id = ?")
            .run(now, row.task_id);
          touched.push(toTask({ ...row, state: "pending", updated_at: now }));
          continue;
        }
        const outcome: TaskOutcome = {
          kind: "failed",
          error: "lease-expired",
          retryable: false,
        };
        this.#db
          .prepare(
            `UPDATE task SET state = 'failed', outcome_json = ?, ended_at = ?, updated_at = ?
             WHERE task_id = ?`,
          )
          .run(JSON.stringify(outcome), now, now, row.task_id);
        touched.push(
          toTask({
            ...row,
            state: "failed",
            outcome_json: JSON.stringify(outcome),
            ended_at: now,
            updated_at: now,
          }),
        );
      }

      // Pending tasks that ran out of deadline never get a lease, so nothing else will reap them.
      const late = this.#db
        .prepare(
          `SELECT * FROM task
           WHERE state = 'pending' AND deadline_at IS NOT NULL AND deadline_at <= ?`,
        )
        .all(now) as unknown as TaskRow[];
      for (const row of late) {
        const outcome: TaskOutcome = {
          kind: "failed",
          error: "deadline-exceeded",
          retryable: false,
        };
        this.#db
          .prepare(
            `UPDATE task SET state = 'failed', outcome_json = ?, ended_at = ?, updated_at = ?
             WHERE task_id = ?`,
          )
          .run(JSON.stringify(outcome), now, now, row.task_id);
        touched.push(
          toTask({
            ...row,
            state: "failed",
            outcome_json: JSON.stringify(outcome),
            ended_at: now,
            updated_at: now,
          }),
        );
      }
      return touched;
    });
  }

  async close(): Promise<void> {
    // 幂等：队列的所有权搬过插件，交接期间可能有两处各关一次。
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #taskRow(taskId: string): TaskRow | undefined {
    return this.#db
      .prepare("SELECT * FROM task WHERE task_id = ? LIMIT 1")
      .get(taskId) as unknown as TaskRow | undefined;
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }

  #liveLease(leaseId: string): LeaseRow | undefined {
    return this.#db
      .prepare("SELECT * FROM task_lease WHERE lease_id = ? AND released_at IS NULL LIMIT 1")
      .get(leaseId) as unknown as LeaseRow | undefined;
  }

  #releaseLease(leaseId: string, now: number): void {
    this.#db
      .prepare("UPDATE task_lease SET released_at = ? WHERE lease_id = ? AND released_at IS NULL")
      .run(now, leaseId);
  }
}

function toTask(row: TaskRow): Task {
  return {
    taskId: row.task_id,
    agentId: row.agent_id as AgentId,
    projectId: row.project_id,
    workspaceId: row.workspace_id ?? null,
    domainId: row.domain_id ?? DEFAULT_DOMAIN_ID,
    objective: row.objective,
    requires: parseList(row.requires_json),
    state: row.state as TaskState,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    dedupeKey: row.dedupe_key,
    origin: row.origin as TaskOrigin,
    originSessionId: row.origin_session_id ?? null,
    cwd: row.cwd ?? null,
    workspaceTarget:
      row.workspace_target_json === null
        ? null
        : parseJsonObject<WorkspaceRootTarget>(row.workspace_target_json),
    taskGrant:
      row.task_grant_json === null ? null : parseJsonObject<TaskScopedGrant>(row.task_grant_json),
    model: row.model ?? null,
    provider: row.provider ?? null,
    deadlineAt: row.deadline_at === null ? null : Number(row.deadline_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    endedAt: row.ended_at === null ? null : Number(row.ended_at),
    outcome: row.outcome_json === null ? null : (JSON.parse(row.outcome_json) as TaskOutcome),
  };
}

function toLease(row: LeaseRow): Lease {
  return {
    leaseId: row.lease_id,
    taskId: row.task_id,
    agentId: row.agent_id as AgentId,
    attempt: Number(row.attempt),
    acquiredAt: Number(row.acquired_at),
    expiresAt: Number(row.expires_at),
  };
}

function outcomeState(outcome: TaskOutcome): TaskState {
  switch (outcome.kind) {
    case "done":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

function isTerminal(state: string): boolean {
  return state === "done" || state === "failed" || state === "cancelled";
}

/**
 * Only real task origins are accepted. The retired self-built `schedule` origin is rejected
 * rather than silently relabelled, so a new scheduler cannot start writing into this queue
 * without a deliberate contract change (D6: DSH native `tool-schedule` owns recurring work).
 */
function normalizeOrigin(value: unknown): TaskOrigin {
  if (value === undefined || value === "agent") return "agent";
  if (value === "human") return "human";
  throw new Error(`unknown task origin: ${String(value)}`);
}

/**
 * Optional model/provider labels: null/undefined mean "unspecified"; otherwise the value must
 * be a non-empty string after trimming and fit in the column-sized bound. Rejecting bad input
 * here keeps invalid labels out of the queue instead of failing deep inside a target.
 */
const MAX_LABEL_LENGTH = 128;

function normalizeOptionalLabel(value: unknown, field: "model" | "provider"): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`${field} must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LABEL_LENGTH) {
    throw new Error(`${field} must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters`);
  }
  return trimmed;
}

/** Optional big-workspace id: null/undefined for legacy tasks, otherwise a bounded non-empty string. */
function normalizeOptionalWorkspaceId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`workspaceId must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LABEL_LENGTH) {
    throw new Error(`workspaceId must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters`);
  }
  return trimmed;
}

function parseJsonObject<T>(value: string): T {
  return JSON.parse(value) as T;
}

function parseList(json: string): readonly AgentCapability[] {
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string") as readonly AgentCapability[];
  } catch {
    return [];
  }
}
