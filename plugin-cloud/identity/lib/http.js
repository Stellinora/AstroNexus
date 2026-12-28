/**
 * Small HTTP helpers for the identity plugin's owner-only domain route.
 *
 * Kept local so the identity package needs no dependency on the gateway, permission or
 * session-ops packages. The body limit is the protocol-wide limit.
 */
import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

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

export function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function methodNotAllowed(res, allow) {
  res.setHeader?.("allow", allow);
  sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
}

export function splitRoute(url, basePath) {
  const raw = typeof url === "string" ? url : "";
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const search = queryAt === -1 ? "" : raw.slice(queryAt + 1);
  if (pathname === basePath) return { tail: "", query: new URLSearchParams(search) };
  if (!pathname.startsWith(`${basePath}/`)) return undefined;
  return { tail: pathname.slice(basePath.length + 1), query: new URLSearchParams(search) };
}

export function recordOf(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "body must be a JSON object", "INVALID_BODY");
  }
  return value;
}

export function textField(input, field) {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} is required`, "INVALID_BODY");
  }
  return value.trim();
}

export function optionalTextField(input, field) {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `${field} must be a non-empty string`, "INVALID_BODY");
  }
  return value.trim();
}
