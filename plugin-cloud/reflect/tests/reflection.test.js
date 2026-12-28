import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SqliteEpisodeStore } from "@astronexus/dsh-domain/episode/sqlite-store.ts";
import { SqliteExperienceStore } from "@astronexus/dsh-domain/experience/sqlite-store.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";
import { apply as applyMemory } from "@astronexus/dsh-plugin-memory";
import { parseReflectionOutput, reflectOnce } from "@astronexus/dsh-plugin-reflect";

const OUTPUT = JSON.stringify({
  knowledge: [{ kind: "fact", text: "部署端口是 3080" }],
  experience: [
    {
      situation: "部署后端口冲突",
      action: "先查占用端口的进程",
      outcome: "发现旧实例未退出",
      lesson: "部署前先确认旧实例已停止",
      conditions: ["部署"],
      tags: ["ops", "port"],
    },
  ],
});

function fakeContext(chunks) {
  return {
    agentDefaultModel: {
      currentSelection: () => ({ provider: "mock", model: "mock-model" }),
    },
    llm: {
      stream(options) {
        assert.equal(options.provider, "mock");
        assert.equal(options.model, "mock-model");
        assert.match(String(options.system), /memory distiller/);
        return (async function* () {
          for (const chunk of chunks) yield chunk;
        })();
      },
    },
  };
}

function chunked(text) {
  const pieces = [];
  for (let index = 0; index < text.length; index += 40) {
    pieces.push({ type: "text-delta", index: 0, text: text.slice(index, index + 40) });
  }
  pieces.push({ type: "finish", reason: "stop" });
  return pieces;
}

async function createStores() {
  const memory = new SqliteMemoryStore(":memory:");
  const experience = new SqliteExperienceStore(":memory:");
  const episodes = new SqliteEpisodeStore(":memory:");
  return { memory, experience, episodes };
}

