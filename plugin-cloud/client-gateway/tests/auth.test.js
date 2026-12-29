import assert from "node:assert/strict";
import { test } from "node:test";

import {
  OWNER_COOKIE,
  VALID_LAUNCH_TOKEN,
  auditEntries,
  cookieHeader,
  login,
  request,
  startGatewayHarness,
} from "./helpers.js";

test("owner secret login issues gateway tokens and never returns the DSH cookie", async () => {
  const h = await startGatewayHarness();
  try {
    const { response, body } = await login(h.gateway.port);
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.tokenType, "Bearer");
    assert.match(body.accessToken, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
    assert.match(body.refreshToken, /^agw_rt_/u);
    assert.equal(body.owner.id, "owner");
    assert.ok(body.csrfToken.length > 16);
    const cookies = response.headers["set-cookie"] ?? [];
    assert.equal(cookies.some((value) => value.startsWith("dsh-auth-")), false);
    assert.equal(response.text.includes(OWNER_COOKIE), false);
    assert.equal(cookies.some((value) => value.startsWith("astronexus_gw_access=")), true);
    assert.equal(cookies.some((value) => value.startsWith("astronexus_gw_refresh=")), true);
    assert.equal(cookies.some((value) => value.startsWith("astronexus_gw_csrf=")), true);
    assert.equal(cookies.some((value) => value.includes("HttpOnly") && value.startsWith("astronexus_gw_access=")), true);
    assert.equal(cookies.some((value) => value.includes("HttpOnly") && value.startsWith("astronexus_gw_csrf=")), false);
    const exchange = h.fake.requests.find((entry) => entry.path === "/" && entry.search.includes("token="));
    assert.ok(exchange, "gateway did not exchange its launch token");
    assert.equal(exchange.headers.host, `127.0.0.1:${h.fake.port}`);
    assert.equal(exchange.headers.cookie, undefined);
  } finally {
    await h.close();
  }
});

test("bearer and cookie access both reach /client/auth/me", async () => {
  const h = await startGatewayHarness();
  try {
    const { response, body } = await login(h.gateway.port);
    const bearer = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    assert.equal(bearer.status, 200);
    assert.equal(bearer.json().ok, true);
    assert.deepEqual(bearer.json().owner, { id: "owner" });
    assert.equal(bearer.json().auth, "bearer");
    assert.equal(typeof bearer.json().expiresAt, "number");
    assert.deepEqual(bearer.json().scopes, ["owner"]);
    const cookie = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { cookie: cookieHeader(response) },
    });
    assert.equal(cookie.status, 200);
    assert.equal(cookie.json().auth, "cookie");
    const anonymous = await request({ port: h.gateway.port, path: "/client/auth/me" });
    assert.equal(anonymous.status, 401);
    const invalid = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: "Bearer not-a-token" },
    });
    assert.equal(invalid.status, 401);
  } finally {
    await h.close();
  }
});

test("launch-token login is validated by the upstream and can be disabled", async () => {
  const h = await startGatewayHarness();
  try {
    const good = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: VALID_LAUNCH_TOKEN }),
    });
    assert.equal(good.status, 200);
    const exchange = h.fake.requests.find((entry) => entry.search.includes("token="));
    assert.ok(exchange);
    const bad = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: "wrong-token" }),
    });
    assert.equal(bad.status, 401);
    assert.equal(bad.json().error.code, "gateway/invalid-owner-credential");
    assert.equal(bad.text.includes(OWNER_COOKIE), false);
  } finally {
    await h.close();
  }
  const disabled = await startGatewayHarness({ ownerAuth: { allowLaunchToken: false } });
  try {
    const response = await request({
      port: disabled.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: VALID_LAUNCH_TOKEN }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.json().error.code, "gateway/launch-token-disabled");
  } finally {
    await disabled.close();
  }
});

