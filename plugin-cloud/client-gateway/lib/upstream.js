/**
 * Private DSH owner session.
 *
 * DSH 0.3.0-rc.4 exposes a process-scoped launch token through the
 * `webserver/entry-url` event. Exchanging that token at the upstream root
 * (`GET /?token=...`) returns a browser-session Cookie for the upstream
 * authority. The gateway keeps that Cookie in this object and never sends it
 * to a client.
 *
 * The v2 `/connect` API credential is deliberately not used: closing its
 * `/api/remote.mux` socket revokes the credential, which would make a
 * long-lived relay unable to reconnect. A config-provided launch token or
 * owner Cookie is the fail-closed bootstrap when the event cannot be observed.
 *
 * @module @astronexus/dsh-plugin-client-gateway/upstream
 */

import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const COOKIE_PREFIX = "dsh-auth-";
const EXCHANGE_TIMEOUT_MS = 10_000;

/** An upstream owner-auth failure. */
export class UpstreamAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "UpstreamAuthError";
    this.code = code;
  }
}

function bareHost(host) {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function parseSetCookie(headers, now = Date.now) {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  for (const value of values) {
    const first = value.split(";", 1)[0] ?? "";
    const at = first.indexOf("=");
    if (at === -1) continue;
    const name = first.slice(0, at).trim();
    if (!name.startsWith(COOKIE_PREFIX)) continue;
    const cookieValue = first.slice(at + 1).trim();
    if (cookieValue === "") continue;
    let expiresAt;
    for (const attribute of value.split(";").slice(1)) {
      const [key, ...rest] = attribute.trim().split("=");
      const lower = key?.toLowerCase();
      if (lower === "max-age") {
        const seconds = Number(rest.join("="));
        if (Number.isFinite(seconds)) expiresAt = now() + seconds * 1000;
      } else if (lower === "expires" && expiresAt === undefined) {
        const parsed = Date.parse(rest.join("="));
        if (Number.isFinite(parsed)) expiresAt = parsed;
      }
    }
    return { name, value: cookieValue, expiresAt };
  }
  return undefined;
}

function cookieHeaderFrom(value) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const header = value.trim();
  if (!header.includes("=")) return undefined;
  return header;
}

/** One process's private owner session with the DSH Web listener. */
export class UpstreamSession {
  /**
   * @param config - normalized `upstream` section.
   * @param options - clock, diagnostic sink and optional CA bytes.
   */
  constructor(config, { now = Date.now, log = () => {}, ca } = {}) {
    this.config = config;
    this.now = now;
    this.log = log;
    this.ca = ca;
    this.launchToken = config.launchToken;
    this.cookie = undefined;
    this.cookieExpiresAt = undefined;
    this.exchangePromise = undefined;
    const configured = cookieHeaderFrom(config.ownerCookie);
    if (configured !== undefined) {
      this.cookie = configured;
      // A configured Cookie has no trustworthy expiry. Treat it as usable until
      // the upstream rejects it, then refresh only if a launch token is available.
      this.cookieExpiresAt = undefined;
    }
  }

  /** Create an upstream session and load the optional CA once. */
  static create(config, options = {}) {
    let ca;
    if (config.caFile !== undefined) {
      try {
        ca = readFileSync(config.caFile);
      } catch {
        throw new Error("client-gateway: upstream.caFile is not readable");
      }
    }
    return new UpstreamSession(config, { ...options, ca });
  }

  /** The Cookie header held for upstream calls. Never return this to a client. */
  get cookieHeader() {
    return this.cookie;
  }

  /** Whether a Cookie is currently held. */
  get hasCookie() {
    return typeof this.cookie === "string" && this.cookie !== "";
  }

