import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { TokenError, TokenStore } from "../lib/auth.js";
import { OWNER_COOKIE, auditEntries, cookieHeader, login, request, startGatewayHarness } from "./helpers.js";

const OWNER_SECRET = "owner-secret-0123456789";

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

function payloadOf(token) {
  const body = token.split(".")[1];
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
}

async function listSessions(h, headers) {
  const response = await request({
    port: h.gateway.port,
    path: "/client/auth/sessions",
    headers,
  });
  return { response, sessions: response.status === 200 ? response.json().sessions : undefined };
}

test("owner lists gateway sessions with metadata and no token or secret leakage", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const listed = await listSessions(h, bearer(first.body));
    assert.equal(listed.response.status, 200);
    assert.equal(listed.sessions.length, 2);
    for (const session of listed.sessions) {
      assert.match(session.id, /^ags_[A-Za-z0-9_-]+$/u);
      assert.equal(typeof session.createdAt, "number");
      assert.equal(typeof session.lastUsedAt, "number");
      assert.equal(typeof session.expiresAt, "number");
      assert.equal(typeof session.accessExpiresAt, "number");
      assert.equal(session.status, "active");
      assert.equal(session.revokedAt, null);
      assert.deepEqual(session.creator, { kind: "owner", auth: "owner-secret" });
    }
    const text = listed.response.text;
    assert.equal(text.includes(first.body.accessToken), false);
    assert.equal(text.includes(first.body.refreshToken), false);
    assert.equal(text.includes(second.body.accessToken), false);
    assert.equal(text.includes(second.body.refreshToken), false);
    assert.equal(text.includes(OWNER_SECRET), false);
    assert.equal(text.includes("token-signing-secret"), false);
    assert.equal(text.includes(OWNER_COOKIE), false);
    assert.equal(text.includes("agw_rt_"), false);
    assert.equal(text.includes("codeHash"), false);

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"session\.list"/u);
    assert.equal(auditText.includes(first.body.accessToken), false);
    assert.equal(auditText.includes(first.body.refreshToken), false);

    const sid = payloadOf(first.body.accessToken).sid;
    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(refreshed.status, 200);
    assert.equal(payloadOf(refreshed.json().accessToken).sid, sid);
    const afterRefresh = await listSessions(h, bearer(second.body));
    assert.equal(afterRefresh.sessions.length, 2);
  } finally {
    await h.close();
  }
});

test("revoking one session invalidates its access and refresh tokens and rejects relay", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const sid = payloadOf(first.body.accessToken).sid;
    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(second.body), "content-type": "application/json" },
      body: JSON.stringify({ id: sid }),
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.json().revoked, true);
    assert.equal(revoke.json().all, false);
    assert.equal(revoke.json().session.id, sid);
    assert.equal(revoke.json().session.status, "revoked");

    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(first.body),
    });
    assert.equal(me.status, 401);
    assert.equal(me.json().error.code, "gateway/token-revoked");
    const refresh = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(refresh.status, 401);
    assert.equal(refresh.json().error.code, "gateway/invalid-refresh-token");
    const relay = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: { ...bearer(first.body), "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: "rpc-revoked", method: "session/list", payload: {} }),
    });
    assert.equal(relay.status, 401);
    assert.equal(relay.json().error.code, "gateway/token-revoked");

    const stillValid = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(second.body),
    });
    assert.equal(stillValid.status, 200);
    const listed = await listSessions(h, bearer(second.body));
    assert.equal(listed.sessions.some((session) => session.id === sid), false);

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"session\.revoke","outcome":"ok"/u);
    assert.equal(auditText.includes(first.body.accessToken), false);

    const reloaded = new TokenStore({
      signingSecret: h.config.token.signingSecret,
      accessTtlSeconds: h.config.token.accessTtlSeconds,
      refreshTtlSeconds: h.config.token.refreshTtlSeconds,
      statePath: h.config.state.path,
    });
    assert.throws(
      () => reloaded.verifyAccess(first.body.accessToken),
      (error) => error instanceof TokenError && error.code === "gateway/token-revoked",
    );
    assert.throws(
      () => reloaded.consumeRefresh(first.body.refreshToken),
      (error) => error instanceof TokenError && error.code === "gateway/invalid-refresh-token",
    );
  } finally {
    await h.close();
  }
});

