import assert from "node:assert/strict";
import { test } from "node:test";

import { ClientGatewayConfigError, loadConfig } from "../lib/config.js";

function base(overrides = {}) {
  return {
    bind: { host: "127.0.0.1", port: 3090 },
    upstream: { host: "127.0.0.1", port: 3080, launchToken: "launch-token" },
    ownerAuth: { secret: "owner-secret-0123456789", allowLaunchToken: true },
    token: { signingSecret: "token-signing-secret-0123456789abcdef" },
    allowedHosts: ["client.example"],
    allowedOrigins: ["https://client.example"],
    rpcAllowlist: ["session/list"],
    ownerRouteAllowlist: ["sessions/export"],
    audit: { path: "/tmp/client-gateway-test-audit.jsonl" },
    ...overrides,
  };
}

test("loadConfig resolves a complete row and preserves the allowlists", () => {
  const config = loadConfig(base(), {});
  assert.equal(config.bind.host, "127.0.0.1");
  assert.equal(config.bind.port, 3090);
  assert.equal(config.upstream.authority, "127.0.0.1:3080");
  assert.deepEqual(config.allowedHosts, ["client.example"]);
  assert.deepEqual(config.allowedOrigins, ["https://client.example"]);
  assert.deepEqual(config.rpcAllowlist, ["session/list"]);
  assert.deepEqual(config.ownerRouteAllowlist, ["sessions/export"]);
  assert.equal(config.state.path.endsWith("client-gateway-state.json"), true);
});

test("loadConfig fails closed when required allowlists or credentials are missing", () => {
  assert.throws(() => loadConfig(base({ allowedHosts: [] }), {}), ClientGatewayConfigError);
  assert.throws(() => loadConfig(base({ rpcAllowlist: [] }), {}), ClientGatewayConfigError);
  assert.throws(() => loadConfig(base({ ownerRouteAllowlist: [] }), {}), ClientGatewayConfigError);
  assert.throws(() => loadConfig(base({ ownerAuth: {} }), {}), ClientGatewayConfigError);
  assert.throws(() => loadConfig(base({ token: {} }), {}), ClientGatewayConfigError);
  assert.throws(() => loadConfig(base({ upstream: { port: 3080 } }), {}), ClientGatewayConfigError);
});

test("loadConfig rejects an unbounded allowlist and malformed origins", () => {
  assert.throws(() => loadConfig(base({ rpcAllowlist: ["*"] }), {}), /unbounded/);
  assert.throws(() => loadConfig(base({ ownerRouteAllowlist: ["*"] }), {}), /unbounded/);
  assert.throws(() => loadConfig(base({ allowedOrigins: ["*"] }), {}), /explicit/);
  assert.throws(() => loadConfig(base({ allowedOrigins: ["https://client.example/path"] }), {}), /origin/);
  assert.throws(() => loadConfig(base({ allowedOrigins: ["null"] }), {}), /explicit/);
  assert.throws(() => loadConfig(base({ allowedHosts: ["https://client.example"] }), {}), /bare host/);
});

test("loadConfig requires strong token signing material", () => {
  assert.throws(
    () => loadConfig(base({ token: { signingSecret: "short" } }), {}),
    /at least 32 bytes/,
  );
  const config = loadConfig(
    base({ token: { signingSecretEnv: "GATEWAY_TOKEN_SECRET" } }),
    { GATEWAY_TOKEN_SECRET: "x".repeat(40) },
  );
  assert.equal(config.token.signingSecret, "x".repeat(40));
});

test("loadConfig resolves owner and upstream secrets from named environment variables", () => {
  const config = loadConfig(
    base({
      ownerAuth: { secretEnv: "GATEWAY_OWNER_SECRET" },
      upstream: { host: "127.0.0.1", port: 3080, launchTokenEnv: "GATEWAY_LAUNCH_TOKEN" },
    }),
    {
      GATEWAY_OWNER_SECRET: "owner-secret-from-env-123",
      GATEWAY_LAUNCH_TOKEN: "launch-from-env",
    },
  );
  assert.equal(config.ownerAuth.secret, "owner-secret-from-env-123");
  assert.equal(config.upstream.launchToken, "launch-from-env");
  assert.equal(config.ownerAuth.allowLaunchToken, false);
});

