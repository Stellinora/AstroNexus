/**
 * Gateway push subscription registry.
 *
 * Subscriptions are bound to the gateway client session id carried by the access
 * token, never to a caller-supplied clientId. The state file is the existing
 * private gateway state file (mode 0600). A raw FCM token or UnifiedPush
 * endpoint and its WebPush p256dh/auth keys must be available to send, so they
 * are kept there as capabilities; metadata responses, audit entries and logs
 * only ever expose the token hash and subscription metadata.
 *
 * Session revocation deletes the session's subscriptions. The outbox removes a
 * subscription when a provider reports UNREGISTERED. TTL and per-session limits
 * are enforced here.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-registry
 */

import { createHash, randomBytes } from "node:crypto";

import { GatewayError } from "./http.js";
import { PushProviderRegistry } from "./push-providers.js";
import { normalizeWebPushKeys } from "./webpush.js";

/** Subscription id prefix fixed by this implementation. */
export const PUSH_SUBSCRIPTION_PREFIX = "agpush_";

/** Metadata fields accepted from a client. */
const METADATA_KEYS = new Set(["deviceModel", "deviceName", "osVersion", "locale", "label", "appVersion"]);
const METADATA_LIMIT = 128;
const TOKEN_LIMIT = 4096;
const PLATFORM_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;

