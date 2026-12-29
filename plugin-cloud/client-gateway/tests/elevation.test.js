import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  auditEntries,
  connectWebSocket,
  cookieHeader,
  login,
  request,
  startGatewayHarness,
} from "./helpers.js";

const RPC_ALLOWLIST = [
  "session/list",
  "terminal/*",
  "settings/describe",
  "settings/update",
  "file",
  "cuaAccess/*",
];
const OWNER_ROUTE_ALLOWLIST = ["sessions/*", "devices/*"];

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

function decodePayload(token) {
  const body = token.split(".")[1];
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
}

function elevationHarness(overrides = {}) {
  const { elevation, ...rest } = overrides;
  return startGatewayHarness({
    rpcAllowlist: RPC_ALLOWLIST,
    ownerRouteAllowlist: OWNER_ROUTE_ALLOWLIST,
    ...rest,
    elevation: {
      enabled: true,
      requestTtlSeconds: 600,
      grantTtlSeconds: 60,
      maxGrantTtlSeconds: 120,
      ...elevation,
    },
  });
}

async function ownerLogin(h) {
  const { response, body } = await login(h.gateway.port);
  assert.equal(response.status, 200, response.text);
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
  assert.equal(response.status, 200, response.text);
  return response.json().pairing;
}

async function loginWithPairing(h, code) {
  const response = await request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/login",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pairingCode: code }),
  });
  assert.equal(response.status, 200, response.text);
  return response.json();
}

async function pairedSession(h, owner, scopes, label) {
  const options = {};
  if (scopes !== undefined) options.scopes = scopes;
  if (label !== undefined) options.label = label;
  const pairing = await createPairing(h, owner, options);
  return loginWithPairing(h, pairing.code);
}

async function elevationRequest(h, tokenBody, scopes, reason) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: "/client/auth/elevation/request",
    headers: { ...bearer(tokenBody), "content-type": "application/json" },
    body: JSON.stringify({ scopes, ...(reason === undefined ? {} : { reason }) }),
  });
}

async function elevationAction(h, tokenBody, action, body) {
  return request({
    port: h.gateway.port,
    method: "POST",
    path: `/client/auth/elevation/${action}`,
    headers: { ...bearer(tokenBody), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function elevationList(h, tokenBody, query = "") {
  return request({
    port: h.gateway.port,
    path: `/client/auth/elevation${query}`,
    headers: bearer(tokenBody),
  });
}

async function me(h, tokenBody) {
  return request({
    port: h.gateway.port,
    path: "/client/auth/me",
    headers: bearer(tokenBody),
  });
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

function rpcBody(method) {
  return JSON.stringify({ type: "client-request", rpcId: "rpc-elevation", method, payload: {} });
}

async function sessionList(h, tokenBody) {
  return api(h, tokenBody, "session/list", { body: rpcBody("session/list") });
}

test("elevation endpoints fail closed when disabled and leave existing sessions and push untouched", async () => {
  const h = await startGatewayHarness({
    rpcAllowlist: RPC_ALLOWLIST,
    ownerRouteAllowlist: OWNER_ROUTE_ALLOWLIST,
  });
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);

    for (const [method, path] of [
      ["POST", "/client/auth/elevation/request"],
      ["GET", "/client/auth/elevation"],
      ["POST", "/client/auth/elevation/approve"],
      ["POST", "/client/auth/elevation/deny"],
      ["POST", "/client/auth/elevation/revoke"],
    ]) {
      const response = await request({
        port: h.gateway.port,
        method,
        path,
        headers: {
          ...bearer(chat),
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: JSON.stringify({ id: "age_missing" }) } : {}),
      });
      assert.equal(response.status, 403, path);
      assert.equal(response.json().error.code, "gateway/elevation-disabled", path);
    }

    assert.equal((await sessionList(h, chat)).status, 200);
    const ownerMe = await me(h, owner);
    assert.deepEqual(ownerMe.json().scopes, ["owner"]);
    const push = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/push/register",
      headers: { ...bearer(chat), "content-type": "application/json" },
      body: JSON.stringify({ provider: "fcm", platform: "android", token: "chat-fcm-token-0123456789" }),
    });
    assert.equal(push.status, 200);
  } finally {
    await h.close();
  }
});

