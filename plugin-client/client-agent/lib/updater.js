/**
 * Client-side updater protocol support.
 *
 * The plugin advertises `x-astronexus-updater-v1` plus exactly one of auto/manual, races
 * update-wait against pull only while idle, and hands accepted jobs to a separate local
 * helper through a private request directory. The device token never enters that directory;
 * the helper receives only the job-scoped reportToken.
 */
import { randomBytes } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ClientAgentError } from "./errors.js";
import { PLUGIN_VERSION, TASK_GRANT_SUPPORT_CAPABILITY } from "./constants.js";

const execFileAsync = promisify(execFile);
const DEFAULT_HELPER_ENTRY = fileURLToPath(
  new URL("../updater/bin/astronexus-updater.mjs", import.meta.url),
);

export const UPDATER_V1_CAPABILITY = "x-astronexus-updater-v1";
export const UPDATER_AUTO_CAPABILITY = "x-astronexus-updater-auto";
export const UPDATER_MANUAL_CAPABILITY = "x-astronexus-updater-manual";
export const UPDATER_DESKTOP_CAPABILITY = "x-astronexus-updater-desktop";
export const RESERVED_UPDATER_CAPABILITIES = new Set([
  UPDATER_V1_CAPABILITY,
  UPDATER_AUTO_CAPABILITY,
  UPDATER_MANUAL_CAPABILITY,
  UPDATER_DESKTOP_CAPABILITY,
]);

export const UPDATE_REPORT_STATES = Object.freeze([
  "accepted",
  "downloading",
  "verified",
  "installing",
  "restart_pending",
  "failed",
  "rolled_back",
]);

export const TERMINAL_UPDATE_JOB_STATES = Object.freeze([
  "succeeded",
  "failed",
  "rolled_back",
  "cancelled",
  "expired",
]);

const FORBIDDEN_JOB_FIELDS = [
  "url",
  "packageUrl",
  "manifestUrl",
  "tarballUrl",
  "command",
  "argv",
  "profile",
  "dshHome",
  "dshBin",
  "restart",
  "installCommand",
  "path",
];

const JOB_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const TOKEN = /^\S{1,4096}$/;
const STRICT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseVersion(text) {
  if (typeof text !== "string") return null;
  const match = STRICT_VERSION.exec(text.trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) return Number.NaN;
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const compared = Number(leftPart) - Number(rightPart);
      if (compared !== 0) return compared;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}

function isStableVersion(text) {
  const parsed = parseVersion(text);
  return parsed !== null && parsed.prerelease.length === 0;
}

export function defaultUpdaterDir(env = process.env, home = homedir()) {
  const explicit = typeof env?.ASTRONEXUS_UPDATER_DIR === "string" ? env.ASTRONEXUS_UPDATER_DIR.trim() : "";
  if (explicit !== "" && isAbsolute(explicit)) return explicit;
  const dshHome = typeof env?.DSH_HOME === "string" && env.DSH_HOME.trim() !== "" ? env.DSH_HOME.trim() : join(home, ".dsh");
  return join(dshHome, "astronexus-updater");
}

function detectDesktop({ env, processVersions }) {
  if (processVersions !== undefined && processVersions.electron !== undefined) return true;
  const marker = typeof env?.DSH_DESKTOP === "string" ? env.DSH_DESKTOP.toLowerCase() : "";
  if (marker === "1" || marker === "true") return true;
  const profile = typeof env?.DSH_PROFILE === "string" ? env.DSH_PROFILE.toLowerCase() : "";
  return profile === "desktop";
}

function readHealth(healthFile) {
  try {
    return JSON.parse(readFileSync(healthFile, "utf8"));
  } catch {
    return null;
  }
}

