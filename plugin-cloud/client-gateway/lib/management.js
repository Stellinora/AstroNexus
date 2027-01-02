/**
 * Same-origin owner management routes for the Client Gateway pairing page.
 *
 * The DSH Web UI already holds an owner session. These routes live on the DSH
 * Web listener (not the Gateway listener), so the Web UI can manage pairing
 * codes and paired client sessions with its existing login instead of asking
 * for the deployment owner secret. Only the owner principal is admitted; device
 * tokens and anonymous callers are refused.
 *
 * The Gateway's own `/client/auth/*` routes remain available for independent
 * clients (client-ui, Android). This module deliberately creates the same
 * records through the same TokenStore and AuditLog so both doors observe one
 * state and one audit trail.
 *
 * @module @astronexus/dsh-plugin-client-gateway/management
 */

import { GatewayError, readJsonBody, requestId, sendError, sendJson } from "./http.js";
import { pairingQrPayload } from "./pairing.js";
import { ScopeError, normalizeLabel } from "./scopes.js";

export const MANAGEMENT_PATH = "/_astronexus/client-gateway";

/** Audit/auth marker for the DSH Web owner session (no deployment secret was presented). */
export const MANAGEMENT_AUTH = "dsh-owner-session";

/**
 * Web UI pairing is the phone path: it always issues the owner scope, so the
 * Android app has full permanent capability after pairing. Independent clients
 * and the Gateway's own `/client/auth/pairing` endpoint keep using the
 * configured default scopes.
 */
const WEB_PAIRING_SCOPES = Object.freeze(["owner"]);

const MAX_BODY_BYTES = 16 * 1024;

function remoteAddress(req) {
  return req.socket?.remoteAddress ?? "unknown";
}

function splitRoute(rawUrl) {
  const raw = typeof rawUrl === "string" ? rawUrl : "";
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const search = queryAt === -1 ? "" : raw.slice(queryAt + 1);
  if (pathname === MANAGEMENT_PATH) return { tail: "", query: new URLSearchParams(search) };
  if (!pathname.startsWith(`${MANAGEMENT_PATH}/`)) return undefined;
  return { tail: pathname.slice(MANAGEMENT_PATH.length + 1), query: new URLSearchParams(search) };
}

function requireMethod(method, allowed) {
  if (!allowed.includes(method)) {
    throw new GatewayError(405, "gateway/method-not-allowed", "method not allowed");
  }
}

/** Read a JSON object body, refusing form-style CSRF requests. */
async function readMutationBody(req, { required = false } = {}) {
  const type = String(req.headers["content-type"] ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const length = Number(req.headers["content-length"] ?? "0");
  const hasBody = length > 0 || req.headers["transfer-encoding"] !== undefined;
  if (type !== "application/json") {
    if (!required && !hasBody) return {};
    throw new GatewayError(415, "gateway/unsupported-media-type", "content-type must be application/json");
  }
  const parsed = await readJsonBody(req, MAX_BODY_BYTES);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GatewayError(400, "gateway/bad-request", "body must be a JSON object");
  }
  return parsed;
}

/**
 * Public origin the QR payload points at. `pairing.gatewayUrl` wins; otherwise
 * the Gateway listener address is used, falling back to the DSH Web request
 * hostname when the listener binds a wildcard address. Proxied deployments
 * should set `CLIENT_GATEWAY_PAIRING_GATEWAY_URL` explicitly.
 */
function gatewayOrigin(config, port, req) {
  if (config.pairing.gatewayUrl !== undefined) return config.pairing.gatewayUrl;
  const scheme = config.cookies.secure ? "https" : "http";
  const bindHost = typeof config.bind.host === "string" ? config.bind.host : "";
  const wildcard = bindHost === "" || bindHost === "0.0.0.0" || bindHost === "::" || bindHost === "[::]";
  if (wildcard && Array.isArray(config.allowedHosts) && config.allowedHosts.length > 0) {
    // A wildcard listener cannot name itself. The first allowed Host authority is
    // the deployment's advertised Gateway authority (host[:port]); prefer it over
    // the DSH Web request host, which may be a different public origin.
    return `${scheme}://${config.allowedHosts[0]}`;
  }
  let hostname = bindHost;
  if (wildcard) {
    const hostHeader = req.headers.host;
    if (typeof hostHeader !== "string" || hostHeader === "") {
      throw new GatewayError(500, "gateway/internal", "gateway host is unavailable");
    }
    try {
      hostname = new URL(`${scheme}://${hostHeader}`).hostname;
    } catch {
      throw new GatewayError(500, "gateway/internal", "gateway host is invalid");
    }
  }
  const hostPart = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
  const effectivePort = Number.isSafeInteger(port) && port > 0 ? port : config.bind.port;
  const defaultPort = scheme === "https" ? 443 : 80;
  return effectivePort === defaultPort ? `${scheme}://${hostPart}` : `${scheme}://${hostPart}:${effectivePort}`;
}

