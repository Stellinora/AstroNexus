import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  OWNER_COOKIE,
  VALID_LAUNCH_TOKEN,
  auditEntries,
  cookieHeader,
  login,
  openSse,
  request,
  startGatewayHarness,
} from "./helpers.js";

async function access(h) {
  const { response, body } = await login(h.gateway.port);
  return { response, body, headers: { authorization: `Bearer ${body.accessToken}` } };
}

test("allowlisted /api RPC relays with the private owner cookie and strips upstream cookies", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const response = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: {
        ...session.headers,
        "content-type": "application/json",
        origin: "https://client.example",
      },
      body: JSON.stringify({ type: "client-request", rpcId: "rpc-1", method: "session/list", payload: {} }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.json().result.ok, true);
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal(response.text.includes(OWNER_COOKIE), false);
    const forwarded = h.fake.requests.at(-1);
    assert.equal(forwarded.path, "/api/session/list");
    assert.equal(forwarded.headers.host, `127.0.0.1:${h.fake.port}`);
    assert.equal(forwarded.headers.cookie, OWNER_COOKIE);
    assert.equal(forwarded.headers.authorization, undefined);
    assert.equal(forwarded.headers.origin, undefined);
    assert.equal(forwarded.headers["x-astronexus-csrf"], undefined);
  } finally {
    await h.close();
  }
});

test("the /api allowlist rejects a method outside it and never reaches DSH", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const before = h.fake.requests.length;
    const response = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/create",
      headers: { ...session.headers, "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: "rpc-2", method: "session/create", payload: {} }),
    });
    assert.equal(response.status, 403);
    assert.equal(response.json().error.code, "gateway/path-denied");
    assert.equal(h.fake.requests.length, before);
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "relay.denied" && entry.reason === "gateway/path-denied"), true);
  } finally {
    await h.close();
  }
});

test("owner routes relay but executor and device-token routes are always rejected", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const exported = await request({
      port: h.gateway.port,
      path: "/_astronexus/sessions/export?sessionId=s1",
      headers: session.headers,
    });
    assert.equal(exported.status, 200);
    assert.equal(exported.json().exported, true);
    assert.equal(exported.headers["content-disposition"], 'attachment; filename="session.json"');
    assert.equal(exported.headers["set-cookie"], undefined);
    assert.equal(exported.text.includes(OWNER_COOKIE), false);
    const devices = await request({
      port: h.gateway.port,
      path: "/_astronexus/devices/list",
      headers: session.headers,
    });
    assert.equal(devices.status, 200);
    const before = h.fake.requests.length;
    const executor = await request({
      port: h.gateway.port,
      path: "/_astronexus/executor/enroll",
      headers: session.headers,
    });
    assert.equal(executor.status, 403);
    assert.equal(executor.json().error.code, "gateway/device-traffic-denied");
    const deviceToken = await request({
      port: h.gateway.port,
      path: "/_astronexus/device-token/issue",
      headers: session.headers,
    });
    assert.equal(deviceToken.status, 403);
    assert.equal(deviceToken.json().error.code, "gateway/device-traffic-denied");
    assert.equal(h.fake.requests.length, before);
  } finally {
    await h.close();
  }
});

test("file upload, file download and session export preserve bodies and disposition", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const payload = Buffer.alloc(4096, 0x61);
    const upload = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/uploadFileBinary?sessionId=s1",
      headers: { ...session.headers, "content-type": "application/octet-stream" },
      body: payload,
    });
    assert.equal(upload.status, 200);
    assert.equal(upload.json().bytes, payload.length);
    const download = await request({
      port: h.gateway.port,
      path: "/api/file?path=artifact.bin",
      headers: session.headers,
    });
    assert.equal(download.status, 200);
    assert.equal(download.text, "file-bytes");
    assert.equal(download.headers["content-disposition"], 'attachment; filename="file.bin"');
    assert.equal(download.headers["set-cookie"], undefined);
    const exported = await request({
      port: h.gateway.port,
      path: "/_astronexus/sessions/export?sessionId=s1",
      headers: session.headers,
    });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers["content-disposition"], 'attachment; filename="session.json"');
    assert.equal(h.fake.requests.some((entry) => entry.path === "/api/session/uploadFileBinary"), true);
    assert.equal(h.fake.requests.some((entry) => entry.path === "/api/file"), true);
  } finally {
    await h.close();
  }
});

test("owner-route SSE streams through without buffering or upstream cookies", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const stream = await openSse({
      port: h.gateway.port,
      path: "/_astronexus/devices/stream",
      headers: session.headers,
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers["content-type"], /^text\/event-stream/u);
    assert.equal(stream.headers["cache-control"], "no-cache, no-transform");
    assert.equal(stream.headers["x-accel-buffering"], "no");
    assert.equal(stream.headers["set-cookie"], undefined);
    assert.match(stream.text(), /event: devices/u);
    stream.close();
  } finally {
    await h.close();
  }
});

