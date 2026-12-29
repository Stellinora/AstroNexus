import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { PushStreamRegistry, PushStreamError } from "../lib/push-stream.js";
import { auditEntries, cookieHeader, login, openSse, request, startGatewayHarness } from "./helpers.js";

function fakeResponse() {
  const res = new EventEmitter();
  res.chunks = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.write = (chunk) => {
    res.chunks.push(chunk);
    return true;
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit("close");
  };
  return res;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 1_000, intervalMs = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await wait(intervalMs);
  }
  throw new Error("timed out waiting for condition");
}

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

function payloadOf(token) {
  const body = token.split(".")[1];
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
}

async function registerSubscription(h, access, token) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/push/register",
    headers: { ...bearer(access), "content-type": "application/json" },
    body: JSON.stringify({ provider: "fcm", platform: "android", token }),
  });
}

test("stream registry delivers the content-free event to one session and removes streams on close", () => {
  const registry = new PushStreamRegistry({ keepaliveMs: 60_000 });
  const first = fakeResponse();
  const second = fakeResponse();
  const other = fakeResponse();
  try {
    const firstRecord = registry.register({ sessionId: "sid-a", ownerId: "owner", res: first });
    registry.register({ sessionId: "sid-a", ownerId: "owner", res: second });
    registry.register({ sessionId: "sid-b", ownerId: "owner", res: other });
    assert.equal(registry.count("sid-a"), 2);
    assert.equal(registry.count("sid-b"), 1);
    assert.equal(registry.countAll(), 3);
    assert.equal(registry.hasSession("sid-a"), true);
    assert.deepEqual(registry.activeSessions().sort(), ["sid-a", "sid-b"]);

    const payload = {
      v: 1,
      id: "opaque-id",
      kind: "approval.requested",
      ts: 123,
      target: { sessionId: "sid-a", requestId: "req-1" },
    };
    assert.equal(registry.deliver("sid-a", payload), 2);
    const frame = `event: push\ndata: ${JSON.stringify(payload)}\n\n`;
    assert.equal(first.chunks.join(""), frame);
    assert.equal(second.chunks.join(""), frame);
    assert.equal(other.chunks.length, 0);
    assert.equal(registry.deliver("sid-missing", payload), 0);

    first.emit("close");
    assert.equal(registry.count("sid-a"), 1);
    assert.equal(firstRecord.timer, undefined);
    second.emit("end");
    assert.equal(registry.count("sid-a"), 0);
    assert.equal(registry.hasSession("sid-a"), false);
    assert.equal(registry.deliver("sid-a", payload), 0);
    other.emit("error", new Error("socket reset"));
    assert.equal(registry.countAll(), 0);
  } finally {
    registry.closeAll();
  }
});

test("stream registry enforces the per-session limit and removes dead writes", () => {
  const registry = new PushStreamRegistry({ keepaliveMs: 60_000, maxStreamsPerSession: 2 });
  const first = fakeResponse();
  const second = fakeResponse();
  try {
    registry.register({ sessionId: "sid-limit", res: first });
    registry.register({ sessionId: "sid-limit", res: second });
    assert.throws(
      () => registry.register({ sessionId: "sid-limit", res: fakeResponse() }),
      (error) =>
        error instanceof PushStreamError &&
        error.status === 409 &&
        error.code === "gateway/push-stream-limit-exceeded",
    );
    assert.equal(registry.count("sid-limit"), 2);

    // A stream whose write throws is dropped and never breaks the other stream.
    first.write = () => {
      throw new Error("EPIPE");
    };
    assert.equal(registry.deliver("sid-limit", { v: 1, kind: "job.completed" }), 1);
    assert.equal(registry.count("sid-limit"), 1);

    // An ended response is not written to and is removed on the next delivery.
    second.writableEnded = true;
    assert.equal(registry.deliver("sid-limit", { v: 1, kind: "job.completed" }), 0);
    assert.equal(registry.count("sid-limit"), 0);

    const replacement = registry.register({ sessionId: "sid-limit", res: fakeResponse() });
    assert.equal(registry.count("sid-limit"), 1);
    assert.equal(registry.unregister(replacement), true);
    assert.equal(registry.unregister(replacement), false);
  } finally {
    registry.closeAll();
  }
});

test("stream keepalive comments stop when the stream closes", async () => {
  const registry = new PushStreamRegistry({ keepaliveMs: 10 });
  const res = fakeResponse();
  try {
    const record = registry.register({ sessionId: "sid-keepalive", res });
    await waitFor(() => res.chunks.join("").includes(": keepalive\n\n"));
    assert.equal(res.chunks.join("").includes(": keepalive\n\n"), true);
    assert.equal(record.closed, false);
    res.emit("close");
    const afterClose = res.chunks.length;
    await wait(35);
    assert.equal(res.chunks.length, afterClose);
    assert.equal(record.timer, undefined);
    assert.equal(registry.count("sid-keepalive"), 0);
  } finally {
    registry.closeAll();
  }
});

