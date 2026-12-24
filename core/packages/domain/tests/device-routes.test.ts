import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SqliteDeviceStore } from "../executor/device-store.ts";
import {
  DeviceRouteError,
  BUNDLE_PRIMARY_TOOL_ROW_ID,
  deviceRouteCandidates,
  formatOnlineDeviceTools,
  planDeviceRouteRows,
  renderDeviceRouteYaml,
  resolveDeviceRoutes,
  type DeviceRouteSource,
  type DeviceRouteOverrideRecord,
} from "../executor/device-routes.ts";

function source(
  agentId: string,
  overrides: Partial<DeviceRouteSource> = {},
): DeviceRouteSource {
  return {
    agentId,
    label: `设备 ${agentId}`,
    status: "active",
    createdAt: 1,
    declared: ["shell", "fs.write"],
    allow: ["shell", "fs.write"],
    ...overrides,
  };
}

function routes(
  devices: DeviceRouteSource[],
  overrides: DeviceRouteOverrideRecord[] = [],
): ReturnType<typeof resolveDeviceRoutes> {
  return resolveDeviceRoutes(
    deviceRouteCandidates(devices, overrides, { online: () => true }),
  );
}

function override(
  agentId: string,
  fields: Partial<Omit<DeviceRouteOverrideRecord, "agentId">> = {},
): DeviceRouteOverrideRecord {
  return {
    agentId,
    providerName: null,
    toolName: null,
    requires: null,
    enabled: null,
    primary: null,
    ...fields,
  };
}

test("the primary keeps device_delegate and a newly added device gets a unique pair", () => {
  const resolved = routes([
    source("client1"),
    source("client2", { createdAt: 2 }),
    source("client-3", { createdAt: 3 }),
  ]);
  assert.deepEqual(
    resolved.map((route) => [route.agentId, route.primary, route.providerName, route.toolName]),
    [
      ["client1", true, "device", "device_delegate"],
      ["client2", false, "device-client2", "device_delegate_client2"],
      ["client-3", false, "device-client-3", "device_delegate_client_3"],
    ],
  );
  // Row ids follow the same deterministic segment as the provider/tool names.
  assert.equal(resolved[0]?.providerRowId, "astronexus-device-provider-client1");
  assert.equal(resolved[1]?.toolRowId, "tool-subagent-device-client2");
});

test("routes are unconfigured by default: no advertisement and no generated rows", () => {
  const resolved = routes([
    source("client1", { label: "WSL 模拟设备 1" }),
    source("client2", { label: "WSL 模拟设备 2" }),
  ]);
  assert.equal(resolved.length, 2);
  assert.deepEqual(
    resolved.map((route) => [route.agentId, route.enabled, route.enablement, route.advertised]),
    [
      ["client1", false, "unconfigured", false],
      ["client2", false, "unconfigured", false],
    ],
  );
  assert.equal(planDeviceRouteRows(resolved).length, 0);
  const yaml = renderDeviceRouteYaml(resolved);
  assert.equal(yaml.includes("astronexus-device-provider-"), false);
  assert.match(yaml, /No active, enabled device route/);
});

test("the current two-device hand-written deployment is expressible after explicit enables", () => {
  const resolved = routes(
    [
      source("client1", { label: "WSL 模拟设备 1" }),
      source("client2", { label: "WSL 模拟设备 2" }),
    ],
    [override("client1", { enabled: true }), override("client2", { enabled: true })],
  );
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0]?.providerName, "device");
  assert.equal(resolved[0]?.toolName, "device_delegate");
  assert.equal(resolved[1]?.providerName, "device-client2");
  assert.equal(resolved[1]?.toolName, "device_delegate_client2");
  assert.deepEqual(
    resolved.map((route) => [route.enabled, route.enablement, route.advertised]),
    [
      [true, "enabled", true],
      [true, "enabled", true],
    ],
  );
});

test("explicit overrides can pin names, requirements, and disable one route", () => {
  const resolved = routes(
    [source("client1"), source("client2", { createdAt: 2 })],
    [
      override("client1", { requires: ["shell"], enabled: true }),
      override("client2", { providerName: "device-pinned", toolName: "device_delegate_pinned" }),
    ],
  );
  assert.deepEqual(resolved[0]?.requires, ["shell"]);
  assert.equal(resolved[1]?.providerName, "device-pinned");
  assert.equal(resolved[1]?.toolName, "device_delegate_pinned");

  const disabled = routes(
    [source("client1"), source("client2", { createdAt: 2 })],
    [override("client1", { enabled: true }), override("client2", { enabled: false })],
  );
  assert.equal(disabled[0]?.enablement, "enabled");
  assert.equal(disabled[1]?.enabled, false);
  assert.equal(disabled[1]?.enablement, "disabled");
  assert.equal(disabled[1]?.advertised, false);
  assert.equal(planDeviceRouteRows(disabled).length, 2);
});

