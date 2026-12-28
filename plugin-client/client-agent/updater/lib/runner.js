/**
 * Updater helper orchestration.
 *
 * Flow: verify manifest/signature and download/verify the tarball first, then stop the
 * local host, back up the profile metadata, install with the fixed DSH argv, and start the
 * host again. Any failure after the stop/install boundary restores the old profile and
 * reports `rolled_back`. Success is reported as `restart_pending`; the cloud confirms it
 * only when the restarted device sends a hello with the target version.
 */
import { dirname, join } from "node:path";
import {
  HELPER_VERSION,
  MAX_MANIFEST_BYTES,
  TERMINAL_JOB_STATES,
} from "./constants.js";
import { redactSecret, truncate } from "./errors.js";
import {
  buildHealth,
  writeHealthFile,
} from "./health.js";
import { downloadVerifiedTarball, fetchExactBytes } from "./download.js";
import {
  officialAssetNames,
  officialReleaseBaseUrl,
  verifyReleaseManifest,
} from "./manifest.js";
import { runDshPluginAdd, runCommand as defaultRunCommand, resolveDshVersion } from "./process.js";
import { backupProfile, restoreProfile, readInstalledVersion } from "./profile.js";
import { createUpdateReporter } from "./report.js";
import {
  listRequestFiles,
  readRequestFile,
  removeRequestFile,
  writeResult,
} from "./request.js";
import { compareVersions } from "./semver.js";

