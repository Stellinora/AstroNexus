#!/usr/bin/env node
/**
 * Reference device runner: the client half of the gateway protocol.
 *
 * A `device` executor is any machine that can reach the cloud outbound and pull work. Android is
 * one host for it, a laptop is another — nothing here is phone-specific. Android remains out of
 * scope; this exists so the device path can be exercised on a normal machine today.
 *
 * There is one execution path: every delegated task spawns the local harness, normally
 * `dsh --profile <worker>` (or `node <entry> --profile <worker> ...` when ASTRO_DSH_COMMAND is a
 * node executable). Device tools live in the device-side agent; the cloud has no per-tool request
 * path to this runner. The old capability handlers are gone, and `ASTRO_MODE=dsh` is simply the
 * only mode left, so existing device configs keep working.
 *
 * Configuration (environment):
 *   ASTRO_EXECUTOR_URL  full base, e.g. https://cloud.example/_astronexus/executor
 *   ASTRO_PAIR_CODE     one-time pairing code; used only when no usable state file exists
 *   ASTRO_STATE_FILE    device credential state, default ~/.config/astronexus/device.json on
 *                       POSIX and %LOCALAPPDATA%\AstroNexus\device.json on Windows; holds the
 *                       agentId and device token (0600), never the raw pairing code
 *   ASTRO_TOKEN         static device token, the value the gateway maps to an agentId; kept for
 *                       existing deployments, lowest priority
 *   ASTRO_AGENT_ID      static this executor's id, must match the token mapping and the registry
 *   ASTRO_RUNNER_VERSION variant of this runner reported as hello.version (default 0.1.0)
 *   ASTRO_CAPS          comma-separated capabilities declared at hello, e.g. "shell"
 *   ASTRO_POLL_CAPACITY concurrent tasks to accept; a runner executes serially, so anything
 *                       above 1 is clamped to 1 (see CAPACITY below)
 *   ASTRO_ROOTS         directories this device serves (separated by ":" on POSIX, ";" on
 *                       Windows); a task-supplied cwd outside them is denied. Defaults to
 *                       ASTRO_CWD. An owner-approved workspaceTarget or unexpired taskGrant
 *                       replaces this local-root check (the path must exist as a directory).
 *   ASTRO_TASK_READ_ONLY_ROOT
 *                       injected into the worker child only; the local real directory when the
 *                       task's workspaceTarget/taskGrant is ro. The worker asks the cloud before
 *                       writes inside this root.
 *   ASTRO_DSH_COMMAND   dsh executable, default "dsh". When its basename is "node" or "node.exe"
 *                       (case-insensitive), the first ASTRO_DSH_ARGS element is treated as the JS
 *                       entry script and moved before `--profile` (see ASTRO_DSH_ARGS).
 *   ASTRO_DSH_PROFILE   profile, default "worker". The profile decides the app:
 *                       with `--profile`, a bare "headless" word is NOT an app selector — it would
 *                       be handed to the app and end up inside the task text.
 *   ASTRO_DSH_ARGS      launcher args. Preferred form is a JSON array of strings, e.g.
 *                       '["--patch","/tmp/model dir/x.yml"]'; the legacy whitespace-separated
 *                       form ("--patch /tmp/x.yml") still works but cannot carry a space in one
 *                       argument.
 *                       - Ordinary command: `dsh --profile <profile> <args...> <objective>`.
 *                       - node/node.exe command: the FIRST element is the DSH CLI entry script and
 *                         the rest are args:
 *                         `node <entry> --profile <profile> <args...> <objective>`.
 *                         An empty args value (no entry) is a ConfigError before any request.
 *                       On Windows point ASTRO_DSH_COMMAND at node.exe and put the DSH CLI entry
 *                       (lib\bin.js) first in this JSON array: execFile cannot spawn dsh.cmd
 *                       (EINVAL), and `node --profile ... lib\bin.js` is not a valid invocation.
 *   ASTRO_CWD           default working directory, default the runner's cwd
 *   ASTRO_HEALTH_INTERVAL_MS
 *                       independent device health interval, default 30000 (minimum 100). Health
 *                       runs in the runner process, never inside a task, and is not a lease
 *                       heartbeat: idle devices and long tasks keep reporting the same way.
 *   ASTRO_PULL_TIMEOUT_MS
 *                       pull request timeout, default 30000 (minimum 100). The gateway long-polls
 *                       up to its own pullTimeoutMs; a hung pull (network blackhole) must abort
 *                       and feed withRetry instead of wedging the runner forever.
 *   ASTRO_LOG_FILE      optional file log path. stderr stays the primary stream; when set, every
 *                       sanitized runner line is also appended to this file (0600 on POSIX).
 *   ASTRO_LOG_MAX_BYTES size rotation threshold for ASTRO_LOG_FILE, default 5242880
 *   ASTRO_LOG_KEEP      rotated files to keep beside the current log, default 3
 *   ASTRO_PERMISSION_BRIDGE_URL / ASTRO_PERMISSION_BRIDGE_SECRET
 *                       injected into the worker child only; the runner ignores values inherited
 *                       from its own environment. They point at this task's loopback permission
 *                       bridge (docs/36 §4.4), and the secret is regenerated per task.
 *   ASTRO_TASK_MODEL / ASTRO_TASK_PROVIDER
 *                       injected into the worker child only when the pulled TaskEnvelope carries
 *                       model/provider, so the worker/profile can honor a per-task model override
 *                       (consumption by the profile is optional; absent = worker default).
 *   ASTRO_TASK_API_KEY_ENV
 *                       optional name of the worker profile's provider `apiKeyEnv` variable
 *                       (for example OPENCODE_API_KEY). When the pulled TaskEnvelope carries
 *                       `temporaryKey`, the runner injects that task-scoped key into this
 *                       task's child environment only (never persisted, never inherited by
 *                       later tasks): ASTRO_TASK_API_KEY and this variable are both set.
 *                       Without `temporaryKey` the worker keeps its local key/env.
 *
 * Conventions:
 *   - The objective is passed to `dsh` as a single argv element (never through a shell), and
 *     stdout carries the answer.
 *   - A task-supplied cwd is accepted only inside ASTRO_ROOTS unless the envelope carries an
 *     owner-approved workspaceTarget/taskGrant (then the target path must match the cwd).
 *   - Credential priority is state file > pairing code > static ASTRO_TOKEN/ASTRO_AGENT_ID.
 *     An existing state file is never replaced by a re-enrollment: remove it deliberately to pair
 *     again. A successful gateway response may rotate the token; the new token is persisted
 *     atomically before the runner starts using it. Only this runner-level call path applies a
 *     rotation, it is serialized, and a rotation attached to a response for an already-replaced
 *     credential is ignored. Rotation fields are protocol metadata and never travel into a
 *     worker, task payload, permission-bridge request, or report. An in-flight request made with
 *     the old token that receives 401 after a rotation retries once with the new credential
 *     instead of treating the switch as a fatal authentication error.
 */

