import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { SqliteEpisodeStore } from "../episode/sqlite-store.ts";
import { SqliteExperienceStore } from "../experience/sqlite-store.ts";
import { SqliteTaskStore } from "../executor/sqlite-store.ts";
import { SqliteMemoryStore } from "../memory/sqlite-store.ts";
import { SqlitePermissionStore } from "../permission/store.ts";

const T0 = 1_000_000;

test("memory_event legacy rows backfill to the configured default domain exactly once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-memory-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE memory_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_id TEXT NOT NULL,
    supersedes_id INTEGER,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    search_text TEXT NOT NULL,
    event_time INTEGER NOT NULL,
    ingested_at INTEGER NOT NULL,
    lifecycle TEXT NOT NULL,
    project_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    source_ref TEXT,
    external_id TEXT
  )`);
  old.exec(`INSERT INTO memory_event
    (memory_id, kind, payload_json, search_text, event_time, ingested_at, lifecycle)
    VALUES ('legacy-memory', 'fact', '{"text":"legacy"}', 'legacy memory', ${T0}, ${T0}, 'active')`);
  old.close();

  try {
    const store = new SqliteMemoryStore(path, { now: () => T0, defaultDomainId: "oss-code" });
    const backfilled = await store.list({ domainId: "oss-code", lifecycles: ["active"] });
    assert.equal(backfilled.length, 1);
    assert.equal(backfilled[0]?.domainId, "oss-code");
    assert.equal((await store.list({ domainId: "default", lifecycles: ["active"] })).length, 0);

    // New rows default to the configured domain, not the literal 'default'.
    await store.ingest({ kind: "fact", payload: { text: "new" }, searchText: "new memory" });
    assert.equal((await store.list({ domainId: "oss-code", lifecycles: ["active"] })).length, 2);
    await store.close();

    // A later config change must not move rows that already have a domain.
    const reopened = new SqliteMemoryStore(path, { now: () => T0, defaultDomainId: "closed-core" });
    assert.equal(
      (await reopened.list({ domainId: "oss-code", lifecycles: ["active"] })).length,
      2,
    );
    assert.equal(
      (await reopened.list({ domainId: "closed-core", lifecycles: ["active"] })).length,
      0,
    );
    await reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("experience_event legacy rows backfill once and situation dedupe stays per domain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-experience-"));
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
    reason TEXT,
    project_id TEXT,
    visibility TEXT NOT NULL DEFAULT 'private',
    source_refs_json TEXT NOT NULL DEFAULT '[]',
    event_time INTEGER NOT NULL,
    ingested_at INTEGER NOT NULL,
    external_id TEXT
  )`);
  old.exec(`INSERT INTO experience_event
    (experience_id, situation, lesson, search_text, lifecycle, event_time, ingested_at)
    VALUES ('legacy-exp', 'legacy situation', 'legacy lesson', 'legacy situation legacy lesson',
            'active', ${T0}, ${T0})`);
  old.close();

  try {
    const store = new SqliteExperienceStore(path, { now: () => T0, defaultDomainId: "oss-code" });
    const backfilled = await store.list({ domainId: "oss-code" });
    assert.equal(backfilled.length, 1);
    assert.equal(backfilled[0]?.domainId, "oss-code");
    assert.equal((await store.list({ domainId: "default" })).length, 0);

    const sameSituation = await store.remember({
      situation: "legacy situation",
      lesson: "updated lesson",
      domainId: "closed-core",
    });
    assert.equal(sameSituation.created, true);
    assert.notEqual(sameSituation.experience.experienceId, "legacy-exp");
    const merged = await store.remember({ situation: "legacy situation", lesson: "merge" });
    assert.equal(merged.created, false);
    assert.equal(merged.experience.domainId, "oss-code");
    await store.close();

    const reopened = new SqliteExperienceStore(path, {
      now: () => T0,
      defaultDomainId: "closed-core",
    });
    assert.equal((await reopened.list({ domainId: "oss-code" })).length, 1);
    assert.equal((await reopened.list({ domainId: "closed-core" })).length, 1);
    await reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("episode legacy rows backfill once and keep their domain on later opens", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-episode-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE episode (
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
    forgotten_reason TEXT
  )`);
  old.exec(`INSERT INTO episode
    (session_id, turn, transcript_json, started_at, ended_at, external_id)
    VALUES ('legacy-session', 1, '[]', ${T0}, ${T0 + 1}, 'legacy-session:1')`);
  old.close();

  try {
    const store = new SqliteEpisodeStore(path, { now: () => T0, defaultDomainId: "oss-code" });
    const backfilled = await store.list({ domainId: "oss-code" });
    assert.equal(backfilled.episodes.length, 1);
    assert.equal(backfilled.episodes[0]?.domainId, "oss-code");
    assert.equal((await store.list({ domainId: "default" })).episodes.length, 0);

    const fresh = await store.record({
      sessionId: "new-session",
      turn: 1,
      transcript: [],
      startedAt: T0,
      endedAt: T0 + 1,
    });
    assert.equal(fresh.domainId, "oss-code");
    await store.close();

    const reopened = new SqliteEpisodeStore(path, {
      now: () => T0,
      defaultDomainId: "closed-core",
    });
    assert.equal((await reopened.list({ domainId: "oss-code" })).episodes.length, 2);
    assert.equal((await reopened.list({ domainId: "closed-core" })).episodes.length, 0);
    await reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("task legacy rows backfill once and new tasks inherit the configured default", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-task-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE task (
    task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, project_id TEXT,
    objective TEXT NOT NULL, requires_json TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
    dedupe_key TEXT, origin TEXT NOT NULL DEFAULT 'agent', deadline_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER,
    outcome_json TEXT)`);
  old.exec(`INSERT INTO task (task_id, agent_id, objective, state, created_at, updated_at)
    VALUES ('old-1', 'laptop', 'legacy task', 'pending', ${T0}, ${T0})`);
  old.close();

  try {
    const store = new SqliteTaskStore(path, {
      now: () => T0,
      leaseTtlMs: 60_000,
      defaultDomainId: "oss-code",
    });
    const backfilled = await store.list({ domainId: "oss-code" });
    assert.equal(backfilled.length, 1);
    assert.equal(backfilled[0]?.taskId, "old-1");
    assert.equal(backfilled[0]?.domainId, "oss-code");
    assert.equal((await store.list({ domainId: "default" })).length, 0);

    const fresh = await store.submit({ agentId: "laptop", objective: "new task" });
    assert.equal(fresh.domainId, "oss-code");
    assert.equal((await store.get("old-1"))?.domainId, "oss-code");
    await store.close();

    const reopened = new SqliteTaskStore(path, {
      now: () => T0,
      leaseTtlMs: 60_000,
      defaultDomainId: "closed-core",
    });
    assert.equal((await reopened.list({ domainId: "oss-code" })).length, 2);
    assert.equal((await reopened.list({ domainId: "closed-core" })).length, 0);
    await reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("permission_usage backfills once while remaining append-only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-usage-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE permission_usage (
    usage_id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL,
    request_id TEXT,
    session_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    scope_json TEXT,
    kind TEXT NOT NULL,
    stop_when TEXT,
    granted_by TEXT NOT NULL,
    approval_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    lease_id TEXT NOT NULL,
    client_request_id TEXT NOT NULL,
    call_id TEXT,
    used_at INTEGER NOT NULL,
    source TEXT NOT NULL
  )`);
  old.exec(`INSERT INTO permission_usage
    (usage_id, grant_id, request_id, session_id, device_id, capability, scope_json, kind,
     stop_when, granted_by, approval_id, task_id, lease_id, client_request_id, call_id, used_at,
     source)
    VALUES ('u-old', 'g-old', NULL, 'session-1', 'device-1', 'shell', NULL, 'permanent',
            NULL, 'human', 'approval-1', 'task-1', 'lease-1', 'client-1', NULL, ${T0}, 'wait')`);
  old.exec(`CREATE TRIGGER permission_usage_no_update
    BEFORE UPDATE ON permission_usage
    BEGIN SELECT RAISE(ABORT, 'permission_usage is append-only'); END`);
  old.exec(`CREATE TRIGGER permission_usage_no_delete
    BEFORE DELETE ON permission_usage
    BEGIN SELECT RAISE(ABORT, 'permission_usage is append-only'); END`);
  old.close();

  try {
    const store = new SqlitePermissionStore(path, {
      now: () => T0,
      requestTtlMs: 60_000,
      defaultDomainId: "oss-code",
    });
    const backfilled = store.usage("session-1", { domainId: "oss-code" });
    assert.equal(backfilled.length, 1);
    assert.equal(backfilled[0]?.domainId, "oss-code");
    assert.equal(store.usage("session-1", { domainId: "default" }).length, 0);
    assert.equal(store.usage("session-1", { allDomains: true }).length, 1);
    store.close();

    const raw = new DatabaseSync(path);
    try {
      const triggers = raw
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'permission_usage' ORDER BY name",
        )
        .all() as unknown as { name: string }[];
      assert.deepEqual(
        triggers.map((trigger) => trigger.name),
        ["permission_usage_no_delete", "permission_usage_no_update"],
      );
      assert.throws(
        () =>
          raw
            .prepare("UPDATE permission_usage SET source = 'tampered' WHERE usage_id = 'u-old'")
            .run(),
        /append-only/,
      );
    } finally {
      raw.close();
    }

    const reopened = new SqlitePermissionStore(path, {
      now: () => T0,
      requestTtlMs: 60_000,
      defaultDomainId: "closed-core",
    });
    assert.equal(reopened.usage("session-1", { domainId: "oss-code" }).length, 1);
    assert.equal(reopened.usage("session-1", { domainId: "closed-core" }).length, 0);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