test("request, approve and revoke change live scopes for relay and mux without extending grants on refresh", async () => {
  const h = await elevationHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const other = await pairedSession(h, owner);

    const before = await api(h, chat, "terminal/create");
    assert.equal(before.status, 403);
    assert.deepEqual(before.json().error.requiredScopes, ["terminal"]);

    const requested = await elevationRequest(h, chat, ["terminal"], "need terminal access <b>now</b>");
    assert.equal(requested.status, 200, requested.text);
    const requestRecord = requested.json().request;
    assert.match(requestRecord.id, /^age_/u);
    assert.equal(requestRecord.status, "pending");
    assert.deepEqual(requestRecord.scopes, ["terminal"]);
    assert.match(requestRecord.reason, /<b>now<\/b>/u);

    const ownerList = await elevationList(h, owner);
    assert.equal(ownerList.status, 200);
    assert.equal(ownerList.json().requests.some((entry) => entry.id === requestRecord.id), true);
    assert.deepEqual(ownerList.json().grants, []);
    const ownList = await elevationList(h, chat);
    assert.equal(ownList.json().requests.some((entry) => entry.id === requestRecord.id), true);
    const otherList = await elevationList(h, other);
    assert.equal(otherList.json().requests.length, 0);
    assert.equal(otherList.json().grants.length, 0);

    const approved = await elevationAction(h, owner, "approve", { id: requestRecord.id });
    assert.equal(approved.status, 200, approved.text);
    const grant = approved.json().grant;
    assert.match(grant.id, /^agg_/u);
    assert.deepEqual(grant.scopes, ["terminal"]);
    assert.equal(approved.json().request.status, "approved");

    const afterApprove = await me(h, chat);
    assert.deepEqual(afterApprove.json().scopes, ["chat", "terminal"]);
    assert.equal(afterApprove.json().elevations.length, 1);
    assert.equal(afterApprove.json().elevations[0].id, grant.id);
    assert.deepEqual(afterApprove.json().elevations[0].scopes, ["terminal"]);
    // The access token keeps the base snapshot; authorization follows the session.
    assert.deepEqual(decodePayload(chat.accessToken).scopes, ["chat"]);
    assert.equal(afterApprove.text.includes(chat.refreshToken), false);

    const relayed = await api(h, chat, "terminal/create");
    assert.notEqual(relayed.status, 403);
    const mux = await connectWebSocket({ port: h.gateway.port, headers: bearer(chat) });
    mux.sendText(JSON.stringify({ type: "open", streamId: "s1", endpoint: "terminal/create", payload: {} }));
    assert.equal((await mux.nextMessage()).value.opened, true);

    const stateBeforeRefresh = JSON.parse(readFileSync(h.config.state.path, "utf8"));
    const expiresBeforeRefresh = stateBeforeRefresh.elevationGrants[grant.id].expiresAt;
    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: chat.refreshToken }),
    });
    assert.equal(refreshed.status, 200, refreshed.text);
    assert.deepEqual(refreshed.json().scopes, ["chat"]);
    assert.equal(refreshed.json().sessionId, chat.sessionId);
    assert.deepEqual(decodePayload(refreshed.json().accessToken).scopes, ["chat"]);
    const stateAfterRefresh = JSON.parse(readFileSync(h.config.state.path, "utf8"));
    assert.equal(stateAfterRefresh.elevationGrants[grant.id].expiresAt, expiresBeforeRefresh);

    const revoked = await elevationAction(h, chat, "revoke", { id: grant.id });
    assert.equal(revoked.status, 200, revoked.text);
    assert.deepEqual(revoked.json(), { ok: true, revoked: true });
    const afterRevoke = await me(h, chat);
    assert.deepEqual(afterRevoke.json().scopes, ["chat"]);
    assert.deepEqual(afterRevoke.json().elevations, []);
    const deniedAgain = await api(h, chat, "terminal/create");
    assert.equal(deniedAgain.status, 403);
    assert.deepEqual(deniedAgain.json().error.requiredScopes, ["terminal"]);
    mux.sendText(JSON.stringify({ type: "open", streamId: "s2", endpoint: "terminal/create", payload: {} }));
    await assert.rejects(mux.nextMessage(1000), /closed/u);
    assert.deepEqual(mux.closeFrames.at(-1), { code: 1008, reason: "insufficient-scope" });

    const entries = await auditEntries(h);
    for (const event of ["elevation.request", "elevation.approve", "elevation.revoke"]) {
      assert.equal(entries.some((entry) => entry.event === event && entry.outcome === "ok"), true, event);
    }
    const approveEntry = entries.find((entry) => entry.event === "elevation.approve" && entry.outcome === "ok");
    assert.equal(approveEntry.elevationRequestId, requestRecord.id);
    assert.equal(approveEntry.elevationGrantId, grant.id);
    assert.equal(approveEntry.sessionId, chat.sessionId);
    assert.equal(approveEntry.approverSessionId, owner.sessionId);
    assert.deepEqual(approveEntry.scopes, ["terminal"]);
    const auditText = JSON.stringify(entries);
    assert.equal(auditText.includes("need terminal access"), false);
    for (const secret of [
      owner.accessToken,
      owner.refreshToken,
      chat.accessToken,
      chat.refreshToken,
      "owner-secret-0123456789",
      "token-signing-secret",
      "dsh-auth-test",
    ]) {
      assert.equal(auditText.includes(secret), false, secret);
    }
  } finally {
    await h.close();
  }
});

