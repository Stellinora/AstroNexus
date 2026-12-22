import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { SqliteExperienceStore } from "../experience/sqlite-store.ts";
import { SqliteTaskStore } from "../executor/sqlite-store.ts";
import type { TaskScopedGrant, WorkspaceRootTarget } from "../executor/workspace-target.ts";

const T0 = 1_000_000;

/**
 * The store owns its schema, so the migration test lives here: simulating a database file written
 * by an older image needs raw SQL, and `node:sqlite` is only allowed in this package
 * (`.dependency-cruiser.cjs`).
 */
test("a database with the retired request columns still opens and accepts delegations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-migrate-"));
  const path = join(dir, "memory.db");
  // A database written while the request layer existed: it carries kind/payload_json but no
  // cwd, and one task is already in the queue. Those columns are simply ignored now.
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE task (
    task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, project_id TEXT,
    objective TEXT NOT NULL, requires_json TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL DEFAULT 'delegation', payload_json TEXT,
    state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
    dedupe_key TEXT, origin TEXT NOT NULL DEFAULT 'agent', deadline_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER,
    outcome_json TEXT)`);
  old.exec(`INSERT INTO task (task_id, agent_id, objective, state, created_at, updated_at)
            VALUES ('old-1', 'laptop', '改一下 README', 'pending', ${T0}, ${T0})`);
  old.close();

  const store = new SqliteTaskStore(path, { now: () => T0, leaseTtlMs: 60_000 });
  try {
    // The old row reads back as a delegation and stays claimable after the migration.
    const task = await store.get("old-1");
    assert.equal(task?.objective, "改一下 README");
    assert.equal(task?.cwd, null);
    assert.equal(task?.originSessionId, null);

    // New rows land in the migrated table, and the old row is still claimable.
    const fresh = await store.submit({
      agentId: "laptop",
      objective: "probe /srv/acme-api",
      originSessionId: "session-cloud-1",
    });
    assert.equal(fresh.cwd, null);
    assert.equal(fresh.originSessionId, "session-cloud-1");
    const claimed = await store.claim({ agentId: "laptop", capacity: 2, now: T0, leaseTtlMs: 60_000 });
    assert.equal(claimed.length, 2);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening the same file twice does not re-run the migration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-migrate-"));
  const path = join(dir, "memory.db");
  try {
    const first = new SqliteTaskStore(path, { now: () => T0 });
    await first.submit({ agentId: "laptop", objective: "第一次" });
    await first.close();
    // A second open on an already-migrated file must be a no-op rather than an ALTER error.
    const second = new SqliteTaskStore(path, { now: () => T0 });
    const task = await second.submit({ agentId: "laptop", objective: "第二次" });
    assert.equal(task.objective, "第二次");
    await second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a task target and task-scoped grant round-trip through the queue, separate from workspace config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-target-"));
  const path = join(dir, "memory.db");
  const store = new SqliteTaskStore(path, { now: () => T0, leaseTtlMs: 60_000 });
  try {
    const target: WorkspaceRootTarget = {
      workspaceId: "ws-1",
      workspaceName: "acme",
      device: "laptop",
      path: "/srv/acme-api",
      role: "primary",
      mode: "rw",
      name: "api",
    };
    const grant: TaskScopedGrant = {
      kind: "task-scoped",
      grantId: "grant-1",
      authorization: "user-explicit",
      device: "laptop",
      path: "/srv/one-off",
      role: "scratch",
      mode: "rw",
      issuedAt: T0,
      expiresAt: T0 + 60_000,
      issuedForSessionId: "session-cloud-1",
    };
    const submitted = await store.submit({
      agentId: "laptop",
      objective: "work in the selected root",
      cwd: target.path,
      workspaceTarget: target,
      taskGrant: grant,
    });
    assert.deepEqual(submitted.workspaceTarget, target);
    assert.deepEqual(submitted.taskGrant, grant);
    assert.equal(submitted.cwd, target.path);

    const [claimed] = await store.claim({
      agentId: "laptop",
      capacity: 1,
      now: T0,
      leaseTtlMs: 60_000,
    });
    assert.deepEqual(claimed?.workspaceTarget, target);
    assert.deepEqual(claimed?.taskGrant, grant);
    assert.equal(claimed?.cwd, target.path);

    // Ordinary tasks keep the old shape: no target/grant means null on the task and absent on
    // the envelope, so existing workers and tests do not see invented fields.
    const plain = await store.submit({ agentId: "laptop", objective: "plain" });
    assert.equal(plain.workspaceTarget, null);
    assert.equal(plain.taskGrant, null);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening a pre-reason experience table adds the reason column", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-experience-reason-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE experience_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experience_id TEXT NOT NULL,
    supersedes_id INTEGER,
    situation TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL DEFAULT '',
    lesson TEXT NOT NULL,
    conditions_json TEXT NOT NULL DEFAULT '[]',
    tags_json TEXT NOT NULL DEFAULT '[]',
    search_text TEXT NOT NULL,
    base_confidence REAL NOT NULL DEFAULT 0.6,
    lifecycle TEXT NOT NULL,
    project_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    source_refs_json TEXT NOT NULL DEFAULT '[]',
    event_time INTEGER NOT NULL,
    ingested_at INTEGER NOT NULL,
    external_id TEXT
  )`);
  old.close();
  const store = new SqliteExperienceStore(path);
  try {
    const { experience } = await store.remember({
      situation: "旧库经验",
      lesson: "迁移后仍可遗忘",
    });
    const forgotten = await store.transition(experience.experienceId, "soft_deleted", {
      reason: "旧库迁移验证",
    });
    assert.equal(forgotten.reason, "旧库迁移验证");
    assert.equal((await store.list({ lifecycle: ["soft_deleted"] })).length, 1);
  } finally {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
