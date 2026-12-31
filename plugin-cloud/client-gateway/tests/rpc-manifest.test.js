import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  compileOwnerRouteAllowlist,
  compilePattern,
  compileRpcAllowlist,
  deniedDeviceEndpoint,
} from "../lib/allowlist.js";
import { derive, loadSources, paths } from "../scripts/rpc-manifest.mjs";
import {
  HIGH_RISK_SCOPES,
  SCOPE_NAMES,
  requiredScopesForOwnerRoute,
  requiredScopesForRpc,
  validatePairingDefaultScopes,
} from "../lib/scopes.js";

const SPECIAL_CATEGORIES = new Set([
  "mux-stream",
  "event-result",
  "http-download",
  "http-upload",
  "http-file",
]);

const REQUIRED_SPECIAL_ENDPOINTS = [
  "$events",
  "$events/result",
  "session.export",
  "session/uploadFileBinary",
  "file",
];

function readManifest() {
  return JSON.parse(readFileSync(paths.manifest, "utf8"));
}

function inventoryMatches(pattern, sources) {
  const matcher = compilePattern(pattern);
  return sources.inventory.methods.filter((method) => !deniedDeviceEndpoint(method) && matcher.test(method));
}

test("manifest declares the 0.3.1 / DSH rc.4 surface and its derived sections match the sources", () => {
  const sources = loadSources();
  const manifest = sources.manifest;
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.kind, "astronexus.client-gateway.rpc-manifest");
  assert.equal(manifest.gateway.versionLabel, "0.3.1");
  assert.equal(manifest.gateway.dshPin, "0.3.0-rc.4");
  assert.equal(manifest.gateway.dshPin, sources.packageJson.engines.dsh);
  assert.equal(manifest.gateway.dshInventory.source, `docs/api/dsh-${manifest.gateway.dshPin}-rpc-methods.md`);
  assert.equal(manifest.gateway.dshInventory.methodCount, sources.inventory.methods.length);
  assert.equal(manifest.gateway.dshInventory.prefixCount, sources.inventory.prefixes.length);
  assert.equal(sources.inventory.declaredCount, 328);
  assert.equal(sources.inventory.prefixes.length, 57);

  assert.deepEqual(manifest.rpc.allowlist.patterns, sources.gatewayConfig.rpcAllowlist);
  assert.deepEqual(manifest.ownerRoutes.patterns, sources.gatewayConfig.ownerRouteAllowlist);

  const derived = derive(manifest, sources);
  assert.deepEqual(derived.gateway.dshInventory, manifest.gateway.dshInventory);
  assert.deepEqual(derived.rpc.allowlist.patterns, manifest.rpc.allowlist.patterns);
  assert.deepEqual(derived.rpc.allowlist.methods, manifest.rpc.allowlist.methods);
  assert.deepEqual(derived.rpc.scopes, manifest.rpc.scopes);
  assert.deepEqual(derived.rpc.ownerOnly, manifest.rpc.ownerOnly);
  assert.deepEqual(derived.rpc.ownerOnlyPatterns, manifest.rpc.ownerOnlyPatterns);
  assert.deepEqual(derived.ownerRoutes.scopes, manifest.ownerRoutes.scopes);
  assert.deepEqual(derived.ownerRoutes.ownerOnlyPatterns, manifest.ownerRoutes.ownerOnlyPatterns);
  assert.deepEqual(derived.scopes, manifest.scopes);
  assert.deepEqual(derived.ownerRoutes.patterns, manifest.ownerRoutes.patterns);
});