test("login accepts exactly one owner credential and rejects a wrong secret", async () => {
  const h = await startGatewayHarness();
  try {
    const both = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/login",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ launchToken: VALID_LAUNCH_TOKEN, ownerSecret: "owner-secret-0123456789" }),
    });
    assert.equal(both.status, 400);
    const wrong = await login(h.gateway.port, "wrong-secret-0123456789");
    assert.equal(wrong.response.status, 401);
    assert.equal(wrong.response.json().error.code, "gateway/invalid-owner-credential");
  } finally {
    await h.close();
  }
});

test("owner-secret login fails closed when the upstream owner session cannot be established", async () => {
  const h = await startGatewayHarness({ upstream: { launchToken: "not-a-valid-launch-token" } });
  try {
    const response = await login(h.gateway.port);
    assert.equal(response.response.status, 503);
    assert.equal(response.response.json().error.code, "gateway/upstream-unavailable");
    assert.equal(response.response.headers["set-cookie"], undefined);
  } finally {
    await h.close();
  }
});

test("a configured upstream owner cookie is a fail-closed bootstrap without an exchange", async () => {
  const h = await startGatewayHarness({
    upstream: { launchToken: "ignored-launch-token", ownerCookie: OWNER_COOKIE },
  });
  try {
    const { response, body } = await login(h.gateway.port);
    assert.equal(response.status, 200);
    assert.ok(body.accessToken);
    assert.equal(h.fake.requests.some((entry) => entry.path === "/" && entry.search.includes("token=")), false);
    const rpc = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: { authorization: `Bearer ${body.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: "rpc-cookie", method: "session/list", payload: {} }),
    });
    assert.equal(rpc.status, 200);
    assert.equal(h.fake.requests.at(-1).headers.cookie, OWNER_COOKIE);
  } finally {
    await h.close();
  }
});

test("refresh rotates the refresh token and rejects the consumed one", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const refreshed = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(refreshed.status, 200);
    const next = refreshed.json();
    assert.notEqual(next.refreshToken, first.body.refreshToken);
    assert.notEqual(next.accessToken, first.body.accessToken);
    const reused = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(reused.status, 401);
    assert.equal(reused.json().error.code, "gateway/invalid-refresh-token");
  } finally {
    await h.close();
  }
});

test("cookie refresh requires Origin and CSRF; body refresh does not", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const cookies = cookieHeader(first.response);
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json", cookie: cookies },
      body: "{}",
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json", cookie: cookies, origin: "https://client.example" },
      body: "{}",
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
    const accepted = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: {
        "content-type": "application/json",
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": first.body.csrfToken,
      },
      body: "{}",
    });
    assert.equal(accepted.status, 200);
  } finally {
    await h.close();
  }
});

test("logout revokes the access and refresh token; logout all revokes every session", async () => {
  const h = await startGatewayHarness();
  try {
    const first = await login(h.gateway.port);
    const second = await login(h.gateway.port);
    const logout = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { authorization: `Bearer ${first.body.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.json(), { ok: true, revoked: true });
    const revoked = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${first.body.accessToken}` },
    });
    assert.equal(revoked.status, 401);
    assert.equal(revoked.json().error.code, "gateway/token-revoked");
    const refresh = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/refresh",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: first.body.refreshToken }),
    });
    assert.equal(refresh.status, 401);
    const stillValid = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${second.body.accessToken}` },
    });
    assert.equal(stillValid.status, 200);
    const logoutAll = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { authorization: `Bearer ${second.body.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    assert.equal(logoutAll.status, 200);
    const secondRevoked = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${second.body.accessToken}` },
    });
    assert.equal(secondRevoked.status, 401);
  } finally {
    await h.close();
  }
});

test("auth and audit records never contain secrets or the DSH owner cookie", async () => {
  const h = await startGatewayHarness();
  try {
    await login(h.gateway.port);
    const entries = await auditEntries(h);
    const text = JSON.stringify(entries);
    assert.match(text, /"event":"auth\.login"/u);
    assert.equal(text.includes("owner-secret-0123456789"), false);
    assert.equal(text.includes("token-signing-secret"), false);
    assert.equal(text.includes("dsh-auth-test"), false);
    assert.equal(text.includes("launch-token-123"), false);
  } finally {
    await h.close();
  }
});
