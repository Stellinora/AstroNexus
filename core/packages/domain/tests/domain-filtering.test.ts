import assert from "node:assert/strict";
import { test } from "node:test";

import { SqliteEpisodeStore } from "../episode/sqlite-store.ts";
import { FakeExperienceStore } from "../experience/fake-store.ts";
import { SqliteExperienceStore } from "../experience/sqlite-store.ts";
import { SqliteTaskStore } from "../executor/sqlite-store.ts";
import { FakeMemoryStore } from "../memory/fake-store.ts";
import { SqliteMemoryStore } from "../memory/sqlite-store.ts";
import { SqlitePermissionStore } from "../permission/store.ts";

const T0 = 1_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

function memoryCases() {
  return [
    {
      name: "fake",
      create: async () => new FakeMemoryStore({ now: () => T0 }),
    },
    {
      name: "sqlite",
      create: async () => new SqliteMemoryStore(":memory:", { now: () => T0 }),
    },
  ];
}

function experienceCases() {
  return [
    {
      name: "fake",
      create: async () => new FakeExperienceStore({ now: () => T0 }),
    },
    {
      name: "sqlite",
      create: async () => new SqliteExperienceStore(":memory:", { now: () => T0 }),
    },
  ];
}

for (const storeCase of memoryCases()) {
  test(`${storeCase.name}: memory reads, boot, export and stats stay inside one domain`, async () => {
    const store = await storeCase.create();
    try {
      await store.ingest({
        kind: "fact",
        payload: { text: "alpha oss" },
        searchText: "alpha shared",
        domainId: "oss",
      });
      await store.ingest({
        kind: "fact",
        payload: { text: "alpha closed" },
        searchText: "alpha shared",
        domainId: "closed",
      });

      const ossHits = await store.retrieve({ text: "alpha", domainId: "oss" });
      assert.equal(ossHits.length, 1);
      assert.equal(ossHits[0]?.event.domainId, "oss");
      const closedHits = await store.retrieve({ text: "alpha", domainId: "closed" });
      assert.equal(closedHits.length, 1);
      assert.equal(closedHits[0]?.event.domainId, "closed");
      assert.equal((await store.retrieve({ text: "alpha" })).length, 0);
      assert.equal((await store.retrieve({ text: "alpha", allDomains: true })).length, 2);

      assert.equal((await store.list({ domainId: "oss" })).length, 1);
      assert.equal((await store.list({ domainId: "closed" })).length, 1);
      assert.equal((await store.list({ allDomains: true })).length, 2);
      assert.equal((await store.list()).length, 0);

      assert.equal(store.boot({ domainId: "oss" }).items.length, 1);
      assert.equal(store.boot({ domainId: "closed" }).items.length, 1);
      assert.equal(store.boot().items.length, 0);

      const exported: string[] = [];
      for await (const line of store.exportJsonl({ domainId: "oss" })) exported.push(line);
      assert.equal(exported.length, 1);
      assert.match(exported[0] ?? "", /"domainId":"oss"/);

      assert.equal((await store.stats({ domainId: "oss" })).totalEvents, 1);
      assert.equal((await store.stats()).totalEvents, 0);
    } finally {
      await store.close();
    }
  });

  test(`${storeCase.name}: memory externalId and memoryId collisions across domains fail closed`, async () => {
    const store = await storeCase.create();
    try {
      const first = await store.ingest({
        kind: "fact",
        payload: { text: "one" },
        externalId: "ext-1",
        domainId: "oss",
      });
      assert.equal(first.created, true);
      const replay = await store.ingest({
        kind: "fact",
        payload: { text: "one" },
        externalId: "ext-1",
        domainId: "oss",
      });
      assert.equal(replay.created, false);
      await assert.rejects(
        store.ingest({
          kind: "fact",
          payload: { text: "one" },
          externalId: "ext-1",
          domainId: "closed",
        }),
        /another domain/,
      );
      await assert.rejects(
        store.ingest({
          kind: "fact",
          payload: { text: "two" },
          memoryId: first.event.memoryId,
          domainId: "closed",
        }),
        /another domain/,
      );
      await assert.rejects(
        store.correct({
          memoryId: first.event.memoryId,
          payload: { text: "x" },
          domainId: "closed",
        }),
        /not found/,
      );
      await assert.rejects(
        store.transition(first.event.memoryId, "archived", { domainId: "closed" }),
        /not found/,
      );
      const archived = await store.transition(first.event.memoryId, "archived", {
        domainId: "oss",
      });
      assert.equal(archived.domainId, "oss");
    } finally {
      await store.close();
    }
  });

  test(`${storeCase.name}: reflection and maintenance never mix domains`, async () => {
    const store = await storeCase.create();
    try {
      await store.ingest({
        kind: "fact",
        payload: { text: "oss reflection" },
        searchText: "oss reflection",
        sourceRef: "session:1",
        domainId: "oss",
      });
      await store.ingest({
        kind: "fact",
        payload: { text: "closed reflection" },
        searchText: "closed reflection",
        sourceRef: "session:2",
        domainId: "closed",
      });
      const ossPending = await store.recentUnreflected(10, { domainId: "oss" });
      assert.equal(ossPending.length, 1);
      assert.equal(ossPending[0]?.domainId, "oss");
      assert.equal((await store.recentUnreflected(10, { allDomains: true })).length, 2);

      await store.markReflected(
        ossPending.map((event) => event.eventId),
        { domainId: "closed" },
      );
      assert.equal((await store.recentUnreflected(10, { domainId: "oss" })).length, 1);
      await store.markReflected(
        ossPending.map((event) => event.eventId),
        { domainId: "oss" },
      );
      assert.equal((await store.recentUnreflected(10, { domainId: "oss" })).length, 0);
      assert.equal((await store.recentUnreflected(10, { domainId: "closed" })).length, 1);

      const ossOld = await store.ingest({
        kind: "fact",
        payload: { text: "old oss" },
        searchText: "old oss",
        eventTime: T0,
        domainId: "oss",
      });
      await store.ingest({
        kind: "fact",
        payload: { text: "old closed" },
        searchText: "old closed",
        eventTime: T0,
        domainId: "closed",
      });
      const result = await store.maintenance({
        now: T0 + 100 * DAY_MS,
        domainId: "oss",
      });
      assert.equal(result.decayed, 2);
      assert.equal(
        (await store.list({ domainId: "oss", lifecycles: ["decayed"] })).some(
          (event) => event.memoryId === ossOld.event.memoryId,
        ),
        true,
      );
      assert.equal(
        (await store.list({ domainId: "closed", lifecycles: ["active"] })).length,
        2,
      );
    } finally {
      await store.close();
    }
  });
}

