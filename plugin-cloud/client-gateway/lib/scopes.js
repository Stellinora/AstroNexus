/**
 * Client Gateway capability scopes.
 *
 * Scopes are flat capability labels, not resource ACLs. `owner` is the legacy
 * wildcard and satisfies every required scope. Every relayed endpoint is
 * admitted only when the deployment allowlist matches *and* this static map
 * grants one of its required scopes; unmapped endpoints are owner-only.
 *
 * Authorization always uses the session's live scopes. Access-token scopes are
 * only a display/audit snapshot.
 *
 * @module @astronexus/dsh-plugin-client-gateway/scopes
 */

/** A safe scope validation failure. */
export class ScopeError extends Error {
  /**
   * @param code - stable gateway error code.
   * @param message - safe human message.
   */
  constructor(code, message) {
    super(message);
    this.name = "ScopeError";
    this.code = code;
    this.status = 400;
  }
}

/** The complete alpha.5 scope catalog. */
export const SCOPE_CATALOG = Object.freeze({
  chat: Object.freeze({
    risk: "medium",
    description:
      "Session conversation, events, models, commands, presets, subagents, jobs/goals/schedules, in-session approvals/questions, uploads and file reads.",
  }),
  "sessions:read": Object.freeze({
    risk: "medium",
    description: "Owner session list, audit and export.",
  }),
  "sessions:write": Object.freeze({
    risk: "high",
    description: "Owner session archive, unarchive and delete.",
  }),
  "devices:read": Object.freeze({
    risk: "medium",
    description: "Device list, routes, streams, device tasks and read-only deviceHub data.",
  }),
  "devices:write": Object.freeze({
    risk: "high",
    description: "Device routes, pairing, rename, revoke, rotate and task cancellation.",
  }),
  "updates:read": Object.freeze({
    risk: "low",
    description: "Client release list, update status and update audit.",
  }),
  "updates:write": Object.freeze({
    risk: "high",
    description: "Release refresh and device update start/cancel.",
  }),
  "workspace:read": Object.freeze({
    risk: "medium",
    description: "Workspace metadata, workspaceFiles reads/search/stat/changes, read-only directory picker and office preview.",
  }),
  "workspace:write": Object.freeze({
    risk: "high",
    description: "Workspace create/rename/delete/initialize/archive/pin, directory creation, office generation and forgePanel.",
  }),
  "memory:read": Object.freeze({
    risk: "medium",
    description: "Memory, experience and episode list/export.",
  }),
  "memory:write": Object.freeze({
    risk: "high",
    description: "Memory, experience and episode forget/backfill.",
  }),
  "permissions:read": Object.freeze({
    risk: "medium",
    description: "Device permission pending/requests/grants/usage/stream.",
  }),
  "permissions:write": Object.freeze({
    risk: "high",
    description: "Device permission answer/revoke and permissionPresets/set.",
  }),
  "settings:read": Object.freeze({
    risk: "medium",
    description: "Settings reads, plugin/market/inventory/events, MCP/connectors/skills lists.",
  }),
  "settings:write": Object.freeze({
    risk: "high",
    description: "Settings updates, plugin install/uninstall/enable/upgrade, market indexes, MCP restart and connector saves. Plugin install is host code execution.",
  }),
  terminal: Object.freeze({
    risk: "high",
    description: "Terminal create, attach, watch and close.",
  }),
  "credentials:read": Object.freeze({
    risk: "high",
    description: "credentials/describe (safe summary only).",
  }),
  "credentials:write": Object.freeze({
    risk: "high",
    description: "credentials/set and credentials/unset.",
  }),
  admin: Object.freeze({
    risk: "high",
    description:
      "Gateway session management, domain policy and system-level account/deviceHub/remoteConnection/remoteAccess/appCast. Does not imply other scopes and cannot create pairing codes or approve elevation.",
  }),
  owner: Object.freeze({
    risk: "highest",
    description:
      "Legacy wildcard scope. Satisfies every required scope. Only ownerSecret/launchToken login or an explicitly owner-created owner pairing code produces it.",
  }),
});

/** Canonical scope names. */
export const SCOPE_NAMES = Object.freeze(Object.keys(SCOPE_CATALOG).sort());