import { execFile, execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

const url = required("ASTRO_EXECUTOR_URL").replace(/\/+$/, "");
/** This implementation's own version, not the DSH version. Packaging may override it. */
const RUNNER_VERSION = (process.env.ASTRO_RUNNER_VERSION ?? "").trim() || "0.1.0";
/** The runner has one execution path and always announces the worker kind. */
const RUNNER_KIND = "dsh";
/**
 * Per-request ceilings. Pull is a long-poll bounded by the gateway's pullTimeoutMs (15s default,
 * 3s in the device test config), so 30s gives the server room to answer normally while cutting
 * a blackholed fetch off in bounded time; withRetry then logs and retries. hello/report are
 * short request/response calls; heartbeat is on the lease clock and must fail fast.
 */
const PULL_TIMEOUT_MS = positiveIntFromEnv("ASTRO_PULL_TIMEOUT_MS", 30_000, 100);
const REQUEST_TIMEOUT_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 15_000;
const pairCode = (process.env.ASTRO_PAIR_CODE ?? "").trim();
const stateFile = (process.env.ASTRO_STATE_FILE ?? "").trim() || defaultStateFile();
const caps = (process.env.ASTRO_CAPS ?? "notify")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const requestedCapacity = Number(process.env.ASTRO_POLL_CAPACITY ?? 1) || 1;
/**
 * CAPACITY: exactly one. The main loop awaits every task before pulling again, so a larger
 * capacity only starts the lease clocks of the tasks queued behind the running one. A slow first
 * task then expires the leases of the rest, the cloud reaps and re-dispatches them, and the same
 * work runs in two places. Claiming more than we can actually run in parallel is a lie the queue
 * punishes; concurrency here needs per-task child tracking first.
 */
const capacity = 1;
const dshCommand = process.env.ASTRO_DSH_COMMAND ?? "dsh";
const dshProfile = process.env.ASTRO_DSH_PROFILE ?? "worker";
const dshCwd = process.env.ASTRO_CWD ?? process.cwd();
const taskApiKeyEnv = (process.env.ASTRO_TASK_API_KEY_ENV ?? "").trim();
/** Set by main() from ASTRO_DSH_ARGS so a malformed value can fail as a ConfigError (exit 2). */
let dshArgs = [];
const healthIntervalMs = positiveIntFromEnv("ASTRO_HEALTH_INTERVAL_MS", 30_000, 100);
const logFile = (process.env.ASTRO_LOG_FILE ?? "").trim() === ""
  ? ""
  : resolve((process.env.ASTRO_LOG_FILE ?? "").trim());
const logMaxBytes = positiveIntFromEnv("ASTRO_LOG_MAX_BYTES", 5 * 1024 * 1024, 256);
const logKeep = positiveIntFromEnv("ASTRO_LOG_KEEP", 3, 1);
const processStartedAt = Date.now();
let logDirectoryReady = false;
let fileLoggingDisabled = false;

/** The mutable credential every outbound call reads at request time. */
let credential = { agentId: "", token: "", tokenExpiresAt: null };
/** Incremented whenever a rotation swaps the credential; used to ignore stale responses. */
let credentialGeneration = 0;
/** Serializes rotation application so two responses can never race the state file. */
let rotationChain = Promise.resolve();
/** Raw secrets that must never appear in logs, errors, reports, or child environments. */
const secretValues = new Set();
if (pairCode !== "") rememberSecret(pairCode);
// Defense in depth: a provider key or similarly named secret inherited from the operator's
// environment is redacted from logs/reports just like the device token. The runner itself never
// prints the environment; this only catches an accidental echo on another path.
for (const [key, value] of Object.entries(process.env)) {
  if (typeof value !== "string" || value.length < 8) continue;
  if (/(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|_KEY)$/i.test(key)) rememberSecret(value);
}

/** The five actions the permission bridge exposes; nothing else is proxied. */
const PERMISSION_ACTIONS = new Set([
  "permission.authorize",
  "permission.wait",
  "permission.context",
  "permission.end",
  "permission.cancel",
]);
const BRIDGE_URL_ENV = "ASTRO_PERMISSION_BRIDGE_URL";
const BRIDGE_SECRET_ENV = "ASTRO_PERMISSION_BRIDGE_SECRET";
const BRIDGE_BODY_LIMIT = 256 * 1024;
const BRIDGE_CALL_TIMEOUT_MS = 15_000;
const BRIDGE_MAX_WAIT_MS = 60_000;

let leaseTtlMs = 90_000;
let running = true;
let currentChild = null;
let activeTask = null;
let healthTimer = null;
let healthInFlight = false;

process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

function stop(signal) {
  if (!running) return;
  running = false;
  log(`${signal}: stopping after the current task; leases expire on their own`);
  stopHealthTicker();
  if (currentChild) terminateChild(currentChild);
}

/** An HTTP failure; 4xx auth/config errors are terminal, 408/429 and 5xx are worth a retry. */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** A local configuration problem that no amount of retrying can fix. */
class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function positiveIntFromEnv(name, fallback, minimum) {
  const raw = (process.env[name] ?? "").trim();
  if (raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.floor(value));
}

/**
 * Parse ASTRO_DSH_ARGS into argv elements.
 *
 * The JSON-array form is authoritative because it preserves an argument exactly, including
 * spaces and quotes. The historical whitespace split stays supported for existing deployments,
 * but a value that starts with "[" is treated as JSON: a typo must fail loudly instead of being
 * split into surprising arguments. No shell is ever involved in either form.
 */
function parseDshArgs(raw) {
  const value = String(raw ?? "").trim();
  if (value === "") return [];
  let args;
  if (value.startsWith("[")) {
    let parsed;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new ConfigError(
        "ASTRO_DSH_ARGS starts with '[' but is not valid JSON; use a JSON array of strings",
      );
    }
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
      throw new ConfigError("ASTRO_DSH_ARGS JSON form must be an array of strings");
    }
    args = parsed;
  } else {
    args = value.split(/\s+/);
  }
  if (args.some((item) => item.includes("\0"))) {
    throw new ConfigError("ASTRO_DSH_ARGS must not contain NUL bytes");
  }
  return args;
}