function defaultLogger() {
  const emit = (level) => (message) => {
    const line = `[astronexus-updater] ${String(message)}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
  return { info: emit("info"), warn: emit("warn"), error: emit("error") };
}

function parseExpiresAt(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function jobStatusTarget(result) {
  if (result === null || typeof result !== "object") return null;
  if (typeof result.targetVersion === "string") return result.targetVersion;
  if (typeof result.job?.targetVersion === "string") return result.job.targetVersion;
  return null;
}

/**
 * Process one validated handoff request.
 */
export async function processRequest({
  config,
  request,
  requestPath,
  fetchImpl = globalThis.fetch,
  runCommand = defaultRunCommand,
  restartAdapter,
  reporter,
  now = Date.now,
  logger = defaultLogger(),
  resolveDshVersion: resolveVersion = resolveDshVersion,
  readInstalledVersion: readVersion = readInstalledVersion,
  backupProfile: backup = backupProfile,
  restoreProfile: restore = restoreProfile,
  downloadTarball = downloadVerifiedTarball,
  fetchBytes = fetchExactBytes,
  writeResultFile = writeResult,
  removeRequest = removeRequestFile,
}) {
  const jobId = request.jobId;
  const targetVersion = request.targetVersion;
  const reportToken = request.reportToken;
  const log = (level, message) => {
    logger[level](redactSecret(message, reportToken));
  };
  const safe = (value) => redactSecret(value, reportToken);
  const report =
    reporter ??
    createUpdateReporter({
      cloudBaseUrl: request.cloudBaseUrl,
      jobId,
      reportToken,
      fetchImpl,
      timeoutMs: config.reportTimeoutMs,
      allowInsecureHttp: config.allowInsecureHttp,
    });

  let currentVersion = null;
  let backupDir = null;
  let oldTarballPath = null;
  const resultDir = config.resultDir;

  async function finish(outcome, reason) {
    const result = { jobId, targetVersion, outcome, reason, at: now() };
    try {
      await writeResultFile(resultDir, result);
    } catch (error) {
      log("warn", `could not write update result: ${safe(error?.message ?? String(error))}`);
    }
    try {
      await removeRequest(requestPath);
    } catch (error) {
      log("warn", `could not remove processed update request: ${safe(error?.message ?? String(error))}`);
    }
    return { jobId, targetVersion, outcome, reason };
  }

  async function reportBestEffort(state, details = {}) {
    try {
      await report.report(state, { fromVersion: currentVersion ?? undefined, toVersion: targetVersion, ...details });
    } catch (error) {
      log("warn", `could not report update state ${state}: ${safe(error?.message ?? String(error))}`);
    }
  }

  async function rollback(reason, error) {
    log("error", `update ${jobId} failed during install; rolling back: ${safe(reason)}`);
    let rollbackNote = reason;
    if (backupDir !== null) {
      try {
        const restored = await restore({ config, backupDir });
        oldTarballPath = restored.oldTarballPath ?? oldTarballPath;
      } catch (restoreError) {
        rollbackNote = `${reason}; profile restore failed: ${restoreError?.message ?? String(restoreError)}`;
        log("error", `profile restore failed: ${safe(rollbackNote)}`);
      }
    }
    if (typeof oldTarballPath === "string" && oldTarballPath !== "") {
      try {
        await runDshPluginAdd({
          dshBin: config.dshBin,
          profile: config.profile,
          tarballPath: oldTarballPath,
          dshHome: config.dshHome,
          runCommand,
          timeoutMs: config.commandTimeoutMs,
        });
      } catch (reinstallError) {
        rollbackNote = `${rollbackNote}; previous tarball reinstall failed: ${reinstallError?.message ?? String(reinstallError)}`;
        log("warn", `previous tarball reinstall failed: ${safe(rollbackNote)}`);
      }
    }
    try {
      await restartAdapter.start();
    } catch (startError) {
      rollbackNote = `${rollbackNote}; old host start failed: ${startError?.message ?? String(startError)}`;
      log("error", `old host start failed after rollback: ${safe(rollbackNote)}`);
    }
    await reportBestEffort("rolled_back", {
      reason: truncate(rollbackNote, 500),
      error: error?.message === undefined ? undefined : truncate(error.message, 900),
    });
    return await finish("rolled_back", truncate(rollbackNote, 500));
  }

  // Preflight: never install for a job the cloud already considers terminal or for a
  // different target. A missing update-status route (older cloud) is tolerated.
  try {
    const status = await report.status();
    const state = typeof status?.state === "string" ? status.state : null;
    const statusTarget = jobStatusTarget(status);
    if (statusTarget !== null && statusTarget !== targetVersion) {
      await reportBestEffort("failed", { reason: "job-target-mismatch" });
      return await finish("failed", "job-target-mismatch");
    }
    if (state !== null && TERMINAL_JOB_STATES.includes(state)) {
      log("info", `update job ${jobId} is already ${state}; skipping`);
      return await finish("failed", `job-${state}`);
    }
    if (state === "pending" || state === "offered") {
      await reportBestEffort("accepted");
    }
  } catch (error) {
    const status = error?.cause?.status ?? error?.status;
    if (status === 401 || status === 403) {
      log("error", "job report token was rejected by the cloud; refusing to install");
      return await finish("failed", "job-token-rejected");
    }
    if (status !== 404) {
      log("warn", `update-status preflight was unavailable: ${safe(error?.message ?? String(error))}`);
    }
  }

  const expiresAt = parseExpiresAt(request.expiresAt);
  if (expiresAt !== null && now() > expiresAt) {
    await reportBestEffort("failed", { reason: "job-expired" });
    return await finish("failed", "job-expired");
  }

  try {
    currentVersion = await readVersion(config);
  } catch (error) {
    await reportBestEffort("failed", { reason: "installed-version-unavailable", error: error?.message });
    return await finish("failed", "installed-version-unavailable");
  }
  const comparison = compareVersions(targetVersion, currentVersion);
  if (comparison < 0) {
    await reportBestEffort("failed", { reason: "downgrade-not-allowed" });
    return await finish("failed", "downgrade-not-allowed");
  }
  if (comparison === 0) {
    try {
      await restartAdapter.stop();
      await restartAdapter.start();
    } catch (error) {
      await reportBestEffort("failed", { reason: "restart-failed", error: error?.message });
      return await finish("failed", "restart-failed");
    }
    await reportBestEffort("restart_pending", { reason: "already-installed" });
    return await finish("restart_pending", "already-installed");
  }

  let dshVersion;
  try {
    dshVersion = await resolveVersion({
      dshBin: config.dshBin,
      runCommand,
      timeoutMs: config.commandTimeoutMs,
    });
  } catch (error) {
    await reportBestEffort("failed", { reason: "dsh-version-unavailable", error: error?.message });
    return await finish("failed", "dsh-version-unavailable");
  }

  let verified;
  try {
    const assets = officialAssetNames(targetVersion);
    const base = officialReleaseBaseUrl(targetVersion);
    const manifestBytes = await fetchBytes({
      url: `${base}/${assets.manifest}`,
      fetchImpl,
      maxBytes: config.maxManifestBytes ?? MAX_MANIFEST_BYTES,
      timeoutMs: config.downloadTimeoutMs,
      label: "manifest",
    });
    const signatureBytes = await fetchBytes({
      url: `${base}/${assets.signature}`,
      fetchImpl,
      maxBytes: 16 * 1024,
      timeoutMs: config.downloadTimeoutMs,
      label: "manifest signature",
    });
    const signature = signatureBytes.length === 64 ? signatureBytes : signatureBytes.toString("utf8");
    verified = verifyReleaseManifest({
      manifestBytes,
      signature,
      trustedKeys: config.trustedKeys,
      targetVersion,
      currentVersion,
      dshVersion,
    });
  } catch (error) {
    await reportBestEffort("failed", { reason: error?.code ?? "manifest-invalid", error: error?.message });
    return await finish("failed", truncate(error?.code ?? "manifest-invalid", 500));
  }

  await reportBestEffort("downloading");
  let downloaded;
  try {
    const destinationPath = join(config.dataDir, "releases", targetVersion, verified.tarballAsset);
    downloaded = await downloadTarball({
      url: verified.officialUrl,
      destinationPath,
      expectedSha256: verified.manifest.package.sha256,
      expectedSize: verified.manifest.package.size,
      maxBytes: config.maxDownloadBytes,
      fetchImpl,
      timeoutMs: config.downloadTimeoutMs,
    });
  } catch (error) {
    await reportBestEffort("failed", { reason: error?.code ?? "download-failed", error: error?.message });
    return await finish("failed", truncate(error?.code ?? "download-failed", 500));
  }
  await reportBestEffort("verified");
  await reportBestEffort("installing");

  try {
    await restartAdapter.stop();
  } catch (error) {
    await reportBestEffort("failed", { reason: "stop-failed", error: error?.message });
    return await finish("failed", "stop-failed");
  }

  backupDir = join(config.stateDir, "backups", `${jobId}-${now()}`);
  try {
    const backupResult = await backup({ config, jobId, backupDir });
    oldTarballPath = backupResult.oldTarballPath ?? null;
  } catch (error) {
    try {
      await restartAdapter.start();
    } catch (startError) {
      log("error", `host start failed after backup failure: ${safe(startError?.message ?? String(startError))}`);
    }
    await reportBestEffort("failed", { reason: "backup-failed", error: error?.message });
    return await finish("failed", "backup-failed");
  }

  try {
    await runDshPluginAdd({
      dshBin: config.dshBin,
      profile: config.profile,
      tarballPath: downloaded.path,
      dshHome: config.dshHome,
      runCommand,
      timeoutMs: config.commandTimeoutMs,
    });
  } catch (error) {
    return await rollback("install-failed", error);
  }

  try {
    await restartAdapter.start();
  } catch (error) {
    return await rollback("start-failed", error);
  }

  await reportBestEffort("restart_pending");
  log("info", `update ${jobId} installed ${targetVersion}; host restarted and waiting for the new hello`);
  return await finish("restart_pending");
}

/**
 * Process every pending request once, in filename order. Invalid/insecure files are skipped
 * (and logged) rather than executed.
 */
export async function processPendingRequests({ config, deps = {}, logger = defaultLogger() }) {
  const results = [];
  const names = await listRequestFiles(config.requestDir);
  for (const name of names) {
    const requestPath = join(config.requestDir, name);
    let request;
    try {
      request = await readRequestFile(requestPath, { allowInsecureHttp: config.allowInsecureHttp });
    } catch (error) {
      logger.warn(`skipping invalid update request ${name}: ${String(error?.message ?? error)}`);
      continue;
    }
    try {
      const result = await processRequest({
        config,
        request,
        requestPath,
        logger,
        ...deps,
      });
      results.push(result);
    } catch (error) {
      logger.error(`unexpected updater failure for ${request.jobId}: ${String(error?.message ?? error)}`);
    }
  }
  return results;
}

export function healthPathForConfig(config) {
  return join(dirname(config.requestDir), "health.json");
}

/**
 * Long-running helper loop. Writes the shared health file so the plugin can advertise
 * auto only while the helper is alive, Linux-capable and able to determine the DSH version.
 */
export async function runHelper({
  config,
  deps = {},
  signal,
  pollIntervalMs = config.pollIntervalMs,
  healthIntervalMs = config.healthIntervalMs,
  now = Date.now,
  logger = defaultLogger(),
  resolveDshVersion: resolveVersion = resolveDshVersion,
  runCommand = defaultRunCommand,
  writeHealth = writeHealthFile,
}) {
  let dshVersion = null;
  try {
    dshVersion = await resolveVersion({
      dshBin: config.dshBin,
      runCommand,
      timeoutMs: config.commandTimeoutMs,
    });
  } catch (error) {
    logger.warn(`DSH version unavailable; helper advertises manual only: ${String(error?.message ?? error)}`);
  }
  const health = buildHealth({
    platform: deps.platform ?? process.platform,
    dshVersion,
    restart: config.restart,
    manualOnly: config.manualOnly,
    trustedKeys: config.trustedKeys,
    now: now(),
    pid: process.pid,
  });
  const healthPath = deps.healthPath ?? healthPathForConfig(config);
  await writeHealth(healthPath, health);
  let nextHealthAt = now() + healthIntervalMs;
  while (!signal?.aborted) {
    try {
      await processPendingRequests({ config, deps, logger });
    } catch (error) {
      logger.error(`updater poll failed: ${String(error?.message ?? error)}`);
    }
    if (now() >= nextHealthAt) {
      health.updatedAt = now();
      await writeHealth(healthPath, health).catch((error) => {
        logger.warn(`could not refresh updater health: ${String(error?.message ?? error)}`);
      });
      nextHealthAt = now() + healthIntervalMs;
    }
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, pollIntervalMs);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  return { helperVersion: HELPER_VERSION, dshVersion };
}

/**
 * One health write plus one queue pass; useful for tests and `systemd` timer-style setups.
 */
export async function runOnce({
  config,
  deps = {},
  now = Date.now,
  logger = defaultLogger(),
  resolveDshVersion: resolveVersion = resolveDshVersion,
  runCommand = defaultRunCommand,
  writeHealth = writeHealthFile,
}) {
  let dshVersion = null;
  try {
    dshVersion = await resolveVersion({
      dshBin: config.dshBin,
      runCommand,
      timeoutMs: config.commandTimeoutMs,
    });
  } catch (error) {
    logger.warn(`DSH version unavailable; helper advertises manual only: ${String(error?.message ?? error)}`);
  }
  const health = buildHealth({
    platform: deps.platform ?? process.platform,
    dshVersion,
    restart: config.restart,
    manualOnly: config.manualOnly,
    trustedKeys: config.trustedKeys,
    now: now(),
    pid: process.pid,
  });
  await writeHealth(deps.healthPath ?? healthPathForConfig(config), health);
  const results = await processPendingRequests({ config, deps, logger });
  return { helperVersion: HELPER_VERSION, dshVersion, results };
}