/** Scopes that may never appear in pairing.defaultScopes. */
export const HIGH_RISK_SCOPES = Object.freeze(
  SCOPE_NAMES.filter((name) => SCOPE_CATALOG[name].risk === "high" || SCOPE_CATALOG[name].risk === "highest"),
);

/** The code default for a new pairing code when no scopes are supplied. */
export const DEFAULT_PAIRING_SCOPES = Object.freeze(["chat"]);

/** Maximum scopes accepted in one list. */
export const MAX_SCOPES = 32;

/** Maximum label length in characters. */
export const MAX_LABEL_LENGTH = 64;

function isKnownScope(value) {
  return typeof value === "string" && Object.hasOwn(SCOPE_CATALOG, value);
}

/**
 * Validate, deduplicate and sort a client- or owner-supplied scope list.
 * @param value - candidate scopes.
 * @returns canonical sorted scopes.
 */
export function parseScopes(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ScopeError("gateway/invalid-scope", "scopes must be a non-empty array of known scope names");
  }
  if (value.length > MAX_SCOPES) {
    throw new ScopeError("gateway/invalid-scope", `scopes may contain at most ${String(MAX_SCOPES)} entries`);
  }
  const unique = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "" || entry !== entry.trim() || !isKnownScope(entry)) {
      throw new ScopeError("gateway/invalid-scope", "scopes contains an unknown or malformed scope");
    }
    unique.add(entry);
  }
  return [...unique].sort();
}

/**
 * Validate a pairing default scope list. High-risk and owner scopes are rejected
 * so a configuration mistake cannot turn the default pairing code into an admin
 * or owner code.
 * @param value - candidate scopes.
 * @returns canonical sorted scopes.
 */
export function validatePairingDefaultScopes(value) {
  const scopes = parseScopes(value);
  for (const scope of scopes) {
    if (scope === "owner" || HIGH_RISK_SCOPES.includes(scope)) {
      throw new ScopeError(
        "gateway/invalid-scope",
        "pairing.defaultScopes must not contain owner or high-risk scopes",
      );
    }
  }
  return scopes;
}

/**
 * Validate and normalize a display/audit label.
 * @param value - optional label.
 * @returns trimmed label or undefined.
 */
export function normalizeLabel(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ScopeError("gateway/bad-request", "label must be a string");
  }
  const label = value.trim();
  if (label === "") return undefined;
  if ([...label].length > MAX_LABEL_LENGTH) {
    throw new ScopeError("gateway/bad-request", `label may contain at most ${String(MAX_LABEL_LENGTH)} characters`);
  }
  return label;
}

/**
 * Legacy-aware scope lookup for persisted sessions/pairing codes and token
 * snapshots. Missing scopes mean the old owner token; malformed explicit scopes
 * fail closed (empty set).
 * @param value - persisted or token scope list.
 * @returns canonical scopes.
 */
export function legacyScopes(value) {
  if (value === undefined) return ["owner"];
  try {
    return parseScopes(value);
  } catch {
    return [];
  }
}

/**
 * Whether a granted scope set satisfies a required scope set. `owner` is a
 * wildcard. An empty/undefined requirement is owner-only.
 * @param granted - caller scopes.
 * @param required - scopes where any one is sufficient.
 */
export function allowsScopes(granted, required) {
  if (!Array.isArray(granted) || granted.length === 0) return false;
  if (granted.includes("owner")) return true;
  if (!Array.isArray(required) || required.length === 0) return false;
  return required.some((scope) => granted.includes(scope));
}

function matchesPattern(pattern, value) {
  if (pattern === value) return true;
  if (!pattern.includes("*")) return false;
  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&"))
    .join(".*");
  return new RegExp(`^${expression}$`, "u").test(value);
}

function compileRules(rules) {
  return rules.map((rule) => ({
    scopes: Object.freeze([...rule.scopes]),
    patterns: Object.freeze([...rule.patterns]),
  }));
}

