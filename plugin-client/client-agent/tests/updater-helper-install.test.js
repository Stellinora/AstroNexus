import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { validateConfig } from "../updater/lib/config.js";
import { createUpdaterBridge } from "../lib/updater.js";
import {
  officialAssetNames,
  officialReleaseBaseUrl,
  officialTarballUrl,
  parseTrustedKeys,
} from "../updater/lib/manifest.js";
import { runCommand as realRunCommand } from "../updater/lib/process.js";
import { createUpdateReporter } from "../updater/lib/report.js";
import { createRestartAdapter } from "../updater/lib/restart.js";
import { writeRequestFile, readRequestFile, validateRequest } from "../updater/lib/request.js";
import { processRequest, runOnce } from "../updater/lib/runner.js";
import { startFakeCloud } from "./helpers.js";

const silentLogger = { info() {}, warn() {}, error() {} };

const FAKE_DSH = `#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_DSH_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "--version") {
  process.stdout.write(process.env.FAKE_DSH_VERSION ?? "0.3.0-rc.4");
  process.exit(0);
}
if (args[0] === "plugin" && args[1] === "--profile" && args[3] === "add") {
  const tarball = args[4];
  const isNew = tarball.includes("astronexus-client-" + process.env.FAKE_NEW_VERSION + ".tgz");
  if (isNew && process.env.FAKE_DSH_FAIL_NEW === "1") {
    process.stderr.write("simulated new install failure\\n");
    process.exit(1);
  }
  if (!isNew && process.env.FAKE_DSH_FAIL_OLD === "1") {
    process.stderr.write("simulated old install failure\\n");
    process.exit(1);
  }
  const match = /astronexus-client-([0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\\.tgz$/.exec(tarball);
  const version = match ? match[1] : "0.0.0";
  const profileDir = process.env.FAKE_PROFILE_DIR;
  const installed = join(profileDir, "node_modules", "@astronexus", "dsh-client-agent", "package.json");
  mkdirSync(dirname(installed), { recursive: true });
  writeFileSync(installed, JSON.stringify({ name: "@astronexus/dsh-client-agent", version }, null, 2));
  const pkgPath = join(profileDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.dependencies = pkg.dependencies ?? {};
  pkg.dependencies["@astronexus/dsh-client-agent"] = "file:" + tarball;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
  process.exit(0);
}
process.stderr.write("unsupported fake dsh invocation\\n");
process.exit(2);
`;

const FAKE_RESTART = `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const action = process.argv[2];
appendFileSync(process.env.FAKE_RESTART_LOG, action + "\\n");
if (action === "stop" && process.env.FAKE_RESTART_FAIL_STOP === "1") process.exit(1);
if (action === "start") {
  if (process.env.FAKE_RESTART_FAIL_START_FIRST === "1") {
    const counterPath = process.env.FAKE_RESTART_COUNTER;
    const count = existsSync(counterPath) ? Number(readFileSync(counterPath, "utf8")) : 0;
    writeFileSync(counterPath, String(count + 1));
    if (count === 0) process.exit(1);
  }
  if (process.env.FAKE_RESTART_FAIL_START === "1") process.exit(1);
}
process.exit(0);
`;

