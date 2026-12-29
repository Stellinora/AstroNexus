/**
 * HTTP helpers shared by the gateway's auth and relay routes.
 * @module @astronexus/dsh-plugin-client-gateway/http
 */

/** A failure that maps directly to a safe JSON error response. */
export class GatewayError extends Error {
  /**
   * @param status - HTTP status.
   * @param code - stable machine code.
   * @param message - safe human message.
   */
  constructor(status, code, message, { requiredScopes } = {}) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
    if (requiredScopes !== undefined) this.requiredScopes = [...requiredScopes];
  }
}

/** Parse one Cookie request header into a map. The first pair of a name wins. */
export function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== "string" || header === "") return cookies;
  for (const segment of header.split(";")) {
    const at = segment.indexOf("=");
    if (at === -1) continue;
    const name = segment.slice(0, at).trim();
    const value = segment.slice(at + 1).trim();
    if (name !== "" && !cookies.has(name)) cookies.set(name, value);
  }
  return cookies;
}

/** Serialize one cookie with fixed gateway attributes. */
export function serializeCookie(name, value, {
  maxAgeSeconds,
  httpOnly,
  secure,
  sameSite,
  path = "/",
} = {}) {
  const parts = [`${name}=${value}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  if (maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${String(maxAgeSeconds)}`);
    parts.push(`Expires=${new Date(Date.now() + maxAgeSeconds * 1000).toUTCString()}`);
  }
  return parts.join("; ");
}

/** A cookie that immediately expires in the client. */
export function clearCookie(name, { secure, sameSite, path = "/" } = {}) {
  const parts = [`${name}=`, `Path=${path}`, "Max-Age=0", `Expires=${new Date(0).toUTCString()}`, `SameSite=${sameSite}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** Read a bounded JSON body. */
export async function readJsonBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new GatewayError(413, "gateway/payload-too-large", "request body is too large");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GatewayError(400, "gateway/invalid-json", "request body is not valid JSON");
  }
}

/** Write a JSON response, including the CORS headers already chosen for this request. */
export function sendJson(res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(body);
}

/**
 * Write the gateway's safe error envelope.
 * @param details - optional safe error fields such as `requiredScopes`.
 */
export function sendError(res, status, code, message, headers = {}, details) {
  sendJson(res, status, { ok: false, error: { code, message, ...(details ?? {}) } }, headers);
}

/** Headers that must not cross a relay hop. */
export const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Strip hop-by-hop and gateway-only request headers before forwarding upstream. */
export function forwardRequestHeaders(headers) {
  const output = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    if (
      lower === "host" ||
      lower === "cookie" ||
      lower === "authorization" ||
      lower === "origin" ||
      lower === "referer" ||
      lower === "forwarded" ||
      lower === "x-astronexus-csrf" ||
      lower.startsWith("sec-fetch-") ||
      lower.startsWith("x-forwarded-") ||
      lower === "x-real-ip" ||
      lower.startsWith("proxy-")
    ) continue;
    if (value !== undefined) output[name] = value;
  }
  return output;
}

/** Strip upstream response headers that would leak credentials or break the relay. */
export function forwardResponseHeaders(headers) {
  const output = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    if (lower === "set-cookie" || lower === "www-authenticate") continue;
    if (lower.startsWith("access-control-")) continue;
    if (lower.startsWith("proxy-")) continue;
    if (value !== undefined) output[name] = value;
  }
  return output;
}

/** A request id safe for logs and audit. */
export function requestId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