test("allowed RPC methods are exactly the inventory matches plus declared special RPC methods", () => {
  const sources = loadSources();
  const manifest = sources.manifest;
  const allowlist = manifest.rpc.allowlist;
  const inventory = new Set(sources.inventory.methods);
  const special = new Map(allowlist.specialEndpoints.map((entry) => [entry.endpoint, entry]));

  const expected = new Set();
  for (const pattern of allowlist.patterns) {
    for (const method of inventoryMatches(pattern, sources)) expected.add(method);
  }
  for (const entry of allowlist.specialEndpoints) {
    if (entry.rpcMethod === true) expected.add(entry.endpoint);
  }

  assert.deepEqual(allowlist.methods, [...expected].sort());
  assert.deepEqual([...allowlist.methods].sort(), allowlist.methods);
  assert.equal(new Set(allowlist.methods).size, allowlist.methods.length);
  assert.equal(new Set(allowlist.patterns).size, allowlist.patterns.length);

  for (const method of allowlist.methods) {
    const specialEntry = special.get(method);
    if (specialEntry?.rpcMethod === true) {
      assert.equal(inventory.has(method), false, `${method} must not be claimed as an inventory method`);
    } else {
      assert.equal(inventory.has(method), true, `${method} is not in the pinned DSH inventory`);
      assert.equal(deniedDeviceEndpoint(method), false, `${method} is a denied device/executor endpoint`);
    }
    assert.equal(
      compileRpcAllowlist(allowlist.patterns)(method),
      true,
      `${method} is not admitted by the gateway RPC allowlist`,
    );
  }

  assert.equal(allowlist.methods.includes("session/uploadFileBinary"), false);
  assert.equal(allowlist.methods.includes("$events"), false);
  assert.equal(allowlist.methods.includes("$events/result"), true);
});

test("every allowlist pattern is accounted for and special/optional entries are not stale", () => {
  const sources = loadSources();
  const manifest = sources.manifest;
  const allowlist = manifest.rpc.allowlist;
  const specialByEndpoint = new Map(allowlist.specialEndpoints.map((entry) => [entry.endpoint, entry]));
  const optionalByPattern = new Map(allowlist.optionalExtensions.map((entry) => [entry.pattern, entry]));

  assert.equal(specialByEndpoint.size, allowlist.specialEndpoints.length);
  assert.equal(optionalByPattern.size, allowlist.optionalExtensions.length);

  for (const endpoint of REQUIRED_SPECIAL_ENDPOINTS) {
    assert.ok(specialByEndpoint.has(endpoint), `missing special endpoint ${endpoint}`);
  }

  for (const entry of allowlist.specialEndpoints) {
    assert.equal(SPECIAL_CATEGORIES.has(entry.category), true, `unknown special category ${entry.category}`);
    assert.equal(sources.inventory.methods.includes(entry.endpoint), false, `${entry.endpoint} is in the inventory`);
    assert.ok(allowlist.patterns.includes(entry.matchedBy), `${entry.endpoint} is not matched by an allowlist pattern`);
    assert.equal(compilePattern(entry.matchedBy).test(entry.endpoint), true);
    assert.equal(entry.rpcMethod, entry.category === "event-result");
    assert.equal(allowlist.methods.includes(entry.endpoint), entry.rpcMethod);
  }

  for (const entry of allowlist.optionalExtensions) {
    assert.equal(entry.category, "optional-extension");
    assert.ok(allowlist.patterns.includes(entry.pattern), `${entry.pattern} is not in the allowlist`);
    assert.equal(entry.reviewedFor, manifest.gateway.dshPin);
    assert.deepEqual(inventoryMatches(entry.pattern, sources), [], `${entry.pattern} now resolves to inventory methods`);
  }

  for (const pattern of allowlist.patterns) {
    const inventoryHits = inventoryMatches(pattern, sources);
    const specialHits = allowlist.specialEndpoints.filter((entry) => entry.matchedBy === pattern);
    const optional = optionalByPattern.get(pattern);
    assert.ok(
      inventoryHits.length > 0 || specialHits.length > 0 || optional !== undefined,
      `${pattern} does not resolve to any inventory method, special endpoint or optional extension`,
    );
    if (inventoryHits.length === 0) {
      assert.ok(
        specialHits.length > 0 || optional !== undefined,
        `${pattern} is a stale allowlist entry`,
      );
    }
  }

  assert.equal(optionalByPattern.get("subscriptions-auth.*")?.category, "optional-extension");
  assert.equal(optionalByPattern.get("subscriptions-auth.*")?.reviewedFor, manifest.gateway.dshPin);
});

