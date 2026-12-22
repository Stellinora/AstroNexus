import assert from "node:assert/strict";
import { test } from "node:test";

import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";

const providerConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: "OPENCODE_API_KEY",
      models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen3-coder" }],
    },
  },
};

function harness() {
  const listeners = new Map();
  const disposers = [];
  let gateway;
  const ctx = {
    on(name, listener) {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    provide(name, service) {
      if (name === "astronexusGateway") gateway = service;
      return () => {};
    },
  };
  applyGateway(ctx, {
    dbPath: ":memory:",
    now: () => 1_700_000_000_000,
    temporaryApiKey: providerConfig,
  });
  return {
    gateway,
    emit(request) {
      listeners.get("temporary-api-key/issue-request")?.(request);
    },
    close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // keep closing the remaining effects
        }
      }
    },
  };
}

const request = {
  kind: "temporary-api-key/issue-request",
  sessionId: "session-1",
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  ttl: "SINGLE_CONVERSATION",
  reason: "no-usable-key",
};

test("gateway consumes issue-request and issues one conversation-scoped credential with audit", () => {
  const h = harness();
  try {
    h.emit(request);
    const keys = h.gateway.temporaryKeys.listKeys("session-1");
    assert.equal(keys.length, 1);
    assert.equal(keys[0].keyId.startsWith("tpk_"), true);
    assert.equal(keys[0].conversationId, "session-1");
    assert.equal(keys[0].provider, "opencode-go");
    assert.equal(keys[0].model, "deepseek-v4.1-flash");
    assert.equal(keys[0].expiresAt - keys[0].issuedAt, 30 * 60 * 1000);

    const audit = h.gateway.temporaryKeys.listAudit("session-1");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, "issue");
    assert.equal(audit[0].actor, "astronexus-runtime");
    assert.equal(audit[0].reason, "NO_LOCAL_KEY");
    assert.equal(audit[0].model, "deepseek-v4.1-flash");
    assert.equal(audit[0].conversationId, "session-1");
    assert.equal(audit[0].keyId, keys[0].keyId);
  } finally {
    h.close();
  }
});

test("gateway refuses an out-of-whitelist model and records a deny audit", () => {
  const h = harness();
  try {
    h.emit({ ...request, model: "not-a-cloud-model" });
    assert.equal(h.gateway.temporaryKeys.listKeys("session-1").length, 0);
    const audit = h.gateway.temporaryKeys.listAudit("session-1");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event, "deny");
    assert.equal(audit[0].errorCode, "model-not-allowed");
  } finally {
    h.close();
  }
});

test("gateway does not issue twice for a conversation that already has a live key", () => {
  const h = harness();
  try {
    h.emit(request);
    h.emit(request);
    assert.equal(h.gateway.temporaryKeys.listKeys("session-1").length, 1);
    const audit = h.gateway.temporaryKeys.listAudit("session-1");
    assert.deepEqual(
      audit.map((row) => [row.event, row.errorCode]),
      [
        ["issue", null],
        ["deny", "already-issued"],
      ],
    );
  } finally {
    h.close();
  }
});

test("gateway ignores unrelated requests", () => {
  const h = harness();
  try {
    h.emit({ ...request, kind: "something-else" });
    h.emit(null);
    assert.equal(h.gateway.temporaryKeys.listKeys().length, 0);
    assert.equal(h.gateway.temporaryKeys.listAudit().length, 0);
  } finally {
    h.close();
  }
});
