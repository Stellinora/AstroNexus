/**
 * Push provider contract and the FCM adapter.
 *
 * Provider credentials come only from an environment-named file (never from the
 * plugin row, a client, the state file or the repository). With no configured
 * credentials the adapter reports itself unconfigured and every send fails closed;
 * the outbox audits that failure instead of silently dropping the event.
 *
 * FCM is data-only: the message has no `notification` block and the content-free
 * v1 payload is serialized into `data` string fields.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-providers
 */

import { createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_ENDPOINT = "https://fcm.googleapis.com";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

/** Result used by every fail-closed path. */
function failClosed(code, { retryable = true } = {}) {
  return { ok: false, code, retryable, failClosed: true };
}

/** Base class for one push provider. */
export class PushProvider {
  /**
   * @param options - provider id and the platforms it accepts.
   */
  constructor({ id, platforms = [] } = {}) {
    this.id = id;
    this.platforms = Object.freeze([...platforms]);
  }

  /** Whether the provider has enough server-side configuration to attempt a send. */
  get configured() {
    return false;
  }

  /**
   * Send one content-free payload to one device token.
   * @param message - `{ token, payload, subscription, priority, collapseKey, ttlSeconds }`.
   * @returns `{ ok: true }` or `{ ok: false, code, retryable?, unregistered? }`.
   */
  async send(_message) {
    return failClosed("gateway/push-provider-not-configured");
  }
}

/**
 * FCM HTTP v1 adapter.
 *
 * `credentialsFile` must point at a service-account JSON document. The adapter
 * reads it lazily and keeps the private key only in memory. `projectId` is
 * optional when the document carries `project_id`.
 */
export class FcmPushProvider extends PushProvider {
  /**
   * @param options - credentials file, optional project id and injectable transport.
   */
  constructor({
    credentialsFile,
    projectId,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    log = () => {},
    tokenUrl = GOOGLE_TOKEN_URL,
    endpoint = FCM_ENDPOINT,
  } = {}) {
    super({ id: "fcm", platforms: ["android"] });
    this.credentialsFile = credentialsFile;
    this.projectId = projectId;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.log = log;
    this.tokenUrl = tokenUrl;
    this.endpoint = endpoint;
    this.credentials = undefined;
    this.cachedAccessToken = undefined;
  }

  get configured() {
    return typeof this.credentialsFile === "string" && this.credentialsFile !== "" && existsSync(this.credentialsFile);
  }

  loadCredentials() {
    if (this.credentials !== undefined) return this.credentials;
    if (typeof this.credentialsFile !== "string" || this.credentialsFile === "") return undefined;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.credentialsFile, "utf8"));
    } catch {
      return undefined;
    }
    if (
      !isRecord(parsed) ||
      typeof parsed.client_email !== "string" ||
      parsed.client_email === "" ||
      typeof parsed.private_key !== "string" ||
      parsed.private_key === "" ||
      (typeof parsed.project_id !== "string" && typeof this.projectId !== "string")
    ) {
      return undefined;
    }
    this.credentials = parsed;
    return parsed;
  }

  async accessToken(credentials) {
    const current = this.now();
    if (this.cachedAccessToken !== undefined && this.cachedAccessToken.expiresAt > current + 60_000) {
      return this.cachedAccessToken.token;
    }
    const issuedAt = Math.floor(current / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claim = base64url(
      JSON.stringify({
        iss: credentials.client_email,
        scope: FCM_SCOPE,
        aud: this.tokenUrl,
        iat: issuedAt,
        exp: issuedAt + 3600,
      }),
    );
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${claim}`);
    const assertion = `${header}.${claim}.${signer.sign(credentials.private_key).toString("base64url")}`;
    const response = await this.fetchImpl(this.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
    });
    if (!response.ok) return undefined;
    let body;
    try {
      body = await response.json();
    } catch {
      return undefined;
    }
    if (!isRecord(body) || typeof body.access_token !== "string" || body.access_token === "") return undefined;
    const expiresIn = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) ? body.expires_in : 3600;
    this.cachedAccessToken = {
      token: body.access_token,
      expiresAt: current + Math.max(60, expiresIn) * 1000,
    };
    return this.cachedAccessToken.token;
  }

  /**
   * Send one data-only FCM message.
   * @param message - token and content-free payload.
   * @returns provider result; never throws.
   */
  async send({ token, payload, priority = "normal", collapseKey, ttlSeconds } = {}) {
    if (!this.configured) return failClosed("gateway/push-provider-not-configured");
    if (typeof this.fetchImpl !== "function") return failClosed("gateway/push-provider-misconfigured");
    const credentials = this.loadCredentials();
    if (credentials === undefined) return failClosed("gateway/push-provider-misconfigured");
    const projectId = typeof this.projectId === "string" && this.projectId !== "" ? this.projectId : credentials.project_id;
    if (typeof projectId !== "string" || projectId === "") {
      return failClosed("gateway/push-provider-misconfigured");
    }
    try {
      const accessToken = await this.accessToken(credentials);
      if (accessToken === undefined) return failClosed("gateway/push-provider-auth-failed");
      const data = {
        v: String(payload.v),
        id: String(payload.id),
        kind: String(payload.kind),
        ts: String(payload.ts),
      };
      if (payload.target !== undefined) data.target = JSON.stringify(payload.target);
      const android = { priority: priority === "high" ? "high" : "normal" };
      if (typeof collapseKey === "string" && collapseKey !== "") android.collapse_key = collapseKey;
      if (typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) && ttlSeconds > 0) {
        android.ttl = `${Math.floor(ttlSeconds)}s`;
      }
      const response = await this.fetchImpl(
        `${this.endpoint}/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ message: { token, data, android } }),
        },
      );
      if (response.ok) return { ok: true };
      let body;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      const error = isRecord(body) && isRecord(body.error) ? body.error : {};
      const errorStatus = typeof error.status === "string" ? error.status : "";
      const details = JSON.stringify(Array.isArray(error.details) ? error.details : []);
      if (response.status === 404 || errorStatus === "NOT_FOUND" || details.includes("UNREGISTERED")) {
        return { ok: false, code: "gateway/push-token-unregistered", retryable: false, unregistered: true };
      }
      if (response.status === 401) {
        this.cachedAccessToken = undefined;
        return { ok: false, code: "gateway/push-provider-auth-failed", retryable: true, httpStatus: 401 };
      }
      if (response.status === 429 || response.status >= 500) {
        return { ok: false, code: "gateway/push-provider-unavailable", retryable: true, httpStatus: response.status };
      }
      return { ok: false, code: "gateway/push-provider-rejected", retryable: false, httpStatus: response.status };
    } catch (error) {
      this.log("fcm send failed:", error instanceof Error ? error.message : String(error));
      return { ok: false, code: "gateway/push-provider-error", retryable: true };
    }
  }
}

