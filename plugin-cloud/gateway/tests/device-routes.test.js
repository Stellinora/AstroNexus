import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { SqliteDeviceStore } from "@astronexus/dsh-domain/executor/device-store.ts";
import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";

const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));

function sha256(raw) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function gatewayHarness(options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "astronexus-device-routes-"));
  const dbPath = options.dbPath ?? join(dir, "memory.db");
  const specs = [];
  const disposers = [];
  let gateway;
  const ctx = {
    systemPrompt: {
      context(spec) {
        specs.push(spec);
        return () => {
          const index = specs.indexOf(spec);
          if (index >= 0) specs.splice(index, 1);
        };
      },
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    provide(name, service) {
      if (name === "astronexusGateway") gateway = service;
      return () => {};
    },
  };
  applyGateway(ctx, {
    dbPath,
    tokens: {},
    agents: options.agents ?? [
      {
        agentId: "client1",
        kind: "dsh",
        label: "主设备",
        declared: ["shell", "fs.read"],
        allow: ["shell", "fs.read"],
        online: true,
      },
      {
        agentId: "client2",
        kind: "device",
        label: "二号机",
        declared: ["notify", "shell"],
        allow: ["notify"],
      },
    ],
    leaseTtlMs: 60_000,
    pullTimeoutMs: 100,
    pollMs: 20,
    staleAfterMs: 5 * 60 * 1000,
    reapIntervalMs: 15_000,
    debug: false,
    ...(options.gatewayConfig ?? {}),
  });
  return {
    dir,
    dbPath,
    specs,
    gateway,
    spec() {
      return specs.find((item) => item.name === "astronexus-devices");
    },
    close() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // Keep closing the remaining registrations.
        }
      }
      if (options.cleanup !== false) rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("gateway roster stays empty until a route is explicitly enabled", () => {
  const h = gatewayHarness();
  const store = new SqliteDeviceStore(h.dbPath);
  try {
    const spec = h.spec();
    assert.ok(spec, "gateway should register the device roster context");
    assert.equal(spec.required, false);
    assert.equal(spec.text(), "");

    const routes = h.gateway.devices.routes();
    assert.deepEqual(
      routes.map((route) => [
        route.agentId,
        route.providerName,
        route.toolName,
        route.enabled,
        route.enablement,
        route.advertised,
      ]),
      [
        ["client1", "device", "device_delegate", false, "unconfigured", false],
        ["client2", "device-client2", "device_delegate_client2", false, "unconfigured", false],
      ],
    );

    store.setRouteOverride("client1", { enabled: true }, Date.now());
    store.setRouteOverride("client2", { enabled: true }, Date.now());
    const text = spec.text();
    // Primary keeps device_delegate; the second device's tool follows the same mapping as its
    // provider row, and only the effective (declared ∩ allow) capabilities are advertised.
    assert.match(text, /device_delegate → "主设备" \(client1\) \[online\] capabilities: shell, fs\.read/);
    assert.match(
      text,
      /device_delegate_client2 → "二号机" \(client2\) \[offline\] capabilities: notify/,
    );
    assert.equal(text.includes("agent_delegate"), false);
    // The roster tells the model how task directories are chosen, so a delegation does not
    // silently land in the wrong place on the device.
    assert.match(
      text,
      /Tasks default to the device's registered primary workspace root \(else its own default directory\); to use another directory, pass the targetRef returned by workspace_resolve as cwd\. Directory access follows the local user's permissions\./,
    );
    const enabled = h.gateway.devices.routes();
    assert.deepEqual(
      enabled.map((route) => [route.agentId, route.enabled, route.enablement, route.advertised]),
      [
        ["client1", true, "enabled", true],
        ["client2", true, "enabled", true],
      ],
    );
  } finally {
    store.close();
    h.close();
  }
});

