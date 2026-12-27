import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(ROOT, "plugin-client/worker-bundle/package.json"), "utf8"));
const patch = readFileSync(join(ROOT, "plugin-client/worker-bundle/cordis.patch.yml"), "utf8");
const userPatch = readFileSync(join(ROOT, "plugin-client/profile-worker/cordis.patch.yml"), "utf8");
const profile = JSON.parse(readFileSync(join(ROOT, "plugin-client/profile-worker/package.json"), "utf8"));

test("worker bundle declares a DSH bundle patch and the worker profile selects it", () => {
  assert.equal(manifest.name, "@astronexus/dsh-worker-bundle");
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(profile.dsh.profile.bundles.includes("@astronexus/dsh-worker-bundle"));
  assert.equal(profile.dsh.profile.bundles.includes("@astronexus/dsh-bundle"), false);
});

test("worker bundle owns the executor rows while the profile patch is the user layer", () => {
  assert.match(patch, /- id: system-prompt/);
  assert.match(patch, /includeHarnessIdentity: false/);
  assert.match(patch, /execution worker/);
  assert.equal(/You are AstroNexus/.test(patch), false, "the executor is not the assistant");
  assert.match(patch, /- id: astronexus-device-permission/);
  assert.match(patch, /- id: session-log-deepseek\n\s+disabled: true/);
  assert.match(patch, /- id: llm-deepseek\n\s+disabled: true/);
  assert.match(patch, /- id: agent-default-model/);
  assert.match(patch, /- id: llm-pi-ai/);
  assert.doesNotMatch(patch, /provider:\s*deepseek-official/);
  assert.match(userPatch, /\n\[\]\s*$/, "the worker profile patch must remain a valid empty user sequence");
  assert.doesNotMatch(userPatch, /- id:/, "managed rows must not be copied back into the user layer");
});

test("worker bundle mounts only the device permission bridge from this repo", () => {
  assert.deepEqual(
    [...patch.matchAll(/name:\s*'(@astronexus\/[^']+)'/g)].map((match) => match[1]),
    ["@astronexus/dsh-plugin-device-permission"],
    "the executor must not load the memory/reflect/orchestrate or cloud bundle plugins",
  );
});

test("worker bundle cannot delegate, cannot ask a human and drops DeepSeek integrations", () => {
  for (const row of [
    "tool-subagent",
    "tool-subagent-fork",
    "tool-subagent-control",
    "agent-team",
    "tool-agent-team",
    "workflow-ptc",
    "tool-workflow",
    "deepseek-account",
    "deepseek-auth",
    "session-telemetry-otel",
    "web-search-deepseek",
  ]) {
    assert.match(patch, new RegExp(`- id: ${row}\\n\\s+disabled: true`), `${row} must be disabled`);
  }
});
