import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  VALID_LAUNCH_TOKEN,
  auditEntries,
  connectWebSocket,
  login,
  request,
  startGatewayHarness,
} from "./helpers.js";

const RPC_ALLOWLIST = [
  "session/list",
  "session/uploadFileBinary",
  "file",
  "terminal/*",
  "settings/update",
  "pluginManager/installBundle",
  "credentials/set",
  "cuaAccess/*",
  "mystery/*",
  "$events",
  "$events/result",
];
const OWNER_ROUTE_ALLOWLIST = [
  "sessions/*",
  "devices/*",
  "permissions/*",
  "memory/*",
  "domains/*",
  "brand",
  "brand/asset/*",
];

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

function decodePayload(token) {
  const body = token.split(".")[1];
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
}

function base64url(value) {
  return Buffer.from(value).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function legacyAccessToken({ secret, sessionId, epoch, scopes }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "astronexus-client-gateway",
    aud: "astronexus-client",
    sub: "owner",
    typ: "access",
    iat: issuedAt,
    exp: issuedAt + 3600,
    jti: `legacy-${Math.random().toString(36).slice(2)}`,
    epoch,
  };
  if (sessionId !== undefined) payload.sid = sessionId;
  if (scopes !== undefined) payload.scopes = scopes;
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest();
  return `${header}.${body}.${base64url(signature)}`;
}

function scopedHarness(overrides = {}) {
  return startGatewayHarness({
    rpcAllowlist: RPC_ALLOWLIST,
    ownerRouteAllowlist: OWNER_ROUTE_ALLOWLIST,
    ...overrides,
  });
}

async function ownerLogin(h) {
  const { response, body } = await login(h.gateway.port);
  assert.equal(response.status, 200);
  return body;
}

async function createPairing(h, owner, options = {}) {
  const hasBody = Object.hasOwn(options, "scopes") || Object.hasOwn(options, "label");
  const payload = {};
  if (Object.hasOwn(options, "scopes")) payload.scopes = options.scopes;
  if (Object.hasOwn(options, "label")) payload.label = options.label;
  const response = await request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/pairing",
    headers: {
      ...bearer(owner),
      ...(hasBody ? { "content-type": "application/json" } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(payload) } : {}),
  });
  return {
    response,
    pairing: response.status === 200 ? response.json().pairing : undefined,
  };
}

async function loginWithPairing(h, code, extra = {}) {
  const response = await request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/login",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pairingCode: code, ...extra }),
  });
  return { response, body: response.status === 200 ? response.json() : undefined };
}

async function pairedSession(h, owner, scopes, label) {
  const options = {};
  if (scopes !== undefined) options.scopes = scopes;
  if (label !== undefined) options.label = label;
  const created = await createPairing(h, owner, options);
  assert.equal(created.response.status, 200, created.response.text);
  const signedIn = await loginWithPairing(h, created.pairing.code);
  assert.equal(signedIn.response.status, 200, signedIn.response.text);
  return { pairing: created.pairing, body: signedIn.body };
}

