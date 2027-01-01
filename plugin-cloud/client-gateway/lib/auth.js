/**
 * Gateway-owned owner tokens.
 *
 * The gateway never forwards a client credential to DSH. It issues its own short-lived
 * HMAC access token plus an opaque rotating refresh token. The DSH owner cookie lives
 * only in `UpstreamSession` and is never signed into, returned with, or derived from
 * these tokens.
 *
 * @module @astronexus/dsh-plugin-client-gateway/auth
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { generatePairingCode, hashPairingCode, normalizePairingCode } from "./pairing.js";
import {
  MAX_LABEL_LENGTH,
  allowsScopes,
  legacyScopes,
  normalizeLabel,
  parseScopes,
} from "./scopes.js";

const ISSUER = "astronexus-client-gateway";
const AUDIENCE = "astronexus-client";
const ACCESS_TYPE = "access";
const REFRESH_PREFIX = "agw_rt_";
const STATE_VERSION = 1;
const SESSION_PREFIX = "ags_";
const PAIRING_PREFIX = "agp_";
const ELEVATION_REQUEST_PREFIX = "age_";
const ELEVATION_GRANT_PREFIX = "agg_";
const SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PAIRING_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ELEVATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const ELEVATION_REQUEST_STATUSES = new Set(["pending", "approved", "denied", "expired", "revoked"]);

/** Names fixed by the public contract. */
export const COOKIE = Object.freeze({
  access: "astronexus_gw_access",
  refresh: "astronexus_gw_refresh",
  csrf: "astronexus_gw_csrf",
});
export const CSRF_HEADER = "x-astronexus-csrf";

/** A token failure with a stable machine code. */
export class TokenError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TokenError";
    this.code = code;
  }
}

function base64url(value) {
  return Buffer.from(value).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeBase64url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length % 4 === 1) return undefined;
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const decoded = Buffer.from(value.replaceAll("-", "+").replaceAll("_", "/") + padding, "base64");
  return base64url(decoded) === value ? decoded : undefined;
}

function signature(secret, body) {
  return createHmac("sha256", secret).update(body).digest();
}

