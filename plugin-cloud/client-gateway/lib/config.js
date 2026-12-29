/**
 * Configuration boundary for the client gateway.
 *
 * Every required allowlist, credential and listener address is validated before the
 * listener binds. A missing or weak value fails activation; a running gateway with no
 * upstream owner session fails every relayed request with 503 instead of forwarding
 * anonymously.
 *
 * @module @astronexus/dsh-plugin-client-gateway/config
 */

import { dirname, resolve } from "node:path";

import { validateAllowlist } from "./allowlist.js";
import { DEFAULT_PAIRING_SCOPES, validatePairingDefaultScopes } from "./scopes.js";

/** Configuration or secret resolution failure. */
export class ClientGatewayConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ClientGatewayConfigError";
  }
}

function fail(message) {
  throw new ClientGatewayConfigError(`client-gateway: ${message}`);
}

function nonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim() === "") fail(`${field} is required`);
  return value.trim();
}

function optionalString(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") fail(`${field} must be a non-empty string`);
  return value.trim();
}

function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback } = {}) {
  const candidate = value === undefined || value === null ? fallback : value;
  if (typeof candidate === "string" && /^[0-9]+$/u.test(candidate.trim())) {
    const parsed = Number(candidate.trim());
    if (Number.isSafeInteger(parsed) && parsed >= min && parsed <= max) return parsed;
  }
  if (typeof candidate !== "number" || !Number.isSafeInteger(candidate) || candidate < min || candidate > max) {
    fail(`${field} must be an integer between ${String(min)} and ${String(max)}`);
  }
  return candidate;
}

function boolean(value, field, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") fail(`${field} must be a boolean`);
  return value;
}

function envBoolean(value, field, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  fail(`${field} must be a boolean`);
}

function stringList(value, field) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    fail(`${field} must be an array of strings`);
  }
  return value.map((entry) => entry.trim()).filter((entry) => entry !== "");
}

function envList(env, name) {
  const raw = env[name];
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  return raw.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "");
}

function resolveSecret(raw, env, field, envField, defaultEnv, { minLength, required }) {
  let value;
  if (raw?.[field] !== undefined) {
    value = nonEmptyString(raw[field], field);
  } else if (raw?.[envField] !== undefined) {
    const name = nonEmptyString(raw[envField], envField);
    const fromEnv = env[name];
    if (typeof fromEnv !== "string" || fromEnv === "") fail(`${envField} names ${name}, which is not set`);
    value = fromEnv;
  } else if (typeof env[defaultEnv] === "string" && env[defaultEnv] !== "") {
    value = env[defaultEnv];
  }
  if (value === undefined) {
    if (required) fail(`${field} (or ${envField} / ${defaultEnv}) is required`);
    return undefined;
  }
  if (minLength !== undefined && Buffer.byteLength(value, "utf8") < minLength) {
    fail(`${field} must be at least ${String(minLength)} bytes`);
  }
  return value;
}