test("reflectOnce distills knowledge and experience from episodes", async () => {
  const stores = await createStores();
  try {
    const episode = await stores.episodes.record({
      sessionId: "session-a",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [
        { role: "user", text: "部署后端口冲突了", seq: 1 },
        { role: "assistant", text: "先查占用端口的进程", seq: 2 },
      ],
    });

    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(result.episodes, 1);
    assert.equal(result.knowledge, 1);
    assert.equal(result.experience, 1);

    const knowledge = await stores.memory.retrieve({ text: "3080" });
    assert.equal(knowledge.length, 1);
    const experience = await stores.experience.search({ situation: "端口冲突" });
    assert.equal(experience.length, 1);
    assert.equal(experience[0]?.experience.tags.includes("ops"), true);

    assert.equal((await stores.episodes.recentUnreflected()).length, 0);
    assert.equal(episode.episodeId > 0, true);

    const second = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(second.episodes, 0);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce excludes forgotten episodes and keeps already-distilled records", async () => {
  const stores = await createStores();
  try {
    const first = await stores.episodes.record({
      sessionId: "session-forget-a",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [
        { role: "user", text: "部署后端口冲突了", seq: 1 },
        { role: "assistant", text: "先查占用端口的进程", seq: 2 },
      ],
    });
    const reflected = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(reflected.knowledge, 1);
    assert.equal(reflected.experience, 1);
    const memoryBefore = (await stores.memory.list({ limit: 100 })).length;
    const experienceBefore = (await stores.experience.list({ limit: 100 })).length;

    await stores.episodes.forget(first.episodeId, { reason: "owner cleanup" });
    assert.equal((await stores.episodes.get(first.episodeId))?.lifecycle, "soft_deleted");
    // Forget only removes the raw transcript; derived records have independent lifecycles.
    assert.equal((await stores.memory.list({ limit: 100 })).length, memoryBefore);
    assert.equal((await stores.experience.list({ limit: 100 })).length, experienceBefore);

    const pending = await stores.episodes.record({
      sessionId: "session-forget-b",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "这条还没有反思", seq: 1, source: "human" }],
    });
    await stores.episodes.forget(pending.episodeId);

    const after = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(after.episodes, 0);
    assert.equal(after.knowledge, 0);
    assert.equal(after.experience, 0);
    assert.equal((await stores.memory.list({ limit: 100 })).length, memoryBefore);
    assert.equal((await stores.experience.list({ limit: 100 })).length, experienceBefore);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce abandons a batch when an episode is forgotten mid-flight", async () => {
  const stores = await createStores();
  try {
    const episode = await stores.episodes.record({
      sessionId: "session-race",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [
        { role: "user", text: "部署后端口冲突了", seq: 1 },
        { role: "assistant", text: "先查占用端口的进程", seq: 2 },
      ],
    });
    const episodes = new Proxy(stores.episodes, {
      get(target, property) {
        if (property === "recentUnreflected") {
          return async (...args) => {
            const batch = await target.recentUnreflected(...args);
            for (const row of batch) {
              await target.forget(row.episodeId, { reason: "forgotten while reflecting" });
            }
            return batch;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), { ...stores, episodes });
    assert.equal(result.skipped, "forgotten");
    assert.equal(result.knowledge, 0);
    assert.equal(result.experience, 0);
    assert.equal((await stores.memory.list({ limit: 10 })).length, 0);
    assert.equal((await stores.experience.list({ limit: 10 })).length, 0);
    const tombstone = await stores.episodes.get(episode.episodeId);
    assert.equal(tombstone?.lifecycle, "soft_deleted");
    assert.equal(tombstone?.reflectedAt, null);
    assert.equal(tombstone?.attempts, 0);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce attributes knowledge and experience to source episodes and project scope", async () => {
  const stores = await createStores();
  try {
    const episode = await stores.episodes.record({
      sessionId: "session-scope",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [
        { role: "user", text: "部署后端口冲突了", seq: 1 },
        { role: "assistant", text: "先查占用端口的进程", seq: 2 },
      ],
    });

    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores, { projectId: "p1" });
    assert.equal(result.knowledge, 1);
    assert.equal(result.experience, 1);

    const knowledge = await stores.memory.retrieve({ text: "3080", projectId: "p1" });
    assert.equal(knowledge.length, 1);
    assert.equal(knowledge[0]?.event.sourceRef, `episode:${episode.episodeId}`);
    assert.equal(knowledge[0]?.event.projectId, "p1");
    assert.equal(knowledge[0]?.event.visibility, "project");
    // A different project (or an unscoped caller) must not see project-scoped reflection output.
    assert.equal((await stores.memory.retrieve({ text: "3080" })).length, 0);

    const experience = await stores.experience.search({ situation: "端口冲突", projectId: "p1" });
    assert.equal(experience.length, 1);
    assert.deepEqual(experience[0]?.experience.sourceRefs, [`episode:${episode.episodeId}`]);
    assert.equal(experience[0]?.experience.projectId, "p1");
    assert.equal(experience[0]?.experience.visibility, "project");
    assert.equal((await stores.experience.search({ situation: "端口冲突" })).length, 0);
  } finally {
    await Promise.all([stores.memory.close(), stores.experience.close(), stores.episodes.close()]);
  }
});

test("reflectOnce only reads episodes visible to its project scope", async () => {
  const stores = await createStores();
  try {
    const scopeFor = (sessionId, scope) =>
      stores.episodes.record({
        sessionId,
        turn: 1,
        startedAt: 1,
        endedAt: 2,
        source: "human",
        transcript: [
          { role: "user", text: `scope test ${sessionId}`, seq: 1, source: "human" },
          { role: "assistant", text: "ok", seq: 2 },
        ],
        ...scope,
      });
    await scopeFor("s-p1", { projectId: "p1", visibility: "project" });
    const other = await scopeFor("s-p2", { projectId: "p2", visibility: "project" });
    await scopeFor("s-global", { projectId: "p2", visibility: "global" });
    await scopeFor("s-unscoped", {});

    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores, { projectId: "p1" });
    assert.equal(result.episodes, 3);
    assert.equal((await stores.episodes.recentUnreflected()).length, 1);
    const remaining = await stores.episodes.recentUnreflected();
    assert.equal(remaining[0]?.episodeId, other.episodeId);
    assert.equal(remaining[0]?.projectId, "p2");

    // Unscoped readers still see every unreflected episode (backward compatible).
    const unscoped = await reflectOnce(fakeContext(chunked(OUTPUT)), stores, {});
    assert.equal(unscoped.episodes, 1);
    assert.equal((await stores.episodes.recentUnreflected()).length, 0);
  } finally {
    await Promise.all([stores.memory.close(), stores.experience.close(), stores.episodes.close()]);
  }
});

test("reflectOnce leaves episodes unreflected when the model call fails", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-b",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "需要重试", seq: 1 }],
    });
    const ctx = {
      agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "m" }) },
      llm: {
        stream() {
          throw new Error("provider down");
        },
      },
    };
    const result = await reflectOnce(ctx, stores);
    assert.equal(result.skipped, "llm-error");
    assert.equal((await stores.episodes.recentUnreflected()).length, 1);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce dedupes existing knowledge and experience", async () => {
  const stores = await createStores();
  try {
    await stores.memory.ingest({
      kind: "fact",
      payload: { text: "部署端口是 3080" },
      searchText: "部署端口是 3080",
      sourceRef: "session-c:1",
    });
    await stores.experience.remember({
      situation: "部署后端口冲突",
      lesson: "部署前先确认旧实例已停止",
    });
    await stores.episodes.record({
      sessionId: "session-c",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "端口冲突", seq: 1 }],
    });

    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(result.knowledge, 0);
    assert.equal(result.experience, 0);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce keeps episodes when the model streams no text", async () => {
  const stores = await createStores();
  try {
    const episode = await stores.episodes.record({
      sessionId: "session-d",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "生产库密码在 1Password", seq: 1 }],
    });

    // A provider that emits only reasoning chunks: nothing usable reaches the transcript.
    const ctx = {
      agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "m" }) },
      llm: {
        stream() {
          return (async function* () {
            yield { type: "reasoning-delta", index: 0, text: "thinking…" };
            yield { type: "finish", reason: "stop" };
          })();
        },
      },
    };

    const result = await reflectOnce(ctx, stores);
    assert.equal(result.skipped, "empty-output");
    assert.equal(result.knowledge, 0);

    const pending = await stores.episodes.recentUnreflected();
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.episodeId, episode.episodeId);
    assert.equal(pending[0]?.attempts, 1);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce retries unparseable output instead of dropping the episode", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-e",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "需要重试", seq: 1 }],
    });

    const result = await reflectOnce(fakeContext(chunked("sorry, I cannot help with that")), stores);
    assert.equal(result.skipped, "unparseable");
    assert.equal(result.abandoned, 0);

    const pending = await stores.episodes.recentUnreflected();
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.attempts, 1);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce accepts a well-formed empty result and closes the episode", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-f",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "只是打个招呼", seq: 1 }],
    });

    const result = await reflectOnce(
      fakeContext(chunked('{"knowledge":[],"experience":[]}')),
      stores,
    );
    assert.equal(result.skipped, undefined);
    assert.equal(result.knowledge, 0);
    assert.equal(result.experience, 0);
    assert.equal((await stores.episodes.recentUnreflected()).length, 0);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("reflectOnce gives up on an unusable episode after the attempt cap", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-g",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "永远无法蒸馏", seq: 1 }],
    });

    const junk = fakeContext(chunked("still not json"));
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const result = await reflectOnce(junk, stores, { maxAttempts: 2 });
      assert.equal(result.skipped, "unparseable");
    }

    // Cap reached: the queue moves on, and the abandonment is reportable.
    const result = await reflectOnce(junk, stores, { maxAttempts: 2 });
    assert.equal(result.episodes, 0);
    assert.equal(await stores.episodes.countAbandoned(2), 1);
    assert.equal((await stores.episodes.recentUnreflected(20, 2)).length, 0);
  } finally {
    await stores.memory.close();
    await stores.experience.close();
    await stores.episodes.close();
  }
});

