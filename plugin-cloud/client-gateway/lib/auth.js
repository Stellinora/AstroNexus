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
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const ISSUER = "astronexus-client-gateway";
const AUDIENCE = "astronexus-client";
const ACCESS_TYPE = "access";
const REFRESH_PREFIX = "agw_rt_";
const STATE_VERSION = 1;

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
  return { version: STATE_VERSION, epoch: 0, refreshTokens: {}, revokedAccess: {} };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
    now = Date.now,
    log = () => {},
  }) {
    this.signingSecret = signingSecret;
    this.accessTtlSeconds = accessTtlSeconds;
    this.refreshTtlSeconds = refreshTtlSeconds;
    this.statePath = statePath;
    this.now = now;
    this.log = log;
    this.signingKeyFingerprint = createHash("sha256").update(signingSecret).digest("hex");
    this.state = this.load();
    this.prune();
    if (this.state.signingKeyFingerprint === undefined) {
      this.state.signingKeyFingerprint = this.signingKeyFingerprint;
    } else if (this.state.signingKeyFingerprint !== this.signingKeyFingerprint) {
      // A rotated signing secret invalidates access signatures already; also
      // discard every refresh token so rotation is a complete session reset.
      this.state.epoch += 1;
      this.state.refreshTokens = {};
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
      (parsed.signingKeyFingerprint !== undefined && typeof parsed.signingKeyFingerprint !== "string")
    ) {
      throw new Error("client-gateway: token state file has an unsupported format");
    }
    return parsed;
  }

  save() {
    this.prune();
    mkdirSync(dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.state)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, this.statePath);
  }

  prune() {
    const current = this.now();
    for (const [hash, record] of Object.entries(this.state.refreshTokens)) {
      if (!isRecord(record) || typeof record.expiresAt !== "number" || record.expiresAt <= current) {
        delete this.state.refreshTokens[hash];
      }
    }
    for (const [jti, expiresAt] of Object.entries(this.state.revokedAccess)) {
      if (typeof expiresAt !== "number" || expiresAt <= current) delete this.state.revokedAccess[jti];
    }
  }

  issueAccess() {
    const issuedAt = Math.floor(this.now() / 1000);
    const expiresAt = issuedAt + this.accessTtlSeconds;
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
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = base64url(JSON.stringify(payload));
    const token = `${header}.${body}.${base64url(signature(this.signingSecret, `${header}.${body}`))}`;
    return { token, payload, expiresAt: expiresAt * 1000 };
  }

  issueRefresh() {
    const token = `${REFRESH_PREFIX}${base64url(randomBytes(32))}`;
    const hash = createHash("sha256").update(token).digest("hex");
    this.state.refreshTokens[hash] = {
      createdAt: this.now(),
      expiresAt: this.now() + this.refreshTtlSeconds * 1000,
      revokedAt: null,
    };
    this.save();
    return token;
  }

  issuePair() {
    const access = this.issueAccess();
    const refreshToken = this.issueRefresh();
    return {
      accessToken: access.token,
      refreshToken,
      expiresIn: this.accessTtlSeconds,
      refreshExpiresIn: this.refreshTtlSeconds,
      expiresAt: access.expiresAt,
      payload: access.payload,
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
    if (payload.exp * 1000 <= this.now()) {
      throw new TokenError("gateway/token-expired", "access token has expired");
    }
    if (payload.epoch !== this.state.epoch) {
      throw new TokenError("gateway/token-revoked", "access token has been revoked");
    }
    if (Object.hasOwn(this.state.revokedAccess, payload.jti)) {
      throw new TokenError("gateway/token-revoked", "access token has been revoked");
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
    if (record.expiresAt <= this.now()) {
      delete this.state.refreshTokens[hash];
      this.save();
      throw new TokenError("gateway/invalid-refresh-token", "refresh token has expired");
    }
    record.revokedAt = this.now();
    this.save();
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
    this.save();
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
