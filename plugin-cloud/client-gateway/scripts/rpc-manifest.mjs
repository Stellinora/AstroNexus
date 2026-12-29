#!/usr/bin/env node
/**
 * Regenerate the derived parts of the Android RPC manifest.
 *
 * The manifest is intentionally small and explicit: patterns come from the Web
 * bundle's gateway row, and methods come from the pinned DSH RPC inventory. The
 * hand-maintained sections (auth, streaming, blocked paths, ...) live in
 * `rpc-manifest.json`; this script only replaces the fields listed in
 * `provenance.generated`.
 *
 * Usage:
 *   node plugin-cloud/client-gateway/scripts/rpc-manifest.mjs --write
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseDocument } from "yaml";

import { compilePattern, deniedDeviceEndpoint } from "../lib/allowlist.js";
import {
  DEFAULT_PAIRING_SCOPES,
  HIGH_RISK_SCOPES,
  MAX_SCOPES,
  ownerRouteOwnerOnlyPatterns,
  ownerRouteScopeMap,
  rpcOwnerOnlyPatterns,
  rpcScopeMap,
  scopeCatalogEntries,
} from "../lib/scopes.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(scriptDir, "..");
const repoRoot = resolve(packageRoot, "..", "..");

export const paths = Object.freeze({
  manifest: resolve(packageRoot, "rpc-manifest.json"),
  packageJson: resolve(packageRoot, "package.json"),
  cordisPatch: resolve(repoRoot, "plugin-cloud", "web-bundle", "cordis.patch.yml"),
});

/** Path of the frozen DSH inventory for one DSH pin. */
export function rpcInventoryPath(dshPin) {
  return resolve(repoRoot, "docs", "api", `dsh-${dshPin}-rpc-methods.md`);
}

const JsTag = Object.freeze({
  tag: "tag:yaml.org,2002:js",
  resolve: (value) => ({ js: value }),
});

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Read the gateway row from the Web bundle patch. */
export function readGatewayConfig() {
  const text = readFileSync(paths.cordisPatch, "utf8");
  const document = parseDocument(text, { customTags: [JsTag] });
  if (document.errors.length > 0) {
    throw new Error(`client-gateway manifest: cannot parse cordis.patch.yml: ${document.errors[0].message}`);
  }
  const rows = document.toJS();
  const gatewayRow = rows
    .flatMap((row) => (Array.isArray(row?.insert) ? row.insert : [row]))
    .find((row) => row?.id === "astronexus-client-gateway");
  if (!gatewayRow?.config) {
    throw new Error("client-gateway manifest: astronexus-client-gateway row is missing from cordis.patch.yml");
  }
  const { rpcAllowlist, ownerRouteAllowlist } = gatewayRow.config;
  if (!Array.isArray(rpcAllowlist) || rpcAllowlist.length === 0) {
    throw new Error("client-gateway manifest: gateway row has no rpcAllowlist");
  }
  if (!Array.isArray(ownerRouteAllowlist) || ownerRouteAllowlist.length === 0) {
    throw new Error("client-gateway manifest: gateway row has no ownerRouteAllowlist");
  }
  return { rpcAllowlist, ownerRouteAllowlist };
}

/** Parse the frozen DSH RPC inventory table for one DSH pin. */
export function readRpcInventory(dshPin) {
  const text = readFileSync(rpcInventoryPath(dshPin), "utf8");
  const prefixes = [];
  const methods = [];
  let declaredCount;
  for (const line of text.split(/\r?\n/u)) {
    const count = line.match(/^Count:\s+(\d+)\s+methods\.$/u);
    if (count) declaredCount = Number(count[1]);
    const row = line.match(/^\|\s*`([^`]+)`\s*\|\s*(.*?)\s*\|$/u);
    if (!row) continue;
    const prefix = row[1];
    if (!prefix.endsWith("/")) continue;
    const rowMethods = [...row[2].matchAll(/`([^`]+)`/gu)].map((match) => match[1]);
    if (rowMethods.length === 0) continue;
    prefixes.push(prefix);
    for (const method of rowMethods) methods.push(`${prefix}${method}`);
  }
  if (declaredCount === undefined) {
    throw new Error("client-gateway manifest: DSH inventory has no Count line");
  }
  if (declaredCount !== methods.length) {
    throw new Error(
      `client-gateway manifest: DSH inventory declares ${String(declaredCount)} methods but ${String(methods.length)} were parsed`,
    );
  }
  if (new Set(methods).size !== methods.length) {
    throw new Error("client-gateway manifest: DSH inventory contains duplicate methods");
  }
  return { prefixes, methods, declaredCount };
}

/** Read all sources the manifest is derived from. */
export function loadSources() {
  const manifest = readJson(paths.manifest);
  const packageJson = readJson(paths.packageJson);
  return {
    manifest,
    packageJson,
    gatewayConfig: readGatewayConfig(),
    inventory: readRpcInventory(manifest.gateway.dshPin),
  };
}

/**
 * Compute the fields declared in `provenance.generated`.
 * @returns derived sections to splice into the manifest.
 */
