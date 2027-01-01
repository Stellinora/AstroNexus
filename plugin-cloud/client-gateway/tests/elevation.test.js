import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenStore } from "../lib/auth.js";
import { login, request, startGatewayHarness } from "./helpers.js";

function bearer(body) {
  return { authorization: `Bearer ${body.accessToken}` };
}

test("elevation is permanently disabled even when configured", async () => {
  const h = await startGatewayHarness({ elevation: { enabled: true } });
  try {
    const owner = await login(h.gateway.port);
    assert.equal(owner.response.status, 200);

    for (const [method, path, body] of [
      ["GET", "/client/auth/elevation"],
      ["POST", "/client/auth/elevation/request", { scopes: ["terminal"], reason: "test" }],
      ["POST", "/client/auth/elevation/approve", { id: "age_missing" }],
      ["POST", "/client/auth/elevation/deny", { id: "age_missing" }],
      ["POST", "/client/auth/elevation/revoke", { id: "age_missing" }],
    ]) {
      const response = await request({
        port: h.gateway.port,
        method,
        path,
        headers: {
          ...bearer(owner.body),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 403, `${method} ${path}`);
      assert.equal(response.json().error.code, "gateway/elevation-disabled");
    }

    const me = await request({
      port: h.gateway.port,
      path: "/client/auth/me",
      headers: bearer(owner.body),
    });
    assert.equal(me.status, 200);
    assert.deepEqual(me.json().elevations, []);
  } finally {
    await h.close();
  }
});

test("legacy elevation grants are cleared on startup", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-elevation-"));
  const statePath = join(dir, "state.json");
  try {
    const options = {
      signingSecret: "token-signing-secret-0123456789abcdef",
      accessTtlSeconds: 60,
      refreshTtlSeconds: 3600,
      statePath,
    };
    const first = new TokenStore(options);
    const pair = first.issuePair();
    const now = Date.now();
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    state.elevationRequests["age_legacy"] = {
      id: "age_legacy",
      sessionId: pair.payload.sid,
      scopes: ["chat"],
      status: "pending",
      createdAt: now,
      expiresAt: now + 60_000,
      decidedAt: null,
      decidedBySessionId: null,
      approvedScopes: null,
      grantId: null,
    };
    state.elevationGrants["agg_legacy"] = {
      id: "agg_legacy",
      requestId: "age_legacy",
      sessionId: pair.payload.sid,
      scopes: ["chat"],
      createdAt: now,
      expiresAt: now + 60_000,
      approvedBySessionId: pair.payload.sid,
    };
    writeFileSync(statePath, JSON.stringify(state), "utf8");

    const second = new TokenStore(options);
    const after = JSON.parse(readFileSync(statePath, "utf8"));
    assert.deepEqual(after.elevationRequests, {});
    assert.deepEqual(after.elevationGrants, {});
    assert.deepEqual(second.elevationsForSession(pair.payload.sid), []);
    assert.deepEqual(second.accessScopes(pair.payload), ["owner"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