/** Validate one `host[:port]` authority. Returns its lowercase spelling. */
function authority(value, field) {
  const entry = nonEmptyString(value, field).toLowerCase();
  if (/[\s/\\?#@]/u.test(entry)) fail(`${field} must be a bare host[:port] authority`);
  let hostname;
  let port;
  if (entry.startsWith("[")) {
    const end = entry.indexOf("]");
    if (end === -1) fail(`${field} has an unterminated IPv6 literal`);
    hostname = entry.slice(1, end);
    const rest = entry.slice(end + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) fail(`${field} has trailing characters after the IPv6 literal`);
      port = rest.slice(1);
    }
  } else {
    const first = entry.indexOf(":");
    const last = entry.lastIndexOf(":");
    if (first !== last) fail(`${field} must bracket an IPv6 literal`);
    if (first === -1) hostname = entry;
    else {
      hostname = entry.slice(0, first);
      port = entry.slice(first + 1);
    }
  }
  if (hostname === "") fail(`${field} has no hostname`);
  if (port !== undefined && (!/^[0-9]+$/u.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    fail(`${field} has an invalid port`);
  }
  if (port === undefined) return hostname.includes(":") ? `[${hostname}]` : hostname;
  return hostname.includes(":") ? `[${hostname}]:${port}` : `${hostname}:${port}`;
}

/** Validate one exact http(s) origin. */
function origin(value, field) {
  const entry = nonEmptyString(value, field);
  if (entry === "*" || entry === "null") fail(`${field} must name an explicit http(s) origin`);
  let parsed;
  try {
    parsed = new URL(entry);
  } catch {
    fail(`${field} contains an invalid origin ${JSON.stringify(entry)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail(`${field} must use http or https`);
  }
  if (parsed.origin !== entry) fail(`${field} must be an origin without path, query, fragment or credentials`);
  return parsed.origin;
}

function protocol(value, field) {
  const entry = value === undefined || value === null ? "http" : nonEmptyString(value, field);
  if (entry !== "http" && entry !== "https") fail(`${field} must be "http" or "https"`);
  return `${entry}:`;
}

function formatHost(host) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * Resolve and validate the plugin row.
 * @param raw - row configuration.
 * @param env - process environment, injectable for tests.
 * @returns normalized configuration.
 */
export function loadConfig(raw = {}, env = process.env) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    fail("config must be an object");
  }

  const bindHost = nonEmptyString(
    raw.bind?.host ?? env.CLIENT_GATEWAY_HOST ?? "127.0.0.1",
    "bind.host",
  );
  const bindPort = integer(
    raw.bind?.port ?? env.CLIENT_GATEWAY_PORT,
    "bind.port",
    { min: 0, max: 65535, fallback: 3090 },
  );

  const upstreamHost = nonEmptyString(
    raw.upstream?.host ?? env.CLIENT_GATEWAY_UPSTREAM_HOST,
    "upstream.host",
  );
  const upstreamPort = integer(
    raw.upstream?.port ?? env.CLIENT_GATEWAY_UPSTREAM_PORT,
    "upstream.port",
    { min: 1, max: 65535, fallback: 3080 },
  );
  const upstreamProtocol = protocol(
    raw.upstream?.protocol ?? env.CLIENT_GATEWAY_UPSTREAM_PROTOCOL,
    "upstream.protocol",
  );
  const upstreamAuthority = `${formatHost(upstreamHost)}:${String(upstreamPort)}`;

  const allowedHosts = stringList(raw.allowedHosts, "allowedHosts") ??
    envList(env, "CLIENT_GATEWAY_ALLOWED_HOSTS");
  if (allowedHosts === undefined || allowedHosts.length === 0) {
    fail("allowedHosts (or CLIENT_GATEWAY_ALLOWED_HOSTS) is required and must not be empty");
  }
  const normalizedHosts = allowedHosts.map((entry) => authority(entry, "allowedHosts"));

  const allowedOrigins = stringList(raw.allowedOrigins, "allowedOrigins") ??
    envList(env, "CLIENT_GATEWAY_ALLOWED_ORIGINS");
  if (allowedOrigins === undefined) {
    fail("allowedOrigins (or CLIENT_GATEWAY_ALLOWED_ORIGINS) is required; use [] for native-only access");
  }
  const normalizedOrigins = allowedOrigins.map((entry) => origin(entry, "allowedOrigins"));

  const rpcAllowlist = stringList(raw.rpcAllowlist, "rpcAllowlist") ??
    envList(env, "CLIENT_GATEWAY_RPC_ALLOWLIST");
  const ownerRouteAllowlist = stringList(raw.ownerRouteAllowlist, "ownerRouteAllowlist") ??
    envList(env, "CLIENT_GATEWAY_OWNER_ROUTE_ALLOWLIST");
  try {
    validateAllowlist(rpcAllowlist, "rpcAllowlist");
    validateAllowlist(ownerRouteAllowlist, "ownerRouteAllowlist");
  } catch (error) {
    fail(error instanceof Error ? error.message.replace(/^client-gateway: /u, "") : String(error));
  }

  const ownerAuth = raw.ownerAuth ?? {};
  const ownerSecret = resolveSecret(
    ownerAuth,
    env,
    "secret",
    "secretEnv",
    "CLIENT_GATEWAY_OWNER_SECRET",
    { minLength: 16, required: false },
  );
  const allowLaunchToken = boolean(ownerAuth.allowLaunchToken, "ownerAuth.allowLaunchToken", false);
  if (ownerSecret === undefined && !allowLaunchToken) {
    fail("ownerAuth.secret, ownerAuth.secretEnv or ownerAuth.allowLaunchToken is required");
  }

  const tokenConfig = raw.token ?? {};
  const signingSecret = resolveSecret(
    tokenConfig,
    env,
    "signingSecret",
    "signingSecretEnv",
    "CLIENT_GATEWAY_TOKEN_SECRET",
    { minLength: 32, required: true },
  );
  const accessTtlSeconds = integer(
    tokenConfig.accessTtlSeconds,
    "token.accessTtlSeconds",
    { min: 1, max: 2_147_483_647, fallback: 900 },
  );
  const refreshTtlSeconds = integer(
    tokenConfig.refreshTtlSeconds,
    "token.refreshTtlSeconds",
    { min: 1, max: 2_147_483_647, fallback: 30 * 24 * 60 * 60 },
  );

  const pairingConfig = raw.pairing ?? {};
  const pairingTtlSeconds = integer(
    pairingConfig.ttlSeconds ?? env.CLIENT_GATEWAY_PAIRING_TTL_SECONDS,
    "pairing.ttlSeconds",
    { min: 1, max: 86_400, fallback: 300 },
  );
  const pairingDefaultScopesRaw =
    pairingConfig.defaultScopes ?? envList(env, "CLIENT_GATEWAY_PAIRING_DEFAULT_SCOPES");
  let pairingDefaultScopes;
  try {
    pairingDefaultScopes = validatePairingDefaultScopes(
      pairingDefaultScopesRaw === undefined ? [...DEFAULT_PAIRING_SCOPES] : pairingDefaultScopesRaw,
    );
  } catch (error) {
    fail(error instanceof Error ? error.message.replace(/^client-gateway: /u, "") : String(error));
  }
  const pairingGatewayUrlRaw = optionalString(
    pairingConfig.gatewayUrl ?? env.CLIENT_GATEWAY_PAIRING_GATEWAY_URL,
    "pairing.gatewayUrl",
  );
  const pairingGatewayUrl =
    pairingGatewayUrlRaw === undefined ? undefined : origin(pairingGatewayUrlRaw, "pairing.gatewayUrl");

  const cookies = raw.cookies ?? {};
  const cookieSecure = boolean(cookies.secure, "cookies.secure", false);
  const cookieSameSite = cookies.sameSite ?? "Strict";
  if (!["Strict", "Lax", "None"].includes(cookieSameSite)) {
    fail("cookies.sameSite must be Strict, Lax or None");
  }
  if (cookieSameSite === "None" && !cookieSecure) {
    fail("cookies.sameSite None requires cookies.secure true");
  }

  const auditPathRaw = nonEmptyString(
    raw.audit?.path ?? env.CLIENT_GATEWAY_AUDIT_PATH,
    "audit.path",
  );
  const auditPath = resolve(auditPathRaw);
  const statePath = resolve(
    optionalString(raw.state?.path ?? env.CLIENT_GATEWAY_STATE_PATH, "state.path") ??
      `${dirname(auditPath)}/client-gateway-state.json`,
  );
  if (statePath === auditPath) fail("state.path must not be the audit log path");

  const rateLimit = raw.rateLimit ?? {};
  const resolvedRateLimit = {
    windowMs: integer(rateLimit.windowMs, "rateLimit.windowMs", { min: 1, fallback: 60_000 }),
    maxRequests: integer(rateLimit.maxRequests, "rateLimit.maxRequests", { min: 1, fallback: 600 }),
    authWindowMs: integer(rateLimit.authWindowMs, "rateLimit.authWindowMs", { min: 1, fallback: 60_000 }),
    authMaxRequests: integer(rateLimit.authMaxRequests, "rateLimit.authMaxRequests", { min: 1, fallback: 20 }),
    wsMaxConnections: integer(rateLimit.wsMaxConnections, "rateLimit.wsMaxConnections", { min: 1, fallback: 32 }),
  };

  const ws = raw.ws ?? {};
  const maxFrameBytes = integer(ws.maxFrameBytes, "ws.maxFrameBytes", { min: 1024, fallback: 8 * 1024 * 1024 });
  const maxMessageBytes = integer(ws.maxMessageBytes, "ws.maxMessageBytes", { min: 1024, fallback: 8 * 1024 * 1024 });

  const pushConfig = raw.push ?? {};
  const pushTtlSeconds = integer(
    pushConfig.ttlSeconds ?? env.CLIENT_GATEWAY_PUSH_TTL_SECONDS,
    "push.ttlSeconds",
    { min: 1, max: 2_147_483_647, fallback: 30 * 24 * 60 * 60 },
  );
  const pushMaxSubscriptionsPerSession = integer(
    pushConfig.maxSubscriptionsPerSession ?? env.CLIENT_GATEWAY_PUSH_MAX_SUBSCRIPTIONS_PER_SESSION,
    "push.maxSubscriptionsPerSession",
    { min: 1, max: 100, fallback: 8 },
  );
  const fcmConfig = pushConfig.fcm ?? {};
  const fcmCredentialsFile = optionalString(
    fcmConfig.credentialsFile ?? env.CLIENT_GATEWAY_FCM_CREDENTIALS_FILE,
    "push.fcm.credentialsFile",
  );
  const fcmProjectId = optionalString(
    fcmConfig.projectId ?? env.CLIENT_GATEWAY_FCM_PROJECT_ID,
    "push.fcm.projectId",
  );
  const unifiedPushConfig = pushConfig.unifiedpush ?? {};
  if (typeof unifiedPushConfig !== "object" || Array.isArray(unifiedPushConfig)) {
    fail("push.unifiedpush must be an object");
  }
  const unifiedPushAllowedHostsRaw =
    stringList(unifiedPushConfig.allowedHosts, "push.unifiedpush.allowedHosts") ??
    envList(env, "CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS") ??
    [];
  const unifiedPushAllowedHosts = unifiedPushAllowedHostsRaw.map((entry) =>
    authority(entry, "push.unifiedpush.allowedHosts"),
  );
  const observerConfig = pushConfig.observer ?? {};
  if (typeof observerConfig !== "object" || Array.isArray(observerConfig)) {
    fail("push.observer must be an object");
  }
  const pushObserverEnabled = envBoolean(
    observerConfig.enabled ?? env.CLIENT_GATEWAY_PUSH_OBSERVER_ENABLED,
    "push.observer.enabled",
    false,
  );
  const pushObserverUpdatePollMs = integer(
    observerConfig.updatePollMs,
    "push.observer.updatePollMs",
    { min: 100, max: 86_400_000, fallback: 30_000 },
  );
  const pushObserverSessionRefreshMs = integer(
    observerConfig.sessionRefreshMs,
    "push.observer.sessionRefreshMs",
    { min: 100, max: 86_400_000, fallback: 15_000 },
  );
  const pushObserverReconnectBaseMs = integer(
    observerConfig.reconnectBaseMs,
    "push.observer.reconnectBaseMs",
    { min: 10, max: 600_000, fallback: 1_000 },
  );
  const pushObserverReconnectMaxMs = integer(
    observerConfig.reconnectMaxMs,
    "push.observer.reconnectMaxMs",
    { min: 10, max: 3_600_000, fallback: 60_000 },
  );
  if (pushObserverReconnectMaxMs < pushObserverReconnectBaseMs) {
    fail("push.observer.reconnectMaxMs must not be less than push.observer.reconnectBaseMs");
  }
  const pushObserverMaxPermissionStreams = integer(
    observerConfig.maxPermissionStreams,
    "push.observer.maxPermissionStreams",
    { min: 1, max: 1_000, fallback: 64 },
  );

  const upstreamLaunchToken = resolveSecret(
    raw.upstream ?? {},
    env,
    "launchToken",
    "launchTokenEnv",
    "CLIENT_GATEWAY_DSH_LAUNCH_TOKEN",
    { minLength: 1, required: false },
  );
  const upstreamLaunchTokenFile = optionalString(
    raw.upstream?.launchTokenFile ?? env.CLIENT_GATEWAY_DSH_LAUNCH_TOKEN_FILE,
    "upstream.launchTokenFile",
  );
  const upstreamOwnerCookie = resolveSecret(
    raw.upstream ?? {},
    env,
    "ownerCookie",
    "ownerCookieEnv",
    "CLIENT_GATEWAY_DSH_OWNER_COOKIE",
    { minLength: 1, required: false },
  );
  const upstreamRejectUnauthorized = boolean(
    raw.upstream?.rejectUnauthorized,
    "upstream.rejectUnauthorized",
    true,
  );
  const upstreamCaFile = optionalString(raw.upstream?.caFile, "upstream.caFile");

  const elevationConfig = raw.elevation ?? {};
  const elevationEnabled = envBoolean(
    elevationConfig.enabled ?? env.CLIENT_GATEWAY_ELEVATION_ENABLED,
    "elevation.enabled",
    false,
  );
  const elevationRequestTtlSeconds = integer(
    elevationConfig.requestTtlSeconds,
    "elevation.requestTtlSeconds",
    { min: 1, max: 86_400, fallback: 600 },
  );
  const elevationGrantTtlSeconds = integer(
    elevationConfig.grantTtlSeconds,
    "elevation.grantTtlSeconds",
    { min: 1, max: 86_400, fallback: 900 },
  );
  const elevationMaxGrantTtlSeconds = integer(
    elevationConfig.maxGrantTtlSeconds,
    "elevation.maxGrantTtlSeconds",
    { min: 1, max: 86_400, fallback: 3600 },
  );
  if (elevationGrantTtlSeconds > elevationMaxGrantTtlSeconds) {
    fail("elevation.grantTtlSeconds must not exceed elevation.maxGrantTtlSeconds");
  }
  return {
    bind: { host: bindHost, port: bindPort },
    upstream: {
      protocol: upstreamProtocol,
      host: upstreamHost,
      port: upstreamPort,
      authority: upstreamAuthority,
      origin: `${upstreamProtocol}//${upstreamAuthority}`,
      launchToken: upstreamLaunchToken,
      launchTokenFile: upstreamLaunchTokenFile,
      ownerCookie: upstreamOwnerCookie,
      rejectUnauthorized: upstreamRejectUnauthorized,
      caFile: upstreamCaFile,
    },
    allowedHosts: normalizedHosts,
    allowedOrigins: normalizedOrigins,
    rpcAllowlist,
    ownerRouteAllowlist,
    ownerAuth: {
      secret: ownerSecret,
      allowLaunchToken,
    },
    token: {
      signingSecret,
      accessTtlSeconds,
      refreshTtlSeconds,
    },
    pairing: {
      ttlSeconds: pairingTtlSeconds,
      gatewayUrl: pairingGatewayUrl,
      defaultScopes: pairingDefaultScopes,
    },
    cookies: {
      secure: cookieSecure,
      sameSite: cookieSameSite,
    },
    rateLimit: resolvedRateLimit,
    ws: {
      maxFrameBytes,
      maxMessageBytes,
    },
    push: {
      ttlSeconds: pushTtlSeconds,
      maxSubscriptionsPerSession: pushMaxSubscriptionsPerSession,
      fcm: {
        credentialsFile: fcmCredentialsFile,
        projectId: fcmProjectId,
      },
      unifiedpush: {
        allowedHosts: unifiedPushAllowedHosts,
      },
      observer: {
        enabled: pushObserverEnabled,
        updatePollMs: pushObserverUpdatePollMs,
        sessionRefreshMs: pushObserverSessionRefreshMs,
        reconnectBaseMs: pushObserverReconnectBaseMs,
        reconnectMaxMs: pushObserverReconnectMaxMs,
        maxPermissionStreams: pushObserverMaxPermissionStreams,
      },
    },
    audit: { path: auditPath },
    state: { path: statePath },
    elevation: {
      enabled: elevationEnabled,
      requestTtlSeconds: elevationRequestTtlSeconds,
      grantTtlSeconds: elevationGrantTtlSeconds,
      maxGrantTtlSeconds: elevationMaxGrantTtlSeconds,
    },
    debug: raw.debug === true,
  };
}
