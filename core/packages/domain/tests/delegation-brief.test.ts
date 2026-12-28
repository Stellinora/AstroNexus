import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExperienceEvent, ExperienceHit, ExperienceSearchQuery } from "@astronexus/dsh-domain/experience/contracts.ts";
import { selectExperienceForInjection } from "@astronexus/dsh-domain/experience/inject.ts";
import { buildDelegationBrief, type DelegationMemory } from "@astronexus/dsh-domain/executor/delegation-brief.ts";
import type { BootRequest } from "@astronexus/dsh-domain/memory/contracts.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";

function experience(id: string, lesson: string): ExperienceEvent {
  return {
    eventId: 1,
    experienceId: id,
    domainId: "default",
    supersedesId: null,
    situation: "部署服务",
    action: "检查旧实例",
    outcome: "",
    lesson,
    conditions: [],
    tags: [],
    baseConfidence: 0.8,
    confidence: 0.8,
    successCount: 0,
    failureCount: 0,
    lifecycle: "active",
    reason: null,
    projectId: null,
    visibility: "global",
    sourceRefs: [],
    eventTime: 1,
    ingestedAt: 1,
    externalId: null,
  };
}

function hit(id: string, lesson: string): ExperienceHit {
  return { experience: experience(id, lesson), score: 1 };
}

test("without a memory service the objective is returned verbatim", () => {
  assert.equal(buildDelegationBrief(undefined, "  原样任务  ", "p1"), "  原样任务  ");
  assert.equal(buildDelegationBrief({}, "原样任务", "p1"), "原样任务");
  assert.equal(
    buildDelegationBrief({ projectId: "p1", searchSync: () => [] }, "原样任务", "p1"),
    "原样任务",
  );
});

test("memory and experience reads stay bounded and use the explicit project scope", () => {
  const seen: {
    boot?: BootRequest | undefined;
    search?: ExperienceSearchQuery | undefined;
  } = {};
  const memory: DelegationMemory = {
    projectId: "deployment-project",
    boot(request) {
      seen.boot = request;
      return {
        items: [],
        text: "Known long-term memory:\n- [fact] 部署端口是 3080",
        tokenEstimate: 12,
      };
    },
    searchSync(query) {
      seen.search = query;
      return [
        hit("e1", "先确认旧实例已停止"),
        hit("e2", "再检查端口占用"),
        hit("e3", "第三条经验不应进入简报"),
      ];
    },
  };

  const brief = buildDelegationBrief(memory, "重新部署服务", "explicit-project");

  assert.equal(seen.boot?.tokenBudget, 300);
  assert.equal(seen.boot?.projectId, "explicit-project");
  assert.equal(seen.search?.situation, "重新部署服务");
  assert.equal(seen.search?.limit, 10);
  assert.equal(seen.search?.projectId, "explicit-project");
  assert.match(brief, /重新部署服务/);
  assert.match(brief, /部署端口是 3080/);
  assert.match(brief, /先确认旧实例已停止/);
  assert.match(brief, /再检查端口占用/);
  // The experience block is capped at two items, so the third never travels in the objective.
  assert.equal(brief.includes("第三条经验不应进入简报"), false);
  assert.match(brief, /执行器无权访问/);
});

test("a missing caller scope falls back to the memory service's deployment project", () => {
  const seen: string[] = [];
  const memory: DelegationMemory = {
    projectId: "deployment-project",
    boot(request) {
      seen.push(`boot:${request?.projectId ?? "none"}`);
      return { items: [], text: "", tokenEstimate: 0 };
    },
    searchSync(query) {
      seen.push(`search:${query.projectId ?? "none"}`);
      return [];
    },
  };

  assert.equal(buildDelegationBrief(memory, "原样任务"), "原样任务");
  assert.deepEqual(seen, ["boot:deployment-project", "search:deployment-project"]);
});

test("a failing memory service degrades to the objective instead of failing the task", () => {
  const broken: DelegationMemory = {
    projectId: "p1",
    boot() {
      throw new Error("memory database unavailable");
    },
    searchSync() {
      throw new Error("experience index unavailable");
    },
  };
  assert.equal(buildDelegationBrief(broken, "原样任务", "p1"), "原样任务");
});

test("credential-shaped memory text is redacted before the brief leaves the cloud", () => {
  const memory: DelegationMemory = {
    projectId: "p1",
    boot: () => ({
      items: [],
      text:
        "Known long-term memory:\n" +
        "- [fact] API_KEY=sk-abcdefghijklmnop1234567890\n" +
        "- [fact] Authorization: Bearer abcdefghijklmnop",
      tokenEstimate: 20,
    }),
    searchSync: () => [
      {
        experience: {
          ...experience("e1", "不要把 password: hunter2-very-secret 写进任务"),
          projectId: "p1",
        },
        score: 1,
      },
    ],
  };
  const brief = buildDelegationBrief(memory, "重新部署服务", "p1");
  assert.match(brief, /\[redacted\]/);
  assert.equal(brief.includes("sk-abcdefghijklmnop1234567890"), false);
  assert.equal(brief.includes("abcdefghijklmnop"), false);
  assert.equal(brief.includes("hunter2-very-secret"), false);
  assert.match(brief, /重新部署服务/);
});

