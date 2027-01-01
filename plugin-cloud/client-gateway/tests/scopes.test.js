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
  "executor/*",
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

async function pairedSession(h, owner) {
  const created = await createPairing(h, owner);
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

test("ownerSecret, launchToken and pairing all issue owner tokens; pairing rejects scopes", async () => {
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
    assert.deepEqual(defaultPairing.pairing.scopes, ["owner"]);
    assert.equal(defaultPairing.pairing.label, null);
    const paired = await loginWithPairing(h, defaultPairing.pairing.code);
    assert.equal(paired.response.status, 200);
    assert.deepEqual(paired.body.scopes, ["owner"]);
    assert.match(paired.body.sessionId, /^ags_/u);
    assert.deepEqual(decodePayload(paired.body.accessToken).scopes, ["owner"]);
    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(paired.body),
    });
    assert.deepEqual(me.json().scopes, ["owner"]);
    assert.equal(me.json().sessionId, paired.body.sessionId);
    assert.deepEqual(me.json().elevations, []);

    const labelled = await createPairing(h, owner, { label: "  Owner console  " });
    assert.equal(labelled.response.status, 200);
    assert.deepEqual(labelled.pairing.scopes, ["owner"]);
    assert.equal(labelled.pairing.label, "Owner console");

    for (const scopes of [["chat"], ["owner"], ["owner", "chat"], ["terminal"], ["unknown"]]) {
      const rejected = await createPairing(h, owner, { scopes });
      assert.equal(rejected.response.status, 400, JSON.stringify(scopes));
      assert.equal(rejected.response.json().error.code, "gateway/scope-not-requestable");
    }
    const longLabel = await createPairing(h, owner, { label: "x".repeat(65) });
    assert.equal(longLabel.response.status, 400);
    assert.equal(longLabel.response.json().error.code, "gateway/bad-request");
  } finally {
    await h.close();
  }
});

test("login and refresh reject client-supplied scopes and refresh keeps owner authority", async () => {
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
    assert.deepEqual(refreshed.json().scopes, ["owner"]);
    assert.equal(refreshed.json().sessionId, sid);
    assert.deepEqual(decodePayload(refreshed.json().accessToken).scopes, ["owner"]);
  } finally {
    await h.close();
  }
});

test("all gateway sessions have owner authority while the allowlist and device rejection remain", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const client = await pairedSession(h, owner);

    assert.equal((await sessionList(h, client.body)).status, 200);
    assert.equal((await api(h, client.body, "file", { method: "GET" })).status, 200);
    assert.equal((await ownerRoute(h, client.body, "devices/list")).status, 200);

    for (const endpoint of [
      "terminal/create",
      "settings/update",
      "pluginManager/installBundle",
      "credentials/set",
      "cuaAccess/applications",
      "mystery/thing",
    ]) {
      const response = await api(h, client.body, endpoint);
      assert.notEqual(response.status, 403, endpoint);
      assert.equal(response.status, 404, endpoint);
    }

    for (const [route, method, status] of [
      ["permissions/answer", "POST", 404],
      ["memory/forget", "POST", 404],
      ["sessions/export", "GET", 200],
    ]) {
      const response = await ownerRoute(h, client.body, route, { method });
      assert.equal(response.status, status, route);
    }

    const outsideAllowlist = await api(h, client.body, "session/create", { body: rpcBody("session/create") });
    assert.equal(outsideAllowlist.status, 403);
    assert.equal(outsideAllowlist.json().error.code, "gateway/path-denied");

    const deviceTraffic = await ownerRoute(h, client.body, "executor/enroll");
    assert.equal(deviceTraffic.status, 403);
    assert.equal(deviceTraffic.json().error.code, "gateway/device-traffic-denied");

    const sessions = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: bearer(client.body),
    });
    assert.equal(sessions.status, 200);
    assert.equal(sessions.json().sessions.some((entry) => entry.id === owner.sessionId), true);

    const created = await createPairing(h, client.body);
    assert.equal(created.response.status, 200);

    const other = await pairedSession(h, owner);
    const revoke = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(client.body), "content-type": "application/json" },
      body: JSON.stringify({ id: other.body.sessionId }),
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.json().revoked, true);
    const revokedMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(other.body),
    });
    assert.equal(revokedMe.status, 401);
    assert.equal(revokedMe.json().error.code, "gateway/token-revoked");
  } finally {
    await h.close();
  }
});

test("scope management is disabled and does not change a session", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const client = await pairedSession(h, owner);
    const response = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: client.body.sessionId, scopes: ["chat"] }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.json().error.code, "gateway/scope-management-disabled");

    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(client.body),
    });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json().scopes, ["owner"]);

    const audit = await auditEntries(h);
    assert.equal(
      audit.some(
        (entry) =>
          entry.event === "session.scope.update" &&
          entry.reason === "gateway/scope-management-disabled",
      ),
      true,
    );
  } finally {
    await h.close();
  }
});

