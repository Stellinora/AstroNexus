import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { loadConfig, validateConfig } from "../updater/lib/config.js";
import {
  buildHealth,
  readHealthFile,
  writeHealthFile,
} from "../updater/lib/health.js";
import {
  assertSafeExecutable,
  runCommand,
  validateProfileName,
} from "../updater/lib/process.js";
import { createUpdateReporter } from "../updater/lib/report.js";
import { createRestartAdapter, validateUnitName } from "../updater/lib/restart.js";
import {
  renderServiceTemplate,
  serviceTemplateVariables,
  writeServiceUnit,
} from "../updater/lib/service.js";
import { delay, startFakeCloud } from "./helpers.js";

test("helper sources never import or reference the device credential store", () => {
  const files = [
    ...readdirSync(new URL("../updater/lib/", import.meta.url)).map((name) => new URL(`../updater/lib/${name}`, import.meta.url)),
    new URL("../updater/bin/astronexus-updater.mjs", import.meta.url),
  ].filter((url) => url.pathname.endsWith(".js") || url.pathname.endsWith(".mjs"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes("device-credentials"), false, `${file.pathname} must not import device credentials`);
    assert.equal(
      text.includes("astronexus-client-agent/device"),
      false,
      `${file.pathname} must not reference the device credential key`,
    );
  }
});

