import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import { test } from "node:test";

import { auditEntries, login, startGatewayHarness } from "./helpers.js";

const MANAGEMENT_PATH = "/_astronexus/client-gateway";
const OWNER_PEER = { principal: { kind: "owner" } };

/**
 * A real DSH Web owner session is represented by the peer the web server
 * passes to the route. This harness drives the registered handler directly with
 * a configurable peer, the same way the memory owner-route tests do.
 */
async function createManagementHarness(overrides = {}) {
  const h = await startGatewayHarness(overrides);
  const route = h.routes.find((candidate) => candidate.path === MANAGEMENT_PATH);
  assert.ok(route, "management route was not registered");
  assert.equal(route.auth, "required");
  let peer = OWNER_PEER;
  const server = http.createServer((req, res) => {
    void Promise.resolve(route.handler(req, res, peer)).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { message: "internal error" } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  async function call(method, path, body, headers = {}) {
    const finalHeaders = { ...headers };
    if (body !== undefined && finalHeaders["content-type"] === undefined) {
      finalHeaders["content-type"] = "application/json";
    }
    const response = await fetch(`${origin}${MANAGEMENT_PATH}${path}`, {
      method,
      headers: finalHeaders,
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed, text };
  }

  return {
    h,
    call,
    setPeer(next) {
      peer = next;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await h.close();
    },
  };
}

test("Web UI owner creates a pairing code through the same-origin route", async () => {
  const m = await createManagementHarness();
  try {
    const created = await m.call("POST", "/pairing", { label: "  My phone  " });
    assert.equal(created.status, 200);
    const pairing = created.body.pairing;
    assert.match(pairing.id, /^agp_[A-Za-z0-9_-]+$/u);
    assert.match(pairing.code, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){4}$/u);
    assert.equal(pairing.label, "My phone");
    assert.equal(pairing.expiresIn, 300);
    assert.deepEqual(pairing.scopes, ["owner"]);
    assert.deepEqual(pairing.createdBy, {
      kind: "owner",
      auth: "dsh-owner-session",
      principal: "owner",
    });
    const qr = new URL(pairing.qrPayload);
    assert.equal(qr.searchParams.get("code"), pairing.code);
    assert.equal(qr.searchParams.get("gateway"), `http://127.0.0.1:${m.h.gateway.port}`);

    const listed = await m.call("GET", "/pairing");
    assert.equal(listed.status, 200);
    assert.equal(listed.body.pairingCodes.length, 1);
    assert.equal(listed.body.pairingCodes[0].status, "active");
    assert.equal(listed.text.includes(pairing.code), false);
    assert.equal(listed.text.includes(pairing.code.replaceAll("-", "")), false);
    assert.equal(listed.text.includes("qrPayload"), false);
    assert.equal(listed.text.includes("codeHash"), false);

    const state = readFileSync(m.h.config.state.path, "utf8");
    assert.equal(state.includes(pairing.code), false);
    assert.match(state, /"codeHash"/u);

    const audit = JSON.stringify(await auditEntries(m.h));
    assert.match(audit, /"event":"pairing\.create"/u);
    assert.match(audit, /"event":"pairing\.list"/u);
    assert.match(audit, /"auth":"dsh-owner-session"/u);
    assert.equal(audit.includes(pairing.code), false);
  } finally {
    await m.close();
  }
});

test("management routes refuse a non-owner principal and never create state", async () => {
  const m = await createManagementHarness();
  try {
    m.setPeer({ principal: { kind: "device" } });
    const created = await m.call("POST", "/pairing", { label: "x" });
    assert.equal(created.status, 403);
    assert.equal(created.body.error.code, "FORBIDDEN");
    const listed = await m.call("GET", "/pairing");
    assert.equal(listed.status, 403);
    const sessions = await m.call("GET", "/sessions");
    assert.equal(sessions.status, 403);
    const audit = JSON.stringify(await auditEntries(m.h));
    assert.match(audit, /"event":"management\.denied"/u);
    assert.match(audit, /"reason":"gateway\/owner-required"/u);
  } finally {
    await m.close();
  }
});

test("management create rejects scopes, oversized labels and form posts", async () => {
  const m = await createManagementHarness();
  try {
    const scopes = await m.call("POST", "/pairing", { label: "x", scopes: ["owner"] });
    assert.equal(scopes.status, 400);
    assert.equal(scopes.body.error.code, "gateway/bad-request");

    const tooLong = await m.call("POST", "/pairing", { label: "x".repeat(65) });
    assert.equal(tooLong.status, 400);

    const form = await m.call("POST", "/pairing", "label=x", {
      "content-type": "application/x-www-form-urlencoded",
    });
    assert.equal(form.status, 415);

    const missing = await m.call("POST", "/pairing/revoke", {});
    assert.equal(missing.status, 400);
  } finally {
    await m.close();
  }
});

test("owner can revoke a pairing code and a paired client session", async () => {
  const m = await createManagementHarness();
  try {
    const created = await m.call("POST", "/pairing", {});
    const pairingId = created.body.pairing.id;
    const revoked = await m.call("POST", "/pairing/revoke", { id: pairingId });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.revoked, true);
    const listed = await m.call("GET", "/pairing");
    assert.equal(
      listed.body.pairingCodes.some((entry) => entry.id === pairingId),
      false,
      "a revoked pairing code is deleted, not retained",
    );

    const owner = await login(m.h.gateway.port);
    assert.equal(owner.response.status, 200);
    const sessions = await m.call("GET", "/sessions");
    assert.equal(sessions.status, 200);
    const session = sessions.body.sessions.find((entry) => entry.status === "active");
    assert.ok(session, "the owner login should create an active session");
    const sessionRevoked = await m.call("POST", "/sessions/revoke", { id: session.id });
    assert.equal(sessionRevoked.status, 200);
    assert.equal(sessionRevoked.body.revoked, true);
    assert.equal(sessionRevoked.body.all, false);
    const after = await m.call("GET", "/sessions");
    assert.equal(after.body.sessions.some((entry) => entry.id === session.id), false);
    assert.equal(after.text.includes("accessToken"), false);
    assert.equal(after.text.includes("refreshToken"), false);
  } finally {
    await m.close();
  }
});

test("owner can revoke all paired client sessions", async () => {
  const m = await createManagementHarness();
  try {
    await login(m.h.gateway.port);
    await login(m.h.gateway.port);
    const all = await m.call("POST", "/sessions/revoke", { all: true });
    assert.equal(all.status, 200);
    assert.equal(all.body.all, true);
    const listed = await m.call("GET", "/sessions");
    assert.equal(listed.body.sessions.length, 0);
    const audit = JSON.stringify(await auditEntries(m.h));
    assert.match(audit, /"event":"session\.revoke"/u);
    assert.match(audit, /"reason":"all"/u);
  } finally {
    await m.close();
  }
});

test("management status exposes defaults and routes reject unknown methods", async () => {
  const m = await createManagementHarness();
  try {
    const status = await m.call("GET", "/status");
    assert.equal(status.status, 200);
    assert.equal(status.body.gateway.pairing.ttlSeconds, 300);
    assert.deepEqual(status.body.gateway.pairing.defaultScopes, ["owner"]);
    assert.equal(
      status.body.gateway.pairing.gatewayUrl,
      `http://127.0.0.1:${m.h.gateway.port}`,
    );

    const method = await m.call("DELETE", "/pairing");
    assert.equal(method.status, 405);
    const unknown = await m.call("GET", "/nope");
    assert.equal(unknown.status, 404);
    const missingSession = await m.call("POST", "/sessions/revoke", { id: "ags_missing" });
    assert.equal(missingSession.status, 404);
  } finally {
    await m.close();
  }
});

test("configured pairing.gatewayUrl wins for the Web UI QR payload", async () => {
  const m = await createManagementHarness({
    pairing: { gatewayUrl: "https://gateway.example.com" },
  });
  try {
    const created = await m.call("POST", "/pairing", {});
    assert.equal(created.status, 200);
    const qr = new URL(created.body.pairing.qrPayload);
    assert.equal(qr.searchParams.get("gateway"), "https://gateway.example.com");
  } finally {
    await m.close();
  }
});

test("wildcard bind falls back to the first allowed Gateway host for the QR payload", async () => {
  const m = await createManagementHarness({
    bind: { host: "0.0.0.0", port: 0 },
    allowedHosts: ["gateway.example:3090"],
  });
  try {
    const created = await m.call("POST", "/pairing", {});
    assert.equal(created.status, 200);
    const qr = new URL(created.body.pairing.qrPayload);
    assert.equal(qr.searchParams.get("gateway"), "http://gateway.example:3090");
  } finally {
    await m.close();
  }
});