test("parseReflectionOutput handles fences, legacy arrays, and invalid entries", () => {
  const fenced = parseReflectionOutput(
    '```json\n{"knowledge":[{"kind":"fact","text":"a"},{"kind":"nope","text":"x"}],"experience":[{"situation":"s","lesson":"l"}]}\n```',
  );
  assert.deepEqual(fenced.knowledge, [{ kind: "fact", text: "a" }]);
  assert.deepEqual(fenced.experience, [
    {
      situation: "s",
      action: "",
      outcome: "",
      lesson: "l",
      conditions: [],
      tags: [],
    },
  ]);

  const legacy = parseReflectionOutput('[{"kind":"preference","text":"dark mode"}]');
  assert.deepEqual(legacy.knowledge, [{ kind: "preference", text: "dark mode" }]);
  assert.deepEqual(legacy.experience, []);

  assert.deepEqual(parseReflectionOutput("not json"), { knowledge: [], experience: [] });
});

test("a provider error in the finish chunk does not spend an attempt", async () => {
  // 适配器把路由/传输错误放进 finish 块而不是抛出。那不是「模型吐了空」，
  // 按空输出处理会把好好的 episode 记成失败，最终被尝试次数上限丢掉。
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-a",
      turn: 1,
      transcript: [{ role: "user", text: "这个仓库用 pnpm" }],
      startedAt: 1,
      endedAt: 2,
    });
    const ctx = fakeContext([
      {
        type: "finish",
        reason: { kind: "error", failure: { message: "no adapter registered", code: "NO_ADAPTER" } },
      },
    ]);
    const result = await reflectOnce(ctx, stores, {});
    assert.equal(result.skipped, "llm-error");
    const pending = await stores.episodes.recentUnreflected(5, 5);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].attempts, 0, "a transport failure must not consume an attempt");
  } finally {
    await Promise.all([stores.memory.close(), stores.experience.close(), stores.episodes.close()]);
  }
});