test("deny decides a pending request once and blocks later approval", async () => {
  const h = await elevationHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const requested = await elevationRequest(h, chat, ["terminal"]);
    const id = requested.json().request.id;

    const denied = await elevationAction(h, owner, "deny", { id });
    assert.equal(denied.status, 200, denied.text);
    assert.equal(denied.json().request.status, "denied");
    assert.equal((await me(h, chat)).json().elevations.length, 0);

    const denyAgain = await elevationAction(h, owner, "deny", { id });
    assert.equal(denyAgain.status, 409);
    assert.equal(denyAgain.json().error.code, "gateway/elevation-not-pending");
    const approveAfterDeny = await elevationAction(h, owner, "approve", { id });
    assert.equal(approveAfterDeny.status, 409);
    assert.equal(approveAfterDeny.json().error.code, "gateway/elevation-not-pending");
    const missing = await elevationAction(h, owner, "approve", { id: "age_missing" });
    assert.equal(missing.status, 404);
    assert.equal(missing.json().error.code, "gateway/elevation-not-found");

    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "elevation.deny" && entry.outcome === "ok"), true);
  } finally {
    await h.close();
  }
});

test("requested scopes and approved subsets are validated, owner cannot elevate, and grant TTL is capped", async () => {
  const h = await elevationHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);

    const ownerRequest = await elevationRequest(h, owner, ["terminal"]);
    assert.equal(ownerRequest.status, 400);
    assert.equal(ownerRequest.json().error.code, "gateway/scope-not-requestable");
    for (const [scopes, code] of [
      [["owner"], "gateway/scope-not-requestable"],
      [["chat"], "gateway/scope-not-requestable"],
      [["not-a-scope"], "gateway/invalid-scope"],
      [[], "gateway/invalid-scope"],
      [Array.from({ length: 33 }, () => "terminal"), "gateway/invalid-scope"],
    ]) {
      const response = await elevationRequest(h, chat, scopes);
      assert.equal(response.status, 400, JSON.stringify(scopes));
      assert.equal(response.json().error.code, code, JSON.stringify(scopes));
    }

    const requested = await elevationRequest(h, chat, ["terminal", "settings:read"]);
    assert.equal(requested.status, 200);
    const id = requested.json().request.id;

    for (const scopes of [["owner"], ["settings:write"]]) {
      const rejected = await elevationAction(h, owner, "approve", { id, scopes });
      assert.equal(rejected.status, 400, JSON.stringify(scopes));
      assert.equal(rejected.json().error.code, "gateway/scope-not-requestable", JSON.stringify(scopes));
    }
    const invalidDuration = await elevationAction(h, owner, "approve", { id, durationSeconds: 0 });
    assert.equal(invalidDuration.status, 400);
    assert.equal(invalidDuration.json().error.code, "gateway/bad-request");

    const subset = await elevationAction(h, owner, "approve", { id, scopes: ["terminal"] });
    assert.equal(subset.status, 200, subset.text);
    assert.deepEqual(subset.json().grant.scopes, ["terminal"]);
    assert.deepEqual(subset.json().request.approvedScopes, ["terminal"]);
    const afterSubset = await me(h, chat);
    assert.deepEqual(afterSubset.json().scopes, ["chat", "terminal"]);
    const notGranted = await api(h, chat, "settings/describe");
    assert.equal(notGranted.status, 403);
    assert.deepEqual(notGranted.json().error.requiredScopes, ["settings:read"]);

    const second = await elevationRequest(h, chat, ["settings:read"]);
    const secondId = second.json().request.id;
    const capped = await elevationAction(h, owner, "approve", { id: secondId, durationSeconds: 99_999 });
    assert.equal(capped.status, 200, capped.text);
    const cappedGrant = capped.json().grant;
    const lifetime = cappedGrant.expiresAt - cappedGrant.createdAt;
    assert.equal(lifetime <= 120_000, true);
    assert.equal(lifetime > 60_000, true);
    const afterSecond = await me(h, chat);
    assert.deepEqual(afterSecond.json().scopes, ["chat", "settings:read", "terminal"]);
  } finally {
    await h.close();
  }
});