const RPC_SCOPE_RULES = compileRules([
  {
    scopes: ["chat"],
    patterns: [
      "session/*",
      "commands/*",
      "models/*",
      "llm/*",
      "agentPresets/*",
      "subagents/*",
      "agentTeams/setEnabled",
      "messageFeedback/*",
      "sessionFeedback/record",
      "userQuestions/*",
      "toolResults/watch",
      "permissionPresets/catalog",
      "job/*",
      "goals/*",
      "schedule/*",
      "fileUploads/upload",
      "fileReferences/list",
      "file",
      "skills/list",
      "$events",
      "$events/result",
      "actionCards/act",
      "speech/*",
      "readAloud/*",
      "web/listProviders",
      "cotTranslation/*",
      "sessionStatus/*",
      "sessionAutoResume/*",
      "sessionReferenceResolver/*",
      "frameForwarding/*",
    ],
  },
  { scopes: ["sessions:read"], patterns: ["session.export"] },
  {
    scopes: ["devices:read"],
    patterns: [
      "deviceHub/list",
      "deviceHub/presence",
      "deviceHub/reportBrowserDetails",
      "deviceHub/reportRecognition",
    ],
  },
  {
    scopes: ["workspace:read"],
    patterns: [
      "workspace/follow",
      "workspaceFiles/*",
      "file",
      "fileReferences/list",
      "directoryPicker/list",
      "directoryPicker/pick",
      "officePreview/*",
      "skills/list",
    ],
  },
  {
    scopes: ["workspace:write"],
    patterns: [
      "workspace/create",
      "workspace/rename",
      "workspace/delete",
      "workspace/initializeDefault",
      "workspace/archiveSession",
      "workspace/unarchiveSession",
      "workspace/pinSession",
      "workspace/unpinSession",
      "workspace/archiveAllSessions",
      "workspace/insertBefore",
      "workspace/insertSessionBefore",
      "directoryPicker/createDirectory",
      "officeKit/*",
      "forgePanel/*",
    ],
  },
  { scopes: ["permissions:write"], patterns: ["permissionPresets/set"] },
  {
    scopes: ["settings:read"],
    patterns: [
      "settings/describe",
      "pluginManager/listBundles",
      "pluginManager/listPlugins",
      "pluginManager/inspect",
      "pluginManager/listVersions",
      "pluginManager/registries",
      "pluginManager/readBundleDetail",
      "pluginManager/listVersionExemptions",
      "pluginMarket/listIndexes",
      "pluginMarket/search",
      "pluginMarket/readEntryDetail",
      "pluginInventory/list",
      "pluginEvents/follow",
      "pluginRecommendations/describe",
      "pluginRegistryProbe/fastest",
      "mcpManager/watch",
      "connectors/watchServers",
      "connectors/scanImports",
      "productAnalytics/*",
      "deepseekChatImport/*",
      "skills/list",
    ],
  },
  {
    scopes: ["settings:write"],
    patterns: [
      "settings/update",
      "settings/mutate",
      "settings/replace",
      "settings/openSettingsDocument",
      "pluginManager/installBundle",
      "pluginManager/removeBundle",
      "pluginManager/setBundleEnabled",
      "pluginManager/setPluginEnabled",
      "pluginManager/updateBundle",
      "pluginManager/cancelInstall",
      "pluginManager/waitForInstall",
      "pluginManager/setVersionExemption",
      "pluginMarket/setIndexes",
      "mcpManager/probe",
      "mcpManager/restart",
      "connectors/saveServer",
      "connectors/removeServer",
      "connectors/setServerEnabled",
      "connectors/importServers",
      "connectorAccounts/*",
    ],
  },
  { scopes: ["terminal"], patterns: ["terminal/*"] },
  { scopes: ["credentials:read"], patterns: ["credentials/describe"] },
  { scopes: ["credentials:write"], patterns: ["credentials/set", "credentials/unset"] },
  {
    scopes: ["admin"],
    patterns: ["account/*", "deviceHub/requestLogout", "remoteConnection/*", "remoteAccess/*", "appCast/*"],
  },
]);

const RPC_OWNER_ONLY_PATTERNS = Object.freeze([
  "cuaAccess/*",
  "desktopFiles/*",
  "dynamicCordisRunner/*",
  "liveshareShares/*",
]);

