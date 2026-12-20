import assert from "node:assert/strict";
import { test } from "node:test";

import { createDeviceProtocolClient } from "../lib/device-protocol.js";
import { delay, startFakeCloud } from "./helpers.js";

test("enroll is anonymous and sends the pairing request fields", async () => {
  const cloud = await startFakeCloud(() => ({
    status: 200,
    body: {
      ok: true,
      result: {
        agentId: "agent-1",
        token: "token-1",
        tokenExpiresAt: null,
        label: "Test device",
      },
    },
  }));
  try {
    const client = createDeviceProtocolClient();
    const body = { code: "pair-code", kind: "dsh", declared: ["shell"], maxConcurrency: 1, version: "0.1.0-beta.1" };
    const response = await client.enroll(cloud.url, body);
    assert.deepEqual(response.result, {
      agentId: "agent-1",
      token: "token-1",
      tokenExpiresAt: null,
      label: "Test device",
    });
    const request = cloud.requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/enroll");
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers["content-type"], "application/json");
    assert.deepEqual(request.body, body);
  } finally {
    await cloud.close();
  }
});

test("authenticated calls send the bearer token and return the result", async () => {
  const cloud = await startFakeCloud((request) => {
    if (request.headers.authorization !== "Bearer token-1") {
      return { status: 401, body: { ok: false, error: { message: "bad token" } } };
    }
    return { status: 200, body: { ok: true, result: { accepted: true, leaseTtlMs: 3000 } } };
  });
  try {
    const client = createDeviceProtocolClient();
    const response = await client.call(cloud.url, "token-1", "hello", { kind: "dsh" });
    assert.deepEqual(response.result, { accepted: true, leaseTtlMs: 3000 });
    const request = cloud.requests[0];
    assert.equal(request.url, "/hello");
    assert.equal(request.headers.authorization, "Bearer token-1");
    assert.deepEqual(request.body, { kind: "dsh" });
  } finally {
    await cloud.close();
  }
});

test("HTTP errors keep status and retryability", async () => {
  let response = { status: 429, body: { ok: false, error: { message: "slow down" } } };
  const cloud = await startFakeCloud(() => response);
  try {
    const client = createDeviceProtocolClient();
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.status, 429);
        assert.equal(error.retryable, true);
        assert.match(error.message, /429/);
        assert.match(error.message, /slow down/);
        return true;
      },
    );
    response = { status: 400, body: { ok: false, error: { message: "bad request" } } };
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.status, 400);
        assert.equal(error.retryable, false);
        return true;
      },
    );
    response = { status: 503, body: { ok: false, error: { message: "unavailable" } } };
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.retryable, true);
        return true;
      },
    );
  } finally {
    await cloud.close();
  }
});

test("405 and 404 responses hint at the device-protocol path without changing their semantics", async () => {
  let response = { status: 405, body: { ok: false, error: { message: "method not allowed" } } };
  const cloud = await startFakeCloud(() => response);
  try {
    const client = createDeviceProtocolClient();
    await assert.rejects(
      () => client.enroll(cloud.url, { code: "pair-code" }),
      (error) => {
        assert.equal(error.status, 405);
        assert.equal(error.retryable, false);
        assert.match(error.message, /405/);
        assert.match(error.message, /method not allowed/);
        assert.match(error.message, /\/_astronexus\/executor/);
        return true;
      },
    );
    response = { status: 404, body: { ok: false, error: { message: "not found" } } };
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.status, 404);
        assert.equal(error.retryable, false);
        assert.match(error.message, /not found/);
        assert.match(error.message, /\/_astronexus\/executor/);
        return true;
      },
    );
  } finally {
    await cloud.close();
  }
});

test("invalid JSON and rejected responses are non-retryable", async () => {
  let response = { status: 200, body: "not json" };
  const cloud = await startFakeCloud(() => response);
  try {
    const client = createDeviceProtocolClient();
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.retryable, false);
        assert.match(error.message, /invalid JSON/i);
        return true;
      },
    );
    response = { status: 200, body: { ok: false, error: { message: "rejected by cloud" } } };
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}),
      (error) => {
        assert.equal(error.retryable, false);
        assert.match(error.message, /rejected by cloud/);
        return true;
      },
    );
  } finally {
    await cloud.close();
  }
});

test("top-level rotation fields are returned to the caller", async () => {
  const cloud = await startFakeCloud(() => ({
    status: 200,
    body: {
      ok: true,
      result: { accepted: true },
      rotationToken: "token-2",
      rotationGraceUntil: 1234,
    },
  }));
  try {
    const client = createDeviceProtocolClient();
    const response = await client.call(cloud.url, "token-1", "hello", {});
    assert.deepEqual(response.result, { accepted: true });
    assert.equal(response.rotationToken, "token-2");
    assert.equal(response.rotationGraceUntil, 1234);
  } finally {
    await cloud.close();
  }
});

test("call refuses a missing token before making a request", async () => {
  const client = createDeviceProtocolClient({
    fetchImpl: async () => {
      throw new Error("fetch should not be called");
    },
  });
  await assert.rejects(
    () => client.call("http://127.0.0.1:1", "", "hello", {}),
    /device token is missing/,
  );
});

test("a request timeout is retryable", async () => {
  const cloud = await startFakeCloud(async () => {
    await delay(80);
    return { status: 200, body: { ok: true, result: {} } };
  });
  try {
    const client = createDeviceProtocolClient();
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}, { timeoutMs: 20 }),
      (error) => {
        assert.equal(error.retryable, true);
        assert.match(error.message, /timed out/);
        return true;
      },
    );
  } finally {
    await cloud.close();
  }
});

test("an external abort throws AbortError", async () => {
  const cloud = await startFakeCloud(async () => {
    await delay(80);
    return { status: 200, body: { ok: true, result: {} } };
  });
  try {
    const client = createDeviceProtocolClient();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => client.call(cloud.url, "token-1", "hello", {}, { signal: controller.signal, timeoutMs: 500 }),
      (error) => {
        assert.equal(error.name, "AbortError");
        return true;
      },
    );
  } finally {
    await cloud.close();
  }
});
