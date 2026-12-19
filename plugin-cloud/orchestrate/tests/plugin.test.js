import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { apply, inject, name } from "@astronexus/dsh-plugin-orchestrate";

const LEGACY_TOOLS = ["agent_cancel", "agent_delegate", "agent_list", "agent_status"];

test("the retired orchestration plugin registers no tools, prompts or gateway dependency", () => {
  const calls = [];
  const ctx = {
    tools: {
      register(definition) {
        calls.push(`tool:${definition.name}`);
        return () => {};
      },
    },
    systemPrompt: {
      context(spec) {
        calls.push(`prompt:${spec.name}`);
        return () => {};
      },
    },
    effect(fn) {
      calls.push("effect");
      fn();
    },
    get(service) {
      calls.push(`get:${service}`);
      return undefined;
    },
  };
  apply(ctx, { debug: true });
  assert.deepEqual(calls, []);
  assert.equal(name, "astronexus-orchestrate");
  // A legacy deployment row can still name the plugin without pulling the gateway in.
  assert.deepEqual(inject, []);
});

test("the legacy agent_* tool surface is gone from the package, not merely hidden", () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  for (const tool of LEGACY_TOOLS) {
    assert.equal(
      new RegExp(`["'\`]${tool}["'\`]`).test(source),
      false,
      `${tool} must not exist in the retired orchestration plugin`,
    );
  }
  assert.equal(/name:\s*["']agent_/.test(source), false);
  assert.equal(/ctx\.tools\.register/.test(source), false);
});