const OWNER_ROUTE_SCOPE_RULES = compileRules([
  { scopes: ["chat"], patterns: ["brand", "brand/asset/*"] },
  {
    scopes: ["sessions:read"],
    patterns: ["sessions/list", "sessions/audit", "sessions/export"],
  },
  {
    scopes: ["sessions:write"],
    patterns: ["sessions/archive", "sessions/unarchive", "sessions/delete"],
  },
  {
    scopes: ["devices:read"],
    patterns: ["devices/list", "devices/stream", "devices/routes", "tasks/list", "tasks/stream"],
  },
  {
    scopes: ["devices:write"],
    patterns: [
      "devices/route",
      "devices/pair",
      "devices/rename",
      "devices/revoke",
      "devices/rotate",
      "tasks/cancel",
    ],
  },
  {
    scopes: ["updates:read"],
    patterns: ["devices/client-releases", "devices/update-status", "devices/update-audit"],
  },
  {
    scopes: ["updates:write"],
    patterns: ["devices/client-releases-refresh", "devices/update", "devices/update-cancel"],
  },
  {
    scopes: ["memory:read"],
    patterns: [
      "memory/export",
      "memory/experience/export",
      "memory/episode/export",
      "memory/episode/list",
    ],
  },
  {
    scopes: ["memory:write"],
    patterns: [
      "memory/forget",
      "memory/experience/forget",
      "memory/episode/forget",
      "memory/backfill",
    ],
  },
  {
    scopes: ["permissions:read"],
    patterns: [
      "permissions/pending",
      "permissions/requests",
      "permissions/grants",
      "permissions/usage",
      "permissions/stream",
    ],
  },
  {
    scopes: ["permissions:write"],
    patterns: ["permissions/answer", "permissions/revoke"],
  },
  {
    scopes: ["admin"],
    patterns: ["domains", "domains/list", "domains/sessions", "domains/resolve"],
  },
]);

const OWNER_ROUTE_OWNER_ONLY_PATTERNS = Object.freeze([]);

function requiredScopes(rules, value) {
  const matched = new Set();
  for (const rule of rules) {
    if (rule.patterns.some((pattern) => matchesPattern(pattern, value))) {
      for (const scope of rule.scopes) matched.add(scope);
    }
  }
  return matched.size === 0 ? undefined : [...matched].sort();
}

/**
 * Required scopes for an `/api/*` RPC or file endpoint.
 * @param endpoint - endpoint relative to `/api/`.
 * @returns any-of scopes, or undefined for an owner-only endpoint.
 */
export function requiredScopesForRpc(endpoint) {
  if (typeof endpoint !== "string" || endpoint === "") return undefined;
  return requiredScopes(RPC_SCOPE_RULES, endpoint);
}

/**
 * Required scopes for an `/_astronexus/*` owner route.
 * @param route - route relative to `/_astronexus/`.
 * @returns any-of scopes, or undefined for an owner-only route.
 */
export function requiredScopesForOwnerRoute(route) {
  if (typeof route !== "string" || route === "") return undefined;
  return requiredScopes(OWNER_ROUTE_SCOPE_RULES, route);
}

/** Explicit owner-only RPC patterns from the scope contract. */
export function rpcOwnerOnlyPatterns() {
  return [...RPC_OWNER_ONLY_PATTERNS];
}

/** Explicit owner-only owner-route patterns from the scope contract. */
export function ownerRouteOwnerOnlyPatterns() {
  return [...OWNER_ROUTE_OWNER_ONLY_PATTERNS];
}

/**
 * A deterministic map of all known owner-route scope mappings. Used by the
 * manifest generator and its drift test.
 * @returns `{ [route]: scopes }`.
 */
export function ownerRouteScopeMap() {
  const map = {};
  for (const rule of OWNER_ROUTE_SCOPE_RULES) {
    for (const pattern of rule.patterns) {
      const existing = map[pattern] ?? [];
      map[pattern] = [...new Set([...existing, ...rule.scopes])].sort();
    }
  }
  return map;
}

/**
 * A deterministic map of all RPC/owner-route scope mappings for a supplied list
 * of endpoints. Endpoints without a mapping are omitted (owner-only).
 * @param endpoints - allowlisted endpoint names.
 * @returns `{ [endpoint]: scopes }`.
 */
export function rpcScopeMap(endpoints) {
  const map = {};
  for (const endpoint of [...new Set(endpoints)].sort()) {
    const scopes = requiredScopesForRpc(endpoint);
    if (scopes !== undefined) map[endpoint] = scopes;
  }
  return map;
}

/**
 * Describe the catalog for the manifest.
 * @returns catalog entries in canonical order.
 */
export function scopeCatalogEntries() {
  return SCOPE_NAMES.map((name) => ({
    name,
    risk: SCOPE_CATALOG[name].risk,
    description: SCOPE_CATALOG[name].description,
  }));
}