export function derive(manifest, sources) {
  const rpcPatterns = sources.gatewayConfig.rpcAllowlist;
  const matchers = rpcPatterns.map((pattern) => compilePattern(pattern));
  const allowedInventoryMethods = sources.inventory.methods
    .filter((method) => !deniedDeviceEndpoint(method))
    .filter((method) => matchers.some((matcher) => matcher.test(method)));
  const specialMethods = manifest.rpc.allowlist.specialEndpoints
    .filter((entry) => entry.rpcMethod === true)
    .map((entry) => entry.endpoint);
  const methods = [...new Set([...allowedInventoryMethods, ...specialMethods])].sort();
  const scopeEndpoints = [
    ...new Set([
      ...methods,
      ...manifest.rpc.allowlist.specialEndpoints.map((entry) => entry.endpoint),
    ]),
  ].sort();
  const rpcScopes = rpcScopeMap(scopeEndpoints);
  const rpcOwnerOnly = scopeEndpoints.filter((endpoint) => !Object.hasOwn(rpcScopes, endpoint));
  const ownerRouteScopes = ownerRouteScopeMap();
  const dshPin = manifest.gateway.dshPin;
  return {
    gateway: {
      dshInventory: {
        source: `docs/api/dsh-${dshPin}-rpc-methods.md`,
        prefixCount: sources.inventory.prefixes.length,
        methodCount: sources.inventory.methods.length,
      },
    },
    rpc: {
      allowlist: {
        patterns: [...rpcPatterns],
        methods,
      },
      scopes: rpcScopes,
      ownerOnly: rpcOwnerOnly,
      ownerOnlyPatterns: rpcOwnerOnlyPatterns(),
      scopeRule:
        "Effective permission is the deployment rpcAllowlist intersected with this code scope map. owner is a wildcard; an endpoint with no mapping is owner-only.",
      unmapped: "owner-only",
    },
    ownerRoutes: {
      patterns: [...sources.gatewayConfig.ownerRouteAllowlist],
      scopes: ownerRouteScopes,
      ownerOnlyPatterns: ownerRouteOwnerOnlyPatterns(),
      scopeRule:
        "Effective permission is the deployment ownerRouteAllowlist intersected with this code scope map. owner is a wildcard; an unmapped route is owner-only.",
      unmapped: "owner-only",
    },
    scopes: {
      catalog: scopeCatalogEntries(),
      highRisk: [...HIGH_RISK_SCOPES],
      defaultPairing: [...DEFAULT_PAIRING_SCOPES],
      ownerScope: "owner",
      maxPerToken: MAX_SCOPES,
      enforcement:
        "Every HTTP relay and WebSocket mux open must match the deployment allowlist and the code scope map. Authorization uses the live session scopes; access-token scopes are a display/audit snapshot. Unmapped endpoints are owner-only. executor/device traffic remains permanently denied.",
      notes: [
        "Scopes are capability labels, not per-session or per-workspace resource ACLs.",
        "ownerSecret and launchToken logins produce owner sessions. Owner-created pairing codes default to the configured safe default scopes.",
        "Login and refresh never accept client-supplied scopes; refresh keeps the session's base scopes.",
      ],
    },
  };
}

/** Splice the derived sections into a manifest and return it. */
export function updateManifest(manifest, derived) {
  manifest.gateway.dshInventory = derived.gateway.dshInventory;
  manifest.rpc.allowlist.patterns = derived.rpc.allowlist.patterns;
  manifest.rpc.allowlist.methods = derived.rpc.allowlist.methods;
  manifest.rpc.scopes = derived.rpc.scopes;
  manifest.rpc.ownerOnly = derived.rpc.ownerOnly;
  manifest.rpc.ownerOnlyPatterns = derived.rpc.ownerOnlyPatterns;
  manifest.rpc.scopeRule = derived.rpc.scopeRule;
  manifest.rpc.unmapped = derived.rpc.unmapped;
  manifest.ownerRoutes.patterns = derived.ownerRoutes.patterns;
  manifest.ownerRoutes.scopes = derived.ownerRoutes.scopes;
  manifest.ownerRoutes.ownerOnlyPatterns = derived.ownerRoutes.ownerOnlyPatterns;
  manifest.ownerRoutes.scopeRule = derived.ownerRoutes.scopeRule;
  manifest.ownerRoutes.unmapped = derived.ownerRoutes.unmapped;
  manifest.scopes = derived.scopes;
  return manifest;
}

function main() {
  if (!process.argv.includes("--write")) {
    console.error("usage: node plugin-cloud/client-gateway/scripts/rpc-manifest.mjs --write");
    process.exitCode = 1;
    return;
  }
  const sources = loadSources();
  const derived = derive(sources.manifest, sources);
  updateManifest(sources.manifest, derived);
  writeFileSync(paths.manifest, `${JSON.stringify(sources.manifest, null, 2)}\n`, "utf8");
  console.log(
    `rpc-manifest: wrote ${String(derived.rpc.allowlist.patterns.length)} RPC patterns, `
      + `${String(derived.rpc.allowlist.methods.length)} methods, `
      + `${String(derived.ownerRoutes.patterns.length)} owner-route patterns`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
