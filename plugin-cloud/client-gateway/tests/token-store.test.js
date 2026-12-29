import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { TokenError, TokenStore } from "../lib/auth.js";

function store(statePath, overrides = {}) {
  return new TokenStore({
    signingSecret: "token-signing-secret-0123456789abcdef",
    accessTtlSeconds: 60,
    refreshTtlSeconds: 3600,
    statePath,
    ...overrides,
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

test("pairing codes are stored only as a hash and stay single-use across reloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath, { pairingTtlSeconds: 300 });
    const created = first.createPairingCode({
      creator: { kind: "owner", auth: "bearer", principal: "owner" },
    });
    assert.equal(created.record.status, "active");
    assert.equal(created.record.createdBy.principal, "owner");
    const state = readFileSync(statePath, "utf8");
    assert.equal(state.includes(created.code), false);
    assert.equal(state.includes(created.code.replaceAll("-", "")), false);
    assert.match(state, /"codeHash"/u);

    const reloaded = store(statePath, { pairingTtlSeconds: 300 });
    const consumed = reloaded.consumePairingCode(created.code);
    assert.equal(consumed.ok, true);
    assert.equal(consumed.record.status, "used");
    assert.equal(reloaded.consumePairingCode(created.code).ok, false);
    const afterReload = store(statePath, { pairingTtlSeconds: 300 });
    const reused = afterReload.consumePairingCode(created.code);
    assert.equal(reused.ok, false);
    assert.equal(reused.status, "used");
    assert.equal(afterReload.listPairingCodes()[0].usedAt !== null, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("expired and revoked pairing codes are rejected by the token store", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    let current = 1_000_000;
    const first = store(statePath, { pairingTtlSeconds: 60, now: () => current });
    const expiring = first.createPairingCode();
    const revocable = first.createPairingCode();
    const revoked = first.revokePairingCode(revocable.record.id);
    assert.equal(revoked.revoked, true);
    assert.equal(first.consumePairingCode(revocable.code).ok, false);
    current += 61_000;
    const expired = first.consumePairingCode(expiring.code);
    assert.equal(expired.ok, false);
    assert.equal(expired.status, "expired");
    assert.equal(first.revokePairingCode("agp_missing"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("revoking one session invalidates its access and refresh tokens across reloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath);
    const pair = first.issuePair({ creator: { kind: "owner", auth: "owner-secret" } });
    assert.match(pair.payload.sid, /^ags_/u);
    assert.equal(first.listSessions().length, 1);
    assert.equal(first.revokeSession(pair.payload.sid), true);
    assert.throws(
      () => first.verifyAccess(pair.accessToken),
      (error) => error instanceof TokenError && error.code === "gateway/token-revoked",
    );
    assert.throws(
      () => first.consumeRefresh(pair.refreshToken),
      (error) => error instanceof TokenError && error.code === "gateway/invalid-refresh-token",
    );
    const reloaded = store(statePath);
    assert.throws(
      () => reloaded.verifyAccess(pair.accessToken),
      (error) => error instanceof TokenError && error.code === "gateway/token-revoked",
    );
    assert.throws(
      () => reloaded.consumeRefresh(pair.refreshToken),
      (error) => error instanceof TokenError && error.code === "gateway/invalid-refresh-token",
    );
    assert.equal(reloaded.getSession(pair.payload.sid).status, "revoked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh rotation keeps the same session id", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-token-store-"));
  try {
    const statePath = join(dir, "state.json");
    const first = store(statePath);
    const pair = first.issuePair();
    const record = first.consumeRefresh(pair.refreshToken);
    const rotated = first.issuePair({ sessionId: record.sessionId });
    assert.equal(rotated.payload.sid, pair.payload.sid);
    assert.equal(first.listSessions().length, 1);
    assert.equal(first.verifyAccess(rotated.accessToken).sid, pair.payload.sid);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
