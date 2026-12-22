import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

import {
  SINGLE_CONVERSATION,
  collectCloudModelWhitelist,
  decideTemporaryApiKey,
  isCloudModelAllowed,
} from "@astronexus/dsh-domain/credentials/temporary-api-key.ts";

const cloudProviderConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: "OPENCODE_API_KEY",
      models: [
        { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
        { id: "qwen3-coder" },
      ],
    },
    "fake-anthropic": {
      models: ["fake-model"],
    },
  },
};

test("whitelist collects model ids from all cloud providers", () => {
  const whitelist = collectCloudModelWhitelist(cloudProviderConfig);
  assert.deepEqual([...whitelist].sort(), ["deepseek-v4.1-flash", "fake-model", "qwen3-coder"]);
});

test("model whitelist accepts known ids and rejects unknown or blank ids", () => {
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", cloudProviderConfig), true);
  assert.equal(isCloudModelAllowed(" fake-model ", cloudProviderConfig), true);
  assert.equal(isCloudModelAllowed("not-configured", cloudProviderConfig), false);
  assert.equal(isCloudModelAllowed("", cloudProviderConfig), false);
  assert.equal(isCloudModelAllowed(undefined, cloudProviderConfig), false);
});

test("missing or malformed cloud provider config fails closed", () => {
  const noModels = { providers: { "opencode-go": { apiKeyEnv: "OPENCODE_API_KEY" } } };
  assert.equal(collectCloudModelWhitelist(noModels).size, 0);
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", noModels), false);
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", undefined), false);
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", {}), false);
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", { providers: "broken" }), false);
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", null), false);
});

test("temporary key is issued only when the conversation has no usable key", () => {
  assert.deepEqual(decideTemporaryApiKey(false), {
    issue: true,
    ttl: SINGLE_CONVERSATION,
  });
  assert.equal(SINGLE_CONVERSATION, "SINGLE_CONVERSATION");
  assert.deepEqual(decideTemporaryApiKey(true), {
    issue: false,
    ttl: SINGLE_CONVERSATION,
  });
});

test("cloud bundle configuration yields the real non-empty model whitelist", () => {
  const patch = readFileSync(
    new URL("../../../../plugin-cloud/bundle/cordis.patch.yml", import.meta.url),
    "utf8",
  );
  const rows = parse(patch) as Array<{ id?: string; config?: unknown }>;
  const piAi = rows.find((row) => row.id === "llm-pi-ai");
  assert.ok(piAi, "cloud bundle must configure llm-pi-ai");
  const whitelist = collectCloudModelWhitelist(piAi.config);
  assert.ok(whitelist.size > 0, "whitelist must be non-empty");
  assert.ok(whitelist.has("deepseek-v4.1-flash"), "default cloud model must be allowed");
  assert.equal(isCloudModelAllowed("deepseek-v4.1-flash", piAi.config), true);
  assert.equal(isCloudModelAllowed("not-a-cloud-model", piAi.config), false);
});
