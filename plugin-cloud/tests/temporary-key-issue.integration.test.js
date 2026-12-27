import assert from "node:assert/strict";
import { test } from "node:test";

import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";

import { apply as applyTemporaryKey } from "../temporary-key/lib/index.js";

const ENV_NAME = "ASTRONEXUS_TEMPORARY_KEY_TEST_ENV";
const providerConfig = {
  providers: {
    "opencode-go": {
      apiKeyEnv: ENV_NAME,
      models: [{ id: "deepseek-v4.1-flash" }],
    },
  },
};

/**
 * Minimal host with the Cordis event semantics the plugins rely on.
 *
 * In Cordis every plugin context inherits the same root `events` service, and that service owns
 * one `_hooks` table (`@deepseek-ai/cordis` `EventsService._resolve`/`register`). `ctx.on` adds
 * a listener to that shared table and `ctx.emit` dispatches to every listener registered there,
 * regardless of which plugin context registered it. This harness keeps that one shared table
 * while giving each plugin its own context object, so a passing test proves the two real
 * plugins exchange the request rather than that one plugin calls another's private function.
 */
function createHost() {
  const listeners = new Map();
  const services = new Map();
  const disposers = [];

  const createContext = () => ({
    on(name, listener) {
      const hooks = listeners.get(name) ?? new Set();
      hooks.add(listener);
      listeners.set(name, hooks);
      return () => hooks.delete(listener);
    },
    emit(name, ...args) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(...args);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    provide(name, value) {
      services.set(name, value);
      return () => {
        if (services.get(name) === value) services.delete(name);
      };
    },
    get(name) {
      return services.get(name);
    },
  });

  return {
    createContext,
    services,
    dispose() {
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // keep closing the remaining effects
        }
      }
    },
  };
}

test("temporary-key issue-request reaches the gateway across two plugin contexts and issues one key", () => {
  const previous = process.env[ENV_NAME];
  delete process.env[ENV_NAME];
  const host = createHost();
  try {
    const gatewayContext = host.createContext();
    applyGateway(gatewayContext, {
      dbPath: ":memory:",
      now: () => 1_700_000_000_000,
      temporaryApiKey: providerConfig,
    });
    const gateway = host.services.get("astronexusGateway");
    assert.ok(gateway, "gateway service is provided");

    // A separate plugin context: the temporary-key plugin's emit must reach the gateway's on listener.
    const temporaryKeyContext = host.createContext();
    assert.notEqual(temporaryKeyContext, gatewayContext);
    applyTemporaryKey(temporaryKeyContext, { temporaryApiKey: providerConfig });

    // The host broadcasts the session event that starts the conversation.
    host.createContext().emit(
      "session/event",
      { id: "session-1" },
      {
        type: "request/header",
        data: {
          reason: "initial",
          header: { config: { provider: "opencode-go", model: "deepseek-v4.1-flash" } },
        },
      },
    );

    const keys = gateway.temporaryKeys.listKeys("session-1");
    assert.equal(keys.length, 1);
    assert.equal(keys[0].conversationId, "session-1");
    assert.equal(keys[0].provider, "opencode-go");
    assert.equal(keys[0].model, "deepseek-v4.1-flash");
    assert.equal(gateway.temporaryKeys.listAudit("session-1")[0].event, "issue");
  } finally {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    host.dispose();
  }
});