test("revoking all sessions invalidates every access and refresh token", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(first.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(revoke.status, 200);
    assert.deepEqual(revoke.json(), { ok: true, revoked: true, all: true });
    for (const session of [first, second]) {
      const me = await request({
        port: h.gateway.port,
        path: "/client/auth/me",
        headers: bearer(session.body),
      });
      assert.equal(me.status, 401);
      assert.equal(me.json().error.code, "gateway/token-revoked");
      const refresh = await request({
        port: h.gateway.port,
        method: "POST",
        path: "/client/auth/refresh",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken: session.body.refreshToken }),
      });
      assert.equal(refresh.status, 401);
      assert.equal(refresh.json().error.code, "gateway/invalid-refresh-token");
    }
    const fresh = await login(h.gateway.port);
    const listed = await listSessions(h, bearer(fresh.body));
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0].id, payloadOf(fresh.body.accessToken).sid);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"session\.revoke","outcome":"ok"/u);
  } finally {
    await h.close();
  }
});

test("session endpoints require owner auth and cookie revocation requires Origin and CSRF", async () => {
  const h = await startGatewayHarness();
  try {
    const anonymousList = await request({ port: h.gateway.port, path: "/client/auth/sessions" });
    assert.equal(anonymousList.status, 401);
    const anonymousRevoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(anonymousRevoke.status, 401);

    const owner = await login(h.gateway.port);
    const cookies = cookieHeader(owner.response);
    const cookieList = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: { cookie: cookies },
    });
    assert.equal(cookieList.status, 200);

    const target = await login(h.gateway.port);
    const sid = payloadOf(target.body.accessToken).sid;
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { cookie: cookies, "content-type": "application/json" },
      body: JSON.stringify({ id: sid }),
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { cookie: cookies, origin: "https://client.example", "content-type": "application/json" },
      body: JSON.stringify({ id: sid }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
    const accepted = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": owner.body.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: sid }),
    });
    assert.equal(accepted.status, 200);

    const target2 = await login(h.gateway.port);
    const sid2 = payloadOf(target2.body.accessToken).sid;
    const bearerRevoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(owner.body), "content-type": "application/json" },
      body: JSON.stringify({ id: sid2 }),
    });
    assert.equal(bearerRevoke.status, 200);
  } finally {
    await h.close();
  }
});

test("pairing-created sessions expose pairing creator metadata and owner authority", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const created = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/pairing",
      headers: bearer(owner.body),
    });
    assert.equal(created.status, 200);
    const pairing = created.json().pairing;
    const paired = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: pairing.code }),
    });
    assert.equal(paired.status, 200);
    const listed = await listSessions(h, bearer(owner.body));
    const session = listed.sessions.find((entry) => entry.creator?.kind === "pairing");
    assert.ok(session);
    assert.equal(session.creator.auth, "pairing-code");
    assert.equal(session.creator.pairingId, pairing.id);
    assert.deepEqual(session.scopes, ["owner"]);
    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${paired.json().accessToken}` },
    });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json().scopes, ["owner"]);
  } finally {
    await h.close();
  }
});

test("session state never stores raw tokens and responses never leak secrets", async () => {
  const h = await startGatewayHarness();
  try {
    const owner = await login(h.gateway.port);
    const listed = await listSessions(h, bearer(owner.body));
    assert.equal(listed.response.status, 200);
    const state = readFileSync(h.config.state.path, "utf8");
    assert.equal(state.includes(owner.body.accessToken), false);
    assert.equal(state.includes(owner.body.refreshToken), false);
    assert.equal(state.includes(OWNER_SECRET), false);
    assert.equal(state.includes("token-signing-secret"), false);
    assert.equal(state.includes(OWNER_COOKIE), false);
    assert.equal(state.includes(payloadOf(owner.body.accessToken).sid), true);
    assert.equal(state.includes("agw_rt_"), false);
    const auditText = JSON.stringify(await auditEntries(h));
    assert.equal(auditText.includes(owner.body.accessToken), false);
    assert.equal(auditText.includes(owner.body.refreshToken), false);
    assert.equal(auditText.includes(OWNER_COOKIE), false);
  } finally {
    await h.close();
  }
});
