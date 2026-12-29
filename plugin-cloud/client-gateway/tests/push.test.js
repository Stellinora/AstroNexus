import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import { OWNER_COOKIE, auditEntries, cookieHeader, login, request, startGatewayHarness } from "./helpers.js";

const TOKEN_A = "fcm-token-a-0123456789abcdef";
const TOKEN_B = "fcm-token-b-0123456789abcdef";
const TOKEN_C = "fcm-token-c-0123456789abcdef";
const UNIFIEDPUSH_ENDPOINT = "https://push.example/up/abc";

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

function payloadOf(token) {
  const body = token.split(".")[1];
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
}

function registerBody(token, overrides = {}) {
  return JSON.stringify({
    provider: "fcm",
    platform: "android",
    token,
    appVersion: "1.2.3",
    metadata: { deviceModel: "Pixel", locale: "en-US" },
    ...overrides,
  });
}

function unifiedPushKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

async function register(h, access, token, overrides = {}) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/push/register",
    headers: { ...bearer(access), "content-type": "application/json" },
    body: registerBody(token, overrides),
  });
}

async function list(h, headers) {
  return request({
    port: h.gateway.port,
    path: "/client/push/subscriptions",
    headers,
  });
}

async function unregister(h, access, body) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/push/unregister",
    headers: { ...bearer(access), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("owner registers, lists and unregisters subscriptions bound to the token session", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const firstSid = payloadOf(first.body.accessToken).sid;
    const secondSid = payloadOf(second.body.accessToken).sid;

    const created = await register(h, first.body, TOKEN_A);
    assert.equal(created.status, 200);
    const subscriptionId = created.json().subscriptionId;
    assert.match(subscriptionId, /^agpush_[A-Za-z0-9_-]+$/u);
    assert.equal(typeof created.json().expiresAt, "number");

    const listed = await list(h, bearer(first.body));
    assert.equal(listed.status, 200);
    assert.equal(listed.json().subscriptions.length, 1);
    const subscription = listed.json().subscriptions[0];
    assert.equal(subscription.id, subscriptionId);
    assert.equal(subscription.provider, "fcm");
    assert.equal(subscription.platform, "android");
    assert.equal(subscription.status, "active");
    assert.equal(subscription.appVersion, "1.2.3");
    assert.deepEqual(subscription.metadata, { deviceModel: "Pixel", locale: "en-US" });
    assert.equal(typeof subscription.createdAt, "number");
    assert.equal(typeof subscription.lastSeen, "number");
    assert.equal(typeof subscription.expiresAt, "number");

    // A caller-supplied clientId/sessionId never moves the subscription to another session.
    const bound = await register(h, first.body, TOKEN_B, { clientId: secondSid, sessionId: secondSid });
    assert.equal(bound.status, 200);
    assert.equal((await list(h, bearer(second.body))).json().subscriptions.length, 0);
    assert.equal((await list(h, bearer(first.body))).json().subscriptions.length, 2);

    // Refresh rotation keeps the same session and therefore the same subscriptions.
    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(refreshed.status, 200);
    assert.equal(payloadOf(refreshed.json().accessToken).sid, firstSid);
    assert.equal((await list(h, { authorization: `Bearer ${refreshed.json().accessToken}` })).json().subscriptions.length, 2);

    // Another session cannot unregister by id; the owner session still can.
    const foreign = await unregister(h, second.body, { subscriptionId });
    assert.equal(foreign.status, 200);
    assert.equal(foreign.json().removed, false);
    assert.equal((await list(h, bearer(first.body))).json().subscriptions.length, 2);
    const own = await unregister(h, first.body, { subscriptionId });
    assert.equal(own.status, 200);
    assert.equal(own.json().removed, true);
    assert.equal((await list(h, bearer(first.body))).json().subscriptions.length, 1);
    const again = await unregister(h, first.body, { subscriptionId });
    assert.equal(again.status, 200);
    assert.equal(again.json().removed, false);

    // Unregister by token works for the current session and is idempotent.
    const byToken = await unregister(h, first.body, { token: TOKEN_B });
    assert.equal(byToken.status, 200);
    assert.equal(byToken.json().removed, true);
    assert.equal((await unregister(h, first.body, { token: TOKEN_B })).json().removed, false);

    // `all` clears only the caller's session.
    assert.equal((await register(h, first.body, TOKEN_A)).status, 200);
    assert.equal((await register(h, first.body, TOKEN_C)).status, 200);
    assert.equal((await register(h, second.body, TOKEN_C)).status, 200);
    const all = await unregister(h, first.body, { all: true });
    assert.equal(all.status, 200);
    assert.equal(all.json().removed, true);
    assert.equal(all.json().all, true);
    assert.equal(all.json().count, 2);
    assert.equal((await list(h, bearer(first.body))).json().subscriptions.length, 0);
    assert.equal((await list(h, bearer(second.body))).json().subscriptions.length, 1);

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.register","outcome":"ok"/u);
    assert.match(auditText, /"event":"push\.list","outcome":"ok"/u);
    assert.match(auditText, /"event":"push\.unregister","outcome":"ok"/u);
    assert.equal(auditText.includes(TOKEN_A), false);
    assert.equal(auditText.includes(TOKEN_B), false);
    assert.equal(auditText.includes(TOKEN_C), false);
  } finally {
    await h.close();
  }
});

