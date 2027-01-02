import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { auditEntries, cookieHeader, login, request, startGatewayHarness } from "./helpers.js";

const OWNER_SECRET = "owner-secret-0123456789";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

async function createPairing(h, headers = {}, body) {
  const response = await request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/pairing",
    headers,
    ...(body === undefined ? {} : { body }),
  });
  return { response, pairing: response.status === 200 ? response.json().pairing : undefined };
}

async function loginWithPairing(h, pairingCode) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/login",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pairingCode }),
  });
}

test("owner creates a pairing code; only the hash is stored and list never returns plaintext", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const created = await createPairing(h, bearer(owner.body));
    assert.equal(created.response.status, 200);
    const pairing = created.pairing;
    assert.match(pairing.id, /^agp_[A-Za-z0-9_-]+$/u);
    assert.match(pairing.code, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);
    assert.equal(pairing.expiresIn, 300);
    assert.ok(pairing.expiresAt > pairing.createdAt);
    assert.deepEqual(pairing.createdBy, { kind: "owner", auth: "bearer", principal: "owner" });
    const qr = new URL(pairing.qrPayload);
    assert.equal(qr.protocol, "astronexus:");
    assert.equal(qr.hostname, "pair");
    assert.equal(qr.searchParams.get("code"), pairing.code);
    assert.equal(qr.searchParams.get("gateway"), `http://127.0.0.1:${h.gateway.port}`);

    const listed = await request({
      port: h.gateway.port,
      path: "/client/auth/pairing",
      headers: bearer(owner.body),
    });
    assert.equal(listed.status, 200);
    const list = listed.json();
    assert.equal(list.pairingCodes.length, 1);
    assert.equal(list.pairingCodes[0].id, pairing.id);
    assert.equal(list.pairingCodes[0].status, "active");
    assert.equal(list.pairingCodes[0].usedAt, null);
    assert.equal(listed.text.includes(pairing.code), false);
    assert.equal(listed.text.includes(pairing.code.replaceAll("-", "")), false);
    assert.equal(listed.text.includes("qrPayload"), false);
    assert.equal(listed.text.includes("codeHash"), false);

    const state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(pairing.code), false);
    assert.equal(state.includes(pairing.code.replaceAll("-", "")), false);
    assert.match(state, /"codeHash"/u);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"pairing\.create"/u);
    assert.match(auditText, /"event":"pairing\.list"/u);
    assert.equal(auditText.includes(pairing.code), false);
    assert.equal(auditText.includes(pairing.code.replaceAll("-", "")), false);
  } finally {
    await h.close();
  }
});

test("pairing endpoints require owner auth and cookie mutations require Origin and CSRF", async () => {
  const h = await startGatewayHarness();
  try {
    const anonymousList = await request({ port: h.gateway.port, path: "/client/auth/pairing" });
    assert.equal(anonymousList.status, 401);
    const anonymousCreate = await request({ port: h.gateway.port, method: "POST", path: "/client/auth/pairing" });
    assert.equal(anonymousCreate.status, 401);
    const anonymousRevoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "agp_missing" }),
    });
    assert.equal(anonymousRevoke.status, 401);

    const owner = await login(h.gateway.port);
    const cookies = cookieHeader(owner.response);
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing",
      headers: { cookie: cookies },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing",
      headers: { cookie: cookies, origin: "https://client.example" },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");

    const cookieCreated = await createPairing(h, {
      cookie: cookies,
      origin: "https://client.example",
      "x-astronexus-csrf": owner.body.csrfToken,
    });
    assert.equal(cookieCreated.response.status, 200);
    assert.equal(cookieCreated.pairing.createdBy.auth, "cookie");
    assert.equal(cookieCreated.pairing.createdBy.principal, "owner");
    const cookieList = await request({
      port: h.gateway.port,
      path: "/client/auth/pairing",
      headers: { cookie: cookies },
    });
    assert.equal(cookieList.status, 200);

    const bearerCreated = await createPairing(h, bearer(owner.body));
    assert.equal(bearerCreated.response.status, 200);
    assert.equal(bearerCreated.pairing.createdBy.auth, "bearer");
    const revoked = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: { ...bearer(owner.body), "content-type": "application/json" },
      body: JSON.stringify({ id: bearerCreated.pairing.id }),
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json().revoked, true);

    const revokeNoCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: cookieCreated.pairing.id }),
    });
    assert.equal(revokeNoCsrf.status, 403);
    assert.equal(revokeNoCsrf.json().error.code, "gateway/csrf-required");
    const revokeOk = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": owner.body.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: cookieCreated.pairing.id }),
    });
    assert.equal(revokeOk.status, 200);

    const deletable = await createPairing(h, bearer(owner.body));
    const deleted = await request({
      port: h.gateway.port,
      method: "DELETE",
      path: `/client/auth/pairing/${deletable.pairing.id}`,
      headers: bearer(owner.body),
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json().revoked, true);
  } finally {
    await h.close();
  }
});