function isRegularFile(path) {
  try {
    const info = lstatSync(path);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function defaultHelperEntryPath(env = process.env) {
  const explicit = typeof env?.ASTRONEXUS_UPDATER_HELPER === "string"
    ? env.ASTRONEXUS_UPDATER_HELPER.trim()
    : "";
  return explicit !== "" && isAbsolute(explicit) ? explicit : DEFAULT_HELPER_ENTRY;
}

function defaultHelperConfigPath(env = process.env, home = homedir()) {
  const explicit = typeof env?.ASTRONEXUS_UPDATER_CONFIG === "string"
    ? env.ASTRONEXUS_UPDATER_CONFIG.trim()
    : "";
  return explicit !== "" && isAbsolute(explicit)
    ? explicit
    : join(home, ".config", "astronexus-updater", "config.json");
}

function writePrivateFile(path, text) {
  const dir = dirname(path);
  let info;
  try {
    info = lstatSync(dir);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    info = lstatSync(dir);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new ClientAgentError("updater host pid directory is not a real directory", {
      retryable: false,
      code: "updater-host-pid-dir",
    });
  }
  const temp = join(dir, `.host.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(temp, `${text}\n`, { mode: 0o600, flag: "wx" });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // Best effort.
  }
  try {
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Best effort.
    }
    throw error;
  }
}

async function runHelperCheck({
  helperPath,
  configPath,
  execPath = process.execPath,
  env = process.env,
  cwd = process.cwd(),
  timeoutMs = 30_000,
}) {
  const { stdout } = await execFileAsync(
    execPath,
    [helperPath, "check", "--config", configPath],
    {
      env,
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    },
  );
  return JSON.parse(stdout);
}

function safeHealthReason(health, fresh, helperPresent) {
  if (!helperPresent) return "helper-missing";
  if (!fresh) return "helper-stale";
  if (health?.schemaVersion !== 1) return "helper-invalid";
  if (health?.mode !== "auto") {
    return typeof health?.reason === "string" && health.reason !== "" ? health.reason : "helper-manual";
  }
  if (typeof health?.dshVersion !== "string" || health.dshVersion === "") return "dsh-version-unavailable";
  return "ok";
}

/**
 * Create the file-backed updater bridge used by the plugin runtime.
 */
export function createUpdaterBridge({
  dir,
  env = process.env,
  platform = process.platform,
  processVersions = process.versions,
  now = Date.now,
  healthMaxAgeMs = 60_000,
  helperPath = defaultHelperEntryPath(env),
  configPath = defaultHelperConfigPath(env),
  execPath = process.execPath,
  checkHelper = runHelperCheck,
  spawnImpl = spawn,
} = {}) {
  const updaterDir = dir ?? defaultUpdaterDir(env);
  const requestsDir = join(updaterDir, "requests");
  const resultsDir = join(updaterDir, "results");
  const healthFile = join(updaterDir, "health.json");
  let detachedSupport = null;
  let preparePromise = null;
  let prepared = false;

  function healthSupport() {
    const health = readHealth(healthFile);
    const desktop = detectDesktop({ env, processVersions });
    const helperPresent = health !== null && typeof health === "object";
    const fresh =
      helperPresent
      && typeof health.updatedAt === "number"
      && Number.isFinite(health.updatedAt)
      && now() - health.updatedAt <= healthMaxAgeMs;
    const healthAuto =
      helperPresent
      && fresh
      && health.schemaVersion === 1
      && health.mode === "auto"
      && typeof health.dshVersion === "string"
      && health.dshVersion.trim() !== "";
    const auto = !desktop && platform === "linux" && healthAuto;
    let reason;
    if (desktop) reason = "desktop";
    else if (platform !== "linux") reason = "platform";
    else reason = safeHealthReason(health, fresh, helperPresent);
    return {
      mode: auto ? "auto" : "manual",
      desktop,
      platform,
      helperPresent,
      helperFresh: fresh,
      dshVersion:
        helperPresent
        && fresh
        && health.schemaVersion === 1
        && typeof health.dshVersion === "string"
        && health.dshVersion.trim() !== ""
          ? health.dshVersion.trim()
          : null,
      reason,
    };
  }

  function prepare() {
    if (prepared) return Promise.resolve();
    if (preparePromise !== null) return preparePromise;
    preparePromise = (async () => {
      if (detectDesktop({ env, processVersions }) || platform !== "linux") return;
      if (!isRegularFile(helperPath) || !isRegularFile(configPath)) return;
      let config;
      try {
        config = JSON.parse(readFileSync(configPath, "utf8"));
      } catch {
        return;
      }
      if (config?.manualOnly === true) return;
      if (config?.restart?.adapter !== "detached") return;
      if (
        typeof config.requestDir !== "string"
        || !isAbsolute(config.requestDir)
        || resolve(config.requestDir) !== resolve(requestsDir)
      ) {
        return;
      }
      let hostPidFile;
      if (config.restart.hostPidFile === undefined) {
        hostPidFile = join(dirname(config.requestDir), "host.pid");
      } else if (
        typeof config.restart.hostPidFile === "string"
        && isAbsolute(config.restart.hostPidFile)
        && !config.restart.hostPidFile.includes("\0")
      ) {
        hostPidFile = config.restart.hostPidFile;
      } else {
        return;
      }
      let check;
      try {
        check = await checkHelper({
          helperPath,
          configPath,
          execPath,
          env,
          cwd: process.cwd(),
        });
      } catch {
        return;
      }
      if (check?.restartAdapter !== "detached" || check.manualOnly === true) return;
      if (typeof check.dshVersion !== "string" || check.dshVersion.trim() === "") return;
      if (!(typeof check.pinnedKeyCount === "number" && check.pinnedKeyCount > 0)) return;
      writePrivateFile(hostPidFile, String(process.pid));
      detachedSupport = {
        mode: "auto",
        desktop: false,
        platform,
        helperPresent: true,
        helperFresh: false,
        dshVersion: check.dshVersion.trim(),
        reason: "detached-helper",
      };
      prepared = true;
    })().catch(() => {}).finally(() => {
      preparePromise = null;
    });
    return preparePromise;
  }

  function describe() {
    const health = healthSupport();
    if (health.mode === "auto") return health;
    return detachedSupport ?? health;
  }

  async function spawnDetachedHelper() {
    if (typeof spawnImpl !== "function") {
      throw new ClientAgentError("updater helper spawn is unavailable", {
        retryable: false,
        code: "updater-spawn",
      });
    }
    let child;
    try {
      child = spawnImpl(execPath, [helperPath, "once", "--config", configPath], {
        detached: true,
        stdio: "ignore",
        shell: false,
        windowsHide: true,
        env,
        cwd: process.cwd(),
      });
    } catch (error) {
      throw new ClientAgentError("could not start the detached updater helper", {
        retryable: false,
        code: "updater-spawn",
      });
    }
    await new Promise((resolveSpawn, rejectSpawn) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error === undefined) resolveSpawn();
        else rejectSpawn(error);
      };
      const timer = setTimeout(() => {
        finish(new ClientAgentError("detached updater helper did not start", {
          retryable: false,
          code: "updater-spawn",
        }));
      }, 5_000);
      timer.unref?.();
      if (typeof child.once !== "function") {
        finish();
        return;
      }
      child.once("error", () => {
        finish(new ClientAgentError("could not start the detached updater helper", {
          retryable: false,
          code: "updater-spawn",
        }));
      });
      child.once("spawn", () => finish());
    });
    child.unref?.();
  }

  async function handoff(job, { cloudBaseUrl, fromVersion, expiresAt } = {}) {
    await prepare();
    const validated = validateUpdateJob(job, { currentVersion: fromVersion ?? PLUGIN_VERSION });
    const base = validateCloudBaseUrl(cloudBaseUrl);
    const request = {
      schemaVersion: 1,
      jobId: validated.jobId,
      targetVersion: validated.targetVersion,
      fromVersion: fromVersion ?? validated.fromVersion ?? PLUGIN_VERSION,
      reportToken: validated.reportToken,
      cloudBaseUrl: base,
      requestedAt: now(),
      requestedByVersion: PLUGIN_VERSION,
      ...(expiresAt !== undefined
        ? { expiresAt }
        : validated.expiresAt !== undefined
          ? { expiresAt: validated.expiresAt }
          : {}),
    };
    mkdirSync(requestsDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(updaterDir, 0o700);
    } catch {
      // Best effort; the helper still validates the request directory itself.
    }
    const info = lstatSync(requestsDir);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new ClientAgentError("updater request directory is not a real directory", {
        retryable: false,
        code: "updater-request-dir",
      });
    }
    try {
      chmodSync(requestsDir, 0o700);
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
    const target = join(requestsDir, `${validated.jobId}.json`);
    const temp = join(
      requestsDir,
      `.${validated.jobId}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );
    writeFileSync(temp, `${JSON.stringify(request)}\n`, { mode: 0o600, flag: "wx" });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Best effort.
    }
    renameSync(temp, target);
    if (healthSupport().mode !== "auto" && detachedSupport?.mode === "auto") {
      await spawnDetachedHelper();
    }
    return { jobId: validated.jobId, targetVersion: validated.targetVersion };
  }

  function readResult(jobId) {
    if (typeof jobId !== "string" || !JOB_ID.test(jobId)) return null;
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(resultsDir, `${jobId}.json`), "utf8"));
    } catch {
      return null;
    }
    if (raw?.schemaVersion !== 1 || raw.jobId !== jobId) return null;
    if (raw.outcome !== "failed" && raw.outcome !== "rolled_back" && raw.outcome !== "restart_pending") {
      return null;
    }
    return {
      outcome: raw.outcome,
      reason: typeof raw.reason === "string" ? raw.reason.slice(0, 500) : null,
      targetVersion: typeof raw.targetVersion === "string" ? raw.targetVersion : null,
      at: typeof raw.at === "number" ? raw.at : null,
    };
  }

  return { describe, prepare, handoff, readResult, dir: updaterDir };
}

function validateCloudBaseUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ClientAgentError("cloud base URL is missing for the updater handoff", {
      retryable: false,
      code: "updater-request",
    });
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ClientAgentError("cloud base URL is invalid for the updater handoff", {
      retryable: false,
      code: "updater-request",
    });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ClientAgentError("cloud base URL must use http or https", {
      retryable: false,
      code: "updater-request",
    });
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ClientAgentError("cloud base URL must not contain credentials, a query or a fragment", {
      retryable: false,
      code: "updater-request",
    });
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * Validate and sanitize a job returned by update-wait. URL/command/profile fields are
 * rejected outright: the helper always reconstructs official URLs and local paths itself.
 */
export function validateUpdateJob(raw, { currentVersion = PLUGIN_VERSION } = {}) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ClientAgentError("update job is not an object", { retryable: false, code: "update-job" });
  }
  for (const field of FORBIDDEN_JOB_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(raw, field)) {
      throw new ClientAgentError(`update job must not contain ${field}`, {
        retryable: false,
        code: "update-job-forbidden-field",
      });
    }
  }
  if (typeof raw.jobId !== "string" || !JOB_ID.test(raw.jobId)) {
    throw new ClientAgentError("update jobId is invalid", { retryable: false, code: "update-job" });
  }
  if (!isStableVersion(raw.targetVersion)) {
    throw new ClientAgentError("update job targetVersion must be stable semver", {
      retryable: false,
      code: "update-job",
    });
  }
  if (typeof raw.reportToken !== "string" || !TOKEN.test(raw.reportToken)) {
    throw new ClientAgentError("update job reportToken is invalid", {
      retryable: false,
      code: "update-job",
    });
  }
  const comparison = compareVersions(raw.targetVersion, currentVersion);
  if (!Number.isFinite(comparison) || comparison <= 0) {
    throw new ClientAgentError("update job does not upgrade the current client version", {
      retryable: false,
      code: "update-downgrade",
    });
  }
  const job = {
    jobId: raw.jobId,
    targetVersion: raw.targetVersion,
    reportToken: raw.reportToken,
  };
  if (raw.fromVersion !== undefined) {
    if (parseVersion(raw.fromVersion) === null) {
      throw new ClientAgentError("update job fromVersion is invalid", {
        retryable: false,
        code: "update-job",
      });
    }
    job.fromVersion = raw.fromVersion;
  }
  for (const field of ["tag", "minimumClientVersion", "dshCompatibility"]) {
    if (typeof raw[field] === "string" && raw[field] !== "") job[field] = raw[field];
  }
  if (typeof raw.requiresUpdater === "boolean") job.requiresUpdater = raw.requiresUpdater;
  if (typeof raw.expiresAt === "number" || typeof raw.expiresAt === "string") {
    job.expiresAt = raw.expiresAt;
  }
  return job;
}

