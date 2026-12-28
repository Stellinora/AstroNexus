import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

import {
  CREDENTIAL_KEY,
  PLUGIN_NAME,
  PLUGIN_ROW_ID,
  PLUGIN_VERSION,
  ROW_CONFIG_KEY,
  STATUS_ROUTE,
  STATUS_ROUTE_RELATIVE,
} from "../lib/constants.js";

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
const exists = (relative) => existsSync(new URL(`../${relative}`, import.meta.url));

test("package manifest declares a DSH bundle and a minimal web client half", () => {
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.name, "@astronexus/dsh-client-agent");
  assert.equal(manifest.version, "0.2.0");
  assert.equal(manifest.private, true);
  assert.equal(manifest.type, "module");
  assert.equal(manifest.engines.dsh, "^0.3.0-rc.2");
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(manifest.dsh.client.platform, "web");
  assert.ok(manifest.dsh.client.inject.includes("@deepseek-ai/dsh-client-locale"));
  assert.ok(manifest.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-plugin-manager"));
  assert.equal(manifest.exports["."], "./index.js");
  assert.equal(manifest.exports["./client"], "./client.js");
  assert.equal(manifest.exports["./locale/*.json"], "./locale/*.json");
  assert.equal(manifest.exports["./icon"], "./icon.svg");
  assert.equal(typeof manifest.dependencies["@deepseek-ai/schemastery"], "string");
  assert.ok(
    Array.isArray(manifest.bundledDependencies)
      && manifest.bundledDependencies.includes("@deepseek-ai/schemastery"),
    "the plugin tarball must bundle its only runtime dependency",
  );
  for (const required of [
    "index.js",
    "client.js",
    "lib",
    "updater",
    "cordis.patch.yml",
    "locale/*.json",
    "icon.svg",
    "README.md",
  ]) {
    assert.ok(manifest.files.includes(required), `files should include ${required}`);
  }
  assert.equal(PLUGIN_NAME, manifest.name);
  assert.equal(PLUGIN_VERSION, manifest.version);
  assert.equal(CREDENTIAL_KEY, "astronexus-client-agent/device");
  assert.equal(PLUGIN_ROW_ID, "astronexus-client-agent");
  assert.equal(ROW_CONFIG_KEY, `${manifest.name}#${PLUGIN_ROW_ID}`);
});

test("bundle patch and client slot key reference the same row", () => {
  const patch = read("cordis.patch.yml");
  assert.match(patch, /-\s+id:\s+astronexus-client-agent/);
  assert.match(patch, /name:\s+'@astronexus\/dsh-client-agent'/);
  const client = read("client.js");
  assert.match(client, /id:\s+"@astronexus\/dsh-client-agent"/);
  assert.ok(client.includes(`"${ROW_CONFIG_KEY}"`));
  assert.ok(client.includes(`"${STATUS_ROUTE_RELATIVE}"`));
  assert.equal(STATUS_ROUTE, "/api/astronexus-client-agent/status");
  assert.equal(STATUS_ROUTE_RELATIVE, "api/astronexus-client-agent/status");
});

test("runtime files, locales and icon are present", () => {
  for (const file of [
    "index.js",
    "client.js",
    "cordis.patch.yml",
    "README.md",
    "icon.svg",
    "lib/config-schema.js",
    "lib/constants.js",
    "lib/approval-bridge.js",
    "lib/config-values.js",
    "lib/device-credentials.js",
    "lib/device-protocol.js",
    "lib/errors.js",
    "lib/local-agent-executor.js",
    "lib/plugin.js",
    "lib/redact.js",
    "lib/runtime.js",
    "lib/updater.js",
    "updater/bin/astronexus-updater.mjs",
    "updater/lib/config.js",
    "updater/lib/constants.js",
    "updater/lib/download.js",
    "updater/lib/errors.js",
    "updater/lib/health.js",
    "updater/lib/manifest.js",
    "updater/lib/process.js",
    "updater/lib/profile.js",
    "updater/lib/report.js",
    "updater/lib/request.js",
    "updater/lib/restart.js",
    "updater/lib/runner.js",
    "updater/lib/semver.js",
    "updater/lib/service.js",
    "updater/service/astronexus-updater.service.in",
    "updater/service/astronexus-dsh-headless.service.in",
    "updater/keys/client-release-keys.json",
    "updater/package.json",
    "updater/README.md",
  ]) {
    assert.ok(exists(file), `${file} should exist`);
  }
  for (const locale of ["en", "zh"]) {
    const json = JSON.parse(read(`locale/${locale}.json`));
    assert.equal(typeof json.meta.title, "string");
    assert.ok(json.meta.title.length > 0);
    assert.equal(typeof json.meta.description, "string");
    assert.ok(json.meta.description.length > 0);
  }
  const icon = read("icon.svg");
  assert.match(icon, /^<svg /);
  assert.match(icon, /width="36"/);
  assert.match(icon, /viewBox="0 0 36 36"/);
  assert.ok(!icon.includes("<script"));
  assert.ok(!icon.includes("<text"));
  assert.ok(statSync(new URL("../icon.svg", import.meta.url)).size < 256 * 1024);
});
