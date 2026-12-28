/**
 * Small HTTP helpers for the owner-only session operations route.
 *
 * Kept local so the session-ops plugin needs no dependency on the gateway or permission
 * packages. The body limit is the protocol-wide limit.
 *
 * @module @astronexus/dsh-plugin-session-ops/http
 */
import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";

/** An expected HTTP failure; the route answers it as a JSON error. */
export class HttpError extends Error {
  /**
   * @param status - HTTP status code.
   * @param message - safe human-readable message.
   * @param code - stable machine-readable code, when the caller distinguishes failures.
   */
  constructor(status, message, code) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

/** Read and parse a bounded JSON body. */
export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, "payload too large", "PAYLOAD_TOO_LARGE");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid json", "INVALID_JSON");
  }
}

/** Write a JSON reply. */
export function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

/** Answer with 405 and the allowed method. */
export function methodNotAllowed(res, allow) {
  res.setHeader?.("allow", allow);
  sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
}

/** Split one prefix route's URL into the tail segment and the query. */
export function splitRoute(url, basePath) {
  const raw = typeof url === "string" ? url : "";
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const search = queryAt === -1 ? "" : raw.slice(queryAt + 1);
  if (pathname === basePath) return { tail: "", query: new URLSearchParams(search) };
  if (!pathname.startsWith(`${basePath}/`)) return undefined;
  return { tail: pathname.slice(basePath.length + 1), query: new URLSearchParams(search) };
}

/** One required query parameter. */
export function queryField(query, field) {
  const value = query.get(field);
  if (value === null || value.trim() === "") {
    throw new HttpError(400, `${field} is required`, "INVALID_QUERY");
  }
  return value;
}

/** One optional non-empty query parameter. */
export function optionalQueryField(query, field) {
  const value = query.get(field);
  if (value === null) return undefined;
  if (value.trim() === "") {
    throw new HttpError(400, `${field} must not be empty`, "INVALID_QUERY");
  }
  return value.trim();
}

/** A bounded integer query parameter. */
export function queryLimit(query, fallback = 100, max = 500) {
  const raw = query.get("limit");
  if (raw === null) return fallback;
  const value = raw.trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new HttpError(400, `limit must be an integer between 1 and ${max}`, "INVALID_QUERY");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new HttpError(400, `limit must be an integer between 1 and ${max}`, "INVALID_QUERY");
  }
  return parsed;
}

/** A JSON object body. */
export function recordOf(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "body must be a JSON object", "INVALID_BODY");
  }
  return value;
}

/** A required non-empty string field. */
export function textField(input, field) {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} is required`, "INVALID_BODY");
  }
  return value;
}

/** An optional non-empty string field. */
export function optionalTextField(input, field) {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} must be a non-empty string`, "INVALID_BODY");
  }
  return value.trim();
}
