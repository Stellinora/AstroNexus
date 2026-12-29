import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenStore } from "../lib/auth.js";
import { PUSH_KINDS, buildPushPayload, classifyPushEvent, isPushPayload } from "../lib/push.js";
import { PushOutbox } from "../lib/push-outbox.js";
import { FcmPushProvider, FakePushProvider, PushProviderRegistry } from "../lib/push-providers.js";
import { PushRegistry } from "../lib/push-registry.js";

const SIGNING_SECRET = "token-signing-secret-0123456789abcdef";
const DEVICE_TOKEN = "fcm-token-outbox-0123456789";

function environment({ current = { value: 1_000_000 }, ttlMs = 60_000, outboxTtlMs = ttlMs, maxSubscriptionsPerSession = 8, provider, token = DEVICE_TOKEN, streams } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-push-outbox-"));
  const store = new TokenStore({
    signingSecret: SIGNING_SECRET,
    accessTtlSeconds: 60,
    refreshTtlSeconds: 3600,
    statePath: join(dir, "state.json"),
    now: () => current.value,
  });
  const pair = store.issuePair();
  const fake = provider ?? new FakePushProvider();
  const providers = new PushProviderRegistry([fake]);
  const registry = new PushRegistry({
    tokenStore: store,
    providers,
    now: () => current.value,
    ttlMs,
    maxSubscriptionsPerSession,
  });
  const audit = [];
  const outbox = new PushOutbox({
    registry,
    providers,
    streams,
    audit: { record(entry) { audit.push(entry); } },
    now: () => current.value,
    ttlMs: outboxTtlMs,
  });
  const sid = pair.payload.sid;
  const registration = registry.register({
    sessionId: sid,
    provider: "fcm",
    platform: "android",
    token,
  });
  return {
    dir,
    current,
    store,
    pair,
    sid,
    fake,
    providers,
    registry,
    outbox,
    audit,
    registration,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("classifier maps the closed attention set and drops device/unknown events", () => {
  const cases = [
    [{ type: "approval.requested", requestId: "req-1", sessionId: "sess-1" }, "approval.requested"],
    [{ type: "permission.requested", requestId: "req-2", sessionId: "sess-2" }, "approval.requested"],
    [{ type: "userQuestions.pending", questionId: "q-1", sessionId: "sess-1" }, "question.requested"],
    [{ type: "job.finished", status: "completed", jobId: "job-1" }, "job.completed"],
    [{ type: "job.finished", status: "failed", jobId: "job-2" }, "job.failed"],
    [{ type: "session.finished", status: "completed", sessionId: "sess-1", seq: 7 }, "session.completed"],
    [{ type: "session.finished", status: "error", sessionId: "sess-1", seq: 8 }, "session.failed"],
    [{ type: "client.update.finished", status: "completed", deviceId: "dev-1", updateId: "upd-1" }, "client.update.completed"],
    [{ type: "client.update.finished", status: "failed", deviceId: "dev-2", updateId: "upd-2" }, "client.update.failed"],
    [{ type: "security.alert", eventId: "sec-1" }, "security.alert"],
  ];
  for (const [event, kind] of cases) {
    assert.equal(classifyPushEvent(event)?.kind, kind, JSON.stringify(event));
  }
  assert.deepEqual([...PUSH_KINDS].sort(), [
    "approval.requested",
    "client.update.completed",
    "client.update.failed",
    "job.completed",
    "job.failed",
    "question.requested",
    "security.alert",
    "session.completed",
    "session.failed",
  ]);
  assert.equal(classifyPushEvent({ type: "message.delta", sessionId: "sess-1" }), undefined);
  assert.equal(classifyPushEvent({ type: "approval.requested", ownerVisible: false }), undefined);
  assert.equal(classifyPushEvent({ type: "approval.requested", source: "executor" }), undefined);
  assert.equal(classifyPushEvent({ type: "job.finished", status: "unknown", jobId: "job-3" }), undefined);
  assert.equal(classifyPushEvent(null), undefined);
});

test("payload v1 is content-free and only carries locating ids", () => {
  const event = {
    type: "approval.requested",
    requestId: "req-1",
    sessionId: "sess-1",
    id: "upstream-event-id",
    title: "secret title",
    body: "secret body",
    token: "secret-token",
    target: { sessionId: "sess-1", token: "secret-target-token", text: "secret text" },
  };
  const classified = classifyPushEvent(event);
  assert.equal(classified.kind, "approval.requested");
  assert.deepEqual(classified.target, { sessionId: "sess-1", requestId: "req-1" });
  assert.equal(classified.dedupeKey.startsWith("approval.requested:"), true);
  assert.equal(JSON.stringify(classified).includes("secret"), false);

  const payload = buildPushPayload({
    kind: "approval.requested",
    target: { sessionId: "sess-1", requestId: "req-1", token: "secret", text: "secret" },
    id: "opaque-id",
    ts: 123,
  });
  assert.deepEqual(payload, {
    v: 1,
    id: "opaque-id",
    kind: "approval.requested",
    ts: 123,
    target: { sessionId: "sess-1", requestId: "req-1" },
  });
  assert.equal(isPushPayload(payload), true);
  assert.equal(isPushPayload({ ...payload, title: "secret" }), false);
  assert.equal(isPushPayload({ ...payload, kind: "message.delta" }), false);

  const generated = buildPushPayload({ kind: "job.completed", target: { jobId: "job-1" }, ts: 456 });
  assert.match(generated.id, /^[0-9a-f-]{36}$/u);
  assert.notEqual(generated.id, "upstream-event-id");
  assert.deepEqual(generated.target, { jobId: "job-1" });
  assert.throws(() => buildPushPayload({ kind: "message.delta" }), TypeError);
});

test("registry enforces TTL, per-session limits and UNREGISTERED removal", () => {
  const env = environment({ ttlMs: 1000, maxSubscriptionsPerSession: 2 });
  try {
    assert.equal(env.registry.list(env.sid).length, 1);
    env.registry.register({ sessionId: env.sid, provider: "fcm", platform: "android", token: "fcm-token-two-0123456789" });
    assert.throws(
      () => env.registry.register({ sessionId: env.sid, provider: "fcm", platform: "android", token: "fcm-token-three-0123456789" }),
      (error) => error.code === "gateway/push-limit-exceeded",
    );
    env.current.value += 500;
    const refreshed = env.registry.register({
      sessionId: env.sid,
      provider: "fcm",
      platform: "android",
      token: DEVICE_TOKEN,
      metadata: { deviceModel: "Pixel 9" },
    });
    assert.equal(refreshed.created, false);
    assert.equal(refreshed.subscription.id, env.registration.subscription.id);
    assert.equal(refreshed.subscription.expiresAt, env.current.value + 1000);
    assert.equal(env.registry.list(env.sid).length, 2);

    // The un-refreshed second subscription expires, the refreshed one is still active.
    env.current.value = 1_002_000;
    assert.equal(env.registry.list(env.sid).length, 0);
    assert.deepEqual(env.registry.dispatchTargets("owner"), []);
    assert.equal(env.registry.register({ sessionId: env.sid, provider: "fcm", platform: "android", token: DEVICE_TOKEN }).created, true);
    const id = env.registry.list(env.sid)[0].id;
    assert.equal(env.registry.removeUnregistered(id), true);
    assert.equal(env.registry.list(env.sid).length, 0);
  } finally {
    env.cleanup();
  }
});

test("rotating the signing secret clears push subscriptions and their raw tokens", () => {
  const env = environment();
  try {
    assert.equal(env.registry.list(env.sid).length, 1);
    const rotated = new TokenStore({
      signingSecret: "a-different-token-signing-secret-0123456789",
      accessTtlSeconds: 60,
      refreshTtlSeconds: 3600,
      statePath: env.store.statePath,
      now: () => env.current.value,
    });
    assert.equal(Object.keys(rotated.state.pushSubscriptions).length, 0);
    assert.equal(readFileSync(env.store.statePath, "utf8").includes(DEVICE_TOKEN), false);
  } finally {
    env.cleanup();
  }
});

test("fake provider delivery is content-free and deduped by event identity", async () => {
  const env = environment();
  try {
    const event = {
      type: "approval.requested",
      requestId: "req-1",
      sessionId: env.sid,
      id: "upstream-event-id",
      title: "secret title",
      body: "secret body",
      token: "secret-token",
    };
    const queued = env.outbox.enqueue(event);
    assert.equal(queued.ok, true);
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, true);
    assert.equal(summary.delivered, 1);
    assert.equal(env.fake.sent.length, 1);
    const message = env.fake.sent[0];
    assert.equal(message.token, DEVICE_TOKEN);
    assert.equal(message.priority, "high");
    assert.equal(message.payload.v, 1);
    assert.equal(message.payload.kind, "approval.requested");
    assert.equal(message.payload.ts, Math.floor(env.current.value / 1000));
    assert.deepEqual(message.payload.target, { sessionId: env.sid, requestId: "req-1" });
    for (const key of Object.keys(message.payload)) {
      assert.equal(["v", "id", "kind", "ts", "target"].includes(key), true);
    }
    assert.equal(JSON.stringify(message.payload).includes("secret"), false);

    const duplicate = env.outbox.enqueue({ ...event });
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.duplicate, true);
    const second = await env.outbox.flush();
    assert.equal(second.delivered, 0);
    assert.equal(env.fake.sent.length, 1);

    // A different kind with the same id is a different dedupe key.
    assert.equal(env.outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-1", sessionId: env.sid }).ok, true);
    const third = await env.outbox.flush();
    assert.equal(third.delivered, 1);
    assert.equal(env.fake.sent.length, 2);
    assert.equal(env.fake.sent[1].priority, "normal");
    assert.equal(env.audit.some((entry) => entry.event === "push.dispatch" && entry.outcome === "ok"), true);
    assert.equal(JSON.stringify(env.audit).includes("secret"), false);
  } finally {
    env.cleanup();
  }
});

test("an active SSE stream suppresses the provider and marks the entry sent", async () => {
  const deliveries = [];
  const streams = {
    deliver(sessionId, payload) {
      deliveries.push({ sessionId, payload });
      return 1;
    },
  };
  const env = environment({ streams });
  try {
    const queued = env.outbox.enqueue({
      type: "job.finished",
      status: "completed",
      jobId: "job-stream-1",
      sessionId: env.sid,
      title: "secret title",
    });
    assert.equal(queued.ok, true);
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, true);
    assert.equal(summary.delivered, 1);
    assert.equal(env.fake.sent.length, 0);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].sessionId, env.sid);
    assert.equal(deliveries[0].payload.kind, "job.completed");
    assert.deepEqual(deliveries[0].payload.target, { sessionId: env.sid, jobId: "job-stream-1" });
    assert.equal(JSON.stringify(deliveries[0].payload).includes("secret"), false);
    assert.equal(env.outbox.entries.get(queued.entry.id).status, "sent");
    assert.equal(
      env.audit.some(
        (entry) =>
          entry.event === "push.dispatch" &&
          entry.outcome === "ok" &&
          entry.provider === "stream" &&
          entry.subscriptionId === env.registration.subscription.id,
      ),
      true,
    );
  } finally {
    env.cleanup();
  }
});

