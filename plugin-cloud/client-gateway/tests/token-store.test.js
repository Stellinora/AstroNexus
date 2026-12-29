import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenError, TokenStore } from "../lib/auth.js";

function store(statePath) {
  return new TokenStore({
    signingSecret: "token-signing-secret-0123456789abcdef",
    accessTtlSeconds: 60,
    refreshTtlSeconds: 3600,
    statePath,
  });
}

test("access revocation survives a TokenStore reload", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath);
    const pair = first.issuePair();
    assert.equal(first.verifyAccess(pair.accessToken).sub, "owner");
    first.revokeAccess(pair.payload);
    assert.throws(() => first.verifyAccess(pair.accessToken), (error) => error instanceof TokenError && error.code === "gateway/token-revoked");
    const reloaded = store(statePath);
    assert.throws(() => reloaded.verifyAccess(pair.accessToken), (error) => error.code === "gateway/token-revoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("revokeAll invalidates access tokens across reloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath);
    const pair = first.issuePair();
    first.revokeAll();
    assert.throws(() => first.verifyAccess(pair.accessToken), (error) => error.code === "gateway/token-revoked");
    const reloaded = store(statePath);
    assert.throws(() => reloaded.verifyAccess(pair.accessToken), (error) => error.code === "gateway/token-revoked");
    const next = reloaded.issuePair();
    assert.equal(reloaded.verifyAccess(next.accessToken).sub, "owner");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotating the signing secret discards every refresh token", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath);
    const pair = first.issuePair();
    const rotated = new TokenStore({
      signingSecret: "a-different-token-signing-secret-0123456789",
      accessTtlSeconds: 60,
      refreshTtlSeconds: 3600,
      statePath,
    });
    assert.throws(
      () => rotated.consumeRefresh(pair.refreshToken),
      (error) => error instanceof TokenError && error.code === "gateway/invalid-refresh-token",
    );
    assert.equal(rotated.verifyAccess(rotated.issuePair().accessToken).sub, "owner");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