test("streaming and chat event subscriptions are inside the RPC and owner-route allowlists", () => {
  const sources = loadSources();
  const manifest = sources.manifest;
  const rpcMatcher = compileRpcAllowlist(manifest.rpc.allowlist.patterns);
  const ownerMatcher = compileOwnerRouteAllowlist(manifest.ownerRoutes.patterns);
  const methods = new Set(manifest.rpc.allowlist.methods);
  const special = new Set(manifest.rpc.allowlist.specialEndpoints.map((entry) => entry.endpoint));

  assert.equal(manifest.streaming.websocket.path, "/api/remote.mux");
  assert.ok(manifest.streaming.websocket.forbiddenOpenEndpoints.includes("$events/result"));
  assert.equal(manifest.events.muxStreams.some((entry) => entry.endpoint === "$events/result"), false);

  for (const entry of manifest.events.muxStreams) {
    assert.equal(rpcMatcher(entry.endpoint), true, `${entry.endpoint} is not allowed for mux open`);
    assert.ok(
      methods.has(entry.endpoint) || special.has(entry.endpoint),
      `${entry.endpoint} is not an allowed RPC method or special endpoint`,
    );
  }
  for (const entry of manifest.events.responses) {
    assert.equal(methods.has(entry.method), true, `${entry.method} is not an allowed RPC method`);
    assert.equal(rpcMatcher(entry.method), true);
  }
  for (const method of manifest.events.sessionEventMethods) {
    assert.equal(methods.has(method), true, `${method} is not an allowed RPC method`);
    assert.equal(rpcMatcher(method), true);
  }
  for (const method of manifest.events.approvalMethods) {
    assert.equal(methods.has(method), true, `${method} is not an allowed RPC method`);
    assert.equal(rpcMatcher(method), true);
  }

  assert.deepEqual(
    [...manifest.streaming.sessionEvents.methods].sort(),
    [...manifest.events.sessionEventMethods].sort(),
  );
  assert.equal(manifest.events.muxStreams.some((entry) => entry.endpoint === "$events"), true);
  assert.equal(manifest.events.muxStreams.some((entry) => entry.endpoint === "session/follow"), true);
  assert.equal(manifest.events.responses.some((entry) => entry.method === "$events/result"), true);
  assert.equal(
    new Set(manifest.events.muxStreams.map((entry) => entry.endpoint)).size,
    manifest.events.muxStreams.length,
  );

  assert.equal(manifest.ownerRoutes.prefix, "/_astronexus/");
  for (const { path } of manifest.streaming.sse) {
    assert.ok(path.startsWith(manifest.ownerRoutes.prefix), `${path} is not under /_astronexus/`);
    assert.equal(ownerMatcher(path.slice(manifest.ownerRoutes.prefix.length)), true, `${path} is not allowed`);
  }
  assert.deepEqual(
    [...manifest.ownerRoutes.sse].sort(),
    manifest.streaming.sse.map((entry) => entry.path).sort(),
  );
  assert.equal(new Set(manifest.ownerRoutes.patterns).size, manifest.ownerRoutes.patterns.length);
});

test("blocked executor/device paths are denied by the same matchers the gateway uses", () => {
  const manifest = readManifest();
  const rpcMatcher = compileRpcAllowlist(manifest.rpc.allowlist.patterns);
  const ownerMatcher = compileOwnerRouteAllowlist(manifest.ownerRoutes.patterns);

  for (const sample of [
    "executor",
    "executor/task",
    "device",
    "device/pair",
    "device-token",
    "device-token/abc",
    "device-tokenXYZ",
    "device-protocol",
    "device-protocol/ws",
    "device-protocol-extra",
    "foo/device-token/bar",
  ]) {
    assert.equal(rpcMatcher(sample), false, `/api/${sample} must be denied`);
    assert.equal(ownerMatcher(sample), false, `/_astronexus/${sample} must be denied`);
  }

  assert.equal(manifest.blocked.deviceTokenAccepted, false);
  assert.equal(manifest.blocked.deviceProtocolAccepted, false);
  assert.ok(manifest.blocked.absolutePaths.includes("/_astronexus/executor/*"));
  assert.ok(manifest.blocked.absolutePaths.includes("/api/executor/*"));
  assert.equal(manifest.rpc.allowlist.methods.some((method) => deniedDeviceEndpoint(method)), false);
});

