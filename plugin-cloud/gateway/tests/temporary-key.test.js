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
  let now = 1_700_000_000_000;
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
    now: () => now,
    temporaryApiKey: providerConfig,
  });
  return {
    gateway,
    emit(request) {
      listeners.get("temporary-api-key/issue-request")?.(request);
    },
    emitDisposed(session) {
      listeners.get("session/disposed")?.(session);
    },
    emitRemoved(sessionId) {
      listeners.get("session/removed")?.(sessionId);
    },
    setNow(value) {
      now = value;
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

function withProviderKey(value, fn) {
  const previous = process.env.OPENCODE_API_KEY;
  if (value === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = previous;
  }
}

test("resolveForSession returns the upstream key only for a matching live temporary key", () => {
  const secret = "sk-test-upstream-secret";
  withProviderKey(secret, () => {
    const h = harness();
    try {
      h.emit(request);
      const key = h.gateway.temporaryKeys.listKeys("session-1")[0];
      assert.ok(key);
      assert.deepEqual(
        h.gateway.temporaryKeys.resolveForSession("session-1", "opencode-go", "deepseek-v4.1-flash"),
        { apiKey: secret, keyId: key.keyId, expiresAt: key.expiresAt },
      );
      assert.deepEqual(h.gateway.temporaryKeys.resolveForSession("session-1"), {
        apiKey: secret,
        keyId: key.keyId,
        expiresAt: key.expiresAt,
      });
      // A different provider or a model outside the issued whitelist is refused.
      assert.equal(
        h.gateway.temporaryKeys.resolveForSession("session-1", "other-provider"),
        undefined,
      );
      assert.equal(
        h.gateway.temporaryKeys.resolveForSession("session-1", "opencode-go", "not-a-cloud-model"),
        undefined,
      );
      assert.equal(h.gateway.temporaryKeys.resolveForSession("session-other"), undefined);

      // Neither stored metadata nor audit rows may contain the upstream secret.
      assert.equal(JSON.stringify(h.gateway.temporaryKeys.listKeys()).includes(secret), false);
      assert.equal(JSON.stringify(h.gateway.temporaryKeys.listAudit()).includes(secret), false);
    } finally {
      h.close();
    }
  });
});

test("session/removed revokes the conversation key and audits the revocation", () => {
  withProviderKey("sk-test-upstream-secret", () => {
    const h = harness();
    try {
      h.emit(request);
      assert.ok(h.gateway.temporaryKeys.resolveForSession("session-1"));
      h.emitRemoved("session-1");
      assert.equal(h.gateway.temporaryKeys.resolveForSession("session-1"), undefined);
      const keys = h.gateway.temporaryKeys.listKeys("session-1");
      assert.equal(keys.length, 1);
      assert.equal(keys[0].revokeReason, "session-removed");
      const audit = h.gateway.temporaryKeys.listAudit("session-1");
      assert.equal(audit.at(-1).event, "revoke");
      assert.equal(audit.at(-1).reason, "session-removed");
      // Another conversation's key remains usable.
      const h2 = harness();
      try {
        h2.emit(request);
        h2.emitRemoved("session-other");
        assert.ok(h2.gateway.temporaryKeys.resolveForSession("session-1"));
      } finally {
        h2.close();
      }
    } finally {
      h.close();
    }
  });
});

test("resolveForSession fails closed after expiry or a missing upstream key", () => {
  withProviderKey("sk-test-upstream-secret", () => {
    const h = harness();
    try {
      h.emit(request);
      assert.ok(h.gateway.temporaryKeys.resolveForSession("session-1"));
      h.setNow(1_700_000_000_000 + 30 * 60 * 1000 + 1);
      assert.equal(h.gateway.temporaryKeys.resolveForSession("session-1"), undefined);
    } finally {
      h.close();
    }
  });
  withProviderKey(undefined, () => {
    const h = harness();
    try {
      h.emit(request);
      assert.equal(h.gateway.temporaryKeys.resolveForSession("session-1"), undefined);
    } finally {
      h.close();
    }
  });
});

test("session/disposed revokes the conversation key and audits the revocation", () => {
  withProviderKey("sk-test-upstream-secret", () => {
    const h = harness();
    try {
      h.emit(request);
      assert.ok(h.gateway.temporaryKeys.resolveForSession("session-1"));
      h.emitDisposed({ id: "session-1" });
      assert.equal(h.gateway.temporaryKeys.resolveForSession("session-1"), undefined);
      const keys = h.gateway.temporaryKeys.listKeys("session-1");
      assert.equal(keys.length, 1);
      assert.equal(keys[0].revokedAt, 1_700_000_000_000);
      assert.equal(keys[0].revokeReason, "session-disposed");
      const audit = h.gateway.temporaryKeys.listAudit("session-1");
      assert.deepEqual(
        audit.map((row) => row.event),
        ["issue", "revoke"],
      );
      assert.equal(audit[1].keyId, keys[0].keyId);
      assert.equal(audit[1].reason, "session-disposed");
      // An unrelated session disposal must not revoke this conversation's key.
      const h2 = harness();
      try {
        h2.emit(request);
        h2.emitDisposed({ id: "session-other" });
        assert.ok(h2.gateway.temporaryKeys.resolveForSession("session-1"));
      } finally {
        h2.close();
      }
    } finally {
      h.close();
    }
  });
});