/**
 * execFile does not go through cmd.exe, so a Windows `.cmd`/`.bat` shim (the npm `dsh.cmd`) cannot
 * be started directly and fails with EINVAL. Fail with an actionable configuration error rather
 * than leaving an opaque spawn failure; the supported shape is node.exe plus a JSON argv array.
 */
function validateDshCommand(command, platform = process.platform) {
  if (platform !== "win32") return;
  const value = String(command ?? "").trim();
  if (/\.(?:cmd|bat)$/i.test(value)) {
    throw new ConfigError(
      "ASTRO_DSH_COMMAND cannot be a .cmd/.bat shim on Windows; set it to node.exe and put the DSH CLI entry (lib\\bin.js) first in ASTRO_DSH_ARGS as a JSON array",
    );
  }
}

/** node/node.exe is a JS host, so its first arg must be the entry script, not a DSH flag. */
function isNodeCommand(command) {
  const name = basename(String(command ?? "").replace(/\\/g, "/")).toLowerCase();
  return name === "node" || name === "node.exe";
}

/**
 * Validate the node-entry launch shape before any credential/network work starts. The first
 * ASTRO_DSH_ARGS element is the JS entry; without one node would parse `--profile` itself and
 * exit before a task could run, so this is a local configuration error (exit 2).
 */
function validateDshLaunch(args) {
  if (!isNodeCommand(dshCommand)) return;
  if (args.length === 0 || args[0].trim() === "") {
    throw new ConfigError(
      "ASTRO_DSH_COMMAND is node/node.exe, so ASTRO_DSH_ARGS must start with the DSH CLI entry script (e.g. lib\\bin.js); the first element is placed before --profile",
    );
  }
}

/**
 * Build the worker argv for one task. For a normal dsh executable the extra args follow
 * `--profile`; for node/node.exe the first extra arg is the entry script and must precede
 * `--profile`, while the remaining args stay in their original order before the objective.
 */
function dshLaunchArgv(objective) {
  if (isNodeCommand(dshCommand)) {
    if (dshArgs.length === 0) {
      throw new ConfigError(
        "ASTRO_DSH_COMMAND is node/node.exe but ASTRO_DSH_ARGS has no DSH CLI entry script",
      );
    }
    return [
      dshArgs[0],
      "--profile",
      dshProfile,
      ...dshArgs.slice(1),
      objective,
    ];
  }
  return ["--profile", dshProfile, ...dshArgs, objective];
}

/** Default credential path follows the per-OS convention; ASTRO_STATE_FILE overrides it. */
function defaultStateFile() {
  if (process.platform === "win32") {
    const base = (process.env.LOCALAPPDATA ?? "").trim() || join(homedir(), "AppData", "Local");
    return join(base, "AstroNexus", "device.json");
  }
  const base = (process.env.XDG_CONFIG_HOME ?? "").trim() || join(homedir(), ".config");
  return join(base, "astronexus", "device.json");
}

/**
 * Resolve the device identity once, in priority order: existing state file, pairing code, then
 * the legacy static ASTRO_TOKEN/ASTRO_AGENT_ID pair. A state file always wins: when it is usable
 * a pairing code is ignored so a restart can never consume a second code or mint a second device.
 */
async function initializeCredential() {
  const stored = readCredentialFile();
  if (stored !== undefined) {
    credential = {
      agentId: stored.agentId,
      token: stored.token,
      tokenExpiresAt: stored.tokenExpiresAt ?? null,
    };
    rememberSecret(stored.token);
    if (stored.executorUrl !== undefined && stored.executorUrl !== url) {
      log(`state file was last used with a different executor URL (${stored.executorUrl})`);
    }
    log(`using device identity ${stored.agentId} from ${stateFile}`);
    return;
  }
  if (pairCode !== "") {
    log(`enrolling with the pairing code from ASTRO_PAIR_CODE (state file: ${stateFile})`);
    const enrolled = await withRetry("enroll", () => enroll(pairCode));
    rememberSecret(enrolled.token);
    // Persist before the first hello: a crash between enrollment and the first pull must leave a
    // reusable credential rather than an orphaned device that only the operator can revoke.
    await persistCredential(enrolled.agentId, enrolled.token, enrolled.tokenExpiresAt);
    credential = { ...enrolled };
    log(`enrolled as ${enrolled.agentId}; credential stored in ${stateFile}`);
    return;
  }
  const staticToken = (process.env.ASTRO_TOKEN ?? "").trim();
  const staticAgentId = (process.env.ASTRO_AGENT_ID ?? "").trim();
  if (staticToken === "" || staticAgentId === "") {
    throw new ConfigError(
      "no device credential: provide a usable ASTRO_STATE_FILE, ASTRO_PAIR_CODE, or both ASTRO_TOKEN and ASTRO_AGENT_ID",
    );
  }
  credential = { agentId: staticAgentId, token: staticToken, tokenExpiresAt: null };
  rememberSecret(staticToken);
  log(`using static device identity ${staticAgentId} (ASTRO_TOKEN/ASTRO_AGENT_ID)`);
}

/**
 * Read the state file. Only a structurally valid file with an agentId and a non-expired token is
 * usable; anything else is ignored (and may be replaced by enrollment). File content is never
 * logged: it contains the device token.
 */