test("auth endpoints and login modes cover the alpha.6 pairing/client-management/elevation contract", () => {
  const manifest = readManifest();
  const endpoints = manifest.auth.endpoints;
  const keys = endpoints.map((entry) => `${entry.method} ${entry.path}`);
  assert.equal(new Set(keys).size, keys.length);

  for (const required of [
    "POST /client/auth/login",
    "POST /client/auth/refresh",
    "POST /client/auth/logout",
    "GET /client/auth/me",
    "POST /client/auth/pairing",
    "GET /client/auth/pairing",
    "POST /client/auth/pairing/revoke",
    "DELETE /client/auth/pairing/{id}",
    "GET /client/auth/sessions",
    "POST /client/auth/sessions/revoke",
    "DELETE /client/auth/sessions/{id}",
    "POST /client/auth/sessions/scopes",
    "POST /client/auth/elevation/request",
    "GET /client/auth/elevation",
    "POST /client/auth/elevation/approve",
    "POST /client/auth/elevation/deny",
    "POST /client/auth/elevation/revoke",
  ]) {
    assert.ok(keys.includes(required), `missing auth endpoint ${required}`);
  }

  assert.equal(manifest.auth.login.endpoint, "POST /client/auth/login");
  assert.deepEqual(
    manifest.auth.login.modes.map((mode) => mode.field),
    ["launchToken", "ownerSecret", "pairingCode"],
  );
  assert.equal(manifest.auth.pairing.code.oneTime, true);
  assert.match(manifest.auth.pairing.qrPayload.format, /^astronexus:\/\/pair\?code=<code>&gateway=<urlencoded origin>$/u);
  assert.deepEqual(manifest.auth.pairing.statuses, ["active", "used", "revoked", "expired"]);
  assert.deepEqual(manifest.auth.sessions.statuses, ["active", "revoked", "expired"]);
  assert.ok(manifest.auth.login.success.fields.includes("accessToken"));
  assert.ok(manifest.auth.login.success.fields.includes("refreshToken"));
  assert.ok(manifest.auth.login.success.fields.includes("sessionId"));
  assert.ok(manifest.auth.login.success.fields.includes("scopes"));
  assert.equal(manifest.auth.tokenModel.refresh.rotation, true);
  assert.equal(manifest.auth.tokenModel.csrf.bearerRequestsExempt, true);
});

test("manifest contains no obvious secret values or operator environment names", () => {
  const text = readFileSync(paths.manifest, "utf8");
  for (const name of [
    "CLIENT_GATEWAY_OWNER_SECRET",
    "CLIENT_GATEWAY_TOKEN_SECRET",
    "CLIENT_GATEWAY_DSH_LAUNCH_TOKEN",
    "CLIENT_GATEWAY_DSH_OWNER_COOKIE",
  ]) {
    assert.equal(text.includes(name), false, `manifest must not name operator environment variable ${name}`);
  }
  assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}\./u);
  assert.doesNotMatch(text, /agw_rt_[A-Za-z0-9_-]{16,}/u);
  assert.doesNotMatch(text, /[a-f0-9]{32,}/u);
  assert.doesNotMatch(text, /dsh-auth-[A-Za-z0-9_-]+/u);
  assert.doesNotMatch(text, /owner-secret-[A-Za-z0-9_-]+/u);
});

