import assert from "node:assert/strict";
import { test } from "node:test";

import { apply } from "../lib/index.js";

const providerConfig = {
  temporaryApiKey: {
    providers: {
      "opencode-go": {
        apiKeyEnv: "OPENCODE_API_KEY",
        models: [{ id: "deepseek-v4.1-flash" }, { id: "qwen3.7-plus" }],
      },
      alternative: {
        apiKeyEnv: "ALT_API_KEY",
        models: [{ id: "alt-model" }],
      },
    },
  },
};

function createContext({ catalog = { "opencode-go": ["deepseek-v4.1-flash", "qwen3.7-plus"], alternative: ["alt-model"] } } = {}) {
  const defs = new Map();
  let saveSelectionCalls = 0;
  const ctx = {
    defs,
    saveSelectionCalls: () => saveSelectionCalls,
    tools: {
      register(definition) {
        defs.set(definition.name, definition);
        return () => defs.delete(definition.name);
      },
    },
    llm: {
      resolved: [],
      async isModelInCatalog(provider, model) {
        return (catalog[provider] ?? []).includes(model);
      },
      async resolveCallConfig(config) {
        this.resolved.push(config);
        return config;
      },
    },
    agentDefaultModel: {
      async saveSelection() {
        saveSelectionCalls += 1;
      },
    },
    effect(fn) {
      fn();
    },
  };
  return ctx;
}

function createAgent() {
  return {
    model: {
      selected: undefined,
      select(selection) {
        this.selected = selection;
      },
      current() {
        return this.selected;
      },
    },
  };
}

test("bundle registers model_list and model_select tools", () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  assert.deepEqual([...ctx.defs.keys()].sort(), ["model_list", "model_select"]);
});

test("model_list returns whitelisted provider/model pairs and filters by provider", async () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  const list = ctx.defs.get("model_list");

  const all = await list.execute({}, {});
  assert.deepEqual(
    all.items.map((item) => `${item.provider}/${item.model}`).sort(),
    ["alternative/alt-model", "opencode-go/deepseek-v4.1-flash", "opencode-go/qwen3.7-plus"],
  );

  const filtered = await list.execute({ provider: "opencode-go" }, {});
  assert.deepEqual(filtered.items, [
    { provider: "opencode-go", model: "deepseek-v4.1-flash" },
    { provider: "opencode-go", model: "qwen3.7-plus" },
  ]);
});

test("model_select switches only the current conversation model", async () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");
  const agent = createAgent();

  const result = await select.execute({ model: "qwen3.7-plus" }, { agent });

  assert.deepEqual(result.selected, { provider: "opencode-go", model: "qwen3.7-plus" });
  assert.deepEqual(result.current, { provider: "opencode-go", model: "qwen3.7-plus" });
  assert.deepEqual(agent.model.selected, { provider: "opencode-go", model: "qwen3.7-plus" });
  assert.deepEqual(ctx.llm.resolved, [{ provider: "opencode-go", model: "qwen3.7-plus" }]);
  assert.equal(ctx.saveSelectionCalls(), 0, "must not write the global default model");
});

test("model_select accepts an explicit provider", async () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");
  const agent = createAgent();

  const result = await select.execute({ provider: "alternative", model: "alt-model" }, { agent });
  assert.deepEqual(result.current, { provider: "alternative", model: "alt-model" });
  assert.deepEqual(agent.model.selected, { provider: "alternative", model: "alt-model" });
});

test("model_select rejects a model outside the whitelist without switching", async () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");
  const agent = createAgent();

  await assert.rejects(
    () => select.execute({ model: "not-allowed" }, { agent }),
    /not in the cloud model whitelist.*model_list/s,
  );
  assert.equal(agent.model.selected, undefined);
  assert.equal(ctx.llm.resolved.length, 0);
});

test("model_select rejects a whitelisted model missing from the provider catalog", async () => {
  const ctx = createContext({ catalog: { "opencode-go": ["deepseek-v4.1-flash"] } });
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");
  const agent = createAgent();

  await assert.rejects(
    () => select.execute({ model: "qwen3.7-plus" }, { agent }),
    /not advertised by the provider catalog/,
  );
  assert.equal(agent.model.selected, undefined);
  assert.equal(ctx.llm.resolved.length, 0);
});

test("model_select rejects an unknown provider and missing agent", async () => {
  const ctx = createContext();
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");

  await assert.rejects(
    () => select.execute({ provider: "missing", model: "deepseek-v4.1-flash" }, { agent: createAgent() }),
    /provider "missing" is not configured/,
  );
  await assert.rejects(
    () => select.execute({ model: "deepseek-v4.1-flash" }, {}),
    /no active conversation agent/,
  );
});

test("failed resolveCallConfig does not switch the conversation model", async () => {
  const ctx = createContext();
  ctx.llm.resolveCallConfig = async () => {
    throw new Error("model capability rejected");
  };
  apply(ctx, providerConfig);
  const select = ctx.defs.get("model_select");
  const agent = createAgent();

  await assert.rejects(
    () => select.execute({ model: "deepseek-v4.1-flash" }, { agent }),
    /model capability rejected/,
  );
  assert.equal(agent.model.selected, undefined);
});