test("owner registers UnifiedPush with WebPush keys; endpoint and keys stay protected", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const keys = unifiedPushKeys();
    const created = await register(h, owner.body, UNIFIEDPUSH_ENDPOINT, { provider: "unifiedpush", keys });
    assert.equal(created.status, 200);
    assert.equal(typeof created.json().subscriptionId, "string");
    assert.equal(typeof created.json().expiresAt, "number");

    const listed = await list(h, bearer(owner.body));
    assert.equal(listed.status, 200);
    assert.equal(listed.json().subscriptions.length, 1);
    const subscription = listed.json().subscriptions[0];
    assert.equal(subscription.provider, "unifiedpush");
    assert.equal(subscription.platform, "android");
    assert.equal(subscription.status, "active");
    assert.equal("keys" in subscription, false);
    assert.equal("token" in subscription, false);
    for (const secret of [UNIFIEDPUSH_ENDPOINT, keys.p256dh, keys.auth]) {
      assert.equal(listed.text.includes(secret), false, `list leaked ${secret}`);
      assert.equal(created.text.includes(secret), false, `register leaked ${secret}`);
    }

    const state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(UNIFIEDPUSH_ENDPOINT), true);
    assert.equal(state.includes(keys.p256dh), true);
    assert.equal(state.includes(keys.auth), true);
    assert.equal(statSync(h.config.state.path).mode & 0o777, 0o600);
    const auditText = JSON.stringify(await auditEntries(h));
    for (const secret of [UNIFIEDPUSH_ENDPOINT, keys.p256dh, keys.auth]) {
      assert.equal(auditText.includes(secret), false, `audit leaked ${secret}`);
    }

    const missingKeys = await register(h, owner.body, UNIFIEDPUSH_ENDPOINT, { provider: "unifiedpush" });
    assert.equal(missingKeys.status, 400);
    assert.equal(missingKeys.json().error.code, "gateway/push-keys-required");
    const badKeys = await register(h, owner.body, UNIFIEDPUSH_ENDPOINT, {
      provider: "unifiedpush",
      keys: { p256dh: "AA", auth: "AA" },
    });
    assert.equal(badKeys.status, 400);
    assert.equal(badKeys.json().error.code, "gateway/push-keys-invalid");
    const insecure = await register(h, owner.body, "http://push.example/up", {
      provider: "unifiedpush",
      keys,
    });
    assert.equal(insecure.status, 400);
    assert.equal(insecure.json().error.code, "gateway/push-token-invalid");
    const privateTarget = await register(h, owner.body, "https://127.0.0.1/up", {
      provider: "unifiedpush",
      keys,
    });
    assert.equal(privateTarget.status, 400);
    assert.equal(privateTarget.json().error.code, "gateway/push-endpoint-not-allowed");
  } finally {
    await h.close();
  }
});

test("server wiring includes UnifiedPush and fails closed until hosts are allowlisted", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const keys = unifiedPushKeys();
    assert.equal(
      (await register(h, owner.body, UNIFIEDPUSH_ENDPOINT, { provider: "unifiedpush", keys })).status,
      200,
    );
    const queued = h.gateway.push.enqueue({
      type: "job.finished",
      status: "completed",
      jobId: "job-unifiedpush-1",
      sessionId: payloadOf(owner.body.accessToken).sid,
    });
    assert.equal(queued.ok, true);
    const summary = await h.gateway.push.flush();
    assert.equal(summary.ok, false);
    assert.equal(summary.failed, 1);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(
      auditText,
      /"event":"push\.fail","outcome":"error","reason":"gateway\/push-endpoint-not-allowed"/u,
    );
    assert.equal(auditText.includes(UNIFIEDPUSH_ENDPOINT), false);
    assert.equal(auditText.includes(keys.p256dh), false);
  } finally {
    await h.close();
  }
});