test("an active SSE stream can receive even when no provider subscription exists", async () => {
  const fake = new FakePushProvider();
  const delivered = [];
  const streams = {
    activeSessions: () => ["sid-stream-only"],
    deliver: (_sessionId, payload) => {
      delivered.push(payload);
      return 1;
    },
  };
  const outbox = new PushOutbox({
    registry: {
      dispatchTargets: () => [],
      recordSuccess() {},
      recordFailure() {},
      removeUnregistered() {
        return false;
      },
    },
    providers: new PushProviderRegistry([fake]),
    streams,
    audit: { record() {} },
    now: () => 1_000,
    ttlMs: 60_000,
  });

  const queued = outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-stream-only" });
  assert.equal(queued.ok, true);
  const summary = await outbox.flush();

  assert.equal(summary.delivered, 1);
  assert.equal(fake.sent.length, 0);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].kind, "job.completed");
  assert.equal(outbox.entries.get(queued.entry.id).status, "sent");
});

test("a failed stream write falls back to the provider", async () => {
  let calls = 0;
  const streams = {
    deliver() {
      calls += 1;
      throw new Error("stream is gone");
    },
  };
  const env = environment({ streams });
  try {
    assert.equal(
      env.outbox.enqueue({ type: "job.finished", status: "failed", jobId: "job-stream-2", sessionId: env.sid }).ok,
      true,
    );
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, true);
    assert.equal(calls, 1);
    assert.equal(env.fake.sent.length, 1);
    assert.equal(env.fake.sent[0].payload.kind, "job.failed");
    assert.equal(env.audit.some((entry) => entry.event === "push.dispatch" && entry.provider === "stream"), false);
    assert.equal(env.audit.some((entry) => entry.event === "push.dispatch" && entry.provider === "fcm"), true);
  } finally {
    env.cleanup();
  }
});

