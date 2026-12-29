/**
 * Push provider contract, the FCM adapter and the UnifiedPush/WebPush adapter.
 *
 * FCM provider credentials come only from an environment-named file (never from
 * the plugin row, a client, the state file or the repository). With no configured
 * credentials the adapter reports itself unconfigured and every send fails closed;
 * the outbox audits that failure instead of silently dropping the event.
 *
 * FCM is data-only: the message has no `notification` block and the content-free
 * v1 payload is serialized into `data` string fields. UnifiedPush delivers the
 * same content-free payload to an HTTPS endpoint using RFC 8291 WebPush
 * encryption and the subscription's p256dh/auth keys. UnifiedPush endpoints are
 * checked against an operator allowlist and against private/local targets to
 * avoid using the gateway as an SSRF proxy.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-providers
 */

import { createHash, createSign } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";

import { encryptWebPushPayload } from "./webpush.js";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_ENDPOINT = "https://fcm.googleapis.com";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function normalizeHostname(hostname) {
  const lower = hostname.toLowerCase().replace(/\.$/u, "");
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

function parseAllowedHosts(allowedHosts) {
  if (!Array.isArray(allowedHosts)) throw new TypeError("client-gateway: allowedHosts must be an array");
  return allowedHosts.map((entry) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new TypeError("client-gateway: allowedHosts entries must be non-empty host[:port] strings");
    }
    let parsed;
    try {
      parsed = new URL(`https://${entry.trim()}`);
    } catch {
      throw new TypeError(`client-gateway: invalid allowed host ${JSON.stringify(entry)}`);
    }
    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      throw new TypeError(`client-gateway: allowed host ${JSON.stringify(entry)} must be a bare host[:port]`);
    }
    return {
      hostname: normalizeHostname(parsed.hostname),
      port: parsed.port === "443" ? "" : parsed.port,
    };
  });
}

function isPublicIpv4(address) {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return a < 224;
}

function ipv6Hextets(address) {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  if (text.includes(".")) {
    const lastColon = text.lastIndexOf(":");
    const ipv4 = text.slice(lastColon + 1);
    if (isIP(ipv4) !== 4) return undefined;
    const [a, b, c, d] = ipv4.split(".").map(Number);
    const high = ((a << 8) | b).toString(16);
    const low = ((c << 8) | d).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }
  if (!text.includes(":")) return undefined;
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail = halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  if (head.some((part) => !/^[0-9a-f]{1,4}$/u.test(part))) return undefined;
  if (tail.some((part) => !/^[0-9a-f]{1,4}$/u.test(part))) return undefined;
  if (halves.length === 1) {
    if (head.length !== 8) return undefined;
    return head.map((part) => Number.parseInt(part, 16));
  }
  if (head.length + tail.length > 7) return undefined;
  const zeros = new Array(8 - head.length - tail.length).fill(0);
  return [
    ...head.map((part) => Number.parseInt(part, 16)),
    ...zeros,
    ...tail.map((part) => Number.parseInt(part, 16)),
  ];
}

function ipv4FromHextets(high, low) {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function isPublicIpv6(address) {
  const hextets = ipv6Hextets(address);
  if (hextets === undefined) return false;
  if (hextets.every((part) => part === 0)) return false;
  if (hextets.slice(0, 7).every((part) => part === 0) && hextets[7] === 1) return false;
  if (hextets.slice(0, 5).every((part) => part === 0) && hextets[5] === 0xffff) {
    return isPublicIpv4(ipv4FromHextets(hextets[6], hextets[7]));
  }
  if (hextets.slice(0, 6).every((part) => part === 0)) return false;
  if (
    hextets[0] === 0x64 &&
    hextets[1] === 0xff9b &&
    hextets.slice(2, 6).every((part) => part === 0)
  ) {
    return isPublicIpv4(ipv4FromHextets(hextets[6], hextets[7]));
  }
  if (hextets[0] === 0x2002) return isPublicIpv4(ipv4FromHextets(hextets[1], hextets[2]));
  if (hextets[0] === 0x2001 && hextets[1] === 0) return false;
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) return false;
  if (hextets[0] === 0x2001 && (hextets[1] & 0xfff0) === 0x0010) return false;
  if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) return false;
  if ((hextets[0] & 0xfe00) === 0xfc00) return false;
  if ((hextets[0] & 0xffc0) === 0xfe80) return false;
  if ((hextets[0] & 0xffc0) === 0xfec0) return false;
  if ((hextets[0] & 0xff00) === 0xff00) return false;
  return true;
}