async function api(h, tokenBody, endpoint, { method = "POST", body } = {}) {
  const headers = { ...bearer(tokenBody) };
  if (method !== "GET") headers["content-type"] = "application/json";
  return request({
    port: h.gateway.port,
    method,
    path: `/api/${endpoint}`,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

async function ownerRoute(h, tokenBody, route, { method = "GET", body } = {}) {
  const headers = { ...bearer(tokenBody) };
  if (method !== "GET") headers["content-type"] = "application/json";
  return request({
    port: h.gateway.port,
    method,
    path: `/_astronexus/${route}`,
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

function rpcBody(method) {
  return JSON.stringify({ type: "client-request", rpcId: "rpc-scope", method, payload: {} });
}

async function sessionList(h, tokenBody) {
  return api(h, tokenBody, "session/list", { body: rpcBody("session/list") });
}

test("ownerSecret and launchToken stay owner; new pairing codes default to chat and explicit owner pairing works", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    assert.deepEqual(owner.scopes, ["owner"]);
    assert.match(owner.sessionId, /^ags_/u);

    const launch = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: VALID_LAUNCH_TOKEN }),
    });
    assert.equal(launch.status, 200);
    assert.deepEqual(launch.json().scopes, ["owner"]);

    const defaultPairing = await createPairing(h, owner);
    assert.equal(defaultPairing.response.status, 200);
    assert.deepEqual(defaultPairing.pairing.scopes, ["chat"]);
    assert.equal(defaultPairing.pairing.label, null);
    const paired = await loginWithPairing(h, defaultPairing.pairing.code);
    assert.equal(paired.response.status, 200);
    assert.deepEqual(paired.body.scopes, ["chat"]);
    assert.match(paired.body.sessionId, /^ags_/u);
    assert.deepEqual(decodePayload(paired.body.accessToken).scopes, ["chat"]);
    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(paired.body),
    });
    assert.deepEqual(me.json().scopes, ["chat"]);
    assert.equal(me.json().sessionId, paired.body.sessionId);
    assert.deepEqual(me.json().elevations, []);

    const ownerPairing = await createPairing(h, owner, { scopes: ["owner"], label: "  Owner console  " });
    assert.equal(ownerPairing.response.status, 200);
    assert.deepEqual(ownerPairing.pairing.scopes, ["owner"]);
    assert.equal(ownerPairing.pairing.label, "Owner console");
    const ownerPaired = await loginWithPairing(h, ownerPairing.pairing.code);
    assert.equal(ownerPaired.response.status, 200);
    assert.deepEqual(ownerPaired.body.scopes, ["owner"]);
    const sessions = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: bearer(owner),
    });
    assert.equal(sessions.status, 200);
    const ownerSession = sessions.json().sessions.find((entry) => entry.id === ownerPaired.body.sessionId);
    assert.deepEqual(ownerSession.scopes, ["owner"]);
    assert.equal(ownerSession.label, "Owner console");

    const mixed = await createPairing(h, owner, { scopes: ["owner", "chat"] });
    assert.equal(mixed.response.status, 400);
    assert.equal(mixed.response.json().error.code, "gateway/invalid-scope");
    const unknown = await createPairing(h, owner, { scopes: ["chat", "not-a-scope"] });
    assert.equal(unknown.response.status, 400);
    assert.equal(unknown.response.json().error.code, "gateway/invalid-scope");
    const multi = await createPairing(h, owner, { scopes: ["workspace:read", "chat"] });
    assert.deepEqual(multi.pairing.scopes, ["chat", "workspace:read"]);
    const multiLogin = await loginWithPairing(h, multi.pairing.code);
    assert.deepEqual(multiLogin.body.scopes, ["chat", "workspace:read"]);
    const longLabel = await createPairing(h, owner, { label: "x".repeat(65) });
    assert.equal(longLabel.response.status, 400);
    assert.equal(longLabel.response.json().error.code, "gateway/bad-request");
  } finally {
    await h.close();
  }
});

test("login and refresh reject client-supplied scopes and refresh keeps the session base scopes", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const pairing = await createPairing(h, owner);
    const loginWithScopes = await loginWithPairing(h, pairing.pairing.code, { scopes: ["owner"] });
    assert.equal(loginWithScopes.response.status, 400);
    assert.equal(loginWithScopes.response.json().error.code, "gateway/scope-not-requestable");

    const ownerWithScopes = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerSecret: "owner-secret-0123456789", scopes: ["chat"] }),
    });
    assert.equal(ownerWithScopes.status, 400);
    assert.equal(ownerWithScopes.json().error.code, "gateway/scope-not-requestable");

    const paired = await loginWithPairing(h, pairing.pairing.code);
    assert.equal(paired.response.status, 200);
    const sid = paired.body.sessionId;
    const rejectedRefresh = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: paired.body.refreshToken, scopes: ["owner"] }),
    });
    assert.equal(rejectedRefresh.status, 400);
    assert.equal(rejectedRefresh.json().error.code, "gateway/scope-not-requestable");

    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: paired.body.refreshToken }),
    });
    assert.equal(refreshed.status, 200);
    assert.deepEqual(refreshed.json().scopes, ["chat"]);
    assert.equal(refreshed.json().sessionId, sid);
    assert.deepEqual(decodePayload(refreshed.json().accessToken).scopes, ["chat"]);
  } finally {
    await h.close();
  }
});

