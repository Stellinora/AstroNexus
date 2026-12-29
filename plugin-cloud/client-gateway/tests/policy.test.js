import assert from "node:assert/strict";
import { test } from "node:test";

import {
  auditEntries,
  cookieHeader,
  login,
  request,
  startGatewayHarness,
} from "./helpers.js";

test("CORS preflight admits only configured origins and advertises the gateway contract", async () => {
  const h = await startGatewayHarness();
  try {
    const allowed = await request({
      port: h.gateway.port,
      method: "OPTIONS",
      path: "/api/session/list",
      headers: {
        origin: "https://client.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers["access-control-allow-origin"], "https://client.example");
    assert.equal(allowed.headers["access-control-allow-credentials"], "true");
    assert.match(allowed.headers["access-control-allow-methods"], /POST/u);
    assert.match(allowed.headers["access-control-allow-headers"], /authorization/u);
    assert.match(allowed.headers["access-control-allow-headers"], /x-astronexus-csrf/u);
    assert.match(allowed.headers["access-control-expose-headers"], /content-disposition/u);
    const denied = await request({
      port: h.gateway.port,
      method: "OPTIONS",
      path: "/api/session/list",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers["access-control-allow-origin"], undefined);
    const noOrigin = await request({
      port: h.gateway.port,
      method: "OPTIONS",
      path: "/api/session/list",
      headers: { "access-control-request-method": "POST" },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-denied");
  } finally {
    await h.close();
  }
});

test("Host and Origin fences reject before authentication", async () => {
  const h = await startGatewayHarness();
  try {
    const badHost = await request({
      port: h.gateway.port,
      path: "/client/auth/login",
      headers: { host: "attacker.example" },
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.json().error.code, "gateway/host-denied");
    const badOrigin = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.json().error.code, "gateway/origin-denied");
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.reason === "gateway/host-denied"), true);
    assert.equal(entries.some((entry) => entry.reason === "gateway/origin-denied"), true);
  } finally {
    await h.close();
  }
});

test("an allowed Origin is echoed on actual responses and errors", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await login(h.gateway.port, "owner-secret-0123456789", {
      origin: "https://client.example",
    });
    assert.equal(session.response.headers["access-control-allow-origin"], "https://client.example");
    assert.equal(session.response.headers["access-control-allow-credentials"], "true");
    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: {
        origin: "https://client.example",
        authorization: `Bearer ${session.body.accessToken}`,
      },
    });
    assert.equal(me.status, 200);
    assert.equal(me.headers["access-control-allow-origin"], "https://client.example");
    const missing = await request({
      port: h.gateway.port,
      path: "/api/session/list",
      method: "POST",
      headers: { origin: "https://client.example", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers["access-control-allow-origin"], "https://client.example");
  } finally {
    await h.close();
  }
});

test("a native-only configuration denies browser origins but accepts bearer requests", async () => {
  const h = await startGatewayHarness({ allowedOrigins: [] });
  try {
    const session = await login(h.gateway.port);
    assert.equal(session.response.status, 200);
    const bearer = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${session.body.accessToken}` },
    });
    assert.equal(bearer.status, 200);
    const browser = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: {
        origin: "https://client.example",
        authorization: `Bearer ${session.body.accessToken}`,
      },
    });
    assert.equal(browser.status, 403);
    assert.equal(browser.json().error.code, "gateway/origin-denied");
  } finally {
    await h.close();
  }
});

test("the general request budget returns 429 and records the denial", async () => {
  const h = await startGatewayHarness({
    rateLimit: { maxRequests: 2, authMaxRequests: 100, windowMs: 60_000 },
  });
  try {
    const session = await login(h.gateway.port);
    assert.equal(session.response.status, 200);
    const first = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${session.body.accessToken}` },
    });
    assert.equal(first.status, 200);
    const limited = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: { authorization: `Bearer ${session.body.accessToken}` },
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.json().error.code, "gateway/rate-limited");
    assert.equal(typeof limited.headers["retry-after"], "string");
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "rate.limit" && entry.reason === "general"), true);
  } finally {
    await h.close();
  }
});

test("the auth budget limits login attempts independently", async () => {
  const h = await startGatewayHarness({
    rateLimit: { maxRequests: 100, authMaxRequests: 1, authWindowMs: 60_000 },
  });
  try {
    const first = await login(h.gateway.port);
    assert.equal(first.response.status, 200);
    const second = await login(h.gateway.port);
    assert.equal(second.response.status, 429);
    assert.equal(second.response.json().error.code, "gateway/rate-limited");
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "rate.limit" && entry.reason === "auth"), true);
  } finally {
    await h.close();
  }
});

test("cookie-authenticated mutations require an allowed Origin and matching CSRF", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await login(h.gateway.port);
    const cookies = cookieHeader(session.response);
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: { cookie: cookies, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/client/auth/logout",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
  } finally {
    await h.close();
  }
});
