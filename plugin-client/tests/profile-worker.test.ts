import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const profileRoot = new URL("../profile-worker/", import.meta.url);
const workerBundleRoot = new URL("../worker-bundle/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", profileRoot), "utf8")) as {
  dsh?: { profile?: { bundles?: string[] } };
};
const patch = readFileSync(new URL("cordis.patch.yml", profileRoot), "utf8");
const workerBundlePatch = readFileSync(new URL("cordis.patch.yml", workerBundleRoot), "utf8");

/**
 * The worker profile is the executor's identity (ADR 0007, docs/20 §十四). These assertions are
 * cheap, and they are the only thing standing between "an executor" and "a second AstroNexus".
 */
test("the worker profile composes only the harness, the worker bundle and the device permission bridge", () => {
  assert.deepEqual(manifest.dsh?.profile?.bundles, [
    "@deepseek-ai/dsh-base",
    "@deepseek-ai/dsh-headless",
    "@astronexus/dsh-worker-bundle",
  ]);
  assert.doesNotMatch(patch, /- id:/, "the worker profile patch is the empty user layer");
  // A comment may name the cloud bundle/plugins (it explains why they are absent). The only
  // AstroNexus plugin row an executor may compose is the device-side permission bridge client.
  assert.deepEqual(
    [...workerBundlePatch.matchAll(/name:\s*'(@astronexus\/[^']+)'/g)].map((match) => match[1]),
    ["@astronexus/dsh-plugin-device-permission"],
    "an executor must not load the memory/reflect/orchestrate or cloud bundle plugins",
  );
});

test("the worker profile states its own role and drops the harness identity line", () => {
  assert.match(workerBundlePatch, /includeHarnessIdentity: false/);
  assert.match(workerBundlePatch, /execution worker/);
  assert.equal(/You are AstroNexus/.test(workerBundlePatch), false, "the executor is not the assistant");
});

test("the worker profile cannot delegate and cannot ask a human", () => {
  // Delegation belongs to the cloud; a worker that spawns subagents doubles cost and hides work.
  // 0.3 base 新挂载 agent-team / tool-agent-team，一并禁用。Worker 只用 base+headless+worker bundle，
  // 没有 web preset，因此不会挂载 tool-ask-user。
  for (const row of [
    "tool-subagent",
    "tool-subagent-fork",
    "tool-subagent-control",
    "agent-team",
    "tool-agent-team",
    "workflow-ptc",
    "tool-workflow",
  ]) {
    const pattern = new RegExp(`- id: ${row}\\n\\s+disabled: true`);
    assert.match(workerBundlePatch, pattern, `${row} must be disabled`);
  }
  // No memory upload from the executor either.
  assert.match(workerBundlePatch, /- id: session-log-deepseek\n\s+disabled: true/);
});