/**
 * Extract the job from an update-wait result. `{job:null}` means no job.
 */
export function parseUpdateJob(result, { currentVersion = PLUGIN_VERSION } = {}) {
  if (result === null || result === undefined) return null;
  if (typeof result !== "object" || Array.isArray(result)) {
    throw new ClientAgentError("update-wait result is invalid", { retryable: false, code: "update-job" });
  }
  if (Object.prototype.hasOwnProperty.call(result, "job")) {
    if (result.job === null || result.job === undefined) return null;
    return validateUpdateJob(result.job, { currentVersion });
  }
  if (Object.prototype.hasOwnProperty.call(result, "jobId")) {
    return validateUpdateJob(result, { currentVersion });
  }
  return null;
}

/**
 * Capability flags announced at enroll/hello: always v1, exactly one of auto/manual, an
 * optional desktop marker, then user-declared flags (reserved updater flags are ignored).
 */
export function updaterCapabilities(support, declared = []) {
  const declaredFlags = Array.isArray(declared)
    ? declared.filter((flag) => typeof flag === "string" && !RESERVED_UPDATER_CAPABILITIES.has(flag))
    : [];
  return [
    UPDATER_V1_CAPABILITY,
    support?.mode === "auto" ? UPDATER_AUTO_CAPABILITY : UPDATER_MANUAL_CAPABILITY,
    ...(support?.desktop === true ? [UPDATER_DESKTOP_CAPABILITY] : []),
    ...declaredFlags,
  ];
}

