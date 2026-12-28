/**
 * Fixed-argv process execution for the helper.
 *
 * Every child process is started with `shell: false`. The helper never builds a command
 * string from cloud data, and it rejects Windows batch shims so it can never fall back to
 * `.cmd` execution.
 */
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { updaterError } from "./errors.js";
import { parseVersion } from "./semver.js";

const FORBIDDEN_EXECUTABLE_SUFFIX = /\.(?:cmd|bat|ps1)$/i;
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertSafeExecutable(file, { allowBareName = false } = {}) {
  if (typeof file !== "string" || file.trim() === "") {
    throw updaterError("executable-invalid", "executable path is missing");
  }
  const value = file.trim();
  if (value.includes("\0")) throw updaterError("executable-invalid", "executable path contains NUL");
  if (FORBIDDEN_EXECUTABLE_SUFFIX.test(value)) {
    throw updaterError("executable-invalid", "batch/script shims are not allowed; use a real executable");
  }
  if (!allowBareName && !isAbsolute(value)) {
    throw updaterError("executable-invalid", "executable path must be absolute");
  }
  return value;
}

export function validateProfileName(profile) {
  if (typeof profile !== "string" || !PROFILE_NAME.test(profile)) {
    throw updaterError("profile-invalid", "local DSH profile name is invalid");
  }
  if (profile.toLowerCase() === "desktop") {
    throw updaterError("profile-desktop", "DSH Desktop is manual-only; refusing to target the desktop profile");
  }
  return profile;
}

export function validateTarballPath(path) {
  if (typeof path !== "string" || path === "" || !isAbsolute(path) || path.includes("\0")) {
    throw updaterError("tarball-invalid", "persistent tarball path must be absolute");
  }
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    throw updaterError("tarball-invalid", "persistent tarball does not exist", error);
  }
  if (!info.isFile()) throw updaterError("tarball-invalid", "persistent tarball is not a regular file");
  return path;
}

function boundedAppend(current, chunk, maxBytes) {
  if (current.length >= maxBytes) return current;
  const next = current + chunk.toString("utf8");
  return next.length > maxBytes ? next.slice(0, maxBytes) : next;
}

/**
 * @param {object} options
 * @param {string} options.file - executable path.
 * @param {string[]} [options.args]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.cwd]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxOutputBytes]
 * @param {Function} [options.spawnImpl] - test seam.
 * @param {boolean} [options.allowBareName] - allow PATH lookup (e.g. systemctl).
 */
export async function runCommand({
  file,
  args = [],
  env,
  cwd,
  timeoutMs = 120_000,
  maxOutputBytes = 64 * 1024,
  spawnImpl = spawn,
  allowBareName = false,
}) {
  const executable = assertSafeExecutable(file, { allowBareName });
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    throw updaterError("argv-invalid", "command arguments must be an array of strings");
  }
  if (typeof spawnImpl !== "function") {
    throw updaterError("spawn-unavailable", "spawn is unavailable in this runtime");
  }
  return await new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(executable, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        ...(cwd === undefined ? {} : { cwd }),
        env: { ...process.env, ...(env ?? {}) },
      });
    } catch (error) {
      reject(updaterError("command-failed", `could not start ${basename(executable)}`, error));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const timer =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            const killer = setTimeout(() => child.kill("SIGKILL"), 1_000);
            killer.unref?.();
          }, timeoutMs)
        : undefined;
    timer?.unref?.();
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      callback();
    };
    child.stdout?.on("data", (chunk) => {
      stdout = boundedAppend(stdout, chunk, maxOutputBytes);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = boundedAppend(stderr, chunk, maxOutputBytes);
    });
    child.on("error", (error) => {
      finish(() =>
        reject(updaterError("command-failed", `could not start ${basename(executable)}`, error)),
      );
    });
    child.on("close", (code, signal) => {
      finish(() => {
        if (timedOut) {
          reject(updaterError("command-timeout", `${basename(executable)} timed out`));
          return;
        }
        if (code === 0) {
          resolve({ code, stdout, stderr });
          return;
        }
        const detail = stderr.trim() === "" ? stdout.trim() : stderr.trim();
        reject(
          updaterError(
            "command-failed",
            `${basename(executable)} failed (${code === null ? `signal ${signal ?? "unknown"}` : `exit ${code}`})${
              detail === "" ? "" : `: ${detail.slice(0, 500)}`
            }`,
          ),
        );
      });
    });
  });
}

export function parseDshVersionOutput(text) {
  if (typeof text !== "string") return null;
  const match = /(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?/.exec(text);
  if (match === null) return null;
  return parseVersion(match[0])?.raw ?? null;
}

/**
 * Ask the locally configured DSH CLI for its version. Fixed argv, no shell.
 */
export async function resolveDshVersion({ dshBin, runCommand: runner = runCommand, timeoutMs = 15_000 }) {
  let output;
  try {
    output = await runner({ file: dshBin, args: ["--version"], timeoutMs });
  } catch (error) {
    throw updaterError("dsh-version-unavailable", "local DSH version could not be determined", error);
  }
  const version = parseDshVersionOutput(`${output.stdout}\n${output.stderr}`);
  if (version === null) {
    throw updaterError("dsh-version-unavailable", "local DSH version output was not semver");
  }
  return version;
}

/**
 * Install one persistent tarball into a local profile with the fixed DSH CLI argv:
 * `<dshBin> plugin --profile <localProfile> add <persistentTarball>`.
 */
export async function runDshPluginAdd({
  dshBin,
  profile,
  tarballPath,
  dshHome,
  runCommand: runner = runCommand,
  timeoutMs = 120_000,
}) {
  validateProfileName(profile);
  validateTarballPath(tarballPath);
  return await runner({
    file: dshBin,
    args: ["plugin", "--profile", profile, "add", tarballPath],
    env: dshHome === undefined ? undefined : { DSH_HOME: dshHome },
    timeoutMs,
  });
}