test("revoking the primary does not rename the surviving tools or advertise the revoked one", () => {
  const resolved = routes(
    [source("client1", { status: "revoked" }), source("client2", { createdAt: 2 })],
    [override("client1", { enabled: true }), override("client2", { enabled: true })],
  );
  assert.equal(resolved[0]?.primary, true);
  assert.equal(resolved[0]?.advertised, false);
  assert.equal(resolved[1]?.providerName, "device-client2");
  assert.equal(resolved[1]?.toolName, "device_delegate_client2");
  assert.equal(formatOnlineDeviceTools(resolved, ["shell"]), "device_delegate_client2 → client2 (设备 client2)");
});

test("ambiguous, reserved, or malformed names fail with a safe code", () => {
  assert.throws(
    () =>
      routes([
        source("client1"),
        source("a_b", { createdAt: 2 }),
        source("a-b", { createdAt: 3 }),
      ]),
    (error: unknown) =>
      error instanceof DeviceRouteError &&
      error.code === "duplicate-provider" &&
      !String(error.message).includes("token"),
  );
  assert.throws(
    () =>
      routes(
        [source("client1"), source("client2", { createdAt: 2 })],
        [override("client2", { toolName: "subagent" })],
      ),
    (error: unknown) => error instanceof DeviceRouteError && error.code === "reserved-tool",
  );
  assert.throws(
    () =>
      routes(
        [source("client1"), source("client2", { createdAt: 2 })],
        [override("client1", { providerName: "other" })],
      ),
    (error: unknown) => error instanceof DeviceRouteError && error.code === "primary-name-mismatch",
  );
  assert.throws(
    () =>
      routes(
        [source("client1"), source("client2", { createdAt: 2 })],
        [override("client1", { primary: true }), override("client2", { primary: true })],
      ),
    (error: unknown) => error instanceof DeviceRouteError && error.code === "multiple-primary",
  );
});

test("generated rows cover only active enabled devices and disable the bundle's primary row", () => {
  const resolved = routes(
    [
      source("client1", { status: "revoked" }),
      source("client2", { createdAt: 2 }),
      source("client3", { createdAt: 3 }),
    ],
    [
      override("client2", { enabled: true }),
      override("client3", { enabled: false }),
    ],
  );
  const rows = planDeviceRouteRows(resolved, { requires: ["shell"], timeoutMs: 300_000 });
  assert.deepEqual(
    rows.map((row) => row.id),
    [
      "astronexus-device-provider-client2",
      "tool-subagent-device-client2",
    ],
  );
  assert.deepEqual(rows[0]?.config, {
    agentId: "client2",
    providerName: "device-client2",
    label: "client2",
    requires: ["shell"],
    timeoutMs: 300_000,
    pollMs: 200,
  });
  assert.deepEqual(rows[1]?.config, {
    provider: "device-client2",
    toolName: "device_delegate_client2",
    maxDepth: "provider-managed",
    modelSelection: true,
  });

  const yaml = renderDeviceRouteYaml(resolved, {
    requires: ["shell"],
    timeoutMs: 300_000,
    pollMs: 200,
  });
  assert.match(yaml, new RegExp(`- id: ${BUNDLE_PRIMARY_TOOL_ROW_ID}\\n  disabled: true`));
  assert.match(yaml, /- id: astronexus-device-provider-client2/);
  assert.match(yaml, /- id: tool-subagent-device-client2/);
  assert.match(yaml, /providerName: device-client2/);
  assert.match(yaml, /toolName: device_delegate_client2/);
  assert.match(yaml, /modelSelection: true/);
  assert.match(yaml, /requires: \[shell\]/);
  assert.match(yaml, /timeoutMs: 300000/);
  assert.equal(yaml.includes("client3"), false);
  assert.equal(yaml.includes("client1"), false);
});

test("route overrides patch, clear, and keep exactly one explicit primary", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-route-store-"));
  const store = new SqliteDeviceStore(join(dir, "memory.db"));
  try {
    store.importStaticDevices(
      {
        agents: [
          { agentId: "client1", kind: "device" },
          { agentId: "client2", kind: "device" },
        ],
      },
      1_000,
    );
    assert.deepEqual(store.listRouteOverrides(), []);

    store.setRouteOverride("client2", { enabled: false }, 2_000);
    const patched = store.setRouteOverride("client2", { toolName: "device_delegate_x" }, 2_001);
    assert.equal(patched.enabled, false);
    assert.equal(patched.toolName, "device_delegate_x");
    assert.equal(patched.primary, null);

    store.setRouteOverride("client1", { primary: true }, 2_002);
    assert.equal(store.getRouteOverride("client1")?.primary, true);
    store.setRouteOverride("client2", { primary: true }, 2_003);
    assert.equal(store.getRouteOverride("client1")?.primary, null);
    assert.equal(store.getRouteOverride("client2")?.primary, true);

    // null clears an individual override field; a patch with omitted fields keeps the rest.
    const clearedField = store.setRouteOverride("client2", { toolName: null }, 2_004);
    assert.equal(clearedField.toolName, null);
    assert.equal(clearedField.enabled, false);

    store.clearRouteOverride("client2");
    assert.equal(store.getRouteOverride("client2"), undefined);
    assert.equal(store.listRouteOverrides().length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
