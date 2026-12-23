import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { SqliteEpisodeStore } from "../episode/sqlite-store.ts";

/**
 * Provenance defaults and the legacy-table migration need raw SQL to construct an old database
 * file, so the test lives beside the store where `node:sqlite` is allowed
 * (`.dependency-cruiser.cjs`).
 */
test("episode records true provenance and treats legacy rows as unknown", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const omitted = await store.record({
      sessionId: "s-unknown",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "没有来源的输入", seq: 1 }],
    });
    assert.equal(omitted.source, "unknown");

    const human = await store.record({
      sessionId: "s-human",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      source: "human",
      transcript: [
        { role: "user", text: "真人消息", seq: 1, source: "human" },
        { role: "user", text: "目标注入", seq: 2, source: "goal" },
        { role: "assistant", text: "回复", seq: 3 },
      ],
    });
    assert.equal(human.source, "human");
    assert.deepEqual(
      human.transcript.map((message) => message.source),
      ["human", "goal", undefined],
    );
  } finally {
    await store.close();
  }

  const dir = mkdtempSync(join(tmpdir(), "astronexus-episode-legacy-"));
  const path = join(dir, "memory.db");
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE episode (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      transcript_json TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      reflected_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      external_id TEXT
    );
  `);
  legacy
    .prepare(
      `INSERT INTO episode (session_id, turn, transcript_json, started_at, ended_at, attempts, external_id)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(
      "s-legacy",
      1,
      JSON.stringify([{ role: "user", text: "旧日志", seq: 1 }]),
      1,
      2,
      "s-legacy:1",
    );
  legacy.close();

  const migrated = new SqliteEpisodeStore(path);
  try {
    const pending = await migrated.recentUnreflected();
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.source, "unknown");
    assert.equal(pending[0]?.transcript[0]?.source, undefined);
  } finally {
    await migrated.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