test("owner-only pairing and all-session operations; admin lists and revokes only non-owner sessions", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const admin = await pairedSession(h, owner, ["admin"]);

    for (const [label, token] of [
      ["chat", chat.body],
      ["admin", admin.body],
    ]) {
      const create = await createPairing(h, token);
      assert.equal(create.response.status, 403, label);
      assert.equal(create.response.json().error.code, "gateway/owner-scope-required", label);
      const list = await request({
        port: h.gateway.port,
        path: "/client/auth/pairing",
        headers: bearer(token),
      });
      assert.equal(list.status, 403, label);
      assert.equal(list.json().error.code, "gateway/owner-scope-required", label);
      const revoke = await request({
        port: h.gateway.port,
        method: "POST",
        path: "/client/auth/pairing/revoke",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ id: chat.pairing.id }),
      });
      assert.equal(revoke.status, 403, label);
      assert.equal(revoke.json().error.code, "gateway/owner-scope-required", label);
    }

    const chatList = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: bearer(chat.body),
    });
    assert.equal(chatList.status, 403);
    assert.equal(chatList.json().error.code, "gateway/insufficient-scope");
    assert.deepEqual(chatList.json().error.requiredScopes, ["admin"]);
    const adminList = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: bearer(admin.body),
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json().sessions.some((entry) => entry.id === owner.sessionId), true);
    assert.equal(adminList.json().sessions.some((entry) => entry.id === chat.body.sessionId), true);

    const adminRevokeChat = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(admin.body), "content-type": "application/json" },
      body: JSON.stringify({ id: chat.body.sessionId }),
    });
    assert.equal(adminRevokeChat.status, 200);
    assert.equal(adminRevokeChat.json().revoked, true);
    const revokedMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(chat.body),
    });
    assert.equal(revokedMe.status, 401);
    assert.equal(revokedMe.json().error.code, "gateway/token-revoked");

    const adminRevokeOwner = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(admin.body), "content-type": "application/json" },
      body: JSON.stringify({ id: owner.sessionId }),
    });
    assert.equal(adminRevokeOwner.status, 403);
    assert.equal(adminRevokeOwner.json().error.code, "gateway/owner-scope-required");

    const adminRevokeAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(admin.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(adminRevokeAll.status, 403);
    assert.equal(adminRevokeAll.json().error.code, "gateway/owner-scope-required");

    const adminLogoutAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { ...bearer(admin.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(adminLogoutAll.status, 403);
    assert.equal(adminLogoutAll.json().error.code, "gateway/owner-scope-required");

    const chat2 = await pairedSession(h, owner);
    const chatLogoutAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { ...bearer(chat2.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(chatLogoutAll.status, 403);
    assert.equal(chatLogoutAll.json().error.code, "gateway/owner-scope-required");
    const selfLogout = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { ...bearer(chat2.body), "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(selfLogout.status, 200);
    assert.equal(selfLogout.json().revoked, true);

    const ownerRevokeAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(ownerRevokeAll.status, 200);
    const adminAfter = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(admin.body),
    });
    assert.equal(adminAfter.status, 401);
  } finally {
    await h.close();
  }
});

test("session scope changes are owner-only and take effect immediately for existing tokens and refreshes", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const admin = await pairedSession(h, owner, ["admin"]);
    const sid = chat.body.sessionId;

    assert.equal((await sessionList(h, chat.body)).status, 200);
    const exportBefore = await ownerRoute(h, chat.body, "sessions/export");
    assert.equal(exportBefore.status, 403);
    assert.deepEqual(exportBefore.json().error.requiredScopes, ["sessions:read"]);

    const narrowed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: sid, scopes: ["sessions:read"] }),
    });
    assert.equal(narrowed.status, 200);
    assert.deepEqual(narrowed.json().session.scopes, ["sessions:read"]);

    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(chat.body),
    });
    assert.deepEqual(me.json().scopes, ["sessions:read"]);
    const denied = await sessionList(h, chat.body);
    assert.equal(denied.status, 403);
    assert.equal(denied.json().error.code, "gateway/insufficient-scope");
    assert.deepEqual(denied.json().error.requiredScopes, ["chat"]);
    const exportAfter = await ownerRoute(h, chat.body, "sessions/export");
    assert.equal(exportAfter.status, 200);

    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: chat.body.refreshToken }),
    });
    assert.equal(refreshed.status, 200);
    assert.deepEqual(refreshed.json().scopes, ["sessions:read"]);
    assert.equal(refreshed.json().sessionId, sid);

    for (const [label, token] of [
      ["admin", admin.body],
      ["chat", chat.body],
    ]) {
      const deniedUpdate = await request({
        port: h.gateway.port,
        method: "POST",
        path: "/client/auth/sessions/scopes",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ id: sid, scopes: ["owner"] }),
      });
      assert.equal(deniedUpdate.status, 403, label);
      assert.equal(deniedUpdate.json().error.code, "gateway/owner-scope-required", label);
    }

    for (const bad of [[], ["not-a-scope"]]) {
      const response = await request({
        port: h.gateway.port,
        method: "POST",
        path: "/client/auth/sessions/scopes",
        headers: { ...bearer(owner), "content-type": "application/json" },
        body: JSON.stringify({ id: sid, scopes: bad }),
      });
      assert.equal(response.status, 400);
      assert.equal(response.json().error.code, "gateway/invalid-scope");
    }
    const missing = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: "ags_missing", scopes: ["chat"] }),
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.json().error.code, "gateway/session-not-found");

    const widened = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: sid, scopes: ["owner"] }),
    });
    assert.equal(widened.status, 200);
    assert.deepEqual(widened.json().session.scopes, ["owner"]);
    const meOwner = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(chat.body),
    });
    assert.deepEqual(meOwner.json().scopes, ["owner"]);
    assert.equal((await sessionList(h, chat.body)).status, 200);

    const auditText = JSON.stringify(await auditEntries(h));
    assert.match(auditText, /"event":"session\.scope\.update"/u);
    assert.equal(auditText.includes(chat.body.accessToken), false);
  } finally {
    await h.close();
  }
});