/** Whether one literal address is a public unicast target. */
export function isPublicAddress(address) {
  if (typeof address !== "string") return false;
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

function isLocalHostname(hostname) {
  const name = hostname.toLowerCase();
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    name.endsWith(".localdomain") ||
    name.endsWith(".internal") ||
    name.endsWith(".home.arpa")
  );
}

/**
 * Validate one UnifiedPush endpoint URL. DNS is resolved separately at send
 * time; this check covers scheme, credentials and literal local/private hosts.
 * @param endpoint - the registered endpoint URL.
 * @param options - allowlist and whether the allowlist must be enforced.
 * @returns `{ ok: true, url, hostname, port }` or a safe failure.
 */
function checkEndpoint(endpoint, { allowedHosts = [], enforceAllowlist = false } = {}) {
  if (typeof endpoint !== "string" || endpoint === "") {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint must be a URL" };
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint must be a URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint must use HTTPS" };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint must not contain credentials" };
  }
  if (url.hash !== "") {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint must not contain a fragment" };
  }
  const hostname = normalizeHostname(url.hostname);
  if (hostname === "") {
    return { ok: false, code: "gateway/push-token-invalid", message: "push endpoint has no host" };
  }
  if (isIP(hostname) !== 0) {
    if (!isPublicAddress(hostname)) {
      return { ok: false, code: "gateway/push-endpoint-not-allowed", message: "push endpoint target is not public" };
    }
  } else if (isLocalHostname(hostname)) {
    return { ok: false, code: "gateway/push-endpoint-not-allowed", message: "push endpoint target is local" };
  }
  const port = url.port === "443" ? "" : url.port;
  if (enforceAllowlist) {
    if (allowedHosts.length === 0) {
      return {
        ok: false,
        code: "gateway/push-endpoint-not-allowed",
        message: "no UnifiedPush hosts are allowed by the gateway",
      };
    }
    const allowed = allowedHosts.some((entry) => entry.hostname === hostname && entry.port === port);
    if (!allowed) {
      return { ok: false, code: "gateway/push-endpoint-not-allowed", message: "push endpoint host is not allowlisted" };
    }
  }
  return { ok: true, url, hostname, port };
}

async function resolveHost(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true });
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

  /** Whether registration requires WebPush p256dh/auth keys. */
  get requiresKeys() {
    return false;
  }

  /**
   * Send one content-free payload to one device token.
   * @param message - `{ token, keys, payload, subscription, priority, collapseKey, ttlSeconds }`.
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
 * UnifiedPush adapter for Android.
 *
 * The subscription token is the distributor's HTTPS endpoint. Delivery uses
 * RFC 8291 WebPush encryption with the subscription's p256dh/auth keys and no
 * VAPID, which works with ntfy and other self-hosted UnifiedPush gateways.
 * `allowedHosts` is required to send; an empty list fails closed. Private,
 * loopback and link-local targets are rejected even when allowlisted.
 */
export class UnifiedPushProvider extends PushProvider {
  /**
   * @param options - host allowlist, injectable transport and DNS resolver.
   */
  constructor({
    allowedHosts = [],
    fetchImpl = globalThis.fetch,
    resolveHost: resolveHostOption,
    resolveHostImpl = resolveHost,
    log = () => {},
  } = {}) {
    super({ id: "unifiedpush", platforms: ["android"] });
    this.allowedHosts = parseAllowedHosts(allowedHosts);
    this.fetchImpl = fetchImpl;
    this.resolveHostImpl = resolveHostOption ?? resolveHostImpl;
    this.log = log;
  }

