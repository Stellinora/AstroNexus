/**
 * The few HTTP helpers both gateway routes need: parse the method out of a prefix route, read a
 * bounded JSON body, and write a JSON reply.
 *
 * They live here rather than in the plugin entry so the task route and the session-sync route
 * behave identically — same body limit, same error text, same content type.
 *
 * @module @astronexus/dsh-plugin-gateway/http
 */
import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";

/**
 * The single path segment after a prefix route.
 * @param url - request URL.
 * @param basePath - the route prefix, without a trailing slash.
 * @returns the method name, or undefined when the URL is outside the prefix.
 */
export function methodOf(url, basePath) {
  if (typeof url !== "string") return undefined;
  const path = url.split("?")[0] ?? "";
  if (!path.startsWith(`${basePath}/`)) return undefined;
  const method = path.slice(basePath.length + 1);
  return method === "" || method.includes("/") ? undefined : method;
}

/**
 * Read and parse a JSON body, refusing anything above the protocol limit.
 * @param req - request stream.
 * @param maxBytes - largest accepted body; defaults to the protocol-wide limit.
 * @returns the parsed body, `{}` when empty.
 */
export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("payload too large");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid json");
  }
}

/**
 * Write a JSON reply.
 * @param res - response.
 * @param status - HTTP status.
 * @param payload - value to serialise.
 */
export function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    // Responses can carry a one-time pairing code or a rotation token; no cache anywhere.
    "cache-control": "no-store",
  });
  res.end(body);
}
