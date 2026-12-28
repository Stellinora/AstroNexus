/**
 * Official-release fetches and persistent tarball storage.
 *
 * Downloads are written to a private temporary file, checked for exact size and SHA-256,
 * and only then atomically renamed into the persistent release directory.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { UpdaterError, updaterError } from "./errors.js";

const DEFAULT_TIMEOUT_MS = 120_000;

function combineSignals(signal, timeoutMs) {
  const signals = [];
  if (signal !== undefined) signals.push(signal);
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    signals.push(AbortSignal.timeout(timeoutMs));
  }
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  return AbortSignal.any(signals);
}

function isAbort(error, signal) {
  return signal?.aborted === true || error?.name === "AbortError" || error?.name === "TimeoutError";
}

/**
 * Fetch a small exact byte payload (manifest/signature). The caller verifies its signature.
 * @returns {Promise<Buffer>}
 */
export async function fetchExactBytes({
  url,
  fetchImpl = globalThis.fetch,
  maxBytes,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  label = "release asset",
}) {
  if (typeof fetchImpl !== "function") {
    throw updaterError("fetch-unavailable", "fetch is unavailable in this runtime");
  }
  const combined = combineSignals(signal, timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: { accept: "application/octet-stream" },
      ...(combined === undefined ? {} : { signal: combined }),
    });
  } catch (error) {
    if (isAbort(error, combined)) {
      throw updaterError("timeout", `${label} request timed out`, error);
    }
    throw updaterError("network", `${label} request failed`, error);
  }
  if (response === null || typeof response !== "object") {
    throw updaterError("invalid-response", `${label} response is invalid`);
  }
  if (response.ok !== true) {
    throw updaterError("http", `${label} request failed: HTTP ${response.status ?? "unknown"}`);
  }
  const declared = Number(response.headers?.get?.("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && maxBytes !== undefined && declared > maxBytes) {
    throw updaterError("too-large", `${label} is larger than the allowed limit`);
  }
  let bytes;
  try {
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (isAbort(error, combined)) throw updaterError("timeout", `${label} response timed out`, error);
    throw updaterError("network", `${label} response could not be read`, error);
  }
  if (maxBytes !== undefined && bytes.length > maxBytes) {
    throw updaterError("too-large", `${label} is larger than the allowed limit`);
  }
  return bytes;
}

export async function sha256File(path) {
  const handle = await open(path, "r");
  try {
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function existingFileMatches(path, expectedSha256, expectedSize) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size !== expectedSize) return false;
    return (await sha256File(path)) === expectedSha256;
  } catch {
    return false;
  }
}

async function writeBodyToFile(response, tempPath, { expectedSize, maxBytes }) {
  const handle = await open(tempPath, "wx", 0o600);
  const hash = createHash("sha256");
  let size = 0;
  const write = async (chunk) => {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw updaterError("too-large", "downloaded tarball exceeds the allowed size");
    }
    if (expectedSize !== undefined && size > expectedSize) {
      throw updaterError("size-mismatch", "downloaded tarball exceeds the manifest size");
    }
    hash.update(buffer);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
      if (bytesWritten <= 0) throw updaterError("network", "tarball write made no progress");
      offset += bytesWritten;
    }
  };
  try {
    const body = response.body;
    if (body !== null && typeof body === "object" && typeof body.getReader === "function") {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await write(value);
      }
    } else if (body !== null && typeof body === "object" && typeof body[Symbol.asyncIterator] === "function") {
      for await (const chunk of body) await write(chunk);
    } else {
      await write(Buffer.from(await response.arrayBuffer()));
    }
    await handle.sync();
    return { size, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

/**
 * Download one official tarball and persist it under the helper's data directory.
 *
 * @param {object} options
 * @param {string} options.url - must already be the constructed official URL.
 * @param {string} options.destinationPath - persistent tarball path.
 * @param {string} options.expectedSha256 - manifest SHA-256 (lowercase hex).
 * @param {number} options.expectedSize - manifest byte size.
 * @param {number} options.maxBytes - hard upper bound.
 * @param {Function} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ path: string, sha256: string, size: number, reused: boolean }>}
 */
export async function downloadVerifiedTarball({
  url,
  destinationPath,
  expectedSha256,
  expectedSize,
  maxBytes,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
}) {
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
    throw updaterError("size-mismatch", "manifest tarball size is invalid");
  }
  if (maxBytes !== undefined && expectedSize > maxBytes) {
    throw updaterError("too-large", "manifest tarball size exceeds the allowed limit");
  }
  if (await existingFileMatches(destinationPath, expectedSha256, expectedSize)) {
    return { path: destinationPath, sha256: expectedSha256, size: expectedSize, reused: true };
  }
  if (typeof fetchImpl !== "function") {
    throw updaterError("fetch-unavailable", "fetch is unavailable in this runtime");
  }
  const parent = dirname(destinationPath);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  try {
    await chmod(parent, 0o700);
  } catch {
    // Best effort: some filesystems do not expose POSIX modes.
  }
  const tempPath = join(parent, `.${process.pid}.${randomBytes(6).toString("hex")}.part`);
  const combined = combineSignals(signal, timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      headers: { accept: "application/octet-stream" },
      ...(combined === undefined ? {} : { signal: combined }),
    });
  } catch (error) {
    if (isAbort(error, combined)) {
      throw updaterError("timeout", "tarball request timed out", error);
    }
    throw updaterError("network", "tarball request failed", error);
  }
  if (response === null || typeof response !== "object" || response.ok !== true) {
    throw updaterError("http", `tarball request failed: HTTP ${response?.status ?? "unknown"}`);
  }
  const declared = Number(response.headers?.get?.("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared !== expectedSize) {
    throw updaterError("size-mismatch", "tarball content-length does not match the manifest size");
  }
  let result;
  try {
    result = await writeBodyToFile(response, tempPath, {
      expectedSize,
      maxBytes: maxBytes ?? expectedSize,
    });
  } catch (error) {
    await rm(tempPath, { force: true });
    if (isAbort(error, combined)) throw updaterError("timeout", "tarball download timed out", error);
    if (error instanceof UpdaterError) throw error;
    throw updaterError("network", "tarball download failed", error);
  }
  if (result.size !== expectedSize) {
    await rm(tempPath, { force: true });
    throw updaterError("size-mismatch", "downloaded tarball size does not match the manifest");
  }
  if (result.sha256 !== expectedSha256) {
    await rm(tempPath, { force: true });
    throw updaterError("sha256-mismatch", "downloaded tarball SHA-256 does not match the manifest");
  }
  await chmod(tempPath, 0o600);
  await rename(tempPath, destinationPath);
  return { path: destinationPath, sha256: result.sha256, size: result.size, reused: false };
}
