/**
 * Legacy client-scope parsing helpers.
 *
 * Client scopes are retired in the single-tenant two-token model. These helpers
 * remain only to parse and validate persisted sessions, pairing codes and
 * token snapshots. They do not grant authorization.
 *
 * @module @astronexus/dsh-plugin-client-gateway/scopes
 */

/** A safe legacy scope/label validation failure. */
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

/** The retired client-scope vocabulary, kept for fail-closed legacy parsing. */
const LEGACY_SCOPE_NAMES = new Set([
  "chat",
  "sessions:read",
  "sessions:write",
  "devices:read",
  "devices:write",
  "updates:read",
  "updates:write",
  "workspace:read",
  "workspace:write",
  "memory:read",
  "memory:write",
  "permissions:read",
  "permissions:write",
  "settings:read",
  "settings:write",
  "terminal",
  "credentials:read",
  "credentials:write",
  "admin",
  "owner",
]);

/** Maximum label length in characters. */
export const MAX_LABEL_LENGTH = 64;

/**
 * Validate, deduplicate and sort a legacy scope list.
 * @param value - candidate scopes.
 * @returns canonical sorted scopes.
 */
export function parseScopes(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ScopeError("gateway/invalid-scope", "scopes must be a non-empty array of known scope names");
  }
  const unique = new Set();
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "" || entry !== entry.trim() || !LEGACY_SCOPE_NAMES.has(entry)) {
      throw new ScopeError("gateway/invalid-scope", "scopes contains an unknown or malformed scope");
    }
    unique.add(entry);
  }
  return [...unique].sort();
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