test("approval requires a distinct owner session; admin cannot approve and self-approval is rejected", async () => {
  const h = await elevationHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const admin = await pairedSession(h, owner, ["admin"]);
    const requested = await elevationRequest(h, chat, ["terminal"]);
    const id = requested.json().request.id;

    const adminApprove = await elevationAction(h, admin, "approve", { id });
    assert.equal(adminApprove.status, 403);
    assert.equal(adminApprove.json().error.code, "gateway/owner-scope-required");
    assert.deepEqual(adminApprove.json().error.requiredScopes, ["owner"]);
    const chatApprove = await elevationAction(h, chat, "approve", { id });
    assert.equal(chatApprove.status, 403);
    assert.equal(chatApprove.json().error.code, "gateway/owner-scope-required");

    // Give the requesting session owner scope: it still may not approve itself.
    const promoted = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner), "content-type": "application/json" },
      body: JSON.stringify({ id: chat.sessionId, scopes: ["owner"] }),
    });
    assert.equal(promoted.status, 200, promoted.text);
    const selfApprove = await elevationAction(h, chat, "approve", { id });
    assert.equal(selfApprove.status, 403);
    assert.equal(selfApprove.json().error.code, "gateway/elevation-self-approval");

    const distinct = await elevationAction(h, owner, "approve", { id });
    assert.equal(distinct.status, 200, distinct.text);
    assert.equal(distinct.json().request.status, "approved");

    const entries = await auditEntries(h);
    const denied = entries.find(
      (entry) => entry.event === "elevation.approve" && entry.reason === "gateway/elevation-self-approval",
    );
    assert.ok(denied);
    assert.equal(denied.approverSessionId, chat.sessionId);
    assert.equal(denied.sessionId, chat.sessionId);
  } finally {
    await h.close();
  }
});

