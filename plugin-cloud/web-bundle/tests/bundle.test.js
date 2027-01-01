import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = new URL("../../../", import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(join(ROOT, "plugin-cloud/web-bundle/package.json"), "utf8"));
const patch = readFileSync(join(ROOT, "plugin-cloud/web-bundle/cordis.patch.yml"), "utf8");
const userPatch = readFileSync(join(ROOT, "core/profiles/astronexus-web/cordis.patch.yml"), "utf8");
const profile = JSON.parse(readFileSync(join(ROOT, "core/profiles/astronexus-web/package.json"), "utf8"));

test("web bundle declares a DSH bundle patch and the web profile selects it", () => {
  assert.equal(manifest.name, "@astronexus/dsh-web-bundle");
  assert.equal(manifest.dsh?.bundle?.patch, "./cordis.patch.yml");
  assert.ok(profile.dsh.profile.bundles.includes("@astronexus/dsh-web-bundle"));
});

test("web bundle owns the Web-only preset and plugin rows while the profile patch is the user layer", () => {
  assert.match(patch, /- id: preset-standard/);
  assert.match(patch, /- id: preset-chat/);
  assert.match(patch, /- id: session-log-deepseek\n\s+disabled: true/);
  assert.match(patch, /- id: ui-permission\n\s+disabled: true/);
  assert.match(patch, /- id: ui-agent-preset\n\s+disabled: true/);
  assert.match(patch, /- id: entry-customization\n\s+disabled: true/);
  assert.match(patch, /- id: astronexus-theme/);
  assert.match(patch, /- id: astronexus-ui/);
  assert.match(patch, /- id: astronexus-client-gateway/);
  assert.match(patch, /name: '@astronexus\/dsh-plugin-client-gateway'/);
  assert.doesNotMatch(patch, /- id: llm-pi-ai/, "provider rows are user/Web-UI settings, not managed Web defaults");
  assert.match(userPatch, /\n\[\]\s*$/, "the Web profile patch must remain a valid empty user sequence");
  assert.doesNotMatch(userPatch, /- id: preset-standard/, "managed rows must not be copied back into the user layer");
});