/**
 * Deterministic in-memory provider for tests and local development.
 * It records every message and returns scripted results in order.
 */
export class FakePushProvider extends PushProvider {
  /**
   * @param options - provider id, platforms, configured flag and scripted results.
   */
  constructor({ id = "fcm", platforms = ["android"], configured = true, results = [] } = {}) {
    super({ id, platforms });
    this._configured = configured;
    this.results = [...results];
    this.sent = [];
  }

  get configured() {
    return this._configured;
  }

  async send(message) {
    this.sent.push(message);
    const next = this.results.shift();
    if (next === undefined) return { ok: true };
    if (typeof next === "function") return next(message);
    return next;
  }
}

/** Lookup table for the providers enabled on this gateway. */
export class PushProviderRegistry {
  /**
   * @param providers - provider instances.
   */
  constructor(providers = []) {
    this.providers = new Map();
    for (const provider of providers) {
      if (provider !== null && typeof provider === "object" && typeof provider.id === "string" && provider.id !== "") {
        this.providers.set(provider.id, provider);
      }
    }
  }

  get(id) {
    return this.providers.get(id);
  }

  has(id) {
    return this.providers.has(id);
  }

  list() {
    return [...this.providers.values()];
  }

  supports(providerId, platform) {
    const provider = this.get(providerId);
    if (provider === undefined) return false;
    return provider.platforms.length === 0 || provider.platforms.includes(platform);
  }
}
