/**
 * Small HTTP helpers owned by the permission plugin's owner-facing route.
 *
 * Kept local so the permission package needs no dependency on the gateway package. The body limit
 * is the same protocol-wide limit the gateway uses.
 *
 * @module @astronexus/dsh-plugin-permission/http
 */
import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";

/** An expected HTTP failure; the route answers it as a JSON error. */
export class HttpError extends Error {
  /**
   * @param status - HTTP status code.
   * @param message - safe human-readable message.
   */
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/**
 * Read and parse a bounded JSON body.
 * @param req - incoming request stream.
 * @param maxBytes - largest accepted body.
 * @returns parsed body, `{}` when empty.
 * @throws {HttpError} 413 for an oversized body, 400 for invalid JSON.
 */
export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new HttpError(413, "payload too large");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid json");
  }
}

/**
 * Write a JSON reply.
 * @param res - response.
 * @param status - HTTP status.
 * @param payload - value to serialise.
 */
export function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Split one prefix route's URL into the tail segment and the query.
 * @param url - request URL.
 * @param basePath - route prefix without a trailing slash.
 * @returns tail and query, or undefined outside the prefix.
 */
export function splitRoute(url, basePath) {
  const raw = typeof url === "string" ? url : "";
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const search = queryAt === -1 ? "" : raw.slice(queryAt + 1);
  if (pathname === basePath) return { tail: "", query: new URLSearchParams(search) };
  if (!pathname.startsWith(`${basePath}/`)) return undefined;
  return { tail: pathname.slice(basePath.length + 1), query: new URLSearchParams(search) };
}