test("the brief respects memory project visibility and never includes another project's text", async () => {
  const store = new SqliteMemoryStore(":memory:");
  try {
    await store.ingest({
      kind: "fact",
      payload: { text: "全局可见的部署端口是 3080" },
      searchText: "全局可见的部署端口是 3080",
      visibility: "global",
      projectId: null,
    });
    await store.ingest({
      kind: "fact",
      payload: { text: "项目一的部署约定" },
      searchText: "项目一的部署约定",
      visibility: "project",
      projectId: "p1",
    });
    await store.ingest({
      kind: "fact",
      payload: { text: "OTHER-PROJECT-TOKEN 不应泄露" },
      searchText: "OTHER-PROJECT-TOKEN 不应泄露",
      visibility: "project",
      projectId: "p2",
    });

    const memory: DelegationMemory = {
      projectId: "p1",
      boot: (request) => store.boot(request),
      searchSync: () => [],
    };
    const brief = buildDelegationBrief(memory, "重新部署", null);

    assert.match(brief, /全局可见的部署端口是 3080/);
    assert.match(brief, /项目一的部署约定/);
    assert.equal(brief.includes("OTHER-PROJECT-TOKEN"), false);
    assert.equal(brief.includes("不应泄露"), false);
  } finally {
    await store.close();
  }
});

test("duplicate, blank and whitespace-varied memory entries are collapsed in the brief", () => {
  const experienceLine = "- When 部署服务 → 先确认旧实例已停止; action: 检查旧实例 (confidence 0.80)";
  const memory: DelegationMemory = {
    projectId: "p1",
    boot: () => ({
      items: [],
      text: [
        "Known long-term memory:",
        "",
        "   ",
        "- [fact]\t部署端口   是 3080",
        "- [fact] 部署端口 是 3080",
        experienceLine,
      ].join("\n"),
      tokenEstimate: 20,
    }),
    searchSync: () => [hit("e1", "先确认旧实例已停止")],
  };

  const brief = buildDelegationBrief(memory, "重新部署服务", "p1");

  assert.match(brief, /- \[fact\] 部署端口 是 3080/);
  assert.equal(brief.split("- [fact] 部署端口 是 3080").length - 1, 1);
  // The experience line is already in memory, so the experience block has no body left.
  assert.equal(brief.includes(experienceLine), true);
  assert.equal(brief.includes("Known experience"), false);
});

test("knowledge and experience text is bounded and empty entries are discarded", () => {
  const knowledge = Array.from(
    { length: 20 },
    (_, index) => `- [fact] K${index} ${"x".repeat(80)}`,
  ).join("\n");
  const memory: DelegationMemory = {
    projectId: "p1",
    boot: () => ({ items: [], text: knowledge, tokenEstimate: 100 }),
    searchSync: () => [],
  };

  const brief = buildDelegationBrief(memory, "任务", "p1");

  assert.match(brief, /- \[fact\] K0 /);
  assert.equal(brief.includes("- [fact] K19 "), false);
  // Knowledge is capped well below the 20-line input; no empty or duplicated lines remain.
  assert.equal(brief.includes("\n\n\n"), false);
  assert.ok(brief.length < 900, `brief should be bounded, got ${brief.length} chars`);
});

test("experience selection supports a minimum score and deduplicates repeated entries", () => {
  const hits: ExperienceHit[] = [
    { experience: experience("e1", "先确认旧实例已停止"), score: 2 },
    { experience: experience("e2", "再检查端口占用"), score: 0.5 },
    { experience: experience("e1", "先确认旧实例已停止"), score: 2 },
  ];

  const defaultPicked = selectExperienceForInjection(hits);
  assert.equal(defaultPicked.items.length, 2);

  const scored = selectExperienceForInjection(hits, { minScore: 1 });
  assert.equal(scored.items.length, 1);
  assert.equal(scored.items[0]?.experienceId, "e1");
  assert.equal(scored.text.split("先确认旧实例已停止").length - 1, 1);
});

test("an explicit identity domain is passed to both memory and experience reads", () => {
  const seen: {
    boot?: BootRequest | undefined;
    search?: ExperienceSearchQuery | undefined;
  } = {};
  const memory: DelegationMemory = {
    projectId: "deployment-project",
    boot(request) {
      seen.boot = request;
      return { items: [], text: "Known long-term memory:\n- [fact] 域内知识", tokenEstimate: 10 };
    },
    searchSync(query) {
      seen.search = query;
      return [];
    },
  };

  buildDelegationBrief(memory, "重新部署服务", "p1", "oss");
  assert.equal(seen.boot?.projectId, "p1");
  assert.equal(seen.boot?.domainId, "oss");
  assert.equal(seen.search?.projectId, "p1");
  assert.equal(seen.search?.domainId, "oss");

  // Omitting the domain leaves the memory service's configured default in charge.
  buildDelegationBrief(memory, "重新部署服务", "p1");
  assert.equal(seen.boot?.domainId, undefined);
  assert.equal(seen.search?.domainId, undefined);
});
