/**
 * Small, fail-closed allowlist matcher shared by the HTTP and WebSocket relay.
 *
 * Patterns are relative to the relayed prefix (`session/*` for `/api/session/...`,
 * `devices/*` for `/_astronexus/devices/...`). `*` matches any run of characters.
 * An unbounded pattern such as `*` is rejected: this plugin must never become an
 * open proxy because of a typo in a deployment patch.
 *
 * @module @astronexus/dsh-plugin-client-gateway/allowlist
 */

/** Patterns with no literal character would authorize every relayed path. */
function assertBounded(pattern) {
  if (typeof pattern !== "string" || pattern === "" || pattern.trim() !== pattern) {
    throw new Error("client-gateway: allowlist entries must be non-empty strings without whitespace");
  }
  if (pattern.startsWith("/") || pattern.includes("?") || pattern.includes("#") || pattern.includes("..")) {
    throw new Error(`client-gateway: invalid allowlist entry ${JSON.stringify(pattern)}`);
  }
  const literal = pattern.replaceAll("*", "");
  if (literal.replace(/[^A-Za-z0-9_$.-]/gu, "") === "") {
    throw new Error(
      `client-gateway: allowlist entry ${JSON.stringify(pattern)} is unbounded; name the allowed methods or routes`,
    );
  }
}

/** Escape one literal piece for a regular expression. */
function escapeRegex(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
}

/**
 * Compile one allowlist entry into an anchored expression.
 * @param pattern - relative pattern.
 * @returns anchored regular expression.
 */
export function compilePattern(pattern) {
  assertBounded(pattern);
  const expression = pattern
    .split("*")
    .map(escapeRegex)
    .join(".*");
  return new RegExp(`^${expression}$`, "u");
}

/**
 * Validate a complete allowlist before activation.
 * @param patterns - configured entries.
 * @param label - field name for the failure message.
 * @returns the same array, for chaining.
 */
export function validateAllowlist(patterns, label) {
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`client-gateway: ${label} must be a non-empty array`);
  }
  for (const pattern of patterns) {
    try {
      assertBounded(pattern);
    } catch (error) {
      throw new Error(`client-gateway: ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return patterns;
}

/** Device protocol endpoints are never relayable, even if a pattern would match. */
function deniedDeviceEndpoint(value) {
  return (
    value === "executor" ||
    value.startsWith("executor/") ||
    value === "device" ||
    value.startsWith("device/") ||
    /(?:^|\/)(?:device-token|device-protocol)/iu.test(value)
  );
}

/**
 * Compile the `/api/*` method allowlist.
 *
 * A relayed `/api/<endpoint>` is admitted only when an entry matches and the endpoint
 * is not executor/device traffic. The gateway still enforces the same list on `open`
 * frames of `/api/remote.mux`.
 *
 * @param patterns - configured RPC patterns.
 * @returns matcher over an endpoint (without the leading slash).
 */
export function compileRpcAllowlist(patterns) {
  validateAllowlist(patterns, "rpcAllowlist");
  const expressions = patterns.map(compilePattern);
  return (endpoint) =>
    typeof endpoint === "string" &&
    endpoint.length > 0 &&
    !deniedDeviceEndpoint(endpoint) &&
    expressions.some((expression) => expression.test(endpoint));
}

/**
 * Compile the `/_astronexus/*` owner-route allowlist.
 * @param patterns - configured owner-route patterns.
 * @returns matcher over a route (without the leading slash).
 */
export function compileOwnerRouteAllowlist(patterns) {
  validateAllowlist(patterns, "ownerRouteAllowlist");
  const expressions = patterns.map(compilePattern);
  return (route) =>
    typeof route === "string" &&
    route.length > 0 &&
    !deniedDeviceEndpoint(route) &&
    expressions.some((expression) => expression.test(route));
}

/** Exposed for tests: whether an endpoint names device traffic. */
export { deniedDeviceEndpoint };