test("scoped tokens allow and deny RPC and owner routes; unmapped endpoints are owner-only and allowlist is checked first", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const scoped = await pairedSession(h, owner, ["chat", "devices:read"]);

    assert.equal((await sessionList(h, scoped.body)).status, 200);
    assert.equal((await api(h, scoped.body, "file", { method: "GET" })).status, 200);
    assert.equal((await ownerRoute(h, scoped.body, "devices/list")).status, 200);

    for (const [endpoint, required] of [
      ["terminal/create", ["terminal"]],
      ["settings/update", ["settings:write"]],
      ["pluginManager/installBundle", ["settings:write"]],
      ["credentials/set", ["credentials:write"]],
    ]) {
      const response = await api(h, scoped.body, endpoint);
      assert.equal(response.status, 403, endpoint);
      assert.equal(response.json().error.code, "gateway/insufficient-scope", endpoint);
      assert.deepEqual(response.json().error.requiredScopes, required, endpoint);
    }

    for (const [route, method, required] of [
      ["permissions/answer", "POST", ["permissions:write"]],
      ["memory/forget", "POST", ["memory:write"]],
      ["sessions/export", "GET", ["sessions:read"]],
    ]) {
      const response = await ownerRoute(h, scoped.body, route, { method });
      assert.equal(response.status, 403, route);
      assert.equal(response.json().error.code, "gateway/insufficient-scope", route);
      assert.deepEqual(response.json().error.requiredScopes, required, route);
    }

    for (const endpoint of ["cuaAccess/applications", "mystery/thing"]) {
      const response = await api(h, scoped.body, endpoint);
      assert.equal(response.status, 403, endpoint);
      assert.equal(response.json().error.code, "gateway/owner-scope-required", endpoint);
      assert.deepEqual(response.json().error.requiredScopes, ["owner"], endpoint);
    }

    const outsideAllowlist = await api(h, scoped.body, "session/create", { body: rpcBody("session/create") });
    assert.equal(outsideAllowlist.status, 403);
    assert.equal(outsideAllowlist.json().error.code, "gateway/path-denied");

    const ownerTerminal = await api(h, owner, "terminal/create");
    assert.equal(ownerTerminal.status, 404);
    const ownerUnmapped = await api(h, owner, "cuaAccess/applications");
    assert.equal(ownerUnmapped.status, 404);
    const ownerPermission = await ownerRoute(h, owner, "permissions/answer", { method: "POST" });
    assert.equal(ownerPermission.status, 404);
  } finally {
    await h.close();
  }
});