  get configured() {
    return true;
  }

  get requiresKeys() {
    return true;
  }

  /**
   * Synchronous registration-time check. The allowlist is enforced here only
   * when one is configured; an empty allowlist is a valid registration but
   * every send fails closed until hosts are configured.
   */
  validateRegistration({ token } = {}) {
    return checkEndpoint(token, {
      allowedHosts: this.allowedHosts,
      enforceAllowlist: this.allowedHosts.length > 0,
    });
  }

  /**
   * Send one content-free payload to a UnifiedPush endpoint.
   * @param message - endpoint token, payload, keys, priority and TTL.
   * @returns provider result; never throws.
   */
  async send({ token, payload, keys, subscription, priority = "normal", collapseKey, ttlSeconds } = {}) {
    if (!this.configured) return failClosed("gateway/push-provider-not-configured");
    if (typeof this.fetchImpl !== "function") return failClosed("gateway/push-provider-misconfigured");
    const endpoint = checkEndpoint(token, { allowedHosts: this.allowedHosts, enforceAllowlist: true });
    if (!endpoint.ok) {
      return {
        ok: false,
        code: endpoint.code,
        retryable: false,
        failClosed: true,
      };
    }
    if (isIP(endpoint.hostname) === 0) {
      let addresses;
      try {
        addresses = await this.resolveHostImpl(endpoint.hostname);
      } catch (error) {
        this.log("unifiedpush dns lookup failed:", error instanceof Error ? error.message : String(error));
        return { ok: false, code: "gateway/push-provider-error", retryable: true };
      }
      const resolved = (Array.isArray(addresses) ? addresses : [])
        .map((entry) => (typeof entry === "string" ? entry : entry?.address))
        .filter((address) => typeof address === "string" && address !== "");
      if (resolved.length === 0 || resolved.some((address) => !isPublicAddress(address))) {
        return {
          ok: false,
          code: "gateway/push-endpoint-not-allowed",
          retryable: false,
          failClosed: true,
        };
      }
    }
    const keyMaterial =
      keys ?? (subscription !== null && typeof subscription === "object" ? subscription.keys : undefined);
    let body;
    try {
      body = encryptWebPushPayload(JSON.stringify(payload ?? {}), keyMaterial);
    } catch (error) {
      this.log("unifiedpush encryption failed:", error instanceof Error ? error.message : String(error));
      return {
        ok: false,
        code: "gateway/push-subscription-invalid",
        retryable: false,
      };
    }
    const ttl =
      typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) && ttlSeconds > 0
        ? Math.floor(ttlSeconds)
        : 0;
    const headers = {
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      ttl: String(ttl),
      urgency: priority === "high" ? "high" : "normal",
    };
    if (typeof collapseKey === "string" && collapseKey !== "") {
      headers.topic = createHash("sha256").update(collapseKey).digest("base64url").slice(0, 32);
    }
    try {
      const response = await this.fetchImpl(endpoint.url.href, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
      });
      if (response.ok || (response.status >= 200 && response.status < 300)) return { ok: true };
      if (response.status === 404 || response.status === 410) {
        return {
          ok: false,
          code: "gateway/push-token-unregistered",
          retryable: false,
          unregistered: true,
          httpStatus: response.status,
        };
      }
      if (response.status === 429 || response.status >= 500) {
        return {
          ok: false,
          code: "gateway/push-provider-unavailable",
          retryable: true,
          httpStatus: response.status,
        };
      }
      return {
        ok: false,
        code: "gateway/push-provider-rejected",
        retryable: false,
        httpStatus: response.status,
      };
    } catch (error) {
      this.log("unifiedpush send failed:", error instanceof Error ? error.message : String(error));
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