test("pairing login consumes the code once and issues owner tokens by default", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const created = await createPairing(h, bearer(owner.body));
    const code = created.pairing.code;

    const first = await loginWithPairing(h, code);
    assert.equal(first.status, 200);
    const tokens = first.json();
    assert.match(tokens.accessToken, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
    assert.match(tokens.refreshToken, /^agw_rt_/u);
    assert.equal(tokens.owner.id, "owner");
    assert.deepEqual(tokens.scopes, ["owner"]);
    assert.match(tokens.sessionId, /^ags_/u);
    assert.equal(first.text.includes(code), false);
    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(tokens),
    });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json().scopes, ["owner"]);
    assert.equal(me.json().sessionId, tokens.sessionId);

    const replay = await loginWithPairing(h, code);
    assert.equal(replay.status, 401);
    assert.equal(replay.json().error.code, "gateway/invalid-pairing-code");
    const invalid = await loginWithPairing(h, "AAAA-AAAA-AAAA-AAAA-AAAA");
    assert.equal(invalid.status, 401);
    assert.equal(invalid.json().error.code, "gateway/invalid-pairing-code");
    const malformed = await loginWithPairing(h, "not-a-code");
    assert.equal(malformed.status, 401);
    assert.equal(malformed.json().error.code, "gateway/invalid-pairing-code");
    const both = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: code, ownerSecret: OWNER_SECRET }),
    });
    assert.equal(both.status, 400);

    const listed = await request({
      port: h.gateway.port,
      path: "/client/auth/pairing",
      headers: bearer(owner.body),
    });
    assert.equal(
      listed.json().pairingCodes.some((entry) => entry.id === created.pairing.id),
      false,
      "a consumed pairing code is deleted, not retained",
    );
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"pairing\.use","outcome":"ok"/u);
    assert.match(auditText, /"event":"pairing\.use","outcome":"denied"/u);
    assert.match(auditText, /"event":"auth\.login","outcome":"ok"/u);
    assert.equal(auditText.includes(code), false);

    const second = await createPairing(h, bearer(owner.body));
    const normalized = second.pairing.code.replaceAll("-", "").toLowerCase();
    const accepted = await loginWithPairing(h, normalized);
    assert.equal(accepted.status, 200);
  } finally {
    await h.close();
  }
});

test("expired and revoked pairing codes fail closed", async () => {
  const h = await startGatewayHarness({ pairing: { ttlSeconds: 1 } });
  try {
    const owner = await login(h.gateway.port);
    const expiring = await createPairing(h, bearer(owner.body));
    await sleep(1100);
    const expired = await loginWithPairing(h, expiring.pairing.code);
    assert.equal(expired.status, 401);
    assert.equal(expired.json().error.code, "gateway/invalid-pairing-code");
    const listed = await request({
      port: h.gateway.port,
      path: "/client/auth/pairing",
      headers: bearer(owner.body),
    });
    assert.equal(
      listed.json().pairingCodes.some((entry) => entry.id === expiring.pairing.id),
      false,
      "an expired pairing code is not listed",
    );

    const revocable = await createPairing(h, bearer(owner.body));
    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: { ...bearer(owner.body), "content-type": "application/json" },
      body: JSON.stringify({ id: revocable.pairing.id }),
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.json().revoked, true);
    const rejected = await loginWithPairing(h, revocable.pairing.code);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.json().error.code, "gateway/invalid-pairing-code");
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"pairing\.revoke","outcome":"ok"/u);
    assert.equal(auditText.includes(revocable.pairing.code), false);
    const missing = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing/revoke",
      headers: { ...bearer(owner.body), "content-type": "application/json" },
      body: JSON.stringify({ id: "agp_missing" }),
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.json().error.code, "gateway/pairing-code-not-found");
  } finally {
    await h.close();
  }
});

test("QR payload uses the configured gateway origin and ignores request bodies", async () => {
  const h = await startGatewayHarness({ pairing: { gatewayUrl: "https://gateway.example.com" } });
  try {
    const owner = await login(h.gateway.port);
    const created = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing",
      headers: { ...bearer(owner.body), "content-type": "application/json" },
      body: JSON.stringify({ gatewayUrl: "https://evil.example", qrPayload: "https://evil.example" }),
    });
    assert.equal(created.status, 200);
    const pairing = created.json().pairing;
    const qr = new URL(pairing.qrPayload);
    assert.equal(qr.searchParams.get("gateway"), "https://gateway.example.com");
    assert.equal(qr.searchParams.get("code"), pairing.code);

    const spoofedHost = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing",
      headers: { ...bearer(owner.body), host: "evil.example" },
    });
    assert.equal(spoofedHost.status, 403);
    assert.equal(spoofedHost.json().error.code, "gateway/host-denied");
  } finally {
    await h.close();
  }
});
