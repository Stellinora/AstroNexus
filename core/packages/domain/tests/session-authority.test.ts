import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { SqliteEpisodeStore } from "../episode/sqlite-store.ts";
import { SqliteExperienceStore } from "../experience/sqlite-store.ts";
import { SqliteMemoryStore } from "../memory/sqlite-store.ts";
import { SqliteSessionOpsAuditStore } from "../session-ops/audit-store.ts";

const ROOT = new URL("../../../../", import.meta.url).pathname;
/**
 * Production code roots after the layout move. The moved plugin packages live under
 * `plugin-cloud/` (cloud) and `plugin-client/` (device side), the shared domain stays under
 * `core/packages/`, and the guard script lives under `infra/scripts/`. The archived dsh-client
 * is not production code (the old scan excluded the top-level `archive/` too).
 */
const CODE_ROOTS = ["core/packages", "plugin-cloud", "plugin-client", "infra"];
const CODE_EXTENSIONS = [".js", ".mjs", ".ts"];
const LEGACY_SESSION_PATTERN = /session_head|session_turn|SqliteSessionStore|\/_astronexus\/sync/;

/**
 * B3: the cloud conversation authority is DSH 0.3's native session storage. The old self-built
 * session sync (its tables, store, service and route) was removed by A2; this test is the
 * regression that keeps a direct reader/writer of those tables from being reintroduced. It scans
 * production code only (tests may name the retired identifiers).
 */
function productionCodeFiles(dir: string, files: string[] = []): string[] {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === "tests" ||
        entry.name === "test" ||
        entry.name === "archive"
      ) {
        continue;
      }
      productionCodeFiles(path, files);
      continue;
    }
    if (CODE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) files.push(path);
  }
  return files;
}

test("production code has no legacy cloud session tables, sync store or sync route", () => {
  const hits: string[] = [];
  for (const root of CODE_ROOTS) {
    for (const file of productionCodeFiles(join(ROOT, root))) {
      const source = readFileSync(file, "utf8");
      if (LEGACY_SESSION_PATTERN.test(source)) hits.push(file.replace(ROOT, ""));
    }
  }
  assert.deepEqual(hits, [], `legacy cloud session sync returned: ${hits.join(", ")}`);
});

test("memory and reflect keep consuming the DSH 0.3 session/event feed", () => {
  const memoryIndex = readFileSync(join(ROOT, "plugin-cloud/memory/index.js"), "utf8");
  const memoryPipeline = readFileSync(join(ROOT, "plugin-cloud/memory/pipeline.js"), "utf8");
  // Recording was extracted out of index.js into the shared pipeline (live + backfill).
  const memory = `${memoryIndex}\n${memoryPipeline}`;
  assert.match(memoryIndex, /ctx\.on\("session\/event",\s*\(session, event\)/);
  assert.match(memoryPipeline, /episodes\s*\.\s*record\(/);
  // Memory writes go through the episode store, never by touching files directly.
  assert.equal(/writeFileSync|appendFileSync|createWriteStream/.test(memory), false);
  const reflect = readFileSync(join(ROOT, "plugin-cloud/reflect/index.js"), "utf8");
  assert.match(reflect, /ctx\.on\("session\/event", onTurnEnd\)/);
  assert.match(reflect, /recentUnreflected\(/);
});

test("session operations read DSH native session services and never touch session files", () => {
  const source = readFileSync(join(ROOT, "plugin-cloud/session-ops/index.js"), "utf8");
  assert.match(source, /SESSION_QUERY_SERVICE\s*=\s*"sessionQuery"/);
  assert.match(source, /SESSION_PERSISTENCE_SERVICE\s*=\s*"sessionPersistence"/);
  assert.match(source, /SESSION_CONTROLLER_SERVICE\s*=\s*"sessionController"/);
  assert.match(source, /WORKSPACE_REGISTRY_SERVICE\s*=\s*"workspaceRegistry"/);
  assert.match(source, /controller\.delete\(\{\s*sessionId\s*\},\s*abort\.signal\)/);
  assert.equal(/\.jsonl\.zstd|session\.jsonl|readFileSync|writeFileSync|unlinkSync|rmSync/.test(source), false);
});

test("a fresh shared memory.db contains no legacy session tables", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-session-authority-"));
  const path = join(dir, "memory.db");
  try {
    const memory = new SqliteMemoryStore(path);
    const episodes = new SqliteEpisodeStore(path);
    const experience = new SqliteExperienceStore(path);
    const audit = new SqliteSessionOpsAuditStore(path);
    await Promise.all([memory.close(), episodes.close(), experience.close(), audit.close()]);

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]).map((row) => row.name);
      assert.equal(tables.includes("session_head"), false);
      assert.equal(tables.includes("session_turn"), false);
      for (const expected of [
        "memory_event",
        "episode",
        "experience_event",
        "session_ops_audit",
      ]) {
        assert.ok(tables.includes(expected), `expected ${expected} in ${tables.join(", ")}`);
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session_ops_audit rejects database-level updates and deletes (incl. old databases)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-audit-trigger-"));
  const path = join(dir, "memory.db");
  try {
    // Simulate a pre-trigger database: old table shape and one existing row.
    const legacy = new DatabaseSync(path);
    legacy.exec(
      "CREATE TABLE session_ops_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, " +
        "actor TEXT NOT NULL, action TEXT NOT NULL, session_id TEXT, outcome TEXT NOT NULL, " +
        "reason TEXT, detail_json TEXT)",
    );
    legacy
      .prepare(
        "INSERT INTO session_ops_audit (at, actor, action, session_id, outcome, reason, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(1, "owner", "legacy", null, "ok", null, null);
    legacy.close();

    const store = new SqliteSessionOpsAuditStore(path);
    store.record({ actor: "owner", action: "test", outcome: "ok", detail: { a: 1 } });
    await store.close();

    const db = new DatabaseSync(path);
    try {
      assert.throws(
        () => db.prepare("UPDATE session_ops_audit SET actor = 'evil' WHERE id = 1").run(),
        /append-only/,
      );
      assert.throws(() => db.prepare("DELETE FROM session_ops_audit WHERE id = 1").run(), /append-only/);
      const rows = db.prepare("SELECT COUNT(*) AS n FROM session_ops_audit").get() as { n: number };
      assert.equal(rows.n, 2);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