test("mux open enforces scopes on every open and uses live session scopes", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const sid = chat.body.sessionId;

    const allowed = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(chat.body),
    });
    allowed.sendText(JSON.stringify({ type: "open", streamId: "s1", endpoint: "session/list", payload: {} }));
    const opened = await allowed.nextMessage();
    assert.equal(opened.value.opened, true);

    const denied = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(chat.body),
    });
    denied.sendText(JSON.stringify({ type: "open", streamId: "s2", endpoint: "terminal/create", payload: {} }));
    await assert.rejects(denied.nextMessage(1000), /closed/u);
    assert.deepEqual(denied.closeFrames.at(-1), { code: 1008, reason: "insufficient-scope" });

    const unmapped = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(chat.body),
    });
    unmapped.sendText(
      JSON.stringify({ type: "open", streamId: "s3", endpoint: "cuaAccess/applications", payload: {} }),
    );
    await assert.rejects(unmapped.nextMessage(1000), /closed/u);
    assert.deepEqual(unmapped.closeFrames.at(-1), { code: 1008, reason: "insufficient-scope" });

    allowed.sendText(JSON.stringify({ type: "open", streamId: "s4", endpoint: "session/list", payload: {} }));
    assert.equal((await allowed.nextMessage()).value.opened, true);
    const narrowed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: sid, scopes: ["sessions:read"] }),
    });
    assert.equal(narrowed.status, 200);
    allowed.sendText(JSON.stringify({ type: "open", streamId: "s5", endpoint: "session/list", payload: {} }));
    await assert.rejects(allowed.nextMessage(1000), /closed/u);
    assert.deepEqual(allowed.closeFrames.at(-1), { code: 1008, reason: "insufficient-scope" });

    const entries = await auditEntries(h);
    const deniedEntry = entries.find(
      (entry) =>
        entry.event === "ws.denied" &&
        entry.reason === "gateway/insufficient-scope" &&
        entry.requiredScopes?.includes("terminal"),
    );
    assert.ok(deniedEntry);
    assert.equal(deniedEntry.sessionId, sid);
    assert.equal(JSON.stringify(entries).includes(chat.body.accessToken), false);

    const revoked = await pairedSession(h, owner);
    const revokedSocket = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(revoked.body),
    });
    revokedSocket.sendText(JSON.stringify({ type: "open", streamId: "s6", endpoint: "session/list", payload: {} }));
    assert.equal((await revokedSocket.nextMessage()).value.opened, true);
    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: revoked.body.sessionId }),
    });
    assert.equal(revoke.status, 200);
    revokedSocket.sendText(
      JSON.stringify({ type: "open", streamId: "s7", endpoint: "session/list", payload: {} }),
    );
    await assert.rejects(revokedSocket.nextMessage(1000), /closed/u);
    assert.deepEqual(revokedSocket.closeFrames.at(-1), { code: 1008, reason: "token-revoked" });

    const eventsResult = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(chat.body),
    });
    eventsResult.sendText(
      JSON.stringify({ type: "open", streamId: "s8", endpoint: "$events/result", payload: {} }),
    );
    await assert.rejects(eventsResult.nextMessage(1000), /closed/u);
    assert.equal(eventsResult.closeFrames.at(-1)?.code, 1008);
  } finally {
    await h.close();
  }
});

test("push endpoints remain per-session self-service without an extra scope", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const register = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { ...bearer(chat.body), "content-type": "application/json" },
      body: JSON.stringify({ provider: "fcm", platform: "android", token: "chat-fcm-token-0123456789" }),
    });
    assert.equal(register.status, 200);
    assert.match(register.json().subscriptionId, /^agpush_/u);

    const ownerRegister = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ provider: "fcm", platform: "android", token: "owner-fcm-token-0123456789" }),
    });
    assert.equal(ownerRegister.status, 200);

    const list = await request({
      port: h.gateway.port,
      path: "/client/push/subscriptions",
      headers: bearer(chat.body),
    });
    assert.equal(list.status, 200);
    assert.equal(list.json().subscriptions.length, 1);
    assert.equal(list.json().subscriptions[0].id, register.json().subscriptionId);

    const narrowed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: chat.body.sessionId, scopes: ["sessions:read"] }),
    });
    assert.equal(narrowed.status, 200);
    const registerAgain = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { ...bearer(chat.body), "content-type": "application/json" },
      body: JSON.stringify({ provider: "fcm", platform: "android", token: "chat-fcm-token-0123456789" }),
    });
    assert.equal(registerAgain.status, 200);
    const unregister = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/unregister",
      headers: { ...bearer(chat.body), "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(unregister.status, 200);
    assert.equal(unregister.json().removed, true);
    const after = await request({
      port: h.gateway.port,
      path: "/client/push/subscriptions",
      headers: bearer(chat.body),
    });
    assert.equal(after.json().subscriptions.length, 0);
  } finally {
    await h.close();
  }
});