test("the reflection call carries a session id for providers that route by session", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "session-abc",
      turn: 1,
      transcript: [{ role: "user", text: "这个仓库用 pnpm" }],
      startedAt: 1,
      endedAt: 2,
    });
    let seen;
    const ctx = {
      agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "mock-model" }) },
      llm: {
        stream(options) {
          seen = options;
          return (async function* () {
            yield { type: "text-delta", index: 0, text: '{"knowledge":[],"experience":[]}' };
            yield { type: "finish", reason: "stop" };
          })();
        },
      },
    };
    await reflectOnce(ctx, stores, {});
    assert.equal(seen?.sessionId, "session-abc");
  } finally {
    await Promise.all([stores.memory.close(), stores.experience.close(), stores.episodes.close()]);
  }
});

/**
 * B3: after the 0.3 migration, memory still consumes the host's `session/event` feed
 * (`turn/start` → user/assistant messages → `turn/end`), writes the episode, and reflect distills
 * that episode into knowledge and experience. This is the event → episode → reflection chain
 * across the two plugins, with no DSH-host-specific shortcut.
 */
test("memory session/event feeds episodes and reflectOnce distills them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-event-chain-"));
  const dbPath = join(dir, "memory.db");
  const listeners = new Map();
  const disposers = [];
  const ctx = {
    systemPrompt: {
      context() {
        return () => {};
      },
    },
    tools: {
      register() {
        return () => {};
      },
    },
    provide() {
      return () => {};
    },
    get() {
      return undefined;
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  };
  let stores;
  try {
    applyMemory(ctx, { dbPath, bootTokenBudget: 200 });
    const listener = listeners.get("session/event");
    assert.equal(typeof listener, "function");
    const session = { id: "session-0.3-chain" };
    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: {
        role: "user",
        content: [{ type: "text", text: "部署后端口冲突，记住先查占用" }],
        source: { kind: "user" },
      },
    });
    listener(session, {
      type: "assistant/message",
      seq: 3,
      time: 12,
      data: { message: { content: [{ type: "text", text: "先查占用端口的进程再重试" }] } },
    });
    listener(session, { type: "turn/end", seq: 4, time: 13, data: { turn: 1 } });

    // memory records the episode fire-and-forget; wait for the row before reading it.
    const pending = await (async () => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const probe = new SqliteEpisodeStore(dbPath);
        const rows = await probe.recentUnreflected();
        await probe.close();
        if (rows.length > 0) return rows;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return [];
    })();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].sessionId, "session-0.3-chain");
    assert.equal(pending[0].turn, 1);
    assert.deepEqual(
      pending[0].transcript.map((message) => message.role),
      ["user", "assistant"],
    );

    stores = {
      memory: new SqliteMemoryStore(dbPath),
      experience: new SqliteExperienceStore(dbPath),
      episodes: new SqliteEpisodeStore(dbPath),
    };
    const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
    assert.equal(result.episodes, 1);
    assert.equal(result.knowledge, 1);
    assert.equal(result.experience, 1);
    assert.equal((await stores.memory.retrieve({ text: "3080" })).length, 1);
    assert.equal((await stores.experience.search({ situation: "端口冲突" })).length, 1);
    assert.equal((await stores.episodes.recentUnreflected()).length, 0);
  } finally {
    await Promise.all([
      stores?.memory.close?.(),
      stores?.experience.close?.(),
      stores?.episodes.close?.(),
    ]);
    for (const disposer of disposers.reverse()) disposer();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * D3 edge paths: real 0.3 session events carry tool calls/results and close turns with an
 * aborted/error reason. Tool events must stay out of the episode transcript, and a cancelled or
 * errored turn that already has user/assistant text must still be recorded (the transcript is the
 * only copy reflection can consume; dropping it loses the turn for good).
 */
test("memory session/event chain records aborted and errored turns and ignores tool events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-event-edge-"));
  const dbPath = join(dir, "memory.db");
  const harness = sessionEventHarness();
  try {
    applyMemory(harness.ctx, { dbPath, bootTokenBudget: 200 });
    const listener = harness.listeners.get("session/event");
    assert.equal(typeof listener, "function");
    const session = { id: "session-0.3-edge" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: {
        role: "user",
        content: [{ type: "text", text: "部署后端口冲突了，先查占用" }],
        source: { kind: "user" },
      },
    });
    listener(session, {
      type: "tool/call",
      seq: 3,
      time: 12,
      data: { turn: 1, step: 1, callId: "call-1", name: "bash", arguments: "{}" },
    });
    listener(session, {
      type: "assistant/message",
      seq: 4,
      time: 13,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "先查占用端口的进程" }],
        },
        stream: [],
      },
    });
    listener(session, {
      type: "tool/result",
      seq: 5,
      time: 14,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "tool",
          content: [{ type: "text", text: "工具输出：没有监听进程" }],
          source: { kind: "tool", toolName: "bash", toolCallId: "call-1" },
          toolCallId: "call-1",
        },
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 6,
      time: 15,
      data: { turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } },
    });

    listener(session, { type: "turn/start", seq: 7, time: 16, data: { turn: 2 } });
    listener(session, {
      type: "user/message",
      seq: 8,
      time: 17,
      data: {
        role: "user",
        content: [{ type: "text", text: "再试一次端口冲突排查" }],
        source: { kind: "user" },
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 9,
      time: 18,
      data: {
        turn: 2,
        reason: { kind: "error", error: { message: "provider down", code: "UNKNOWN" } },
      },
    });

    const pending = await waitForEpisodes(dbPath, 2);
    assert.equal(pending.length, 2);
    assert.deepEqual(
      pending.map((episode) => episode.turn),
      [1, 2],
    );
    assert.deepEqual(
      pending[0]?.transcript.map((message) => message.role),
      ["user", "assistant"],
    );
    assert.deepEqual(
      pending[0]?.transcript.map((message) => message.text),
      ["部署后端口冲突了，先查占用", "先查占用端口的进程"],
    );
    assert.equal(
      pending[0]?.transcript.some((message) => message.text.includes("工具输出")),
      false,
    );
    assert.deepEqual(
      pending[1]?.transcript.map((message) => message.role),
      ["user"],
    );

    harness.dispose();
    const stores = {
      memory: new SqliteMemoryStore(dbPath),
      experience: new SqliteExperienceStore(dbPath),
      episodes: new SqliteEpisodeStore(dbPath),
    };
    try {
      const result = await reflectOnce(fakeContext(chunked(OUTPUT)), stores);
      assert.equal(result.episodes, 2);
      assert.equal(result.knowledge, 1);
      assert.equal(result.experience, 1);
      assert.equal((await stores.memory.retrieve({ text: "3080" })).length, 1);
      assert.equal((await stores.experience.search({ situation: "端口冲突" })).length, 1);
      assert.equal((await stores.episodes.recentUnreflected()).length, 0);
    } finally {
      await Promise.all([
        stores.memory.close(),
        stores.experience.close(),
        stores.episodes.close(),
      ]);
    }
  } finally {
    harness.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reflectOnce excludes non-human user messages by default and can opt in", async () => {
  const memory = new SqliteMemoryStore(":memory:");
  const experience = new SqliteExperienceStore(":memory:");
  const episodes = new SqliteEpisodeStore(":memory:");
  const prompts = [];
  const ctx = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: "mock", model: "mock-model" }),
    },
    llm: {
      stream(options) {
        prompts.push(options.messages[0].content[0].text);
        return (async function* () {
          yield {
            type: "text-delta",
            text: JSON.stringify({ knowledge: [], experience: [] }),
          };
          yield { type: "finish", reason: "stop" };
        })();
      },
    },
  };
  try {
    await episodes.record({
      sessionId: "s-mixed",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      source: "human",
      transcript: [
        { role: "user", text: "SYNTHETIC_GOAL_TEXT", seq: 1, source: "goal" },
        { role: "user", text: "HUMAN_PROMPT_TEXT", seq: 2, source: "human" },
        { role: "assistant", text: "ASSISTANT_REPLY_TEXT", seq: 3 },
      ],
    });
    const first = await reflectOnce(ctx, { memory, experience, episodes }, {});
    assert.equal(first.episodes, 1);
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0], /SYNTHETIC_GOAL_TEXT/);
    assert.match(prompts[0], /HUMAN_PROMPT_TEXT/);
    assert.match(prompts[0], /ASSISTANT_REPLY_TEXT/);

    await episodes.record({
      sessionId: "s-goal-only",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      source: "goal",
      transcript: [
        { role: "user", text: "GOAL_ONLY_TEXT", seq: 1, source: "goal" },
        { role: "assistant", text: "GOAL_REPLY_TEXT", seq: 2 },
      ],
    });
    await reflectOnce(
      ctx,
      { memory, experience, episodes },
      { includeNonHumanSources: true },
    );
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /GOAL_ONLY_TEXT/);

    await episodes.record({
      sessionId: "s-legacy",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      transcript: [{ role: "user", text: "UNSOURCED_LEGACY_TEXT", seq: 1 }],
    });
    await reflectOnce(ctx, { memory, experience, episodes }, {});
    assert.equal(prompts.length, 3);
    assert.doesNotMatch(prompts[2], /UNSOURCED_LEGACY_TEXT/);
  } finally {
    await Promise.all([memory.close(), experience.close(), episodes.close()]);
  }
});

