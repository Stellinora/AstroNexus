/**
 * Host, Origin, CORS and CSRF policy for the independent listeners.
 * @module @astronexus/dsh-plugin-client-gateway/policy
 */

/** Parse a bare host[:port] authority. */
export function parseAuthority(value) {
  if (typeof value !== "string" || value === "" || /[\s/\\?#@%]/u.test(value)) return undefined;
  const entry = value.toLowerCase();
  let hostname;
  let port;
  if (entry.startsWith("[")) {
    const end = entry.indexOf("]");
    if (end === -1) return undefined;
    hostname = entry.slice(1, end);
    const rest = entry.slice(end + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) return undefined;
      port = rest.slice(1);
    }
  } else {
    const first = entry.indexOf(":");
    const last = entry.lastIndexOf(":");
    if (first !== last) return undefined;
    if (first === -1) hostname = entry;
    else {
      hostname = entry.slice(0, first);
      port = entry.slice(first + 1);
    }
  }
  if (hostname === "") return undefined;
  if (port !== undefined && (!/^[0-9]+$/u.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    return undefined;
  }
  return { hostname, port, host: port === undefined ? hostname : `${hostname}:${port}` };
}

/**
 * Whether a Host header is admitted by the configured authorities. A port-less
 * entry matches the hostname on any port; an explicit port matches that authority.
 * A Host without a port may match an explicit 80/443 entry because a TLS proxy can
 * omit the default port.
 */
export function isHostAllowed(hostHeader, allowedHosts) {
  const host = parseAuthority(hostHeader);
  if (host === undefined) return false;
  return allowedHosts.some((entry) => {
    const allowed = parseAuthority(entry);
    if (allowed === undefined) return false;
    if (allowed.port === undefined) return allowed.hostname === host.hostname;
    if (host.port === undefined) return allowed.hostname === host.hostname && (allowed.port === "80" || allowed.port === "443");
    return allowed.host === host.host;
  });
}

/** Parse an Origin header into its canonical origin. */
export function parseOrigin(value) {
  if (typeof value !== "string" || value === "" || value === "null") return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.origin !== value) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/** Whether an Origin header is exactly one of the configured origins. */
export function isOriginAllowed(originHeader, allowedOrigins) {
  const origin = parseOrigin(originHeader);
  return origin !== undefined && allowedOrigins.includes(origin);
}

/** CORS headers for one allowed origin. */
export function corsHeaders(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-expose-headers": "content-disposition, content-type, content-length, retry-after",
    vary: "Origin",
  };
}

/** CORS preflight headers for one allowed origin. */
export function preflightHeaders(origin) {
  return {
    ...corsHeaders(origin),
    "access-control-allow-methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "authorization,content-type,x-astronexus-csrf",
    "access-control-max-age": "600",
  };
}

/**
 * Check the Host fence and an attached Origin.
 * @param headers - Node request headers.
 * @param config - normalized gateway config.
 * @returns the accepted origin, or an error descriptor.
 */
export function checkSource(headers, config) {
  const host = headers.host;
  if (typeof host !== "string" || !isHostAllowed(host, config.allowedHosts)) {
    return { ok: false, status: 403, code: "gateway/host-denied", message: "host is not allowed" };
  }
  const originHeader = headers.origin;
  if (originHeader === undefined) return { ok: true, origin: undefined };
  if (!isOriginAllowed(originHeader, config.allowedOrigins)) {
    return { ok: false, status: 403, code: "gateway/origin-denied", message: "origin is not allowed" };
  }
  return { ok: true, origin: parseOrigin(originHeader) };
}
