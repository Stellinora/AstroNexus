import assert from "node:assert/strict";
import { test } from "node:test";

import { SINGLE_CONVERSATION } from "@astronexus/dsh-domain/credentials/temporary-api-key.ts";

import {
  TEMPORARY_API_KEY_ISSUE_REQUEST,
  hasUsableProviderKey,
  planTemporaryApiKey,
} from "../src/temporary-key/decision.ts";

const providerConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: "OPENCODE_API_KEY",
      models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen3-coder" }],
    },
  },
};

const baseInput = {
  sessionId: "session-1",
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  providerConfig,
  hasUsableKey: false,
};

test("conversation start with no usable key and an allowed model issues a structured request", () => {
  const plan = planTemporaryApiKey(baseInput);
  assert.equal(plan.issue, true);
  assert.ok(plan.issue && plan.request);
  assert.deepEqual(plan.request, {
    kind: TEMPORARY_API_KEY_ISSUE_REQUEST,
    sessionId: "session-1",
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    ttl: SINGLE_CONVERSATION,
    reason: "no-usable-key",
  });
});

test("conversation start with no usable key but a model outside the whitelist is refused", () => {
  const plan = planTemporaryApiKey({ ...baseInput, model: "not-a-cloud-model" });
  assert.deepEqual(plan, { issue: false, reason: "model-not-allowed" });
});

test("a conversation that already has a usable key never gets a temporary key", () => {
  const plan = planTemporaryApiKey({ ...baseInput, hasUsableKey: true });
  assert.deepEqual(plan, { issue: false, reason: "already-has-usable-key" });
});

test("an empty whitelist refuses issuance even for the default model", () => {
  const emptyConfig = { providers: { "opencode-go": { apiKeyEnv: "OPENCODE_API_KEY" } } };
  const plan = planTemporaryApiKey({ ...baseInput, providerConfig: emptyConfig });
  assert.deepEqual(plan, { issue: false, reason: "whitelist-empty" });
});

test("usable provider key detection fails closed when config or environment is missing", () => {
  assert.equal(hasUsableProviderKey("opencode-go", providerConfig, { OPENCODE_API_KEY: "sk-test" }), true);
  assert.equal(hasUsableProviderKey("opencode-go", providerConfig, {}), false);
  assert.equal(hasUsableProviderKey("opencode-go", providerConfig, { OPENCODE_API_KEY: "   " }), false);
  assert.equal(hasUsableProviderKey("unknown-provider", providerConfig, { OPENCODE_API_KEY: "sk-test" }), false);
  assert.equal(hasUsableProviderKey("opencode-go", {}, { OPENCODE_API_KEY: "sk-test" }), false);
  assert.equal(hasUsableProviderKey(undefined, providerConfig, { OPENCODE_API_KEY: "sk-test" }), false);
});
