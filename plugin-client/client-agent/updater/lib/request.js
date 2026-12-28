/**
 * Private local handoff files.
 *
 * The client-agent writes a request into `requests/`; the helper reads it, validates it, and
 * writes a terminal outcome into `results/`. Request files carry only a job-scoped report
 * token — never the device token — and can never supply profile/DSH/restart paths.
 */
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  FORBIDDEN_REQUEST_FIELDS,
  MAX_REQUEST_BYTES,
  MAX_RESULT_BYTES,
  REQUEST_SCHEMA_VERSION,
  RESULT_SCHEMA_VERSION,
} from "./constants.js";
import { updaterError } from "./errors.js";
import { isStableVersion, isStrictVersion } from "./semver.js";

const JOB_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const TOKEN = /^\S{1,4096}$/;

export function validateJobId(jobId) {
  if (typeof jobId !== "string" || !JOB_ID.test(jobId)) {
    throw updaterError("request-invalid", "update jobId is invalid");
  }
  return jobId;
}

export function validateCloudBaseUrl(value, { allowInsecureHttp = false } = {}) {
  if (typeof value !== "string" || value.trim() === "") {
    throw updaterError("request-invalid", "cloud base URL is missing");
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch (error) {
    throw updaterError("request-invalid", "cloud base URL is invalid", error);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw updaterError("request-invalid", "cloud base URL must use http or https");
  }
  if (url.protocol === "http:" && allowInsecureHttp !== true) {
    throw updaterError("request-invalid", "cloud base URL must use https unless insecure http is explicitly enabled locally");
  }
  if (url.username !== "" || url.password !== "") {
    throw updaterError("request-invalid", "cloud base URL must not contain credentials");
  }
  if (url.search !== "" || url.hash !== "") {
    throw updaterError("request-invalid", "cloud base URL must not contain a query string or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * @param {unknown} raw
 * @param {{ allowInsecureHttp?: boolean }} options
 */
export function validateRequest(raw, { allowInsecureHttp = false } = {}) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw updaterError("request-invalid", "update request must be a JSON object");
  }
  for (const field of FORBIDDEN_REQUEST_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field)) {
      throw updaterError("request-invalid", `update request must not supply ${field}`);
    }
  }
  if (raw.schemaVersion !== REQUEST_SCHEMA_VERSION) {
    throw updaterError("request-invalid", "update request schemaVersion must be 1");
  }
  const jobId = validateJobId(raw.jobId);
  if (!isStableVersion(raw.targetVersion)) {
    throw updaterError("request-invalid", "update request targetVersion must be stable semver");
  }
  if (typeof raw.reportToken !== "string" || !TOKEN.test(raw.reportToken)) {
    throw updaterError("request-invalid", "update request reportToken is invalid");
  }
  const cloudBaseUrl = validateCloudBaseUrl(raw.cloudBaseUrl, { allowInsecureHttp });
  if (raw.fromVersion !== undefined && !isStrictVersion(raw.fromVersion)) {
    throw updaterError("request-invalid", "update request fromVersion must be semver");
  }
  if (
    raw.expiresAt !== undefined
    && typeof raw.expiresAt !== "number"
    && typeof raw.expiresAt !== "string"
  ) {
    throw updaterError("request-invalid", "update request expiresAt is invalid");
  }
  return {
    schemaVersion: REQUEST_SCHEMA_VERSION,
    jobId,
    targetVersion: raw.targetVersion,
    reportToken: raw.reportToken,
    cloudBaseUrl,
    ...(raw.fromVersion === undefined ? {} : { fromVersion: raw.fromVersion }),
    ...(raw.expiresAt === undefined ? {} : { expiresAt: raw.expiresAt }),
    ...(typeof raw.requestedAt === "number" ? { requestedAt: raw.requestedAt } : {}),
    ...(typeof raw.requestedByVersion === "string" ? { requestedByVersion: raw.requestedByVersion } : {}),
  };
}

