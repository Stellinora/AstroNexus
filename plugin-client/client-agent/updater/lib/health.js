/**
 * Safe health announcement from the helper to the plugin.
 *
 * The plugin only advertises the auto capability while this file is fresh, reports auto,
 * and includes a reliably detected DSH version. Missing/stale/unknown means manual-only.
 */
import { lstat, mkdir, open, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { HELPER_SCHEMA_VERSION, HELPER_VERSION } from "./constants.js";
import { updaterError } from "./errors.js";

const HEALTH_FILE_MAX_AGE_MS = 60_000;

export function determineMode({ platform, dshVersion, restart, manualOnly = false, trustedKeys }) {
  if (manualOnly) return { mode: "manual", reason: "manual-only-configured" };
  if (platform !== "linux") return { mode: "manual", reason: "platform-manual" };
  if (restart?.adapter === "unsupported") return { mode: "manual", reason: "restart-adapter-unsupported" };
  if (restart?.adapter === "detached") return { mode: "manual", reason: "detached-on-demand" };
  if (typeof dshVersion !== "string" || dshVersion.trim() === "") {
    return { mode: "manual", reason: "dsh-version-unavailable" };
  }
  if (trustedKeys === undefined || trustedKeys.size === 0) {
    return { mode: "manual", reason: "no-trusted-keys" };
  }
  return { mode: "auto", reason: "ok" };
}

export function buildHealth({
  platform = process.platform,
  dshVersion = null,
  restart = { adapter: "unsupported" },
  manualOnly = false,
  trustedKeys,
  now = Date.now(),
  pid = process.pid,
}) {
  const { mode, reason } = determineMode({ platform, dshVersion, restart, manualOnly, trustedKeys });
  return {
    schemaVersion: HELPER_SCHEMA_VERSION,
    helperVersion: HELPER_VERSION,
    mode,
    reason,
    platform,
    dshVersion: typeof dshVersion === "string" ? dshVersion : null,
    pid,
    updatedAt: now,
  };
}

export async function writeHealthFile(path, health) {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw updaterError("directory-invalid", "updater health directory must be a real directory");
  }
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw updaterError("directory-insecure", "updater health directory must be private");
  }
  const temp = join(dir, `.health.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(temp, `${JSON.stringify(health)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(temp, 0o600).catch(() => {});
  await rename(temp, path);
  return path;
}

export async function readHealthFile(path, { now = Date.now(), maxAgeMs = HEALTH_FILE_MAX_AGE_MS } = {}) {
  let info;
  try {
    info = await lstat(path);
  } catch {
    return { present: false, fresh: false, mode: "manual", dshVersion: null, reason: "helper-missing" };
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    return { present: false, fresh: false, mode: "manual", dshVersion: null, reason: "helper-invalid" };
  }
  let raw;
  try {
    const handle = await open(path, "r");
    try {
      raw = JSON.parse((await handle.readFile()).toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return { present: false, fresh: false, mode: "manual", dshVersion: null, reason: "helper-invalid" };
  }
  const fresh = typeof raw?.updatedAt === "number" && now - raw.updatedAt <= maxAgeMs;
  const valid =
    raw?.schemaVersion === HELPER_SCHEMA_VERSION
    && (raw.mode === "auto" || raw.mode === "manual")
    && fresh;
  return {
    present: true,
    fresh,
    mode: valid ? raw.mode : "manual",
    dshVersion: typeof raw.dshVersion === "string" ? raw.dshVersion : null,
    reason: valid ? (typeof raw.reason === "string" ? raw.reason : raw.mode) : fresh ? "helper-invalid" : "helper-stale",
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : null,
  };
}