function readCredentialFile() {
  let raw;
  try {
    raw = readFileSync(stateFile, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") log(`state file ${stateFile} is not readable; ignoring it`);
    return undefined;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log(`state file ${stateFile} is not valid JSON; ignoring it`);
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    log(`state file ${stateFile} has an invalid shape; ignoring it`);
    return undefined;
  }
  const agentId = typeof parsed.agentId === "string" ? parsed.agentId : "";
  const token = typeof parsed.token === "string" ? parsed.token : "";
  if (agentId.trim() === "" || token === "") {
    log(`state file ${stateFile} is missing agentId or token; ignoring it`);
    return undefined;
  }
  if (
    typeof parsed.tokenExpiresAt === "number" &&
    Number.isFinite(parsed.tokenExpiresAt) &&
    parsed.tokenExpiresAt <= Date.now()
  ) {
    log(`state file ${stateFile} holds an expired token; ignoring it`);
    return undefined;
  }
  if (process.platform !== "win32") {
    try {
      if ((statSync(stateFile).mode & 0o077) !== 0) {
        chmodSync(stateFile, 0o600);
        log(`state file ${stateFile} permissions were too broad; tightened to 0600`);
      }
    } catch {
      // A permission check failure must not prevent reading an otherwise usable credential.
    }
  }
  return {
    agentId,
    token,
    ...(typeof parsed.tokenExpiresAt === "number" ? { tokenExpiresAt: parsed.tokenExpiresAt } : {}),
    ...(typeof parsed.executorUrl === "string" ? { executorUrl: parsed.executorUrl } : {}),
  };
}

/**
 * Atomically replace the state file with the current identity. The temporary file lives beside
 * the target, is created 0600, fsynced, and renamed; the directory is opened 0700 when created.
 * On Windows the file is additionally restricted to the current user via icacls (best effort;
 * LOCALAPPDATA already grants only the user by default). No pairing code is ever written.
 */
async function persistCredential(agentId, tokenValue, tokenExpiresAt) {
  const directory = dirname(stateFile);
  const directoryExisted = existsSync(directory);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!directoryExisted && process.platform !== "win32") {
      try {
        chmodSync(directory, 0o700);
      } catch {
        // Best effort: mkdir already applied the mode minus the umask.
      }
    }
    const serialized = `${JSON.stringify(
      {
        schemaVersion: 1,
        agentId,
        token: tokenValue,
        tokenExpiresAt: tokenExpiresAt ?? null,
        executorUrl: url,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`;
    const temporary = `${stateFile}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    let fd;
    try {
      fd = openSync(temporary, "wx", 0o600);
      writeSync(fd, serialized);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      if (process.platform !== "win32") chmodSync(temporary, 0o600);
      renameSync(temporary, stateFile);
      if (process.platform === "win32") {
        hardenWindowsAcl(stateFile);
      } else {
        try {
          chmodSync(stateFile, 0o600);
        } catch {
          // The rename carries the 0600 mode already; this is a belt-and-suspenders check.
        }
        try {
          const directoryFd = openSync(directory, "r");
          fsyncSync(directoryFd);
          closeSync(directoryFd);
        } catch {
          // Directory fsync is unavailable on some filesystems; the rename is still atomic.
        }
      }
    } catch (error) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // Ignore a cleanup failure; the write error is what matters.
        }
      }
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Ignore temp cleanup failures.
      }
      throw new Error(`could not write state file ${stateFile}: ${error?.code ?? "error"}`);
    }
  } catch (error) {
    if (error instanceof Error && /^could not write state file/.test(error.message)) throw error;
    throw new Error(`could not write state file ${stateFile}: ${error?.code ?? "error"}`);
  }
}

/** Restrict a Windows state file to the current user; LOCALAPPDATA is already user-scoped. */
function hardenWindowsAcl(path) {
  try {
    const user = process.env.USERDOMAIN
      ? `${process.env.USERDOMAIN}\\${process.env.USERNAME ?? ""}`
      : process.env.USERNAME;
    if (!user) return;
    execFileSync("icacls", [path, "/inheritance:r", "/grant:r", `${user}:F`], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    log("state file ACL hardening failed; relying on the profile directory ACL");
  }
}

/** Anonymous enrollment: the pairing code is the credential, no bearer token is sent. */
async function enroll(code) {
  const response = await fetch(`${url}/enroll`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      kind: RUNNER_KIND,
      declared: caps,
      maxConcurrency: capacity,
      version: RUNNER_VERSION,
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new HttpError(
      response.status,
      `enroll failed: HTTP ${response.status} ${sanitize(text.slice(0, 200))}`,
    );
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("enroll failed: invalid JSON response");
  }
  if (!payload || payload.ok !== true) {
    throw new Error(`enroll failed: ${sanitize(payload?.error?.message ?? "unknown")}`);
  }
  const result = payload.result;
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("enroll failed: missing result");
  }
  if (typeof result.agentId !== "string" || result.agentId.trim() === "") {
    throw new Error("enroll failed: missing agentId");
  }
  if (typeof result.token !== "string" || result.token === "") {
    throw new Error("enroll failed: missing token");
  }
  return {
    agentId: result.agentId,
    token: result.token,
    tokenExpiresAt: typeof result.tokenExpiresAt === "number" ? result.tokenExpiresAt : null,
  };
}

async function main() {
  validateDshCommand(dshCommand);
  dshArgs = parseDshArgs(process.env.ASTRO_DSH_ARGS ?? "");
  validateDshLaunch(dshArgs);
  await initializeCredential();
  const welcome = await helloWithRetry();
  if (!welcome.accepted) {
    log(`hello rejected: ${sanitize(welcome.reason ?? "unknown")}`);
    process.exitCode = 2;
    return;
  }
  leaseTtlMs = Number(welcome.leaseTtlMs) || leaseTtlMs;
  // The cloud is the one that decides what this device may do; log what it actually granted.
  const granted = Array.isArray(welcome.granted) ? welcome.granted.map(String) : caps;
  log(
    `registered as ${credential.agentId} (mode=dsh); granted=[${granted.join(", ")}] leaseTtlMs=${leaseTtlMs}`,
  );

  if (requestedCapacity > 1) {
    log(`ASTRO_POLL_CAPACITY=${requestedCapacity} 已忽略：这个 runner 串行执行，只领 1 个任务`);
  }

  if (logFile !== "") {
    log(`file logging: ${logFile} (rotate at ${logMaxBytes} bytes, keep ${logKeep})`);
  }
  if (running) startHealthTicker();
  try {
    while (running) {
      // A pull that fails is a cloud hiccup, not a reason to stop being a device: a runner that
      // exits on one bad response only comes back through systemd. 4xx still fails fast.
      const pulled = await withRetry(
        "pull",
        () => call("pull", { capacity }, { timeoutMs: PULL_TIMEOUT_MS }),
        {
          maxAttempts: Number.POSITIVE_INFINITY,
          stopWhen: () => !running,
        },
      );
      for (const envelope of pulled.tasks ?? []) {
        if (!running) break;
        await runDshTask(envelope);
      }
    }
  } finally {
    stopHealthTicker();
  }
}

/**
 * Call the cloud until it answers, backing off on anything a retry can plausibly fix (DNS not up
 * yet, a dropped connection, a 5xx). A 4xx is a configuration error — bad token, wrong agent id —
 * and must fail fast instead of looping forever.
 *
 * @param label - method name, for the log line.
 * @param run - one attempt.
 * @param options.maxAttempts - give up after this many.
 * @param options.stopWhen - stop retrying once this returns true (shutdown).
 */
async function withRetry(label, run, options = {}) {
  const { maxAttempts = 30, stopWhen = () => false } = options;
  let delay = 1000;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const message = String(error?.message ?? error);
      // 4xx (except the retryable 408/429) is a credential or configuration problem: retrying
      // only hides it and keeps a revoked/expired device alive in a restart loop.
      if (
        error instanceof HttpError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429
      ) {
        throw error;
      }
      if (attempt >= maxAttempts || stopWhen()) throw error;
      log(`${label} 失败（${sanitize(message)}），${delay}ms 后重试（第 ${attempt} 次）`);
      await sleep(delay);
      delay = Math.min(delay * 2, 10_000);
    }
  }
}

/**
 * The roots this device will touch.
 *
 * The cloud keeps the workspace manifest; the device keeps its own answer to "which directories
 * am I willing to serve". A task naming a path outside this list is denied here — the cloud's
 * manifest is a declaration, not a permission the device has to trust.
 */
const roots = (process.env.ASTRO_ROOTS ?? dshCwd)
  .split(process.platform === "win32" ? ";" : ":")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((item) => resolve(item));

/** Is this path inside one of the roots this device serves? Symlinks are resolved first. */
function insideRoot(path) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    real = resolve(path);
  }
  for (const root of roots) {
    if (real === root || real.startsWith(root + sep)) return real;
  }
  return undefined;
}

/**
 * Announce ourselves, tolerating a network that is not up yet (systemd boot order, DNS still
 * propagating). A 4xx is a configuration error and must fail fast instead of looping.
 */
async function helloWithRetry() {
  return withRetry("hello", () =>
    call(
      "hello",
      {
        agentId: credential.agentId,
        kind: RUNNER_KIND,
        declared: caps,
        maxConcurrency: capacity,
        version: RUNNER_VERSION,
      },
      { timeoutMs: REQUEST_TIMEOUT_MS },
    ),
  );
}

/**
 * Resolve one owner-approved cloud directory authorization (workspace target or task grant).
 * Mirrors client-agent: the path must be an existing absolute directory, and a task cwd, when
 * present, must name that same real directory. A read-only authorization is returned as such so
 * the worker can ask before writing inside it.
 */
function cloudTargetDirectory(requestedCwd, target, label) {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    return { error: `${label} is invalid` };
  }
  if (target.mode !== "rw" && target.mode !== "ro") return { error: `${label} mode must be ro or rw` };
  const raw = typeof target.path === "string" ? target.path.trim() : "";
  if (raw === "" || !isAbsolute(raw)) return { error: `${label} path must be an absolute path` };
  let real;
  try {
    real = realpathSync(raw);
  } catch {
    return { error: `${label} does not exist` };
  }
  let directory = false;
  try {
    directory = statSync(real).isDirectory();
  } catch {
    directory = false;
  }
  if (!directory) return { error: `${label} is not a directory` };
  const requested =
    typeof requestedCwd === "string" && requestedCwd.trim() !== "" ? resolve(requestedCwd.trim()) : undefined;
  if (requested !== undefined) {
    let requestedReal;
    try {
      requestedReal = realpathSync(requested);
    } catch {
      return { error: "task cwd does not exist" };
    }
    if (requestedReal !== real) return { error: `task cwd does not match the cloud ${label}` };
  }
  return { cwd: real, ...(target.mode === "ro" ? { readOnly: true } : {}) };
}

/**
 * Decide the worker cwd: owner-approved cloud directory authorizations replace the local
 * ASTRO_ROOTS requirement (matching client-agent); otherwise the old inside-roots rule applies.
 * Any read-only authorization makes the whole task root read-only.
 */
function resolveTaskAuthorization(envelope) {
  let authorized;
  let readOnly = false;
  if (envelope.workspaceTarget !== undefined && envelope.workspaceTarget !== null) {
    const result = cloudTargetDirectory(envelope.cwd, envelope.workspaceTarget, "workspace target");
    if (result.error !== undefined) return result;
    authorized = result;
    readOnly = result.readOnly === true;
  }
  if (envelope.taskGrant !== undefined && envelope.taskGrant !== null) {
    const grant = envelope.taskGrant;
    if (grant === null || typeof grant !== "object" || Array.isArray(grant)) {
      return { error: "task grant is invalid" };
    }
    if (grant.kind !== "task-scoped" || grant.authorization !== "user-explicit") {
      return { error: "task grant is not an accepted authorization" };
    }
    if (typeof grant.expiresAt !== "number" || !Number.isFinite(grant.expiresAt) || grant.expiresAt <= Date.now()) {
      return { error: "task grant has expired" };
    }
    const result = cloudTargetDirectory(envelope.cwd, grant, "task grant");
    if (result.error !== undefined) return result;
    if (authorized !== undefined && authorized.cwd !== result.cwd) {
      return { error: "task cwd does not match both the cloud workspace target and task grant" };
    }
    authorized = result;
    readOnly = readOnly || result.readOnly === true;
  }
  if (authorized !== undefined) {
    return { cwd: authorized.cwd, ...(readOnly ? { readOnly: true } : {}) };
  }
  const requested = typeof envelope.cwd === "string" && envelope.cwd !== "" ? resolve(envelope.cwd) : undefined;
  const cwd = requested === undefined ? dshCwd : insideRoot(requested);
  if (cwd === undefined) return { error: `denied: cwd ${requested} is outside this device's roots` };
  return { cwd };
}