/** A minimal in-memory host for the memory plugin's session/event listener. */
function sessionEventHarness() {
  const listeners = new Map();
  const disposers = [];
  const ctx = {
    systemPrompt: {
      context() {
        return () => {};
      },
    },
    tools: {
      register() {
        return () => {};
      },
    },
    provide() {
      return () => {};
    },
    get() {
      return undefined;
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  };
  return {
    ctx,
    listeners,
    dispose() {
      for (const disposer of disposers.reverse()) disposer();
    },
  };
}

/** Poll the shared SQLite file until memory's fire-and-forget episode rows have landed. */
async function waitForEpisodes(dbPath, expected, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    const probe = new SqliteEpisodeStore(dbPath);
    try {
      rows = await probe.recentUnreflected();
    } finally {
      await probe.close();
    }
    if (rows.length >= expected) return rows;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return rows;
}

test("reflectOnce includes mechanical end reason and tool outcomes in the prompt", async () => {
  const memory = new SqliteMemoryStore(":memory:");
  const experience = new SqliteExperienceStore(":memory:");
  const episodes = new SqliteEpisodeStore(":memory:");
  const prompts = [];
  const ctx = {
    agentDefaultModel: {
      currentSelection: () => ({ provider: "mock", model: "mock-model" }),
    },
    llm: {
      stream(options) {
        prompts.push(options.messages[0].content[0].text);
        return (async function* () {
          yield {
            type: "text-delta",
            text: JSON.stringify({ knowledge: [], experience: [] }),
          };
          yield { type: "finish", reason: "stop" };
        })();
      },
    },
  };
  try {
    await episodes.record({
      sessionId: "s-meta",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      source: "human",
      transcript: [
        { role: "user", text: "检查配置", seq: 1, source: "human" },
        { role: "assistant", text: "工具报错了", seq: 2 },
      ],
      endReason: "error: step failed (E_TOOL)",
      toolOutcomes: [
        { tool: "shell", ok: true },
        { tool: "file_read", ok: false, code: "ENOENT", exitCode: 2, error: "no such file" },
      ],
    });
    const result = await reflectOnce(ctx, { memory, experience, episodes }, {});
    assert.equal(result.episodes, 1);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /end: error: step failed \(E_TOOL\)/);
    assert.match(prompts[0], /tools: shell ok; file_read failed\(code=ENOENT, exit=2, error=no such file\)/);
  } finally {
    await Promise.all([memory.close(), experience.close(), episodes.close()]);
  }
});