test("manifest scope map covers every allowed RPC endpoint and owner route", () => {
  const manifest = readManifest();
  const endpoints = [
    ...new Set([
      ...manifest.rpc.allowlist.methods,
      ...manifest.rpc.allowlist.specialEndpoints.map((entry) => entry.endpoint),
    ]),
  ].sort();
  const ownerOnly = new Set(manifest.rpc.ownerOnly);
  assert.equal(ownerOnly.size, manifest.rpc.ownerOnly.length);

  for (const endpoint of endpoints) {
    const mapped = manifest.rpc.scopes[endpoint];
    const inOwnerOnly = ownerOnly.has(endpoint);
    assert.equal(mapped !== undefined || inOwnerOnly, true, `${endpoint} has no scope mapping or owner-only entry`);
    assert.equal(mapped !== undefined && inOwnerOnly, false, `${endpoint} is both mapped and owner-only`);
    assert.deepEqual(mapped, requiredScopesForRpc(endpoint), `${endpoint} scope map drifted from code`);
    if (mapped !== undefined) {
      assert.equal(mapped.length > 0, true);
      assert.equal(mapped.includes("owner"), false, `${endpoint} must not be elevated to owner by the scope map`);
      for (const scope of mapped) assert.ok(SCOPE_NAMES.includes(scope), `${endpoint} maps unknown scope ${scope}`);
    }
  }
  assert.deepEqual(
    [...ownerOnly].sort(),
    endpoints.filter((endpoint) => requiredScopesForRpc(endpoint) === undefined),
  );
  assert.equal(manifest.rpc.scopes["session/list"].includes("chat"), true);
  assert.equal(manifest.rpc.scopes["$events"].includes("chat"), true);
  assert.equal(manifest.rpc.scopes["session.export"].includes("sessions:read"), true);
  assert.equal(manifest.rpc.scopes["file"].includes("workspace:read"), true);
  assert.equal(manifest.rpc.scopes["cuaAccess/applications"], undefined);
  assert.equal(ownerOnly.has("cuaAccess/applications"), true);
  for (const pattern of manifest.rpc.ownerOnlyPatterns) {
    assert.equal(typeof pattern, "string");
    assert.equal(manifest.rpc.ownerOnlyPatterns.includes(pattern), true);
  }

  const documentedOwnerRoutes = [
    "brand",
    "brand/asset/logo",
    "sessions/list",
    "sessions/audit",
    "sessions/export",
    "sessions/archive",
    "sessions/unarchive",
    "sessions/delete",
    "devices/list",
    "devices/stream",
    "devices/routes",
    "devices/route",
    "devices/pair",
    "devices/rename",
    "devices/revoke",
    "devices/rotate",
    "devices/client-releases",
    "devices/client-releases-refresh",
    "devices/update",
    "devices/update-cancel",
    "devices/update-status",
    "devices/update-audit",
    "tasks/list",
    "tasks/stream",
    "tasks/get",
    "tasks/cancel",
    "memory/export",
    "memory/experience/export",
    "memory/episode/export",
    "memory/episode/list",
    "memory/forget",
    "memory/experience/forget",
    "memory/episode/forget",
    "memory/backfill",
    "permissions/pending",
    "permissions/requests",
    "permissions/grants",
    "permissions/usage",
    "permissions/stream",
    "permissions/answer",
    "permissions/cancel",
    "permissions/revoke",
    "domains",
    "domains/list",
    "domains/sessions",
    "domains/resolve",
  ];
  for (const route of documentedOwnerRoutes) {
    const mapped = requiredScopesForOwnerRoute(route);
    assert.ok(Array.isArray(mapped) && mapped.length > 0, `${route} is not mapped`);
    assert.equal(mapped.includes("owner"), false, `${route} must not map to owner`);
    for (const scope of mapped) assert.ok(SCOPE_NAMES.includes(scope), `${route} maps unknown scope ${scope}`);
  }
  assert.deepEqual(requiredScopesForOwnerRoute("brand"), ["chat"]);
  assert.deepEqual(requiredScopesForOwnerRoute("permissions/answer"), ["permissions:write"]);
  assert.deepEqual(requiredScopesForOwnerRoute("sessions/export"), ["sessions:read"]);
  assert.equal(requiredScopesForOwnerRoute("unknown/route"), undefined);
  for (const [route, scopes] of Object.entries(manifest.ownerRoutes.scopes)) {
    assert.deepEqual(scopes, requiredScopesForOwnerRoute(route), `${route} owner-route scope map drifted`);
  }
  assert.equal(manifest.ownerRoutes.unmapped, "owner-only");
  assert.equal(manifest.rpc.unmapped, "owner-only");
});

test("manifest scope catalog and pairing defaults stay fail-closed", () => {
  const manifest = readManifest();
  assert.deepEqual(
    manifest.scopes.catalog.map((entry) => entry.name).sort(),
    [...SCOPE_NAMES].sort(),
  );
  assert.deepEqual(manifest.scopes.highRisk, [...HIGH_RISK_SCOPES]);
  assert.deepEqual(manifest.scopes.defaultPairing, ["chat"]);
  assert.equal(manifest.scopes.ownerScope, "owner");
  assert.equal(manifest.scopes.catalog.some((entry) => entry.name === "owner" && entry.risk === "highest"), true);
  assert.deepEqual(validatePairingDefaultScopes(manifest.scopes.defaultPairing), ["chat"]);
  assert.throws(() => validatePairingDefaultScopes(["owner"]), /high-risk|owner/u);
  assert.throws(() => validatePairingDefaultScopes(["terminal"]), /high-risk|owner/u);
  assert.throws(() => validatePairingDefaultScopes([]), /non-empty/u);
});