/**
 * Run one objective as a local harness session and report its answer.
 *
 * `dsh --profile <p> <objective>` (or `node <entry> --profile <p> ... <objective>`) is the
 * one-shot surface: the objective is passed as a single argv element (never through a shell), and
 * stdout carries the answer. A cloud-supplied cwd is accepted only when it is inside this
 * device's roots.
 */
async function runDshTask(envelope) {
  const { taskId, lease } = envelope;
  const started = Date.now();
  const authorization = resolveTaskAuthorization(envelope);
  if (authorization.error !== undefined) {
    await report(lease.leaseId, taskId, {
      kind: "failed",
      error: authorization.error,
      retryable: false,
    });
    return;
  }
  const cwd = authorization.cwd;
  log(
    `task ${taskId} (attempt ${envelope.attempt}) -> dsh --profile ${dshProfile} (cwd ${cwd}${authorization.readOnly === true ? ", read-only" : ""})`,
  );
  activeTask = { taskId, startedAt: started };
  const beat = startHeartbeat(lease);
  let workerSecret = "";
  try {
    const bridge = await startPermissionBridge({ taskId, leaseId: lease.leaseId });
    workerSecret = bridge.secret;
    let execution;
    try {
      execution = await execCommand(
        dshCommand,
        dshLaunchArgv(envelope.objective),
        cwd,
        workerEnvironment(bridge, envelope, authorization.readOnly === true ? cwd : ""),
      );
    } finally {
      // The bridge and its secret live exactly as long as this worker process. Close before
      // reporting so a terminal task can never be followed by a permission request.
      await bridge.close();
    }
    const { code, stdout, stderr } = execution;
    // The worker holds its bridge secret, so the model or a local tool could echo it. Never let
    // it ride a task report back to the cloud; the summary/error is redacted before reporting.
    const answer = redactSecret((stdout || "").trim(), workerSecret);
    const diagnostics = redactSecret((stderr || "").trim(), workerSecret);
    if (code !== 0) {
      await report(lease.leaseId, taskId, {
        kind: "failed",
        error: (diagnostics || answer || `dsh exited with ${code}`).slice(0, 900),
        retryable: looksTransient(diagnostics),
      });
      return;
    }
    await report(lease.leaseId, taskId, {
      kind: "done",
      summary: (answer || "(no output)").slice(0, 2000),
      exitCode: code,
    });
    log(`task ${taskId} done in ${Date.now() - started}ms`);
  } catch (error) {
    const message = redactSecret(String(error?.message ?? error), workerSecret);
    await report(lease.leaseId, taskId, {
      kind: "failed",
      error: message.slice(0, 900),
      retryable: looksTransient(message),
    });
  } finally {
    activeTask = null;
    clearInterval(beat);
  }
}

