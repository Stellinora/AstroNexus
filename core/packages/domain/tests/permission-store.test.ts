import assert from "node:assert/strict";
import { test } from "node:test";

import { SqlitePermissionStore } from "../permission/store.ts";

const INTENT = { what: "在 examplePc 跑 shell", why: "跑迁移脚本", fallback: "只列出命令" };

function store(singleMaxAgeMs = 15 * 60 * 1000) {
  return new SqlitePermissionStore(":memory:", { now: () => 1_000, singleMaxAgeMs });
}

function ask(s: SqlitePermissionStore, requested: "permanent" | "single" | "paragraph", extra: Record<string, unknown> = {}) {
  return s.request({ sessionId: "s1", deviceId: "examplePc", capability: "shell", intent: INTENT, requested, ...extra });
}

test("a request stores the intent a person can judge", () => {
  const s = store();
  try {
    const request = ask(s, "single");
    assert.equal(request.intent.what, "在 examplePc 跑 shell");
    assert.equal(request.intent.fallback, "只列出命令");
    assert.equal(request.decision, null);
    assert.equal(s.pending("s1").length, 1);
    // 只给一串权限名不算"能审"的请求
    assert.throws(
      () => s.request({ sessionId: "s1", deviceId: "examplePc", capability: "shell", intent: { what: "shell", why: "" }, requested: "single" }),
      /intent\.what and intent\.why/,
    );
  } finally {
    s.close();
  }
});

test("a paragraph grant without an end condition is refused", () => {
  const s = store();
  try {
    assert.throws(() => ask(s, "paragraph"), /stopWhen/);
    const ok = ask(s, "paragraph", { stopWhen: "迁移脚本退出" });
    assert.equal(ok.requested, "paragraph");
  } finally {
    s.close();
  }
});

test("permanent lasts until the session ends, and only for that scope", () => {
  const s = store();
  try {
    const request = ask(s, "permanent");
    s.answer(request.requestId, { kind: "permanent" });
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, true);
    // 别的机器、别的能力都不跟着给
    assert.equal(s.check({ sessionId: "s1", deviceId: "desktop", capability: "shell" }).allowed, false);
    s.closeSession("s1");
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
  } finally {
    s.close();
  }
});

test("single dies on use, and otherwise on the next user message", () => {
  const s = store();
  try {
    const a = ask(s, "single");
    const g = s.answer(a.requestId, { kind: "single" })!;
    assert.equal(s.consume(g.grantId)?.usedAt, 1000);
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);

    const b = ask(s, "single");
    s.answer(b.requestId, { kind: "single" });
    assert.equal(s.onUserMessage("s1"), 1, "下一条用户消息到达时未用掉的那条要失效");
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
  } finally {
    s.close();
  }
});

test("a paragraph grant stays until someone ends it, and records who", () => {
  const s = store();
  try {
    const request = ask(s, "paragraph", { stopWhen: "迁移脚本退出" });
    const g = s.answer(request.requestId, { kind: "paragraph" })!;
    assert.equal(g.stopWhen, "迁移脚本退出");
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, true);
    const revoked = s.revoke(g.grantId, "迁移已结束");
    assert.equal(revoked?.revokeReason, "迁移已结束");
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
  } finally {
    s.close();
  }
});

test("deny grants nothing but keeps the request for the record", () => {
  const s = store();
  try {
    const request = ask(s, "single");
    assert.equal(s.answer(request.requestId, { deny: true }), undefined);
    assert.equal(s.check({ sessionId: "s1", deviceId: "examplePc", capability: "shell" }).allowed, false);
    assert.equal(s.pending("s1").length, 0);
    // 已回答的不能再答一遍
    assert.throws(() => s.answer(request.requestId, { deny: true }), /already answered/);
  } finally {
    s.close();
  }
});

test("the answer may be narrower than the request", () => {
  const s = store();
  try {
    const request = ask(s, "permanent");
    const g = s.answer(request.requestId, { kind: "single" })!;
    assert.equal(g.kind, "single");
  } finally {
    s.close();
  }
});