test("sessions without a stream still use the provider while other sessions are suppressed", async () => {
  let streamedSid;
  const streams = {
    deliver(sessionId) {
      return sessionId === streamedSid ? 1 : 0;
    },
  };
  const env = environment({ streams });
  try {
    streamedSid = env.sid;
    const secondPair = env.store.issuePair();
    const secondSid = secondPair.payload.sid;
    const secondToken = "fcm-token-second-session-0123456789";
    env.registry.register({
      sessionId: secondSid,
      provider: "fcm",
      platform: "android",
      token: secondToken,
    });
    assert.equal(
      env.outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-mixed", sessionId: env.sid }).ok,
      true,
    );
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, true);
    assert.equal(env.fake.sent.length, 1);
    assert.equal(env.fake.sent[0].token, secondToken);
    assert.equal(env.audit.some((entry) => entry.event === "push.dispatch" && entry.provider === "stream"), true);
    assert.equal(env.audit.some((entry) => entry.event === "push.dispatch" && entry.provider === "fcm"), true);
  } finally {
    env.cleanup();
  }
});

test("multiple targets for one streamed session write the stream once and skip every provider", async () => {
  let calls = 0;
  const streams = {
    deliver() {
      calls += 1;
      return 1;
    },
  };
  const env = environment({ streams });
  try {
    env.registry.register({
      sessionId: env.sid,
      provider: "fcm",
      platform: "android",
      token: "fcm-token-second-device-0123456789",
    });
    assert.equal(env.registry.list(env.sid).length, 2);
    assert.equal(
      env.outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-dup-stream", sessionId: env.sid }).ok,
      true,
    );
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, true);
    assert.equal(calls, 1);
    assert.equal(env.fake.sent.length, 0);
    assert.equal(
      env.audit.filter((entry) => entry.event === "push.dispatch" && entry.provider === "stream").length,
      2,
    );
  } finally {
    env.cleanup();
  }
});

