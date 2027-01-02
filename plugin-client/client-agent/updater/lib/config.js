/**
 * Local helper configuration.
 *
 * Profile, DSH_HOME, DSH binary and restart adapter are local-only values. They are read
 * from this file (or explicitly injected in tests) and are never accepted from the cloud or
 * from a handoff request.
 */
import { lstat, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  DEFAULT_HEALTH_INTERVAL_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_REPORT_TIMEOUT_MS,
  HELPER_SCHEMA_VERSION,
  MAX_DOWNLOAD_BYTES,
  MAX_MANIFEST_BYTES,
} from "./constants.js";
import { updaterError } from "./errors.js";
import { parseTrustedKeys } from "./manifest.js";
import { assertSafeExecutable, validateProfileName } from "./process.js";
import { defaultResultDir } from "./request.js";

const UNIT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.@-]*\.service$/;

function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function requireAbsolutePath(value, field) {
  if (typeof value !== "string" || value === "" || !isAbsolute(value) || value.includes("\0")) {
    throw updaterError("config-invalid", `${field} must be an absolute path`);
  }
  return value;
}

function validateRestart(raw, platform, requestDir) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw updaterError("config-invalid", "restart adapter configuration is missing");
  }
  const adapter = raw.adapter;
  if (adapter === "systemd-user") {
    if (platform !== "linux") {
      throw updaterError("config-invalid", "the systemd-user restart adapter is Linux-only");
    }
    if (typeof raw.unit !== "string" || !UNIT_NAME.test(raw.unit)) {
      throw updaterError("config-invalid", "restart.unit must be a valid systemd unit name");
    }
    const systemctlBin =
      raw.systemctlBin === undefined
        ? "systemctl"
        : assertSafeExecutable(raw.systemctlBin, { allowBareName: true });
    return { adapter, unit: raw.unit, systemctlBin };
  }
  if (adapter === "command") {
    const stopArgv = raw.stopArgv;
    const startArgv = raw.startArgv;
    for (const [name, argv] of [
      ["stopArgv", stopArgv],
      ["startArgv", startArgv],
    ]) {
      if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== "string" || part.includes("\0"))) {
        throw updaterError("config-invalid", `restart.${name} must be a non-empty string array`);
      }
      assertSafeExecutable(argv[0]);
    }
    return { adapter, stopArgv: [...stopArgv], startArgv: [...startArgv] };
  }
  if (adapter === "detached") {
    if (platform !== "linux") {
      throw updaterError("config-invalid", "the detached restart adapter is Linux-only");
    }
    const startArgv = raw.startArgv;
    if (
      !Array.isArray(startArgv)
      || startArgv.length === 0
      || startArgv.some((part) => typeof part !== "string" || part.includes("\0"))
    ) {
      throw updaterError("config-invalid", "restart.startArgv must be a non-empty string array");
    }
    assertSafeExecutable(startArgv[0]);
    const hostPidFile =
      raw.hostPidFile === undefined
        ? join(dirname(requestDir), "host.pid")
        : requireAbsolutePath(raw.hostPidFile, "restart.hostPidFile");
    return { adapter, startArgv: [...startArgv], hostPidFile };
  }
  if (adapter === "unsupported") {
    return { adapter: "unsupported", reason: typeof raw.reason === "string" ? raw.reason : "manual-only" };
  }
  throw updaterError("config-invalid", "restart.adapter must be systemd-user, command, detached or unsupported");
}

/**
 * Validate a plain configuration object. Does not read files.
 */