test("request and grant TTLs expire, with audit entries and no lingering access", async () => {
  const h = await elevationHarness({
    elevation: { requestTtlSeconds: 1, grantTtlSeconds: 1, maxGrantTtlSeconds: 2 },
  });
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const requested = await elevationRequest(h, chat, ["terminal"]);
    const requestId = requested.json().request.id;

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const lateApprove = await elevationAction(h, owner, "approve", { id: requestId });
    assert.equal(lateApprove.status, 409);
    assert.equal(lateApprove.json().error.code, "gateway/elevation-not-pending");

    const second = await elevationRequest(h, chat, ["terminal"]);
    const secondId = second.json().request.id;
    const approved = await elevationAction(h, owner, "approve", { id: secondId });
    assert.equal(approved.status, 200, approved.text);
    const grantId = approved.json().grant.id;
    assert.deepEqual((await me(h, chat)).json().scopes, ["chat", "terminal"]);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const expiredMe = await me(h, chat);
    assert.deepEqual(expiredMe.json().scopes, ["chat"]);
    assert.deepEqual(expiredMe.json().elevations, []);
    const denied = await api(h, chat, "terminal/create");
    assert.equal(denied.status, 403);
    assert.deepEqual(denied.json().error.requiredScopes, ["terminal"]);

    const entries = await auditEntries(h);
    assert.equal(
      entries.some(
        (entry) =>
          entry.event === "elevation.expire" &&
          entry.kind === "request" &&
          entry.elevationRequestId === requestId,
      ),
      true,
    );
    assert.equal(
      entries.some(
        (entry) =>
          entry.event === "elevation.expire" &&
          entry.kind === "grant" &&
          entry.elevationGrantId === grantId,
      ),
      true,
    );
  } finally {
    await h.close();
  }
});

test("revoking a session or approver, or narrowing the approver, clears elevation state", async () => {
  const h = await elevationHarness();
  try {
    const owner1 = await ownerLogin(h);
    const owner2 = await ownerLogin(h);
    const owner3 = await ownerLogin(h);
    const chat = await pairedSession(h, owner1);

    const first = await elevationRequest(h, chat, ["terminal"]);
    const firstApprove = await elevationAction(h, owner1, "approve", { id: first.json().request.id });
    assert.equal(firstApprove.status, 200);
    const revokeOwner1 = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(owner2), "content-type": "application/json" },
      body: JSON.stringify({ id: owner1.sessionId }),
    });
    assert.equal(revokeOwner1.status, 200);
    assert.deepEqual((await me(h, chat)).json().scopes, ["chat"]);

    const second = await elevationRequest(h, chat, ["settings:read"]);
    const secondApprove = await elevationAction(h, owner2, "approve", { id: second.json().request.id });
    assert.equal(secondApprove.status, 200);
    assert.deepEqual((await me(h, chat)).json().scopes, ["chat", "settings:read"]);
    const narrowApprover = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/scopes",
      headers: { ...bearer(owner3), "content-type": "application/json" },
      body: JSON.stringify({ id: owner2.sessionId, scopes: ["chat"] }),
    });
    assert.equal(narrowApprover.status, 200);
    assert.deepEqual((await me(h, chat)).json().scopes, ["chat"]);

    const third = await elevationRequest(h, chat, ["terminal"]);
    const thirdApprove = await elevationAction(h, owner3, "approve", { id: third.json().request.id });
    assert.equal(thirdApprove.status, 200);
    const pending = await elevationRequest(h, chat, ["settings:read"]);
    assert.equal(pending.status, 200);
    const revokeChat = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/sessions/revoke",
      headers: { ...bearer(owner3), "content-type": "application/json" },
      body: JSON.stringify({ id: chat.sessionId }),
    });
    assert.equal(revokeChat.status, 200);

    const state = JSON.parse(readFileSync(h.config.state.path, "utf8"));
    assert.equal(
      Object.values(state.elevationGrants).some((grant) => grant.sessionId === chat.sessionId),
      false,
    );
    assert.equal(
      Object.values(state.elevationRequests).some((request) => request.sessionId === chat.sessionId),
      false,
    );
    const ownerList = await elevationList(h, owner3);
    assert.equal(ownerList.json().grants.some((grant) => grant.sessionId === chat.sessionId), false);
    assert.equal(ownerList.json().requests.some((request) => request.sessionId === chat.sessionId), false);

    const entries = await auditEntries(h);
    const reasons = new Set(entries.filter((entry) => entry.event === "elevation.revoke").map((entry) => entry.reason));
    assert.equal(reasons.has("approver-session-revoked"), true);
    assert.equal(reasons.has("approver-scope-removed"), true);
    assert.equal(reasons.has("session-revoked"), true);
  } finally {
    await h.close();
  }
});

