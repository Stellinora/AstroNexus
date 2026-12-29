/**
 * The independent client-gateway listener.
 *
 * Routes:
 *   POST /client/auth/login, /refresh, /logout
 *   GET  /client/auth/me
 *   GET/POST /client/auth/pairing, POST /client/auth/pairing/revoke
 *   GET /client/auth/sessions, POST /client/auth/sessions/revoke
 *   ANY  /api/<allowlisted method or file route>
 *   ANY  /_astronexus/<allowlisted owner route>
 *   WS   /api/remote.mux (allowlisted `open` frames only)
 *
 * Everything else is a 404. The listener never serves the DSH Web UI and never
 * relays a request without an allowlist match and an upstream owner session.
 *
 * @module @astronexus/dsh-plugin-client-gateway/server
 */

import http from "node:http";
import { TextDecoder } from "node:util";

import { AuditLog } from "./audit.js";
import { COOKIE, CSRF_HEADER, TokenError, TokenStore, authenticate, newCsrfToken, ownerSecretMatches } from "./auth.js";
import { compileOwnerRouteAllowlist, compileRpcAllowlist, deniedDeviceEndpoint } from "./allowlist.js";
import { loadConfig } from "./config.js";
import {
  GatewayError,
  clearCookie,
  forwardRequestHeaders,
  forwardResponseHeaders,
  parseCookies,
  readJsonBody,
  requestId,
  sendError,
  sendJson,
  serializeCookie,
} from "./http.js";
import { RateLimiter } from "./rate-limit.js";
import { pairingQrPayload } from "./pairing.js";
import { checkSource, corsHeaders, preflightHeaders } from "./policy.js";
import { PushOutbox } from "./push-outbox.js";
import { PushObserver } from "./push-observer.js";
import { FcmPushProvider, PushProviderRegistry, UnifiedPushProvider } from "./push-providers.js";
import { PushRegistry } from "./push-registry.js";
import { PushStreamRegistry } from "./push-stream.js";
import {
  ScopeError,
  allowsScopes,
  normalizeLabel,
  parseScopes,
  requiredScopesForOwnerRoute,
  requiredScopesForRpc,
} from "./scopes.js";
import { UpstreamAuthError, UpstreamSession } from "./upstream.js";
import {
  WebSocketFrameParser,
  WebSocketProtocolError,
  acceptKey,
  closeFrame,
  validateClientMuxMessage,
} from "./ws.js";

const AUTH_PREFIX = "/client/auth";
const PUSH_PREFIX = "/client/push";
const API_PREFIX = "/api/";
const OWNER_PREFIX = "/_astronexus/";
const MUX_PATH = "/api/remote.mux";
const MAX_AUTH_BODY_BYTES = 64 * 1024;
const MAX_PENDING_ELEVATION_REQUESTS = 5;
const MAX_ELEVATION_REASON_LENGTH = 512;
const ELEVATION_STATUSES = new Set(["pending", "approved", "denied", "expired", "revoked", "active"]);
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });

function jsonObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new GatewayError(400, "gateway/bad-request", "request body must be a JSON object");
  }
  return value;
}

function requireJson(req) {
  const type = String(req.headers["content-type"] ?? "").split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    throw new GatewayError(415, "gateway/unsupported-media-type", "content-type must be application/json");
  }
}

async function readAuthBody(req, { required = true } = {}) {
  const length = Number(req.headers["content-length"] ?? "0");
  const hasBody = length > 0 || req.headers["transfer-encoding"] !== undefined;
  if (!required && !hasBody) return {};
  requireJson(req);
  return jsonObject(await readJsonBody(req, MAX_AUTH_BODY_BYTES));
}

function sameSecret(left, right) {
  return typeof left === "string" && typeof right === "string" && left !== "" && ownerSecretMatches(left, right);
}

function pathPartOf(rawUrl) {
  const at = rawUrl.indexOf("?");
  return at === -1 ? rawUrl : rawUrl.slice(0, at);
}

function decodePathId(pathname, prefix) {
  if (!pathname.startsWith(prefix)) return undefined;
  const raw = pathname.slice(prefix.length);
  if (raw === "" || raw.includes("/")) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function unsafeRawPath(rawUrl) {
  const path = pathPartOf(rawUrl);
  if (path.length > 8192) return true;
  if (path.includes("\\") || path.includes("\0") || path.includes("//")) return true;
  if (path.includes("..")) return true;
  if (/%2e|%2f|%5c|%00|%25/iu.test(path)) return true;
  return false;
}

function isSse(headers) {
  const type = headers["content-type"];
  return typeof type === "string" && type.toLowerCase().startsWith("text/event-stream");
}

function remoteAddress(req) {
  return req.socket.remoteAddress ?? "unknown";
}

function authErrorStatus(error) {
  if (error instanceof UpstreamAuthError) {
    return error.code === "gateway/invalid-owner-credential" ? 401 : 503;
  }
  return 503;
}

function errorResponse(error) {
  if (error instanceof TokenError) {
    return { status: 401, code: error.code, message: error.message };
  }
  if (error instanceof ScopeError) {
    return { status: 400, code: error.code, message: error.message };
  }
  if (error instanceof GatewayError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.requiredScopes === undefined ? {} : { requiredScopes: error.requiredScopes }),
    };
  }
  if (error instanceof UpstreamAuthError) {
    return { status: authErrorStatus(error), code: error.code, message: error.message };
  }
  return { status: 500, code: "gateway/internal", message: "internal gateway error" };
}