export function announcedCapabilities(declared, support) {
  return [...new Set([TASK_GRANT_SUPPORT_CAPABILITY, ...updaterCapabilities(support, declared)])];
}

function sanitizeDetail(value, max) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/**
 * Report one state with the job token (never the device token).
 */
export async function reportUpdateState({
  cloud,
  baseUrl,
  job,
  state,
  details = {},
  timeoutMs,
}) {
  if (!UPDATE_REPORT_STATES.includes(state)) {
    throw new ClientAgentError("update report state is invalid", { retryable: false, code: "update-report" });
  }
  if (typeof job?.reportToken !== "string" || job.reportToken === "") {
    throw new ClientAgentError("update job token is missing", { retryable: false, code: "update-report" });
  }
  const body = { jobId: job.jobId, state };
  for (const [field, max] of [
    ["reason", 500],
    ["error", 900],
    ["fromVersion", 64],
    ["toVersion", 64],
  ]) {
    const value = sanitizeDetail(details[field], max);
    if (value !== undefined) body[field] = value;
  }
  return await cloud.call(baseUrl, job.reportToken, "update-report", body, { timeoutMs });
}

export async function fetchUpdateStatus({ cloud, baseUrl, job, timeoutMs }) {
  if (typeof job?.reportToken !== "string" || job.reportToken === "") {
    throw new ClientAgentError("update job token is missing", { retryable: false, code: "update-status" });
  }
  return await cloud.call(baseUrl, job.reportToken, "update-status", { jobId: job.jobId }, { timeoutMs });
}

export function safeUpdateJobSummary(job) {
  if (job === null || job === undefined) return null;
  return {
    jobId: job.jobId,
    targetVersion: job.targetVersion,
    ...(job.fromVersion === undefined ? {} : { fromVersion: job.fromVersion }),
  };
}