test("sqlite: memory domain filtering happens before LIMIT so other domains cannot starve it", async () => {
  const store = new SqliteMemoryStore(":memory:", { now: () => T0 });
  try {
    await store.ingest({
      kind: "fact",
      payload: { text: "needle oss" },
      searchText: "sharedneedle oss",
      eventTime: T0,
      domainId: "oss",
    });
    for (let index = 0; index < 205; index += 1) {
      await store.ingest({
        kind: "fact",
        payload: { text: `needle closed ${index}` },
        searchText: `sharedneedle closed ${index}`,
        eventTime: T0 + index + 1,
        domainId: "closed",
      });
    }
    const hits = await store.retrieve({ text: "sharedneedle", domainId: "oss", limit: 1 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.event.domainId, "oss");
    const listed = await store.list({ domainId: "oss", limit: 1 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.domainId, "oss");
  } finally {
    await store.close();
  }
});

for (const storeCase of experienceCases()) {
  test(`${storeCase.name}: experience search, list, export and dedupe are per domain`, async () => {
    const store = await storeCase.create();
    try {
      const oss = await store.remember({
        situation: "same situation",
        lesson: "oss lesson",
        domainId: "oss",
      });
      const closed = await store.remember({
        situation: "same situation",
        lesson: "closed lesson",
        domainId: "closed",
      });
      assert.equal(oss.created, true);
      assert.equal(closed.created, true);
      assert.notEqual(oss.experience.experienceId, closed.experience.experienceId);
      const merged = await store.remember({
        situation: "same situation",
        lesson: "oss again",
        domainId: "oss",
      });
      assert.equal(merged.created, false);
      assert.equal(merged.experience.experienceId, oss.experience.experienceId);

      const ossHits = await store.search({ situation: "same situation", domainId: "oss" });
      assert.equal(ossHits.length, 1);
      assert.equal(ossHits[0]?.experience.domainId, "oss");
      assert.equal(
        (await store.search({ situation: "same situation", domainId: "closed" })).length,
        1,
      );
      assert.equal((await store.search({ situation: "same situation" })).length, 0);
      assert.equal(
        (await store.search({ situation: "same situation", allDomains: true })).length,
        2,
      );
      assert.equal((await store.list({ domainId: "oss" })).length, 1);
      assert.equal((await store.list({ allDomains: true })).length, 2);
      assert.equal((await store.list()).length, 0);

      const exported: string[] = [];
      for await (const line of store.exportJsonl({ domainId: "closed" })) exported.push(line);
      assert.equal(exported.length, 1);
      assert.match(exported[0] ?? "", /"domainId":"closed"/);
    } finally {
      await store.close();
    }
  });

  test(`${storeCase.name}: experience externalId and experienceId collisions across domains fail closed`, async () => {
    const store = await storeCase.create();
    try {
      const first = await store.remember({
        situation: "ext situation",
        lesson: "a",
        externalId: "exp-ext-1",
        domainId: "oss",
      });
      assert.equal(first.created, true);
      const replay = await store.remember({
        situation: "other situation",
        lesson: "b",
        externalId: "exp-ext-1",
        domainId: "oss",
      });
      assert.equal(replay.created, false);
      assert.equal(replay.experience.experienceId, first.experience.experienceId);
      await assert.rejects(
        store.remember({
          situation: "other situation",
          lesson: "c",
          externalId: "exp-ext-1",
          domainId: "closed",
        }),
        /another domain/,
      );
      await assert.rejects(
        store.remember({
          experienceId: first.experience.experienceId,
          situation: "x",
          lesson: "y",
          domainId: "closed",
        }),
        /another domain/,
      );
      await assert.rejects(
        store.transition(first.experience.experienceId, "soft_deleted", { domainId: "closed" }),
        /not found/,
      );
      await assert.rejects(
        store.feedback({
          experienceId: first.experience.experienceId,
          success: true,
          domainId: "closed",
        }),
        /not found/,
      );
    } finally {
      await store.close();
    }
  });

  test(`${storeCase.name}: experience maintenance stays inside one domain`, async () => {
    const store = await storeCase.create();
    try {
      const oss = await store.remember({
        situation: "maintenance oss",
        lesson: "oss lesson",
        domainId: "oss",
      });
      await store.remember({
        situation: "maintenance closed",
        lesson: "closed lesson",
        domainId: "closed",
      });
      for (let index = 0; index < 5; index += 1) {
        await store.feedback({
          experienceId: oss.experience.experienceId,
          success: false,
          domainId: "oss",
        });
      }
      const result = await store.maintenance({ domainId: "oss" });
      assert.equal(result.deprecated, 1);
      assert.equal(
        (await store.list({ domainId: "oss", lifecycle: ["deprecated"] })).length,
        1,
      );
      assert.equal(
        (await store.list({ domainId: "closed", lifecycle: ["active"] })).length,
        1,
      );
    } finally {
      await store.close();
    }
  });
}

test("sqlite: experience domain filtering happens before LIMIT", async () => {
  const store = new SqliteExperienceStore(":memory:", { now: () => T0 });
  try {
    await store.remember({
      situation: "shared experience needle oss",
      lesson: "oss lesson",
      eventTime: T0,
      domainId: "oss",
    });
    for (let index = 0; index < 205; index += 1) {
      await store.remember({
        situation: `shared experience needle closed ${index}`,
        lesson: "closed lesson",
        eventTime: T0 + index + 1,
        domainId: "closed",
      });
    }
    const hits = await store.search({
      situation: "shared experience needle",
      domainId: "oss",
      limit: 1,
    });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.experience.domainId, "oss");
    const listed = await store.list({ domainId: "oss", limit: 1 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.domainId, "oss");
  } finally {
    await store.close();
  }
});

test("episode reads, forget, export and reflection stay inside one domain", async () => {
  const store = new SqliteEpisodeStore(":memory:", { now: () => T0 });
  try {
    const oss = await store.record({
      sessionId: "s-oss",
      turn: 1,
      transcript: [],
      startedAt: T0,
      endedAt: T0 + 1,
      domainId: "oss",
    });
    const closed = await store.record({
      sessionId: "s-closed",
      turn: 1,
      transcript: [],
      startedAt: T0,
      endedAt: T0 + 1,
      domainId: "closed",
    });
    assert.equal(oss.domainId, "oss");
    await assert.rejects(
      store.record({
        sessionId: "s-oss",
        turn: 1,
        transcript: [],
        startedAt: T0,
        endedAt: T0 + 1,
        domainId: "closed",
      }),
      /another domain/,
    );

    assert.equal((await store.list({ domainId: "oss" })).episodes.length, 1);
    assert.equal((await store.list({ domainId: "closed" })).episodes.length, 1);
    assert.equal((await store.list({ allDomains: true })).episodes.length, 2);
    assert.equal((await store.list()).episodes.length, 0);
    assert.equal(await store.get(oss.episodeId, { domainId: "closed" }), undefined);
    assert.equal((await store.get(oss.episodeId, { domainId: "oss" }))?.domainId, "oss");

    assert.deepEqual(
      await store.unforgottenIds([oss.episodeId, closed.episodeId], { domainId: "oss" }),
      [oss.episodeId],
    );
    await store.markAttempt([closed.episodeId], { domainId: "oss" });
    assert.equal(await store.countAbandoned(1, { domainId: "closed" }), 0);
    await store.markAttempt([closed.episodeId], { domainId: "closed" });
    assert.equal(await store.countAbandoned(1, { domainId: "closed" }), 1);
    assert.equal(await store.countAbandoned(1, { domainId: "oss" }), 0);

    await store.markReflected([closed.episodeId], { domainId: "oss" });
    assert.equal(
      (await store.recentUnreflected(10, 5, { domainId: "closed" })).length,
      1,
    );
    await store.markReflected([closed.episodeId], { domainId: "closed" });
    assert.equal(
      (await store.recentUnreflected(10, 5, { domainId: "closed" })).length,
      0,
    );
    assert.equal((await store.recentUnreflected(10, 5, { domainId: "oss" })).length, 1);

    await assert.rejects(store.forget(oss.episodeId, { domainId: "closed" }), /not found/);
    const forgotten = await store.forget(oss.episodeId, { domainId: "oss" });
    assert.equal(forgotten.episode.domainId, "oss");
    assert.equal((await store.list({ domainId: "oss", includeForgotten: true })).episodes.length, 1);

    const exported: string[] = [];
    for await (const line of store.exportJsonl({
      domainId: "closed",
      includeForgotten: true,
    })) {
      exported.push(line);
    }
    assert.equal(exported.length, 1);
    assert.match(exported[0] ?? "", /"domainId":"closed"/);
  } finally {
    await store.close();
  }
});

test("episode pruning is domain-scoped", async () => {
  const store = new SqliteEpisodeStore(":memory:", { now: () => T0 });
  try {
    const oss = await store.record({
      sessionId: "prune-oss",
      turn: 1,
      transcript: [],
      startedAt: T0,
      endedAt: T0 + 1,
      domainId: "oss",
    });
    const closed = await store.record({
      sessionId: "prune-closed",
      turn: 1,
      transcript: [],
      startedAt: T0,
      endedAt: T0 + 1,
      domainId: "closed",
    });
    await store.markReflected([oss.episodeId], { domainId: "oss" });
    await store.markReflected([closed.episodeId], { domainId: "closed" });
    assert.equal(await store.pruneReflected(1_000, T0 + 10_000, { domainId: "oss" }), 1);
    assert.equal((await store.list({ domainId: "oss", includeForgotten: true })).episodes.length, 0);
    assert.equal(
      (await store.list({ domainId: "closed", includeForgotten: true })).episodes.length,
      1,
    );
  } finally {
    await store.close();
  }
});

test("task list, dedupe, and domain fields are domain-scoped", async () => {
  const store = new SqliteTaskStore(":memory:", { now: () => T0, leaseTtlMs: 60_000 });
  try {
    const oss = await store.submit({
      agentId: "agent-a",
      objective: "oss task",
      domainId: "oss",
      dedupeKey: "key-1",
    });
    const closed = await store.submit({
      agentId: "agent-a",
      objective: "closed task",
      domainId: "closed",
      dedupeKey: "key-2",
    });
    assert.equal(oss.domainId, "oss");
    assert.equal(closed.domainId, "closed");
    assert.deepEqual(
      (await store.list({ domainId: "oss" })).map((task) => task.objective),
      ["oss task"],
    );
    assert.deepEqual(
      (await store.list({ domainId: "closed" })).map((task) => task.objective),
      ["closed task"],
    );
    assert.equal((await store.list({ allDomains: true })).length, 2);
    assert.equal((await store.list()).length, 0);
    assert.equal((await store.get(oss.taskId))?.domainId, "oss");

    await assert.rejects(
      store.submit({
        agentId: "agent-a",
        objective: "cross-domain duplicate",
        domainId: "closed",
        dedupeKey: "key-1",
      }),
      /another domain/,
    );
    const replay = await store.submit({
      agentId: "agent-a",
      objective: "same-domain replay",
      domainId: "oss",
      dedupeKey: "key-1",
    });
    assert.equal(replay.taskId, oss.taskId);
  } finally {
    await store.close();
  }
});

test("sqlite: task domain filtering happens before LIMIT", async () => {
  const store = new SqliteTaskStore(":memory:", { now: () => T0, leaseTtlMs: 60_000 });
  try {
    await store.submit({ agentId: "agent-a", objective: "oss task", domainId: "oss" });
    for (let index = 0; index < 205; index += 1) {
      await store.submit({
        agentId: "agent-a",
        objective: `closed task ${index}`,
        domainId: "closed",
      });
    }
    const listed = await store.list({ domainId: "oss", limit: 1 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.domainId, "oss");
  } finally {
    await store.close();
  }
});

test("permission_usage records and filters by the task domain", async () => {
  const store = new SqlitePermissionStore(":memory:", { now: () => T0 });
  try {
    const request = store.authorize({
      taskId: "task-1",
      leaseId: "lease-1",
      clientRequestId: "client-1",
      sessionId: "session-1",
      deviceId: "device-1",
      capability: "shell",
      intent: { what: "run a command", why: "test" },
      requested: "permanent",
      domainId: "oss",
    });
    assert.equal(request.status, "pending");
    store.answer({
      requestId: request.requestId as string,
      decision: "grant",
      kind: "permanent",
      actor: "human",
      approvalId: "approval-1",
    });
    const waited = store.wait({
      requestId: request.requestId as string,
      taskId: "task-1",
      leaseId: "lease-1",
      domainId: "oss",
    });
    assert.equal(waited.status, "granted");
    const ossUsage = store.usage("session-1", { domainId: "oss" });
    assert.equal(ossUsage.length, 1);
    assert.equal(ossUsage[0]?.domainId, "oss");
    assert.equal(store.usage("session-1", { domainId: "closed" }).length, 0);
    assert.equal(store.usage("session-1", { allDomains: true }).length, 1);
    assert.equal(store.usage("session-1").length, 0);

    const defaultRequest = store.authorize({
      taskId: "task-2",
      leaseId: "lease-2",
      clientRequestId: "client-2",
      sessionId: "session-2",
      deviceId: "device-1",
      capability: "shell",
      intent: { what: "run a command", why: "test" },
      requested: "permanent",
    });
    store.answer({
      requestId: defaultRequest.requestId as string,
      decision: "grant",
      kind: "permanent",
      actor: "human",
      approvalId: "approval-2",
    });
    const defaultWait = store.wait({
      requestId: defaultRequest.requestId as string,
      taskId: "task-2",
      leaseId: "lease-2",
    });
    assert.equal(defaultWait.status, "granted");
    assert.equal(store.usage("session-2").length, 1);
    assert.equal(store.usage("session-2")[0]?.domainId, "default");
  } finally {
    store.close();
  }
});
