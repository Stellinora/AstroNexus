import assert from "node:assert/strict";
import { test } from "node:test";

import { createOutbox } from "../sync/outbox.js";

/** In-memory storage with the same shape as the file-backed one. */
function memoryStorage() {
  let state = { sessions: {} };
  return {
    async read() {
      return JSON.parse(JSON.stringify(state));
    },
    async write(next) {
      state = next;
    },
    peek: () => state,
  };
}

/** A client whose append either succeeds or throws, recording what it saw. */
function fakeClient({ failTimes = 0 } = {}) {
  const seen = [];
  let failures = failTimes;
  return {
    seen,
    async append(sessionId, turns) {
      seen.push({ sessionId, seqs: turns.map((t) => t.seq) });
      if (failures > 0) {
        failures -= 1;
        throw new Error("offline");
      }
      return { accepted: turns.map((t) => t.turnId), duplicates: [], head: { lastSeq: turns.at(-1).seq } };
    },
  };
}

const turn = (seq) => ({ sessionId: "s1", turnId: `wsl:${seq}`, seq, at: seq, role: "user", content: { text: `t${seq}` } });

test("a turn that reaches the cloud leaves the outbox empty", async () => {
  const storage = memoryStorage();
  const client = fakeClient();
  const outbox = createOutbox({ client, storage });
  assert.equal(await outbox.push(turn(1)), true);
  assert.equal(await outbox.pending(), 0);
  assert.deepEqual(client.seen[0].seqs, [1]);
});

test("an offline turn stays queued and is shipped later", async () => {
  const storage = memoryStorage();
  const client = fakeClient({ failTimes: 1 });
  const outbox = createOutbox({ client, storage });
  assert.equal(await outbox.push(turn(1)), false, "第一次离线，应该留在队列里");
  assert.equal(await outbox.pending(), 1);

  assert.equal(await outbox.flushSession("s1"), true, "网络恢复后应该发出去");
  assert.equal(await outbox.pending(), 0);
});

test("turns are shipped in seq order and never twice", async () => {
  const storage = memoryStorage();
  const client = fakeClient({ failTimes: 3 });
  const outbox = createOutbox({ client, storage });
  await outbox.push(turn(2));
  await outbox.push(turn(1));
  await outbox.push(turn(1)); // 重试路径：同一 seq 不加两份
  const pending = storage.peek();
  assert.deepEqual(pending.sessions.s1.map((t) => t.seq), [1, 2]);

  await outbox.flushSession("s1");
  const shipped = client.seen.at(-1).seqs;
  assert.deepEqual(shipped, [1, 2], "按 seq 升序发出");
});

test("flushAll reports the sessions it could not ship", async () => {
  const storage = memoryStorage();
  let fail = true;
  const client = {
    async append(sessionId, turns) {
      if (fail) throw new Error("offline");
      return { accepted: turns.map((t) => t.turnId), duplicates: [] };
    },
  };
  const outbox = createOutbox({ client, storage });
  await outbox.push({ ...turn(1), sessionId: "a" });
  await outbox.push({ ...turn(1), sessionId: "b" });
  const result = await outbox.flushAll();
  assert.deepEqual(result.failed.sort(), ["a", "b"]);
  fail = false;
  const again = await outbox.flushAll();
  assert.deepEqual(again.failed, []);
  assert.equal(await outbox.pending(), 0);
});