async function ensurePrivateDirectory(dir) {
  if (typeof dir !== "string" || dir === "") {
    throw updaterError("directory-invalid", "updater directory is not configured");
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw updaterError("directory-invalid", "updater directory must be a real directory, not a symlink");
  }
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw updaterError("directory-insecure", "updater directory must not be accessible by group or other users");
  }
}

async function readPrivateFile(path, maxBytes) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    throw updaterError("file-missing", "updater file does not exist", error);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw updaterError("file-insecure", "updater file must be a regular file, not a symlink");
  }
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw updaterError("file-insecure", "updater file must not be accessible by group or other users");
  }
  if (info.size > maxBytes) {
    throw updaterError("file-insecure", "updater file is larger than the allowed limit");
  }
  const flags =
    fsConstants.O_RDONLY | (process.platform === "win32" ? 0 : (fsConstants.O_NOFOLLOW ?? 0));
  let handle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    throw updaterError("file-insecure", "updater file could not be opened safely", error);
  }
  try {
    const bytes = await handle.readFile();
    if (bytes.length > maxBytes) {
      throw updaterError("file-insecure", "updater file is larger than the allowed limit");
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function writePrivateJson(dir, filename, data) {
  await ensurePrivateDirectory(dir);
  const target = join(dir, filename);
  const temp = join(dir, `.${filename}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(temp, `${JSON.stringify(data)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(temp, 0o600).catch(() => {});
  await rename(temp, target);
  return target;
}

export async function writeRequestFile(requestDir, rawRequest, { allowInsecureHttp = false } = {}) {
  const request = validateRequest(rawRequest, { allowInsecureHttp });
  return await writePrivateJson(requestDir, `${request.jobId}.json`, request);
}

export async function readRequestFile(path, { allowInsecureHttp = false } = {}) {
  const bytes = await readPrivateFile(path, MAX_REQUEST_BYTES);
  let raw;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw updaterError("request-invalid", "update request is not valid JSON", error);
  }
  return validateRequest(raw, { allowInsecureHttp });
}

export async function listRequestFiles(requestDir) {
  let names;
  try {
    names = await readdir(requestDir);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .sort();
}

export async function writeResult(resultDir, result) {
  const jobId = validateJobId(result.jobId);
  if (result.outcome !== "restart_pending" && result.outcome !== "failed" && result.outcome !== "rolled_back") {
    throw updaterError("result-invalid", "update result outcome is invalid");
  }
  return await writePrivateJson(resultDir, `${jobId}.json`, {
    schemaVersion: RESULT_SCHEMA_VERSION,
    jobId,
    targetVersion: result.targetVersion,
    outcome: result.outcome,
    ...(typeof result.reason === "string" ? { reason: result.reason.slice(0, 500) } : {}),
    at: typeof result.at === "number" ? result.at : Date.now(),
  });
}

export async function readResultFile(resultDir, jobId) {
  const safeId = validateJobId(jobId);
  let bytes;
  try {
    bytes = await readPrivateFile(join(resultDir, `${safeId}.json`), MAX_RESULT_BYTES);
  } catch (error) {
    if (error?.code === "file-missing") return null;
    throw error;
  }
  let raw;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (raw?.schemaVersion !== RESULT_SCHEMA_VERSION || raw.jobId !== safeId) return null;
  if (raw.outcome !== "restart_pending" && raw.outcome !== "failed" && raw.outcome !== "rolled_back") {
    return null;
  }
  return {
    schemaVersion: RESULT_SCHEMA_VERSION,
    jobId: safeId,
    targetVersion: raw.targetVersion,
    outcome: raw.outcome,
    ...(typeof raw.reason === "string" ? { reason: raw.reason.slice(0, 500) } : {}),
    at: raw.at,
  };
}

export async function removeRequestFile(path) {
  await rm(path, { force: true });
}

export function defaultResultDir(requestDir) {
  return join(dirname(requestDir), "results");
}
