import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  DEFAULT_TEMPORARY_API_KEY_TTL_MS,
  TEMPORARY_API_KEY_POLICY_VERSION,
  SqliteTemporaryApiKeyStore,
} from "../credentials/temporary-api-key-store.ts";

const providerConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: "OPENCODE_API_KEY",
      models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen3-coder" }],
    },
  },
};

function storeAt(now: number) {
  return new SqliteTemporaryApiKeyStore(":memory:", {
    now: () => now,
    providerConfig,
  });
}

const baseInput = {
  conversationId: "session-1",
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  actor: "owner-1",
  actorRole: "owner",
  deviceId: "device-1",
  scenario: "user" as const,
  reason: "NO_LOCAL_KEY",
};

test("issues a single-conversation credential bound to the conversation and model", () => {
  const now = 1_700_000_000_000;
  const store = storeAt(now);
  try {
    const result = store.issue(baseInput);
    assert.equal(result.issued, true);
    assert.ok(result.key && result.token);
    assert.match(result.token, /^tpk_/);
    assert.equal(result.key.keyId.startsWith("tpk_"), true);
    assert.equal(result.key.conversationId, "session-1");
    assert.equal(result.key.provider, "opencode-go");
    assert.equal(result.key.model, "deepseek-v4.1-flash");
    assert.deepEqual(result.key.allowedModels, ["deepseek-v4.1-flash", "qwen3-coder"]);
    assert.equal(result.key.scenario, "user");
    assert.equal(result.key.issuedAt, now);
    assert.equal(result.key.expiresAt, now + DEFAULT_TEMPORARY_API_KEY_TTL_MS);
    assert.equal(result.key.absoluteExpiresAt, result.key.expiresAt);
    assert.equal(result.key.ttlMs, DEFAULT_TEMPORARY_API_KEY_TTL_MS);

    // Safe metadata view exists and never exposes the raw token.
    const stored = store.getKey(result.key.keyId);
    assert.ok(stored);
    assert.equal(JSON.stringify(stored).includes(result.token), false);
    assert.deepEqual(store.listKeys("session-1"), [stored]);
  } finally {
    store.close();
  }
});

test("refuses a model outside the configured cloud whitelist and audits the denial", () => {
  const now = 1_700_000_000_000;
  const store = storeAt(now);
  try {
    const result = store.issue({ ...baseInput, model: "not-a-cloud-model" });
    assert.equal(result.issued, false);
    assert.equal(result.reason, "model-not-allowed");
    assert.equal(result.token, undefined);
    assert.equal(store.listKeys().length, 0);

    const audit = store.listAudit("session-1");
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.event, "deny");
    assert.equal(audit[0]!.decision, "deny");
    assert.equal(audit[0]!.errorCode, "model-not-allowed");
    assert.equal(audit[0]!.model, "not-a-cloud-model");
  } finally {
    store.close();
  }
});

test("an empty whitelist fails closed", () => {
  const store = new SqliteTemporaryApiKeyStore(":memory:", {});
  try {
    const result = store.issue(baseInput);
    assert.equal(result.issued, false);
    assert.equal(result.reason, "whitelist-empty");
    assert.equal(store.listKeys().length, 0);
  } finally {
    store.close();
  }
});

test("a conversation that already has a live key is not issued a second one", () => {
  const now = 1_700_000_000_000;
  const store = storeAt(now);
  try {
    const first = store.issue(baseInput);
    assert.equal(first.issued, true);
    const second = store.issue({ ...baseInput, model: "qwen3-coder" });
    assert.equal(second.issued, false);
    assert.equal(second.reason, "already-issued");
    assert.equal(second.token, undefined);
    assert.equal(store.listKeys("session-1").length, 1);

    const audit = store.listAudit("session-1");
    assert.deepEqual(
      audit.map((row) => [row.event, row.decision, row.errorCode]),
      [
        ["issue", "allow", null],
        ["deny", "deny", "already-issued"],
      ],
    );
  } finally {
    store.close();
  }
});

test("audit records who/when/why/model/scope and never stores the raw token", () => {
  const now = 1_700_000_000_000;
  const store = storeAt(now);
  try {
    const result = store.issue(baseInput);
    assert.equal(result.issued, true);
    assert.ok(result.token);
    const audit = store.listAudit("session-1");
    assert.equal(audit.length, 1);
    const row = audit[0]!;
    assert.equal(row.id, result.auditId);
    assert.equal(row.event, "issue");
    assert.equal(row.decision, "allow");
    assert.equal(row.actor, "owner-1");
    assert.equal(row.actorRole, "owner");
    assert.equal(row.deviceId, "device-1");
    assert.equal(row.scenario, "user");
    assert.equal(row.reason, "NO_LOCAL_KEY");
    assert.equal(row.provider, "opencode-go");
    assert.equal(row.model, "deepseek-v4.1-flash");
    assert.deepEqual(row.allowedModels, ["deepseek-v4.1-flash", "qwen3-coder"]);
    assert.equal(row.conversationId, "session-1");
    assert.equal(row.keyId, result.key?.keyId);
    assert.equal(row.at, now);
    assert.equal(row.issuedAt, now);
    assert.equal(row.expiresAt, now + DEFAULT_TEMPORARY_API_KEY_TTL_MS);
    assert.equal(row.ttlMs, DEFAULT_TEMPORARY_API_KEY_TTL_MS);
    assert.equal(row.policyVersion, TEMPORARY_API_KEY_POLICY_VERSION);
    assert.equal(JSON.stringify(row).includes(result.token), false);
  } finally {
    store.close();
  }
});

test("the audit table is append-only at the database boundary", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-temporary-key-"));
  const dbPath = join(dir, "memory.db");
  const store = new SqliteTemporaryApiKeyStore(dbPath, {
    now: () => 1_700_000_000_000,
    providerConfig,
  });
  try {
    assert.equal(store.issue(baseInput).issued, true);
    const raw = new DatabaseSync(dbPath);
    try {
      assert.throws(() => raw.exec("UPDATE temporary_api_key_audit SET actor = 'mallory'"));
      assert.throws(() => raw.exec("DELETE FROM temporary_api_key_audit"));
      assert.equal(store.listAudit().length, 1);
    } finally {
      raw.close();
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
