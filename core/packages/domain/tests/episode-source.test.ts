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
    assert.equal(human.endReason, null);
    assert.deepEqual(human.toolOutcomes, []);

    const withMechanics = await store.record({
      sessionId: "s-mechanics",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "assistant", text: "done", seq: 1 }],
      endReason: "aborted: user interrupt",
      toolOutcomes: [
        { tool: "shell", ok: true },
        { tool: "file_read", ok: false, code: "ENOENT", exitCode: 2, error: "missing" },
      ],
    });
    assert.equal(withMechanics.endReason, "aborted: user interrupt");
    assert.deepEqual(withMechanics.toolOutcomes, [
      { tool: "shell", ok: true },
      { tool: "file_read", ok: false, code: "ENOENT", exitCode: 2, error: "missing" },
    ]);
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
    assert.equal(pending[0]?.projectId, null);
    assert.equal(pending[0]?.visibility, "project");
    assert.equal(pending[0]?.transcript[0]?.source, undefined);
    assert.equal(pending[0]?.endReason, null);
    assert.deepEqual(pending[0]?.toolOutcomes, []);
    assert.equal(pending[0]?.lifecycle, "active");
    assert.equal(pending[0]?.forgottenAt, null);
    assert.equal(pending[0]?.forgottenReason, null);
    // The additive migration is enough for an old row to be forgotten later.
    const forgotten = await migrated.forget(pending[0].episodeId, { reason: "legacy cleanup" });
    assert.equal(forgotten.episode.lifecycle, "soft_deleted");
    assert.equal(forgotten.episode.forgottenReason, "legacy cleanup");
    assert.deepEqual(forgotten.episode.transcript, []);
  } finally {
    await migrated.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("episode scope filters recentUnreflected like isVisible", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const make = (sessionId: string, scope: { projectId?: string | null; visibility?: "private" | "project" | "global" }) =>
      store.record({
        sessionId,
        turn: 1,
        startedAt: 1,
        endedAt: 2,
        transcript: [{ role: "user", text: sessionId, seq: 1 }],
        ...scope,
      });

    const same = await make("s-same", { projectId: "p1", visibility: "project" });
    const other = await make("s-other", { projectId: "p2", visibility: "project" });
    const global = await make("s-global", { projectId: "p2", visibility: "global" });
    const unscoped = await make("s-unscoped", {});
    const defaults = await make("s-default", { projectId: "p1" });
    assert.equal(same.projectId, "p1");
    assert.equal(same.visibility, "project");
    assert.equal(unscoped.projectId, null);
    assert.equal(unscoped.visibility, "project");

    const scoped = await store.recentUnreflected(20, 5, { projectId: "p1" });
    assert.deepEqual(
      scoped.map((episode) => episode.sessionId),
      ["s-same", "s-global", "s-unscoped", "s-default"],
    );
    assert.equal(scoped.some((episode) => episode.episodeId === other.episodeId), false);
    assert.equal(defaults.visibility, "project");

    const noProject = await store.recentUnreflected(20, 5, { projectId: null });
    assert.deepEqual(
      noProject.map((episode) => episode.sessionId).sort(),
      ["s-global", "s-unscoped"],
    );

    // No scope keeps the pre-scope behavior: every unreflected row is returned.
    assert.equal((await store.recentUnreflected()).length, 5);
  } finally {
    await store.close();
  }
});

test("episode list pages newest first and can include forgotten tombstones", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const make = (sessionId: string, turn: number, projectId?: string) =>
      store.record({
        sessionId,
        turn,
        startedAt: 1,
        endedAt: 2,
        projectId: projectId ?? null,
        transcript: [{ role: "user", text: sessionId, seq: 1 }],
      });
    const first = await make("s-one", 1, "p1");
    const second = await make("s-two", 1, "p2");
    const third = await make("s-three", 1, "p1");
    await store.forget(second.episodeId, { reason: "cleanup" });

    const active = await store.list();
    assert.deepEqual(
      active.episodes.map((episode) => episode.episodeId),
      [third.episodeId, first.episodeId],
    );
    assert.equal(active.nextBeforeId, null);

    const all = await store.list({ includeForgotten: true });
    assert.deepEqual(
      all.episodes.map((episode) => episode.episodeId),
      [third.episodeId, second.episodeId, first.episodeId],
    );
    assert.equal(all.episodes[1]?.lifecycle, "soft_deleted");
    assert.deepEqual(all.episodes[1]?.transcript, []);

    const page = await store.list({ includeForgotten: true, limit: 2 });
    assert.deepEqual(
      page.episodes.map((episode) => episode.episodeId),
      [third.episodeId, second.episodeId],
    );
    assert.equal(page.nextBeforeId, second.episodeId);

    const next = await store.list({
      includeForgotten: true,
      limit: 2,
      ...(page.nextBeforeId === null ? {} : { beforeId: page.nextBeforeId }),
    });
    assert.deepEqual(
      next.episodes.map((episode) => episode.episodeId),
      [first.episodeId],
    );
    assert.equal(next.nextBeforeId, null);

    const scoped = await store.list({ includeForgotten: true, projectId: "p1" });
    assert.deepEqual(
      scoped.episodes.map((episode) => episode.episodeId),
      [third.episodeId, first.episodeId],
    );
    await assert.rejects(() => store.list({ limit: 0 }), /limit/);
    await assert.rejects(() => store.list({ beforeId: 0 }), /beforeId/);
  } finally {
    await store.close();
  }
});