const FAKE_ECHO = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(process.env.FAKE_ECHO_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
`;

function writeExecutable(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return { privateKey, publicKeyBase64: raw.toString("base64"), keyId: "test-1" };
}

function makeManifest(version, tarball, overrides = {}) {
  const assets = officialAssetNames(version);
  return {
    schemaVersion: 2,
    line: "client",
    product: "AstroNexus Client Agent",
    version,
    tag: `client-v${version}`,
    channel: "stable",
    prerelease: false,
    distribution: "github-release",
    package: {
      name: "@astronexus/dsh-client-agent",
      version,
      tarball: assets.tarball,
      url: officialTarballUrl(version),
      sha256: sha256(tarball),
      size: tarball.length,
      private: true,
    },
    dsh: { compatibility: "^0.3.0-rc.2", validated: "0.3.0-rc.4", node: ">=24" },
    minimumClientVersion: "0.1.6",
    requiresUpdater: true,
    source: {
      repository: "Stellinora/AstroNexus",
      commit: "c".repeat(40),
      ref: `refs/tags/client-v${version}`,
    },
    signing: { keyId: "test-1", algorithm: "ed25519" },
    generatedAt: "2026-12-28T00:00:00Z",
    ...overrides,
  };
}

function createHarness({
  targetVersion = "0.2.0",
  currentVersion = "0.1.6",
  dshVersion = "0.3.0-rc.4",
  failNew = false,
  failOld = false,
  failStop = false,
  failStartFirst = false,
  manifestOverrides = {},
  tarballBytes = null,
  servedTarballBytes = null,
  dataDirName = "data",
  detached = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "astro-updater-helper-"));
  const bin = join(root, "bin");
  const dshHome = join(root, "dsh");
  const profileDir = join(dshHome, "profiles", "headless");
  const dataDir = join(root, dataDirName);
  const stateDir = join(root, "state");
  const updaterDir = join(root, "updater");
  const requestDir = join(updaterDir, "requests");
  const resultDir = join(updaterDir, "results");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(profileDir, "node_modules", "@astronexus", "dsh-client-agent"), { recursive: true });
  mkdirSync(join(dataDir, "releases", currentVersion), { recursive: true });
  mkdirSync(join(updaterDir, "results"), { recursive: true, mode: 0o700 });
  chmodSync(updaterDir, 0o700);
  const oldTarball = join(dataDir, "releases", currentVersion, `astronexus-client-${currentVersion}.tgz`);
  writeFileSync(oldTarball, `old tarball ${currentVersion}`);
  const oldPackage = {
    name: "headless",
    private: true,
    dependencies: { "@astronexus/dsh-client-agent": `file:${oldTarball}` },
  };
  writeFileSync(join(profileDir, "package.json"), `${JSON.stringify(oldPackage, null, 2)}\n`);
  writeFileSync(join(profileDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(profileDir, "node_modules", "@astronexus", "dsh-client-agent", "package.json"),
    JSON.stringify({ name: "@astronexus/dsh-client-agent", version: currentVersion }, null, 2),
  );
  const dshBin = join(bin, "fake-dsh");
  const restartBin = join(bin, "fake-restart");
  writeExecutable(dshBin, FAKE_DSH);
  writeExecutable(restartBin, FAKE_RESTART);
  const dshLog = join(root, "dsh.log");
  const restartLog = join(root, "restart.log");
  const restartCounter = join(root, "restart.counter");
  const hostPidFile = join(updaterDir, "host.pid");
  const detachedSignals = [];
  const detachedStarts = [];
  let hostAlive = true;
  const newTarballBytes = tarballBytes ?? Buffer.from(`new tarball ${targetVersion}`);
  const servedTarball = servedTarballBytes ?? newTarballBytes;
  const key = makeKey();
  const manifest = makeManifest(targetVersion, newTarballBytes, manifestOverrides);
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const signature = sign(null, manifestBytes, key.privateKey).toString("base64") + "\n";
  const assets = officialAssetNames(targetVersion);
  const base = officialReleaseBaseUrl(targetVersion);
  const release = new Map([
    [`${base}/${assets.manifest}`, manifestBytes],
    [`${base}/${assets.signature}`, Buffer.from(signature)],
    [officialTarballUrl(targetVersion), servedTarball],
  ]);
  const fetched = [];
  async function fetchImpl(url) {
    fetched.push(url);
    const body = release.get(url);
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(body, {
      status: 200,
      headers: { "content-length": String(body.length) },
    });
  }
  const trustedKeys = parseTrustedKeys({
    schemaVersion: 1,
    keys: [{ keyId: key.keyId, algorithm: "ed25519", publicKey: key.publicKeyBase64 }],
  });
  const config = validateConfig(
    {
      schemaVersion: 1,
      requestDir,
      resultDir,
      dataDir,
      stateDir,
      dshHome,
      profile: "headless",
      dshBin,
      restart: detached
        ? {
            adapter: "detached",
            startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
            hostPidFile,
          }
        : { adapter: "command", stopArgv: [restartBin, "stop"], startArgv: [restartBin, "start"] },
      trustedKeys: [{ keyId: key.keyId, algorithm: "ed25519", publicKey: key.publicKeyBase64 }],
      allowInsecureHttp: true,
      commandTimeoutMs: 10_000,
      downloadTimeoutMs: 10_000,
      maxDownloadBytes: 1024 * 1024,
      maxManifestBytes: 1024 * 1024,
      reportTimeoutMs: 5_000,
    },
    { platform: "linux" },
  );
  const runCommand = (options) =>
    realRunCommand({
      ...options,
      env: {
        ...process.env,
        FAKE_DSH_LOG: dshLog,
        FAKE_PROFILE_DIR: profileDir,
        FAKE_DSH_VERSION: dshVersion,
        FAKE_NEW_VERSION: targetVersion,
        FAKE_DSH_FAIL_NEW: failNew ? "1" : "0",
        FAKE_DSH_FAIL_OLD: failOld ? "1" : "0",
        FAKE_RESTART_LOG: restartLog,
        FAKE_RESTART_FAIL_STOP: failStop ? "1" : "0",
        FAKE_RESTART_FAIL_START_FIRST: failStartFirst ? "1" : "0",
        FAKE_RESTART_COUNTER: restartCounter,
        ...(options.env ?? {}),
      },
    });
  const restartAdapter = detached
    ? createRestartAdapter(config.restart, {
        platform: "linux",
        runCommand,
        killImpl: (pid, signal) => {
          detachedSignals.push({ pid, signal });
          if (signal === 0) {
            if (!hostAlive) {
              const error = new Error("no such process");
              error.code = "ESRCH";
              throw error;
            }
            return true;
          }
          if (signal === "SIGTERM") hostAlive = false;
          return true;
        },
        spawnImpl: (file, args, options) => {
          detachedStarts.push({ file, args, options });
          const child = new EventEmitter();
          child.exitCode = null;
          child.signalCode = null;
          child.unref = () => {};
          setImmediate(() => child.emit("spawn"));
          return child;
        },
        delayImpl: async () => {},
      })
    : createRestartAdapter(config.restart, { platform: "linux", runCommand });
  if (detached) writeFileSync(hostPidFile, "424242\n", { mode: 0o600 });
  const reports = [];
  const reporter = {
    async status() {
      return { state: "offered", targetVersion };
    },
    async report(state, details) {
      reports.push({ state, details });
      return { accepted: true, state };
    },
  };
  const requestPath = join(requestDir, "job-1.json");
  const request = {
    schemaVersion: 1,
    jobId: "job-1",
    targetVersion,
    fromVersion: currentVersion,
    reportToken: "job-token-secret",
    cloudBaseUrl: "https://cloud.example/_astronexus/executor",
    expiresAt: Date.now() + 600_000,
  };
  return {
    root,
    bin,
    dshHome,
    profileDir,
    dataDir,
    stateDir,
    updaterDir,
    requestDir,
    resultDir,
    dshBin,
    restartBin,
    dshLog,
    restartLog,
    hostPidFile,
    detachedSignals,
    detachedStarts,
    oldTarball,
    config,
    fetchImpl,
    fetched,
    runCommand,
    restartAdapter,
    reporter,
    reports,
    request,
    requestPath,
    targetVersion,
    key,
    manifest,
    manifestBytes,
    signature,
    newTarballBytes,
    async writeRequest(overrides = {}) {
      await writeRequestFile(requestDir, { ...request, ...overrides }, { allowInsecureHttp: true });
      return await readRequestFile(requestPath, { allowInsecureHttp: true });
    },
    readDshArgs() {
      if (!existsSync(dshLog)) return [];
      return readFileSync(dshLog, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    readRestartActions() {
      if (!existsSync(restartLog)) return [];
      return readFileSync(restartLog, "utf8").trim().split("\n").filter(Boolean);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function runHarness(harness, options = {}) {
  const request = await harness.writeRequest(options.requestOverrides ?? {});
  const outcome = await processRequest({
    config: harness.config,
    request,
    requestPath: harness.requestPath,
    fetchImpl: harness.fetchImpl,
    runCommand: harness.runCommand,
    restartAdapter: harness.restartAdapter,
    reporter: options.reporter ?? harness.reporter,
    logger: silentLogger,
  });
  return { request, outcome };
}

test("helper verifies the manifest, persists the tarball, backs up the profile, installs by fixed argv and reports restart_pending", { timeout: 20_000 }, async () => {
  const harness = createHarness({ dataDirName: "data; touch should-not-exist" });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "restart_pending");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "verified", "installing", "restart_pending"],
    );
    assert.deepEqual(harness.readRestartActions(), ["stop", "start"]);
    const dshArgs = harness.readDshArgs();
    assert.deepEqual(dshArgs[0], ["--version"]);
    assert.equal(dshArgs[1][0], "plugin");
    assert.equal(dshArgs[1][1], "--profile");
    assert.equal(dshArgs[1][2], "headless");
    assert.equal(dshArgs[1][3], "add");
    assert.equal(dshArgs[1][4], join(harness.dataDir, "releases", "0.2.0", "astronexus-client-0.2.0.tgz"));
    assert.ok(existsSync(dshArgs[1][4]), "persistent tarball must exist after install");
    assert.equal(
      sha256(readFileSync(dshArgs[1][4])),
      sha256(harness.newTarballBytes),
      "persistent tarball bytes must match the verified download",
    );
    assert.equal(harness.readDshArgs().length, 2, "no extra install invocation");
    assert.equal(existsSync(join(process.cwd(), "should-not-exist")), false, "shell metacharacters must stay literal");

    const profilePackage = JSON.parse(readFileSync(join(harness.profileDir, "package.json"), "utf8"));
    assert.equal(
      profilePackage.dependencies["@astronexus/dsh-client-agent"],
      `file:${dshArgs[1][4]}`,
    );
    const installed = JSON.parse(
      readFileSync(
        join(harness.profileDir, "node_modules", "@astronexus", "dsh-client-agent", "package.json"),
        "utf8",
      ),
    );
    assert.equal(installed.version, "0.2.0");

    const backups = readdirSync(join(harness.stateDir, "backups"));
    assert.equal(backups.length, 1);
    const backupDir = join(harness.stateDir, "backups", backups[0]);
    assert.ok(existsSync(join(backupDir, "package.json")));
    assert.ok(existsSync(join(backupDir, "pnpm-lock.yaml")));
    const backupMeta = JSON.parse(readFileSync(join(backupDir, "backup.json"), "utf8"));
    assert.equal(backupMeta.oldVersion, "0.1.6");
    assert.equal(backupMeta.oldTarballPath, harness.oldTarball);
    assert.equal(JSON.stringify(backupMeta).includes("job-token-secret"), false);

    assert.equal(existsSync(harness.requestPath), false, "processed request is removed");
    const result = JSON.parse(readFileSync(join(harness.resultDir, "job-1.json"), "utf8"));
    assert.equal(result.outcome, "restart_pending");
    assert.equal(JSON.stringify(result).includes("job-token-secret"), false);
  } finally {
    harness.cleanup();
  }
});

test("an install failure restores the old profile, reinstalls the old tarball, restarts and reports rolled_back", { timeout: 20_000 }, async () => {
  const harness = createHarness({ failNew: true });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "rolled_back");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "verified", "installing", "rolled_back"],
    );
    assert.deepEqual(harness.readRestartActions(), ["stop", "start"]);
    const dshArgs = harness.readDshArgs();
    assert.equal(dshArgs.length, 3, "version, failed new install, old reinstall");
    assert.equal(dshArgs[2][4], harness.oldTarball);
    const profilePackage = JSON.parse(readFileSync(join(harness.profileDir, "package.json"), "utf8"));
    assert.equal(
      profilePackage.dependencies["@astronexus/dsh-client-agent"],
      `file:${harness.oldTarball}`,
    );
    const installed = JSON.parse(
      readFileSync(
        join(harness.profileDir, "node_modules", "@astronexus", "dsh-client-agent", "package.json"),
        "utf8",
      ),
    );
    assert.equal(installed.version, "0.1.6");
    const result = JSON.parse(readFileSync(join(harness.resultDir, "job-1.json"), "utf8"));
    assert.equal(result.outcome, "rolled_back");
    assert.match(result.reason, /install-failed/);
    assert.equal(existsSync(harness.requestPath), false);
  } finally {
    harness.cleanup();
  }
});

test("a host start failure after install rolls back and restarts the old host", { timeout: 20_000 }, async () => {
  const harness = createHarness({ failStartFirst: true });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "rolled_back");
    assert.deepEqual(harness.readRestartActions(), ["stop", "start", "start"]);
    assert.match(harness.reports.at(-1).state, /rolled_back/);
    const dshArgs = harness.readDshArgs();
    assert.equal(dshArgs.at(-1)[4], harness.oldTarball);
    const installed = JSON.parse(
      readFileSync(
        join(harness.profileDir, "node_modules", "@astronexus", "dsh-client-agent", "package.json"),
        "utf8",
      ),
    );
    assert.equal(installed.version, "0.1.6");
  } finally {
    harness.cleanup();
  }
});

test("an already-installed target only restarts the host and reports restart_pending", { timeout: 20_000 }, async () => {
  const harness = createHarness({ targetVersion: "0.1.6", currentVersion: "0.1.6" });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "restart_pending");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "restart_pending"],
    );
    assert.deepEqual(harness.readRestartActions(), ["stop", "start"]);
    assert.equal(harness.readDshArgs().length, 0, "no reinstall when the profile is already current");
  } finally {
    harness.cleanup();
  }
});

test("a stop failure reports failed without touching the profile or installing", { timeout: 20_000 }, async () => {
  const harness = createHarness({ failStop: true });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "failed");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "verified", "installing", "failed"],
    );
    assert.deepEqual(harness.readRestartActions(), ["stop"]);
    assert.equal(harness.readDshArgs().length, 1, "only the version probe, no plugin install");
    const profilePackage = JSON.parse(readFileSync(join(harness.profileDir, "package.json"), "utf8"));
    assert.equal(
      profilePackage.dependencies["@astronexus/dsh-client-agent"],
      `file:${harness.oldTarball}`,
    );
  } finally {
    harness.cleanup();
  }
});

test("a tarball SHA-256 mismatch fails before stopping the host", { timeout: 20_000 }, async () => {
  const harness = createHarness({
    tarballBytes: Buffer.from("expected tarball bytes"),
    servedTarballBytes: Buffer.from("tampered tarball bytes"),
  });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "failed");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "failed"],
    );
    assert.deepEqual(harness.readRestartActions(), []);
    assert.equal(harness.readDshArgs().length, 1);
  } finally {
    harness.cleanup();
  }
});

test("a tarball size mismatch fails before stopping the host", { timeout: 20_000 }, async () => {
  const harness = createHarness({
    tarballBytes: Buffer.from("expected tarball bytes"),
    servedTarballBytes: Buffer.from("expected tarball bytes plus extra"),
  });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "failed");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "failed"],
    );
    assert.deepEqual(harness.readRestartActions(), []);
  } finally {
    harness.cleanup();
  }
});

test("a non-official manifest URL is rejected before the tarball is fetched", { timeout: 20_000 }, async () => {
  const harness = createHarness({
    manifestOverrides: {
      package: {
        ...makeManifest("0.2.0", Buffer.from("new tarball 0.2.0")).package,
        url: "https://evil.example/astronexus-client-0.2.0.tgz",
      },
    },
  });
  try {
    const { outcome } = await runHarness(harness);
    assert.equal(outcome.outcome, "failed");
    assert.equal(harness.fetched.some((url) => url.endsWith(".tgz")), false);
    assert.deepEqual(harness.readRestartActions(), []);
  } finally {
    harness.cleanup();
  }
});

test("a DSH-incompatible manifest and a downgrade target both fail before any host stop", { timeout: 20_000 }, async () => {
  const incompatible = createHarness({ dshVersion: "0.4.0" });
  try {
    const { outcome } = await runHarness(incompatible);
    assert.equal(outcome.outcome, "failed");
    assert.equal(incompatible.reports.at(-1).state, "failed");
    assert.deepEqual(incompatible.readRestartActions(), []);
  } finally {
    incompatible.cleanup();
  }
  const downgrade = createHarness({ targetVersion: "0.1.0" });
  try {
    const { outcome } = await runHarness(downgrade);
    assert.equal(outcome.outcome, "failed");
    assert.equal(downgrade.fetched.length, 0, "downgrade is rejected before any release fetch");
    assert.deepEqual(downgrade.readRestartActions(), []);
  } finally {
    downgrade.cleanup();
  }
});

test("helper reporting uses only the job token and never a device token", { timeout: 20_000 }, async () => {
  const harness = createHarness();
  const cloudRequests = [];
  const cloud = await startFakeCloud((request) => {
    cloudRequests.push(request);
    if (request.headers.authorization !== "Bearer job-token-secret") {
      return { status: 401, body: { ok: false, error: { message: "bad job token" } } };
    }
    if (request.url === "/update-status") {
      return { status: 200, body: { ok: true, result: { state: "offered", targetVersion: "0.2.0" } } };
    }
    if (request.url === "/update-report") {
      return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
    }
    return { status: 404, body: { ok: false, error: { message: "unknown" } } };
  });
  try {
    const reporter = createUpdateReporter({
      cloudBaseUrl: cloud.url,
      jobId: "job-1",
      reportToken: "job-token-secret",
      fetchImpl: globalThis.fetch,
      allowInsecureHttp: true,
    });
    const { outcome } = await runHarness(harness, {
      reporter,
      requestOverrides: { cloudBaseUrl: cloud.url },
    });
    assert.equal(outcome.outcome, "restart_pending");
    assert.ok(cloudRequests.length >= 3);
    assert.ok(cloudRequests.every((request) => request.headers.authorization === "Bearer job-token-secret"));
    const everything = JSON.stringify({
      cloudRequests: cloudRequests.map((request) => ({ url: request.url, body: request.body, headers: request.headers })),
      request: harness.request,
      result: JSON.parse(readFileSync(join(harness.resultDir, "job-1.json"), "utf8")),
    });
    assert.equal(everything.includes("device-token"), false);
    assert.equal(everything.includes("deviceToken"), false);
    assert.equal(JSON.stringify(cloudRequests.map((request) => request.body)).includes("job-token-secret"), false);
  } finally {
    await cloud.close();
    harness.cleanup();
  }
});

test("request files reject profile/command/URL fields and non-private permissions", { timeout: 10_000 }, async () => {
  assert.throws(
    () =>
      validateRequest({
        schemaVersion: 1,
        jobId: "job-1",
        targetVersion: "0.2.0",
        reportToken: "job-token-secret",
        cloudBaseUrl: "https://cloud.example/_astronexus/executor",
        profile: "desktop",
      }),
    (error) => error.code === "request-invalid",
  );
  const harness = createHarness();
  try {
    await harness.writeRequest();
    writeFileSync(harness.requestPath, readFileSync(harness.requestPath), { mode: 0o644 });
    chmodSync(harness.requestPath, 0o644);
    await assert.rejects(
      () => readRequestFile(harness.requestPath, { allowInsecureHttp: true }),
      (error) => error.code === "file-insecure",
    );
  } finally {
    harness.cleanup();
  }
});

test("a client-agent handoff request is readable and valid to the helper", { timeout: 10_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "astro-updater-handoff-"));
  try {
    const dir = join(root, "updater");
    mkdirSync(join(dir, "requests"), { recursive: true, mode: 0o700 });
    const bridge = createUpdaterBridge({ dir, platform: "linux", env: {}, processVersions: {} });
    await bridge.handoff(
      {
        jobId: "job-1",
        targetVersion: "0.2.0",
        reportToken: "job-token-secret",
        fromVersion: "0.1.6",
      },
      {
        cloudBaseUrl: "https://cloud.example/_astronexus/executor",
        fromVersion: "0.1.6",
      },
    );
    const request = await readRequestFile(join(dir, "requests", "job-1.json"));
    assert.equal(request.jobId, "job-1");
    assert.equal(request.targetVersion, "0.2.0");
    assert.equal(request.reportToken, "job-token-secret");
    assert.equal(request.cloudBaseUrl, "https://cloud.example/_astronexus/executor");
    assert.equal(request.fromVersion, "0.1.6");
    assert.equal(JSON.stringify(request).includes("device-token"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("helper once processes a queued request through the detached adapter and reports restart_pending", { timeout: 20_000 }, async () => {
  const harness = createHarness({ detached: true });
  try {
    await harness.writeRequest();
    const outcome = await runOnce({
      config: harness.config,
      deps: {
        restartAdapter: harness.restartAdapter,
        fetchImpl: harness.fetchImpl,
        reporter: harness.reporter,
        runCommand: harness.runCommand,
      },
      runCommand: harness.runCommand,
      logger: silentLogger,
    });
    assert.equal(outcome.results.length, 1);
    assert.equal(outcome.results[0].outcome, "restart_pending");
    assert.deepEqual(
      harness.reports.map((report) => report.state),
      ["accepted", "downloading", "verified", "installing", "restart_pending"],
    );
    assert.equal(harness.detachedStarts.length, 1);
    assert.equal(harness.detachedStarts[0].file, "/usr/local/bin/dsh");
    assert.deepEqual(harness.detachedStarts[0].args, ["--profile", "headless"]);
    assert.ok(
      harness.detachedSignals.some((entry) => entry.pid === 424242 && entry.signal === "SIGTERM"),
      "the helper must stop the host recorded in host.pid",
    );
    const health = JSON.parse(readFileSync(join(harness.updaterDir, "health.json"), "utf8"));
    assert.equal(health.mode, "manual");
    assert.equal(health.reason, "detached-on-demand");
    assert.equal(health.dshVersion, "0.3.0-rc.4");
    assert.equal(existsSync(harness.requestPath), false);
    const result = JSON.parse(readFileSync(join(harness.resultDir, "job-1.json"), "utf8"));
    assert.equal(result.outcome, "restart_pending");
  } finally {
    harness.cleanup();
  }
});
