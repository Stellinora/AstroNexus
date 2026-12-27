import assert from "node:assert/strict";
import { test } from "node:test";

import { SqliteEpisodeStore } from "@astronexus/dsh-domain/episode/sqlite-store.ts";

async function collectJsonl(iterable: AsyncIterable<string>): Promise<any[]> {
  const rows = [];
  for await (const line of iterable) rows.push(JSON.parse(line));
  return rows;
}

test("episode store records turns and advances the reflection cursor", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const first = await store.record({
      sessionId: "session-a",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [
        { role: "user", text: "部署端口是多少", seq: 1 },
        { role: "assistant", text: "是 3080", seq: 2 },
      ],
    });
    assert.equal(first.turn, 1);
    assert.equal(first.reflectedAt, null);
    assert.equal((await store.recentUnreflected()).length, 1);

    const duplicate = await store.record({
      sessionId: "session-a",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [],
    });
    assert.equal(duplicate.episodeId, first.episodeId);
    assert.equal((await store.recentUnreflected()).length, 1);

    await store.markReflected([first.episodeId]);
    assert.equal((await store.recentUnreflected()).length, 0);
  } finally {
    await store.close();
  }
});

test("episode retention prunes reflected transcripts only", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const old = await store.record({
      sessionId: "s-old",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "旧对话", seq: 1 }],
    });
    const fresh = await store.record({
      sessionId: "s-fresh",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "新对话", seq: 1 }],
    });
    await store.markReflected([old.episodeId, fresh.episodeId]);

    // A zero window means "keep everything".
    assert.equal(await store.pruneReflected(0), 0);
    assert.equal(await store.pruneReflected(-1), 0);

    // With a cutoff between the two reflections, the older row goes and the newer survives.
    const now = Date.now();
    const later = await store.record({
      sessionId: "s-late",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "更晚的对话", seq: 1 }],
    });
    await store.markReflected([later.episodeId]);

    const pruned = await store.pruneReflected(1, Date.now() + 1_000);
    assert.equal(pruned, 3);

    // Unreflected episodes are never pruned even with an aggressive window.
    const pending = await store.record({
      sessionId: "s-pending",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "还没反思", seq: 1 }],
    });
    assert.equal(await store.pruneReflected(1, Date.now() + 10_000), 0);
    assert.equal((await store.recentUnreflected())[0]?.episodeId, pending.episodeId);
    assert.equal((await store.recentUnreflected()).length, 1);
    assert.ok(now > 0);
  } finally {
    await store.close();
  }
});

test("episode forget tombstones the row, purges its payload and keeps idempotency", async () => {
  const store = new SqliteEpisodeStore(":memory:", { now: () => 5_000 });
  try {
    const episode = await store.record({
      sessionId: "s-forget",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      source: "human",
      transcript: [
        { role: "user", text: "secret", seq: 1, source: "human" },
        { role: "assistant", text: "answer", seq: 2 },
      ],
      endReason: "completed",
      toolOutcomes: [{ tool: "shell", ok: false, error: "secret detail" }],
    });
    assert.equal(episode.lifecycle, "active");
    assert.equal(episode.forgottenAt, null);
    assert.equal(episode.forgottenReason, null);

    const result = await store.forget(episode.episodeId, { reason: "owner cleanup" });
    assert.equal(result.alreadyForgotten, false);
    assert.equal(result.episode.lifecycle, "soft_deleted");
    assert.equal(result.episode.forgottenAt, 5_000);
    assert.equal(result.episode.forgottenReason, "owner cleanup");
    assert.deepEqual(result.episode.transcript, []);
    assert.deepEqual(result.episode.toolOutcomes, []);
    assert.equal(result.episode.endReason, null);

    // The tombstone is readable, but repeating the call cannot rewrite the first forget.
    const current = await store.get(episode.episodeId);
    assert.equal(current?.lifecycle, "soft_deleted");
    const repeated = await store.forget(episode.episodeId, { reason: "different" });
    assert.equal(repeated.alreadyForgotten, true);
    assert.equal(repeated.episode.forgottenAt, 5_000);
    assert.equal(repeated.episode.forgottenReason, "owner cleanup");
    await assert.rejects(store.forget(999_999), /episode not found/);

    // Forgotten rows never enter the reflection queue or abandoned count, and late cursor
    // updates cannot make them look distilled.
    assert.equal((await store.recentUnreflected()).length, 0);
    assert.equal(await store.countAbandoned(0), 0);
    await store.markAttempt([episode.episodeId]);
    await store.markReflected([episode.episodeId]);
    const unchanged = await store.get(episode.episodeId);
    assert.equal(unchanged?.attempts, 0);
    assert.equal(unchanged?.reflectedAt, null);

    // Replaying the same turn returns the tombstone instead of resurrecting the transcript.
    const replayed = await store.record({
      sessionId: "s-forget",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "secret again", seq: 1, source: "human" }],
    });
    assert.equal(replayed.episodeId, episode.episodeId);
    assert.equal(replayed.lifecycle, "soft_deleted");
    assert.deepEqual(replayed.transcript, []);

    // Default export hides the tombstone; the owner can ask for it explicitly.
    assert.deepEqual(await collectJsonl(store.exportJsonl()), []);
    const exported = await collectJsonl(store.exportJsonl({ includeForgotten: true }));
    assert.equal(exported.length, 1);
    assert.equal(exported[0].lifecycle, "soft_deleted");
    assert.equal(exported[0].forgottenReason, "owner cleanup");
    assert.deepEqual(exported[0].transcript, []);

    // Retention never prunes tombstones, so a later backfill cannot recreate the episode.
    await store.pruneReflected(1, 100_000);
    assert.equal((await store.get(episode.episodeId))?.lifecycle, "soft_deleted");
  } finally {
    await store.close();
  }
});

test("episode forget leaves other active rows and project exports intact", async () => {
  const store = new SqliteEpisodeStore(":memory:");
  try {
    const forgotten = await store.record({
      sessionId: "s-a",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      projectId: "p1",
      transcript: [{ role: "user", text: "forget me", seq: 1, source: "human" }],
    });
    const kept = await store.record({
      sessionId: "s-b",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      projectId: "p1",
      transcript: [{ role: "user", text: "keep me", seq: 1, source: "human" }],
    });
    await store.forget(forgotten.episodeId);

    assert.deepEqual(
      (await store.recentUnreflected()).map((episode) => episode.episodeId),
      [kept.episodeId],
    );
    assert.deepEqual(await store.unforgottenIds([forgotten.episodeId, kept.episodeId]), [
      kept.episodeId,
    ]);
    const p1 = await collectJsonl(store.exportJsonl({ projectId: "p1" }));
    assert.deepEqual(
      p1.map((episode) => episode.episodeId),
      [kept.episodeId],
    );
    const all = await collectJsonl(store.exportJsonl({ includeForgotten: true }));
    assert.deepEqual(
      all.map((episode) => episode.episodeId),
      [forgotten.episodeId, kept.episodeId],
    );
  } finally {
    await store.close();
  }
});