  /** Capture a launch token from the DSH Web entry URL event. */
  captureLaunchTokenFromEntries(baseUrl, entries) {
    const urls = [baseUrl];
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (entry !== null && typeof entry === "object" && typeof entry.url === "string") urls.push(entry.url);
      }
    }
    for (const candidate of urls) {
      if (typeof candidate !== "string" || candidate === "") continue;
      try {
        const token = new URL(candidate).searchParams.get("token");
        if (typeof token === "string" && token !== "") {
          this.launchToken = token;
          return true;
        }
      } catch {
        // Ignore a malformed unrelated entry.
      }
    }
    return false;
  }

  /**
   * Verify a client-supplied DSH launch token by exchanging it upstream. Only a
   * token accepted by the current DSH process is admitted as owner proof.
   * @param token - client-supplied launch token.
   * @returns true when the upstream issued an owner Cookie.
   */
  async authenticateLaunchToken(token) {
    if (typeof token !== "string" || token === "") {
      throw new UpstreamAuthError("gateway/invalid-owner-credential", "invalid launch token");
    }
    const exchanged = await this.exchange(token);
    this.launchToken = token;
    this.installCookie(exchanged);
    return true;
  }

  /**
   * Read a launch token from a deployment-owned bootstrap file. The cloud image
   * writes the signed Web entry URL there after the Web listener starts; the file
   * is the fallback when the entry-url event was announced before this plugin
   * registered its listener. The token stays in memory and is never returned.
   */
  readLaunchTokenFromFile() {
    if (typeof this.config.launchTokenFile !== "string" || this.config.launchTokenFile === "") {
      return undefined;
    }
    try {
      const text = readFileSync(this.config.launchTokenFile, "utf8").trim();
      if (text === "") return undefined;
      let token = text;
      const match = text.match(/https?:\/\/\S+/u);
      if (match !== null) {
        const parsed = new URL(match[0]);
        token = parsed.searchParams.get("token") ?? "";
      }
      if (token === "") return undefined;
      this.launchToken = token;
      return token;
    } catch {
      return undefined;
    }
  }

  /**
   * Return a usable Cookie header, exchanging the retained launch token when needed.
   * @returns the private Cookie header.
   */
  async ensure() {
    if (this.hasCookie && (this.cookieExpiresAt === undefined || this.cookieExpiresAt > this.now() + 60_000)) {
      return this.cookie;
    }
    if (this.exchangePromise !== undefined) return this.exchangePromise;
    if (typeof this.launchToken !== "string" || this.launchToken === "") {
      // An explicitly configured Cookie has no trustworthy expiry; use it until
      // upstream rejects it. A Cookie whose expiry we observed must be refreshed.
      if (this.hasCookie && this.cookieExpiresAt === undefined) return this.cookie;
      this.readLaunchTokenFromFile();
    }
    if (typeof this.launchToken !== "string" || this.launchToken === "") {
      throw new UpstreamAuthError(
        "gateway/upstream-unauthorized",
        "no DSH owner session is available; configure a launch token or owner cookie",
      );
    }
    this.exchangePromise = this.exchange(this.launchToken)
      .then((cookie) => {
        this.installCookie(cookie);
        return cookie;
      })
      .finally(() => {
        this.exchangePromise = undefined;
      });
    return this.exchangePromise;
  }

  /** Refresh after an upstream 401. */
  async refreshAfterUnauthorized() {
    this.invalidateCookie();
    if (typeof this.launchToken === "string" && this.launchToken !== "") {
      return this.ensure();
    }
    throw new UpstreamAuthError("gateway/upstream-unauthorized", "DSH owner session was rejected");
  }

  /** Forget the held Cookie after upstream rejects it. */
  invalidateCookie() {
    this.cookie = undefined;
    this.cookieExpiresAt = undefined;
  }

  installCookie(cookie) {
    this.cookie = `${cookie.name}=${cookie.value}`;
    this.cookieExpiresAt = cookie.expiresAt;
  }

  /**
   * Exchange one launch token at the upstream root.
   * @param token - DSH process launch token.
   * @returns the parsed DSH owner Cookie.
   */
  async exchange(token) {
    const path = `/?token=${encodeURIComponent(token)}`;
    const transport = this.config.protocol === "https:" ? https : http;
    const headers = {
      host: this.config.authority,
      accept: "text/html",
      "user-agent": "astronexus-client-gateway",
    };
    return await new Promise((resolve, reject) => {
      const request = transport.request(
        {
          protocol: this.config.protocol,
          host: bareHost(this.config.host),
          port: this.config.port,
          method: "GET",
          path,
          headers,
          agent: false,
          ...(this.config.protocol === "https:"
            ? { rejectUnauthorized: this.config.rejectUnauthorized, ...(this.ca === undefined ? {} : { ca: this.ca }) }
            : {}),
        },
        (response) => {
          response.resume();
          if (response.statusCode === 401 || response.statusCode === 403) {
            reject(new UpstreamAuthError("gateway/invalid-owner-credential", "DSH rejected the owner credential"));
            return;
          }
          if ((response.statusCode ?? 500) >= 500) {
            reject(new UpstreamAuthError("gateway/upstream-unavailable", "DSH owner exchange failed"));
            return;
          }
          const cookie = parseSetCookie(response.headers, this.now);
          if (cookie === undefined) {
            reject(new UpstreamAuthError("gateway/upstream-unauthorized", "DSH did not issue an owner cookie"));
            return;
          }
          resolve(cookie);
        },
      );
      request.setTimeout(EXCHANGE_TIMEOUT_MS, () => {
        request.destroy(new Error("DSH owner exchange timed out"));
      });
      request.on("error", () => {
        reject(new UpstreamAuthError("gateway/upstream-unavailable", "DSH owner exchange failed"));
      });
      request.end();
    });
  }

  /**
   * Build one upstream HTTP request. The caller must have called `ensure()`.
   * @param method - HTTP method.
   * @param path - original request target, including query.
   * @param headers - already-filtered client headers.
   * @returns Node ClientRequest.
   */
  request(method, path, headers) {
    const transport = this.config.protocol === "https:" ? https : http;
    const requestHeaders = {
      ...headers,
      host: this.config.authority,
      ...(this.cookie === undefined ? {} : { cookie: this.cookie }),
    };
    return transport.request(
      {
        protocol: this.config.protocol,
        host: bareHost(this.config.host),
        port: this.config.port,
        method,
        path,
        headers: requestHeaders,
        ...(this.config.protocol === "https:"
          ? { rejectUnauthorized: this.config.rejectUnauthorized, ...(this.ca === undefined ? {} : { ca: this.ca }) }
          : {}),
      },
    );
  }

  /**
   * Build one upstream WebSocket upgrade request. The caller must have called
   * `ensure()`. Compression and subprotocol negotiation are not offered.
   * @param path - upstream path.
   * @param headers - upgrade headers.
   * @returns Node ClientRequest.
   */
  upgradeRequest(path, headers) {
    const transport = this.config.protocol === "https:" ? https : http;
    return transport.request(
      {
        protocol: this.config.protocol,
        host: bareHost(this.config.host),
        port: this.config.port,
        method: "GET",
        path,
        headers: {
          ...headers,
          host: this.config.authority,
          ...(this.cookie === undefined ? {} : { cookie: this.cookie }),
        },
        agent: false,
        ...(this.config.protocol === "https:"
          ? { rejectUnauthorized: this.config.rejectUnauthorized, ...(this.ca === undefined ? {} : { ca: this.ca }) }
          : {}),
      },
    );
  }
}