function equalBytes(left, right) {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

/** Constant-time owner-secret comparison. */
export function ownerSecretMatches(configured, supplied) {
  if (typeof configured !== "string" || typeof supplied !== "string") return false;
  const left = Buffer.from(configured, "utf8");
  const right = Buffer.from(supplied, "utf8");
  if (left.byteLength !== right.byteLength) {
    // Keep a fixed comparison shape for unequal lengths as well.
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

/** A fresh CSRF token for the double-submit cookie. */
export function newCsrfToken() {
  return base64url(randomBytes(24));
}

function defaultState() {
  return {
    version: STATE_VERSION,
    epoch: 0,
    refreshTokens: {},
    revokedAccess: {},
    sessions: {},
    pairingCodes: {},
    pushSubscriptions: {},
    elevationRequests: {},
    elevationGrants: {},
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function normalizeCreator(creator) {
  const kind = creator?.kind === "pairing" ? "pairing" : "owner";
  const auth = typeof creator?.auth === "string" && creator.auth !== "" ? creator.auth.slice(0, 64) : "owner";
  const normalized = { kind, auth };
  if (typeof creator?.principal === "string" && creator.principal !== "") {
    normalized.principal = creator.principal.slice(0, 64);
  }
  if (kind === "pairing" && typeof creator?.pairingId === "string" && creator.pairingId !== "") {
    normalized.pairingId = creator.pairingId.slice(0, 128);
  }
  return normalized;
}

function elevationScopes(value, label) {
  let scopes;
  try {
    scopes = parseScopes(value);
  } catch {
    throw new Error(`client-gateway: token state ${label} has invalid scopes`);
  }
  if (scopes.includes("owner")) {
    throw new Error(`client-gateway: token state ${label} must not contain the owner scope`);
  }
  return scopes;
}

function validateElevationRequestRecord(record, id) {
  if (
    !isRecord(record) ||
    typeof record.sessionId !== "string" ||
    record.sessionId === "" ||
    typeof record.expiresAt !== "number" ||
    !Number.isFinite(record.expiresAt) ||
    !ELEVATION_REQUEST_STATUSES.has(record.status)
  ) {
    throw new Error(`client-gateway: token state elevation request ${id} has an unsupported format`);
  }
  elevationScopes(record.scopes, `elevation request ${id}`);
  if (record.reason !== undefined && record.reason !== null && typeof record.reason !== "string") {
    throw new Error(`client-gateway: token state elevation request ${id} has an invalid reason`);
  }
}

function validateElevationGrantRecord(record, id) {
  if (
    !isRecord(record) ||
    typeof record.sessionId !== "string" ||
    record.sessionId === "" ||
    typeof record.requestId !== "string" ||
    record.requestId === "" ||
    typeof record.approvedBySessionId !== "string" ||
    record.approvedBySessionId === "" ||
    typeof record.expiresAt !== "number" ||
    !Number.isFinite(record.expiresAt)
  ) {
    throw new Error(`client-gateway: token state elevation grant ${id} has an unsupported format`);
  }
  elevationScopes(record.scopes, `elevation grant ${id}`);
}

/** Access and refresh token lifecycle, with revocation persisted for restarts. */
export class TokenStore {
  /**
   * @param options - signing secret, lifetimes, state path and clock.
   */
  constructor({
    signingSecret,
    accessTtlSeconds,
    refreshTtlSeconds,
    statePath,
    pairingTtlSeconds = 300,
    elevationRequestTtlSeconds = 600,
    elevationGrantTtlSeconds = 900,
    elevationMaxGrantTtlSeconds = 3600,
    onElevationAudit = () => {},
    onLegacyRevoke = () => {},
    now = Date.now,
    log = () => {},
  }) {
    this.signingSecret = signingSecret;
    this.accessTtlSeconds = accessTtlSeconds;
    this.refreshTtlSeconds = refreshTtlSeconds;
    this.statePath = statePath;
    this.pairingTtlSeconds =
      Number.isSafeInteger(pairingTtlSeconds) && pairingTtlSeconds > 0 ? pairingTtlSeconds : 300;
    this.defaultPairingScopes = ["owner"];
    // Client scopes and elevation are retired for the single-tenant model.
    this.elevationEnabled = false;
    this.elevationRequestTtlSeconds = positiveInteger(elevationRequestTtlSeconds, 600);
    this.elevationGrantTtlSeconds = positiveInteger(elevationGrantTtlSeconds, 900);
    this.elevationMaxGrantTtlSeconds = positiveInteger(
      elevationMaxGrantTtlSeconds,
      Math.max(this.elevationGrantTtlSeconds, 3600),
    );
    this.onElevationAudit = typeof onElevationAudit === "function" ? onElevationAudit : () => {};
    this.onLegacyRevoke = typeof onLegacyRevoke === "function" ? onLegacyRevoke : () => {};
    this.now = now;
    this.log = log;
    this.signingKeyFingerprint = createHash("sha256").update(signingSecret).digest("hex");
    this.state = this.load();
    const legacyRevocations = this.revokeLegacyScopedCredentials();
    if (legacyRevocations.sessions.length > 0 || legacyRevocations.pairingCodes.length > 0) {
      this.save();
    }
    if (
      !this.elevationEnabled &&
      (Object.keys(this.state.elevationRequests).length > 0 ||
        Object.keys(this.state.elevationGrants).length > 0)
    ) {
      // Disabling elevation must not leave previously issued grants effective.
      this.clearAllElevation("elevation-disabled");
      this.save();
    }
    this.prune();
    if (this.state.signingKeyFingerprint === undefined) {
      this.state.signingKeyFingerprint = this.signingKeyFingerprint;
    } else if (this.state.signingKeyFingerprint !== this.signingKeyFingerprint) {
      // A rotated signing secret invalidates access signatures already; also
      // discard every refresh token so rotation is a complete session reset.
      this.state.epoch += 1;
      this.state.refreshTokens = {};
      this.state.sessions = {};
      this.state.pairingCodes = {};
      this.state.pushSubscriptions = {};
      this.clearAllElevation("signing-key-rotation");
      this.state.signingKeyFingerprint = this.signingKeyFingerprint;
      this.save();
    }
  }

  load() {
    if (!existsSync(this.statePath)) return defaultState();
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
    } catch {
      throw new Error("client-gateway: token state file is not valid JSON");
    }
    if (
      !isRecord(parsed) ||
      parsed.version !== STATE_VERSION ||
      !Number.isSafeInteger(parsed.epoch) ||
      parsed.epoch < 0 ||
      !isRecord(parsed.refreshTokens) ||
      !isRecord(parsed.revokedAccess) ||
      (parsed.sessions !== undefined && !isRecord(parsed.sessions)) ||
      (parsed.pairingCodes !== undefined && !isRecord(parsed.pairingCodes)) ||
      (parsed.pushSubscriptions !== undefined && !isRecord(parsed.pushSubscriptions)) ||
      (parsed.elevationRequests !== undefined && !isRecord(parsed.elevationRequests)) ||
      (parsed.elevationGrants !== undefined && !isRecord(parsed.elevationGrants)) ||
      (parsed.signingKeyFingerprint !== undefined && typeof parsed.signingKeyFingerprint !== "string")
    ) {
      throw new Error("client-gateway: token state file has an unsupported format");
    }
    for (const [id, session] of Object.entries(isRecord(parsed.sessions) ? parsed.sessions : {})) {
      if (!isRecord(session)) continue;
      if (session.scopes !== undefined) {
        try {
          parseScopes(session.scopes);
        } catch {
          throw new Error(`client-gateway: token state session ${id} has invalid scopes`);
        }
      }
      if (
        session.label !== undefined &&
        (typeof session.label !== "string" || [...session.label].length > MAX_LABEL_LENGTH)
      ) {
        throw new Error(`client-gateway: token state session ${id} has an invalid label`);
      }
    }
    for (const [id, record] of Object.entries(isRecord(parsed.pairingCodes) ? parsed.pairingCodes : {})) {
      if (!isRecord(record)) continue;
      if (record.scopes !== undefined) {
        try {
          parseScopes(record.scopes);
        } catch {
          throw new Error(`client-gateway: token state pairing code ${id} has invalid scopes`);
        }
      }
      if (
        record.label !== undefined &&
        (typeof record.label !== "string" || [...record.label].length > MAX_LABEL_LENGTH)
      ) {
        throw new Error(`client-gateway: token state pairing code ${id} has an invalid label`);
      }
    }
    for (const [id, record] of Object.entries(isRecord(parsed.elevationRequests) ? parsed.elevationRequests : {})) {
      validateElevationRequestRecord(record, id);
    }
    for (const [id, record] of Object.entries(isRecord(parsed.elevationGrants) ? parsed.elevationGrants : {})) {
      validateElevationGrantRecord(record, id);
    }
    return {
      ...parsed,
      sessions: isRecord(parsed.sessions) ? parsed.sessions : {},
      pairingCodes: isRecord(parsed.pairingCodes) ? parsed.pairingCodes : {},
      pushSubscriptions: isRecord(parsed.pushSubscriptions) ? parsed.pushSubscriptions : {},
      elevationRequests: isRecord(parsed.elevationRequests) ? parsed.elevationRequests : {},
      elevationGrants: isRecord(parsed.elevationGrants) ? parsed.elevationGrants : {},
    };
  }

  save() {
    this.prune();
    mkdirSync(dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.state)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, this.statePath);
    chmodSync(this.statePath, 0o600);
  }

  prune() {
    this.expireElevation();
    const current = this.now();
    for (const [hash, record] of Object.entries(this.state.refreshTokens)) {
      if (!isRecord(record) || typeof record.expiresAt !== "number" || record.expiresAt <= current) {
        delete this.state.refreshTokens[hash];
      }
    }
    for (const [jti, expiresAt] of Object.entries(this.state.revokedAccess)) {
      if (typeof expiresAt !== "number" || expiresAt <= current) delete this.state.revokedAccess[jti];
    }
    for (const [id, session] of Object.entries(this.state.sessions)) {
      if (!isRecord(session) || typeof session.expiresAt !== "number") {
        delete this.state.sessions[id];
        continue;
      }
      if (session.expiresAt + SESSION_RETENTION_MS <= current) delete this.state.sessions[id];
    }
    for (const [id, record] of Object.entries(this.state.pairingCodes)) {
      if (!isRecord(record) || typeof record.expiresAt !== "number") {
        delete this.state.pairingCodes[id];
        continue;
      }
      if (record.expiresAt + PAIRING_RETENTION_MS <= current) delete this.state.pairingCodes[id];
    }
    for (const [id, subscription] of Object.entries(this.state.pushSubscriptions)) {
      if (!isRecord(subscription) || typeof subscription.expiresAt !== "number" || subscription.expiresAt <= current) {
        delete this.state.pushSubscriptions[id];
        continue;
      }
      const session = this.state.sessions[subscription.sessionId];
      if (
        !isRecord(session) ||
        (session.revokedAt !== null && session.revokedAt !== undefined) ||
        (typeof session.expiresAt === "number" && session.expiresAt <= current)
      ) {
        delete this.state.pushSubscriptions[id];
      }
    }
    for (const [id, request] of Object.entries(this.state.elevationRequests)) {
      if (!isRecord(request) || typeof request.expiresAt !== "number") {
        delete this.state.elevationRequests[id];
        continue;
      }
      if (request.expiresAt + ELEVATION_RETENTION_MS <= current) delete this.state.elevationRequests[id];
    }
    for (const [id, grant] of Object.entries(this.state.elevationGrants)) {
      if (!isRecord(grant)) delete this.state.elevationGrants[id];
    }
  }

  emitElevation(entry) {
    try {
      this.onElevationAudit(entry);
    } catch {
      // Audit failure must never change an authorization decision.
    }
  }

  emitLegacyRevoke(entry) {
    try {
      this.onLegacyRevoke(entry);
    } catch {
      // Audit failure must never change an authorization decision.
    }
  }

  /**
   * Retire credentials issued under the removed client-scope model. Explicit
   * non-owner scopes are revoked rather than promoted to owner. Records with no
   * scopes are legacy owner credentials and remain valid.
   */
  revokeLegacyScopedCredentials() {
    const current = this.now();
    const sessions = [];
    for (const [id, session] of Object.entries(this.state.sessions)) {
      if (!isRecord(session) || session.scopes === undefined) continue;
      const scopes = legacyScopes(session.scopes);
      if (scopes.length === 1 && scopes[0] === "owner") continue;
      if (session.revokedAt !== null && session.revokedAt !== undefined) continue;
      session.revokedAt = current;
      for (const record of Object.values(this.state.refreshTokens)) {
        if (
          isRecord(record) &&
          record.sessionId === id &&
          (record.revokedAt === null || record.revokedAt === undefined)
        ) {
          record.revokedAt = current;
        }
      }
      for (const [subscriptionId, subscription] of Object.entries(this.state.pushSubscriptions)) {
        if (isRecord(subscription) && subscription.sessionId === id) {
          delete this.state.pushSubscriptions[subscriptionId];
        }
      }
      sessions.push({ id, scopes });
      this.emitLegacyRevoke({
        event: "session.revoke",
        outcome: "ok",
        reason: "gateway/legacy-scope-revoked",
        principal: "owner",
        sessionId: id,
        scopes,
      });
    }
    const pairingCodes = [];
    for (const [id, record] of Object.entries(this.state.pairingCodes)) {
      if (!isRecord(record) || record.scopes === undefined) continue;
      const scopes = legacyScopes(record.scopes);
      if (scopes.length === 1 && scopes[0] === "owner") continue;
      if (record.revokedAt !== null && record.revokedAt !== undefined) continue;
      if (record.usedAt !== null && record.usedAt !== undefined) continue;
      record.revokedAt = current;
      pairingCodes.push({ id, scopes });
      this.emitLegacyRevoke({
        event: "pairing.revoke",
        outcome: "ok",
        reason: "gateway/legacy-scope-revoked",
        principal: "owner",
        pairingId: id,
        scopes,
      });
    }
    return { sessions, pairingCodes };
  }

  elevationRequestMetadata(record) {
    return {
      id: record.id,
      sessionId: record.sessionId,
      scopes: legacyScopes(record.scopes),
      reason: typeof record.reason === "string" ? record.reason : null,
      status: record.status,
      createdAt: record.createdAt ?? null,
      expiresAt: record.expiresAt,
      decidedAt: record.decidedAt ?? null,
      decidedBySessionId: record.decidedBySessionId ?? null,
      approvedScopes: record.approvedScopes === undefined ? null : legacyScopes(record.approvedScopes),
      grantId: record.grantId ?? null,
    };
  }

  elevationGrantMetadata(record) {
    return {
      id: record.id,
      requestId: record.requestId,
      sessionId: record.sessionId,
      scopes: legacyScopes(record.scopes),
      createdAt: record.createdAt ?? null,
      expiresAt: record.expiresAt,
      approvedBySessionId: record.approvedBySessionId,
      status: "active",
    };
  }

  clearAllElevation(reason) {
    const requests = isRecord(this.state.elevationRequests) ? this.state.elevationRequests : {};
    const grants = isRecord(this.state.elevationGrants) ? this.state.elevationGrants : {};
    let changed = Object.keys(requests).length > 0 || Object.keys(grants).length > 0;
    for (const [id, grant] of Object.entries(grants)) {
      changed = true;
      if (!isRecord(grant)) continue;
      this.emitElevation({
        event: "elevation.revoke",
        outcome: "ok",
        reason,
        kind: "grant",
        elevationGrantId: grant.id ?? id,
        elevationRequestId: grant.requestId,
        sessionId: grant.sessionId,
        approverSessionId: grant.approvedBySessionId,
        scopes: legacyScopes(grant.scopes),
      });
    }
    for (const [id, request] of Object.entries(requests)) {
      if (!isRecord(request) || request.status !== "pending") continue;
      this.emitElevation({
        event: "elevation.revoke",
        outcome: "ok",
        reason,
        kind: "request",
        elevationRequestId: request.id ?? id,
        sessionId: request.sessionId,
        scopes: legacyScopes(request.scopes),
      });
    }
    this.state.elevationRequests = {};
    this.state.elevationGrants = {};
    return changed;
  }

  clearElevationForSession(id, reason) {
    let changed = false;
    for (const [grantId, grant] of Object.entries(this.state.elevationGrants)) {
      if (!isRecord(grant)) {
        delete this.state.elevationGrants[grantId];
        changed = true;
        continue;
      }
      if (grant.sessionId !== id && grant.approvedBySessionId !== id) continue;
      const why = grant.sessionId === id ? reason : "approver-session-revoked";
      delete this.state.elevationGrants[grantId];
      this.markElevationRequestRevoked(grant.requestId, id);
      changed = true;
      this.emitElevation({
        event: "elevation.revoke",
        outcome: "ok",
        reason: why,
        kind: "grant",
        elevationGrantId: grant.id ?? grantId,
        elevationRequestId: grant.requestId,
        sessionId: grant.sessionId,
        approverSessionId: grant.approvedBySessionId,
        scopes: legacyScopes(grant.scopes),
      });
    }
    for (const [requestId, request] of Object.entries(this.state.elevationRequests)) {
      if (!isRecord(request)) {
        delete this.state.elevationRequests[requestId];
        changed = true;
        continue;
      }
      if (request.sessionId !== id) continue;
      const wasPending = request.status === "pending";
      delete this.state.elevationRequests[requestId];
      changed = true;
      if (wasPending) {
        this.emitElevation({
          event: "elevation.revoke",
          outcome: "ok",
          reason: "session-revoked",
          kind: "request",
          elevationRequestId: request.id ?? requestId,
          sessionId: request.sessionId,
          scopes: legacyScopes(request.scopes),
        });
      }
    }
    return changed;
  }

  markElevationRequestRevoked(requestId, actorSessionId) {
    const request = this.state.elevationRequests[requestId];
    if (!isRecord(request) || request.status !== "approved") return;
    request.status = "revoked";
    request.decidedAt = this.now();
    if (typeof actorSessionId === "string" && actorSessionId !== "") {
      request.decidedBySessionId = actorSessionId;
    }
  }

  /**
   * Expire requests/grants and drop grants whose approver or beneficiary is no
   * longer valid. Called by prune and by every authorization read, so a stale
   * record can never outlive its TTL or its approver.
   */
  expireElevation() {
    if (!isRecord(this.state.elevationRequests)) this.state.elevationRequests = {};
    if (!isRecord(this.state.elevationGrants)) this.state.elevationGrants = {};
    const current = this.now();
    let changed = false;
    for (const [id, request] of Object.entries(this.state.elevationRequests)) {
      if (!isRecord(request)) {
        delete this.state.elevationRequests[id];
        changed = true;
        continue;
      }
      if (request.status !== "pending") continue;
      let reason;
      if (typeof request.expiresAt !== "number" || request.expiresAt <= current) {
        reason = "ttl";
      } else {
        const session = this.state.sessions[request.sessionId];
        if (
          !isRecord(session) ||
          (session.revokedAt !== null && session.revokedAt !== undefined) ||
          (typeof session.expiresAt === "number" && session.expiresAt <= current)
        ) {
          reason = "session-invalid";
        }
      }
      if (reason === undefined) continue;
      changed = true;
      if (reason === "ttl") {
        request.status = "expired";
        request.decidedAt = current;
        this.emitElevation({
          event: "elevation.expire",
          outcome: "expired",
          reason: "ttl",
          kind: "request",
          elevationRequestId: request.id ?? id,
          sessionId: request.sessionId,
          scopes: legacyScopes(request.scopes),
          expiresAt: request.expiresAt,
        });
      } else {
        request.status = "revoked";
        request.decidedAt = current;
        this.emitElevation({
          event: "elevation.revoke",
          outcome: "ok",
          reason: "session-invalid",
          kind: "request",
          elevationRequestId: request.id ?? id,
          sessionId: request.sessionId,
          scopes: legacyScopes(request.scopes),
        });
      }
    }
    for (const [id, grant] of Object.entries(this.state.elevationGrants)) {
      if (!isRecord(grant)) {
        delete this.state.elevationGrants[id];
        changed = true;
        continue;
      }
      let reason;
      if (typeof grant.expiresAt !== "number" || grant.expiresAt <= current) {
        reason = "ttl";
      } else {
        const beneficiary = this.state.sessions[grant.sessionId];
        if (
          !isRecord(beneficiary) ||
          (beneficiary.revokedAt !== null && beneficiary.revokedAt !== undefined) ||
          (typeof beneficiary.expiresAt === "number" && beneficiary.expiresAt <= current)
        ) {
          reason = "session-invalid";
        } else {
          const approver = this.state.sessions[grant.approvedBySessionId];
          if (
            !isRecord(approver) ||
            (approver.revokedAt !== null && approver.revokedAt !== undefined) ||
            (typeof approver.expiresAt === "number" && approver.expiresAt <= current)
          ) {
            reason = "approver-invalid";
          } else if (!allowsScopes(legacyScopes(approver.scopes), legacyScopes(grant.scopes))) {
            reason = "approver-scope-removed";
          }
        }
      }
      if (reason === undefined) continue;
      delete this.state.elevationGrants[id];
      changed = true;
      if (reason === "ttl") {
        this.emitElevation({
          event: "elevation.expire",
          outcome: "expired",
          reason: "ttl",
          kind: "grant",
          elevationGrantId: grant.id ?? id,
          elevationRequestId: grant.requestId,
          sessionId: grant.sessionId,
          approverSessionId: grant.approvedBySessionId,
          scopes: legacyScopes(grant.scopes),
          expiresAt: grant.expiresAt,
        });
      } else {
        this.markElevationRequestRevoked(grant.requestId, grant.approvedBySessionId);
        this.emitElevation({
          event: "elevation.revoke",
          outcome: "ok",
          reason,
          kind: "grant",
          elevationGrantId: grant.id ?? id,
          elevationRequestId: grant.requestId,
          sessionId: grant.sessionId,
          approverSessionId: grant.approvedBySessionId,
          scopes: legacyScopes(grant.scopes),
        });
      }
    }
    return changed;
  }

  findElevationRequest(id) {
    this.expireElevation();
    const record = this.state.elevationRequests[id];
    return isRecord(record) ? this.elevationRequestMetadata(record) : undefined;
  }

  findElevationGrant(id) {
    this.expireElevation();
    const record = this.state.elevationGrants[id];
    return isRecord(record) ? this.elevationGrantMetadata(record) : undefined;
  }

  findElevationGrantByRequest(requestId) {
    this.expireElevation();
    for (const record of Object.values(this.state.elevationGrants)) {
      if (isRecord(record) && record.requestId === requestId) return this.elevationGrantMetadata(record);
    }
    return undefined;
  }

  listElevationRequests({ sessionId, status } = {}) {
    this.expireElevation();
    return Object.values(this.state.elevationRequests)
      .filter(isRecord)
      .filter((record) => sessionId === undefined || record.sessionId === sessionId)
      .filter((record) => status === undefined || record.status === status)
      .map((record) => this.elevationRequestMetadata(record))
      .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
  }

  listElevationGrants({ sessionId } = {}) {
    this.expireElevation();
    return Object.values(this.state.elevationGrants)
      .filter(isRecord)
      .filter((record) => sessionId === undefined || record.sessionId === sessionId)
      .map((record) => this.elevationGrantMetadata(record))
      .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0));
  }

  createElevationRequest({ sessionId, scopes, reason } = {}) {
    const id = `${ELEVATION_REQUEST_PREFIX}${base64url(randomBytes(16))}`;
    const current = this.now();
    const record = {
      id,
      sessionId,
      scopes: parseScopes(scopes),
      status: "pending",
      createdAt: current,
      expiresAt: current + this.elevationRequestTtlSeconds * 1000,
      decidedAt: null,
      decidedBySessionId: null,
      approvedScopes: null,
      grantId: null,
    };
    if (typeof reason === "string" && reason !== "") record.reason = reason;
    this.state.elevationRequests[id] = record;
    this.save();
    return this.elevationRequestMetadata(record);
  }

  approveElevationRequest({ requestId, approverSessionId, scopes, durationMs } = {}) {
    const request = this.state.elevationRequests[requestId];
    if (!isRecord(request) || request.status !== "pending") return undefined;
    const current = this.now();
    const grantId = `${ELEVATION_GRANT_PREFIX}${base64url(randomBytes(16))}`;
    const grant = {
      id: grantId,
      requestId,
      sessionId: request.sessionId,
      scopes: parseScopes(scopes),
      createdAt: current,
      expiresAt: current + durationMs,
      approvedBySessionId: approverSessionId,
    };
    this.state.elevationGrants[grantId] = grant;
    request.status = "approved";
    request.decidedAt = current;
    request.decidedBySessionId = approverSessionId;
    request.approvedScopes = [...grant.scopes];
    request.grantId = grantId;
    this.save();
    return {
      request: this.elevationRequestMetadata(request),
      grant: this.elevationGrantMetadata(grant),
    };
  }

  denyElevationRequest({ requestId, approverSessionId } = {}) {
    const request = this.state.elevationRequests[requestId];
    if (!isRecord(request) || request.status !== "pending") return undefined;
    request.status = "denied";
    request.decidedAt = this.now();
    if (typeof approverSessionId === "string" && approverSessionId !== "") {
      request.decidedBySessionId = approverSessionId;
    }
    this.save();
    return this.elevationRequestMetadata(request);
  }

  revokeElevationGrant({ grantId, actorSessionId } = {}) {
    const grant = this.state.elevationGrants[grantId];
    if (!isRecord(grant)) return undefined;
    const metadata = this.elevationGrantMetadata(grant);
    delete this.state.elevationGrants[grantId];
    this.markElevationRequestRevoked(grant.requestId, actorSessionId);
    this.save();
    return { grant: metadata };
  }

  revokeElevationRequest({ requestId, actorSessionId } = {}) {
    const request = this.state.elevationRequests[requestId];
    if (!isRecord(request)) return undefined;
    let grant;
    if (request.status === "approved") {
      const active = this.findElevationGrantByRequest(requestId);
      if (active !== undefined) {
        const raw = this.state.elevationGrants[active.id];
        if (isRecord(raw)) {
          grant = this.elevationGrantMetadata(raw);
          delete this.state.elevationGrants[active.id];
        }
      }
    }
    request.status = "revoked";
    request.decidedAt = this.now();
    if (typeof actorSessionId === "string" && actorSessionId !== "") {
      request.decidedBySessionId = actorSessionId;
    }
    this.save();
    return {
      request: this.elevationRequestMetadata(request),
      ...(grant === undefined ? {} : { grant }),
    };
  }

  activeGrantScopes(sessionId) {
    if (!this.elevationEnabled) return [];
    this.expireElevation();
    const scopes = new Set();
    for (const grant of Object.values(this.state.elevationGrants)) {
      if (!isRecord(grant) || grant.sessionId !== sessionId) continue;
      for (const scope of legacyScopes(grant.scopes)) scopes.add(scope);
    }
    return [...scopes].sort();
  }

  sessionEffectiveScopes(sessionId) {
    const session = this.state.sessions[sessionId];
    if (!isRecord(session)) return undefined;
    return ["owner"];
  }

  elevationsForSession(sessionId) {
    if (!this.elevationEnabled || typeof sessionId !== "string" || sessionId === "") return [];
    this.expireElevation();
    return Object.values(this.state.elevationGrants)
      .filter(isRecord)
      .filter((grant) => grant.sessionId === sessionId)
      .map((grant) => ({
        id: grant.id,
        scopes: legacyScopes(grant.scopes),
        expiresAt: grant.expiresAt,
      }))
      .sort((left, right) => left.expiresAt - right.expiresAt);
  }

  createSession(creator, { scopes, label } = {}) {
    const id = `${SESSION_PREFIX}${base64url(randomBytes(16))}`;
    const current = this.now();
    const record = {
      id,
      createdAt: current,
      lastUsedAt: current,
      expiresAt: current + this.refreshTtlSeconds * 1000,
      revokedAt: null,
      accessExpiresAt: null,
      scopes: ["owner"],
      creator: normalizeCreator(creator),
    };
    const normalizedLabel = normalizeLabel(label);
    if (normalizedLabel !== undefined) record.label = normalizedLabel;
    this.state.sessions[id] = record;
    return id;
  }

  sessionMetadata(session) {
    const current = this.now();
    const revokedAt = session.revokedAt ?? null;
    const status =
      revokedAt !== null
        ? "revoked"
        : typeof session.expiresAt === "number" && session.expiresAt <= current
          ? "expired"
          : "active";
    return {
      id: session.id,
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt,
      expiresAt: session.expiresAt,
      accessExpiresAt: session.accessExpiresAt ?? null,
      revokedAt,
      status,
      scopes: legacyScopes(session.scopes),
      label: session.label ?? null,
      creator: normalizeCreator(session.creator),
    };
  }

  getSession(id) {
    const session = this.state.sessions[id];
    return isRecord(session) ? this.sessionMetadata(session) : undefined;
  }

  listSessions() {
    return Object.values(this.state.sessions)
      .filter(isRecord)
      .map((session) => this.sessionMetadata(session))
      .sort((left, right) => right.createdAt - left.createdAt);
  }

  sessionScopesById(id) {
    return this.sessionEffectiveScopes(id);
  }

  /**
   * Every valid gateway credential is a user token with owner authority. Legacy
   * credentials that explicitly carried a non-owner scope are rejected rather
   * than promoted; credentials with no scopes are legacy owner tokens.
   */
  accessScopes(payload) {
    if (!isRecord(payload)) throw new TokenError("gateway/unauthorized", "invalid access token");
    if (typeof payload.sid === "string" && payload.sid !== "") {
      const session = this.state.sessions[payload.sid];
      if (!isRecord(session) || (session.revokedAt !== null && session.revokedAt !== undefined)) {
        throw new TokenError("gateway/token-revoked", "access token has been revoked");
      }
      if (typeof session.expiresAt === "number" && session.expiresAt <= this.now()) {
        throw new TokenError("gateway/token-revoked", "access token has been revoked");
      }
      if (session.scopes !== undefined) {
        const stored = legacyScopes(session.scopes);
        if (stored.length !== 1 || stored[0] !== "owner") {
          throw new TokenError("gateway/token-revoked", "legacy scoped session has been revoked");
        }
      }
      return ["owner"];
    }
    if (payload.scopes !== undefined) {
      let scopes;
      try {
        scopes = parseScopes(payload.scopes);
      } catch {
        throw new TokenError("gateway/unauthorized", "invalid access token");
      }
      if (scopes.length !== 1 || scopes[0] !== "owner") {
        throw new TokenError("gateway/token-revoked", "legacy scoped token is no longer valid");
      }
    }
    return ["owner"];
  }

  issueAccess(sessionId) {
    const issuedAt = Math.floor(this.now() / 1000);
    const expiresAt = issuedAt + this.accessTtlSeconds;
    const session = typeof sessionId === "string" && sessionId !== "" ? this.state.sessions[sessionId] : undefined;
    const payload = {
      iss: ISSUER,
      aud: AUDIENCE,
      sub: "owner",
      typ: ACCESS_TYPE,
      iat: issuedAt,
      exp: expiresAt,
      jti: base64url(randomBytes(18)),
      epoch: this.state.epoch,
    };
    if (typeof sessionId === "string" && sessionId !== "") payload.sid = sessionId;
    payload.scopes = ["owner"];
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = base64url(JSON.stringify(payload));
    const token = `${header}.${body}.${base64url(signature(this.signingSecret, `${header}.${body}`))}`;
    if (isRecord(session)) session.accessExpiresAt = expiresAt * 1000;
    return { token, payload, expiresAt: expiresAt * 1000 };
  }

  issueRefresh(sessionId) {
    const token = `${REFRESH_PREFIX}${base64url(randomBytes(32))}`;
    const hash = createHash("sha256").update(token).digest("hex");
    const record = {
      createdAt: this.now(),
      expiresAt: this.now() + this.refreshTtlSeconds * 1000,
      revokedAt: null,
    };
    if (typeof sessionId === "string" && sessionId !== "") record.sessionId = sessionId;
    this.state.refreshTokens[hash] = record;
    if (typeof sessionId === "string" && sessionId !== "") {
      const session = this.state.sessions[sessionId];
      if (isRecord(session)) session.expiresAt = record.expiresAt;
    }
    this.save();
    return token;
  }

  issuePair({ creator, sessionId, scopes, label } = {}) {
    const existing = typeof sessionId === "string" && sessionId !== "" ? this.state.sessions[sessionId] : undefined;
    let sid;
    if (sessionId !== undefined) {
      // Refresh/rotation must reuse an active session. It never creates a new
      // session and never changes scopes.
      if (
        typeof sessionId !== "string" ||
        sessionId === "" ||
        !isRecord(existing) ||
        (existing.revokedAt !== null && existing.revokedAt !== undefined) ||
        typeof existing.expiresAt !== "number" ||
        existing.expiresAt <= this.now()
      ) {
        throw new TokenError("gateway/invalid-refresh-token", "refresh token is not bound to an active session");
      }
      sid = sessionId;
      existing.lastUsedAt = this.now();
    } else {
      sid = this.createSession(creator, { scopes, label });
    }
    const session = this.state.sessions[sid];
    const access = this.issueAccess(sid);
    const refreshToken = this.issueRefresh(sid);
    return {
      accessToken: access.token,
      refreshToken,
      expiresIn: this.accessTtlSeconds,
      refreshExpiresIn: this.refreshTtlSeconds,
      expiresAt: access.expiresAt,
      payload: access.payload,
      sessionId: sid,
      scopes: legacyScopes(session.scopes),
      label: session.label ?? null,
    };
  }

  verifyAccess(token) {
    if (typeof token !== "string") throw new TokenError("gateway/unauthorized", "invalid access token");
    const parts = token.split(".");
    if (parts.length !== 3) throw new TokenError("gateway/unauthorized", "invalid access token");
    const [headerPart, bodyPart, signaturePart] = parts;
    if (headerPart === undefined || bodyPart === undefined || signaturePart === undefined) {
      throw new TokenError("gateway/unauthorized", "invalid access token");
    }
    const expected = signature(this.signingSecret, `${headerPart}.${bodyPart}`);
    const actual = decodeBase64url(signaturePart);
    if (actual === undefined || !equalBytes(actual, expected)) {
      throw new TokenError("gateway/unauthorized", "invalid access token");
    }
    let header;
    let payload;
    try {
      const headerBytes = decodeBase64url(headerPart);
      const bodyBytes = decodeBase64url(bodyPart);
      if (headerBytes === undefined || bodyBytes === undefined) throw new Error("bad encoding");
      header = JSON.parse(headerBytes.toString("utf8"));
      payload = JSON.parse(bodyBytes.toString("utf8"));
    } catch {
      throw new TokenError("gateway/unauthorized", "invalid access token");
    }
    if (
      !isRecord(header) ||
      header.alg !== "HS256" ||
      !isRecord(payload) ||
      payload.iss !== ISSUER ||
      payload.aud !== AUDIENCE ||
      payload.sub !== "owner" ||
      payload.typ !== ACCESS_TYPE ||
      typeof payload.iat !== "number" ||
      typeof payload.exp !== "number" ||
      typeof payload.jti !== "string" ||
      !Number.isSafeInteger(payload.epoch)
    ) {
      throw new TokenError("gateway/unauthorized", "invalid access token");
    }
    if (payload.scopes !== undefined) {
      let scopes;
      try {
        scopes = parseScopes(payload.scopes);
      } catch {
        throw new TokenError("gateway/unauthorized", "invalid access token");
      }
      if (scopes.length !== 1 || scopes[0] !== "owner") {
        throw new TokenError("gateway/token-revoked", "legacy scoped token is no longer valid");
      }
    }
    if (payload.exp * 1000 <= this.now()) {
      throw new TokenError("gateway/token-expired", "access token has expired");
    }
    if (payload.epoch !== this.state.epoch) {
      throw new TokenError("gateway/token-revoked", "access token has been revoked");
    }
    if (Object.hasOwn(this.state.revokedAccess, payload.jti)) {
      throw new TokenError("gateway/token-revoked", "access token has been revoked");
    }
    if (typeof payload.sid === "string") {
      const session = this.state.sessions[payload.sid];
      if (!isRecord(session)) {
        throw new TokenError("gateway/token-revoked", "access token has been revoked");
      }
      if (session.revokedAt !== null && session.revokedAt !== undefined) {
        throw new TokenError("gateway/token-revoked", "access token has been revoked");
      }
      if (typeof session.expiresAt === "number" && session.expiresAt <= this.now()) {
        throw new TokenError("gateway/token-revoked", "access token has been revoked");
      }
      // Session activity is in-memory metadata; the next state write persists it.
      session.lastUsedAt = this.now();
    }
    return payload;
  }

  refreshRecord(token) {
    if (typeof token !== "string" || !token.startsWith(REFRESH_PREFIX)) return undefined;
    const hash = createHash("sha256").update(token).digest("hex");
    return { hash, record: this.state.refreshTokens[hash] };
  }

  consumeRefresh(token) {
    const found = this.refreshRecord(token);
    if (found === undefined || found.record === undefined) {
      throw new TokenError("gateway/invalid-refresh-token", "invalid refresh token");
    }
    const { hash, record } = found;
    if (!isRecord(record) || typeof record.expiresAt !== "number") {
      throw new TokenError("gateway/invalid-refresh-token", "invalid refresh token");
    }
    if (record.revokedAt !== null && record.revokedAt !== undefined) {
      throw new TokenError("gateway/invalid-refresh-token", "refresh token has been revoked");
    }
    if (typeof record.sessionId === "string") {
      const session = this.state.sessions[record.sessionId];
      if (
        !isRecord(session) ||
        (session.revokedAt !== null && session.revokedAt !== undefined) ||
        (typeof session.expiresAt === "number" && session.expiresAt <= this.now())
      ) {
        throw new TokenError("gateway/invalid-refresh-token", "refresh token has been revoked");
      }
      session.lastUsedAt = this.now();
    }
    if (record.expiresAt <= this.now()) {
      delete this.state.refreshTokens[hash];
      this.save();
      throw new TokenError("gateway/invalid-refresh-token", "refresh token has expired");
    }
    record.revokedAt = this.now();
    this.save();
    return record;
  }

  /** Validate a refresh token without consuming or rotating it. */
  validateRefresh(token) {
    const found = this.refreshRecord(token);
    if (found === undefined || found.record === undefined) {
      throw new TokenError("gateway/invalid-refresh-token", "invalid refresh token");
    }
    const { record } = found;
    if (!isRecord(record) || typeof record.expiresAt !== "number") {
      throw new TokenError("gateway/invalid-refresh-token", "invalid refresh token");
    }
    if (record.revokedAt !== null && record.revokedAt !== undefined) {
      throw new TokenError("gateway/invalid-refresh-token", "refresh token has been revoked");
    }
    if (record.expiresAt <= this.now()) {
      throw new TokenError("gateway/invalid-refresh-token", "refresh token has expired");
    }
    if (typeof record.sessionId === "string") {
      const session = this.state.sessions[record.sessionId];
      if (
        !isRecord(session) ||
        (session.revokedAt !== null && session.revokedAt !== undefined) ||
        (typeof session.expiresAt === "number" && session.expiresAt <= this.now())
      ) {
        throw new TokenError("gateway/invalid-refresh-token", "refresh token has been revoked");
      }
    }
    return record;
  }

  revokeRefresh(token) {
    const found = this.refreshRecord(token);
    if (found === undefined || found.record === undefined) return false;
    if (found.record.revokedAt !== null && found.record.revokedAt !== undefined) return true;
    found.record.revokedAt = this.now();
    this.save();
    return true;
  }

  revokeAccess(payload) {
    if (!isRecord(payload) || typeof payload.jti !== "string" || typeof payload.exp !== "number") return;
    this.state.revokedAccess[payload.jti] = payload.exp * 1000;
    this.save();
  }

  revokeAll() {
    this.state.epoch += 1;
    const current = this.now();
    for (const record of Object.values(this.state.refreshTokens)) {
      if (isRecord(record) && (record.revokedAt === null || record.revokedAt === undefined)) {
        record.revokedAt = current;
      }
    }
    for (const session of Object.values(this.state.sessions)) {
      if (isRecord(session) && (session.revokedAt === null || session.revokedAt === undefined)) {
        session.revokedAt = current;
      }
    }
    this.state.pushSubscriptions = {};
    this.clearAllElevation("all-sessions");
    this.save();
  }

  revokeSession(id) {
    const session = this.state.sessions[id];
    if (!isRecord(session)) return false;
    const current = this.now();
    if (session.revokedAt === null || session.revokedAt === undefined) session.revokedAt = current;
    for (const record of Object.values(this.state.refreshTokens)) {
      if (
        isRecord(record) &&
        record.sessionId === id &&
        (record.revokedAt === null || record.revokedAt === undefined)
      ) {
        record.revokedAt = current;
      }
    }
    for (const [subscriptionId, subscription] of Object.entries(this.state.pushSubscriptions)) {
      if (isRecord(subscription) && subscription.sessionId === id) {
        delete this.state.pushSubscriptions[subscriptionId];
      }
    }
    this.clearElevationForSession(id, "session-revoked");
    this.save();
    return true;
  }

  findPairingRecord(code) {
    const normalized = normalizePairingCode(code);
    if (normalized === undefined) return undefined;
    const hash = hashPairingCode(normalized);
    if (hash === undefined) return undefined;
    for (const record of Object.values(this.state.pairingCodes)) {
      if (isRecord(record) && record.codeHash === hash) return record;
    }
    return undefined;
  }

  pairingRecordStatus(record) {
    if (record.revokedAt !== null && record.revokedAt !== undefined) return "revoked";
    if (record.usedAt !== null && record.usedAt !== undefined) return "used";
    if (typeof record.expiresAt !== "number" || record.expiresAt <= this.now()) return "expired";
    return "active";
  }

  pairingMetadata(record) {
    return {
      id: record.id,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      usedAt: record.usedAt ?? null,
      revokedAt: record.revokedAt ?? null,
      status: this.pairingRecordStatus(record),
      scopes: legacyScopes(record.scopes),
      label: record.label ?? null,
      createdBy: normalizeCreator(record.createdBy),
    };
  }

  createPairingCode({ creator, scopes, label } = {}) {
    const generated = generatePairingCode();
    const id = `${PAIRING_PREFIX}${base64url(randomBytes(12))}`;
    const current = this.now();
    const record = {
      id,
      codeHash: hashPairingCode(generated.normalized),
      createdAt: current,
      expiresAt: current + this.pairingTtlSeconds * 1000,
      usedAt: null,
      revokedAt: null,
      scopes: ["owner"],
      createdBy: normalizeCreator(creator),
    };
    const normalizedLabel = normalizeLabel(label);
    if (normalizedLabel !== undefined) record.label = normalizedLabel;
    this.state.pairingCodes[id] = record;
    this.save();
    return { code: generated.code, record: this.pairingMetadata(record) };
  }

  pairingStatus(code) {
    const record = this.findPairingRecord(code);
    if (record === undefined) return { status: "unknown" };
    return { status: this.pairingRecordStatus(record), record: this.pairingMetadata(record) };
  }

  consumePairingCode(code) {
    const record = this.findPairingRecord(code);
    if (record === undefined) return { ok: false, status: "unknown" };
    const status = this.pairingRecordStatus(record);
    if (status !== "active") {
      return { ok: false, status, record: this.pairingMetadata(record) };
    }
    record.usedAt = this.now();
    this.save();
    return { ok: true, status: "used", record: this.pairingMetadata(record) };
  }

  revokePairingCode(id) {
    const record = this.state.pairingCodes[id];
    if (!isRecord(record)) return undefined;
    if (record.usedAt !== null && record.usedAt !== undefined) {
      return { revoked: false, reason: "used", record: this.pairingMetadata(record) };
    }
    if (record.revokedAt !== null && record.revokedAt !== undefined) {
      return { revoked: true, reason: "already-revoked", record: this.pairingMetadata(record) };
    }
    record.revokedAt = this.now();
    this.save();
    return { revoked: true, reason: "revoked", record: this.pairingMetadata(record) };
  }

  listPairingCodes() {
    return Object.values(this.state.pairingCodes)
      .filter(isRecord)
      .map((record) => this.pairingMetadata(record))
      .sort((left, right) => right.createdAt - left.createdAt);
  }
}

/**
 * Resolve the caller's gateway credential. Bearer takes precedence and never falls
 * back to a cookie when the bearer is invalid.
 * @param headers - Node request headers.
 * @param cookies - parsed Cookie header.
 * @param store - token store.
 * @returns `{ kind, payload }` or undefined when no credential was presented.
 */
export function authenticate(headers, cookies, store) {
  const authorization = headers.authorization;
  if (authorization !== undefined) {
    const match = /^Bearer\s+([^\s]+)$/iu.exec(authorization);
    if (match === null || match[1] === undefined) {
      throw new TokenError("gateway/unauthorized", "invalid authorization header");
    }
    return { kind: "bearer", payload: store.verifyAccess(match[1]) };
  }
  const token = cookies.get(COOKIE.access);
  if (token === undefined) return undefined;
  return { kind: "cookie", payload: store.verifyAccess(token) };
}