test("elevation state persists across a restart and signing-secret rotation clears it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-elevation-"));
  const statePath = join(dir, "state.json");
  const auditPath = join(dir, "audit.jsonl");
  const options = {
    state: { path: statePath },
    audit: { path: auditPath },
    token: { signingSecret: "token-signing-secret-0123456789abcdef" },
  };
  let h;
  try {
    h = await elevationHarness(options);
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    const requested = await elevationRequest(h, chat, ["terminal"]);
    const approved = await elevationAction(h, owner, "approve", { id: requested.json().request.id });
    assert.equal(approved.status, 200);
    const grantId = approved.json().grant.id;
    const requestId = requested.json().request.id;
    const persisted = JSON.parse(readFileSync(statePath, "utf8"));
    assert.equal(persisted.elevationGrants[grantId].sessionId, chat.sessionId);
    assert.equal(persisted.elevationRequests[requestId].status, "approved");
    await h.close();
    h = undefined;

    h = await elevationHarness(options);
    const stillElevated = await me(h, chat);
    assert.deepEqual(stillElevated.json().scopes, ["chat", "terminal"]);
    assert.equal(stillElevated.json().elevations.some((entry) => entry.id === grantId), true);
    await h.close();
    h = undefined;

    h = await elevationHarness({
      ...options,
      token: { signingSecret: "rotated-signing-secret-0123456789abcdef" },
    });
    const rotatedState = JSON.parse(readFileSync(statePath, "utf8"));
    assert.deepEqual(rotatedState.elevationRequests, {});
    assert.deepEqual(rotatedState.elevationGrants, {});
    const oldToken = await me(h, chat);
    assert.equal(oldToken.status, 401);
    const freshOwner = await ownerLogin(h);
    assert.deepEqual(freshOwner.scopes, ["owner"]);
  } finally {
    if (h !== undefined) await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pending elevation requests per session are bounded", async () => {
  const h = await elevationHarness();
  try {
    const owner = await ownerLogin(h);
    const chat = await pairedSession(h, owner);
    for (let index = 0; index < 5; index += 1) {
      const response = await elevationRequest(h, chat, ["terminal"]);
      assert.equal(response.status, 200, `request ${String(index)}: ${response.text}`);
    }
    const limited = await elevationRequest(h, chat, ["terminal"]);
    assert.equal(limited.status, 429);
    assert.equal(limited.json().error.code, "gateway/rate-limited");
  } finally {
    await h.close();
  }
});

test("cookie-authenticated elevation mutations require an allowed Origin and matching CSRF", async () => {
  const h = await elevationHarness();
  try {
    const ownerLogin = await login(h.gateway.port);
    const owner = ownerLogin.body;
    const ownerCookies = cookieHeader(ownerLogin.response);
    const pairing = await createPairing(h, owner);
    const chatLogin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pairingCode: pairing.code }),
    });
    assert.equal(chatLogin.status, 200, chatLogin.text);
    const chat = chatLogin.json();
    const chatCookies = cookieHeader(chatLogin);

    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/elevation/request",
      headers: { cookie: chatCookies, "content-type": "application/json" },
      body: JSON.stringify({ scopes: ["terminal"] }),
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/elevation/request",
      headers: {
        cookie: chatCookies,
        origin: "https://client.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ scopes: ["terminal"] }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
    const accepted = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/elevation/request",
      headers: {
        cookie: chatCookies,
        origin: "https://client.example",
        "x-astronexus-csrf": chat.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ scopes: ["terminal"] }),
    });
    assert.equal(accepted.status, 200, accepted.text);
    const approve = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/elevation/approve",
      headers: {
        cookie: ownerCookies,
        origin: "https://client.example",
        "x-astronexus-csrf": owner.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: accepted.json().request.id }),
    });
    assert.equal(approve.status, 200, approve.text);
  } finally {
    await h.close();
  }
});