/** Start one gateway listener. */
export async function startGateway(rawConfig = {}, { env = process.env, now = Date.now, log = () => {}, providers } = {}) {
  const config = loadConfig(rawConfig, env);
  const audit = new AuditLog(config.audit.path, { now, log });
  const tokenStore = new TokenStore({
    signingSecret: config.token.signingSecret,
    accessTtlSeconds: config.token.accessTtlSeconds,
    refreshTtlSeconds: config.token.refreshTtlSeconds,
    statePath: config.state.path,
    pairingTtlSeconds: config.pairing.ttlSeconds,
    defaultPairingScopes: config.pairing.defaultScopes,
    elevationEnabled: config.elevation.enabled,
    elevationRequestTtlSeconds: config.elevation.requestTtlSeconds,
    elevationGrantTtlSeconds: config.elevation.grantTtlSeconds,
    elevationMaxGrantTtlSeconds: config.elevation.maxGrantTtlSeconds,
    onElevationAudit: (entry) => audit.record({ principal: "owner", ...entry }),
    now,
    log,
  });
  const pushProviders = new PushProviderRegistry(
    providers ?? [
      new FcmPushProvider({
        credentialsFile: config.push.fcm.credentialsFile,
        projectId: config.push.fcm.projectId,
        log,
      }),
      new UnifiedPushProvider({
        allowedHosts: config.push.unifiedpush.allowedHosts,
        log,
      }),
    ],
  );
  const pushRegistry = new PushRegistry({
    tokenStore,
    providers: pushProviders,
    now,
    ttlMs: config.push.ttlSeconds * 1000,
    maxSubscriptionsPerSession: config.push.maxSubscriptionsPerSession,
  });
  const pushStreams = new PushStreamRegistry();
  const pushOutbox = new PushOutbox({
    registry: pushRegistry,
    providers: pushProviders,
    streams: pushStreams,
    audit,
    now,
    log,
  });
  const upstream = UpstreamSession.create(config.upstream, { now, log });
  const pushObserver = new PushObserver({
    upstream,
    outbox: pushOutbox,
    now,
    log,
    config: config.push.observer,
  });
  const rpcAllowed = compileRpcAllowlist(config.rpcAllowlist);
  const ownerAllowed = compileOwnerRouteAllowlist(config.ownerRouteAllowlist);
  const limiter = new RateLimiter({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.maxRequests,
    now,
  });
  const authLimiter = new RateLimiter({
    windowMs: config.rateLimit.authWindowMs,
    max: config.rateLimit.authMaxRequests,
    now,
  });
  const wsCounts = new Map();
  const upgradedSockets = new Set();

  const cookiesFor = (pair, csrf) => [
    serializeCookie(COOKIE.access, pair.accessToken, {
      maxAgeSeconds: pair.expiresIn,
      httpOnly: true,
      secure: config.cookies.secure,
      sameSite: config.cookies.sameSite,
    }),
    serializeCookie(COOKIE.refresh, pair.refreshToken, {
      maxAgeSeconds: pair.refreshExpiresIn,
      httpOnly: true,
      secure: config.cookies.secure,
      sameSite: config.cookies.sameSite,
    }),
    serializeCookie(COOKIE.csrf, csrf, {
      maxAgeSeconds: pair.refreshExpiresIn,
      httpOnly: false,
      secure: config.cookies.secure,
      sameSite: config.cookies.sameSite,
    }),
  ];
  const clearCookies = () => [
    clearCookie(COOKIE.access, { secure: config.cookies.secure, sameSite: config.cookies.sameSite }),
    clearCookie(COOKIE.refresh, { secure: config.cookies.secure, sameSite: config.cookies.sameSite }),
    clearCookie(COOKIE.csrf, { secure: config.cookies.secure, sameSite: config.cookies.sameSite }),
  ];

  const tokenPayload = (pair) => ({
    ok: true,
    tokenType: "Bearer",
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
    expiresIn: pair.expiresIn,
    refreshExpiresIn: pair.refreshExpiresIn,
    csrfToken: pair.csrfToken,
    owner: { id: "owner" },
    sessionId: pair.sessionId,
    scopes: pair.scopes,
  });

  const issueSession = ({ creator, sessionId, scopes, label } = {}) => {
    const pair = tokenStore.issuePair({ creator, sessionId, scopes, label });
    const csrf = newCsrfToken();
    return { ...pair, csrfToken: csrf };
  };

  const requireCsrf = (req, cookies) => {
    const header = req.headers[CSRF_HEADER];
    const cookie = cookies.get(COOKIE.csrf);
    if (!sameSecret(typeof header === "string" ? header : "", cookie)) {
      throw new GatewayError(403, "gateway/csrf-required", "a matching CSRF token is required");
    }
  };

  const requireOrigin = (origin) => {
    if (origin === undefined) {
      throw new GatewayError(403, "gateway/origin-required", "an allowed Origin is required for this request");
    }
  };

  const ownerAccess = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const access = authenticate(req.headers, cookies, tokenStore);
    if (access === undefined) throw new GatewayError(401, "gateway/unauthorized", "authentication is required");
    return { access, cookies };
  };

  const scopesOf = (access) => tokenStore.accessScopes(access.payload);

  const requireScopes = (access, required, { ownerOnly = false } = {}) => {
    const scopes = scopesOf(access);
    if (!allowsScopes(scopes, required)) {
      const code = ownerOnly ? "gateway/owner-scope-required" : "gateway/insufficient-scope";
      throw new GatewayError(403, code, "the credential does not have the required scope", {
        requiredScopes: required,
      });
    }
    return scopes;
  };

  const requireOwner = (access) => requireScopes(access, ["owner"], { ownerOnly: true });

  const sessionIdOf = (access) => {
    const sid = access.payload.sid;
    return typeof sid === "string" && sid !== "" ? sid : undefined;
  };

  const requireOwnerMutation = (req, origin, access, cookies) => {
    if (access.kind === "cookie" && UNSAFE_METHODS.has(req.method ?? "")) {
      requireOrigin(origin);
      requireCsrf(req, cookies);
    }
  };

  const requireElevationEnabled = () => {
    if (!config.elevation.enabled) {
      throw new GatewayError(403, "gateway/elevation-disabled", "elevation is disabled");
    }
  };

  const normalizeElevationReason = (value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") {
      throw new GatewayError(400, "gateway/bad-request", "reason must be a string");
    }
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    return [...trimmed].slice(0, MAX_ELEVATION_REASON_LENGTH).join("");
  };

  const auditElevationDenied = (auditBase, access, event, reason, fields = {}) => {
    audit.record({
      ...auditBase,
      event,
      outcome: "denied",
      reason,
      principal: "owner",
      auth: access.kind,
      ...fields,
    });
  };

  const pushSessionId = (access) => {
    const sid = access.payload.sid;
    if (typeof sid !== "string" || sid === "") {
      throw new GatewayError(400, "gateway/push-session-required", "an access token with a session is required");
    }
    return sid;
  };

  async function login(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const body = await readAuthBody(req);
    if (Object.hasOwn(body, "scopes")) {
      throw new GatewayError(400, "gateway/scope-not-requestable", "login does not accept client-supplied scopes");
    }
    const hasLaunchToken = typeof body.launchToken === "string" && body.launchToken !== "";
    const hasOwnerSecret = typeof body.ownerSecret === "string" && body.ownerSecret !== "";
    const hasPairingCode = typeof body.pairingCode === "string" && body.pairingCode !== "";
    const credentials = [hasLaunchToken, hasOwnerSecret, hasPairingCode].filter(Boolean).length;
    if (credentials !== 1) {
      throw new GatewayError(
        400,
        "gateway/bad-request",
        "provide exactly one of launchToken, ownerSecret or pairingCode",
      );
    }
    let pairingRecord;
    let creator;
    let sessionScopes;
    let sessionLabel;
    if (hasLaunchToken) {
      if (!config.ownerAuth.allowLaunchToken) {
        throw new GatewayError(403, "gateway/launch-token-disabled", "launch-token login is disabled");
      }
      await upstream.authenticateLaunchToken(body.launchToken);
      creator = { kind: "owner", auth: "launch-token" };
      sessionScopes = ["owner"];
    } else if (hasOwnerSecret) {
      if (config.ownerAuth.secret === undefined || !ownerSecretMatches(config.ownerAuth.secret, body.ownerSecret)) {
        throw new GatewayError(401, "gateway/invalid-owner-credential", "invalid owner credential");
      }
      try {
        await upstream.ensure();
      } catch {
        throw new GatewayError(503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
      }
      creator = { kind: "owner", auth: "owner-secret" };
      sessionScopes = ["owner"];
    } else {
      const status = tokenStore.pairingStatus(body.pairingCode);
      if (status.status !== "active") {
        audit.record({
          ...auditBase,
          event: "pairing.use",
          outcome: "denied",
          reason: "gateway/invalid-pairing-code",
          auth: "pairing-code",
          ...(status.record === undefined ? {} : { pairingId: status.record.id }),
        });
        throw new GatewayError(401, "gateway/invalid-pairing-code", "pairing code is invalid or expired");
      }
      try {
        await upstream.ensure();
      } catch {
        throw new GatewayError(503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
      }
      const consumed = tokenStore.consumePairingCode(body.pairingCode);
      if (!consumed.ok) {
        audit.record({
          ...auditBase,
          event: "pairing.use",
          outcome: "denied",
          reason: "gateway/invalid-pairing-code",
          auth: "pairing-code",
          ...(consumed.record === undefined ? {} : { pairingId: consumed.record.id }),
        });
        throw new GatewayError(401, "gateway/invalid-pairing-code", "pairing code is invalid or expired");
      }
      pairingRecord = consumed.record;
      sessionScopes = pairingRecord.scopes;
      sessionLabel = pairingRecord.label ?? undefined;
      creator = { kind: "pairing", auth: "pairing-code", pairingId: pairingRecord.id };
    }
    const pair = issueSession({ creator, scopes: sessionScopes, label: sessionLabel });
    audit.record({
      ...auditBase,
      event: "auth.login",
      outcome: "ok",
      principal: "owner",
      auth: hasLaunchToken ? "launch-token" : hasOwnerSecret ? "owner-secret" : "pairing-code",
      sessionId: pair.sessionId,
      scopes: pair.scopes,
      ...(pairingRecord === undefined ? {} : { pairingId: pairingRecord.id }),
    });
    if (pairingRecord !== undefined) {
      audit.record({
        ...auditBase,
        event: "pairing.use",
        outcome: "ok",
        principal: "owner",
        auth: "pairing-code",
        pairingId: pairingRecord.id,
        sessionId: pair.sessionId,
        scopes: pair.scopes,
      });
    }
    sendJson(res, 200, tokenPayload(pair), {
      ...(origin === undefined ? {} : corsHeaders(origin)),
      "set-cookie": cookiesFor(pair, pair.csrfToken),
    });
  }

  async function refresh(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const body = await readAuthBody(req);
    if (Object.hasOwn(body, "scopes")) {
      throw new GatewayError(400, "gateway/scope-not-requestable", "refresh does not accept client-supplied scopes");
    }
    const cookies = parseCookies(req.headers.cookie);
    const bodyToken = typeof body.refreshToken === "string" && body.refreshToken !== "" ? body.refreshToken : undefined;
    const token = bodyToken ?? cookies.get(COOKIE.refresh);
    if (token === undefined) {
      throw new GatewayError(401, "gateway/invalid-refresh-token", "refresh token is required");
    }
    if (bodyToken === undefined) {
      requireOrigin(origin);
      requireCsrf(req, cookies);
    }
    const record = tokenStore.consumeRefresh(token);
    const pair = issueSession({
      sessionId: record.sessionId,
      creator: { kind: "owner", auth: "refresh" },
    });
    audit.record({
      ...auditBase,
      event: "auth.refresh",
      outcome: "ok",
      principal: "owner",
      auth: "refresh",
      sessionId: pair.sessionId,
      scopes: pair.scopes,
    });
    sendJson(res, 200, tokenPayload(pair), {
      ...(origin === undefined ? {} : corsHeaders(origin)),
      "set-cookie": cookiesFor(pair, pair.csrfToken),
    });
  }

  async function logout(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const body = await readAuthBody(req, { required: false });
    const cookies = parseCookies(req.headers.cookie);
    let access;
    try {
      access = authenticate(req.headers, cookies, tokenStore);
    } catch {
      access = undefined;
    }
    const bodyToken = typeof body.refreshToken === "string" && body.refreshToken !== "" ? body.refreshToken : undefined;
    const refreshToken = bodyToken ?? cookies.get(COOKIE.refresh);
    if (access === undefined && refreshToken === undefined) {
      throw new GatewayError(401, "gateway/unauthorized", "an access or refresh token is required");
    }
    let refreshRecord;
    if (refreshToken !== undefined) {
      try {
        refreshRecord = tokenStore.validateRefresh(refreshToken);
      } catch (error) {
        if (access === undefined) throw error;
      }
    }
    const cookieAuth = access?.kind === "cookie" || (access === undefined && bodyToken === undefined);
    if (cookieAuth) {
      requireOrigin(origin);
      requireCsrf(req, cookies);
    }
    const all = body.all === true;
    if (all) {
      let logoutScopes;
      if (access !== undefined) {
        logoutScopes = scopesOf(access);
      } else if (typeof refreshRecord?.sessionId === "string") {
        logoutScopes = tokenStore.sessionScopesById(refreshRecord.sessionId) ?? ["owner"];
      } else {
        // Legacy refresh tokens without a session id predate scopes.
        logoutScopes = ["owner"];
      }
      if (!allowsScopes(logoutScopes, ["owner"])) {
        throw new GatewayError(403, "gateway/owner-scope-required", "logout all requires the owner scope", {
          requiredScopes: ["owner"],
        });
      }
    }
    if (all) {
      const pushRemoved = pushRegistry.countAll();
      tokenStore.revokeAll();
      pushStreams.closeAll();
      audit.record({
        ...auditBase,
        event: "push.revoke",
        outcome: "ok",
        principal: "owner",
        auth: access?.kind ?? "refresh",
        reason: "logout-all",
        count: pushRemoved,
      });
    } else {
      const sessionIds = new Set();
      if (access !== undefined) {
        tokenStore.revokeAccess(access.payload);
        if (typeof access.payload.sid === "string") sessionIds.add(access.payload.sid);
      }
      if (refreshToken !== undefined) {
        const found = tokenStore.refreshRecord(refreshToken);
        if (typeof found?.record?.sessionId === "string") sessionIds.add(found.record.sessionId);
        tokenStore.revokeRefresh(refreshToken);
      }
      const pushRemoved = pushRegistry.countForSessions([...sessionIds]);
      for (const sessionId of sessionIds) tokenStore.revokeSession(sessionId);
      for (const sessionId of sessionIds) pushStreams.closeSession(sessionId);
      audit.record({
        ...auditBase,
        event: "push.revoke",
        outcome: "ok",
        principal: "owner",
        auth: access?.kind ?? "refresh",
        reason: "logout",
        count: pushRemoved,
        ...(sessionIds.size === 1 ? { sessionId: [...sessionIds][0] } : {}),
      });
    }
    audit.record({
      ...auditBase,
      event: "auth.logout",
      outcome: "ok",
      principal: "owner",
      auth: access?.kind ?? "refresh",
      reason: all ? "all" : "session",
    });
    sendJson(res, 200, { ok: true, revoked: true }, {
      ...(origin === undefined ? {} : corsHeaders(origin)),
      "set-cookie": clearCookies(),
    });
  }

  function me(req, res, origin, auditBase) {
    if (req.method !== "GET") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const cookies = parseCookies(req.headers.cookie);
    const access = authenticate(req.headers, cookies, tokenStore);
    if (access === undefined) throw new GatewayError(401, "gateway/unauthorized", "authentication is required");
    const scopes = scopesOf(access);
    const sessionId = sessionIdOf(access);
    const elevations =
      sessionId === undefined || scopes.includes("owner")
        ? []
        : tokenStore.elevationsForSession(sessionId);
    audit.record({
      ...auditBase,
      event: "auth.me",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      ...(sessionId === undefined ? {} : { sessionId }),
      scopes,
    });
    sendJson(res, 200, {
      ok: true,
      owner: { id: "owner" },
      auth: access.kind,
      expiresAt: access.payload.exp * 1000,
      scopes,
      sessionId: sessionId ?? null,
      elevations,
    }, origin === undefined ? {} : corsHeaders(origin));
  }

  function gatewayOrigin(req) {
    if (config.pairing.gatewayUrl !== undefined) return config.pairing.gatewayUrl;
    const host = req.headers.host;
    if (typeof host !== "string" || host === "") {
      throw new GatewayError(500, "gateway/internal", "gateway host is unavailable");
    }
    try {
      const parsed = new URL(`${config.cookies.secure ? "https" : "http"}://${host}`);
      return parsed.origin;
    } catch {
      throw new GatewayError(500, "gateway/internal", "gateway origin is invalid");
    }
  }

  async function pairingCollection(req, res, origin, auditBase) {
    if (req.method !== "GET" && req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    const callerScopes = requireOwner(access);
    let pairingScopes = config.pairing.defaultScopes;
    let pairingLabel;
    if (req.method === "POST") {
      const body = await readAuthBody(req, { required: false });
      requireOwnerMutation(req, origin, access, cookies);
      pairingLabel = normalizeLabel(body.label);
      if (Object.hasOwn(body, "scopes")) {
        pairingScopes = parseScopes(body.scopes);
        if (pairingScopes.includes("owner") && !(pairingScopes.length === 1 && pairingScopes[0] === "owner")) {
          throw new ScopeError("gateway/invalid-scope", "owner pairing scopes must be exactly [\"owner\"]");
        }
      }
    }
    if (req.method === "GET") {
      const pairingCodes = tokenStore.listPairingCodes();
      audit.record({
        ...auditBase,
        event: "pairing.list",
        outcome: "ok",
        principal: "owner",
        auth: access.kind,
        count: pairingCodes.length,
        scopes: callerScopes,
        ...(sessionIdOf(access) === undefined ? {} : { sessionId: sessionIdOf(access) }),
      });
      sendJson(res, 200, { ok: true, pairingCodes }, origin === undefined ? {} : corsHeaders(origin));
      return;
    }
    const gatewayUrl = gatewayOrigin(req);
    const created = tokenStore.createPairingCode({
      creator: { kind: "owner", auth: access.kind, principal: "owner" },
      scopes: pairingScopes,
      label: pairingLabel,
    });
    const qrPayload = pairingQrPayload(created.code, gatewayUrl);
    audit.record({
      ...auditBase,
      event: "pairing.create",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      pairingId: created.record.id,
      scopes: created.record.scopes,
      ...(sessionIdOf(access) === undefined ? {} : { sessionId: sessionIdOf(access) }),
    });
    sendJson(
      res,
      200,
      {
        ok: true,
        pairing: {
          id: created.record.id,
          code: created.code,
          qrPayload,
          createdAt: created.record.createdAt,
          expiresAt: created.record.expiresAt,
          expiresIn: config.pairing.ttlSeconds,
          scopes: created.record.scopes,
          label: created.record.label,
          createdBy: created.record.createdBy,
        },
      },
      origin === undefined ? {} : corsHeaders(origin),
    );
  }

  async function pairingRevoke(req, res, origin, auditBase, idFromPath) {
    if (idFromPath === undefined) {
      if (req.method !== "POST") throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    } else if (req.method !== "DELETE" && req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwner(access);
    requireOwnerMutation(req, origin, access, cookies);
    let id = idFromPath;
    if (id === undefined) {
      const body = await readAuthBody(req);
      id = typeof body.id === "string" ? body.id : undefined;
    }
    if (typeof id !== "string" || id === "") {
      throw new GatewayError(400, "gateway/bad-request", "pairing code id is required");
    }
    const result = tokenStore.revokePairingCode(id);
    if (result === undefined) {
      audit.record({
        ...auditBase,
        event: "pairing.revoke",
        outcome: "denied",
        reason: "gateway/pairing-code-not-found",
        principal: "owner",
        auth: access.kind,
        pairingId: id,
      });
      throw new GatewayError(404, "gateway/pairing-code-not-found", "pairing code not found");
    }
    audit.record({
      ...auditBase,
      event: "pairing.revoke",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      pairingId: id,
      reason: result.reason,
    });
    sendJson(
      res,
      200,
      {
        ok: true,
        revoked: result.revoked,
        ...(result.reason === "used" ? { reason: "used" } : {}),
        pairing: result.record,
      },
      origin === undefined ? {} : corsHeaders(origin),
    );
  }

  function sessionsCollection(req, res, origin, auditBase) {
    if (req.method !== "GET") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access } = ownerAccess(req);
    const scopes = requireScopes(access, ["admin"]);
    const sessions = tokenStore.listSessions();
    audit.record({
      ...auditBase,
      event: "session.list",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      count: sessions.length,
      scopes,
    });
    sendJson(res, 200, { ok: true, sessions }, origin === undefined ? {} : corsHeaders(origin));
  }

  async function sessionsRevoke(req, res, origin, auditBase, idFromPath) {
    if (idFromPath === undefined) {
      if (req.method !== "POST") throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    } else if (req.method !== "DELETE" && req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    const callerScopes = requireScopes(access, ["admin"]);
    requireOwnerMutation(req, origin, access, cookies);
    let id = idFromPath;
    let all = false;
    if (id === undefined) {
      const body = await readAuthBody(req, { required: false });
      id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
      all = body.all === true;
    }
    if (id !== undefined && all) {
      throw new GatewayError(400, "gateway/bad-request", "provide either a session id or all:true");
    }
    if (id === undefined && !all) {
      throw new GatewayError(400, "gateway/bad-request", "provide a session id or all:true");
    }
    if (all) {
      if (!allowsScopes(callerScopes, ["owner"])) {
        throw new GatewayError(403, "gateway/owner-scope-required", "revoking all sessions requires the owner scope", {
          requiredScopes: ["owner"],
        });
      }
    } else {
      const target = tokenStore.getSession(id);
      if (
        target !== undefined &&
        target.scopes.includes("owner") &&
        !allowsScopes(callerScopes, ["owner"])
      ) {
        throw new GatewayError(
          403,
          "gateway/owner-scope-required",
          "an admin cannot revoke an owner-scoped session",
          { requiredScopes: ["owner"] },
        );
      }
    }
    if (all) {
      const pushRemoved = pushRegistry.countAll();
      tokenStore.revokeAll();
      pushStreams.closeAll();
      audit.record({
        ...auditBase,
        event: "push.revoke",
        outcome: "ok",
        principal: "owner",
        auth: access.kind,
        reason: "session-revoke-all",
        count: pushRemoved,
      });
      audit.record({
        ...auditBase,
        event: "session.revoke",
        outcome: "ok",
        principal: "owner",
        auth: access.kind,
        reason: "all",
      });
      sendJson(res, 200, { ok: true, revoked: true, all: true }, origin === undefined ? {} : corsHeaders(origin));
      return;
    }
    const pushRemoved = pushRegistry.countForSession(id);
    const revoked = tokenStore.revokeSession(id);
    if (!revoked) {
      audit.record({
        ...auditBase,
        event: "session.revoke",
        outcome: "denied",
        reason: "gateway/session-not-found",
        principal: "owner",
        auth: access.kind,
        sessionId: id,
      });
      throw new GatewayError(404, "gateway/session-not-found", "session not found");
    }
    pushStreams.closeSession(id);
    const session = tokenStore.getSession(id);
    audit.record({
      ...auditBase,
      event: "push.revoke",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      reason: "session-revoke",
      count: pushRemoved,
      sessionId: id,
    });
    audit.record({
      ...auditBase,
      event: "session.revoke",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      reason: "session",
      sessionId: id,
    });
    sendJson(
      res,
      200,
      { ok: true, revoked: true, all: false, session },
      origin === undefined ? {} : corsHeaders(origin),
    );
  }

  async function sessionsScopes(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwner(access);
    requireOwnerMutation(req, origin, access, cookies);
    const body = await readAuthBody(req);
    const id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
    if (id === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "session id is required");
    }
    const scopes = parseScopes(body.scopes);
    const session = tokenStore.setSessionScopes(id, scopes);
    if (session === undefined) {
      audit.record({
        ...auditBase,
        event: "session.scope.update",
        outcome: "denied",
        reason: "gateway/session-not-found",
        principal: "owner",
        auth: access.kind,
        sessionId: id,
      });
      throw new GatewayError(404, "gateway/session-not-found", "session not found");
    }
    audit.record({
      ...auditBase,
      event: "session.scope.update",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId: id,
      scopes: session.scopes,
    });
    sendJson(res, 200, { ok: true, session }, origin === undefined ? {} : corsHeaders(origin));
  }

  async function elevationRequest(req, res, origin, auditBase) {
    requireElevationEnabled();
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwnerMutation(req, origin, access, cookies);
    const sessionId = sessionIdOf(access);
    if (sessionId === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "an authenticated session is required");
    }
    const body = await readAuthBody(req);
    const scopes = parseScopes(body.scopes);
    if (scopes.includes("owner")) {
      throw new GatewayError(400, "gateway/scope-not-requestable", "the owner scope cannot be requested");
    }
    const held = scopesOf(access);
    if (held.includes("owner")) {
      throw new GatewayError(400, "gateway/scope-not-requestable", "owner sessions cannot request elevation");
    }
    if (scopes.some((scope) => held.includes(scope))) {
      throw new GatewayError(400, "gateway/scope-not-requestable", "requested scopes are already held");
    }
    const pending = tokenStore.listElevationRequests({ sessionId, status: "pending" });
    if (pending.length >= MAX_PENDING_ELEVATION_REQUESTS) {
      throw new GatewayError(429, "gateway/rate-limited", "too many pending elevation requests");
    }
    const reason = normalizeElevationReason(body.reason);
    const request = tokenStore.createElevationRequest({ sessionId, scopes, reason });
    audit.record({
      ...auditBase,
      event: "elevation.request",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId,
      elevationRequestId: request.id,
      scopes: request.scopes,
      expiresAt: request.expiresAt,
    });
    sendJson(res, 200, { ok: true, request }, origin === undefined ? {} : corsHeaders(origin));
  }

  function elevationList(req, res, origin, auditBase) {
    requireElevationEnabled();
    if (req.method !== "GET") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access } = ownerAccess(req);
    const scopes = scopesOf(access);
    const sessionId = sessionIdOf(access);
    const isOwner = scopes.includes("owner");
    const parsed = new URL(req.url ?? "/", "http://gateway.invalid");
    const status = parsed.searchParams.get("status");
    if (status !== null && !ELEVATION_STATUSES.has(status)) {
      throw new GatewayError(400, "gateway/bad-request", "status is not a known elevation status");
    }
    if (!isOwner && sessionId === undefined) {
      sendJson(res, 200, { ok: true, requests: [], grants: [] }, origin === undefined ? {} : corsHeaders(origin));
      return;
    }
    const filterSessionId = isOwner ? undefined : sessionId;
    let requests = tokenStore.listElevationRequests({
      ...(filterSessionId === undefined ? {} : { sessionId: filterSessionId }),
      ...(status === null ? {} : { status }),
    });
    let grants = tokenStore.listElevationGrants(
      filterSessionId === undefined ? {} : { sessionId: filterSessionId },
    );
    if (status !== null) {
      if (status === "active") {
        requests = [];
      } else if (status !== "approved") {
        grants = [];
      }
    }
    audit.record({
      ...auditBase,
      event: "elevation.list",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      ...(sessionId === undefined ? {} : { sessionId }),
      count: requests.length + grants.length,
    });
    sendJson(res, 200, { ok: true, requests, grants }, origin === undefined ? {} : corsHeaders(origin));
  }

  async function elevationApprove(req, res, origin, auditBase) {
    requireElevationEnabled();
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwner(access);
    requireOwnerMutation(req, origin, access, cookies);
    const approverSessionId = sessionIdOf(access);
    if (approverSessionId === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "an owner session is required to approve elevation");
    }
    const body = await readAuthBody(req);
    const id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
    if (id === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "elevation request id is required");
    }
    const request = tokenStore.findElevationRequest(id);
    if (request === undefined) {
      auditElevationDenied(auditBase, access, "elevation.approve", "gateway/elevation-not-found", {
        approverSessionId,
        elevationRequestId: id,
      });
      throw new GatewayError(404, "gateway/elevation-not-found", "elevation request not found");
    }
    if (request.status !== "pending") {
      auditElevationDenied(auditBase, access, "elevation.approve", "gateway/elevation-not-pending", {
        approverSessionId,
        elevationRequestId: id,
        sessionId: request.sessionId,
      });
      throw new GatewayError(409, "gateway/elevation-not-pending", "elevation request is no longer pending");
    }
    if (request.sessionId === approverSessionId) {
      auditElevationDenied(auditBase, access, "elevation.approve", "gateway/elevation-self-approval", {
        approverSessionId,
        elevationRequestId: id,
        sessionId: request.sessionId,
      });
      throw new GatewayError(
        403,
        "gateway/elevation-self-approval",
        "a session cannot approve its own elevation request",
      );
    }
    let approvedScopes = request.scopes;
    if (Object.hasOwn(body, "scopes")) {
      approvedScopes = parseScopes(body.scopes);
      if (approvedScopes.includes("owner")) {
        throw new GatewayError(400, "gateway/scope-not-requestable", "the owner scope cannot be granted");
      }
      if (!approvedScopes.every((scope) => request.scopes.includes(scope))) {
        throw new GatewayError(
          400,
          "gateway/scope-not-requestable",
          "approved scopes must be a subset of the requested scopes",
        );
      }
    }
    let durationSeconds = config.elevation.grantTtlSeconds;
    if (body.durationSeconds !== undefined) {
      if (!Number.isSafeInteger(body.durationSeconds) || body.durationSeconds <= 0) {
        throw new GatewayError(400, "gateway/bad-request", "durationSeconds must be a positive integer");
      }
      durationSeconds = Math.min(body.durationSeconds, config.elevation.maxGrantTtlSeconds);
    }
    durationSeconds = Math.min(durationSeconds, config.elevation.maxGrantTtlSeconds);
    const result = tokenStore.approveElevationRequest({
      requestId: id,
      approverSessionId,
      scopes: approvedScopes,
      durationMs: durationSeconds * 1000,
    });
    if (result === undefined) {
      throw new GatewayError(409, "gateway/elevation-not-pending", "elevation request is no longer pending");
    }
    audit.record({
      ...auditBase,
      event: "elevation.approve",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId: request.sessionId,
      approverSessionId,
      elevationRequestId: id,
      elevationGrantId: result.grant.id,
      scopes: result.grant.scopes,
      expiresAt: result.grant.expiresAt,
    });
    sendJson(res, 200, { ok: true, request: result.request, grant: result.grant }, origin === undefined ? {} : corsHeaders(origin));
  }

  async function elevationDeny(req, res, origin, auditBase) {
    requireElevationEnabled();
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwner(access);
    requireOwnerMutation(req, origin, access, cookies);
    const approverSessionId = sessionIdOf(access);
    const body = await readAuthBody(req);
    const id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
    if (id === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "elevation request id is required");
    }
    const request = tokenStore.findElevationRequest(id);
    if (request === undefined) {
      auditElevationDenied(auditBase, access, "elevation.deny", "gateway/elevation-not-found", {
        elevationRequestId: id,
      });
      throw new GatewayError(404, "gateway/elevation-not-found", "elevation request not found");
    }
    if (request.status !== "pending") {
      auditElevationDenied(auditBase, access, "elevation.deny", "gateway/elevation-not-pending", {
        elevationRequestId: id,
        sessionId: request.sessionId,
      });
      throw new GatewayError(409, "gateway/elevation-not-pending", "elevation request is no longer pending");
    }
    const result = tokenStore.denyElevationRequest({
      requestId: id,
      approverSessionId,
    });
    audit.record({
      ...auditBase,
      event: "elevation.deny",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId: request.sessionId,
      ...(approverSessionId === undefined ? {} : { approverSessionId }),
      elevationRequestId: id,
      scopes: request.scopes,
    });
    sendJson(res, 200, { ok: true, request: result }, origin === undefined ? {} : corsHeaders(origin));
  }

  async function elevationRevoke(req, res, origin, auditBase) {
    requireElevationEnabled();
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    requireOwnerMutation(req, origin, access, cookies);
    const callerScopes = scopesOf(access);
    const callerIsOwner = callerScopes.includes("owner");
    const callerSessionId = sessionIdOf(access);
    const body = await readAuthBody(req);
    const id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
    if (id === undefined) {
      throw new GatewayError(400, "gateway/bad-request", "elevation id is required");
    }
    const grant = tokenStore.findElevationGrant(id);
    if (grant !== undefined) {
      if (!callerIsOwner && callerSessionId !== grant.sessionId) {
        auditElevationDenied(auditBase, access, "elevation.revoke", "gateway/owner-scope-required", {
          elevationGrantId: id,
          elevationRequestId: grant.requestId,
          sessionId: grant.sessionId,
        });
        throw new GatewayError(
          403,
          "gateway/owner-scope-required",
          "only the owner or the requesting session may revoke this elevation",
          { requiredScopes: ["owner"] },
        );
      }
      tokenStore.revokeElevationGrant({ grantId: id, actorSessionId: callerSessionId });
      audit.record({
        ...auditBase,
        event: "elevation.revoke",
        outcome: "ok",
        reason: "revoked",
        principal: "owner",
        auth: access.kind,
        sessionId: grant.sessionId,
        ...(callerSessionId === undefined ? {} : { actorSessionId: callerSessionId }),
        approverSessionId: grant.approvedBySessionId,
        elevationGrantId: id,
        elevationRequestId: grant.requestId,
        scopes: grant.scopes,
      });
      sendJson(res, 200, { ok: true, revoked: true }, origin === undefined ? {} : corsHeaders(origin));
      return;
    }
    const request = tokenStore.findElevationRequest(id);
    if (request === undefined) {
      auditElevationDenied(auditBase, access, "elevation.revoke", "gateway/elevation-not-found", {
        elevationRequestId: id,
      });
      throw new GatewayError(404, "gateway/elevation-not-found", "elevation request or grant not found");
    }
    if (!callerIsOwner && callerSessionId !== request.sessionId) {
      auditElevationDenied(auditBase, access, "elevation.revoke", "gateway/owner-scope-required", {
        elevationRequestId: id,
        sessionId: request.sessionId,
      });
      throw new GatewayError(
        403,
        "gateway/owner-scope-required",
        "only the owner or the requesting session may revoke this elevation",
        { requiredScopes: ["owner"] },
      );
    }
    if (request.status === "pending") {
      tokenStore.revokeElevationRequest({ requestId: id, actorSessionId: callerSessionId });
      audit.record({
        ...auditBase,
        event: "elevation.revoke",
        outcome: "ok",
        reason: "revoked",
        principal: "owner",
        auth: access.kind,
        sessionId: request.sessionId,
        ...(callerSessionId === undefined ? {} : { actorSessionId: callerSessionId }),
        elevationRequestId: id,
        scopes: request.scopes,
      });
      sendJson(res, 200, { ok: true, revoked: true }, origin === undefined ? {} : corsHeaders(origin));
      return;
    }
    if (request.status === "approved") {
      const active = tokenStore.findElevationGrantByRequest(id);
      if (active !== undefined) {
        tokenStore.revokeElevationGrant({ grantId: active.id, actorSessionId: callerSessionId });
        audit.record({
          ...auditBase,
          event: "elevation.revoke",
          outcome: "ok",
          reason: "revoked",
          principal: "owner",
          auth: access.kind,
          sessionId: request.sessionId,
          ...(callerSessionId === undefined ? {} : { actorSessionId: callerSessionId }),
          approverSessionId: active.approvedBySessionId,
          elevationGrantId: active.id,
          elevationRequestId: id,
          scopes: active.scopes,
        });
        sendJson(res, 200, { ok: true, revoked: true }, origin === undefined ? {} : corsHeaders(origin));
        return;
      }
    }
    auditElevationDenied(auditBase, access, "elevation.revoke", "gateway/elevation-not-pending", {
      elevationRequestId: id,
      sessionId: request.sessionId,
    });
    throw new GatewayError(409, "gateway/elevation-not-pending", "elevation request has no active grant");
  }

  async function pushRegister(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    const body = await readAuthBody(req);
    requireOwnerMutation(req, origin, access, cookies);
    const sessionId = pushSessionId(access);
    const result = pushRegistry.register({
      ownerId: "owner",
      sessionId,
      provider: body.provider,
      platform: body.platform,
      token: body.token,
      keys: body.keys,
      appVersion: body.appVersion,
      metadata: body.metadata,
    });
    audit.record({
      ...auditBase,
      event: "push.register",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId,
      subscriptionId: result.subscription.id,
      provider: result.subscription.provider,
      platform: result.subscription.platform,
    });
    sendJson(
      res,
      200,
      { ok: true, subscriptionId: result.subscription.id, expiresAt: result.subscription.expiresAt },
      origin === undefined ? {} : corsHeaders(origin),
    );
  }

  async function pushUnregister(req, res, origin, auditBase) {
    if (req.method !== "POST") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access, cookies } = ownerAccess(req);
    const body = await readAuthBody(req);
    requireOwnerMutation(req, origin, access, cookies);
    const sessionId = pushSessionId(access);
    const result = pushRegistry.unregister({
      sessionId,
      subscriptionId: body.subscriptionId,
      token: body.token,
      provider: body.provider,
      all: body.all,
    });
    audit.record({
      ...auditBase,
      event: "push.unregister",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId,
      count: result.count,
      removed: result.removed,
      ...(result.all ? { reason: "all" } : result.removed ? {} : { reason: "not-found" }),
    });
    sendJson(
      res,
      200,
      {
        ok: true,
        removed: result.removed,
        count: result.count,
        ...(result.all ? { all: true } : {}),
      },
      origin === undefined ? {} : corsHeaders(origin),
    );
  }

  function pushList(req, res, origin, auditBase) {
    if (req.method !== "GET") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access } = ownerAccess(req);
    const sessionId = pushSessionId(access);
    const subscriptions = pushRegistry.list(sessionId);
    audit.record({
      ...auditBase,
      event: "push.list",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId,
      count: subscriptions.length,
    });
    sendJson(res, 200, { ok: true, subscriptions }, origin === undefined ? {} : corsHeaders(origin));
  }

  function pushStream(req, res, origin, auditBase) {
    if (req.method !== "GET") {
      throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
    }
    const { access } = ownerAccess(req);
    const sessionId = pushSessionId(access);
    // Register before writing headers so a per-session limit answers a safe JSON
    // error instead of an already-open event stream.
    const record = pushStreams.register({ sessionId, ownerId: "owner", res });
    try {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
        ...(origin === undefined ? {} : corsHeaders(origin)),
      });
      res.write(PushStreamRegistry.connectedComment);
    } catch (error) {
      pushStreams.unregister(record);
      throw error;
    }
    audit.record({
      ...auditBase,
      event: "push.stream",
      outcome: "ok",
      principal: "owner",
      auth: access.kind,
      sessionId,
    });
  }

  function relayTarget(pathname) {
    if (pathname.startsWith(API_PREFIX)) {
      const endpoint = pathname.slice(API_PREFIX.length);
      if (endpoint === "remote.mux") {
        throw new GatewayError(426, "gateway/websocket-required", "this path requires a WebSocket upgrade");
      }
      return { kind: "rpc", value: endpoint, allowed: rpcAllowed(endpoint) };
    }
    if (pathname.startsWith(OWNER_PREFIX)) {
      const route = pathname.slice(OWNER_PREFIX.length);
      return { kind: "owner", value: route, allowed: ownerAllowed(route) };
    }
    return undefined;
  }

  async function relay(req, res, origin, auditBase, rawUrl, pathname, access) {
    if (unsafeRawPath(rawUrl)) {
      throw new GatewayError(400, "gateway/path-denied", "request path is not allowed");
    }
    const target = relayTarget(pathname);
    if (target === undefined) {
      throw new GatewayError(404, "gateway/not-found", "not found");
    }
    if (target.value === "" || !target.allowed) {
      const code = deniedDeviceEndpoint(target.value) ? "gateway/device-traffic-denied" : "gateway/path-denied";
      audit.record({
        ...auditBase,
        event: "relay.denied",
        outcome: "denied",
        reason: code,
        principal: "owner",
        auth: access.kind,
        ...(sessionIdOf(access) === undefined ? {} : { sessionId: sessionIdOf(access) }),
      });
      throw new GatewayError(403, code, "this path is not allowed");
    }
    const scopes = scopesOf(access);
    const required =
      target.kind === "rpc" ? requiredScopesForRpc(target.value) : requiredScopesForOwnerRoute(target.value);
    const ownerOnly = required === undefined;
    const neededScopes = required ?? ["owner"];
    const sessionId = sessionIdOf(access);
    if (!allowsScopes(scopes, neededScopes)) {
      const code = ownerOnly ? "gateway/owner-scope-required" : "gateway/insufficient-scope";
      audit.record({
        ...auditBase,
        event: "relay.denied",
        outcome: "denied",
        reason: code,
        principal: "owner",
        auth: access.kind,
        ...(sessionId === undefined ? {} : { sessionId }),
        scopes,
        requiredScopes: neededScopes,
      });
      throw new GatewayError(403, code, "the credential does not have the required scope", {
        requiredScopes: neededScopes,
      });
    }
    if (access.kind === "cookie" && UNSAFE_METHODS.has(req.method ?? "")) {
      requireOrigin(origin);
      requireCsrf(req, parseCookies(req.headers.cookie));
    }
    try {
      await upstream.ensure();
    } catch {
      throw new GatewayError(503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
    }
    const parsed = new URL(rawUrl, "http://gateway.invalid");
    await relayHttp(req, res, origin, auditBase, `${parsed.pathname}${parsed.search}`, access, {
      ...(sessionId === undefined ? {} : { sessionId }),
      scopes,
      requiredScopes: neededScopes,
    });
  }

  function relayHttp(req, res, origin, auditBase, upstreamPath, access, scopeInfo = {}) {
    return new Promise((resolve) => {
      let settled = false;
      let retried = false;
      let currentRequest;
      const method = req.method ?? "GET";
      const retryable = method === "GET" || method === "HEAD";

      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const fail = (error, status, code, message) => {
        if (settled) return;
        currentRequest?.destroy();
        audit.record({
          ...auditBase,
          event: "relay.error",
          outcome: "error",
          reason: code,
          principal: "owner",
          auth: access.kind,
          ...scopeInfo,
        });
        if (!res.headersSent) {
          sendError(res, status, code, message, origin === undefined ? {} : corsHeaders(origin));
        } else if (!res.writableEnded) {
          res.destroy();
        }
        finish();
      };

      const open = () => {
        if (settled) return;
        const headers = forwardRequestHeaders(req.headers);
        const request = upstream.request(method, upstreamPath, headers);
        currentRequest = request;
        let responded = false;
        request.on("response", (response) => {
          responded = true;
          const status = response.statusCode ?? 502;
          if (status === 401 && retryable && !retried) {
            retried = true;
            response.resume();
            upstream.refreshAfterUnauthorized().then(open, (error) => {
              fail(error, 503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
            });
            return;
          }
          if (status === 401) {
            response.resume();
            // A body-carrying request is not safe to replay, but the held Cookie is
            // already known to be stale. Refresh it for the next request.
            void upstream.refreshAfterUnauthorized().catch(() => {});
            fail(new Error("upstream unauthorized"), 502, "gateway/upstream-unauthorized", "DSH rejected the gateway owner session");
            return;
          }
          const headersOut = forwardResponseHeaders(response.headers);
          if (origin !== undefined) Object.assign(headersOut, corsHeaders(origin));
          if (isSse(response.headers)) {
            headersOut["cache-control"] = "no-cache, no-transform";
            headersOut["x-accel-buffering"] = "no";
          }
          audit.record({
            ...auditBase,
            event: "relay.forward",
            outcome: "ok",
            principal: "owner",
            auth: access.kind,
            ...scopeInfo,
            status,
            upstreamStatus: status,
            durationMs: now() - auditBase.startedAt,
          });
          res.writeHead(status, headersOut);
          if (isSse(response.headers)) res.flushHeaders();
          response.pipe(res);
          response.on("error", () => {
            if (!res.writableEnded) res.destroy();
            finish();
          });
          res.on("close", () => {
            if (!res.writableEnded) request.destroy();
            finish();
          });
        });
        request.on("error", () => {
          if (!responded) {
            fail(new Error("upstream request failed"), 502, "gateway/upstream-unavailable", "DSH is unavailable");
          } else if (!res.writableEnded) {
            res.destroy();
            finish();
          }
        });
        res.on("close", () => {
          if (!res.writableEnded) request.destroy();
          finish();
        });
        req.on("aborted", () => request.destroy());
        req.on("error", () => {
          currentRequest?.destroy();
          finish();
        });
        if (retryable) request.end();
        else req.pipe(request);
      };

      open();
    });
  }

  function rejectUpgrade(socket, status, code, message) {
    if (socket.destroyed) return;
    const body = JSON.stringify({ ok: false, error: { code, message } });
    const reason = http.STATUS_CODES[status] ?? "Error";
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\n` +
        "Connection: close\r\n" +
        "Content-Type: application/json; charset=utf-8\r\n" +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        "Cache-Control: no-store\r\n" +
        "\r\n" +
        body,
    );
    socket.end();
  }

  function validateUpgrade(req) {
    const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
    const version = String(req.headers["sec-websocket-version"] ?? "");
    const key = req.headers["sec-websocket-key"];
    if (
      upgrade !== "websocket" ||
      version !== "13" ||
      typeof key !== "string" ||
      !/^[A-Za-z0-9+/]{22}==$/u.test(key)
    ) {
      return undefined;
    }
    let decoded;
    try {
      decoded = Buffer.from(key, "base64");
    } catch {
      return undefined;
    }
    if (decoded.byteLength !== 16) return undefined;
    return key;
  }

  function websocketLimit(remote) {
    const current = wsCounts.get(remote) ?? 0;
    if (current >= config.rateLimit.wsMaxConnections) return false;
    wsCounts.set(remote, current + 1);
    return true;
  }

  function releaseWebsocket(remote) {
    const current = wsCounts.get(remote) ?? 0;
    if (current <= 1) wsCounts.delete(remote);
    else wsCounts.set(remote, current - 1);
  }

  async function upgrade(req, clientSocket, head) {
    const id = requestId();
    const remote = remoteAddress(req);
    const startedAt = now();
    // The socket is not yet owned by a protocol handler while authentication and
    // the upstream handshake are pending. Keep an early transport error from
    // becoming an unhandled EventEmitter error; later handlers still run.
    clientSocket.on("error", () => {});
    const rawUrl = req.url ?? "/";
    let pathname = "/";
    try {
      pathname = new URL(rawUrl, "http://gateway.invalid").pathname;
    } catch {
      rejectUpgrade(clientSocket, 400, "gateway/bad-request", "invalid request target");
      return;
    }
    const auditBase = {
      requestId: id,
      remoteAddress: remote,
      method: "GET",
      path: pathname,
      startedAt,
    };
    if (unsafeRawPath(rawUrl)) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/path-denied", status: 400 });
      rejectUpgrade(clientSocket, 400, "gateway/path-denied", "request path is not allowed");
      return;
    }
    if (pathname !== MUX_PATH) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/path-denied" });
      rejectUpgrade(clientSocket, 404, "gateway/not-found", "not found");
      return;
    }
    const source = checkSource(req.headers, config);
    if (!source.ok) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: source.code, status: source.status });
      rejectUpgrade(clientSocket, source.status, source.code, source.message);
      return;
    }
    const origin = source.origin;
    const limit = limiter.take(remote);
    if (!limit.allowed) {
      audit.record({ ...auditBase, event: "rate.limit", outcome: "denied", reason: "ws", status: 429 });
      rejectUpgrade(clientSocket, 429, "gateway/rate-limited", "rate limit exceeded");
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    let access;
    try {
      access = authenticate(req.headers, cookies, tokenStore);
    } catch (error) {
      const mapped = errorResponse(error);
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: mapped.code, status: mapped.status });
      rejectUpgrade(clientSocket, mapped.status, mapped.code, mapped.message);
      return;
    }
    if (access === undefined) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/unauthorized", status: 401 });
      rejectUpgrade(clientSocket, 401, "gateway/unauthorized", "authentication is required");
      return;
    }
    if (access.kind === "cookie" && origin === undefined) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/origin-required", status: 403 });
      rejectUpgrade(clientSocket, 403, "gateway/origin-required", "an allowed Origin is required");
      return;
    }
    const key = validateUpgrade(req);
    if (key === undefined) {
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/bad-websocket-handshake", status: 400 });
      rejectUpgrade(clientSocket, 400, "gateway/bad-websocket-handshake", "invalid WebSocket handshake");
      return;
    }
    if (!websocketLimit(remote)) {
      audit.record({ ...auditBase, event: "rate.limit", outcome: "denied", reason: "ws-connections", status: 429 });
      rejectUpgrade(clientSocket, 429, "gateway/rate-limited", "too many WebSocket connections");
      return;
    }
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        releaseWebsocket(remote);
      }
    };
    try {
      await upstream.ensure();
    } catch (error) {
      release();
      audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/upstream-unavailable", status: 503 });
      rejectUpgrade(clientSocket, 503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
      return;
    }

    let opened = false;
    let retried = false;
    let currentRequest;
    let pendingClosed = false;
    clientSocket.on("error", () => {
      if (!opened) {
        pendingClosed = true;
        currentRequest?.destroy();
        release();
      }
    });
    clientSocket.once("close", () => {
      if (!opened) {
        pendingClosed = true;
        currentRequest?.destroy();
        release();
      }
    });
    const openUpstream = () => {
      if (clientSocket.destroyed) {
        release();
        return;
      }
      const request = upstream.upgradeRequest(MUX_PATH, {
        upgrade: "websocket",
        connection: "Upgrade",
        "sec-websocket-key": key,
        "sec-websocket-version": "13",
      });
      currentRequest = request;
      request.on("upgrade", (response, upstreamSocket, upstreamHead) => {
        const expected = acceptKey(key);
        const actual = response.headers["sec-websocket-accept"];
        if (
          actual !== expected ||
          response.headers["sec-websocket-extensions"] !== undefined ||
          response.headers["sec-websocket-protocol"] !== undefined
        ) {
          upstreamSocket.destroy();
          release();
          rejectUpgrade(clientSocket, 502, "gateway/upstream-protocol-error", "DSH WebSocket handshake failed");
          return;
        }
        if (pendingClosed || clientSocket.destroyed) {
          upstreamSocket.destroy();
          release();
          return;
        }
        opened = true;
        clientSocket.write(
          "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n` +
            "\r\n",
        );
        if (upstreamHead.length > 0) clientSocket.write(upstreamHead);
        upgradedSockets.add(clientSocket);
        upgradedSockets.add(upstreamSocket);
        audit.record({
          ...auditBase,
          event: "ws.open",
          outcome: "ok",
          principal: "owner",
          auth: access.kind,
          ...(sessionIdOf(access) === undefined ? {} : { sessionId: sessionIdOf(access) }),
          durationMs: now() - startedAt,
        });
        let closed = false;
        const closeBoth = (code, reason) => {
          if (closed) return;
          closed = true;
          release();
          if (!clientSocket.destroyed) {
            try {
              clientSocket.write(closeFrame(code, reason));
            } catch {
              // The socket may already be gone.
            }
            try {
              clientSocket.end();
            } catch {
              // The socket may already be gone.
            }
          }
          upstreamSocket.destroy();
          upgradedSockets.delete(clientSocket);
          upgradedSockets.delete(upstreamSocket);
          audit.record({
            ...auditBase,
            event: "ws.close",
            outcome: "ok",
            principal: "owner",
            auth: access.kind,
            durationMs: now() - startedAt,
          });
        };
        const parser = new WebSocketFrameParser({
          maxFrameBytes: config.ws.maxFrameBytes,
          requireMasked: true,
        });
        const state = { streams: new Set() };
        let message = undefined;
        const forward = (raw) => {
          if (!upstreamSocket.write(raw)) {
            clientSocket.pause();
            upstreamSocket.once("drain", () => {
              if (!clientSocket.destroyed) clientSocket.resume();
            });
          }
        };
        const muxAllowed = (endpoint) => {
          if (!rpcAllowed(endpoint)) return false;
          const required = requiredScopesForRpc(endpoint) ?? ["owner"];
          let scopes;
          try {
            scopes = scopesOf(access);
          } catch (error) {
            if (error instanceof TokenError) {
              const denied = new WebSocketProtocolError(
                1008,
                error.code === "gateway/token-revoked" ? "token-revoked" : "invalid access token",
              );
              denied.code = error.code;
              throw denied;
            }
            throw error;
          }
          if (!allowsScopes(scopes, required)) {
            const denied = new WebSocketProtocolError(1008, "insufficient-scope");
            denied.code = "gateway/insufficient-scope";
            denied.requiredScopes = required;
            throw denied;
          }
          return true;
        };
        const completeText = (frames, payload) => {
          let text;
          try {
            text = utf8.decode(payload);
            validateClientMuxMessage(text, state, muxAllowed);
          } catch (error) {
            const reason = error instanceof WebSocketProtocolError ? error.message : "invalid mux message";
            const code = error instanceof WebSocketProtocolError ? error.closeCode : 1008;
            const deniedReason =
              typeof error?.code === "string" && error.code !== "" ? error.code : "gateway/ws-frame-denied";
            audit.record({
              ...auditBase,
              event: "ws.denied",
              outcome: "denied",
              reason: deniedReason,
              principal: "owner",
              auth: access.kind,
              ...(sessionIdOf(access) === undefined ? {} : { sessionId: sessionIdOf(access) }),
              ...(Array.isArray(error?.requiredScopes) ? { requiredScopes: error.requiredScopes } : {}),
            });
            closeBoth(code, reason);
            return false;
          }
          for (const frame of frames) forward(frame.raw);
          return true;
        };
        const consume = (frames) => {
          for (const frame of frames) {
            if (frame.opcode === 8 || frame.opcode === 9 || frame.opcode === 10) {
              forward(frame.raw);
              continue;
            }
            if (frame.opcode === 2) {
              audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/ws-binary-denied" });
              closeBoth(1003, "binary mux frames are not supported");
              return false;
            }
            if (frame.opcode === 1) {
              if (message !== undefined) {
                closeBoth(1002, "unexpected text frame during a fragmented message");
                return false;
              }
              if (frame.payload.length > config.ws.maxMessageBytes) {
                closeBoth(1009, "mux message is too large");
                return false;
              }
              if (frame.fin) {
                if (!completeText([frame], frame.payload)) return false;
              } else {
                message = { frames: [frame], chunks: [frame.payload], size: frame.payload.length };
              }
              continue;
            }
            if (frame.opcode === 0) {
              if (message === undefined) {
                closeBoth(1002, "unexpected continuation frame");
                return false;
              }
              message.size += frame.payload.length;
              if (message.size > config.ws.maxMessageBytes) {
                closeBoth(1009, "mux message is too large");
                return false;
              }
              message.frames.push(frame);
              message.chunks.push(frame.payload);
              if (frame.fin) {
                const complete = message;
                message = undefined;
                if (!completeText(complete.frames, Buffer.concat(complete.chunks))) return false;
              }
            }
          }
          return true;
        };
        const onClientData = (chunk) => {
          let frames;
          try {
            frames = parser.push(chunk);
          } catch (error) {
            const code = error instanceof WebSocketProtocolError ? error.closeCode : 1002;
            const reason = error instanceof WebSocketProtocolError ? error.message : "invalid WebSocket frame";
            audit.record({
              ...auditBase,
              event: "ws.denied",
              outcome: "denied",
              reason: "gateway/ws-frame-denied",
              principal: "owner",
              auth: access.kind,
            });
            closeBoth(code, reason);
            return;
          }
          consume(frames);
        };
        clientSocket.on("data", onClientData);
        if (head.length > 0) onClientData(head);
        upstreamSocket.on("data", (chunk) => {
          if (!clientSocket.write(chunk)) upstreamSocket.pause();
        });
        clientSocket.on("drain", () => upstreamSocket.resume());
        upstreamSocket.on("drain", () => clientSocket.resume());
        clientSocket.on("error", () => closeBoth(1011, "client transport failed"));
        upstreamSocket.on("error", () => closeBoth(1011, "upstream transport failed"));
        clientSocket.on("close", () => {
          if (!closed) {
            closed = true;
            release();
            upstreamSocket.destroy();
            upgradedSockets.delete(clientSocket);
            upgradedSockets.delete(upstreamSocket);
            audit.record({
              ...auditBase,
              event: "ws.close",
              outcome: "ok",
              principal: "owner",
              auth: access.kind,
              durationMs: now() - startedAt,
            });
          }
        });
        upstreamSocket.on("close", () => {
          if (!closed) closeBoth(1001, "upstream closed");
        });
      });
      request.on("response", (response) => {
        if (pendingClosed) {
          response.resume();
          return;
        }
        const status = response.statusCode ?? 502;
        response.resume();
        if (status === 401 && !retried) {
          retried = true;
          upstream.refreshAfterUnauthorized().then(openUpstream, (error) => {
            release();
            audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/upstream-unavailable", status: 503 });
            rejectUpgrade(clientSocket, 503, "gateway/upstream-unavailable", "DSH owner session is unavailable");
          });
          return;
        }
        release();
        void upstream.refreshAfterUnauthorized().catch(() => {});
        audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/upstream-rejected", status: 502 });
        rejectUpgrade(clientSocket, 502, "gateway/upstream-rejected", "DSH rejected the WebSocket upgrade");
      });
      request.on("error", () => {
        if (opened || pendingClosed) return;
        release();
        audit.record({ ...auditBase, event: "ws.denied", outcome: "denied", reason: "gateway/upstream-unavailable", status: 502 });
        rejectUpgrade(clientSocket, 502, "gateway/upstream-unavailable", "DSH is unavailable");
      });
      request.end();
    };
    openUpstream();
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      if (!res.headersSent) sendError(res, 500, "gateway/internal", "internal gateway error");
      else if (!res.writableEnded) res.destroy();
      log("unhandled request failure:", error instanceof Error ? error.message : String(error));
    });
  });

  server.on("clientError", (_error, socket) => {
    if (!socket.destroyed) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  server.on("upgrade", (req, socket, head) => {
    void upgrade(req, socket, head).catch((error) => {
      log("unhandled upgrade failure:", error instanceof Error ? error.message : String(error));
      if (!socket.destroyed) socket.destroy();
    });
  });

  async function handleRequest(req, res) {
    const id = requestId();
    const startedAt = now();
    const remote = remoteAddress(req);
    const rawUrl = req.url ?? "/";
    let pathname = "/";
    try {
      pathname = new URL(rawUrl, "http://gateway.invalid").pathname;
    } catch {
      sendError(res, 400, "gateway/bad-request", "invalid request target");
      return;
    }
    if (unsafeRawPath(rawUrl)) {
      sendError(res, 400, "gateway/path-denied", "request path is not allowed");
      return;
    }
    const auditBase = {
      requestId: id,
      remoteAddress: remote,
      method: req.method,
      path: pathname,
      startedAt,
    };
    const source = checkSource(req.headers, config);
    if (!source.ok) {
      audit.record({ ...auditBase, event: "request.denied", outcome: "denied", reason: source.code, status: source.status });
      sendError(res, source.status, source.code, source.message);
      return;
    }
    const origin = source.origin;
    const cors = origin === undefined ? {} : corsHeaders(origin);

    const limit = limiter.take(remote);
    if (!limit.allowed) {
      audit.record({ ...auditBase, event: "rate.limit", outcome: "denied", reason: "general", status: 429 });
      res.setHeader("retry-after", String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))));
      sendError(res, 429, "gateway/rate-limited", "rate limit exceeded", cors);
      return;
    }

    if (req.method === "OPTIONS") {
      if (origin === undefined) {
        sendError(res, 403, "gateway/origin-denied", "origin is required for a CORS preflight");
        return;
      }
      res.writeHead(204, preflightHeaders(origin));
      res.end();
      return;
    }

    try {
      if (pathname === `${AUTH_PREFIX}/login`) {
        const authLimit = authLimiter.take(remote);
        if (!authLimit.allowed) {
          res.setHeader("retry-after", String(Math.max(1, Math.ceil(authLimit.retryAfterMs / 1000))));
          audit.record({ ...auditBase, event: "rate.limit", outcome: "denied", reason: "auth", status: 429 });
          throw new GatewayError(429, "gateway/rate-limited", "rate limit exceeded");
        }
        await login(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/refresh`) {
        const authLimit = authLimiter.take(remote);
        if (!authLimit.allowed) {
          res.setHeader("retry-after", String(Math.max(1, Math.ceil(authLimit.retryAfterMs / 1000))));
          audit.record({ ...auditBase, event: "rate.limit", outcome: "denied", reason: "auth", status: 429 });
          throw new GatewayError(429, "gateway/rate-limited", "rate limit exceeded");
        }
        await refresh(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/logout`) {
        await logout(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/me`) {
        me(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/elevation`) {
        elevationList(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/elevation/request`) {
        await elevationRequest(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/elevation/approve`) {
        await elevationApprove(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/elevation/deny`) {
        await elevationDeny(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/elevation/revoke`) {
        await elevationRevoke(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/pairing`) {
        await pairingCollection(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/pairing/revoke`) {
        await pairingRevoke(req, res, origin, auditBase, undefined);
        return;
      }
      if (pathname.startsWith(`${AUTH_PREFIX}/pairing/`)) {
        const id = decodePathId(pathname, `${AUTH_PREFIX}/pairing/`);
        if (id !== undefined) {
          await pairingRevoke(req, res, origin, auditBase, id);
          return;
        }
      }
      if (pathname === `${AUTH_PREFIX}/sessions`) {
        sessionsCollection(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/sessions/revoke`) {
        await sessionsRevoke(req, res, origin, auditBase, undefined);
        return;
      }
      if (pathname === `${AUTH_PREFIX}/sessions/scopes`) {
        await sessionsScopes(req, res, origin, auditBase);
        return;
      }
      if (pathname.startsWith(`${AUTH_PREFIX}/sessions/`)) {
        const id = decodePathId(pathname, `${AUTH_PREFIX}/sessions/`);
        if (id !== undefined) {
          await sessionsRevoke(req, res, origin, auditBase, id);
          return;
        }
      }
      if (pathname === `${PUSH_PREFIX}/register`) {
        await pushRegister(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${PUSH_PREFIX}/unregister`) {
        await pushUnregister(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${PUSH_PREFIX}/subscriptions`) {
        pushList(req, res, origin, auditBase);
        return;
      }
      if (pathname === `${PUSH_PREFIX}/stream`) {
        pushStream(req, res, origin, auditBase);
        return;
      }
      if (pathname.startsWith(API_PREFIX) || pathname.startsWith(OWNER_PREFIX)) {
        const cookies = parseCookies(req.headers.cookie);
        const access = authenticate(req.headers, cookies, tokenStore);
        if (access === undefined) {
          throw new GatewayError(401, "gateway/unauthorized", "authentication is required");
        }
        await relay(req, res, origin, auditBase, rawUrl, pathname, access);
        return;
      }
      throw new GatewayError(404, "gateway/not-found", "not found");
    } catch (error) {
      const mapped = errorResponse(error);
      if (pathname === PUSH_PREFIX || pathname.startsWith(`${PUSH_PREFIX}/`)) {
        audit.record({
          ...auditBase,
          event: "push.error",
          outcome: "error",
          reason: mapped.code,
          status: mapped.status,
          operation: pathname.slice(PUSH_PREFIX.length).replace(/^\//u, "") || "push",
        });
      }
      audit.record({
        ...auditBase,
        event: "request.error",
        outcome: "error",
        reason: mapped.code,
        status: mapped.status,
      });
      if (!res.headersSent) {
        sendError(
          res,
          mapped.status,
          mapped.code,
          mapped.message,
          cors,
          mapped.requiredScopes === undefined ? undefined : { requiredScopes: mapped.requiredScopes },
        );
      }
      else if (!res.writableEnded) res.destroy();
      if (
        !(error instanceof TokenError) &&
        !(error instanceof GatewayError) &&
        !(error instanceof UpstreamAuthError) &&
        !(error instanceof ScopeError)
      ) {
        log("request failure:", error instanceof Error ? error.message : String(error));
      }
    }
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(config.bind.port, config.bind.host);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : config.bind.port;

  const close = async () => {
    pushObserver.stop();
    pushStreams.closeAll();
    for (const socket of upgradedSockets) socket.destroy();
    upgradedSockets.clear();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    });
  };

  // The observer is opt-in. A disabled observer never opens an upstream
  // connection; a failing observer must not take down the relay.
  if (config.push.observer.enabled) {
    try {
      pushObserver.start();
    } catch (error) {
      log("push observer start failed:", error instanceof Error ? error.message : String(error));
    }
  }

  return {
    config,
    server,
    host: config.bind.host,
    port,
    upstream,
    tokenStore,
    pushRegistry,
    pushProviders,
    pushStreams,
    pushOutbox,
    pushObserver,
    audit,
    close,
    captureLaunchToken(baseUrl, entries) {
      return upstream.captureLaunchTokenFromEntries(baseUrl, entries);
    },
  };
}