function reflectDomainService({ domains = [], defaultDomainId = "default" } = {}) {
  const definitions = new Map();
  for (const domain of [{ id: "default", autoMemory: true }, ...domains]) {
    definitions.set(domain.id, {
      id: domain.id,
      label: domain.id,
      description: "",
      defaultMode: "build",
      allowedModes: ["plan", "chat", "build"],
      agentPreset: null,
      permissionPreset: null,
      approvalPolicy: null,
      workspaceRoots: [],
      tools: { allow: [], deny: [] },
      autoMemory: domain.autoMemory !== false,
      archived: false,
    });
  }
  return {
    defaultDomainId,
    config: { defaultDomainId, domains: [...definitions.values()] },
    listDomains: () => [...definitions.values()],
    getDomain: (domainId) => definitions.get(domainId),
    sessionDomain: () => undefined,
  };
}

function reflectDomainContext(service, prompts) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: "mock", model: "mock-model" }) },
    llm: {
      stream(options) {
        prompts.push(options.messages[0].content[0].text);
        return (async function* () {
          for (const chunk of chunked(OUTPUT)) yield chunk;
        })();
      },
    },
    get(name) {
      return name === "astronexusDomains" ? service : undefined;
    },
  };
}

test("reflectOnce processes one domain per batch, never mixes transcripts, and writes with that domain", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "s-oss",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      domainId: "oss",
      transcript: [{ role: "user", text: "OSS 专属内容", seq: 1, source: "human" }],
    });
    await stores.episodes.record({
      sessionId: "s-closed",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      domainId: "closed",
      transcript: [{ role: "user", text: "CLOSED 专属内容", seq: 1, source: "human" }],
    });
    const service = reflectDomainService({
      domains: [{ id: "oss" }, { id: "closed" }],
    });
    const prompts = [];
    const ctx = reflectDomainContext(service, prompts);

    const oss = await reflectOnce(ctx, stores, { domainId: "oss" });
    assert.equal(oss.episodes, 1);
    assert.equal(oss.knowledge, 1);
    assert.equal(oss.experience, 1);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /OSS 专属内容/);
    assert.doesNotMatch(prompts[0], /CLOSED 专属内容/);
    assert.equal((await stores.memory.list({ domainId: "oss" })).length, 1);
    assert.equal((await stores.memory.list({ domainId: "closed" })).length, 0);
    assert.equal((await stores.experience.list({ domainId: "oss" })).length, 1);
    assert.equal((await stores.experience.list({ domainId: "closed" })).length, 0);
    assert.equal(
      (await stores.episodes.recentUnreflected(10, 5, { domainId: "closed" })).length,
      1,
    );

    const closed = await reflectOnce(ctx, stores, { domainId: "closed" });
    assert.equal(closed.episodes, 1);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /CLOSED 专属内容/);
    assert.doesNotMatch(prompts[1], /OSS 专属内容/);
    assert.equal((await stores.memory.list({ domainId: "closed" })).length, 1);
    assert.equal(
      (await stores.episodes.recentUnreflected(10, 5, { domainId: "closed" })).length,
      0,
    );
  } finally {
    await Promise.all([
      stores.memory.close(),
      stores.experience.close(),
      stores.episodes.close(),
    ]);
  }
});