test("provider UNREGISTERED removes the subscription and audits push.revoke", async () => {
  const env = environment({
    provider: new FakePushProvider({
      results: [{ ok: false, code: "gateway/push-token-unregistered", retryable: false, unregistered: true }],
    }),
  });
  try {
    env.outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-1", sessionId: env.sid });
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, false);
    assert.equal(summary.failed, 1);
    assert.equal(env.registry.list(env.sid).length, 0);
    assert.equal(env.audit.some((entry) => entry.event === "push.revoke" && entry.reason === "unregistered"), true);
  } finally {
    env.cleanup();
  }
});

test("outbox fails closed and audits when the provider is not configured", async () => {
  const env = environment({ provider: new FakePushProvider({ configured: false }) });
  try {
    const queued = env.outbox.enqueue({ type: "job.finished", status: "failed", jobId: "job-1" });
    assert.equal(queued.ok, true);
    const summary = await env.outbox.flush();
    assert.equal(summary.ok, false);
    assert.equal(summary.failed, 1);
    assert.equal(env.fake.sent.length, 0);
    assert.equal(
      env.audit.some((entry) => entry.event === "push.fail" && entry.reason === "gateway/push-provider-not-configured"),
      true,
    );
    // The entry is retained for a later retry, not silently marked delivered.
    assert.equal(env.outbox.entries.get(queued.entry.id).status, "pending");
    const skipped = await env.outbox.flush();
    assert.equal(skipped.processed, 0);
    assert.equal(skipped.skipped, 1);
  } finally {
    env.cleanup();
  }
});

