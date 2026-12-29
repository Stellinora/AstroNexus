import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenStore } from "../lib/auth.js";
import { PushOutbox } from "../lib/push-outbox.js";
import { PushProviderRegistry, UnifiedPushProvider } from "../lib/push-providers.js";
import { PushRegistry } from "../lib/push-registry.js";
import { encryptWebPushPayload } from "../lib/webpush.js";

const SIGNING_SECRET = "token-signing-secret-0123456789abcdef";
const ENDPOINT = "https://push.example/up/abc";
const PAYLOAD = {
  v: 1,
  id: "opaque-id",
  kind: "approval.requested",
  ts: 123,
  target: { sessionId: "sess-1" },
};

function newSubscriber() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    keys: {
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    },
  };
}

function hkdfExpand(prk, info, length) {
  const chunks = [];
  let previous = Buffer.alloc(0);
  let produced = 0;
  for (let counter = 1; produced < length; counter += 1) {
    previous = createHmac("sha256", prk)
      .update(Buffer.concat([previous, info, Buffer.from([counter])]))
      .digest();
    chunks.push(previous);
    produced += previous.length;
  }
  return Buffer.concat(chunks).subarray(0, length);
}

function decryptBody(body, subscriber) {
  assert.equal(body.readUInt32BE(16), 4096);
  const salt = body.subarray(0, 16);
  const idLength = body.readUInt8(20);
  assert.equal(idLength, 65);
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  const shared = subscriber.ecdh.computeSecret(asPublic);
  const prkKey = createHmac("sha256", subscriber.auth).update(shared).digest();
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0", "utf8"),
    subscriber.ecdh.getPublicKey(),
    asPublic,
  ]);
  const ikm = hkdfExpand(prkKey, keyInfo, 32);
  const prk = createHmac("sha256", salt).update(ikm).digest();
  const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
  const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  assert.equal(plaintext[plaintext.length - 1], 0x02);
  return JSON.parse(plaintext.subarray(0, plaintext.length - 1).toString("utf8"));
}

function publicResolver() {
  return async () => [{ address: "93.184.216.34", family: 4 }];
}