test("reflectOnce auto-selects one eligible domain instead of mixing queues", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "s-oss",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      domainId: "oss",
      transcript: [{ role: "user", text: "OSS 自动选择", seq: 1, source: "human" }],
    });
    await stores.episodes.record({
      sessionId: "s-closed",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      domainId: "closed",
      transcript: [{ role: "user", text: "CLOSED 自动选择", seq: 1, source: "human" }],
    });
    const service = reflectDomainService({
      domains: [{ id: "oss" }, { id: "closed" }],
    });
    const prompts = [];
    const result = await reflectOnce(reflectDomainContext(service, prompts), stores, {});
    assert.equal(result.episodes, 1);
    assert.equal(prompts.length, 1);
    assert.equal(
      prompts[0].includes("OSS 自动选择") || prompts[0].includes("CLOSED 自动选择"),
      true,
    );
    assert.equal(
      prompts[0].includes("OSS 自动选择") && prompts[0].includes("CLOSED 自动选择"),
      false,
    );
    assert.equal(
      (await stores.episodes.recentUnreflected(10, 5, { allDomains: true })).length,
      1,
    );
  } finally {
    await Promise.all([
      stores.memory.close(),
      stores.experience.close(),
      stores.episodes.close(),
    ]);
  }
});

test("reflectOnce skips domains with autoMemory:false", async () => {
  const stores = await createStores();
  try {
    await stores.episodes.record({
      sessionId: "s-secrets",
      turn: 1,
      startedAt: 1,
      endedAt: 2,
      domainId: "secrets",
      transcript: [{ role: "user", text: "密钥域不应自动反思", seq: 1, source: "human" }],
    });
    const service = reflectDomainService({
      domains: [{ id: "oss" }, { id: "secrets", autoMemory: false }],
    });
    const prompts = [];
    const ctx = reflectDomainContext(service, prompts);

    const explicit = await reflectOnce(ctx, stores, { domainId: "secrets" });
    assert.equal(explicit.episodes, 0);
    assert.equal(explicit.skipped, "auto-memory-disabled");
    assert.equal(prompts.length, 0);
    assert.equal((await stores.memory.list({ domainId: "secrets" })).length, 0);
    assert.equal((await stores.experience.list({ domainId: "secrets" })).length, 0);

    const automatic = await reflectOnce(ctx, stores, {});
    assert.equal(automatic.episodes, 0);
    assert.equal(prompts.length, 0);
    assert.equal(
      (await stores.episodes.recentUnreflected(10, 5, { domainId: "secrets" })).length,
      1,
    );
  } finally {
    await Promise.all([
      stores.memory.close(),
      stores.experience.close(),
      stores.episodes.close(),
    ]);
  }
});