const ECHO = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(process.env.FAKE_ECHO_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
`;

function writeExecutable(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function withTempRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), "astro-updater-runtime-"));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => rmSync(root, { recursive: true, force: true }));
}

test("runCommand uses fixed argv without a shell and rejects .cmd shims and relative executables", { timeout: 10_000 }, async () => {
  await withTempRoot(async (root) => {
    const script = join(root, "echo.mjs");
    writeExecutable(script, ECHO);
    const log = join(root, "args.log");
    const marker = join(root, "pwned");
    const args = [`hello; touch ${marker}`, `$(touch ${marker})`, "backtick `touch " + marker + "`"];
    await runCommand({
      file: script,
      args,
      env: { FAKE_ECHO_LOG: log },
    });
    const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(lines, [args]);
    assert.equal(statSyncSafe(marker), false, "shell metacharacters must not execute");
    assert.throws(() => assertSafeExecutable("fake.cmd"), (error) => error.code === "executable-invalid");
    assert.throws(() => assertSafeExecutable("relative/dsh"), (error) => error.code === "executable-invalid");
    assert.equal(assertSafeExecutable(script), script);
    assert.throws(() => validateProfileName("desktop"), (error) => error.code === "profile-desktop");
    assert.equal(validateProfileName("headless"), "headless");
  });
});

function statSyncSafe(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

test("systemd-user restart adapter runs fixed systemctl argv and unsupported platforms fail closed", { timeout: 10_000 }, async () => {
  await withTempRoot(async (root) => {
    const script = join(root, "fake-systemctl");
    writeExecutable(script, ECHO);
    const log = join(root, "systemctl.log");
    const run = (options) =>
      runCommand({ ...options, env: { ...process.env, FAKE_ECHO_LOG: log, ...(options.env ?? {}) } });
    const adapter = createRestartAdapter(
      {
        adapter: "systemd-user",
        unit: "astronexus-dsh-headless.service",
        systemctlBin: script,
      },
      { platform: "linux", runCommand: run },
    );
    await adapter.stop();
    await adapter.start();
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls, [
      ["--user", "stop", "astronexus-dsh-headless.service"],
      ["--user", "start", "astronexus-dsh-headless.service"],
    ]);
    assert.throws(() => validateUnitName("bad unit"), (error) => error.code === "unit-invalid");
    const windows = createRestartAdapter(
      { adapter: "systemd-user", unit: "astronexus-dsh-headless.service" },
      { platform: "win32" },
    );
    assert.equal(windows.kind, "unsupported");
    await assert.rejects(() => windows.stop(), (error) => error.code === "restart-unsupported");
  });
});

test("detached restart adapter stops the host by pid and starts a detached replacement", { timeout: 10_000 }, async () => {
  await withTempRoot(async (root) => {
    const hostPidFile = join(root, "host.pid");
    writeFileSync(hostPidFile, "424242\n", { mode: 0o600 });
    const signals = [];
    let alive = true;
    const killImpl = (pid, signal) => {
      assert.equal(pid, 424242);
      if (signal === 0) {
        if (!alive) {
          const error = new Error("no such process");
          error.code = "ESRCH";
          throw error;
        }
        return true;
      }
      signals.push(signal);
      if (signal === "SIGTERM") alive = false;
      return true;
    };
    let spawned;
    const spawnImpl = (file, args, options) => {
      spawned = { file, args, options, unref: false };
      const child = new EventEmitter();
      child.exitCode = null;
      child.signalCode = null;
      child.unref = () => {
        spawned.unref = true;
      };
      setImmediate(() => child.emit("spawn"));
      return child;
    };
    const adapter = createRestartAdapter(
      {
        adapter: "detached",
        startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
        hostPidFile,
      },
      {
        platform: "linux",
        killImpl,
        spawnImpl,
        delayImpl: async () => {},
      },
    );
    assert.equal(adapter.kind, "detached");
    await adapter.stop();
    assert.deepEqual(signals, ["SIGTERM"]);
    await adapter.start();
    assert.equal(spawned.file, "/usr/local/bin/dsh");
    assert.deepEqual(spawned.args, ["--profile", "headless"]);
    assert.equal(spawned.options.detached, true);
    assert.equal(spawned.options.shell, false);
    assert.equal(spawned.unref, true);
  });
});

test("detached restart adapter fails closed on missing/insecure host.pid and failed starts", { timeout: 10_000 }, async () => {
  await withTempRoot(async (root) => {
    const hostPidFile = join(root, "host.pid");
    const makeAdapter = (options = {}) =>
      createRestartAdapter(
        {
          adapter: "detached",
          startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
          hostPidFile,
        },
        {
          platform: "linux",
          delayImpl: async () => {},
          ...options,
        },
      );
    await assert.rejects(
      () => makeAdapter().stop(),
      (error) => error.code === "restart-host-pid-missing",
    );
    writeFileSync(hostPidFile, "424242\n", { mode: 0o644 });
    if (process.platform !== "win32") {
      chmodSync(hostPidFile, 0o644);
      await assert.rejects(
        () => makeAdapter().stop(),
        (error) => error.code === "restart-host-pid-insecure",
      );
    }
    const spawnError = makeAdapter({
      spawnImpl: () => {
        const child = new EventEmitter();
        setImmediate(() => child.emit("error", new Error("spawn failed")));
        return child;
      },
    });
    await assert.rejects(
      () => spawnError.start(),
      (error) => error.code === "restart-start-failed",
    );
    const earlyExit = makeAdapter({
      spawnImpl: () => {
        const child = new EventEmitter();
        child.exitCode = 1;
        child.signalCode = null;
        child.unref = () => {};
        setImmediate(() => child.emit("spawn"));
        return child;
      },
    });
    await assert.rejects(
      () => earlyExit.start(),
      (error) => error.code === "restart-start-failed",
    );
  });
});

test("service template rendering resolves local paths and writes the unit without running systemctl", { timeout: 10_000 }, async () => {
  await withTempRoot(async (root) => {
    const template = readFileSync(
      new URL("../updater/service/astronexus-updater.service.in", import.meta.url),
      "utf8",
    );
    const variables = serviceTemplateVariables({
      nodeBin: "/usr/bin/node",
      helperEntry: "/opt/astronexus/updater/bin/astronexus-updater.mjs",
      configPath: "/home/user/.config/astronexus-updater/config.json",
      stateDir: "/home/user/.dsh/astronexus-updater",
    });
    const rendered = renderServiceTemplate(template, variables, "test-template");
    assert.match(rendered, /ExecStart=\/usr\/bin\/node \/opt\/astronexus\/updater\/bin\/astronexus-updater\.mjs run --config/);
    assert.equal(/@[A-Z][A-Z0-9_]*@/.test(rendered), false);
    assert.throws(
      () => renderServiceTemplate(template, {}, "test-template"),
      (error) => error.code === "service-template-invalid",
    );
    assert.throws(
      () => serviceTemplateVariables({ nodeBin: "node", helperEntry: "/a", configPath: "/b", stateDir: "/c" }),
      (error) => error.code === "service-template-invalid",
    );
    const outputDir = join(root, "systemd");
    const target = await writeServiceUnit({
      templatePath: new URL("../updater/service/astronexus-updater.service.in", import.meta.url),
      outputDir,
      unitName: "astronexus-updater.service",
      variables,
    });
    assert.equal(target, join(outputDir, "astronexus-updater.service"));
    assert.match(readFileSync(target, "utf8"), /ExecStart=/);
    if (process.platform !== "win32") assert.equal(statSync(target).mode & 0o777, 0o644);
  });
});

test("health reports auto only on Linux with a detected DSH version, and stale health downgrades to manual", { timeout: 10_000 }, async () => {
  const trustedKeys = new Map([["k", {}]]);
  const auto = buildHealth({
    platform: "linux",
    dshVersion: "0.3.0-rc.4",
    restart: { adapter: "systemd-user" },
    trustedKeys,
    now: 1000,
  });
  assert.equal(auto.mode, "auto");
  assert.equal(auto.reason, "ok");
  assert.equal(
    buildHealth({ platform: "win32", dshVersion: "0.3.0-rc.4", restart: { adapter: "systemd-user" }, trustedKeys, now: 1000 }).mode,
    "manual",
  );
  assert.equal(
    buildHealth({ platform: "linux", dshVersion: null, restart: { adapter: "systemd-user" }, trustedKeys, now: 1000 }).reason,
    "dsh-version-unavailable",
  );
  assert.equal(
    buildHealth({ platform: "linux", dshVersion: "0.3.0", restart: { adapter: "systemd-user" }, trustedKeys, manualOnly: true, now: 1000 }).reason,
    "manual-only-configured",
  );
  assert.equal(
    buildHealth({ platform: "linux", dshVersion: "0.3.0-rc.4", restart: { adapter: "detached" }, trustedKeys, now: 1000 }).reason,
    "detached-on-demand",
  );
  await withTempRoot(async (root) => {
    const dir = join(root, "updater");
    mkdirSync(dir, { mode: 0o700 });
    const path = join(dir, "health.json");
    await writeHealthFile(path, auto);
    const fresh = await readHealthFile(path, { now: 2000, maxAgeMs: 60_000 });
    assert.equal(fresh.fresh, true);
    assert.equal(fresh.mode, "auto");
    assert.equal(fresh.dshVersion, "0.3.0-rc.4");
    const stale = await readHealthFile(path, { now: 100_000, maxAgeMs: 60_000 });
    assert.equal(stale.fresh, false);
    assert.equal(stale.mode, "manual");
    assert.equal(stale.reason, "helper-stale");
    assert.equal(JSON.stringify(auto).includes("token"), false);
  });
});

test("config rejects desktop profiles, relative paths, batch shims, wrong platforms and missing keys", { timeout: 10_000 }, async () => {
  const base = {
    schemaVersion: 1,
    requestDir: "/tmp/updater/requests",
    resultDir: "/tmp/updater/results",
    dataDir: "/tmp/updater/data",
    stateDir: "/tmp/updater/state",
    dshHome: "/tmp/dsh",
    profile: "headless",
    dshBin: "/usr/local/bin/dsh",
    restart: { adapter: "systemd-user", unit: "astronexus-dsh-headless.service" },
    trustedKeys: [{ keyId: "test-1", algorithm: "ed25519", publicKey: Buffer.alloc(32, 1).toString("base64") }],
  };
  assert.doesNotThrow(() => validateConfig(base, { platform: "linux" }));
  const detached = validateConfig(
    {
      ...base,
      restart: {
        adapter: "detached",
        startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
      },
    },
    { platform: "linux" },
  );
  assert.equal(detached.restart.adapter, "detached");
  assert.equal(detached.restart.hostPidFile, join(dirname(base.requestDir), "host.pid"));
  const explicitPid = validateConfig(
    {
      ...base,
      restart: {
        adapter: "detached",
        startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
        hostPidFile: "/run/user/1000/astronexus-host.pid",
      },
    },
    { platform: "linux" },
  );
  assert.equal(explicitPid.restart.hostPidFile, "/run/user/1000/astronexus-host.pid");
  assert.throws(
    () => validateConfig(
      {
        ...base,
        restart: {
          adapter: "detached",
          startArgv: ["/usr/local/bin/dsh", "--profile", "headless"],
          hostPidFile: "relative/host.pid",
        },
      },
      { platform: "linux" },
    ),
    (error) => error.code === "config-invalid",
  );
  assert.throws(
    () => validateConfig({ ...base, restart: { adapter: "detached" } }, { platform: "linux" }),
    (error) => error.code === "config-invalid",
  );
  assert.throws(
    () => validateConfig(
      { ...base, restart: { adapter: "detached", startArgv: ["/usr/local/bin/dsh"] } },
      { platform: "win32" },
    ),
    (error) => error.code === "config-invalid",
  );
  assert.throws(() => validateConfig({ ...base, profile: "desktop" }, { platform: "linux" }), (error) => error.code === "profile-desktop");
  assert.throws(() => validateConfig({ ...base, requestDir: "relative" }, { platform: "linux" }), (error) => error.code === "config-invalid");
  assert.throws(() => validateConfig({ ...base, dshBin: "/usr/local/bin/dsh.cmd" }, { platform: "linux" }), (error) => error.code === "executable-invalid");
  assert.throws(() => validateConfig({ ...base, restart: { adapter: "systemd-user", unit: "x.service" } }, { platform: "win32" }), (error) => error.code === "config-invalid");
  assert.throws(() => validateConfig({ ...base, trustedKeys: undefined }, { platform: "linux" }), (error) => error.code === "config-invalid");
  await withTempRoot(async (root) => {
    const key = Buffer.alloc(32, 2).toString("base64");
    const keysPath = join(root, "keys.json");
    writeFileSync(keysPath, JSON.stringify({ schemaVersion: 1, keys: [{ keyId: "test-1", algorithm: "ed25519", publicKey: key }] }));
    const configPath = join(root, "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        ...base,
        requestDir: join(root, "requests"),
        resultDir: join(root, "results"),
        dataDir: join(root, "data"),
        stateDir: join(root, "state"),
        dshHome: join(root, "dsh"),
        trustedKeys: undefined,
        trustedKeysFile: keysPath,
      }),
      { mode: 0o600 },
    );
    const loaded = await loadConfig(configPath, { platform: "linux" });
    assert.equal(loaded.trustedKeys.size, 1);
    assert.equal(loaded.trustedKeys.has("test-1"), true);
  });
});

test("update reporter retries transient failures and never leaks the job token in errors", { timeout: 10_000 }, async () => {
  let attempts = 0;
  const cloud = await startFakeCloud((request) => {
    attempts += 1;
    assert.equal(request.headers.authorization, "Bearer job-token-secret");
    if (attempts < 3) return { status: 500, body: { ok: false, error: { message: "temporary" } } };
    return { status: 200, body: { ok: true, result: { accepted: true, state: request.body.state } } };
  });
  try {
    const reporter = createUpdateReporter({
      cloudBaseUrl: cloud.url,
      jobId: "job-1",
      reportToken: "job-token-secret",
      fetchImpl: globalThis.fetch,
      allowInsecureHttp: true,
      retries: 2,
      retryDelayMs: 1,
    });
    const result = await reporter.report("downloading");
    assert.equal(result.accepted, true);
    assert.equal(attempts, 3);
    const failing = createUpdateReporter({
      cloudBaseUrl: cloud.url,
      jobId: "job-1",
      reportToken: "job-token-secret",
      fetchImpl: async () => {
        throw new Error("network down");
      },
      allowInsecureHttp: true,
      retries: 0,
      retryDelayMs: 1,
    });
    await assert.rejects(
      () => failing.report("failed"),
      (error) => error.message.includes("job-token-secret") === false,
    );
  } finally {
    await cloud.close();
  }
});
