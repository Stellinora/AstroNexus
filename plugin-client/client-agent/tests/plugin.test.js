import assert from "node:assert/strict";
import { test } from "node:test";

import { apply, registerStatusRoute } from "../lib/plugin.js";
import { STATUS_ROUTE } from "../lib/constants.js";

function makeConfig(overrides = {}) {
  const state = {
    cloudBaseUrl: "",
    pairingCode: "",
    allowedRoots: [],
    workingDirectory: "",
    agentPreset: "",
    declaredCapabilities: [],
    approvalPolicy: "never",
    ...overrides,
  };
  const config = {};
  for (const key of Object.keys(state)) config[key] = { get: () => state[key] };
  return { config, state };
}

function makeLogger() {
  const messages = [];
  const push = () => (...args) => messages.push(String(args[args.length - 1] ?? ""));
  return { messages, info: push(), warn: push(), error: push(), debug: push() };
}

test("status route is an exact GET route that exposes only runtime status", async () => {
  const routes = [];
  const ctx = {
    inject(names, callback) {
      assert.deepEqual(names, ["connection"]);
      callback({
        effect(fn) {
          return fn();
        },
        connection: {
          fetch: {
            register(route) {
              routes.push(route);
              return async () => {};
            },
          },
        },
      });
    },
  };
  const snapshot = {
    version: "0.1.0-beta.1",
    state: "connected",
    connected: true,
    configured: true,
    pairingCodePresent: false,
    paired: true,
    agentId: "agent-1",
    deviceLabel: "Test device",
    cloudBaseUrl: "https://cloud.example/_astronexus/executor",
    configError: null,
    lastError: null,
    lastErrorAt: null,
    lastHelloAt: 1,
    updatedAt: 2,
  };
  registerStatusRoute(ctx, { getStatus: () => snapshot });

  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, STATUS_ROUTE);
  assert.deepEqual(routes[0].methods, ["GET"]);
  assert.equal(routes[0].requestBody, "buffered");
  const response = await routes[0].fetch(
    new Request("http://example.test/api/astronexus-client-agent/status"),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), snapshot);
});

test("apply starts the runtime and wires config, settings and status effects", { timeout: 5000 }, async () => {
  const { config } = makeConfig();
  const disposers = [];
  const listeners = [];
  const injected = [];
  const routes = [];
  const configured = [];
  const logger = makeLogger();
  const fiber = { entry: { id: "astronexus-client-agent" } };

  const ctx = {
    logger,
    fiber,
    effect(fn) {
      const disposer = fn();
      disposers.push(disposer);
      return disposer;
    },
    on(event, listener) {
      listeners.push({ event, listener });
      return () => {};
    },
    inject(names, callback) {
      injected.push(names);
      if (names.includes("settings")) {
        callback({
          effect(fn) {
            return fn();
          },
          settings: {
            configure(options, owner) {
              configured.push({ options, owner });
              return () => {};
            },
          },
        });
        return;
      }
      if (names.includes("connection")) {
        callback({
          effect(fn) {
            return fn();
          },
          connection: {
            fetch: {
              register(route) {
                routes.push(route);
                return async () => {};
              },
            },
          },
        });
      }
    },
  };

  apply(ctx, config);

  assert.equal(configured.length, 1);
  assert.deepEqual(configured[0].options, { auto: false });
  assert.equal(configured[0].owner, fiber);
  assert.ok(listeners.some((entry) => entry.event === "loader/volatile-update"));
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, STATUS_ROUTE);

  const before = await (
    await routes[0].fetch(new Request("http://example.test/api/astronexus-client-agent/status"))
  ).json();
  assert.equal(before.state, "unconfigured");
  assert.equal(before.configured, false);
  assert.equal(before.pairingCodePresent, false);
  assert.equal(before.paired, false);
  assert.equal(before.agentId, null);
  assert.ok(!JSON.stringify(before).includes("token"));

  assert.equal(typeof disposers[0], "function");
  await disposers[0]();

  const after = await (
    await routes[0].fetch(new Request("http://example.test/api/astronexus-client-agent/status"))
  ).json();
  assert.equal(after.state, "stopped");
});