test("outbox TTL expires undelivered entries instead of sending them later", async () => {
  const env = environment({ outboxTtlMs: 1000 });
  try {
    env.outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-1" });
    env.current.value += 1001;
    const summary = await env.outbox.flush();
    assert.equal(summary.failed, 1);
    assert.equal(env.fake.sent.length, 0);
    assert.equal(env.audit.some((entry) => entry.reason === "gateway/push-outbox-expired"), true);
  } finally {
    env.cleanup();
  }
});

test("FCM adapter is unconfigured without credentials and fails closed", async () => {
  let fetched = false;
  const provider = new FcmPushProvider({
    credentialsFile: undefined,
    fetchImpl: async () => {
      fetched = true;
      throw new Error("must not fetch");
    },
  });
  assert.equal(provider.configured, false);
  const result = await provider.send({
    token: DEVICE_TOKEN,
    payload: { v: 1, id: "opaque-id", kind: "job.completed", ts: 1 },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "gateway/push-provider-not-configured");
  assert.equal(result.failClosed, true);
  assert.equal(fetched, false);
});

test("FCM adapter reads credentials from a file and sends a data-only message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-fcm-test-"));
  try {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const credentialsFile = join(dir, "service-account.json");
    writeFileSync(
      credentialsFile,
      JSON.stringify({
        client_email: "push@example.iam.gserviceaccount.com",
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
        project_id: "astronexus-test",
      }),
      { mode: 0o600 },
    );
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options });
      if (url.includes("oauth2.googleapis.com")) {
        return { ok: true, json: async () => ({ access_token: "access-token-1", expires_in: 3600 }) };
      }
      return { ok: true, json: async () => ({}) };
    };
    const provider = new FcmPushProvider({ credentialsFile, fetchImpl, now: () => 1_000_000 });
    assert.equal(provider.configured, true);
    const result = await provider.send({
      token: DEVICE_TOKEN,
      payload: { v: 1, id: "opaque-id", kind: "approval.requested", ts: 100, target: { sessionId: "sess-1" } },
      priority: "high",
      collapseKey: "approval.requested:sess-1",
      ttlSeconds: 300,
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 2);
    const message = JSON.parse(calls[1].options.body).message;
    assert.equal(message.token, DEVICE_TOKEN);
    assert.equal(message.notification, undefined);
    assert.equal(message.data.v, "1");
    assert.equal(message.data.id, "opaque-id");
    assert.equal(message.data.kind, "approval.requested");
    assert.equal(message.data.ts, "100");
    assert.equal(message.data.target, JSON.stringify({ sessionId: "sess-1" }));
    assert.equal(message.android.priority, "high");
    assert.equal(message.android.collapse_key, "approval.requested:sess-1");
    assert.equal(message.android.ttl, "300s");
    assert.equal(calls[1].options.headers.authorization, "Bearer access-token-1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outbox caps pending entries and audits instead of buffering without bound", () => {
  const env = environment();
  try {
    const outbox = new PushOutbox({
      registry: env.registry,
      providers: env.providers,
      audit: { record(entry) { env.audit.push(entry); } },
      now: () => env.current.value,
      ttlMs: 60_000,
      maxEntries: 2,
    });
    assert.equal(
      outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-1" }).ok,
      true,
    );
    assert.equal(
      outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-2" }).ok,
      true,
    );
    const full = outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-3" });
    assert.equal(full.ok, false);
    assert.equal(full.code, "gateway/push-outbox-full");
    assert.equal(outbox.entries.size, 2);
    assert.equal(
      env.audit.some(
        (entry) => entry.event === "push.denied" && entry.reason === "gateway/push-outbox-full",
      ),
      true,
    );
  } finally {
    env.cleanup();
  }
});