test("an upstream rejection becomes a safe gateway error with no cookie leak", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    h.fake.setOwnerCookieAccepted(false);
    const response = await request({
      port: h.gateway.port,
      path: "/api/file",
      headers: session.headers,
    });
    assert.equal(response.status, 502);
    assert.equal(response.json().error.code, "gateway/upstream-unauthorized");
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal(response.text.includes(OWNER_COOKIE), false);
    assert.equal(response.text.includes("dsh-auth-"), false);
  } finally {
    await h.close();
  }
});

test("the launch token captured from the DSH entry-url event bootstraps the owner session", async () => {
  const h = await startGatewayHarness({ upstream: { launchToken: undefined } });
  try {
    await h.emitEntryUrl();
    const session = await login(h.gateway.port);
    assert.equal(session.response.status, 200);
    const exchange = h.fake.requests.find((entry) => entry.path === "/" && entry.search.includes("token="));
    assert.ok(exchange);
    assert.equal(exchange.search, `?token=${VALID_LAUNCH_TOKEN}`);
    const rpc = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: { authorization: `Bearer ${session.body.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: "rpc-3", method: "session/list", payload: {} }),
    });
    assert.equal(rpc.status, 200);
  } finally {
    await h.close();
  }
});

test("entry-url announced while the listener is starting still bootstraps the owner session", async () => {
  const h = await startGatewayHarness(
    { upstream: { launchToken: undefined } },
    { emitEntryUrlBeforeReady: true },
  );
  try {
    const session = await login(h.gateway.port);
    assert.equal(session.response.status, 200);
    const exchange = h.fake.requests.find((entry) => entry.path === "/" && entry.search.includes("token="));
    assert.ok(exchange, "the early entry-url token must be exchanged");
    assert.equal(exchange.search, `?token=${VALID_LAUNCH_TOKEN}`);
  } finally {
    await h.close();
  }
});

test("a deployment bootstrap file can supply the launch token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-token-"));
  const file = join(dir, "owner-bootstrap-url");
  writeFileSync(file, `dsh web: http://127.0.0.1:3080/?token=${VALID_LAUNCH_TOKEN}\n`, { mode: 0o600 });
  const h = await startGatewayHarness(
    { upstream: { launchTokenFile: file } },
    { clearLaunchToken: true },
  );
  try {
    const session = await login(h.gateway.port);
    assert.equal(session.response.status, 200);
    const exchange = h.fake.requests.find((entry) => entry.path === "/" && entry.search.includes("token="));
    assert.ok(exchange, "the bootstrap file token must be exchanged");
    assert.equal(exchange.search, `?token=${VALID_LAUNCH_TOKEN}`);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cookie-authenticated relay mutations require an allowed Origin and CSRF", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    const cookies = cookieHeader(session.response);
    const body = JSON.stringify({ type: "client-request", rpcId: "rpc-4", method: "session/list", payload: {} });
    const noOrigin = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: { cookie: cookies, "content-type": "application/json" },
      body,
    });
    assert.equal(noOrigin.status, 403);
    assert.equal(noOrigin.json().error.code, "gateway/origin-required");
    const noCsrf = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: { cookie: cookies, origin: "https://client.example", "content-type": "application/json" },
      body,
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json().error.code, "gateway/csrf-required");
    const accepted = await request({
      port: h.gateway.port,
      method: "POST",
      path: "/api/session/list",
      headers: {
        cookie: cookies,
        origin: "https://client.example",
        "x-astronexus-csrf": session.body.csrfToken,
        "content-type": "application/json",
      },
      body,
    });
    assert.equal(accepted.status, 200);
  } finally {
    await h.close();
  }
});

test("encoded traversal, double encoding and absolute-form targets are rejected", async () => {
  const h = await startGatewayHarness();
  try {
    const session = await access(h);
    for (const path of [
      "/api/session/%2e%2e/executor/enroll",
      "/api/session/%252e%252e/executor/enroll",
      "/_astronexus/executor/../devices/list",
      "http://127.0.0.1/api/session/list",
    ]) {
      const response = await request({
        port: h.gateway.port,
        method: "POST",
        path,
        headers: { ...session.headers, "content-type": "application/json" },
        body: JSON.stringify({ type: "client-request", rpcId: "rpc-path", method: "session/list", payload: {} }),
      });
      assert.equal(response.status, 400, path);
      assert.equal(response.json().error.code, "gateway/path-denied", path);
    }
    assert.equal(h.fake.requests.some((entry) => entry.path === "/_astronexus/executor/enroll"), false);
  } finally {
    await h.close();
  }
});
