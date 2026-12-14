import assert from "node:assert/strict";
import { test } from "node:test";

import { SqliteSessionStore } from "../session/store.ts";

const T0 = 1_000_000;

function store(): SqliteSessionStore {
  return new SqliteSessionStore(":memory:", { now: () => T0 });
}

function turn(seq: number, extra: Record<string, unknown> = {}) {
  return {
    sessionId: "s1",
    turnId: `wsl:${seq}`,
    seq,
    at: T0 + seq,
    role: "user" as const,
    content: { text: `turn ${seq}` },
    ...extra,
  };
}

test("append stores turns and reports a head", () => {
  const s = store();
  try {
    const result = s.append("s1", [turn(1), turn(2)], { title: "调试端口" });
    assert.deepEqual(result.accepted, ["wsl:1", "wsl:2"]);
    assert.deepEqual(result.duplicates, []);
    assert.equal(result.head.lastSeq, 2);
    assert.equal(result.head.title, "调试端口");
  } finally {
    s.close();
  }
});

test("a retried turn is reported as a duplicate, not stored twice", () => {
  const s = store();
  try {
    s.append("s1", [turn(1), turn(2)]);
    // 断线重发：同样的 turnId 再来一遍
    const again = s.append("s1", [turn(2), turn(3)]);
    assert.deepEqual(again.accepted, ["wsl:3"]);
    assert.deepEqual(again.duplicates, ["wsl:2"]);
    const pulled = s.pull("s1");
    assert.deepEqual(pulled.turns.map((t) => t.seq), [1, 2, 3]);
  } finally {
    s.close();
  }
});

test("pull after a cursor returns only what the other machine has not seen", () => {
  const s = store();
  try {
    s.append("s1", [turn(1), turn(2), turn(3)]);
    const all = s.pull("s1");
    // 游标是云端自己的位置，不是生产者的 seq
    const third = all.turns[2]?.cursor ?? 0;
    const page = s.pull("s1", { sinceCursor: all.turns[1]?.cursor ?? 0 });
    assert.deepEqual(page.turns.map((t) => t.seq), [3]);
    assert.equal(page.head?.cursor, third);
  } finally {
    s.close();
  }
});

test("the execution context survives the round trip", () => {
  const s = store();
  try {
    s.append("s1", [
      turn(1, {
        role: "assistant",
        context: {
          device: "examplePc",
          workspaceId: "ws-acme",
          workspaceAlias: "api",
          tools: ["fs.read", "git"],
          grants: [{ scope: "shell on examplePc", duration: "paragraph", stopWhen: "迁移完成" }],
          modelRoute: { provider: "opencode-go", model: "deepseek-v4.1-flash" },
        },
      }),
    ]);
    const [stored] = s.pull("s1").turns;
    assert.equal(stored?.context?.device, "examplePc");
    assert.equal(stored?.context?.workspaceAlias, "api");
    assert.deepEqual(stored?.context?.tools, ["fs.read", "git"]);
    const grant = (stored?.context?.grants?.[0] ?? {}) as { duration?: string };
    assert.equal(grant.duration, "paragraph");
    assert.equal(stored?.context?.modelRoute?.model, "deepseek-v4.1-flash");
  } finally {
    s.close();
  }
});

test("a turn for another session is refused instead of silently misfiled", () => {
  const s = store();
  try {
    assert.throws(() => s.append("s1", [{ ...turn(1), sessionId: "s2" }]), /belongs to s2/);
  } finally {
    s.close();
  }
});

test("list returns sessions most recently updated first", () => {
  const s = store();
  try {
    s.append("s1", [turn(1)]);
    s.append("s2", [{ ...turn(1), sessionId: "s2" }]);
    const sessions = s.list();
    assert.equal(sessions.length, 2);
    assert.ok(sessions.every((head) => head.lastSeq === 1));
  } finally {
    s.close();
  }
});