test("loadConfig resolves push TTL, limit and FCM file configuration from env", () => {
  const config = loadConfig(base(), {
    CLIENT_GATEWAY_PUSH_TTL_SECONDS: "120",
    CLIENT_GATEWAY_PUSH_MAX_SUBSCRIPTIONS_PER_SESSION: "3",
    CLIENT_GATEWAY_FCM_CREDENTIALS_FILE: "/run/secrets/fcm-service-account.json",
    CLIENT_GATEWAY_FCM_PROJECT_ID: "astronexus-firebase",
  });
  assert.equal(config.push.ttlSeconds, 120);
  assert.equal(config.push.maxSubscriptionsPerSession, 3);
  assert.equal(config.push.fcm.credentialsFile, "/run/secrets/fcm-service-account.json");
  assert.equal(config.push.fcm.projectId, "astronexus-firebase");
  const defaults = loadConfig(base(), {});
  assert.equal(defaults.push.ttlSeconds, 30 * 24 * 60 * 60);
  assert.equal(defaults.push.maxSubscriptionsPerSession, 8);
  assert.equal(defaults.push.fcm.credentialsFile, undefined);
  assert.equal(defaults.push.fcm.projectId, undefined);
  assert.throws(() => loadConfig(base({ push: { ttlSeconds: 0 } }), {}), ClientGatewayConfigError);
  assert.throws(
    () => loadConfig(base({ push: { maxSubscriptionsPerSession: 0 } }), {}),
    ClientGatewayConfigError,
  );
});

test("loadConfig resolves the UnifiedPush host allowlist from config or env and defaults closed", () => {
  const configured = loadConfig(
    base({
      push: {
        unifiedpush: { allowedHosts: ["ntfy.example", "push.example:8443"] },
      },
    }),
    {},
  );
  assert.deepEqual(configured.push.unifiedpush.allowedHosts, ["ntfy.example", "push.example:8443"]);

  const fromEnv = loadConfig(base(), {
    CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS: "ntfy.example, push.example:8443",
  });
  assert.deepEqual(fromEnv.push.unifiedpush.allowedHosts, ["ntfy.example", "push.example:8443"]);

  const defaults = loadConfig(base(), {});
  assert.deepEqual(defaults.push.unifiedpush.allowedHosts, []);
  assert.throws(
    () => loadConfig(base({ push: { unifiedpush: { allowedHosts: ["https://ntfy.example"] } } }), {}),
    ClientGatewayConfigError,
  );
  assert.throws(
    () => loadConfig(base({ push: { unifiedpush: { allowedHosts: ["ntfy.example/path"] } } }), {}),
    ClientGatewayConfigError,
  );
});

test("loadConfig keeps the push observer off by default and validates its timings", () => {
  const defaults = loadConfig(base(), {});
  assert.deepEqual(defaults.push.observer, {
    enabled: false,
    updatePollMs: 30_000,
    sessionRefreshMs: 15_000,
    reconnectBaseMs: 1_000,
    reconnectMaxMs: 60_000,
    maxPermissionStreams: 64,
  });
  const configured = loadConfig(
    base({
      push: {
        observer: {
          enabled: true,
          updatePollMs: 500,
          sessionRefreshMs: 1_000,
          reconnectBaseMs: 50,
          reconnectMaxMs: 100,
          maxPermissionStreams: 4,
        },
      },
    }),
    {},
  );
  assert.equal(configured.push.observer.enabled, true);
  assert.equal(configured.push.observer.updatePollMs, 500);
  assert.equal(configured.push.observer.sessionRefreshMs, 1_000);
  assert.equal(configured.push.observer.reconnectBaseMs, 50);
  assert.equal(configured.push.observer.reconnectMaxMs, 100);
  assert.equal(configured.push.observer.maxPermissionStreams, 4);
  assert.throws(
    () => loadConfig(base({ push: { observer: { enabled: "yes" } } }), {}),
    ClientGatewayConfigError,
  );
  assert.throws(
    () =>
      loadConfig(
        base({ push: { observer: { reconnectBaseMs: 100, reconnectMaxMs: 50 } } }),
        {},
      ),
    /must not be less/,
  );
  assert.throws(
    () => loadConfig(base({ push: { observer: { maxPermissionStreams: 0 } } }), {}),
    ClientGatewayConfigError,
  );
  assert.throws(
    () => loadConfig(base({ push: { observer: { updatePollMs: 1 } } }), {}),
    ClientGatewayConfigError,
  );
});

