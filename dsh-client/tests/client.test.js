import assert from "node:assert/strict";
import { test } from "node:test";

import { createSyncClient } from "../sync/client.js";

/** A fetch stand-in that records calls and answers from a script. */
function fakeFetch(answers) {
  const calls = [];
  const impl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: url.split("/").pop(), body, headers: init.headers });
    const answer = answers.shift() ?? { status: 200, body: { ok: true, result: {} } };
    return {
      ok: answer.status < 400,
      status: answer.status,
      json: async () => answer.body,
    };
  };
  impl.calls = calls;
  return impl;
}

test("append sends the device token and the turns", async () => {
  const fetchImpl = fakeFetch([
    { status: 200, body: { ok: true, result: { accepted: [1, 2], duplicates: [], head: { lastSeq: 2 } } } },
  ]);
  const client = createSyncClient({ url: "https://cloud/_astronexus/sync/", token: "dev-token", fetchImpl });
  const result = await client.append("s1", [
    { seq: 1, at: 1, role: "user", content: { text: "hi" } },
    { seq: 2, at: 2, role: "assistant", content: { text: "hello" } },
  ], { title: "第一次" });

  assert.deepEqual(result.accepted, [1, 2]);
  assert.equal(fetchImpl.calls[0].url, "https://cloud/_astronexus/sync/append");
  assert.equal(fetchImpl.calls[0].headers.authorization, "Bearer dev-token");
  assert.equal(fetchImpl.calls[0].body.title, "第一次");
  assert.equal(fetchImpl.calls[0].body.turns.length, 2);
});

test("a 5xx is retried, a 4xx is not", async () => {
  const flaky = fakeFetch([
    { status: 503, body: { ok: false } },
    { status: 200, body: { ok: true, result: { accepted: [1], duplicates: [] } } },
  ]);
  const retrying = createSyncClient({ url: "https://c/sync", token: "t", fetchImpl: flaky, baseDelayMs: 10 });
  const result = await retrying.append("s1", [{ seq: 1, at: 1, role: "user", content: "x" }]);
  assert.deepEqual(result.accepted, [1]);
  assert.equal(flaky.calls.length, 2, "一次 5xx 之后应该重试");

  const rejecting = fakeFetch([{ status: 401, body: { ok: false, error: { message: "unknown device token" } } }]);
  const strict = createSyncClient({ url: "https://c/sync", token: "bad", fetchImpl: rejecting, baseDelayMs: 10 });
  await assert.rejects(
    () => strict.append("s1", [{ seq: 1, at: 1, role: "user", content: "x" }]),
    /unknown device token/,
  );
  assert.equal(rejecting.calls.length, 1, "4xx 不该重试");
});

test("pull passes the cursor and list asks for sessions", async () => {
  const fetchImpl = fakeFetch([
    { status: 200, body: { ok: true, result: { head: { lastSeq: 5 }, turns: [{ seq: 5 }] } } },
    { status: 200, body: { ok: true, result: { sessions: [{ sessionId: "s1" }] } } },
  ]);
  const client = createSyncClient({ url: "https://c/sync", token: "t", fetchImpl });
  const pulled = await client.pull("s1", { sinceCursor: 4 });
  assert.equal(pulled.head.lastSeq, 5);
  assert.equal(fetchImpl.calls[0].body.sinceCursor, 4);
  const listed = await client.list({ limit: 10 });
  assert.equal(listed.sessions.length, 1);
  assert.equal(fetchImpl.calls[1].body.limit, 10);
});

test("a missing url or token is refused at construction", () => {
  assert.throws(() => createSyncClient({ url: "", token: "t", fetchImpl: async () => ({}) }), /needs a url/);
  assert.throws(() => createSyncClient({ url: "https://c/sync", token: "", fetchImpl: async () => ({}) }), /needs a device token/);
});