test("push API rejects unsupported providers/platforms and invalid tokens", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const unsupported = await register(h, owner.body, TOKEN_A, { provider: "apns", platform: "ios" });
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.json().error.code, "gateway/push-provider-unsupported");
    const badPlatform = await register(h, owner.body, TOKEN_A, { platform: "ios" });
    assert.equal(badPlatform.status, 400);
    assert.equal(badPlatform.json().error.code, "gateway/push-platform-unsupported");
    const badToken = await register(h, owner.body, "not a token with spaces");
    assert.equal(badToken.status, 400);
    assert.equal(badToken.json().error.code, "gateway/push-token-invalid");
    const badMetadata = await register(h, owner.body, TOKEN_A, { metadata: { token: "must-not-be-accepted" } });
    assert.equal(badMetadata.status, 400);
    assert.equal(badMetadata.json().error.code, "gateway/push-metadata-invalid");
    const badSelector = await unregister(h, owner.body, { all: true, subscriptionId: "agpush_x" });
    assert.equal(badSelector.status, 400);
    assert.equal(badSelector.json().error.code, "gateway/bad-request");

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.error","outcome":"error"/u);
    assert.equal(auditText.includes("not a token with spaces"), false);
    assert.equal(auditText.includes("must-not-be-accepted"), false);
  } finally {
    await h.close();
  }
});

test("cookie push writes require Origin and CSRF while bearer writes do not", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const cookies = cookieHeader(owner.response);
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { cookie: cookies, "content-type": "application/json" },
      body: registerBody(TOKEN_A),
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { cookie: cookies, origin: "https://client.example", "content-type": "application/json" },
      body: registerBody(TOKEN_A),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
    const cookieRegister = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": owner.body.csrfToken,
        "content-type": "application/json",
      },
      body: registerBody(TOKEN_A),
    });
    assert.equal(cookieRegister.status, 200);
    const cookieList = await request({
      port: h.gateway.port,
      path: "/client/push/subscriptions",
      headers: { cookie: cookies },
    });
    assert.equal(cookieList.status, 200);
    assert.equal(cookieList.json().subscriptions.length, 1);
    const cookieUnregisterNoCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/unregister",
      headers: { cookie: cookies, origin: "https://client.example", "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(cookieUnregisterNoCsrf.status, 403);
    assert.equal(cookieUnregisterNoCsrf.json().error.code, "gateway/csrf-required");
    const cookieUnregister = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/unregister",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": owner.body.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(cookieUnregister.status, 200);

    const bearerRegister = await register(h, owner.body, TOKEN_B);
    assert.equal(bearerRegister.status, 200);
    const bearerUnregister = await unregister(h, owner.body, { all: true });
    assert.equal(bearerUnregister.status, 200);
  } finally {
    await h.close();
  }
});

test("session revocation, logout and logout-all remove subscriptions and audit push.revoke", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const firstSid = payloadOf(first.body.accessToken).sid;
    assert.equal((await register(h, first.body, TOKEN_A)).status, 200);
    assert.equal((await register(h, second.body, TOKEN_B)).status, 200);

    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(second.body), "content-type": "application/json" },
      body: JSON.stringify({ id: firstSid }),
    });
    assert.equal(revoke.status, 200);
    let state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(TOKEN_A), false);
    assert.equal(state.includes(TOKEN_B), true);
    let auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.revoke","outcome":"ok","reason":"session-revoke"/u);
    assert.match(auditText, /"count":1/u);

    const third = await login(h.gateway.port);
    assert.equal((await register(h, third.body, TOKEN_C)).status, 200);
    const logout = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: bearer(third.body),
    });
    assert.equal(logout.status, 200);
    state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(TOKEN_C), false);
    auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.revoke","outcome":"ok","reason":"logout"/u);

    const fourth = await login(h.gateway.port);
    const fifth = await login(h.gateway.port);
    assert.equal((await register(h, fourth.body, TOKEN_A)).status, 200);
    assert.equal((await register(h, fifth.body, TOKEN_B)).status, 200);
    const logoutAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { ...bearer(fourth.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(logoutAll.status, 200);
    state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(TOKEN_A), false);
    assert.equal(state.includes(TOKEN_B), false);
    assert.match(state, /"pushSubscriptions":\{\}/u);
    auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.revoke","outcome":"ok","reason":"logout-all"/u);

    const sixth = await login(h.gateway.port);
    const seventh = await login(h.gateway.port);
    assert.equal((await register(h, sixth.body, TOKEN_A)).status, 200);
    assert.equal((await register(h, seventh.body, TOKEN_B)).status, 200);
    const revokeAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(sixth.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(revokeAll.status, 200);
    state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(TOKEN_A), false);
    assert.equal(state.includes(TOKEN_B), false);
    auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.revoke","outcome":"ok","reason":"session-revoke-all"/u);
  } finally {
    await h.close();
  }
});