test("GET /client/push/stream authenticates, binds to the token sid and delivers events", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const other = await login(h.gateway.port);
    const sid = payloadOf(owner.body.accessToken).sid;
    const otherSid = payloadOf(other.body.accessToken).sid;

    const anonymous = await request({ port: h.gateway.port, path: "/client/push/stream" });
    assert.equal(anonymous.status, 401);
    const wrongMethod = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/stream",
      headers: bearer(owner.body),
    });
    assert.equal(wrongMethod.status, 405);

    const stream = await openSse({
      port: h.gateway.port,
      path: `/client/push/stream?sessionId=${encodeURIComponent(otherSid)}&clientId=${encodeURIComponent(otherSid)}`,
      headers: bearer(owner.body),
    });
    try {
      assert.equal(stream.status, 200);
      assert.match(stream.headers["content-type"], /^text\/event-stream/u);
      assert.equal(stream.headers["cache-control"], "no-cache, no-transform");
      assert.equal(stream.headers["x-accel-buffering"], "no");
      assert.equal(stream.headers.connection, "keep-alive");
      assert.equal(stream.headers["set-cookie"], undefined);
      assert.match(stream.text(), /: connected/u);
      // A query string can never move the stream to another session.
      assert.equal(h.gateway.push.sessionStreamCount(sid), 1);
      assert.equal(h.gateway.push.sessionStreamCount(otherSid), 0);

      assert.equal((await registerSubscription(h, owner.body, "fcm-token-stream-0123456789")).status, 200);
      const queued = h.gateway.push.enqueue({
        type: "job.finished",
        status: "completed",
        jobId: "job-stream-route",
        sessionId: sid,
        title: "secret title",
      });
      assert.equal(queued.ok, true);
      const summary = await h.gateway.push.flush();
      assert.equal(summary.ok, true);
      assert.equal(summary.delivered, 1);

      const text = await stream.waitForText("event: push");
      const line = text.split("\n").find((entry) => entry.startsWith("data: "));
      assert.ok(line);
      const payload = JSON.parse(line.slice("data: ".length));
      assert.equal(payload.v, 1);
      assert.equal(payload.kind, "job.completed");
      assert.deepEqual(payload.target, { sessionId: sid, jobId: "job-stream-route" });
      assert.equal(JSON.stringify(payload).includes("secret"), false);
      assert.equal(text.includes("secret"), false);

      const entries = await auditEntries(h);
      const auditText = JSON.stringify(entries);
      assert.equal(
        entries.some((entry) => entry.event === "push.stream" && entry.outcome === "ok" && entry.sessionId === sid),
        true,
      );
      assert.equal(
        entries.some(
          (entry) =>
            entry.event === "push.dispatch" &&
            entry.outcome === "ok" &&
            entry.kind === "job.completed" &&
            entry.provider === "stream",
        ),
        true,
      );
      assert.equal(auditText.includes("fcm-token-stream-0123456789"), false);
    } finally {
      stream.close();
    }
    await waitFor(() => h.gateway.push.sessionStreamCount(sid) === 0);
  } finally {
    await h.close();
  }
});

test("GET /client/push/stream supports cookie auth and enforces the per-session stream limit", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const cookies = cookieHeader(owner.response);
    const sid = payloadOf(owner.body.accessToken).sid;
    const streams = [];
    try {
      const cookieStream = await openSse({
        port: h.gateway.port,
        path: "/client/push/stream",
        headers: { cookie: cookies },
      });
      streams.push(cookieStream);
      assert.equal(cookieStream.status, 200);
      assert.match(cookieStream.text(), /: connected/u);

      for (let index = 1; index < h.gateway.push.streamStatus().maxStreamsPerSession; index += 1) {
        streams.push(
          await openSse({
            port: h.gateway.port,
            path: "/client/push/stream",
            headers: bearer(owner.body),
          }),
        );
      }
      assert.equal(h.gateway.push.sessionStreamCount(sid), h.gateway.push.streamStatus().maxStreamsPerSession);
      const limited = await request({
        port: h.gateway.port,
        path: "/client/push/stream",
        headers: bearer(owner.body),
      });
      assert.equal(limited.status, 409);
      assert.equal(limited.json().error.code, "gateway/push-stream-limit-exceeded");
      assert.match(limited.headers["content-type"], /^application\/json/u);
      const auditText = JSON.stringify(await auditEntries(h));
      assert.match(auditText, /"event":"push\.error","outcome":"error","reason":"gateway\/push-stream-limit-exceeded"/u);
    } finally {
      for (const stream of streams) stream.close();
    }
    await waitFor(() => h.gateway.push.sessionStreamCount(sid) === 0);
  } finally {
    await h.close();
  }
});

test("session revocation ends the session's push stream", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const sid = payloadOf(first.body.accessToken).sid;
    const stream = await openSse({
      port: h.gateway.port,
      path: "/client/push/stream",
      headers: bearer(first.body),
    });
    try {
      assert.equal(h.gateway.push.sessionStreamCount(sid), 1);
      const revoke = await request({
        port: h.gateway.port,
        method: "POST",
        path: "/client/auth/sessions/revoke",
        headers: { ...bearer(second.body), "content-type": "application/json" },
        body: JSON.stringify({ id: sid }),
      });
      assert.equal(revoke.status, 200);
      assert.equal(h.gateway.push.sessionStreamCount(sid), 0);
    } finally {
      stream.close();
    }
  } finally {
    await h.close();
  }
});