test("loadConfig allows a native-only deployment with no browser origins", () => {
  const config = loadConfig(base({ allowedOrigins: [] }), {});
  assert.deepEqual(config.allowedOrigins, []);
});

test("loadConfig preserves bracketed IPv6 host allowlist entries", () => {
  const config = loadConfig(base({ allowedHosts: ["[::1]:3090", "[2001:db8::1]"] }), {});
  assert.deepEqual(config.allowedHosts, ["[::1]:3090", "[2001:db8::1]"]);
});

test("loadConfig rejects SameSite=None without Secure cookies", () => {
  assert.throws(
    () => loadConfig(base({ cookies: { secure: false, sameSite: "None" } }), {}),
    /requires cookies.secure/,
  );
  const config = loadConfig(base({ cookies: { secure: true, sameSite: "None" } }), {});
  assert.equal(config.cookies.sameSite, "None");
  assert.equal(config.cookies.secure, true);
});

test("loadConfig validates pairing lifetime and the optional QR gateway origin", () => {
  const config = loadConfig(
    base({ pairing: { ttlSeconds: 120, gatewayUrl: "https://gateway.example.com" } }),
    {},
  );
  assert.equal(config.pairing.ttlSeconds, 120);
  assert.equal(config.pairing.gatewayUrl, "https://gateway.example.com");
  assert.deepEqual(config.pairing.defaultScopes, ["chat"]);
  const fromEnv = loadConfig(base(), {
    CLIENT_GATEWAY_PAIRING_TTL_SECONDS: "45",
    CLIENT_GATEWAY_PAIRING_GATEWAY_URL: "https://pair.example.com",
  });
  assert.equal(fromEnv.pairing.ttlSeconds, 45);
  assert.equal(fromEnv.pairing.gatewayUrl, "https://pair.example.com");
  assert.throws(() => loadConfig(base({ pairing: { ttlSeconds: 0 } }), {}), /integer/);
  assert.throws(
    () => loadConfig(base({ pairing: { gatewayUrl: "https://gateway.example.com/path" } }), {}),
    /origin/,
  );
});

test("loadConfig validates safe pairing defaults and the opt-in elevation policy", () => {
  const defaults = loadConfig(base(), {});
  assert.deepEqual(defaults.pairing.defaultScopes, ["chat"]);
  assert.equal(defaults.elevation.enabled, false);
  assert.equal(defaults.elevation.requestTtlSeconds, 600);
  assert.equal(defaults.elevation.grantTtlSeconds, 900);
  assert.equal(defaults.elevation.maxGrantTtlSeconds, 3600);
  const enabled = loadConfig(
    base({
      elevation: {
        enabled: true,
        requestTtlSeconds: 120,
        grantTtlSeconds: 300,
        maxGrantTtlSeconds: 600,
      },
    }),
    {},
  );
  assert.equal(enabled.elevation.enabled, true);
  assert.equal(enabled.elevation.requestTtlSeconds, 120);
  assert.equal(enabled.elevation.grantTtlSeconds, 300);
  assert.equal(enabled.elevation.maxGrantTtlSeconds, 600);
  const configured = loadConfig(
    base({ pairing: { defaultScopes: ["chat", "workspace:read"] } }),
    {},
  );
  assert.deepEqual(configured.pairing.defaultScopes, ["chat", "workspace:read"]);
  assert.throws(() => loadConfig(base({ pairing: { defaultScopes: [] } }), {}), /non-empty/);
  assert.throws(() => loadConfig(base({ pairing: { defaultScopes: ["owner"] } }), {}), /high-risk|owner/);
  assert.throws(() => loadConfig(base({ pairing: { defaultScopes: ["terminal"] } }), {}), /high-risk|owner/);
  assert.throws(() => loadConfig(base({ pairing: { defaultScopes: ["unknown"] } }), {}), /unknown/);
  assert.throws(
    () => loadConfig(base({ elevation: { grantTtlSeconds: 7200 } }), {}),
    /must not exceed/,
  );
});