test("WebPush encryption matches the RFC 8291 appendix A test vector", () => {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const body = encryptWebPushPayload(
    "When I grow up, I want to be a watermelon",
    {
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
    {
      salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
      ecdh,
    },
  );
  assert.equal(
    body.toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

test("UnifiedPush adapter encrypts the payload with RFC 8291 and sends the WebPush headers", async () => {
  const subscriber = newSubscriber();
  const calls = [];
  const provider = new UnifiedPushProvider({
    allowedHosts: ["push.example"],
    resolveHostImpl: publicResolver(),
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 201 };
    },
  });
  assert.equal(provider.id, "unifiedpush");
  assert.deepEqual(provider.platforms, ["android"]);
  assert.equal(provider.configured, true);
  assert.equal(provider.requiresKeys, true);

  const result = await provider.send({
    token: ENDPOINT,
    keys: subscriber.keys,
    payload: PAYLOAD,
    priority: "high",
    collapseKey: "approval.requested:sess-1",
    ttlSeconds: 300,
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ENDPOINT);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[0].options.headers["content-encoding"], "aes128gcm");
  assert.equal(calls[0].options.headers["content-type"], "application/octet-stream");
  assert.equal(calls[0].options.headers.ttl, "300");
  assert.equal(calls[0].options.headers.urgency, "high");
  assert.equal(calls[0].options.headers.topic.length, 32);
  assert.equal(calls[0].options.body.includes(Buffer.from("approval.requested", "utf8")), false);
  assert.equal(calls[0].options.body.includes(Buffer.from("opaque-id", "utf8")), false);
  assert.deepEqual(decryptBody(calls[0].options.body, subscriber), PAYLOAD);
});

test("UnifiedPush adapter maps 2xx, 404/410, 429/5xx and network failures", async () => {
  const subscriber = newSubscriber();
  const cases = [
    [{ ok: true, status: 201 }, { ok: true }],
    [
      { ok: false, status: 404 },
      { ok: false, code: "gateway/push-token-unregistered", retryable: false, unregistered: true },
    ],
    [
      { ok: false, status: 410 },
      { ok: false, code: "gateway/push-token-unregistered", retryable: false, unregistered: true },
    ],
    [{ ok: false, status: 429 }, { ok: false, code: "gateway/push-provider-unavailable", retryable: true }],
    [{ ok: false, status: 503 }, { ok: false, code: "gateway/push-provider-unavailable", retryable: true }],
    [{ ok: false, status: 400 }, { ok: false, code: "gateway/push-provider-rejected", retryable: false }],
  ];
  for (const [response, expected] of cases) {
    const provider = new UnifiedPushProvider({
      allowedHosts: ["push.example"],
      resolveHostImpl: publicResolver(),
      fetchImpl: async () => response,
    });
    const result = await provider.send({ token: ENDPOINT, keys: subscriber.keys, payload: PAYLOAD });
    assert.equal(result.ok, expected.ok, `status ${response.status}`);
    assert.equal(result.code, expected.code, `status ${response.status}`);
    assert.equal(result.retryable, expected.retryable, `status ${response.status}`);
    assert.equal(result.unregistered, expected.unregistered, `status ${response.status}`);
  }

  const network = new UnifiedPushProvider({
    allowedHosts: ["push.example"],
    resolveHostImpl: publicResolver(),
    fetchImpl: async () => {
      throw new Error("ECONNRESET");
    },
  });
  const failed = await network.send({ token: ENDPOINT, keys: subscriber.keys, payload: PAYLOAD });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "gateway/push-provider-error");
  assert.equal(failed.retryable, true);
});

test("UnifiedPush endpoint validation rejects non-HTTPS, local/private targets and unlisted hosts", async () => {
  const subscriber = newSubscriber();
  const attempted = [];
  const provider = new UnifiedPushProvider({
    allowedHosts: ["push.example", "push.example:8443", "rebind.example"],
    resolveHostImpl: async (hostname) =>
      hostname === "rebind.example"
        ? [{ address: "10.0.0.5", family: 4 }]
        : [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (url) => {
      attempted.push(url);
      return { ok: true, status: 201 };
    },
  });
  const cases = [
    ["http://push.example/up", "gateway/push-token-invalid"],
    ["https://user:pass@push.example/up", "gateway/push-token-invalid"],
    ["https://push.example/up#fragment", "gateway/push-token-invalid"],
    ["https://127.0.0.1/up", "gateway/push-endpoint-not-allowed"],
    ["https://[::1]/up", "gateway/push-endpoint-not-allowed"],
    ["https://169.254.169.254/latest", "gateway/push-endpoint-not-allowed"],
    ["https://localhost/up", "gateway/push-endpoint-not-allowed"],
    ["https://device.local/up", "gateway/push-endpoint-not-allowed"],
    ["https://metadata.internal/up", "gateway/push-endpoint-not-allowed"],
    ["https://evil.example/up", "gateway/push-endpoint-not-allowed"],
    ["https://rebind.example/up", "gateway/push-endpoint-not-allowed"],
    ["https://push.example:9443/up", "gateway/push-endpoint-not-allowed"],
  ];
  for (const [token, code] of cases) {
    const result = await provider.send({ token, keys: subscriber.keys, payload: PAYLOAD });
    assert.equal(result.ok, false, token);
    assert.equal(result.code, code, token);
    assert.equal(result.retryable, false, token);
  }
  assert.deepEqual(attempted, []);

  const customPort = await provider.send({
    token: "https://push.example:8443/up",
    keys: subscriber.keys,
    payload: PAYLOAD,
  });
  assert.equal(customPort.ok, true);
  assert.deepEqual(attempted, ["https://push.example:8443/up"]);

  const empty = new UnifiedPushProvider({
    allowedHosts: [],
    resolveHostImpl: publicResolver(),
    fetchImpl: async () => {
      throw new Error("must not fetch");
    },
  });
  const denied = await empty.send({ token: ENDPOINT, keys: subscriber.keys, payload: PAYLOAD });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "gateway/push-endpoint-not-allowed");
  assert.equal(denied.failClosed, true);
});

test("registry requires valid UnifiedPush keys, stores them and redacts list metadata", () => {
  const subscriber = newSubscriber();
  const dir = mkdtempSync(join(tmpdir(), "astronexus-unifiedpush-registry-"));
  try {
    const store = new TokenStore({
      signingSecret: SIGNING_SECRET,
      accessTtlSeconds: 60,
      refreshTtlSeconds: 3600,
      statePath: join(dir, "state.json"),
      now: () => 1_000_000,
    });
    const pair = store.issuePair();
    const provider = new UnifiedPushProvider({ allowedHosts: ["push.example"], resolveHostImpl: publicResolver() });
    const providers = new PushProviderRegistry([provider]);
    const registry = new PushRegistry({ tokenStore: store, providers, now: () => 1_000_000 });
    const sid = pair.payload.sid;
    assert.throws(
      () =>
        registry.register({
          sessionId: sid,
          provider: "unifiedpush",
          platform: "android",
          token: ENDPOINT,
        }),
      (error) => error.code === "gateway/push-keys-required",
    );
    assert.throws(
      () =>
        registry.register({
          sessionId: sid,
          provider: "unifiedpush",
          platform: "android",
          token: ENDPOINT,
          keys: { p256dh: "AA", auth: "AA" },
        }),
      (error) => error.code === "gateway/push-keys-invalid",
    );
    assert.throws(
      () =>
        registry.register({
          sessionId: sid,
          provider: "unifiedpush",
          platform: "android",
          token: "http://push.example/up",
          keys: subscriber.keys,
        }),
      (error) => error.code === "gateway/push-token-invalid",
    );
    assert.throws(
      () =>
        registry.register({
          sessionId: sid,
          provider: "unifiedpush",
          platform: "android",
          token: "https://other.example/up",
          keys: subscriber.keys,
        }),
      (error) => error.code === "gateway/push-endpoint-not-allowed",
    );

    const created = registry.register({
      sessionId: sid,
      provider: "unifiedpush",
      platform: "android",
      token: ENDPOINT,
      keys: subscriber.keys,
    });
    assert.equal(created.created, true);
    const listed = registry.list(sid);
    assert.equal(listed.length, 1);
    assert.equal("keys" in listed[0], false);
    assert.equal("token" in listed[0], false);
    assert.equal(JSON.stringify(listed).includes(ENDPOINT), false);
    assert.equal(JSON.stringify(listed).includes(subscriber.keys.p256dh), false);
    assert.equal(JSON.stringify(listed).includes(subscriber.keys.auth), false);
    const targets = registry.dispatchTargets();
    assert.equal(targets.length, 1);
    assert.equal(targets[0].token, ENDPOINT);
    assert.deepEqual(targets[0].keys, subscriber.keys);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("outbox passes stored keys to the provider and removes a UnifiedPush 410 subscription", async () => {
  const subscriber = newSubscriber();
  const dir = mkdtempSync(join(tmpdir(), "astronexus-unifiedpush-outbox-"));
  try {
    const store = new TokenStore({
      signingSecret: SIGNING_SECRET,
      accessTtlSeconds: 60,
      refreshTtlSeconds: 3600,
      statePath: join(dir, "state.json"),
      now: () => 1_000_000,
    });
    const pair = store.issuePair();
    const provider = new UnifiedPushProvider({
      allowedHosts: ["push.example"],
      resolveHostImpl: publicResolver(),
      fetchImpl: async () => ({ ok: false, status: 410 }),
    });
    const providers = new PushProviderRegistry([provider]);
    const registry = new PushRegistry({ tokenStore: store, providers, now: () => 1_000_000 });
    const audit = [];
    const outbox = new PushOutbox({
      registry,
      providers,
      audit: { record(entry) { audit.push(entry); } },
      now: () => 1_000_000,
    });
    registry.register({
      sessionId: pair.payload.sid,
      provider: "unifiedpush",
      platform: "android",
      token: ENDPOINT,
      keys: subscriber.keys,
    });
    const queued = outbox.enqueue({ type: "job.finished", status: "completed", jobId: "job-1" });
    assert.equal(queued.ok, true);
    const summary = await outbox.flush();
    assert.equal(summary.ok, false);
    assert.equal(summary.failed, 1);
    assert.equal(registry.list(pair.payload.sid).length, 0);
    assert.equal(audit.some((entry) => entry.event === "push.revoke" && entry.reason === "unregistered"), true);
    assert.equal(JSON.stringify(audit).includes(ENDPOINT), false);
    assert.equal(JSON.stringify(audit).includes(subscriber.keys.p256dh), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