/** A safe push-registry failure. */
export class PushRegistryError extends GatewayError {
  constructor(status, code, message) {
    super(status, code, message);
    this.name = "PushRegistryError";
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** SHA-256 hash used for idempotent lookup and audit-free metadata. */
export function hashPushToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function safeMetadataValue(value, field) {
  if (typeof value !== "string") {
    throw new PushRegistryError(400, "gateway/push-metadata-invalid", `${field} must be a string`);
  }
  const text = value.trim();
  if (text === "" || text.length > METADATA_LIMIT || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new PushRegistryError(400, "gateway/push-metadata-invalid", `${field} is invalid`);
  }
  return text;
}

/**
 * Validate the small, non-sensitive client metadata allowlist.
 * @param options - top-level appVersion and optional metadata object.
 * @returns `{ appVersion, metadata }`.
 */
export function normalizePushMetadata({ appVersion, metadata } = {}) {
  let normalizedVersion;
  if (appVersion !== undefined) normalizedVersion = safeMetadataValue(appVersion, "appVersion");
  const normalizedMetadata = {};
  if (metadata !== undefined) {
    if (!isRecord(metadata)) {
      throw new PushRegistryError(400, "gateway/push-metadata-invalid", "metadata must be an object");
    }
    for (const [key, value] of Object.entries(metadata)) {
      if (!METADATA_KEYS.has(key)) {
        throw new PushRegistryError(400, "gateway/push-metadata-invalid", `metadata field ${key} is not allowed`);
      }
      normalizedMetadata[key] = safeMetadataValue(value, `metadata.${key}`);
    }
  }
  if (normalizedVersion === undefined && normalizedMetadata.appVersion !== undefined) {
    normalizedVersion = normalizedMetadata.appVersion;
  }
  delete normalizedMetadata.appVersion;
  return { appVersion: normalizedVersion, metadata: normalizedMetadata };
}

function validToken(token) {
  return (
    typeof token === "string" &&
    token.length > 0 &&
    token.length <= TOKEN_LIMIT &&
    !/[\s\u0000-\u001f\u007f]/u.test(token)
  );
}

/** Push subscription lifecycle backed by the gateway TokenStore state. */
export class PushRegistry {
  /**
   * @param options - token store, provider registry, clock, TTL and per-session limit.
   */
  constructor({
    tokenStore,
    providers = new PushProviderRegistry([{ id: "fcm", platforms: ["android"] }]),
    now = tokenStore?.now ?? Date.now,
    ttlMs = 30 * 24 * 60 * 60 * 1000,
    maxSubscriptionsPerSession = 8,
  } = {}) {
    if (tokenStore === undefined) throw new TypeError("client-gateway: push registry requires a token store");
    this.tokenStore = tokenStore;
    this.providers = providers;
    this.now = now;
    this.ttlMs = ttlMs;
    this.maxSubscriptionsPerSession = maxSubscriptionsPerSession;
    if (!isRecord(tokenStore.state.pushSubscriptions)) tokenStore.state.pushSubscriptions = {};
  }

  get state() {
    return this.tokenStore.state.pushSubscriptions;
  }

  prune() {
    this.tokenStore.prune();
  }

  metadata(record) {
    const expired = typeof record.expiresAt === "number" && record.expiresAt <= this.now();
    const status = record.status === "active" && expired ? "expired" : record.status;
    const output = {
      id: record.id,
      provider: record.provider,
      platform: record.platform,
      createdAt: record.createdAt,
      lastSeen: record.lastSeen,
      expiresAt: record.expiresAt,
      status,
    };
    if (record.appVersion !== undefined) output.appVersion = record.appVersion;
    if (isRecord(record.metadata) && Object.keys(record.metadata).length > 0) {
      output.metadata = { ...record.metadata };
    }
    return output;
  }

  /**
   * Register (or refresh) one device token for the current session.
   * Idempotent by session + provider + token hash.
   */
  register({ sessionId, ownerId = "owner", provider, platform, token, keys, appVersion, metadata } = {}) {
    if (typeof sessionId !== "string" || sessionId === "") {
      throw new PushRegistryError(400, "gateway/push-session-required", "an access token with a session is required");
    }
    const session = this.tokenStore.getSession(sessionId);
    if (session === undefined || session.status !== "active") {
      throw new PushRegistryError(401, "gateway/push-session-invalid", "the gateway session is not active");
    }
    if (typeof provider !== "string" || provider === "" || !this.providers.has(provider)) {
      throw new PushRegistryError(400, "gateway/push-provider-unsupported", "push provider is not supported");
    }
    if (typeof platform !== "string" || !PLATFORM_PATTERN.test(platform)) {
      throw new PushRegistryError(400, "gateway/push-platform-invalid", "push platform is invalid");
    }
    if (!this.providers.supports(provider, platform)) {
      throw new PushRegistryError(400, "gateway/push-platform-unsupported", "push platform is not supported by this provider");
    }
    if (!validToken(token)) {
      throw new PushRegistryError(400, "gateway/push-token-invalid", "push token is invalid");
    }
    const providerInstance = this.providers.get(provider);
    let normalizedKeys;
    if (keys !== undefined) {
      try {
        normalizedKeys = normalizeWebPushKeys(keys);
      } catch (error) {
        throw new PushRegistryError(
          400,
          "gateway/push-keys-invalid",
          error instanceof Error ? error.message : "push keys are invalid",
        );
      }
    }
    if (providerInstance?.requiresKeys === true && normalizedKeys === undefined) {
      throw new PushRegistryError(400, "gateway/push-keys-required", "push keys are required for this provider");
    }
    if (typeof providerInstance?.validateRegistration === "function") {
      const validation = providerInstance.validateRegistration({ token, keys: normalizedKeys });
      if (validation !== undefined && validation.ok === false) {
        throw new PushRegistryError(
          400,
          validation.code ?? "gateway/push-token-invalid",
          validation.message ?? "push endpoint is invalid",
        );
      }
    }
    const normalized = normalizePushMetadata({ appVersion, metadata });
    this.prune();
    const current = this.now();
    const tokenHash = hashPushToken(token);
    let existing;
    for (const record of Object.values(this.state)) {
      if (
        isRecord(record) &&
        record.sessionId === sessionId &&
        record.provider === provider &&
        record.tokenHash === tokenHash
      ) {
        existing = record;
        break;
      }
    }
    if (existing !== undefined) {
      if (existing.status !== "active") {
        existing.status = "active";
        existing.disabledAt = null;
        existing.failureCount = 0;
      }
      existing.ownerId = ownerId;
      existing.lastSeen = current;
      existing.updatedAt = current;
      existing.expiresAt = current + this.ttlMs;
      existing.appVersion = normalized.appVersion;
      existing.metadata = normalized.metadata;
      existing.keys = normalizedKeys;
      this.tokenStore.save();
      return { subscription: this.metadata(existing), created: false };
    }
    const active = Object.values(this.state).filter(
      (record) =>
        isRecord(record) &&
        record.sessionId === sessionId &&
        record.status === "active" &&
        typeof record.expiresAt === "number" &&
        record.expiresAt > current,
    );
    if (active.length >= this.maxSubscriptionsPerSession) {
      throw new PushRegistryError(409, "gateway/push-limit-exceeded", "push subscription limit reached for this session");
    }
    const id = `${PUSH_SUBSCRIPTION_PREFIX}${randomBytes(16).toString("base64url")}`;
    const record = {
      id,
      ownerId,
      sessionId,
      provider,
      platform,
      token,
      tokenHash,
      keys: normalizedKeys,
      appVersion: normalized.appVersion,
      metadata: normalized.metadata,
      createdAt: current,
      lastSeen: current,
      updatedAt: current,
      expiresAt: current + this.ttlMs,
      status: "active",
      failureCount: 0,
      lastFailureAt: null,
      disabledAt: null,
    };
    this.state[id] = record;
    this.tokenStore.save();
    return { subscription: this.metadata(record), created: true };
  }

  /** List subscription metadata for one session. Never returns token or hash. */
  list(sessionId) {
    this.prune();
    return Object.values(this.state)
      .filter((record) => isRecord(record) && record.sessionId === sessionId)
      .map((record) => this.metadata(record))
      .sort((left, right) => right.createdAt - left.createdAt);
  }

  /**
   * Remove a subscription by id, token or `all` for the current session.
   * Unknown ids and tokens are idempotent no-ops.
   */
  unregister({ sessionId, subscriptionId, token, provider, all } = {}) {
    if (typeof sessionId !== "string" || sessionId === "") {
      throw new PushRegistryError(400, "gateway/push-session-required", "an access token with a session is required");
    }
    const wantsAll = all === true;
    const hasId = subscriptionId !== undefined;
    const hasToken = token !== undefined;
    if (hasId && hasToken) {
      throw new PushRegistryError(400, "gateway/bad-request", "provide either a subscriptionId or a token");
    }
    if (wantsAll && (hasId || hasToken)) {
      throw new PushRegistryError(400, "gateway/bad-request", "provide either all:true or one subscription selector");
    }
    if (!wantsAll && !hasId && !hasToken) {
      throw new PushRegistryError(400, "gateway/bad-request", "provide a subscriptionId, a token or all:true");
    }
    this.prune();
    const matches = [];
    if (wantsAll) {
      for (const record of Object.values(this.state)) {
        if (isRecord(record) && record.sessionId === sessionId) matches.push(record);
      }
    } else if (hasId) {
      if (typeof subscriptionId !== "string" || subscriptionId === "") {
        throw new PushRegistryError(400, "gateway/bad-request", "subscriptionId must be a non-empty string");
      }
      const record = this.state[subscriptionId];
      if (isRecord(record) && record.sessionId === sessionId) matches.push(record);
    } else {
      if (!validToken(token)) {
        throw new PushRegistryError(400, "gateway/push-token-invalid", "push token is invalid");
      }
      const tokenHash = hashPushToken(token);
      for (const record of Object.values(this.state)) {
        if (
          isRecord(record) &&
          record.sessionId === sessionId &&
          record.tokenHash === tokenHash &&
          (provider === undefined || record.provider === provider)
        ) {
          matches.push(record);
        }
      }
    }
    for (const record of matches) delete this.state[record.id];
    if (matches.length > 0) this.tokenStore.save();
    return { removed: matches.length > 0, count: matches.length, all: wantsAll };
  }

  /** Number of subscription records for one session (used for revocation audit). */
  countForSession(sessionId) {
    return Object.values(this.state).filter(
      (record) => isRecord(record) && record.sessionId === sessionId,
    ).length;
  }

  /** Number of subscription records for several sessions, without double counting. */
  countForSessions(sessionIds) {
    const ids = new Set(sessionIds);
    return Object.values(this.state).filter(
      (record) => isRecord(record) && ids.has(record.sessionId),
    ).length;
  }

  /** Number of all subscription records. */
  countAll() {
    return Object.values(this.state).filter(isRecord).length;
  }

  /**
   * Internal delivery view. Includes raw tokens, so it must only be consumed by
   * the outbox/provider boundary and never returned by an HTTP handler.
   */
  dispatchTargets(ownerId = "owner") {
    this.prune();
    const current = this.now();
    return Object.values(this.state)
      .filter(
        (record) =>
          isRecord(record) &&
          record.ownerId === ownerId &&
          record.status === "active" &&
          typeof record.expiresAt === "number" &&
          record.expiresAt > current,
      )
      .map((record) => ({
        id: record.id,
        provider: record.provider,
        platform: record.platform,
        token: record.token,
        ...(isRecord(record.keys)
          ? { keys: { p256dh: record.keys.p256dh, auth: record.keys.auth } }
          : {}),
        sessionId: record.sessionId,
      }));
  }

  /** Record one provider failure and disable after the threshold. */
  recordFailure(subscriptionId, { maxFailures = 5 } = {}) {
    const record = this.state[subscriptionId];
    if (!isRecord(record)) return undefined;
    record.failureCount = (typeof record.failureCount === "number" ? record.failureCount : 0) + 1;
    record.lastFailureAt = this.now();
    if (record.failureCount >= maxFailures) {
      record.status = "disabled";
      record.disabledAt = this.now();
    }
    this.tokenStore.save();
    return this.metadata(record);
  }

  /** Reset failure state after a successful provider send. */
  recordSuccess(subscriptionId) {
    const record = this.state[subscriptionId];
    if (!isRecord(record)) return undefined;
    if (record.failureCount === 0 && record.status === "active") return this.metadata(record);
    record.failureCount = 0;
    record.lastFailureAt = null;
    if (record.status === "disabled") {
      record.status = "active";
      record.disabledAt = null;
    }
    this.tokenStore.save();
    return this.metadata(record);
  }

  /** Remove a subscription whose provider token is no longer registered. */
  removeUnregistered(subscriptionId) {
    const record = this.state[subscriptionId];
    if (!isRecord(record)) return false;
    delete this.state[subscriptionId];
    this.tokenStore.save();
    return true;
  }
}