function execCommand(command, args, cwd = dshCwd, env = process.env) {
  return new Promise((resolve, reject) => {
    currentChild = execFile(
      command,
      args,
      { cwd, env, timeout: 60 * 60 * 1000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        currentChild = null;
        if (error && typeof error.code !== "number") reject(error);
        else resolve({ code: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

/**
 * Stop the worker process tree. POSIX signals propagate to the process group in the deployments
 * this runner targets; Windows has no SIGTERM, and child.kill only terminates the direct child,
 * so the bundled dsh worker (or a tool it spawned) would be orphaned. taskkill /T /F terminates
 * the tree without going through a shell. Any failure falls back to the ordinary kill so a
 * missing taskkill never turns shutdown into a hang.
 */
function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return;
    } catch {
      // Fall through to Node's own termination below.
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // The worker may have exited between the check and the signal.
  }
}

/**
 * The worker's environment: local runtime/provider settings survive, every runner-owned `ASTRO_*`
 * value (including the device token) is removed, and only this task's bridge URL/secret is added.
 * The model and any local tool can read env, so the token must never cross this boundary.
 */
function taskTemporaryKey(envelope) {
  const key = envelope?.temporaryKey;
  if (key === null || typeof key !== "object" || Array.isArray(key)) return undefined;
  const apiKey = typeof key.apiKey === "string" ? key.apiKey.trim() : "";
  if (apiKey === "") return undefined;
  if (typeof key.expiresAt === "number" && Number.isFinite(key.expiresAt) && key.expiresAt <= Date.now()) {
    return undefined;
  }
  return { apiKey };
}

function workerEnvironment(bridge, envelope = {}, readOnlyRoot = "") {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key.startsWith("ASTRO_")) continue;
    env[key] = value;
  }
  // Task-level model override travels to the worker as env; a worker/profile that does not
  // consume these variables simply keeps using its own default model.
  const taskModel = typeof envelope.model === "string" ? envelope.model.trim() : "";
  const taskProvider = typeof envelope.provider === "string" ? envelope.provider.trim() : "";
  if (taskModel !== "") env.ASTRO_TASK_MODEL = taskModel;
  if (taskProvider !== "") env.ASTRO_TASK_PROVIDER = taskProvider;
  // 云端已随任务下发任务级临时 key；本地 provider key（taskApiKeyEnv 已非空）优先，
  // 只有本地没有可用 key 时才把临时 key 注入本次 worker 子进程。
  const temporaryKey = taskTemporaryKey(envelope);
  const localProviderKey = taskApiKeyEnv === "" ? "" : (env[taskApiKeyEnv] ?? "").trim();
  if (temporaryKey !== undefined && localProviderKey === "") {
    rememberSecret(temporaryKey.apiKey);
    env.ASTRO_TASK_API_KEY = temporaryKey.apiKey;
    if (taskApiKeyEnv !== "") env[taskApiKeyEnv] = temporaryKey.apiKey;
  }
  if (readOnlyRoot !== "") env.ASTRO_TASK_READ_ONLY_ROOT = readOnlyRoot;
  env[BRIDGE_URL_ENV] = bridge.url;
  env[BRIDGE_SECRET_ENV] = bridge.secret;
  return env;
}

/**
 * Start the per-task permission bridge. It listens on 127.0.0.1 only, accepts only the five
 * `permission.*` actions, requires this task's random secret, adds the task/lease context the
 * worker must not control, and calls the cloud with the device token the worker never sees.
 * Closing it is part of every task exit path (success, failure, cancellation, timeout).
 */
async function startPermissionBridge({ taskId, leaseId }) {
  let secret = randomBytes(32).toString("base64url");
  let expected = Buffer.from(secret);
  let closed = false;
  const server = createServer((req, res) => {
    void handleBridgeRequest(req, res).catch((error) => {
      log(`task ${taskId}: permission bridge request failed: ${String(error?.message ?? error)}`);
      sendBridgeJson(res, 502, { error: { message: "permission bridge failed" } });
    });
  });

  function hasBridgeSecret(req) {
    if (closed) return false;
    const header = req.headers.authorization;
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
    const provided = Buffer.from(header.slice("Bearer ".length));
    if (provided.length === 0 || provided.length !== expected.length) return false;
    return timingSafeEqual(provided, expected);
  }

  async function handleBridgeRequest(req, res) {
    if (closed) {
      sendBridgeJson(res, 410, { error: { message: "permission bridge is closed" } });
      return;
    }
    if (req.method !== "POST") {
      res.setHeader?.("allow", "POST");
      sendBridgeJson(res, 405, { error: { message: "method not allowed" } });
      return;
    }
    if (!hasBridgeSecret(req)) {
      sendBridgeJson(res, 401, { error: { message: "bridge secret required" } });
      return;
    }
    const action = String(req.url ?? "").split("?")[0].replace(/^\/+/, "");
    if (!PERMISSION_ACTIONS.has(action)) {
      sendBridgeJson(res, 404, { error: { message: "unknown permission action" } });
      return;
    }
    let body;
    try {
      body = await readBridgeBody(req);
    } catch (error) {
      const status = error?.status === 413 ? 413 : 400;
      sendBridgeJson(res, status, { error: { message: "request body must be a JSON object" } });
      return;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      sendBridgeJson(res, 400, { error: { message: "request body must be a JSON object" } });
      return;
    }
    // The bridge owns task/lease context. Nothing the worker sends can change it, and the
    // cloud derives the origin session/device from its own task row and token mapping.
    const forwarded = { ...body };
    delete forwarded.taskId;
    delete forwarded.leaseId;
    delete forwarded.sessionId;
    delete forwarded.deviceId;
    delete forwarded.agentId;
    // Credential protocol fields are runner/cloud metadata, never bridge/task input. A worker
    // cannot smuggle them through this proxy either.
    delete forwarded.rotationToken;
    delete forwarded.rotationGraceUntil;
    delete forwarded.token;
    delete forwarded.deviceToken;
    let waitMs;
    if (action === "permission.wait") {
      waitMs = clampBridgeWait(body.waitMs);
      if (waitMs === undefined) delete forwarded.waitMs;
      else forwarded.waitMs = waitMs;
    }
    const timeoutMs =
      action === "permission.wait"
        ? (waitMs ?? BRIDGE_MAX_WAIT_MS) + BRIDGE_CALL_TIMEOUT_MS
        : BRIDGE_CALL_TIMEOUT_MS;
    try {
      const result = await call(
        action,
        { ...forwarded, taskId, leaseId },
        { timeoutMs },
      );
      sendBridgeJson(res, 200, result);
    } catch (error) {
      // The upstream body may contain request details; never echo it (or the token) to the
      // worker. The runner log records only the action and the error's own message.
      log(`task ${taskId}: ${action} failed upstream: ${String(error?.message ?? error)}`);
      sendBridgeJson(res, 502, { error: { message: `${action} failed` } });
    }
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("permission bridge did not bind a TCP port");
  }
  log(`task ${taskId}: permission bridge ready on 127.0.0.1:${address.port}`);
  return {
    url: `http://127.0.0.1:${address.port}`,
    secret,
    async close() {
      if (closed) return;
      closed = true;
      secret = "";
      expected = Buffer.alloc(0);
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function clampBridgeWait(value) {
  if (value === undefined || value === null) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return undefined;
  return Math.min(number, BRIDGE_MAX_WAIT_MS);
}

function readBridgeBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BRIDGE_BODY_LIMIT) {
        const error = new Error("request body too large");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text === "" ? {} : JSON.parse(text));
      } catch {
        reject(new Error("request body must be JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendBridgeJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload ?? {});
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function startHeartbeat(lease) {
  const beat = setInterval(() => {
    void call("heartbeat", { leaseId: lease.leaseId }, { timeoutMs: HEARTBEAT_TIMEOUT_MS })
      .then((result) => {
        const cancel = result?.cancel;
        if (cancel && cancel.taskId === lease.taskId) {
          log(`task ${lease.taskId} cancelled by owner: ${cancel.reason ?? "cancelled"}`);
          if (currentChild) terminateChild(currentChild);
        } else if (result?.accepted === false) {
          log(`lease lost: ${result.reason ?? "heartbeat refused"}`);
          if (currentChild) terminateChild(currentChild);
        }
      })
      .catch((error) => {
        log(`lease lost: ${error.message}`);
        if (currentChild) terminateChild(currentChild);
      });
  }, Math.max(1000, Math.floor(leaseTtlMs / 3)));
  beat.unref?.();
  return beat;
}

/** Retry only what a retry can plausibly fix; an agent that answered wrongly will answer again. */
function looksTransient(text) {
  return /timeout|timed out|ECONN|ECONNRESET|EAI_AGAIN|\b429\b|\b5\d\d\b/i.test(text ?? "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Remember a raw credential so every later log/error/report can redact it. */
function rememberSecret(value) {
  if (typeof value === "string" && value !== "") secretValues.add(value);
}

/** Remove every known raw pairing code/token from text that is about to leave the runner. */
function sanitize(text) {
  let out = String(text ?? "");
  for (const secret of [...secretValues].sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

/** Replace the task's bridge secret and every device credential before text leaves the runner. */
function redactSecret(text, secret) {
  if (typeof text !== "string") return text;
  let out = text;
  if (typeof secret === "string" && secret !== "") out = out.split(secret).join("[redacted]");
  return sanitize(out);
}

async function report(leaseId, taskId, outcome) {
  const result = await call(
    "report",
    { leaseId, taskId, outcome },
    { timeoutMs: REQUEST_TIMEOUT_MS },
  );
  if (!result.accepted) log(`report refused for ${taskId}: ${result.reason ?? "unknown"}`);
  return result;
}

async function call(method, body, options = {}) {
  return attempt(1);

  async function attempt(number) {
    const currentToken = credential.token;
    if (currentToken === "") throw new ConfigError("device credential is not initialized");
    const generation = credentialGeneration;
    const response = await fetch(`${url}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${currentToken}` },
      body: JSON.stringify(body ?? {}),
      ...(options.timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(options.timeoutMs) }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      // A rotation applied while this request was in flight can revoke the old token between the
      // gateway's authentication check and this response (a long pull's revalidation is the
      // common case). Wait for any queued rotation and retry exactly once with the new
      // credential. Only a generation change triggers the retry, so a genuinely revoked token
      // still fails fast on the first attempt.
      if (response.status === 401 && number === 1) {
        await rotationChain.catch(() => {});
        if (credentialGeneration !== generation) return attempt(2);
      }
      throw new HttpError(
        response.status,
        `${method} failed: HTTP ${response.status} ${sanitize(text.slice(0, 200))}`,
      );
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${method} failed: invalid JSON response`);
    }
    if (!payload || payload.ok !== true) {
      throw new Error(`${method} failed: ${sanitize(payload?.error?.message ?? "unknown")}`);
    }
    await handleRotation(method, payload, currentToken, generation);
    return payload.result ?? {};
  }
}

/**
 * A successful authenticated response may carry the operator-requested rotation token at the
 * JSON top level. Only this runner-level path applies it: it is queued, bound to the credential
 * generation that made the request, persisted atomically, and only then swapped in memory. A
 * response for a credential that has already been replaced is ignored, so a late/out-of-order
 * response can never roll a newer token back. The token is never returned to a caller, bridge
 * handler, or worker. A failed persist keeps the old credential without logging any raw secret.
 */
function handleRotation(method, payload, usedToken, usedGeneration) {
  if (!Object.prototype.hasOwnProperty.call(payload, "rotationToken")) return Promise.resolve();
  const nextToken = payload.rotationToken;
  const graceUntil = payload.rotationGraceUntil;
  rotationChain = rotationChain
    .catch(() => {})
    .then(() => applyRotation(method, nextToken, graceUntil, usedToken, usedGeneration))
    .catch((error) => {
      log(`rotation: ${method} failed (${sanitize(error?.message ?? error)})`);
    });
  return rotationChain;
}

async function applyRotation(method, nextToken, graceUntil, usedToken, usedGeneration) {
  if (credential.token !== usedToken || credentialGeneration !== usedGeneration) {
    log(`rotation: ${method} carried a token for a superseded credential; ignored`);
    return;
  }
  if (typeof nextToken !== "string" || nextToken.trim() === "") {
    log(`rotation: ${method} returned a malformed rotationToken; ignored`);
    return;
  }
  if (typeof graceUntil !== "number" || !Number.isFinite(graceUntil)) {
    log(`rotation: ${method} returned rotationToken without a valid rotationGraceUntil`);
  }
  if (nextToken === credential.token) return;
  try {
    await persistCredential(credential.agentId, nextToken, null);
  } catch (error) {
    log(
      `rotation: new token was not persisted; keeping the current credential (${sanitize(error?.message ?? error)})`,
    );
    return;
  }
  rememberSecret(credential.token);
  rememberSecret(nextToken);
  credential = { ...credential, token: nextToken, tokenExpiresAt: null };
  credentialGeneration += 1;
  log(
    `credential rotated; new token stored in ${stateFile}${
      typeof graceUntil === "number" && Number.isFinite(graceUntil)
        ? `, old token valid until ${new Date(graceUntil).toISOString()}`
        : ""
    }`,
  );
}

/**
 * Independent liveness loop. It lives in the runner process, never in a task, so idle periods
 * and tasks that run longer than the cloud's stale window are both covered. A busy device sends
 * status/task summary; an idle one still sends version and uptime. Overlapping ticks are skipped
 * and a failure is only logged: the pull/report path remains the authority on authentication.
 */
function startHealthTicker() {
  if (healthTimer !== null) return;
  const tick = () => {
    if (!running || healthInFlight) return;
    healthInFlight = true;
    void call("health", healthPayload(), { timeoutMs: 15_000 })
      .then((result) => {
        if (result?.accepted === false) log(`health refused: ${result.reason ?? "unknown"}`);
      })
      .catch((error) => log(`health failed: ${sanitize(error?.message ?? error)}`))
      .finally(() => {
        healthInFlight = false;
      });
  };
  tick();
  healthTimer = setInterval(tick, healthIntervalMs);
  healthTimer.unref?.();
}

function stopHealthTicker() {
  if (healthTimer === null) return;
  clearInterval(healthTimer);
  healthTimer = null;
}

function healthPayload() {
  const now = Date.now();
  return {
    version: RUNNER_VERSION,
    status: activeTask === null ? "idle" : "busy",
    ...(activeTask === null
      ? {}
      : { taskId: activeTask.taskId, taskStartedAt: activeTask.startedAt }),
    uptimeMs: Math.max(0, now - processStartedAt),
  };
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`[runner] missing ${name}`);
    process.exit(2);
  }
  return value;
}

function log(...args) {
  const message = args
    .map((arg) => sanitize(typeof arg === "string" ? arg : String(arg)))
    .join(" ");
  console.error("[runner]", message);
  if (logFile === "") return;
  appendLogLine(`${new Date().toISOString()} [runner] ${message}\n`);
}

/**
 * Optional file logging. stderr is still written exactly as before; the file only mirrors the
 * same sanitized runner-level lines (never the worker environment, device token, or provider
 * key). Writes are synchronized through the single runner event loop, so size rotation cannot
 * race another append. A file error disables mirroring for the rest of the process instead of
 * taking the device offline.
 */
function appendLogLine(line) {
  if (fileLoggingDisabled) return;
  try {
    if (!logDirectoryReady) {
      mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
      logDirectoryReady = true;
    }
    let size;
    try {
      size = statSync(logFile).size;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      size = 0;
    }
    const incoming = Buffer.byteLength(line, "utf8");
    if (size > 0 && size + incoming > logMaxBytes) {
      rmSync(`${logFile}.${logKeep}`, { force: true });
      for (let index = logKeep - 1; index >= 1; index -= 1) {
        const from = `${logFile}.${index}`;
        if (existsSync(from)) renameSync(from, `${logFile}.${index + 1}`);
      }
      renameSync(logFile, `${logFile}.1`);
    }
    const fd = openSync(logFile, "a", 0o600);
    try {
      writeSync(fd, line);
    } finally {
      closeSync(fd);
    }
    if (process.platform !== "win32") {
      try {
        chmodSync(logFile, 0o600);
      } catch {
        // The file was created 0600; this is a belt-and-suspenders check for an existing file.
      }
    }
  } catch (error) {
    fileLoggingDisabled = true;
    console.error("[runner]", `file logging disabled (${error?.code ?? "error"})`);
  }
}

function fatalExitCode(error) {
  if (error instanceof ConfigError) return 2;
  if (error instanceof HttpError && error.status >= 400 && error.status < 500) return 2;
  return 1;
}

main().catch((error) => {
  log("fatal:", error?.message ?? error);
  process.exitCode = fatalExitCode(error);
});
