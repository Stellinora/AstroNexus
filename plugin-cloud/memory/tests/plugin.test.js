import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SqliteEpisodeStore } from "@astronexus/dsh-domain/episode/sqlite-store.ts";
import { SqliteExperienceStore } from "@astronexus/dsh-domain/experience/sqlite-store.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";
import { apply } from "@astronexus/dsh-plugin-memory";

const OWNER_PATH = "/_astronexus/memory";
const OWNER_PEER = { principal: { kind: "owner" } };

function createContext() {
  const listeners = new Map();
  const disposers = [];
  const ctx = {
    listeners,
    systemPrompt: {
      specs: [],
      context(spec) {
        this.specs.push(spec);
        return () => {};
      },
    },
    tools: {
      defs: new Map(),
      register(definition) {
        this.defs.set(definition.name, definition);
        return () => this.defs.delete(definition.name);
      },
    },
    services: new Map(),
    provide(name, value) {
      this.services.set(name, value);
      return () => this.services.delete(name);
    },
    get(name) {
      return this.services.get(name);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    dispose() {
      for (const disposer of disposers.reverse()) disposer();
    },
  };
  return ctx;
}

function assistantMessage(content) {
  return { message: { content } };
}

function userMessage(content) {
  return { role: "user", content };
}

function bootSpec(ctx) {
  return ctx.systemPrompt.specs.find((spec) => spec.name === "astronexus-memory");
}

function experienceSpec(ctx) {
  return ctx.systemPrompt.specs.find((spec) => spec.name === "astronexus-experience");
}

test("memory plugin ingests user messages and records turn episodes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-plugin-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const listener = ctx.listeners.get("session/event");
    assert.equal(typeof listener, "function");
    const session = { id: "session-a" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: {
        ...userMessage([{ type: "text", text: "记住：端口是 3080" }]),
        source: { kind: "user" },
      },
    });
    await waitFor(() => bootSpec(ctx).text().includes("3080"));

    listener(session, {
      type: "assistant/message",
      seq: 3,
      time: 12,
      data: assistantMessage([{ type: "text", text: "已记录这条信息，稍后确认" }]),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.doesNotMatch(bootSpec(ctx).text(), /已记录这条信息/);

    listener(session, { type: "turn/end", seq: 4, time: 13, data: { turn: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 150));

    ctx.dispose();

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const pending = await episodes.recentUnreflected();
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.turn, 1);
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.role),
        ["user", "assistant"],
      );
    } finally {
      await episodes.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("auto facts skip questions and chit-chat but keep declarative statements", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-fact-filter-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 400 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-filter" };
    const cases = [
      "现在你能跨设备指派任务吗",
      "部署后端口冲突了，怎么处理？",
      "好的，谢谢，继续吧",
      "记住：用户不知道如何配置端口",
      "记住：部署时先停止旧实例",
    ];
    let seq = 1;
    for (const [index, text] of cases.entries()) {
      const turn = index + 1;
      listener(session, { type: "turn/start", seq: seq++, time: 10, data: { turn } });
      listener(session, {
        type: "user/message",
        seq: seq++,
        time: 11,
        data: {
          ...userMessage([{ type: "text", text }]),
          source: { kind: "user" },
        },
      });
      listener(session, { type: "turn/end", seq: seq++, time: 12, data: { turn } });
    }

    await waitFor(() => {
      const text = bootSpec(ctx).text();
      return text.includes("先停止旧实例") && text.includes("如何配置端口");
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const text = bootSpec(ctx).text();
    assert.match(text, /先停止旧实例/);
    assert.match(text, /如何配置端口/);
    assert.doesNotMatch(text, /指派任务/);
    assert.doesNotMatch(text, /怎么处理/);
    assert.doesNotMatch(text, /好的，谢谢/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory_remember rejects questions and oversized text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-remember-guard-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db") });
    const exec = { signal: new AbortController().signal };
    const remember = ctx.tools.defs.get("memory_remember");

    await assert.rejects(
      () => remember.execute({ text: "现在你能跨设备指派任务吗" }, exec),
      /rewrite the knowledge as a declarative statement/,
    );
    await assert.rejects(
      () => remember.execute({ text: "是否已经部署完成", kind: "fact" }, exec),
      /declarative statement/,
    );
    await assert.rejects(
      () => remember.execute({ text: "长".repeat(2001) }, exec),
      /longer than 2000 characters/,
    );

    const stored = await remember.execute({ text: "部署端口是 3080", kind: "fact" }, exec);
    assert.ok(stored.memoryId);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("boot hides legacy unscoped private memories when a project is configured", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-boot-scope-"));
  const dbPath = join(dir, "memory.db");
  const seed = new SqliteMemoryStore(dbPath);
  try {
    await seed.ingest({
      kind: "fact",
      payload: { text: "遗留无项目私有事实" },
      searchText: "遗留无项目私有事实",
    });
    await seed.ingest({
      kind: "fact",
      payload: { text: "全局共享事实" },
      searchText: "全局共享事实",
      visibility: "global",
    });
  } finally {
    await seed.close();
  }

  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 400, projectId: "p1" });
    const text = bootSpec(ctx).text();
    assert.match(text, /全局共享事实/);
    assert.doesNotMatch(text, /遗留无项目私有事实/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin records episode project scope from config", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-episode-scope-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200, projectId: "proj-a", visibility: "global" });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-scope" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: {
        ...userMessage([{ type: "text", text: "记住：作用域测试内容" }]),
        source: { kind: "user" },
      },
    });
    listener(session, { type: "turn/end", seq: 3, time: 12, data: { turn: 1 } });
    ctx.dispose();

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      let pending = [];
      for (let attempt = 0; attempt < 40; attempt += 1) {
        pending = await episodes.recentUnreflected();
        if (pending.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.projectId, "proj-a");
      assert.equal(pending[0]?.visibility, "global");
    } finally {
      await episodes.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin registers knowledge and experience tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-tools-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200 });
    const exec = { signal: new AbortController().signal };

    const remember = ctx.tools.defs.get("memory_remember");
    const search = ctx.tools.defs.get("memory_search");
    const correct = ctx.tools.defs.get("memory_correct");
    const list = ctx.tools.defs.get("memory_list");
    const forget = ctx.tools.defs.get("memory_forget");
    const episodeForget = ctx.tools.defs.get("episode_forget");
    const exportTool = ctx.tools.defs.get("memory_export");
    const statsTool = ctx.tools.defs.get("memory_stats");
    const expRemember = ctx.tools.defs.get("experience_remember");
    const expSearch = ctx.tools.defs.get("experience_search");
    const expFeedback = ctx.tools.defs.get("experience_feedback");
    const expForget = ctx.tools.defs.get("experience_forget");
    const expList = ctx.tools.defs.get("experience_list");
    const expExport = ctx.tools.defs.get("experience_export");
    for (const tool of [
      remember,
      search,
      correct,
      list,
      forget,
      episodeForget,
      exportTool,
      statsTool,
      expRemember,
      expSearch,
      expFeedback,
      expForget,
      expList,
      expExport,
    ]) {
      assert.equal(typeof tool?.execute, "function");
    }

    const stored = await remember.execute({ text: "端口是 3080", kind: "fact" }, exec);
    const found = await search.execute({ query: "3080" }, exec);
    assert.equal(found.hits.length, 1);
    assert.equal(found.hits[0].memoryId, stored.memoryId);

    const fixed = await correct.execute(
      { memoryId: stored.memoryId, text: "端口是 8080" },
      exec,
    );
    assert.equal(fixed.previousEventId, stored.eventId);
    assert.equal((await search.execute({ query: "3080" }, exec)).hits.length, 0);
    assert.equal((await search.execute({ query: "8080" }, exec)).hits.length, 1);

    const listed = await list.execute({}, exec);
    assert.equal(listed.items.length, 1);
    const forgotten = await forget.execute({ memoryId: stored.memoryId }, exec);
    assert.equal(forgotten.lifecycle, "soft_deleted");
    const stats = await statsTool.execute({}, exec);
    assert.equal(stats.totalEvents, 3);
    assert.equal(stats.active, 0);

    const experience = await expRemember.execute(
      {
        situation: "部署后端口冲突",
        action: "查占用端口的进程",
        outcome: "旧实例未退出",
        lesson: "部署前先停旧实例",
        tags: ["ops"],
      },
      exec,
    );
    assert.equal(experience.created, true);
    assert.equal(typeof experience.experienceId, "string");

    const expFound = await expSearch.execute({ situation: "端口冲突" }, exec);
    assert.equal(expFound.items.length, 1);
    assert.equal(expFound.items[0].tags.includes("ops"), true);

    const feedback = await expFeedback.execute(
      { experienceId: experience.experienceId, success: true },
      exec,
    );
    assert.equal(feedback.successCount, 1);
    assert.ok(feedback.confidence > 0.6);

    const expListed = await expList.execute({}, exec);
    assert.equal(expListed.items.length, 1);

    const expExported = await expExport.execute({}, exec);
    assert.equal(expExported.lines, 1);
    assert.match(expExported.jsonl, /部署后端口冲突/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin injects matching experience for the current turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-inject-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200 });
    const exec = { signal: new AbortController().signal };

    const remember = ctx.tools.defs.get("experience_remember");
    await remember.execute(
      {
        situation: "部署后端口冲突",
        action: "查占用端口的进程",
        outcome: "旧实例未退出",
        lesson: "部署前先确认旧实例已停止",
        tags: ["ops"],
        baseConfidence: 0.8,
      },
      exec,
    );

    const preStep = ctx.listeners.get("agent/pre-step");
    const session = { id: "agent-1" };
    const agent = { id: session.id };
    const messages = [
      {
        ...userMessage([{ type: "text", text: "部署后端口冲突了，怎么处理？" }]),
        source: { kind: "user" },
      },
    ];
    await preStep(
      { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );

    const provider = experienceSpec(ctx);
    const first = provider.text({ session });
    assert.match(first, /Known experience/);
    assert.match(first, /部署前先确认旧实例已停止/);
    assert.equal(provider.text({ session }), first);
    assert.doesNotMatch(bootSpec(ctx).text(), /旧实例/);

    await preStep(
      { agent, messages, turn: 2, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );
    assert.equal(provider.text({ session }), "");

    const unrelated = [
      {
        ...userMessage([{ type: "text", text: "今天天气怎么样" }]),
        source: { kind: "user" },
      },
    ];
    await preStep(
      { agent, messages: unrelated, turn: 3, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages: unrelated }),
    );
    assert.equal(provider.text({ session }), "");
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin skips short and slash-command messages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-filter-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-b" };

    listener(session, {
      type: "user/message",
      seq: 1,
      data: userMessage([{ type: "text", text: "hi" }]),
    });
    listener(session, {
      type: "user/message",
      seq: 2,
      data: userMessage([{ type: "text", text: "/help me please" }]),
    });

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(bootSpec(ctx).text(), "");
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin keeps human prompt provenance and skips runtime-context user messages", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-provenance-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-provenance" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    // 0.3 user/message data is the message itself. Synthetic runtime context must not become a
    // durable fact, but stays in the episode transcript with its true provenance; the human
    // prompt after it must keep its source sequence.
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: {
        role: "user",
        content: [{ type: "text", text: "运行期上下文：当前草稿目录 /tmp/draft" }],
        source: { kind: "runtime-context" },
      },
    });
    listener(session, {
      type: "user/message",
      seq: 3,
      time: 12,
      data: {
        role: "user",
        content: [{ type: "text", text: "记住：数据库端口是 5432" }],
        source: { kind: "user" },
      },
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
          content: [{ type: "text", text: "好的，数据库端口 5432" }],
        },
        stream: [],
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 5,
      time: 14,
      data: { turn: 1, reason: { kind: "completed" } },
    });

    await waitFor(() => bootSpec(ctx).text().includes("5432"));
    assert.doesNotMatch(bootSpec(ctx).text(), /draft/);

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const deadline = Date.now() + 2000;
      let pending = [];
      while (Date.now() < deadline) {
        pending = await episodes.recentUnreflected();
        if (pending.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(pending.length, 1);
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.text),
        ["运行期上下文：当前草稿目录 /tmp/draft", "记住：数据库端口是 5432", "好的，数据库端口 5432"],
      );
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.seq),
        [2, 3, 4],
      );
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.source),
        ["system", "human", undefined],
      );
      assert.equal(pending[0]?.source, "human");
    } finally {
      await episodes.close();
    }
    ctx.dispose();

    const memory = new SqliteMemoryStore(dbPath);
    try {
      const events = await memory.list();
      assert.equal(events.length, 1);
      assert.equal(events[0]?.kind, "fact");
      assert.equal(events[0]?.sourceRef, "session-provenance:3");
      assert.equal(events[0]?.externalId, "dsh:session-provenance:3");
      assert.equal(events[0]?.projectId, null);
      assert.equal(events[0]?.visibility, "private");
    } finally {
      await memory.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin ignores synthetic user sources and still captures human prompts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-synthetic-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-synthetic" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    const injected = [
      {
        seq: 2,
        kind: "skill-catalog",
        text: "<system-reminder>SYNTHETIC_SKILL_CATALOG_MARKER available skills</system-reminder>",
      },
      {
        seq: 3,
        kind: "time-context",
        text: "<system-reminder>SYNTHETIC_TIME_CONTEXT_MARKER 2026-12-19</system-reminder>",
      },
      {
        seq: 4,
        kind: "goal",
        text: "SYNTHETIC_GOAL_CONTEXT_MARKER continue the goal",
      },
      {
        seq: 5,
        kind: "runtime-context",
        text: "SYNTHETIC_RUNTIME_CONTEXT_MARKER draft /tmp/draft",
      },
    ];
    for (const entry of injected) {
      listener(session, {
        type: "user/message",
        seq: entry.seq,
        time: 10 + entry.seq,
        data: {
          role: "user",
          content: [{ type: "text", text: entry.text }],
          source: { kind: entry.kind, form: "snapshot" },
        },
      });
    }
    listener(session, {
      type: "user/message",
      seq: 6,
      time: 20,
      data: {
        role: "user",
        content: [{ type: "text", text: "记住：部署前先停旧实例" }],
        source: { kind: "user", rpcId: "request-1" },
      },
    });
    listener(session, {
      type: "assistant/message",
      seq: 7,
      time: 21,
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "好的，已记住部署前先停旧实例" }],
          source: { kind: "model", provider: "mock", model: "mock-model" },
        },
        stream: [],
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 8,
      time: 22,
      data: { turn: 1, reason: { kind: "completed" } },
    });

    await waitFor(() => bootSpec(ctx).text().includes("部署前先停旧实例"));
    for (const marker of [
      "SYNTHETIC_SKILL_CATALOG_MARKER",
      "SYNTHETIC_TIME_CONTEXT_MARKER",
      "SYNTHETIC_GOAL_CONTEXT_MARKER",
      "SYNTHETIC_RUNTIME_CONTEXT_MARKER",
    ]) {
      assert.equal(bootSpec(ctx).text().includes(marker), false);
    }

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const deadline = Date.now() + 2000;
      let pending = [];
      while (Date.now() < deadline) {
        pending = await episodes.recentUnreflected();
        if (pending.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(pending.length, 1);
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.text),
        [
          "<system-reminder>SYNTHETIC_SKILL_CATALOG_MARKER available skills</system-reminder>",
          "<system-reminder>SYNTHETIC_TIME_CONTEXT_MARKER 2026-12-19</system-reminder>",
          "SYNTHETIC_GOAL_CONTEXT_MARKER continue the goal",
          "SYNTHETIC_RUNTIME_CONTEXT_MARKER draft /tmp/draft",
          "记住：部署前先停旧实例",
          "好的，已记住部署前先停旧实例",
        ],
      );
      assert.deepEqual(
        pending[0]?.transcript.map((message) => message.source),
        ["system", "system", "goal", "system", "human", undefined],
      );
      assert.equal(pending[0]?.source, "human");
    } finally {
      await episodes.close();
    }
    ctx.dispose();

    const memory = new SqliteMemoryStore(dbPath);
    try {
      const events = await memory.list();
      assert.equal(events.length, 1);
      assert.equal(events[0]?.sourceRef, "session-synthetic:6");
      assert.equal(events[0]?.kind, "fact");
    } finally {
      await memory.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("goal, schedule, tool and unsourced user messages keep their provenance and never count as human", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-provenance-kinds-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-kinds" };
    const cases = [
      { turn: 1, kind: "goal", source: "goal", text: "目标：继续完成部署检查" },
      { turn: 2, kind: "schedule", source: "schedule", text: "定时任务：生成每周总结" },
      { turn: 3, kind: "tool", source: "tool-result", text: "工具输出：端口 3080 被占用" },
      { turn: 4, kind: null, source: "unknown", text: "没有来源的用户输入" },
    ];

    let seq = 1;
    for (const entry of cases) {
      listener(session, { type: "turn/start", seq: seq++, time: 10, data: { turn: entry.turn } });
      listener(session, {
        type: "user/message",
        seq: seq++,
        time: 11,
        data: {
          ...userMessage([{ type: "text", text: entry.text }]),
          ...(entry.kind ? { source: { kind: entry.kind } } : {}),
        },
      });
      listener(session, {
        type: "assistant/message",
        seq: seq++,
        time: 12,
        data: { message: { content: [{ type: "text", text: "收到" }] } },
      });
      listener(session, { type: "turn/end", seq: seq++, time: 13, data: { turn: entry.turn } });
    }

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const deadline = Date.now() + 2000;
      let pending = [];
      while (Date.now() < deadline) {
        pending = await episodes.recentUnreflected();
        if (pending.length === cases.length) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(pending.length, cases.length);
      assert.deepEqual(
        pending.map((episode) => episode.source),
        cases.map((entry) => entry.source),
      );
      assert.deepEqual(
        pending.map((episode) => episode.transcript[0]?.source),
        cases.map((entry) => entry.source),
      );
    } finally {
      await episodes.close();
    }

    // None of these synthetic/unknown messages may be captured as facts about the user.
    assert.equal(bootSpec(ctx).text(), "");
    const memory = new SqliteMemoryStore(dbPath);
    try {
      assert.equal((await memory.list()).length, 0);
    } finally {
      await memory.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("experience injection keys on the human prompt, not a later synthetic time-context message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-synthetic-injection-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200 });
    const exec = { signal: new AbortController().signal };
    await ctx.tools.defs.get("experience_remember").execute(
      {
        situation: "部署后端口冲突",
        lesson: "部署前先确认旧实例已停止",
        baseConfidence: 0.8,
      },
      exec,
    );

    const preStep = ctx.listeners.get("agent/pre-step");
    const session = { id: "agent-synthetic" };
    const agent = { id: session.id };
    const messages = [
      {
        role: "user",
        content: [{ type: "text", text: "部署后端口冲突了，怎么处理？" }],
        source: { kind: "user" },
      },
      {
        role: "user",
        content: [
          { type: "text", text: "<system-reminder>2026-12-19 12:00 Asia/Shanghai</system-reminder>" },
        ],
        source: { kind: "time-context", form: "snapshot" },
      },
    ];
    await preStep(
      { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );
    assert.match(experienceSpec(ctx).text({ session }), /Known experience/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory_forget is a soft delete and memory_export keeps the full sourced history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-export-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200, projectId: "p1" });
    const exec = { signal: new AbortController().signal };
    const remember = ctx.tools.defs.get("memory_remember");
    const correct = ctx.tools.defs.get("memory_correct");
    const forget = ctx.tools.defs.get("memory_forget");
    const list = ctx.tools.defs.get("memory_list");
    const search = ctx.tools.defs.get("memory_search");
    const exportTool = ctx.tools.defs.get("memory_export");

    const stored = await remember.execute(
      { text: "部署端口是 3080", kind: "fact", sourceRef: "session-export:7" },
      exec,
    );
    const corrected = await correct.execute(
      { memoryId: stored.memoryId, text: "部署端口是 8080" },
      exec,
    );
    assert.equal(corrected.previousEventId, stored.eventId);
    const forgotten = await forget.execute({ memoryId: stored.memoryId }, exec);
    assert.equal(forgotten.lifecycle, "soft_deleted");
    assert.equal((await search.execute({ query: "8080" }, exec)).hits.length, 0);

    const inactive = await list.execute({ includeInactive: true }, exec);
    assert.equal(inactive.items.length, 1);
    assert.equal(inactive.items[0]?.lifecycle, "soft_deleted");

    const exported = await exportTool.execute({}, exec);
    assert.equal(exported.lines, 3);
    const records = exported.jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records.map((record) => record.lifecycle),
      ["active", "active", "soft_deleted"],
    );
    for (const record of records) {
      assert.equal(record.kind, "fact");
      assert.equal(record.projectId, "p1");
      assert.equal(record.visibility, "project");
      assert.equal(record.sourceRef, "session-export:7");
    }
    assert.match(exported.jsonl, /3080/);
    assert.match(exported.jsonl, /8080/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("experience_forget is a soft delete and experience_export keeps the full history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-experience-forget-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200, projectId: "p1" });
    const exec = { signal: new AbortController().signal };
    const remember = ctx.tools.defs.get("experience_remember");
    const forget = ctx.tools.defs.get("experience_forget");
    const search = ctx.tools.defs.get("experience_search");
    const list = ctx.tools.defs.get("experience_list");
    const exportTool = ctx.tools.defs.get("experience_export");

    const stored = await remember.execute(
      {
        situation: "部署后端口冲突",
        action: "查占用端口的进程",
        outcome: "旧实例未退出",
        lesson: "部署前先停旧实例",
        tags: ["ops"],
      },
      exec,
    );
    const forgotten = await forget.execute(
      { experienceId: stored.experienceId, reason: "该做法已不适用" },
      exec,
    );
    assert.equal(forgotten.lifecycle, "soft_deleted");
    assert.equal(forgotten.reason, "该做法已不适用");
    assert.equal(forgotten.experienceId, stored.experienceId);
    assert.notEqual(forgotten.eventId, stored.eventId);
    assert.equal((await search.execute({ situation: "端口冲突" }, exec)).items.length, 0);
    assert.equal((await list.execute({}, exec)).items.length, 0);

    const deleted = await list.execute({ lifecycle: ["soft_deleted"] }, exec);
    assert.equal(deleted.items.length, 1);
    assert.equal(deleted.items[0]?.reason, "该做法已不适用");

    const exported = await exportTool.execute({}, exec);
    assert.equal(exported.lines, 2);
    const records = exported.jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records.map((record) => record.lifecycle),
      ["active", "soft_deleted"],
    );
    assert.equal(records[1].reason, "该做法已不适用");
    assert.match(exported.jsonl, /部署后端口冲突/);

    const plain = await remember.execute(
      { situation: "另一条经验", lesson: "没有原因也要能遗忘" },
      exec,
    );
    const plainForgotten = await forget.execute({ experienceId: plain.experienceId }, exec);
    assert.equal(plainForgotten.lifecycle, "soft_deleted");
    assert.equal(plainForgotten.reason, "");
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory plugin can re-inject experience after configured turns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-reinject-"));
  const ctx = createContext();
  try {
    apply(ctx, {
      dbPath: join(dir, "memory.db"),
      bootTokenBudget: 200,
      experienceReinjectAfterTurns: 2,
    });
    const exec = { signal: new AbortController().signal };
    await ctx.tools.defs.get("experience_remember").execute(
      {
        situation: "部署后端口冲突",
        lesson: "部署前先确认旧实例已停止",
        baseConfidence: 0.8,
      },
      exec,
    );

    const preStep = ctx.listeners.get("agent/pre-step");
    const session = { id: "agent-r" };
    const agent = { id: session.id };
    const messages = [
      {
        ...userMessage([{ type: "text", text: "部署后端口冲突了" }]),
        source: { kind: "user" },
      },
    ];
    const provider = experienceSpec(ctx);

    await preStep(
      { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );
    assert.match(provider.text({ session }), /Known experience/);

    await preStep(
      { agent, messages, turn: 2, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );
    assert.equal(provider.text({ session }), "");

    await preStep(
      { agent, messages, turn: 4, step: 1, signal: new AbortController().signal },
      async () => ({ kind: "enter", messages }),
    );
    assert.match(provider.text({ session }), /Known experience/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for memory ingest");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("memory tools confine projectId to the deployment's own projects", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-scope-"));
  try {
    const ctx = createContext();
    apply(ctx, { dbPath: join(dir, "memory.db"), projectId: "p1" });
    try {
      const search = ctx.tools.defs.get("memory_search");
      await assert.rejects(
        () => search.execute({ query: "任何东西", projectId: "p2" }),
        /outside this deployment/,
      );
      // The deployment's own project and an omitted projectId both stay allowed.
      assert.deepEqual((await search.execute({ query: "任何东西", projectId: "p1" })).hits, []);
      assert.deepEqual((await search.execute({ query: "任何东西" })).hits, []);

      const remember = ctx.tools.defs.get("memory_remember");
      await assert.rejects(
        () => remember.execute({ text: "写进别人的项目", projectId: "p2" }),
        /outside this deployment/,
      );

      const experience = ctx.tools.defs.get("experience_search");
      await assert.rejects(
        () => experience.execute({ situation: "任何情境", projectId: "p2" }),
        /outside this deployment/,
      );
    } finally {
      ctx.dispose();
    }

    // A multi-project deployment opts in explicitly instead of trusting model arguments.
    const shared = createContext();
    apply(shared, { dbPath: join(dir, "memory2.db"), projectId: "p1", allowedProjects: ["p2"] });
    try {
      const search = shared.tools.defs.get("memory_search");
      assert.deepEqual((await search.execute({ query: "任何东西", projectId: "p2" })).hits, []);
    } finally {
      shared.dispose();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit tool writes attribute provenance to the calling cloud session and tool call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-tool-provenance-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const exec = {
      signal: new AbortController().signal,
      agent: { id: "session-cloud-7" },
      callId: "call-77",
    };
    const remember = ctx.tools.defs.get("memory_remember");
    const search = ctx.tools.defs.get("memory_search");
    const expRemember = ctx.tools.defs.get("experience_remember");
    const expFeedback = ctx.tools.defs.get("experience_feedback");

    await remember.execute({ text: "云会话写入的端口是 3080" }, exec);
    let found = await search.execute({ query: "3080" }, exec);
    assert.equal(found.hits[0]?.sourceRef, "session-cloud-7:tool:call-77");

    // A caller-supplied source stays authoritative.
    await remember.execute({ text: "显式来源的端口是 8080", sourceRef: "doc:runbook" }, exec);
    found = await search.execute({ query: "8080" }, exec);
    assert.equal(found.hits[0]?.sourceRef, "doc:runbook");

    // No execution context means no invented attribution.
    await remember.execute({ text: "无上下文的端口是 9090" });
    found = await search.execute({ query: "9090" });
    assert.equal(found.hits[0]?.sourceRef, "");

    const experience = await expRemember.execute(
      { situation: "端口冲突", lesson: "先查占用" },
      exec,
    );
    const stored = await ctx.services.get("astronexusMemory").experience.list();
    assert.deepEqual(stored[0]?.sourceRefs, ["session-cloud-7:tool:call-77"]);

    await expFeedback.execute({ experienceId: experience.experienceId, success: true }, exec);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("experience_remember stores, validates, and returns explicit sourceRefs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-experience-sourcerefs-"));
  const ctx = createContext();
  try {
    apply(ctx, { dbPath: join(dir, "memory.db"), bootTokenBudget: 200 });
    const exec = { signal: new AbortController().signal, agent: { id: "s1" }, callId: "c1" };
    const remember = ctx.tools.defs.get("experience_remember");
    const search = ctx.tools.defs.get("experience_search");
    const list = ctx.tools.defs.get("experience_list");
    const exportTool = ctx.tools.defs.get("experience_export");

    const stored = await remember.execute(
      {
        situation: "来源追踪测试",
        lesson: "保留显式来源",
        sourceRefs: ["doc:runbook", "issue:42"],
      },
      exec,
    );
    const found = await search.execute({ situation: "来源追踪测试" }, exec);
    assert.deepEqual(found.items[0]?.sourceRefs, ["doc:runbook", "issue:42"]);
    const listed = await list.execute({}, exec);
    assert.deepEqual(listed.items[0]?.sourceRefs, ["doc:runbook", "issue:42"]);
    const exported = await exportTool.execute({}, exec);
    const records = exported.jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(records[0].sourceRefs, ["doc:runbook", "issue:42"]);

    await assert.rejects(
      () => remember.execute({ situation: "x", lesson: "y", sourceRefs: "doc:a" }, exec),
      /array/,
    );
    await assert.rejects(
      () => remember.execute({ situation: "x", lesson: "y", sourceRefs: ["ok", "  "] }, exec),
      /non-empty/,
    );
    await assert.rejects(
      () =>
        remember.execute(
          { situation: "x", lesson: "y", sourceRefs: Array.from({ length: 21 }, (_, i) => `r${i}`) },
          exec,
        ),
      /at most 20/,
    );
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory and experience exports filter by projectId and stay compatible when omitted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-export-project-"));
  const ctx = createContext();
  try {
    apply(ctx, {
      dbPath: join(dir, "memory.db"),
      bootTokenBudget: 200,
      projectId: "p1",
      allowedProjects: ["p2"],
    });
    const exec = { signal: new AbortController().signal };
    const remember = ctx.tools.defs.get("memory_remember");
    const expRemember = ctx.tools.defs.get("experience_remember");
    const memoryExport = ctx.tools.defs.get("memory_export");
    const experienceExport = ctx.tools.defs.get("experience_export");

    await remember.execute({ text: "p1 记忆", kind: "fact" }, exec);
    await remember.execute({ text: "p2 记忆", kind: "fact", projectId: "p2" }, exec);
    await expRemember.execute({ situation: "p1 经验", lesson: "l1" }, exec);
    await expRemember.execute({ situation: "p2 经验", lesson: "l2", projectId: "p2" }, exec);

    const allMemory = await memoryExport.execute({}, exec);
    assert.equal(allMemory.lines, 2);
    const p1Memory = await memoryExport.execute({ projectId: "p1" }, exec);
    assert.equal(p1Memory.lines, 1);
    assert.match(p1Memory.jsonl, /p1 记忆/);
    assert.doesNotMatch(p1Memory.jsonl, /p2 记忆/);

    const allExperience = await experienceExport.execute({}, exec);
    assert.equal(allExperience.lines, 2);
    const p2Experience = await experienceExport.execute({ projectId: "p2" }, exec);
    assert.equal(p2Experience.lines, 1);
    assert.match(p2Experience.jsonl, /p2 经验/);
    assert.doesNotMatch(p2Experience.jsonl, /p1 经验/);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory episode records tool outcomes and turn end reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-tools-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    apply(ctx, { dbPath, bootTokenBudget: 200, minMessageChars: 1 });
    const listener = ctx.listeners.get("session/event");
    const session = { id: "session-tools" };

    listener(session, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
    listener(session, {
      type: "user/message",
      seq: 2,
      time: 11,
      data: { ...userMessage([{ type: "text", text: "检查端口占用情况" }]), source: { kind: "user" } },
    });
    listener(session, {
      type: "assistant/message",
      seq: 3,
      time: 12,
      data: { message: { content: [{ type: "text", text: "我来查一下" }] } },
    });
    listener(session, {
      type: "tool/call",
      seq: 4,
      time: 13,
      data: { turn: 1, step: 1, callId: "call-1", name: "shell", arguments: "{}" },
    });
    listener(session, {
      type: "tool/result",
      seq: 5,
      time: 14,
      data: {
        turn: 1,
        step: 1,
        message: { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
      },
    });
    listener(session, {
      type: "tool/call",
      seq: 6,
      time: 15,
      data: { turn: 1, step: 2, callId: "call-2", name: "file_read", arguments: "{}" },
    });
    listener(session, {
      type: "tool/result",
      seq: 7,
      time: 16,
      data: {
        turn: 1,
        step: 2,
        message: {
          role: "tool",
          toolCallId: "call-2",
          content: [{ type: "text", text: "RAW_TOOL_OUTPUT" }],
          isError: true,
        },
        error: { name: "ToolError", code: "ENOENT", reason: "no such file" },
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 8,
      time: 17,
      data: { turn: 1, reason: { kind: "error", error: { message: "step failed", code: "E_TOOL" } } },
    });

    listener(session, { type: "turn/start", seq: 9, time: 20, data: { turn: 2 } });
    listener(session, {
      type: "user/message",
      seq: 10,
      time: 21,
      data: { ...userMessage([{ type: "text", text: "看看文件列表" }]), source: { kind: "user" } },
    });
    listener(session, {
      type: "assistant/message",
      seq: 11,
      time: 22,
      data: { message: { content: [{ type: "text", text: "好的" }] } },
    });
    listener(session, {
      type: "tool/call",
      seq: 12,
      time: 23,
      data: { turn: 2, step: 1, callId: "call-3", name: "shell", arguments: "{}" },
    });
    listener(session, {
      type: "tool/result",
      seq: 13,
      time: 24,
      data: {
        turn: 2,
        step: 1,
        message: { role: "tool", toolCallId: "call-3", content: [{ type: "text", text: "fail" }] },
        meta: { exitCode: 2 },
      },
    });
    listener(session, {
      type: "turn/end",
      seq: 14,
      time: 25,
      data: { turn: 2, reason: { kind: "aborted", reason: "user interrupt" } },
    });

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const deadline = Date.now() + 2000;
      let pending = [];
      while (Date.now() < deadline) {
        pending = await episodes.recentUnreflected();
        if (pending.length === 2) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(pending.length, 2);
      assert.equal(pending[0]?.endReason, "error: step failed (E_TOOL)");
      assert.deepEqual(pending[0]?.toolOutcomes, [
        { tool: "shell", ok: true },
        {
          tool: "file_read",
          ok: false,
          code: "ENOENT",
          error: "no such file",
        },
      ]);
      assert.equal(pending[1]?.endReason, "aborted: user interrupt");
      assert.deepEqual(pending[1]?.toolOutcomes, [
        { tool: "shell", ok: false, exitCode: 2 },
      ]);
      assert.equal(
        pending[0]?.transcript.some((message) => message.text.includes("RAW_TOOL_OUTPUT")),
        false,
      );
    } finally {
      await episodes.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createMemoryHttpHarness(config = {}, extraServices = {}) {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-http-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  for (const [serviceName, service] of Object.entries(extraServices)) {
    ctx.services.set(serviceName, service);
  }
  const routes = [];
  ctx.services.set("webServer", {
    register(registration) {
      routes.push(registration);
      return () => {
        const index = routes.indexOf(registration);
        if (index >= 0) routes.splice(index, 1);
      };
    },
  });
  apply(ctx, {
    dbPath,
    bootTokenBudget: 200,
    projectId: "p1",
    allowedProjects: ["p2"],
    ...config,
  });

  let currentPeer = OWNER_PEER;
  const server = createServer((req, res) => {
    const path = String(req.url ?? "").split("?")[0];
    const route = routes.find(
      (candidate) => path === candidate.path || path.startsWith(`${candidate.path}/`),
    );
    if (route === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: { message: "no route" } }));
      return;
    }
    void Promise.resolve(route.handler(req, res, currentPeer)).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { message: "internal error" } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  async function call(method, route, body) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}${OWNER_PATH}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed };
  }

  const tool = (toolName) => ctx.tools.defs.get(toolName);
  async function seedMemory(text, projectId) {
    return tool("memory_remember").execute({ text, projectId }, {});
  }
  async function seedExperience(situation, projectId) {
    return tool("experience_remember").execute(
      { situation, lesson: `lesson for ${situation}`, projectId },
      {},
    );
  }
  async function seedEpisode(sessionId, turn, projectId) {
    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      return await episodes.record({
        sessionId,
        turn,
        transcript: [{ role: "user", text: `episode ${sessionId}`, seq: 1, source: "human" }],
        source: "human",
        projectId,
        visibility: "project",
        startedAt: 1,
        endedAt: 2,
      });
    } finally {
      await episodes.close();
    }
  }

  return {
    ctx,
    dbPath,
    routes,
    call,
    seedMemory,
    seedExperience,
    seedEpisode,
    setPeer(peer) {
      currentPeer = peer;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      ctx.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function parseJsonl(jsonl) {
  return jsonl
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

test("memory owner HTTP route is registered with required auth and rejects non-owners", async () => {
  const h = await createMemoryHttpHarness();
  try {
    assert.equal(h.routes.length, 1);
    assert.equal(h.routes[0].kind, "prefix");
    assert.equal(h.routes[0].path, OWNER_PATH);
    assert.equal(h.routes[0].auth, "required");

    for (const peer of [
      undefined,
      { principal: { kind: "device" } },
      { principal: { kind: "user" } },
    ]) {
      h.setPeer(peer);
      for (const [method, route, body] of [
        ["GET", "/export"],
        ["GET", "/experience/export"],
        ["GET", "/episode/export"],
        ["GET", "/episode/list"],
        ["POST", "/forget", { memoryId: "m1" }],
        ["POST", "/experience/forget", { experienceId: "e1" }],
        ["POST", "/episode/forget", { episodeId: 1 }],
      ]) {
        const result = await h.call(method, route, body);
        assert.equal(result.status, 403, `${method} ${route}`);
        assert.equal(result.body.ok, false);
      }
    }
  } finally {
    await h.close();
  }
});

test("memory owner HTTP exports filter by projectId and enforce limit bounds", async () => {
  const h = await createMemoryHttpHarness();
  try {
    h.setPeer(OWNER_PEER);
    await h.seedMemory("alpha memory", undefined);
    await h.seedMemory("beta memory", "p2");
    await h.seedExperience("alpha situation", undefined);
    await h.seedExperience("beta situation", "p2");
    await h.seedEpisode("session-a", 1, "p1");
    await h.seedEpisode("session-b", 1, "p2");

    const memoryP1 = await h.call("GET", "/export?projectId=p1");
    assert.equal(memoryP1.status, 200);
    assert.equal(memoryP1.body.ok, true);
    const memoryRows = parseJsonl(memoryP1.body.jsonl);
    assert.equal(memoryRows.length, 1);
    assert.equal(memoryRows[0].projectId, "p1");
    assert.equal(memoryRows[0].searchText, "alpha memory");

    const memoryAll = await h.call("GET", "/export");
    assert.equal(memoryAll.status, 200);
    assert.equal(parseJsonl(memoryAll.body.jsonl).length, 2);

    const experienceP1 = await h.call("GET", "/experience/export?projectId=p1");
    assert.equal(experienceP1.status, 200);
    const experienceRows = parseJsonl(experienceP1.body.jsonl);
    assert.equal(experienceRows.length, 1);
    assert.equal(experienceRows[0].projectId, "p1");
    assert.equal(experienceRows[0].situation, "alpha situation");

    const episodeP1 = await h.call("GET", "/episode/export?projectId=p1");
    assert.equal(episodeP1.status, 200);
    const episodeRows = parseJsonl(episodeP1.body.jsonl);
    assert.equal(episodeRows.length, 1);
    assert.equal(episodeRows[0].projectId, "p1");
    assert.equal(episodeRows[0].sessionId, "session-a");

    const limited = await h.call("GET", "/export?limit=1");
    assert.equal(limited.status, 200);
    assert.equal(limited.body.lines, 1);
    assert.equal(parseJsonl(limited.body.jsonl).length, 1);

    for (const bad of ["0", "501", "abc", "-1"]) {
      const result = await h.call("GET", `/export?limit=${bad}`);
      assert.equal(result.status, 400, `limit=${bad}`);
      assert.equal(result.body.error.code, "INVALID_QUERY");
    }
    const badMethod = await h.call("POST", "/export", {});
    assert.equal(badMethod.status, 405);
  } finally {
    await h.close();
  }
});

test("memory owner HTTP lists episodes newest first with tombstones and a cursor", async () => {
  const h = await createMemoryHttpHarness();
  try {
    h.setPeer(OWNER_PEER);
    const first = await h.seedEpisode("session-a", 1, "p1");
    const second = await h.seedEpisode("session-b", 1, "p2");
    const third = await h.seedEpisode("session-a", 2, "p1");

    const forgotten = await h.call("POST", "/episode/forget", {
      episodeId: second.episodeId,
      reason: "owner cleanup",
    });
    assert.equal(forgotten.status, 200);

    const active = await h.call("GET", "/episode/list?limit=50");
    assert.equal(active.status, 200);
    assert.equal(active.body.ok, true);
    assert.deepEqual(
      active.body.episodes.map((episode) => episode.episodeId),
      [third.episodeId, first.episodeId],
    );
    assert.equal(active.body.nextBeforeId, null);

    const all = await h.call("GET", "/episode/list?limit=50&includeForgotten=1");
    assert.equal(all.status, 200);
    assert.deepEqual(
      all.body.episodes.map((episode) => episode.episodeId),
      [third.episodeId, second.episodeId, first.episodeId],
    );
    const tombstone = all.body.episodes[1];
    assert.equal(tombstone.lifecycle, "soft_deleted");
    assert.equal(tombstone.forgottenReason, "owner cleanup");
    assert.deepEqual(tombstone.transcript, []);

    const page = await h.call("GET", "/episode/list?limit=2&includeForgotten=1");
    assert.equal(page.status, 200);
    assert.equal(page.body.episodes.length, 2);
    assert.equal(page.body.nextBeforeId, second.episodeId);
    const next = await h.call(
      "GET",
      `/episode/list?limit=2&includeForgotten=1&beforeId=${page.body.nextBeforeId}`,
    );
    assert.equal(next.status, 200);
    assert.deepEqual(
      next.body.episodes.map((episode) => episode.episodeId),
      [first.episodeId],
    );
    assert.equal(next.body.nextBeforeId, null);

    const scoped = await h.call("GET", "/episode/list?includeForgotten=1&projectId=p1");
    assert.equal(scoped.status, 200);
    assert.deepEqual(
      scoped.body.episodes.map((episode) => episode.episodeId),
      [third.episodeId, first.episodeId],
    );

    for (const bad of ["0", "201", "abc", "-1"]) {
      const result = await h.call("GET", `/episode/list?limit=${bad}`);
      assert.equal(result.status, 400, `limit=${bad}`);
      assert.equal(result.body.error.code, "INVALID_QUERY");
    }
    for (const bad of ["0", "-1", "abc", "1.5"]) {
      const result = await h.call("GET", `/episode/list?beforeId=${bad}`);
      assert.equal(result.status, 400, `beforeId=${bad}`);
      assert.equal(result.body.error.code, "INVALID_QUERY");
    }
    const badFlag = await h.call("GET", "/episode/list?includeForgotten=maybe");
    assert.equal(badFlag.status, 400);
    assert.equal(badFlag.body.error.code, "INVALID_QUERY");
    const badMethod = await h.call("POST", "/episode/list", {});
    assert.equal(badMethod.status, 405);
  } finally {
    await h.close();
  }
});

test("memory owner HTTP soft-deletes memory and experience with explicit errors", async () => {
  const h = await createMemoryHttpHarness();
  try {
    h.setPeer(OWNER_PEER);
    const memory = await h.seedMemory("to forget", undefined);
    const experience = await h.seedExperience("to forget experience", undefined);

    const forgotMemory = await h.call("POST", "/forget", {
      memoryId: memory.memoryId,
      reason: "owner cleanup",
    });
    assert.equal(forgotMemory.status, 200);
    assert.equal(forgotMemory.body.ok, true);
    assert.equal(forgotMemory.body.memoryId, memory.memoryId);
    assert.equal(forgotMemory.body.lifecycle, "soft_deleted");

    const memoryExport = await h.call("GET", "/export?projectId=p1");
    const memoryRows = parseJsonl(memoryExport.body.jsonl);
    assert.equal(
      memoryRows.some(
        (row) => row.memoryId === memory.memoryId && row.lifecycle === "soft_deleted",
      ),
      true,
    );
    const activeList = await h
      .ctx.tools.defs.get("memory_list")
      .execute({ projectId: "p1" }, {});
    assert.equal(
      activeList.items.some((item) => item.memoryId === memory.memoryId),
      false,
    );

    const repeatedMemory = await h.call("POST", "/forget", { memoryId: memory.memoryId });
    assert.equal(repeatedMemory.status, 409);
    assert.equal(repeatedMemory.body.error.code, "MEMORY_ALREADY_DELETED");
    const unknownMemory = await h.call("POST", "/forget", { memoryId: "no-such-memory" });
    assert.equal(unknownMemory.status, 404);
    assert.equal(unknownMemory.body.error.code, "MEMORY_NOT_FOUND");
    const missingMemoryId = await h.call("POST", "/forget", {});
    assert.equal(missingMemoryId.status, 400);

    const forgotExperience = await h.call("POST", "/experience/forget", {
      experienceId: experience.experienceId,
      reason: "owner cleanup",
    });
    assert.equal(forgotExperience.status, 200);
    assert.equal(forgotExperience.body.ok, true);
    assert.equal(forgotExperience.body.lifecycle, "soft_deleted");
    assert.equal(forgotExperience.body.reason, "owner cleanup");

    const experienceExport = await h.call("GET", "/experience/export?projectId=p1");
    const experienceRows = parseJsonl(experienceExport.body.jsonl);
    assert.equal(
      experienceRows.some(
        (row) =>
          row.experienceId === experience.experienceId &&
          row.lifecycle === "soft_deleted" &&
          row.reason === "owner cleanup",
      ),
      true,
    );

    const repeatedExperience = await h.call("POST", "/experience/forget", {
      experienceId: experience.experienceId,
    });
    assert.equal(repeatedExperience.status, 409);
    assert.equal(repeatedExperience.body.error.code, "EXPERIENCE_ALREADY_DELETED");
    const unknownExperience = await h.call("POST", "/experience/forget", {
      experienceId: "no-such-experience",
    });
    assert.equal(unknownExperience.status, 404);
    assert.equal(unknownExperience.body.error.code, "EXPERIENCE_NOT_FOUND");
    const missingExperienceId = await h.call("POST", "/experience/forget", {});
    assert.equal(missingExperienceId.status, 400);
    const badExperienceReason = await h.call("POST", "/experience/forget", {
      experienceId: experience.experienceId,
      reason: "",
    });
    assert.equal(badExperienceReason.status, 400);
  } finally {
    await h.close();
  }
});

test("memory owner HTTP forgets an episode, purges its transcript, and audits the action", async () => {
  const h = await createMemoryHttpHarness();
  try {
    h.setPeer(OWNER_PEER);
    const episode = await h.seedEpisode("session-a", 1, "p1");

    const forgotten = await h.call("POST", "/episode/forget", {
      episodeId: episode.episodeId,
      reason: "owner cleanup",
    });
    assert.equal(forgotten.status, 200);
    assert.equal(forgotten.body.ok, true);
    assert.equal(forgotten.body.episodeId, episode.episodeId);
    assert.equal(forgotten.body.lifecycle, "soft_deleted");
    assert.equal(typeof forgotten.body.forgottenAt, "number");
    assert.equal(forgotten.body.reason, "owner cleanup");

    const exported = await h.call("GET", "/episode/export");
    assert.equal(exported.status, 200);
    assert.equal(exported.body.lines, 0);
    const withForgotten = await h.call("GET", "/episode/export?includeForgotten=1");
    assert.equal(withForgotten.status, 200);
    const rows = parseJsonl(withForgotten.body.jsonl);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].lifecycle, "soft_deleted");
    assert.equal(rows[0].forgottenReason, "owner cleanup");
    assert.deepEqual(rows[0].transcript, []);
    const badFlag = await h.call("GET", "/episode/export?includeForgotten=maybe");
    assert.equal(badFlag.status, 400);
    assert.equal(badFlag.body.error.code, "INVALID_QUERY");

    const repeated = await h.call("POST", "/episode/forget", {
      episodeId: episode.episodeId,
    });
    assert.equal(repeated.status, 409);
    assert.equal(repeated.body.error.code, "EPISODE_ALREADY_DELETED");
    const unknown = await h.call("POST", "/episode/forget", { episodeId: 999_999 });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, "EPISODE_NOT_FOUND");
    for (const body of [
      {},
      { episodeId: "1" },
      { episodeId: 0 },
      { episodeId: 1.5 },
      { episodeId: episode.episodeId, reason: "" },
      { episodeId: episode.episodeId, reason: "x".repeat(501) },
    ]) {
      const result = await h.call("POST", "/episode/forget", body);
      assert.equal(result.status, 400, JSON.stringify(body));
      assert.equal(result.body.error.code, "INVALID_BODY");
    }
    const badMethod = await h.call("GET", "/episode/forget");
    assert.equal(badMethod.status, 405);

    // The owner action is auditable through the shared session-ops table, without transcript text.
    const audit = new SqliteSessionOpsAuditStore(h.dbPath);
    try {
      const entries = audit.list({ limit: 20 });
      const ok = entries.find(
        (entry) => entry.action === "episode.forget" && entry.outcome === "ok",
      );
      assert.ok(ok);
      assert.equal(ok.actor, "owner");
      assert.equal(ok.sessionId, "session-a");
      assert.equal(ok.reason, "owner cleanup");
      assert.equal(ok.detail.episodeId, episode.episodeId);
      assert.equal(ok.detail.transcriptMessages, 1);
      assert.equal(JSON.stringify(ok.detail).includes("episode session-a"), false);
      assert.equal(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "conflict" &&
            entry.sessionId === "session-a",
        ),
        true,
      );
      assert.equal(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "denied" &&
            entry.reason === "episode not found: 999999",
        ),
        true,
      );
    } finally {
      await audit.close();
    }

    // Raw episode transcripts stay owner-only. The model can only request a forget through the
    // approval-gated tool; the tool never returns transcript content.
    assert.equal(typeof h.ctx.tools.defs.get("episode_forget")?.execute, "function");
  } finally {
    await h.close();
  }
});

function historyTurn(text, turn = 1) {
  return [
    { seq: 1, type: "turn/start", time: 10, data: { turn } },
    {
      seq: 2,
      type: "user/message",
      time: 11,
      data: {
        role: "user",
        content: [{ type: "text", text }],
        source: { kind: "user" },
      },
    },
    {
      seq: 3,
      type: "assistant/message",
      time: 12,
      data: { message: { content: [{ type: "text", text: "好的，已经记录这条历史信息" }] } },
    },
    { seq: 4, type: "turn/end", time: 13, data: { turn } },
  ];
}

function installSessionQuery(h, sessions) {
  const ids = Object.keys(sessions);
  h.ctx.services.set("sessionQuery", {
    async listSessions() {
      return ids.map((id) => ({
        header: { id, createdAt: sessions[id].createdAt },
        live: false,
        persisted: true,
        formatStatus: "current",
      }));
    },
    async readSession(id) {
      const entry = sessions[id];
      if (!entry || entry.error) {
        const error = new Error(`session "${id}" is unavailable`);
        error.code = "SESSION_QUERY_SESSION_NOT_FOUND";
        throw error;
      }
      return {
        session: { id, createdAt: entry.createdAt },
        inheritedEventCount: 0,
        events: structuredClone(entry.events),
      };
    },
  });
}

test("memory backfill replays historical sessions idempotently", async () => {
  const h = await createMemoryHttpHarness();
  try {
    installSessionQuery(h, {
      "session-backfill-a": {
        createdAt: 1_000,
        events: historyTurn("记住：历史会话回填端口是 3080"),
      },
      "session-backfill-b": {
        createdAt: 2_000,
        events: historyTurn("第二个历史会话也要回填到长期记忆"),
      },
    });
    h.setPeer(OWNER_PEER);

    const first = await h.call("POST", "/backfill", {});
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.deepEqual(
      {
        sessions: first.body.sessions,
        episodes: first.body.episodes,
        facts: first.body.facts,
        skipped: first.body.skipped,
        errors: first.body.errors,
      },
      { sessions: 2, episodes: 2, facts: 2, skipped: 0, errors: 0 },
    );

    const episodes = parseJsonl((await h.call("GET", "/episode/export")).body.jsonl);
    assert.equal(episodes.length, 2);
    assert.deepEqual(
      episodes.map((row) => row.sessionId).sort(),
      ["session-backfill-a", "session-backfill-b"],
    );
    const facts = parseJsonl((await h.call("GET", "/export")).body.jsonl);
    assert.equal(facts.length, 2);

    const second = await h.call("POST", "/backfill", {});
    assert.equal(second.status, 200);
    assert.deepEqual(
      {
        sessions: second.body.sessions,
        episodes: second.body.episodes,
        facts: second.body.facts,
        skipped: second.body.skipped,
        errors: second.body.errors,
      },
      { sessions: 2, episodes: 0, facts: 0, skipped: 0, errors: 0 },
    );
    assert.equal(parseJsonl((await h.call("GET", "/episode/export")).body.jsonl).length, 2);
    assert.equal(parseJsonl((await h.call("GET", "/export")).body.jsonl).length, 2);
  } finally {
    await h.close();
  }
});

test("memory backfill skips turns whose episode was forgotten", async () => {
  const h = await createMemoryHttpHarness();
  try {
    const forgotten = await h.seedEpisode("session-forgotten", 1, "p1");
    h.setPeer(OWNER_PEER);
    const forgot = await h.call("POST", "/episode/forget", {
      episodeId: forgotten.episodeId,
      reason: "do not replay",
    });
    assert.equal(forgot.status, 200);

    installSessionQuery(h, {
      "session-forgotten": {
        createdAt: 1_000,
        events: historyTurn("记住：这段历史已经被主人遗忘"),
      },
      "session-active": {
        createdAt: 2_000,
        events: historyTurn("记住：这段历史仍然可以回填"),
      },
    });

    const result = await h.call("POST", "/backfill", {});
    assert.equal(result.status, 200);
    assert.deepEqual(
      {
        sessions: result.body.sessions,
        episodes: result.body.episodes,
        facts: result.body.facts,
        skipped: result.body.skipped,
        errors: result.body.errors,
      },
      { sessions: 2, episodes: 1, facts: 1, skipped: 0, errors: 0 },
    );
    const activeEpisodes = parseJsonl((await h.call("GET", "/episode/export")).body.jsonl);
    assert.deepEqual(
      activeEpisodes.map((row) => row.sessionId),
      ["session-active"],
    );
    const allEpisodes = parseJsonl(
      (await h.call("GET", "/episode/export?includeForgotten=1")).body.jsonl,
    );
    assert.deepEqual(
      allEpisodes.map((row) => row.sessionId),
      ["session-forgotten", "session-active"],
    );
    const facts = parseJsonl((await h.call("GET", "/export")).body.jsonl);
    assert.equal(facts.length, 1);
    assert.equal(facts[0].searchText.includes("这段历史仍然可以回填"), true);
    assert.equal(facts[0].searchText.includes("这段历史已经被主人遗忘"), false);
  } finally {
    await h.close();
  }
});

test("memory backfill honors limit and sinceMs", async () => {
  const h = await createMemoryHttpHarness();
  try {
    installSessionQuery(h, {
      "session-old": {
        createdAt: 1_000,
        events: historyTurn("旧会话的时间早于过滤门槛不应回填"),
      },
      "session-mid": {
        createdAt: 2_000,
        events: historyTurn("中间会话满足时间过滤条件可以回填"),
      },
      "session-new": {
        createdAt: 3_000,
        events: historyTurn("最新会话在限制一条时应当被选中回填"),
      },
    });
    h.setPeer(OWNER_PEER);

    const limited = await h.call("POST", "/backfill", { limit: 1 });
    assert.equal(limited.status, 200);
    assert.equal(limited.body.sessions, 1);
    assert.equal(limited.body.episodes, 1);
    assert.equal(limited.body.facts, 1);
    const limitedEpisodes = parseJsonl((await h.call("GET", "/episode/export")).body.jsonl);
    assert.deepEqual(limitedEpisodes.map((row) => row.sessionId), ["session-new"]);

    const since = await h.call("POST", "/backfill", { sinceMs: 2_000 });
    assert.equal(since.status, 200);
    assert.deepEqual(
      {
        sessions: since.body.sessions,
        episodes: since.body.episodes,
        facts: since.body.facts,
        skipped: since.body.skipped,
        errors: since.body.errors,
      },
      { sessions: 2, episodes: 1, facts: 1, skipped: 0, errors: 0 },
    );
    const allEpisodes = parseJsonl((await h.call("GET", "/episode/export")).body.jsonl);
    assert.deepEqual(
      allEpisodes.map((row) => row.sessionId).sort(),
      ["session-mid", "session-new"],
    );
  } finally {
    await h.close();
  }
});

test("memory backfill skips empty and unreadable sessions", async () => {
  const h = await createMemoryHttpHarness();
  try {
    installSessionQuery(h, {
      "session-good": {
        createdAt: 3_000,
        events: historyTurn("可读的历史会话应当被完整回填入库"),
      },
      "session-empty": { createdAt: 2_000, events: [] },
      "session-broken": { createdAt: 1_000, error: true },
    });
    h.setPeer(OWNER_PEER);

    const result = await h.call("POST", "/backfill", { limit: 10 });
    assert.equal(result.status, 200);
    assert.deepEqual(
      {
        sessions: result.body.sessions,
        episodes: result.body.episodes,
        facts: result.body.facts,
        skipped: result.body.skipped,
        errors: result.body.errors,
      },
      { sessions: 1, episodes: 1, facts: 1, skipped: 2, errors: 1 },
    );
    const episodes = parseJsonl((await h.call("GET", "/episode/export")).body.jsonl);
    assert.deepEqual(episodes.map((row) => row.sessionId), ["session-good"]);
  } finally {
    await h.close();
  }
});

test("memory owner HTTP backfill enforces owner access, method, service and parameter checks", async () => {
  const h = await createMemoryHttpHarness();
  try {
    for (const peer of [
      undefined,
      { principal: { kind: "device" } },
      { principal: { kind: "user" } },
    ]) {
      h.setPeer(peer);
      const denied = await h.call("POST", "/backfill", {});
      assert.equal(denied.status, 403);
      assert.equal(denied.body.ok, false);
    }

    h.setPeer(OWNER_PEER);
    const badMethod = await h.call("GET", "/backfill");
    assert.equal(badMethod.status, 405);
    assert.equal(badMethod.body.error.code, "METHOD_NOT_ALLOWED");

    for (const body of [
      { limit: 0 },
      { limit: 101 },
      { limit: "2" },
      { limit: 1.5 },
      { sinceMs: -1 },
      { sinceMs: "yesterday" },
      { sessionIds: "session-a" },
      { sessionIds: [1] },
      { sessionIds: [""] },
    ]) {
      const invalid = await h.call("POST", "/backfill", body);
      assert.equal(invalid.status, 400, JSON.stringify(body));
      assert.equal(invalid.body.error.code, "INVALID_BODY");
    }

    const unavailable = await h.call("POST", "/backfill", {});
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.error.code, "BACKFILL_UNAVAILABLE");
  } finally {
    await h.close();
  }
});

function fakeDomainService({ bindings = {}, domains = [], defaultDomainId = "default" } = {}) {
  const definitions = new Map();
  for (const domain of [
    { id: "default", autoMemory: true },
    ...domains,
  ]) {
    definitions.set(domain.id, {
      id: domain.id,
      label: domain.label ?? domain.id,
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
    sessionDomain: (sessionId) => {
      const domainId = bindings[sessionId];
      if (domainId === undefined) return undefined;
      return {
        sessionId,
        domainId,
        source: domainId === "quarantine" ? "quarantine" : "owner",
        parentSessionId: null,
        scheduleId: null,
        createdAt: 1,
        updatedAt: 1,
      };
    },
  };
}

function sessionExec(sessionId) {
  return {
    signal: new AbortController().signal,
    agent: { id: sessionId, session: { id: sessionId } },
  };
}

test("memory plugin scopes boot, search, list and experience by trusted session domain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-domain-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  const domains = fakeDomainService({
    bindings: { "s-oss": "oss", "s-closed": "closed" },
    domains: [{ id: "oss" }, { id: "closed" }],
  });
  ctx.services.set("astronexusDomains", domains);
  try {
    apply(ctx, { dbPath, bootTokenBudget: 400 });
    const remember = ctx.tools.defs.get("memory_remember");
    const search = ctx.tools.defs.get("memory_search");
    const list = ctx.tools.defs.get("memory_list");
    const expRemember = ctx.tools.defs.get("experience_remember");
    const expSearch = ctx.tools.defs.get("experience_search");

    await remember.execute({ text: "OSS 专属端口是 3080" }, sessionExec("s-oss"));
    await remember.execute({ text: "CLOSED 专属端口是 9090" }, sessionExec("s-closed"));
    await expRemember.execute(
      { situation: "OSS 部署情境", lesson: "OSS 经验" },
      sessionExec("s-oss"),
    );
    await expRemember.execute(
      { situation: "CLOSED 部署情境", lesson: "CLOSED 经验" },
      sessionExec("s-closed"),
    );

    const ossHits = await search.execute({ query: "专属端口" }, sessionExec("s-oss"));
    assert.deepEqual(ossHits.hits.map((hit) => hit.text), ["OSS 专属端口是 3080"]);
    const closedHits = await search.execute({ query: "专属端口" }, sessionExec("s-closed"));
    assert.deepEqual(closedHits.hits.map((hit) => hit.text), ["CLOSED 专属端口是 9090"]);

    assert.equal((await list.execute({}, sessionExec("s-oss"))).items.length, 1);
    assert.equal((await list.execute({}, sessionExec("s-closed"))).items.length, 1);

    const ossBoot = () => bootSpec(ctx).text({ session: { id: "s-oss" } });
    const closedBoot = () => bootSpec(ctx).text({ session: { id: "s-closed" } });
    assert.match(ossBoot(), /OSS 专属端口是 3080/);
    assert.doesNotMatch(ossBoot(), /CLOSED 专属端口是 9090/);
    assert.match(closedBoot(), /CLOSED 专属端口是 9090/);
    assert.doesNotMatch(closedBoot(), /OSS 专属端口是 3080/);

    // Refreshing one domain must not evict or leak the other domain's cached boot snapshot.
    await remember.execute({ text: "OSS 新增端口是 7070" }, sessionExec("s-oss"));
    assert.match(ossBoot(), /OSS 新增端口是 7070/);
    assert.doesNotMatch(closedBoot(), /OSS 新增端口是 7070/);
    assert.match(closedBoot(), /CLOSED 专属端口是 9090/);

    const ossExperience = await expSearch.execute(
      { situation: "部署情境" },
      sessionExec("s-oss"),
    );
    assert.deepEqual(ossExperience.items.map((item) => item.lesson), ["OSS 经验"]);
    const closedExperience = await expSearch.execute(
      { situation: "部署情境" },
      sessionExec("s-closed"),
    );
    assert.deepEqual(closedExperience.items.map((item) => item.lesson), ["CLOSED 经验"]);
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("autoMemory:false skips automatic capture while explicit tools stay domain-scoped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-automemory-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  const domains = fakeDomainService({
    bindings: { "s-secrets": "secrets", "s-oss": "oss" },
    domains: [{ id: "secrets", autoMemory: false }, { id: "oss", autoMemory: true }],
  });
  ctx.services.set("astronexusDomains", domains);
  try {
    apply(ctx, { dbPath, bootTokenBudget: 400 });
    const listener = ctx.listeners.get("session/event");
    const remember = ctx.tools.defs.get("memory_remember");
    const search = ctx.tools.defs.get("memory_search");

    const feedTurn = (sessionId, text) => {
      listener({ id: sessionId }, { type: "turn/start", seq: 1, time: 10, data: { turn: 1 } });
      listener(
        { id: sessionId },
        {
          type: "user/message",
          seq: 2,
          time: 11,
          data: {
            role: "user",
            content: [{ type: "text", text }],
            source: { kind: "user" },
          },
        },
      );
      listener({ id: sessionId }, { type: "turn/end", seq: 3, time: 12, data: { turn: 1 } });
    };
    feedTurn("s-secrets", "记住：核心密钥保存在保险库");
    feedTurn("s-oss", "记住：开源端口是 3080");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const probe = new SqliteEpisodeStore(dbPath);
      let ready = false;
      try {
        ready = (await probe.list({ domainId: "oss" })).episodes.length === 1;
      } finally {
        await probe.close();
      }
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const memory = new SqliteMemoryStore(dbPath);
    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      assert.equal((await memory.list({ domainId: "secrets" })).length, 0);
      assert.equal((await episodes.list({ domainId: "secrets" })).episodes.length, 0);
      assert.equal((await memory.list({ domainId: "oss" })).length, 1);
      assert.equal((await episodes.list({ domainId: "oss" })).episodes.length, 1);
    } finally {
      await memory.close();
      await episodes.close();
    }

    // Explicit tools are still allowed in the domain; autoMemory only governs automatic capture.
    await remember.execute({ text: "显式写入密钥域的事实" }, sessionExec("s-secrets"));
    const hits = await search.execute({ query: "密钥域" }, sessionExec("s-secrets"));
    assert.equal(hits.hits.length, 1);
    const check = new SqliteMemoryStore(dbPath);
    try {
      assert.equal((await check.list({ domainId: "secrets" })).length, 1);
    } finally {
      await check.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session tools cannot read or mutate another domain's rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-crossdomain-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  const domains = fakeDomainService({
    bindings: { "s-oss": "oss", "s-closed": "closed" },
    domains: [{ id: "oss" }, { id: "closed" }],
  });
  ctx.services.set("astronexusDomains", domains);
  try {
    apply(ctx, { dbPath, bootTokenBudget: 400 });
    const remember = ctx.tools.defs.get("memory_remember");
    const correct = ctx.tools.defs.get("memory_correct");
    const forget = ctx.tools.defs.get("memory_forget");
    const search = ctx.tools.defs.get("memory_search");
    const list = ctx.tools.defs.get("memory_list");
    const expRemember = ctx.tools.defs.get("experience_remember");
    const expForget = ctx.tools.defs.get("experience_forget");
    const expFeedback = ctx.tools.defs.get("experience_feedback");
    const expSearch = ctx.tools.defs.get("experience_search");

    const closedMemory = await remember.execute(
      { text: "闭源域的记忆不应跨域可见" },
      sessionExec("s-closed"),
    );
    const closedExperience = await expRemember.execute(
      { situation: "闭源域情境", lesson: "闭源域经验" },
      sessionExec("s-closed"),
    );

    const ossExec = sessionExec("s-oss");
    await assert.rejects(
      () => forget.execute({ memoryId: closedMemory.memoryId }, ossExec),
      /not found/,
    );
    await assert.rejects(
      () =>
        correct.execute(
          { memoryId: closedMemory.memoryId, text: "跨域改写" },
          ossExec,
        ),
      /not found/,
    );
    await assert.rejects(
      () => expForget.execute({ experienceId: closedExperience.experienceId }, ossExec),
      /not found/,
    );
    await assert.rejects(
      () =>
        expFeedback.execute(
          { experienceId: closedExperience.experienceId, success: true },
          ossExec,
        ),
      /not found/,
    );
    assert.deepEqual((await search.execute({ query: "闭源域" }, ossExec)).hits, []);
    assert.deepEqual((await list.execute({}, ossExec)).items, []);
    assert.deepEqual(
      (await expSearch.execute({ situation: "闭源域情境" }, ossExec)).items,
      [],
    );
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("memory owner routes filter by domain, allow allDomains and audit cross-domain operations", async () => {
  const domains = fakeDomainService({
    domains: [{ id: "oss" }, { id: "closed" }],
  });
  const h = await createMemoryHttpHarness({}, { astronexusDomains: domains });
  try {
    h.setPeer(OWNER_PEER);
    const memory = new SqliteMemoryStore(h.dbPath);
    const experience = new SqliteExperienceStore(h.dbPath);
    const episodes = new SqliteEpisodeStore(h.dbPath);
    let ossMemory;
    let ossExperience;
    let ossEpisode;
    try {
      await memory.ingest({
        kind: "fact",
        payload: { text: "default memory" },
        searchText: "default memory",
      });
      ossMemory = await memory.ingest({
        kind: "fact",
        payload: { text: "oss memory" },
        searchText: "oss memory",
        domainId: "oss",
      });
      await memory.ingest({
        kind: "fact",
        payload: { text: "closed memory" },
        searchText: "closed memory",
        domainId: "closed",
      });
      await experience.remember({ situation: "default situation", lesson: "l" });
      ossExperience = await experience.remember({
        situation: "oss situation",
        lesson: "l",
        domainId: "oss",
      });
      await experience.remember({
        situation: "closed situation",
        lesson: "l",
        domainId: "closed",
      });
      await episodes.record({
        sessionId: "s-default",
        turn: 1,
        transcript: [],
        startedAt: 1,
        endedAt: 2,
      });
      ossEpisode = await episodes.record({
        sessionId: "s-oss",
        turn: 1,
        transcript: [],
        startedAt: 1,
        endedAt: 2,
        domainId: "oss",
      });
      await episodes.record({
        sessionId: "s-closed",
        turn: 1,
        transcript: [],
        startedAt: 1,
        endedAt: 2,
        domainId: "closed",
      });
    } finally {
      await memory.close();
      await experience.close();
      await episodes.close();
    }

    assert.equal((await h.call("GET", "/export")).body.lines, 1);
    assert.equal((await h.call("GET", "/export?domainId=oss")).body.lines, 1);
    assert.equal((await h.call("GET", "/export?allDomains=1")).body.lines, 3);
    assert.equal((await h.call("GET", "/experience/export?domainId=oss")).body.lines, 1);
    assert.equal((await h.call("GET", "/experience/export?allDomains=1")).body.lines, 3);
    assert.equal((await h.call("GET", "/episode/export?domainId=closed")).body.lines, 1);
    assert.equal((await h.call("GET", "/episode/export?allDomains=1")).body.lines, 3);

    assert.equal((await h.call("GET", "/episode/list")).body.episodes.length, 1);
    assert.equal((await h.call("GET", "/episode/list?domainId=oss")).body.episodes.length, 1);
    assert.equal((await h.call("GET", "/episode/list?allDomains=1")).body.episodes.length, 3);
    for (const bad of [
      "/export?domainId=oss&allDomains=1",
      "/export?allDomains=maybe",
      "/episode/list?domainId=oss&allDomains=1",
    ]) {
      const result = await h.call("GET", bad);
      assert.equal(result.status, 400, bad);
      assert.equal(result.body.error.code, "INVALID_QUERY");
    }

    // Wrong-domain forget is not found; an explicit allDomains owner forget is audited.
    const wrongMemory = await h.call("POST", "/forget", {
      memoryId: ossMemory.event.memoryId,
      domainId: "closed",
    });
    assert.equal(wrongMemory.status, 404);
    const crossMemory = await h.call("POST", "/forget", {
      memoryId: ossMemory.event.memoryId,
      allDomains: 1,
    });
    assert.equal(crossMemory.status, 200);
    const wrongExperience = await h.call("POST", "/experience/forget", {
      experienceId: ossExperience.experience.experienceId,
      domainId: "closed",
    });
    assert.equal(wrongExperience.status, 404);
    const wrongEpisode = await h.call("POST", "/episode/forget", {
      episodeId: ossEpisode.episodeId,
      domainId: "closed",
    });
    assert.equal(wrongEpisode.status, 404);
    const crossEpisode = await h.call("POST", "/episode/forget", {
      episodeId: ossEpisode.episodeId,
      allDomains: 1,
    });
    assert.equal(crossEpisode.status, 200);

    const audit = new SqliteSessionOpsAuditStore(h.dbPath);
    try {
      const entries = audit.list({ limit: 50 });
      const exportAudit = entries.find(
        (entry) =>
          entry.action === "memory.export" &&
          entry.outcome === "ok" &&
          entry.detail?.allDomains === true,
      );
      assert.ok(exportAudit, "cross-domain export must be audited");
      const memoryForgetAudit = entries.find(
        (entry) =>
          entry.action === "memory.forget" &&
          entry.outcome === "ok" &&
          entry.detail?.memoryId === ossMemory.event.memoryId,
      );
      assert.ok(memoryForgetAudit);
      assert.equal(memoryForgetAudit.detail.domainId, "oss");
      assert.equal(memoryForgetAudit.detail.crossDomain, true);
      const episodeForgetAudit = entries.find(
        (entry) =>
          entry.action === "episode.forget" &&
          entry.outcome === "ok" &&
          entry.detail?.episodeId === ossEpisode.episodeId,
      );
      assert.ok(episodeForgetAudit);
      assert.equal(episodeForgetAudit.detail.domainId, "oss");
      assert.equal(episodeForgetAudit.detail.crossDomain, true);
    } finally {
      await audit.close();
    }
  } finally {
    await h.close();
  }
});

test("memory backfill replays each session into its trusted domain and skips autoMemory:false", async () => {
  const domains = fakeDomainService({
    bindings: {
      "s-oss": "oss",
      "s-closed": "closed",
      "s-secrets": "secrets",
    },
    domains: [{ id: "oss" }, { id: "closed" }, { id: "secrets", autoMemory: false }],
  });
  const h = await createMemoryHttpHarness({}, { astronexusDomains: domains });
  try {
    installSessionQuery(h, {
      "s-oss": { createdAt: 1_000, events: historyTurn("记住：OSS 回填端口是 3080") },
      "s-closed": { createdAt: 2_000, events: historyTurn("记住：闭源回填端口是 9090") },
      "s-secrets": { createdAt: 3_000, events: historyTurn("记住：密钥域不应自动回填") },
      "s-unbound": { createdAt: 4_000, events: historyTurn("记住：未绑定会话不得回填") },
    });
    h.setPeer(OWNER_PEER);

    const ossOnly = await h.call("POST", "/backfill", { domainId: "oss" });
    assert.equal(ossOnly.status, 200);
    assert.equal(ossOnly.body.sessions, 1);
    assert.equal(ossOnly.body.episodes, 1);
    assert.equal(ossOnly.body.facts, 1);
    const ossRows = parseJsonl((await h.call("GET", "/episode/export?domainId=oss")).body.jsonl);
    assert.deepEqual(ossRows.map((row) => row.sessionId), ["s-oss"]);

    const all = await h.call("POST", "/backfill", { allDomains: 1 });
    assert.equal(all.status, 200);
    assert.equal(all.body.sessions, 2);
    assert.equal(all.body.episodes, 1);
    assert.equal(all.body.facts, 1);
    const allRows = parseJsonl((await h.call("GET", "/episode/export?allDomains=1")).body.jsonl);
    assert.deepEqual(
      allRows.map((row) => [row.sessionId, row.domainId]).sort(),
      [
        ["s-closed", "closed"],
        ["s-oss", "oss"],
      ],
    );
    const facts = parseJsonl((await h.call("GET", "/export?allDomains=1")).body.jsonl);
    assert.deepEqual(
      facts.map((row) => row.domainId).sort(),
      ["closed", "oss"],
    );
    // The autoMemory:false domain and the unbound session produced nothing.
    const secretsBackfill = await h.call("POST", "/backfill", { domainId: "secrets" });
    assert.equal(secretsBackfill.status, 200);
    assert.equal(secretsBackfill.body.sessions, 0);
    assert.equal(parseJsonl((await h.call("GET", "/episode/export?domainId=secrets")).body.jsonl).length, 0);
  } finally {
    await h.close();
  }
});

/**
 * Minimal model of the DSH tools/pre-execute approval pipeline for the episode-forget tests:
 * an `ask` needs an answerer, `allowed-once` proceeds, and a missing/throwing answerer or a
 * rejection fails closed before the tool body runs.
 */
async function runToolThroughApproval(ctx, name, args, exec, answerer) {
  const preExecute = ctx.listeners.get("tools/pre-execute");
  const gate =
    typeof preExecute === "function"
      ? await preExecute({ name, arguments: args }, async () => ({ kind: "allow" }))
      : { kind: "allow" };
  if (gate?.kind === "ask") {
    if (typeof answerer !== "function") {
      return { executed: false, code: "APPROVAL_UNAVAILABLE" };
    }
    let outcome;
    try {
      outcome = await answerer({ name, arguments: args });
    } catch {
      return { executed: false, code: "APPROVAL_UNAVAILABLE" };
    }
    if (outcome !== "allowed-once") {
      return { executed: false, code: "APPROVAL_REJECTED" };
    }
  } else if (gate?.kind !== "allow") {
    return { executed: false, code: "DENIED" };
  }
  const tool = ctx.tools.defs.get(name);
  return { executed: true, value: await tool.execute(args, exec) };
}

test("episode_forget requires owner approval, stays in the trusted domain, audits, and returns only tombstone metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-episode-forget-"));
  const dbPath = join(dir, "memory.db");
  const domains = fakeDomainService({
    bindings: { "s-oss": "oss", "s-closed": "closed" },
    domains: [{ id: "oss" }, { id: "closed" }],
  });
  const ctx = createContext();
  try {
    const seed = new SqliteEpisodeStore(dbPath);
    let ossEpisode;
    let closedEpisode;
    try {
      ossEpisode = await seed.record({
        sessionId: "s-oss",
        turn: 1,
        transcript: [
          { role: "user", text: "secret oss transcript", seq: 1, source: "human" },
        ],
        source: "human",
        startedAt: 1,
        endedAt: 2,
        domainId: "oss",
      });
      closedEpisode = await seed.record({
        sessionId: "s-closed",
        turn: 1,
        transcript: [
          { role: "user", text: "secret closed transcript", seq: 1, source: "human" },
        ],
        source: "human",
        startedAt: 1,
        endedAt: 2,
        domainId: "closed",
      });
    } finally {
      await seed.close();
    }

    ctx.services.set("astronexusDomains", domains);
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const preExecute = ctx.listeners.get("tools/pre-execute");
    assert.equal(typeof preExecute, "function", "episode_forget must register an approval hook");
    const allowNext = async () => ({ kind: "allow" });
    const ask = await preExecute(
      {
        name: "episode_forget",
        arguments: { episodeId: ossEpisode.episodeId, reason: "cleanup" },
      },
      allowNext,
    );
    assert.equal(ask.kind, "ask");
    assert.match(ask.reason, new RegExp(String(ossEpisode.episodeId)));
    assert.match(ask.reason, /cleanup/);
    assert.match(ask.displayReason.en, /cleanup/);
    assert.match(ask.displayReason.zh, /cleanup/);
    assert.deepEqual(
      await preExecute({ name: "memory_search", arguments: { query: "x" } }, allowNext),
      { kind: "allow" },
      "read-only memory tools are not gated",
    );

    const tool = ctx.tools.defs.get("episode_forget");
    assert.equal(typeof tool?.execute, "function");
    const exec = sessionExec("s-oss");

    await assert.rejects(
      () =>
        tool.execute(
          { episodeId: closedEpisode.episodeId, domainId: "closed" },
          exec,
        ),
      /does not accept a domain override/,
    );
    await assert.rejects(
      () => tool.execute({ episodeId: closedEpisode.episodeId }, exec),
      /episode not found/,
      "a cross-domain episode must look missing",
    );
    await assert.rejects(
      () => tool.execute({ episodeId: ossEpisode.episodeId }, sessionExec("s-unbound")),
      /No trusted identity domain/,
    );
    await assert.rejects(
      () => tool.execute({ episodeId: ossEpisode.episodeId, reason: "x".repeat(501) }, exec),
      /at most 500 characters/,
    );

    const result = await tool.execute(
      { episodeId: ossEpisode.episodeId, reason: "cleanup" },
      exec,
    );
    assert.equal(result.episodeId, ossEpisode.episodeId);
    assert.equal(result.lifecycle, "soft_deleted");
    assert.equal(typeof result.forgottenAt, "number");
    assert.equal(result.reason, "cleanup");
    assert.equal(JSON.stringify(result).includes("secret oss transcript"), false);

    await assert.rejects(
      () => tool.execute({ episodeId: ossEpisode.episodeId }, exec),
      /episode already deleted/,
    );

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const tombstone = await episodes.get(ossEpisode.episodeId, { domainId: "oss" });
      assert.equal(tombstone?.lifecycle, "soft_deleted");
      assert.deepEqual(tombstone?.transcript, []);
      assert.equal(tombstone?.forgottenReason, "cleanup");
      const closed = await episodes.get(closedEpisode.episodeId, { domainId: "closed" });
      assert.equal(closed?.lifecycle, "active");
      assert.equal(closed?.transcript.length, 1);
    } finally {
      await episodes.close();
    }

    const audit = new SqliteSessionOpsAuditStore(dbPath);
    try {
      const entries = audit.list({ limit: 100 });
      const ok = entries.find(
        (entry) =>
          entry.action === "episode.forget" &&
          entry.outcome === "ok" &&
          entry.detail?.episodeId === ossEpisode.episodeId,
      );
      assert.ok(ok, "successful forget must be audited");
      assert.equal(ok.actor, "owner");
      assert.equal(ok.sessionId, "s-oss");
      assert.equal(ok.detail.domainId, "oss");
      assert.equal(ok.detail.crossDomain, false);
      assert.equal(ok.detail.transcriptMessages, 1);
      assert.equal(ok.reason, "cleanup");
      assert.ok(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "denied" &&
            /domain override/.test(entry.reason ?? ""),
        ),
        "a rejected domain override must be audited",
      );
      assert.ok(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "denied" &&
            /episode not found/.test(entry.reason ?? ""),
        ),
        "a cross-domain episode must be audited as not found",
      );
      assert.ok(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "denied" &&
            /No trusted identity domain/.test(entry.reason ?? ""),
        ),
        "an unresolved session must be audited",
      );
      assert.ok(
        entries.some(
          (entry) =>
            entry.action === "episode.forget" &&
            entry.outcome === "conflict" &&
            entry.detail?.episodeId === ossEpisode.episodeId,
        ),
        "a repeat forget must be audited as a conflict",
      );
    } finally {
      await audit.close();
    }
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("episode_forget approval fails closed when the owner denies or no answerer exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-memory-episode-approval-"));
  const dbPath = join(dir, "memory.db");
  const ctx = createContext();
  try {
    const seed = new SqliteEpisodeStore(dbPath);
    let episode;
    try {
      episode = await seed.record({
        sessionId: "s-oss",
        turn: 1,
        transcript: [{ role: "user", text: "keep me", seq: 1, source: "human" }],
        source: "human",
        startedAt: 1,
        endedAt: 2,
        domainId: "oss",
      });
    } finally {
      await seed.close();
    }
    ctx.services.set(
      "astronexusDomains",
      fakeDomainService({ bindings: { "s-oss": "oss" }, domains: [{ id: "oss" }] }),
    );
    apply(ctx, { dbPath, bootTokenBudget: 200 });
    const exec = sessionExec("s-oss");

    const noAnswerer = await runToolThroughApproval(
      ctx,
      "episode_forget",
      { episodeId: episode.episodeId },
      exec,
      undefined,
    );
    assert.deepEqual(noAnswerer, { executed: false, code: "APPROVAL_UNAVAILABLE" });
    const denied = await runToolThroughApproval(
      ctx,
      "episode_forget",
      { episodeId: episode.episodeId },
      exec,
      async () => "rejected",
    );
    assert.deepEqual(denied, { executed: false, code: "APPROVAL_REJECTED" });

    const episodes = new SqliteEpisodeStore(dbPath);
    try {
      const stillActive = await episodes.get(episode.episodeId, { domainId: "oss" });
      assert.equal(stillActive?.lifecycle, "active");
      assert.equal(stillActive?.transcript.length, 1);
    } finally {
      await episodes.close();
    }

    const allowed = await runToolThroughApproval(
      ctx,
      "episode_forget",
      { episodeId: episode.episodeId },
      exec,
      async () => "allowed-once",
    );
    assert.equal(allowed.executed, true);
    assert.equal(allowed.value.lifecycle, "soft_deleted");
  } finally {
    ctx.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