test("legacy tokens, sessions and pairing codes without scopes behave as owner; explicit session scopes win", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-legacy-"));
  const statePath = join(dir, "state.json");
  const auditPath = join(dir, "audit.jsonl");
  const options = { state: { path: statePath }, audit: { path: auditPath } };
  let h = await scopedHarness(options);
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const sid = chat.body.sessionId;
    const legacyPairing = await createPairing(h, owner);

    const state = JSON.parse(readFileSync(statePath, "utf8"));
    delete state.sessions[sid].scopes;
    delete state.pairingCodes[legacyPairing.pairing.id].scopes;
    writeFileSync(statePath, JSON.stringify(state), "utf8");
    await h.close();
    h = await scopedHarness(options);

    // A legacy session record with no scopes is owner.
    const legacySessionMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(chat.body),
    });
    assert.deepEqual(legacySessionMe.json().scopes, ["owner"]);
    assert.equal((await ownerRoute(h, chat.body, "devices/list")).status, 200);

    // A legacy pairing code with no scopes creates an owner session.
    const legacyPairingLogin = await loginWithPairing(h, legacyPairing.pairing.code);
    assert.equal(legacyPairingLogin.response.status, 200);
    assert.deepEqual(legacyPairingLogin.body.scopes, ["owner"]);
    const legacyPairingMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(legacyPairingLogin.body),
    });
    assert.deepEqual(legacyPairingMe.json().scopes, ["owner"]);

    // An explicit session scope wins over a legacy token that carries no scopes.
    const nextState = JSON.parse(readFileSync(statePath, "utf8"));
    nextState.sessions[sid].scopes = ["chat"];
    writeFileSync(statePath, JSON.stringify(nextState), "utf8");
    await h.close();
    h = await scopedHarness(options);
    const currentState = JSON.parse(readFileSync(statePath, "utf8"));
    const secret = h.config.token.signingSecret;
    const epoch = currentState.epoch;
    const legacyToken = legacyAccessToken({ secret, sessionId: sid, epoch });
    const legacyMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${legacyToken}` },
    });
    assert.equal(legacyMe.status, 200);
    assert.deepEqual(legacyMe.json().scopes, ["chat"]);
    const legacyDenied = await ownerRoute(
      h,
      { accessToken: legacyToken },
      "devices/list",
    );
    assert.equal(legacyDenied.status, 403);
    assert.equal(legacyDenied.json().error.code, "gateway/insufficient-scope");

    // A token with no session and no scopes is a legacy owner token.
    const legacyOwnerToken = legacyAccessToken({ secret, epoch });
    const legacyOwnerMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${legacyOwnerToken}` },
    });
    assert.deepEqual(legacyOwnerMe.json().scopes, ["owner"]);
    assert.equal(legacyOwnerMe.json().sessionId, null);
    assert.equal((await sessionList(h, { accessToken: legacyOwnerToken })).status, 200);
  } finally {
    if (h !== undefined) await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scope denials use safe error envelopes and audit metadata without credentials", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const denied = await api(h, chat.body, "terminal/create");
    assert.equal(denied.status, 403);
    const error = denied.json().error;
    assert.equal(error.code, "gateway/insufficient-scope");
    assert.deepEqual(error.requiredScopes, ["terminal"]);
    assert.deepEqual(Object.keys(error).sort(), ["code", "message", "requiredScopes"]);
    assert.equal(denied.text.includes(chat.body.accessToken), false);
    assert.equal(denied.text.includes("token-signing-secret"), false);

    const entries = await auditEntries(h);
    const relayDenied = entries.find(
      (entry) => entry.event === "relay.denied" && entry.reason === "gateway/insufficient-scope",
    );
    assert.ok(relayDenied);
    assert.equal(relayDenied.sessionId, chat.body.sessionId);
    assert.deepEqual(relayDenied.requiredScopes, ["terminal"]);
    assert.deepEqual(relayDenied.scopes, ["chat"]);
    const auditText = JSON.stringify(entries);
    assert.equal(auditText.includes(chat.body.accessToken), false);
    assert.equal(auditText.includes(chat.body.refreshToken), false);
    assert.equal(auditText.includes("owner-secret-0123456789"), false);
  } finally {
    await h.close();
  }
});
