import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { migrateProfilePatchText } from "../docker/profile-migrate.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const SCRIPT = join(ROOT, "infra/docker/profile-migrate.mjs");
const workerManaged = readFileSync(join(ROOT, "plugin-client/worker-bundle/cordis.patch.yml"), "utf8");
const workerUserProvider = `- id: llm-pi-ai
  config:
    providers:
      acme:
        apiKeyEnv: ACME_API_KEY
`;
const managed = `- id: preset-standard
  config:
    x: 1
- id: tool-bash
  disabled: !!js process.platform === 'win32'
- insert:
    - id: astronexus-theme
      name: '@astronexus/dsh-plugin-theme'
`;
const provider = `- id: llm-pi-ai
  config:
    providers:
      acme:
        baseURL: https://example.invalid/v1
        models:
          - id: acme-model
`;

test("legacy managed web rows are removed while a user provider row is preserved", () => {
  const result = migrateProfilePatchText({ userText: managed + provider, managedText: managed });
  assert.equal(result.changed, true);
  assert.match(result.userText, /- id: llm-pi-ai/);
  assert.match(result.userText, /baseURL: https:\/\/example\.invalid\/v1/);
  assert.doesNotMatch(result.userText, /preset-standard/);
  assert.doesNotMatch(result.userText, /astronexus-theme/);
  assert.doesNotMatch(result.userText, /tool-bash/);
  assert.equal(result.baselineText, managed);
});

test("a user-modified managed row is kept instead of being replaced by the bundle", () => {
  const user = managed.replace("x: 1", "x: 2");
  const result = migrateProfilePatchText({ userText: user + provider, managedText: managed });
  assert.match(result.userText, /preset-standard/);
  assert.match(result.userText, /x: 2/);
  assert.match(result.userText, /llm-pi-ai/);
  assert.doesNotMatch(result.userText, /astronexus-theme/);
});

test("a row matching the previous managed baseline is removed when the bundle updates", () => {
  const nextManaged = managed.replace("x: 1", "x: 2");
  const result = migrateProfilePatchText({
    userText: managed + provider,
    managedText: nextManaged,
    baselineText: managed,
  });
  assert.equal(result.changed, true);
  assert.doesNotMatch(result.userText, /preset-standard/);
  assert.match(result.userText, /llm-pi-ai/);
  assert.equal(result.baselineText, nextManaged);
});

test("managed insert rows are removed while user insert rows survive", () => {
  const user = `- insert:
    - id: astronexus-theme
      name: '@astronexus/dsh-plugin-theme'
    - id: user-plugin
      name: '@example/user'
`;
  const result = migrateProfilePatchText({ userText: user, managedText: managed });
  assert.match(result.userText, /user-plugin/);
  assert.doesNotMatch(result.userText, /astronexus-theme/);
});

test("legacy worker managed rows are removed while a user provider override survives", () => {
  const result = migrateProfilePatchText({
    userText: workerManaged + workerUserProvider,
    managedText: workerManaged,
  });
  assert.equal(result.changed, true);
  assert.match(result.userText, /ACME_API_KEY/);
  assert.doesNotMatch(result.userText, /- id: system-prompt/);
  assert.doesNotMatch(result.userText, /astronexus-device-permission/);
  assert.equal(result.baselineText, workerManaged);
});

test("a user-modified worker persona row is kept instead of being replaced by the bundle", () => {
  const modified = workerManaged.replace("You are an execution worker", "You are a custom worker");
  const result = migrateProfilePatchText({
    userText: modified + workerUserProvider,
    managedText: workerManaged,
  });
  assert.match(result.userText, /- id: system-prompt/);
  assert.match(result.userText, /You are a custom worker/);
  assert.doesNotMatch(result.userText, /astronexus-device-permission/);
});

test("the worker device-permission insert is removed while a user insert survives", () => {
  const userInsert = `- insert:
    - id: user-plugin
      name: '@example/user'
`;
  const result = migrateProfilePatchText({
    userText: workerManaged + userInsert,
    managedText: workerManaged,
  });
  assert.match(result.userText, /user-plugin/);
  assert.doesNotMatch(result.userText, /astronexus-device-permission/);
});

test("migration is idempotent once the baseline is current", () => {
  const first = migrateProfilePatchText({ userText: managed + provider, managedText: managed });
  const second = migrateProfilePatchText({
    userText: first.userText,
    managedText: managed,
    baselineText: first.baselineText,
  });
  assert.equal(second.changed, false);
  assert.equal(second.userText, first.userText);
  assert.deepEqual(second.removed, []);
});

test("the CLI writes the migrated user patch and the managed baseline atomically", () => {
  const directory = mkdtempSync(join(tmpdir(), "astronexus-profile-migrate-"));
  try {
    const userPath = join(directory, "cordis.patch.yml");
    const managedPath = join(directory, "managed.yml");
    const baselinePath = join(directory, "baseline.yml");
    writeFileSync(userPath, managed + provider);
    writeFileSync(managedPath, managed);
    const run = spawnSync(process.execPath, [SCRIPT, userPath, managedPath, baselinePath], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const migrated = readFileSync(userPath, "utf8");
    assert.match(migrated, /llm-pi-ai/);
    assert.doesNotMatch(migrated, /preset-standard/);
    assert.equal(readFileSync(baselinePath, "utf8"), managed);
    assert.equal(statSync(baselinePath).mode & 0o777, 0o600);
    assert.ok(statSync(userPath).isFile());
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
