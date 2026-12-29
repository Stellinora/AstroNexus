import assert from "node:assert/strict";
import { test } from "node:test";

import {
  OWNER_COOKIE,
  auditEntries,
  connectWebSocket,
  cookieHeader,
  login,
  startGatewayHarness,
} from "./helpers.js";

async function session(h) {
  const { response, body } = await login(h.gateway.port);
  return { response, body, cookies: cookieHeader(response) };
}

test("an allowlisted mux open frame relays and echoes items", async () => {
  const h = await startGatewayHarness();
  try {
    const s = await session(h);
    const ws = await connectWebSocket({
      port: h.gateway.port,
      headers: { origin: "https://client.example", cookie: s.cookies },
    });
    assert.equal(ws.status, 101);
    ws.sendText(JSON.stringify({ type: "open", streamId: "stream-1", endpoint: "session/list", payload: { args: {} } }));
    const opened = await ws.nextMessage();
    assert.equal(opened.type, "item");
    assert.equal(opened.streamId, "stream-1");
    assert.equal(opened.value.opened, true);
    ws.sendText(JSON.stringify({ type: "item", streamId: "stream-1", value: { prompt: "hi" } }));
    const echoed = await ws.nextMessage();
    assert.equal(echoed.value.echoed, "item");
    const upstream = h.fake.wsRequests.at(-1);
    assert.equal(upstream.headers.cookie, OWNER_COOKIE);
    assert.equal(upstream.headers.origin, undefined);
    assert.equal(upstream.headers.authorization, undefined);
    ws.close();
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "ws.open"), true);
  } finally {
    await h.close();
  }
});

test("a mux open frame outside the RPC allowlist closes the socket", async () => {
  const h = await startGatewayHarness();
  try {
    const s = await session(h);
    const ws = await connectWebSocket({
      port: h.gateway.port,
      headers: { origin: "https://client.example", cookie: s.cookies },
    });
    ws.sendText(JSON.stringify({ type: "open", streamId: "stream-2", endpoint: "workspace/create", payload: { args: {} } }));
    await assert.rejects(ws.nextMessage(1000), /closed/u);
    const entries = await auditEntries(h);
    assert.equal(entries.some((entry) => entry.event === "ws.denied"), true);
  } finally {
    await h.close();
  }
});

test("cookie mux requires an allowed Origin, while bearer mux does not", async () => {
  const h = await startGatewayHarness();
  try {
    const s = await session(h);
    await assert.rejects(
      connectWebSocket({ port: h.gateway.port, headers: { cookie: s.cookies } }),
      (error) => error.status === 403 && JSON.parse(error.body).error.code === "gateway/origin-required",
    );
    await assert.rejects(
      connectWebSocket({
        port: h.gateway.port,
        headers: { cookie: s.cookies, origin: "https://evil.example" },
      }),
      (error) => error.status === 403 && JSON.parse(error.body).error.code === "gateway/origin-denied",
    );
    const bearer = await connectWebSocket({
      port: h.gateway.port,
      headers: { authorization: `Bearer ${s.body.accessToken}` },
    });
    assert.equal(bearer.status, 101);
    bearer.close();
  } finally {
    await h.close();
  }
});

test("mux requires authentication and rejects unrelated upgrade paths", async () => {
  const h = await startGatewayHarness();
  try {
    await assert.rejects(
      connectWebSocket({ port: h.gateway.port }),
      (error) => error.status === 401 && JSON.parse(error.body).error.code === "gateway/unauthorized",
    );
    const s = await session(h);
    await assert.rejects(
      connectWebSocket({
        port: h.gateway.port,
        path: "/api/session/list",
        headers: { origin: "https://client.example", cookie: s.cookies },
      }),
      (error) => error.status === 404,
    );
  } finally {
    await h.close();
  }
});

test("mux denies $events/result as an open endpoint and denies device endpoints", async () => {
  const h = await startGatewayHarness();
  try {
    const s = await session(h);
    const ws = await connectWebSocket({
      port: h.gateway.port,
      headers: { origin: "https://client.example", cookie: s.cookies },
    });
    ws.sendText(JSON.stringify({ type: "open", streamId: "stream-3", endpoint: "$events/result", payload: { args: {} } }));
    await assert.rejects(ws.nextMessage(1000), /closed/u);
    const ws2 = await connectWebSocket({
      port: h.gateway.port,
      headers: { origin: "https://client.example", cookie: s.cookies },
    });
    ws2.sendText(JSON.stringify({ type: "open", streamId: "stream-4", endpoint: "executor/pull", payload: { args: {} } }));
    await assert.rejects(ws2.nextMessage(1000), /closed/u);
  } finally {
    await h.close();
  }
});

test("the WebSocket connection budget returns 429 for an extra socket", async () => {
  const h = await startGatewayHarness({ rateLimit: { wsMaxConnections: 1 } });
  try {
    const s = await session(h);
    const first = await connectWebSocket({
      port: h.gateway.port,
      headers: { origin: "https://client.example", cookie: s.cookies },
    });
    assert.equal(first.status, 101);
    await assert.rejects(
      connectWebSocket({
        port: h.gateway.port,
        headers: { origin: "https://client.example", cookie: s.cookies },
      }),
      (error) => error.status === 429 && JSON.parse(error.body).error.code === "gateway/rate-limited",
    );
    first.close();
  } finally {
    await h.close();
  }
});