export function validateConfig(raw, { platform = process.platform } = {}) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw updaterError("config-invalid", "updater config must be a JSON object");
  }
  if (raw.schemaVersion !== HELPER_SCHEMA_VERSION) {
    throw updaterError("config-invalid", "updater config schemaVersion must be 1");
  }
  const requestDir = requireAbsolutePath(raw.requestDir, "requestDir");
  const dataDir = requireAbsolutePath(raw.dataDir, "dataDir");
  const stateDir = requireAbsolutePath(raw.stateDir, "stateDir");
  const dshHome = requireAbsolutePath(raw.dshHome, "dshHome");
  const profile = validateProfileName(raw.profile);
  const dshBin = assertSafeExecutable(raw.dshBin);
  const restart = validateRestart(raw.restart, platform, requestDir);
  const resultDir = raw.resultDir === undefined ? defaultResultDir(requestDir) : requireAbsolutePath(raw.resultDir, "resultDir");
  const trustedKeysFile =
    raw.trustedKeysFile === undefined ? undefined : requireAbsolutePath(raw.trustedKeysFile, "trustedKeysFile");
  const trustedKeys =
    raw.trustedKeys === undefined ? undefined : parseTrustedKeys(raw.trustedKeys);
  if (trustedKeysFile === undefined && (trustedKeys === undefined || trustedKeys.size === 0)) {
    throw updaterError("config-invalid", "no pinned release signing keys are configured");
  }
  return {
    schemaVersion: HELPER_SCHEMA_VERSION,
    requestDir,
    resultDir,
    dataDir,
    stateDir,
    dshHome,
    profile,
    dshBin,
    restart,
    manualOnly: raw.manualOnly === true,
    allowInsecureHttp: raw.allowInsecureHttp === true,
    pollIntervalMs: positiveInteger(raw.pollIntervalMs, DEFAULT_POLL_INTERVAL_MS),
    healthIntervalMs: positiveInteger(raw.healthIntervalMs, DEFAULT_HEALTH_INTERVAL_MS),
    commandTimeoutMs: positiveInteger(raw.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS),
    downloadTimeoutMs: positiveInteger(raw.downloadTimeoutMs, DEFAULT_DOWNLOAD_TIMEOUT_MS),
    reportTimeoutMs: positiveInteger(raw.reportTimeoutMs, DEFAULT_REPORT_TIMEOUT_MS),
    maxDownloadBytes: positiveInteger(raw.maxDownloadBytes, MAX_DOWNLOAD_BYTES),
    maxManifestBytes: positiveInteger(raw.maxManifestBytes, MAX_MANIFEST_BYTES),
    ...(trustedKeysFile === undefined ? {} : { trustedKeysFile }),
    ...(trustedKeys === undefined ? {} : { trustedKeys }),
  };
}

async function readConfigFile(path) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    throw updaterError("config-missing", "updater config file does not exist", error);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw updaterError("config-invalid", "updater config must be a regular file");
  }
  if (process.platform !== "win32" && (info.mode & 0o022) !== 0) {
    throw updaterError("config-invalid", "updater config must not be group/other writable");
  }
  const bytes = await readFile(path);
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw updaterError("config-invalid", "updater config is not valid JSON", error);
  }
}

async function readTrustedKeysFile(path) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    throw updaterError("key-invalid", "trusted keys file does not exist", error);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw updaterError("key-invalid", "trusted keys file must be a regular file");
  }
  if (process.platform !== "win32" && (info.mode & 0o022) !== 0) {
    throw updaterError("key-invalid", "trusted keys file must not be group/other writable");
  }
  const bytes = await readFile(path);
  let raw;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw updaterError("key-invalid", "trusted keys file is not valid JSON", error);
  }
  return parseTrustedKeys(raw);
}

/**
 * Load and validate a helper config file, including pinned public keys.
 */
export async function loadConfig(path, { platform = process.platform } = {}) {
  const config = validateConfig(await readConfigFile(path), { platform });
  const keys =
    config.trustedKeysFile === undefined
      ? config.trustedKeys
      : await readTrustedKeysFile(config.trustedKeysFile);
  if (keys === undefined || keys.size === 0) {
    throw updaterError("config-invalid", "no pinned release signing keys are configured");
  }
  const { trustedKeys: _inline, trustedKeysFile: _file, ...rest } = config;
  return { ...rest, trustedKeys: keys };
}