test("per-session limits, token rotation and re-registration idempotency", async () => {
  const h = await startGatewayHarness({ push: { maxSubscriptionsPerSession: 2, ttlSeconds: 3600 } });
  try {
    const owner = await login(h.gateway.port);
    const first = await register(h, owner.body, TOKEN_A);
    assert.equal(first.status, 200);
    const firstId = first.json().subscriptionId;
    const same = await register(h, owner.body, TOKEN_A);
    assert.equal(same.status, 200);
    assert.equal(same.json().subscriptionId, firstId);
    assert.equal((await register(h, owner.body, TOKEN_B)).status, 200);
    const limited = await register(h, owner.body, TOKEN_C);
    assert.equal(limited.status, 409);
    assert.equal(limited.json().error.code, "gateway/push-limit-exceeded");
    assert.equal((await unregister(h, owner.body, { subscriptionId: firstId })).status, 200);
    assert.equal((await register(h, owner.body, TOKEN_C)).status, 200);

    // Rotation: the new token is a new subscription; the old one can be unregistered by token.
    assert.equal((await unregister(h, owner.body, { token: TOKEN_B })).json().removed, true);
    assert.equal((await register(h, owner.body, "fcm-token-rotated-0123456789")).status, 200);
    assert.equal((await unregister(h, owner.body, { token: TOKEN_C })).json().removed, true);
    const listed = await list(h, bearer(owner.body));
    assert.equal(listed.json().subscriptions.length, 1);
    assert.equal(listed.json().subscriptions.some((entry) => entry.id === firstId), false);

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"reason":"gateway\/push-limit-exceeded"/u);
    assert.equal(auditText.includes(TOKEN_A), false);
    assert.equal(auditText.includes(TOKEN_C), false);
  } finally {
    await h.close();
  }
});

test("state keeps raw push tokens only in the 0600 state file and never in responses or audit", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const created = await register(h, owner.body, TOKEN_A);
    assert.equal(created.status, 200);
    const listed = await list(h, bearer(owner.body));
    assert.equal(listed.status, 200);
    for (const secret of [
      TOKEN_A,
      "tokenHash",
      owner.body.accessToken,
      owner.body.refreshToken,
      "token-signing-secret",
      OWNER_COOKIE,
      "agw_rt_",
    ]) {
      assert.equal(listed.text.includes(secret), false, `list leaked ${secret}`);
      assert.equal(created.text.includes(secret), false, `register leaked ${secret}`);
    }
    const state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(TOKEN_A), true);
    assert.match(state, /"tokenHash"/u);
    assert.equal(statSync(h.config.state.path).mode & 0o777, 0o600);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.equal(auditText.includes(TOKEN_A), false);
    assert.equal(auditText.includes("tokenHash"), false);
    assert.equal(auditText.includes(owner.body.accessToken), false);
    assert.equal(auditText.includes(owner.body.refreshToken), false);
    assert.equal(auditText.includes(OWNER_COOKIE), false);
  } finally {
    await h.close();
  }
});

test("server wiring accepts registration but fails closed and audits when FCM is not configured", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    assert.equal((await register(h, owner.body, TOKEN_A)).status, 200);
    const queued = h.gateway.push.enqueue({
      type: "job.finished",
      status: "completed",
      jobId: "job-1",
      sessionId: payloadOf(owner.body.accessToken).sid,
    });
    assert.equal(queued.ok, true);
    const summary = await h.gateway.push.flush();
    assert.equal(summary.ok, false);
    assert.equal(summary.failed, 1);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"push\.fail","outcome":"error","reason":"gateway\/push-provider-not-configured"/u);
    assert.equal(auditText.includes(TOKEN_A), false);
  } finally {
    await h.close();
  }
});