test("an undeclared device capability list is not advertised as incapable", () => {
  const h = gatewayHarness({
    agents: [
      {
        agentId: "client1",
        kind: "dsh",
        label: "主设备",
        declared: [],
        allow: [],
        online: true,
      },
      {
        agentId: "client2",
        kind: "device",
        label: "二号机",
        declared: ["shell", "fs.read"],
        allow: ["shell"],
        online: true,
      },
    ],
  });
  const store = new SqliteDeviceStore(h.dbPath);
  try {
    store.setRouteOverride("client1", { enabled: true }, Date.now());
    store.setRouteOverride("client2", { enabled: true }, Date.now());
    const text = h.spec().text();
    assert.match(
      text,
      /device_delegate → "主设备" \(client1\) \[online\] capabilities: undeclared by device \(executes with the local user's permissions\)/,
    );
    assert.equal(text.includes("no capabilities"), false);
    // Declared and allow-listed capabilities still render as before.
    assert.match(
      text,
      /device_delegate_client2 → "二号机" \(client2\) \[online\] capabilities: shell \(provider:/,
    );
  } finally {
    store.close();
    h.close();
  }
});

test("a disabled route and a revoked device disappear from the dynamic roster", () => {
  const h = gatewayHarness();
  const store = new SqliteDeviceStore(h.dbPath);
  try {
    store.setRouteOverride("client1", { enabled: true }, Date.now());
    store.setRouteOverride("client2", { enabled: true }, Date.now());
    assert.match(h.spec().text(), /device_delegate_client2/);

    store.setRouteOverride("client2", { enabled: false }, Date.now());
    assert.equal(h.spec().text().includes("client2"), false);
    const disabled = h.gateway.devices.routes().find((route) => route.agentId === "client2");
    assert.equal(disabled?.enabled, false);
    assert.equal(disabled?.enablement, "disabled");
    assert.equal(disabled?.advertised, false);

    // Clearing the override returns to the conservative default, not to enabled.
    store.setRouteOverride("client2", { enabled: null }, Date.now());
    assert.equal(h.spec().text().includes("client2"), false);
    const unconfigured = h.gateway.devices.routes().find((route) => route.agentId === "client2");
    assert.equal(unconfigured?.enablement, "unconfigured");
    assert.equal(unconfigured?.enabled, false);
    assert.equal(unconfigured?.advertised, false);

    // Re-enable, then revoke: a revoked device must never return to the roster.
    store.setRouteOverride("client2", { enabled: true }, Date.now());
    assert.match(h.spec().text(), /device_delegate_client2/);
    store.revoke("client2", "lost", Date.now());
    assert.equal(h.spec().text().includes("client2"), false);
    const revoked = h.gateway.devices.routes().find((route) => route.agentId === "client2");
    assert.equal(revoked?.status, "revoked");
    assert.equal(revoked?.advertised, false);
  } finally {
    store.close();
    h.close();
  }
});

test("gateway roster names stay stable when the primary is revoked", () => {
  const h = gatewayHarness();
  const store = new SqliteDeviceStore(h.dbPath);
  try {
    store.setRouteOverride("client1", { enabled: true }, Date.now());
    store.setRouteOverride("client2", { enabled: true }, Date.now());
    store.revoke("client1", "retired", Date.now());
    const text = h.spec().text();
    assert.equal(text.includes("client1"), false);
    // client2 must not be silently promoted and renamed to device_delegate.
    assert.match(text, /device_delegate_client2 → "二号机" \(client2\) \[offline\]/);
    assert.equal(text.includes("device_delegate →"), false);
  } finally {
    store.close();
    h.close();
  }
});

test("local CLI renders provider/tool rows and route visibility without printing credentials", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-routes-cli-"));
  const dbPath = join(dir, "memory.db");
  const token1 = "cli-token-client1-must-not-print";
  const token2 = "cli-token-client2-must-not-print";
  const setup = new SqliteDeviceStore(dbPath);
  try {
    setup.importStaticDevices(
      {
        tokens: { [token1]: "client1", [token2]: "client2" },
        agents: [
          {
            agentId: "client1",
            kind: "dsh",
            label: "WSL 模拟设备 1",
            declared: ["shell"],
            allow: ["shell"],
          },
          {
            agentId: "client2",
            kind: "dsh",
            label: "WSL 模拟设备 2",
            declared: ["shell"],
            allow: ["shell"],
          },
        ],
      },
      1_000,
    );
  } finally {
    setup.close();
  }
  function run(args) {
    return spawnSync(process.execPath, [CLI, "--db", dbPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, DSH_HOME: join(dir, "unused-home") },
    });
  }
  try {
    const routes = run(["--json", "routes"]);
    assert.equal(routes.status, 0, routes.stderr);
    const parsed = JSON.parse(routes.stdout);
    assert.deepEqual(
      parsed.map((route) => [
        route.agentId,
        route.primary,
        route.providerName,
        route.toolName,
        route.enablement,
        route.advertised,
      ]),
      [
        ["client1", true, "device", "device_delegate", "unconfigured", false],
        ["client2", false, "device-client2", "device_delegate_client2", "unconfigured", false],
      ],
    );
    assert.equal(routes.stdout.includes(token1), false);
    assert.equal(routes.stdout.includes(token2), false);
    assert.equal(routes.stdout.includes(sha256(token1)), false);

    // No implicit provider/tool rows: only explicitly enabled routes are rendered.
    const defaultRender = run(["render"]);
    assert.equal(defaultRender.status, 0, defaultRender.stderr);
    assert.equal(defaultRender.stdout.includes("astronexus-device-provider-"), false);
    assert.match(defaultRender.stdout, /- id: tool-subagent-device\n {2}disabled: true/);

    const enableClient1 = run([
      "route",
      "client1",
      "--enable",
      "--primary",
      "--requires",
      "shell",
    ]);
    assert.equal(enableClient1.status, 0, enableClient1.stderr);
    const enableClient2 = run(["route", "client2", "--enable", "--requires", "shell"]);
    assert.equal(enableClient2.status, 0, enableClient2.stderr);
    const enabledRoutes = JSON.parse(run(["--json", "routes"]).stdout);
    assert.deepEqual(
      enabledRoutes.map((route) => [route.agentId, route.enablement, route.advertised]),
      [
        ["client1", "enabled", true],
        ["client2", "enabled", true],
      ],
    );

    const render = run([
      "render",
      "--timeout-ms",
      "300000",
      "--poll-ms",
      "200",
    ]);
    assert.equal(render.status, 0, render.stderr);
    assert.match(render.stdout, /- id: tool-subagent-device\n {2}disabled: true/);
    assert.match(render.stdout, /- id: astronexus-device-provider-client1/);
    assert.match(render.stdout, /- id: astronexus-device-provider-client2/);
    assert.match(render.stdout, /providerName: device-client2/);
    assert.match(render.stdout, /toolName: device_delegate_client2/);
    assert.match(render.stdout, /requires: \[shell\]/);
    assert.match(render.stdout, /timeoutMs: 300000/);
    assert.match(render.stdout, /pollMs: 200/);
    assert.equal(render.stdout.includes(token1), false);
    assert.equal(render.stdout.includes(token2), false);
    assert.equal(render.stdout.includes(sha256(token1)), false);

    const disabled = run(["route", "client2", "--disable"]);
    assert.equal(disabled.status, 0, disabled.stderr);
    const renderAfter = run(["render"]);
    assert.equal(renderAfter.status, 0, renderAfter.stderr);
    assert.equal(renderAfter.stdout.includes("client2"), false);
    assert.match(renderAfter.stdout, /providerName: device\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function cliRouteFixture(dir) {
  const dbPath = join(dir, "memory.db");
  const token1 = "doctor-token-client1-must-not-print";
  const token2 = "doctor-token-client2-must-not-print";
  const setup = new SqliteDeviceStore(dbPath);
  try {
    setup.importStaticDevices(
      {
        tokens: { [token1]: "client1", [token2]: "client2" },
        agents: [
          {
            agentId: "client1",
            kind: "dsh",
            label: "主设备",
            declared: ["shell"],
            allow: ["shell"],
          },
          {
            agentId: "client2",
            kind: "dsh",
            label: "二号机",
            declared: ["shell"],
            allow: ["shell"],
          },
        ],
      },
      1_000,
    );
  } finally {
    setup.close();
  }
  return { dbPath, token1, token2 };
}

test("route enable/disable maintains the managed overlay and doctor reports drift", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-routes-managed-"));
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const overlayPath = join(home, "device-routes.patch.yml");
  const { dbPath, token1, token2 } = cliRouteFixture(dir);
  const run = (args) =>
    spawnSync(process.execPath, [CLI, "--db", dbPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, DSH_HOME: home },
    });
  try {
    // Simulate the official entrypoint's first boot: an overlay exists, no route is enabled.
    const initial = run(["render"]);
    assert.equal(initial.status, 0, initial.stderr);
    writeFileSync(overlayPath, initial.stdout);

    const initialDoctor = run(["--json", "doctor"]);
    assert.equal(initialDoctor.status, 0, initialDoctor.stdout);
    const initialReport = JSON.parse(initialDoctor.stdout);
    assert.equal(initialReport.ok, true);
    assert.equal(initialReport.overlay.state, "ok");
    assert.deepEqual(initialReport.advertised, []);
    assert.equal(initialReport.devices.total, 2);
    assert.equal(initialReport.devices.active, 2);
    assert.match(initialDoctor.stdout, /without an enabled delegation route/);

    // An explicit route enable updates the overlay without any hand-edited cordis.patch.yml.
    const enabled = run(["route", "client1", "--enable", "--requires", "shell"]);
    assert.equal(enabled.status, 0, enabled.stderr);
    const enabledOverlay = readFileSync(overlayPath, "utf8");
    assert.match(enabledOverlay, /- id: astronexus-device-provider-client1/);
    assert.match(enabledOverlay, /toolName: device_delegate/);
    assert.match(enabledOverlay, /requires: \[shell\]/);
    assert.equal(enabledOverlay.includes(token1), false);
    assert.equal(enabledOverlay.includes(token2), false);

    const doctor = run(["--json", "doctor"]);
    assert.equal(doctor.status, 0, doctor.stdout);
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.overlay.state, "ok");
    assert.deepEqual(report.advertised.map((route) => route.toolName), ["device_delegate"]);
    assert.equal(doctor.stdout.includes(token1), false);
    assert.equal(doctor.stdout.includes(token2), false);

    // Disabling removes the provider row again; the model must not keep advertising the device.
    const disabled = run(["route", "client1", "--disable"]);
    assert.equal(disabled.status, 0, disabled.stderr);
    assert.equal(readFileSync(overlayPath, "utf8").includes("astronexus-device-provider-client1"), false);
    assert.equal(run(["--json", "doctor"]).status, 0);

    // A previously generated overlay that still names a disabled route is stale and fails doctor.
    writeFileSync(overlayPath, enabledOverlay);
    const stale = run(["doctor"]);
    assert.notEqual(stale.status, 0, "doctor must fail when the overlay still advertises a disabled route");
    assert.match(stale.stdout, /does not match the current route table/);
    const synced = run(["sync"]);
    assert.equal(synced.status, 0, synced.stderr);
    assert.equal(readFileSync(overlayPath, "utf8").includes("astronexus-device-provider-client1"), false);
    assert.equal(run(["--json", "doctor"]).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy manual route rows stay authoritative and doctor catches stale or conflicting overlays", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-routes-legacy-"));
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const rootPatchPath = join(home, "cordis.patch.yml");
  const overlayPath = join(home, "device-routes.patch.yml");
  const { dbPath, token1, token2 } = cliRouteFixture(dir);
  const run = (args) =>
    spawnSync(process.execPath, [CLI, "--db", dbPath, ...args], {
      encoding: "utf8",
      env: { ...process.env, DSH_HOME: home },
    });
  try {
    // Old deployments hand-applied the render output to cordis.patch.yml.
    writeFileSync(rootPatchPath, "[]\n");
    assert.equal(run(["route", "client1", "--enable"]).status, 0);
    const legacyRender = run(["render"]);
    assert.equal(legacyRender.status, 0, legacyRender.stderr);
    writeFileSync(rootPatchPath, legacyRender.stdout);

    const legacyDoctor = run(["--json", "doctor"]);
    assert.equal(legacyDoctor.status, 0, legacyDoctor.stdout);
    const legacyReport = JSON.parse(legacyDoctor.stdout);
    assert.equal(legacyReport.ok, true);
    assert.equal(legacyReport.overlay.state, "legacy-manual");
    assert.equal(legacyReport.overlay.legacyManual, true);
    assert.deepEqual(legacyReport.advertised.map((route) => route.toolName), ["device_delegate"]);
    assert.equal(existsSync(overlayPath), false, "the managed overlay must not duplicate a legacy patch");
    assert.match(legacyDoctor.stdout, /manual\/legacy route rows/);

    // `sync` refuses to create a second source of provider/tool rows.
    const sync = run(["sync"]);
    assert.notEqual(sync.status, 0, "sync must refuse while cordis.patch.yml contains legacy route rows");
    assert.match(sync.stderr, /legacy/);
    assert.equal(existsSync(overlayPath), false);

    // Disabling the route without updating the legacy patch leaves a stale advertised row.
    assert.equal(run(["route", "client1", "--disable"]).status, 0);
    const stale = run(["doctor"]);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stdout, /still contains provider row astronexus-device-provider-client1/);

    // Both overlays present at once is a hard conflict, not a silent double mount.
    writeFileSync(overlayPath, "[]\n");
    const conflict = run(["doctor"]);
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stdout, /both legacy route rows .* and managed overlay .* exist/);
    assert.equal(run(["doctor"]).stdout.includes(token1), false);
    assert.equal(run(["doctor"]).stdout.includes(token2), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway keeps an existing managed overlay in sync when a route changes in the store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-routes-gateway-overlay-"));
  const overlayPath = join(dir, "device-routes.patch.yml");
  const deploymentPatchPath = join(dir, "cordis.patch.yml");
  writeFileSync(overlayPath, "[]\n");
  const h = gatewayHarness({
    dir,
    gatewayConfig: {
      routeOverlayPath: overlayPath,
      routeDeploymentPatchPath: deploymentPatchPath,
      reapIntervalMs: 20,
    },
  });
  const store = new SqliteDeviceStore(h.dbPath);
  try {
    const waitFor = async (predicate, label) => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(`timed out waiting for ${label}`);
    };
    await waitFor(
      () => readFileSync(overlayPath, "utf8").includes("tool-subagent-device"),
      "the initial managed overlay",
    );

    store.setRouteOverride("client1", { enabled: true }, Date.now());
    await waitFor(
      () => readFileSync(overlayPath, "utf8").includes("astronexus-device-provider-client1"),
      "the enabled route provider row",
    );
    assert.match(readFileSync(overlayPath, "utf8"), /toolName: device_delegate/);

    store.setRouteOverride("client1", { enabled: false }, Date.now());
    await waitFor(
      () => !readFileSync(overlayPath, "utf8").includes("astronexus-device-provider-client1"),
      "the disabled route removal",
    );

    // A legacy hand-edited deployment patch is respected: the managed overlay is not rewritten.
    writeFileSync(deploymentPatchPath, "- id: tool-subagent-device\n  disabled: true\n");
    store.setRouteOverride("client1", { enabled: true }, Date.now());
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(readFileSync(overlayPath, "utf8").includes("astronexus-device-provider-client1"), false);
  } finally {
    store.close();
    h.close();
  }
});
