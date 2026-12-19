import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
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