/**
 * Build the owner-only management handler.
 * @param options - shared gateway stores and configuration.
 * @returns a `node:http` request handler.
 */
export function createManagementHandler({
  config,
  tokenStore,
  audit,
  gatewayPort,
  pushRegistry,
  pushStreams,
  now = Date.now,
  log = () => {},
}) {
  return async function handleManagement(req, res, peer) {
    const startedAt = now();
    const method = String(req.method ?? "GET").toUpperCase();
    const route = splitRoute(req.url);
    const auditBase = {
      requestId: requestId(),
      remoteAddress: remoteAddress(req),
      method,
      path: route === undefined
        ? String(req.url ?? "")
        : `${MANAGEMENT_PATH}${route.tail === "" ? "" : `/${route.tail}`}`,
    };

    try {
      if (peer?.principal?.kind !== "owner") {
        audit.record({
          ...auditBase,
          event: "management.denied",
          outcome: "denied",
          reason: "gateway/owner-required",
          status: 403,
        });
        sendJson(res, 403, {
          ok: false,
          error: { code: "FORBIDDEN", message: "owner access required" },
        });
        return;
      }
      if (route === undefined || route.tail === "") {
        sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "unknown route" } });
        return;
      }

      switch (route.tail) {
        case "status": {
          requireMethod(method, ["GET"]);
          sendJson(res, 200, {
            ok: true,
            gateway: {
              pairing: {
                ttlSeconds: config.pairing.ttlSeconds,
                defaultScopes: WEB_PAIRING_SCOPES,
                gatewayUrl: gatewayOrigin(config, gatewayPort, req),
              },
            },
          });
          return;
        }
        case "pairing": {
          requireMethod(method, ["GET", "POST"]);
          if (method === "GET") {
            const pairingCodes = tokenStore.listPairingCodes();
            audit.record({
              ...auditBase,
              event: "pairing.list",
              outcome: "ok",
              principal: "owner",
              auth: MANAGEMENT_AUTH,
              count: pairingCodes.length,
            });
            sendJson(res, 200, { ok: true, pairingCodes });
            return;
          }
          const body = await readMutationBody(req, { required: false });
          if (Object.hasOwn(body, "scopes")) {
            throw new GatewayError(
              400,
              "gateway/bad-request",
              "scopes are not accepted on this route; Web UI pairing always grants owner scope",
            );
          }
          const label = normalizeLabel(body.label);
          const created = tokenStore.createPairingCode({
            creator: { kind: "owner", auth: MANAGEMENT_AUTH, principal: "owner" },
            scopes: WEB_PAIRING_SCOPES,
            label,
          });
          const qrPayload = pairingQrPayload(created.code, gatewayOrigin(config, gatewayPort, req));
          audit.record({
            ...auditBase,
            event: "pairing.create",
            outcome: "ok",
            principal: "owner",
            auth: MANAGEMENT_AUTH,
            pairingId: created.record.id,
            scopes: created.record.scopes,
          });
          sendJson(res, 200, {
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
          });
          return;
        }
        case "pairing/revoke": {
          requireMethod(method, ["POST"]);
          const body = await readMutationBody(req, { required: true });
          const id = typeof body.id === "string" ? body.id : "";
          if (id === "") {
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
              auth: MANAGEMENT_AUTH,
              pairingId: id,
            });
            throw new GatewayError(404, "gateway/pairing-code-not-found", "pairing code not found");
          }
          audit.record({
            ...auditBase,
            event: "pairing.revoke",
            outcome: "ok",
            principal: "owner",
            auth: MANAGEMENT_AUTH,
            pairingId: id,
            reason: result.reason,
          });
          sendJson(res, 200, {
            ok: true,
            revoked: result.revoked,
            ...(result.reason === "used" ? { reason: "used" } : {}),
            pairing: result.record,
          });
          return;
        }
        case "sessions": {
          requireMethod(method, ["GET"]);
          const sessions = tokenStore.listSessions();
          audit.record({
            ...auditBase,
            event: "session.list",
            outcome: "ok",
            principal: "owner",
            auth: MANAGEMENT_AUTH,
            count: sessions.length,
          });
          sendJson(res, 200, { ok: true, sessions });
          return;
        }
        case "sessions/revoke": {
          requireMethod(method, ["POST"]);
          const body = await readMutationBody(req, { required: true });
          const all = body.all === true;
          const id = typeof body.id === "string" && body.id !== "" ? body.id : undefined;
          if (id !== undefined && all) {
            throw new GatewayError(400, "gateway/bad-request", "provide either a session id or all:true");
          }
          if (id === undefined && !all) {
            throw new GatewayError(400, "gateway/bad-request", "provide a session id or all:true");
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
              auth: MANAGEMENT_AUTH,
              reason: "session-revoke-all",
              count: pushRemoved,
            });
            audit.record({
              ...auditBase,
              event: "session.revoke",
              outcome: "ok",
              principal: "owner",
              auth: MANAGEMENT_AUTH,
              reason: "all",
            });
            sendJson(res, 200, { ok: true, revoked: true, all: true });
            return;
          }
          const pushRemoved = pushRegistry.countForSession(id);
          const session = tokenStore.getSession(id);
          const revoked = tokenStore.revokeSession(id);
          if (!revoked) {
            audit.record({
              ...auditBase,
              event: "session.revoke",
              outcome: "denied",
              reason: "gateway/session-not-found",
              principal: "owner",
              auth: MANAGEMENT_AUTH,
              sessionId: id,
            });
            throw new GatewayError(404, "gateway/session-not-found", "session not found");
          }
          pushStreams.closeSession(id);
          const revokedSession = session === undefined
            ? undefined
            : { ...session, status: "revoked", revokedAt: Date.now() };
          audit.record({
            ...auditBase,
            event: "push.revoke",
            outcome: "ok",
            principal: "owner",
            auth: MANAGEMENT_AUTH,
            reason: "session-revoke",
            count: pushRemoved,
            sessionId: id,
          });
          audit.record({
            ...auditBase,
            event: "session.revoke",
            outcome: "ok",
            principal: "owner",
            auth: MANAGEMENT_AUTH,
            reason: "session",
            sessionId: id,
          });
          sendJson(res, 200, { ok: true, revoked: true, all: false, session: revokedSession });
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "unknown route" } });
      }
    } catch (error) {
      if (error instanceof GatewayError) {
        sendError(res, error.status, error.code, error.message);
        return;
      }
      if (error instanceof ScopeError) {
        sendError(res, 400, error.code, error.message);
        return;
      }
      log("management route failed:", error instanceof Error ? error.message : String(error));
      sendError(res, 500, "gateway/internal", "internal error");
    }
  };
}

/**
 * Register the same-origin management routes on the DSH Web server.
 * @param ctx - DSH plugin context.
 * @param options - shared gateway stores and configuration.
 */
export function installManagementRoutes(ctx, options) {
  const install = (host) => {
    const webServer =
      host?.webServer ??
      (typeof ctx.get === "function" ? ctx.get("webServer") : undefined);
    if (!webServer || typeof webServer.register !== "function") return;
    const dispose = webServer.register({
      kind: "prefix",
      path: MANAGEMENT_PATH,
      // The DSH Web owner session is the credential; the handler additionally
      // requires the owner principal so a device or anonymous caller is refused.
      auth: "required",
      handler: createManagementHandler(options),
    });
    if (typeof dispose === "function") {
      if (typeof host?.effect === "function") host.effect(() => dispose);
      else if (typeof ctx.effect === "function") ctx.effect(() => dispose);
      else dispose();
    }
  };
  if (typeof ctx.inject === "function") ctx.inject(["webServer"], install);
  else install(ctx);
}