test("mux opens allowlisted endpoints for user sessions and still rejects unallowlisted ones", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const client = await pairedSession(h, owner);
    const socket = await connectWebSocket({
      port: h.gateway.port,
      headers: bearer(client.body),
    });
    socket.sendText(JSON.stringify({ type: "open", streamId: "s1", endpoint: "terminal/create", payload: {} }));
    assert.equal((await socket.nextMessage()).value.opened, true);
    socket.sendText(
      JSON.stringify({ type: "open", streamId: "s2", endpoint: "cuaAccess/applications", payload: {} }),
    );
    assert.equal((await socket.nextMessage()).value.opened, true);
    socket.sendText(JSON.stringify({ type: "open", streamId: "s3", endpoint: "session/create", payload: {} }));
    await assert.rejects(socket.nextMessage(1000), /closed/u);
    assert.equal(socket.closeFrames.at(-1)?.code, 1008);
  } finally {
    await h.close();
  }
});

test("legacy sessions with explicit non-owner scopes are revoked on startup; missing scopes remain owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-legacy-"));
  const statePath = join(dir, "state.json");
  const auditPath = join(dir, "audit.jsonl");
  const options = { state: { path: statePath }, audit: { path: auditPath } };
  let h = await scopedHarness(options);
  try {
    const owner = await ownerLogin(h);
    const scopedSession = await pairedSession(h, owner);
    const unscopedSession = await pairedSession(h, owner);
    const scopedPairing = await createPairing(h, owner);
    const unscopedPairing = await createPairing(h, owner);

    const state = JSON.parse(readFileSync(statePath, "utf8"));
    state.sessions[scopedSession.body.sessionId].scopes = ["chat"];
    delete state.sessions[unscopedSession.body.sessionId].scopes;
    state.pairingCodes[scopedPairing.pairing.id].scopes = ["chat"];
    delete state.pairingCodes[unscopedPairing.pairing.id].scopes;
    writeFileSync(statePath, JSON.stringify(state), "utf8");
    await h.close();
    h = await scopedHarness(options);

    const revokedMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(scopedSession.body),
    });
    assert.equal(revokedMe.status, 401);
    assert.equal(revokedMe.json().error.code, "gateway/token-revoked");

    const revokedRefresh = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: scopedSession.body.refreshToken }),
    });
    assert.equal(revokedRefresh.status, 401);
    assert.equal(revokedRefresh.json().error.code, "gateway/invalid-refresh-token");

    const unscopedMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(unscopedSession.body),
    });
    assert.equal(unscopedMe.status, 200);
    assert.deepEqual(unscopedMe.json().scopes, ["owner"]);
    assert.equal((await ownerRoute(h, unscopedSession.body, "devices/list")).status, 200);

    const revokedPairingLogin = await loginWithPairing(h, scopedPairing.pairing.code);
    assert.equal(revokedPairingLogin.response.status, 401);
    assert.equal(revokedPairingLogin.response.json().error.code, "gateway/invalid-pairing-code");

    const unscopedPairingLogin = await loginWithPairing(h, unscopedPairing.pairing.code);
    assert.equal(unscopedPairingLogin.response.status, 200);
    assert.deepEqual(unscopedPairingLogin.body.scopes, ["owner"]);

    const listed = await request({
      port: h.gateway.port,
      path: "/client/auth/sessions",
      headers: bearer(owner),
    });
    assert.equal(listed.status, 200);
    const revokedRecord = listed.json().sessions.find((entry) => entry.id === scopedSession.body.sessionId);
    assert.equal(revokedRecord.status, "revoked");

    const audit = await auditEntries(h);
    assert.equal(
      audit.some(
        (entry) =>
          entry.event === "session.revoke" &&
          entry.reason === "gateway/legacy-scope-revoked" &&
          entry.sessionId === scopedSession.body.sessionId,
      ),
      true,
    );
    assert.equal(
      audit.some(
        (entry) =>
          entry.event === "pairing.revoke" &&
          entry.reason === "gateway/legacy-scope-revoked" &&
          entry.pairingId === scopedPairing.pairing.id,
      ),
      true,
    );
  } finally {
    if (h !== undefined) await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy access tokens without a session are owner unless they carry non-owner scopes", async () => {
  const h = await scopedHarness();
  try {
    const owner = await ownerLogin(h);
    const state = JSON.parse(readFileSync(h.config.state.path, "utf8"));
    const secret = h.config.token.signingSecret;
    const epoch = state.epoch;

    const noScopes = legacyAccessToken({ secret, epoch });
    const noScopesMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${noScopes}` },
    });
    assert.equal(noScopesMe.status, 200);
    assert.deepEqual(noScopesMe.json().scopes, ["owner"]);
    assert.equal(noScopesMe.json().sessionId, null);

    const ownerScopes = legacyAccessToken({ secret, epoch, scopes: ["owner"] });
    const ownerScopesMe = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${ownerScopes}` },
    });
    assert.equal(ownerScopesMe.status, 200);
    assert.deepEqual(ownerScopesMe.json().scopes, ["owner"]);

    for (const scopes of [["chat"], ["owner", "chat"]]) {
      const scoped = legacyAccessToken({ secret, epoch, scopes });
      const response = await request({
        port: h.gateway.port,
        path: "/client/auth/me",
        headers: { authorization: `Bearer ${scoped}` },
      });
      assert.equal(response.status, 401);
      assert.equal(response.json().error.code, "gateway/token-revoked");
    }
    assert.equal(owner.sessionId !== undefined, true);
  } finally {
    await h.close();
  }
});
