import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { SqliteDeviceStore } from "@astronexus/dsh-domain/executor/device-store.ts";
import { apply } from "@astronexus/dsh-plugin-gateway";

const EXECUTOR_PATH = "/_astronexus/executor";
const OWNER_PATH = "/_astronexus/devices";
const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));

function sha256(raw) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

/** Real gateway, real stores, real HTTP. The owner route gets whatever peer the test sets. */
async function harness(options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "astronexus-gateway-device-"));
  const dbPath = options.dbPath ?? join(dir, "memory.db");
  const routes = [];
  const disposers = [];
  let gateway;
  let currentPeer = options.peer;
  let closed = false;
  const ctx = {
    webServer: {
      register(registration) {
        routes.push(registration);
        return () => {
          const index = routes.indexOf(registration);
          if (index >= 0) routes.splice(index, 1);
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
  apply(ctx, {
    dbPath,
    path: options.path ?? EXECUTOR_PATH,
    tokens: options.tokens ?? {},
    agents: options.agents ?? [],
    leaseTtlMs: options.leaseTtlMs ?? 60_000,
    pullTimeoutMs: options.pullTimeoutMs ?? 150,
    pollMs: options.pollMs ?? 20,
    staleAfterMs: options.staleAfterMs ?? 5 * 60 * 1000,
    reapIntervalMs: options.reapIntervalMs ?? 15_000,
    rotationGraceMs: options.rotationGraceMs ?? 60_000,
    debug: false,
  });
  const server = createServer((req, res) => {
    const pathname = String(req.url ?? "").split("?")[0];
    const route = matchRoute(routes, pathname);
    if (route === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no route");
      return;
    }
    void route.handler(req, res, currentPeer);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function device(method, body = {}, token = undefined, headers = {}) {
    const response = await fetch(`${origin}${options.path ?? EXECUTOR_PATH}/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  }

  async function enroll(body, headers = {}) {
    const response = await fetch(`${origin}${options.path ?? EXECUTOR_PATH}/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  }

  async function owner(method, route, options = {}) {
    const response = await fetch(`${origin}${OWNER_PATH}/${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(options.headers ?? {}),
      },
      ...(options.rawBody !== undefined
        ? { body: options.rawBody }
        : options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : JSON.parse(text),
      text,
      headers: response.headers,
    };
  }

  return {
    dir,
    dbPath,
    routes,
    gateway,
    origin,
    setPeer(peer) {
      currentPeer = peer;
    },
    device,
    enroll,
    owner,
    async close() {
      if (closed) return;
      closed = true;
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // Shutdown should continue through every registered disposer.
        }
      }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      if (options.cleanup !== false) rmSync(dir, { recursive: true, force: true });
    },
  };
}

const OWNER = { principal: { kind: "owner" } };

function staticDevice(agentId, overrides = {}) {
  return {
    agentId,
    kind: "device",
    label: agentId,
    declared: ["notify"],
    allow: ["notify"],
    leaseTtlMs: 60_000,
    ...overrides,
  };
}

test("static config imports once: old tokens keep working and renames/revocations survive restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-restart-"));
  const dbPath = join(dir, "memory.db");
  const agents = [staticDevice("client1"), staticDevice("client2")];
  const tokens = { "static-client1-token": "client1", "static-client2-token": "client2" };
  let first = await harness({ dir, dbPath, tokens, agents, cleanup: false });
  let second;
  try {
    assert.equal(first.gateway.devices.list().length, 2);
    assert.equal(first.gateway.devices.get("client1")?.source, "static");
    assert.deepEqual(first.gateway.devices.get("client1")?.allow, ["notify"]);

    const hello = await first.device("hello", { agentId: "client1", kind: "device", declared: ["notify"] }, "static-client1-token");
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);
    assert.equal(first.gateway.agents.get("client1")?.online, true);

    first.setPeer(OWNER);
    const renamed = await first.owner("POST", "rename", { body: { agentId: "client1", label: "WSL 模拟设备 1" } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.device.label, "WSL 模拟设备 1");
    const revoked = await first.owner("POST", "revoke", { body: { agentId: "client2", reason: "lost" } });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.device.status, "revoked");
    assert.equal(first.gateway.agents.get("client2"), undefined);

    const dead = await first.device("hello", { agentId: "client2", kind: "device", declared: ["notify"] }, "static-client2-token");
    assert.equal(dead.status, 401);
    await first.close();

    // The old deployment config is still present on the next boot, with a stale label and a new
    // token for client1. Only a brand-new agentId may be imported; the rename, revocation, and
    // existing credential set must all survive.
    second = await harness({
      dir,
      dbPath,
      tokens: { ...tokens, "brand-new-static-token": "client1" },
      agents: [
        staticDevice("client1", { label: "Config label should lose" }),
        staticDevice("client2"),
      ],
      cleanup: false,
    });
    assert.equal(second.gateway.devices.get("client1")?.label, "WSL 模拟设备 1");
    assert.equal(second.gateway.devices.get("client2")?.status, "revoked");
    assert.equal(second.gateway.devices.get("client2")?.revokeReason, "lost");
    assert.equal(second.gateway.devices.list().length, 2);

    const oldTokenAgain = await second.device("hello", { agentId: "client1", kind: "device", declared: ["notify"] }, "static-client1-token");
    assert.equal(oldTokenAgain.status, 200);
    assert.equal(oldTokenAgain.body.result.accepted, true);
    const revokedStill = await second.device("hello", { agentId: "client2", kind: "device", declared: ["notify"] }, "static-client2-token");
    assert.equal(revokedStill.status, 401);
    const newTokenNotImported = await second.device("hello", { agentId: "client1", kind: "device", declared: ["notify"] }, "brand-new-static-token");
    assert.equal(newTokenNotImported.status, 401);
  } finally {
    if (first) await first.close().catch(() => {});
    if (second) await second.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("owner hard-deletes a device and its UUID is never reused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-delete-"));
  const dbPath = join(dir, "memory.db");
  const agents = [staticDevice("client1")];
  const tokens = { "static-client1-token": "client1" };
  let first = await harness({ dir, dbPath, tokens, agents, cleanup: false });
  try {
    first.setPeer(OWNER);
    const hello = await first.device(
      "hello",
      { agentId: "client1", kind: "device", declared: ["notify"] },
      "static-client1-token",
    );
    assert.equal(hello.status, 200);
    const bound = await first.owner("POST", "pair", { body: { agentId: "client1" } });
    assert.equal(bound.status, 200);

    const deleted = await first.owner("POST", "delete", {
      body: { agentId: "client1", reason: "owner cleanup" },
    });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { ok: true, deleted: true, agentId: "client1" });
    assert.equal(first.gateway.devices.get("client1"), undefined);
    assert.equal(first.gateway.devices.list().some((device) => device.agentId === "client1"), false);
    assert.equal(first.gateway.agents.get("client1"), undefined);

    const dead = await first.device(
      "hello",
      { agentId: "client1", kind: "device", declared: ["notify"] },
      "static-client1-token",
    );
    assert.equal(dead.status, 401);
    const again = await first.owner("POST", "delete", { body: { agentId: "client1" } });
    assert.equal(again.status, 404);
    const rebind = await first.owner("POST", "pair", { body: { agentId: "client1" } });
    assert.equal(rebind.status, 400);
    await first.close();

    const second = await harness({ dir, dbPath, tokens, agents, cleanup: false });
    try {
      assert.equal(second.gateway.devices.list().length, 0);
      assert.equal(second.gateway.devices.get("client1"), undefined);
      const stillDead = await second.device(
        "hello",
        { agentId: "client1", kind: "device", declared: ["notify"] },
        "static-client1-token",
      );
      assert.equal(stillDead.status, 401);
    } finally {
      await second.close();
    }
  } finally {
    await first.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("enroll consumes a code once; reuse, expiry, unknown, and concurrent races are indistinguishable", async () => {
  const h = await harness();
  try {
    h.setPeer(OWNER);
    const paired = await h.owner("POST", "pair", {
      body: { label: "Pixel", kind: "device", allow: ["notify"], expiresInMs: 60_000 },
    });
    assert.equal(paired.status, 200);
    assert.equal(paired.body.pairing.agentId, null);
    const code = paired.body.pairing.code;
    assert.ok(typeof code === "string" && code.length >= 32);
    assert.equal(paired.body.pairing.code.includes("token"), false);

    // Unknown fields (notably a self-claimed agentId) are rejected before the code is consumed.
    const rejected = await h.enroll({ code, agentId: "pretend-client1", declared: ["notify"] });
    assert.equal(rejected.status, 400);
    assert.equal(JSON.stringify(rejected.body).includes("pretend-client1"), false);

    const enrolled = await h.enroll({
      code,
      kind: "device",
      declared: ["notify"],
      maxConcurrency: 2,
      version: "1.0.0",
    });
    assert.equal(enrolled.status, 200);
    const result = enrolled.body.result;
    assert.ok(result.agentId.startsWith("device-"));
    assert.ok(typeof result.token === "string" && result.token.length >= 32);
    assert.equal(result.tokenExpiresAt, null);
    assert.equal(result.leaseTtlMs, 60_000);
    assert.deepEqual(result.allow, ["notify"]);
    assert.deepEqual(result.declared, ["notify"]);
    assert.equal(result.version, "1.0.0");
    assert.equal(result.maxConcurrency, 2);
    // The enrolled device is in the roster immediately but must still hello before routing.
    assert.equal(h.gateway.agents.get(result.agentId)?.online, false);
    assert.equal(h.gateway.devices.get(result.agentId)?.source, "paired");

    const replayed = await h.enroll({ code, kind: "device", declared: ["notify"] });
    const unknown = await h.enroll({ code: "definitely-not-a-real-code", kind: "device", declared: ["notify"] });
    assert.equal(replayed.status, 401);
    assert.deepEqual(replayed.body, unknown.body);
    assert.equal(replayed.text, unknown.text);

    const expiring = await h.owner("POST", "pair", {
      body: { label: "Expires fast", kind: "device", expiresInMs: 20 },
    });
    await sleep(60);
    const expired = await h.enroll({ code: expiring.body.pairing.code, kind: "device" });
    assert.equal(expired.status, 401);
    assert.deepEqual(expired.body, unknown.body);
    assert.equal(expired.text, unknown.text);

    // A request over the enrollment body limit is refused before parsing and cannot consume a code.
    const large = await h.enroll(JSON.stringify({ code: "x", declared: [], padding: "x".repeat(20 * 1024) }));
    assert.equal(large.status, 413);

    const race = await h.owner("POST", "pair", { body: { label: "Racer", kind: "device" } });
    const raceCode = race.body.pairing.code;
    const outcomes = await Promise.all(
      Array.from({ length: 6 }, () => h.enroll({ code: raceCode, kind: "device", declared: ["notify"] })),
    );
    const winners = outcomes.filter((outcome) => outcome.status === 200);
    const losers = outcomes.filter((outcome) => outcome.status === 401);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 5);
    for (const loser of losers) assert.deepEqual(loser.body, unknown.body);
    const winnerToken = winners[0].body.result.token;
    const hello = await h.device("hello", { kind: "device", declared: ["notify"] }, winnerToken);
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);
  } finally {
    await h.close();
  }
});

test("owner pair defaults to dsh so the current runner can enroll and hello without an explicit kind", async () => {
  const h = await harness();
  try {
    h.setPeer(OWNER);
    const paired = await h.owner("POST", "pair", {
      body: { label: "Default DSH", allow: ["shell"] },
    });
    assert.equal(paired.status, 200);
    assert.equal(paired.body.pairing.kind, "dsh");
    const code = paired.body.pairing.code;

    // The shipped runner announces kind= dsh. A contradicting explicit kind is still refused,
    // and the refused attempt leaves the one-time code unused for the correct kind.
    const wrongKind = await h.enroll({ code, kind: "device", declared: ["shell"] });
    assert.equal(wrongKind.status, 401);
    const enrolled = await h.enroll({
      code,
      kind: "dsh",
      declared: ["shell"],
      maxConcurrency: 1,
      version: "runner-test",
    });
    assert.equal(enrolled.status, 200);
    assert.equal(enrolled.body.result.kind, "dsh");

    const hello = await h.device(
      "hello",
      {
        agentId: enrolled.body.result.agentId,
        kind: "dsh",
        declared: ["shell"],
        maxConcurrency: 1,
        version: "runner-test",
      },
      enrolled.body.result.token,
    );
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);
    assert.deepEqual(hello.body.result.granted, ["shell"]);
    assert.equal(h.gateway.devices.get(enrolled.body.result.agentId)?.kind, "dsh");

    const replay = await h.enroll({ code, kind: "dsh", declared: ["shell"] });
    assert.equal(replay.status, 401);

    // An explicit legacy kind keeps working end to end.
    const legacy = await h.owner("POST", "pair", {
      body: { label: "Legacy device", kind: "device", allow: ["notify"] },
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.pairing.kind, "device");
    const legacyEnrolled = await h.enroll({
      code: legacy.body.pairing.code,
      kind: "device",
      declared: ["notify"],
    });
    assert.equal(legacyEnrolled.status, 200);
    assert.equal(legacyEnrolled.body.result.kind, "device");
    const legacyHello = await h.device(
      "hello",
      { kind: "device", declared: ["notify"] },
      legacyEnrolled.body.result.token,
    );
    assert.equal(legacyHello.status, 200);
    assert.equal(legacyHello.body.result.accepted, true);
  } finally {
    await h.close();
  }
});

test("a CLI pairing code created without --kind also enrolls the current DSH runner kind", async () => {
  const h = await harness();
  try {
    h.setPeer(OWNER);
    const pair = spawnSync(
      process.execPath,
      [CLI, "--db", h.dbPath, "--json", "pair", "--label", "CLI DSH", "--allow", "shell"],
      { encoding: "utf8", env: { ...process.env, DSH_HOME: join(h.dir, "unused-home") } },
    );
    assert.equal(pair.status, 0, pair.stderr);
    const paired = JSON.parse(pair.stdout);
    assert.equal(paired.kind, "dsh");

    const enrolled = await h.enroll({
      code: paired.code,
      kind: "dsh",
      declared: ["shell"],
      maxConcurrency: 1,
      version: "runner-test",
    });
    assert.equal(enrolled.status, 200);
    assert.equal(enrolled.body.result.kind, "dsh");
    const hello = await h.device(
      "hello",
      {
        agentId: enrolled.body.result.agentId,
        kind: "dsh",
        declared: ["shell"],
        maxConcurrency: 1,
        version: "runner-test",
      },
      enrolled.body.result.token,
    );
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);
    assert.deepEqual(hello.body.result.granted, ["shell"]);
  } finally {
    await h.close();
  }
});

test("hello adopts the token identity, intersects declared with trusted allow, and persists version/limits", async () => {
  const h = await harness({
    tokens: { "phone-token": "phone" },
    agents: [staticDevice("phone", { declared: ["notify"], allow: ["notify"], leaseTtlMs: 45_000 })],
  });
  try {
    const mismatch = await h.device("hello", { agentId: "someone-else", kind: "device", declared: ["notify"] }, "phone-token");
    assert.equal(mismatch.status, 403);
    assert.equal(h.gateway.agents.get("phone")?.online, false);
    assert.equal(h.gateway.devices.get("phone")?.lastSeenAt, null);

    // Omitting agentId is fine: identity comes from the token. The hello tries to widen `allow`
    // through the body; only the deployment allow list may do that.
    const hello = await h.device(
      "hello",
      {
        kind: "device",
        declared: ["notify", "shell"],
        allow: ["shell"],
        maxConcurrency: 3,
        version: "2.0.0",
      },
      "phone-token",
    );
    assert.equal(hello.status, 200);
    assert.equal(hello.body.result.accepted, true);
    assert.deepEqual(hello.body.result.granted, ["notify"]);
    assert.equal(hello.body.result.leaseTtlMs, 45_000);

    const device = h.gateway.devices.get("phone");
    assert.deepEqual(device.declared, ["notify", "shell"]);
    assert.deepEqual(device.allow, ["notify"]);
    assert.equal(device.version, "2.0.0");
    assert.equal(device.maxConcurrency, 3);
    assert.equal(device.leaseTtlMs, 45_000);
    assert.equal(device.online, true);
    assert.equal(h.gateway.agents.get("phone")?.version, "2.0.0");
    assert.deepEqual(h.gateway.agents.effective("phone"), ["notify"]);

    // An old runner sends its agentId (matching) and no version; the version is not erased.
    const oldRunner = await h.device("hello", { agentId: "phone", kind: "device", declared: ["notify", "shell"] }, "phone-token");
    assert.equal(oldRunner.status, 200);
    assert.equal(oldRunner.body.result.accepted, true);
    assert.equal(h.gateway.devices.get("phone")?.version, "2.0.0");
    assert.equal(h.gateway.agents.get("phone")?.lastSeenAt > 0, true);
  } finally {
    await h.close();
  }
});

test("owner device API is owner-only, never admits device credentials, and never echoes secrets", async () => {
  const h = await harness({
    tokens: { "static-token-owner-test": "client1" },
    agents: [staticDevice("client1")],
  });
  try {
    // Explicit required auth on the route; anonymous direct handler calls are still forbidden.
    const ownerRoute = h.routes.find((route) => route.path === OWNER_PATH);
    assert.equal(ownerRoute?.auth, "required");
    h.setPeer(undefined);
    assert.equal((await h.owner("GET", "list")).status, 403);
    h.setPeer({ principal: { kind: "guest" } });
    assert.equal((await h.owner("POST", "pair", { body: { label: "Nope" } })).status, 403);
    h.setPeer({ principal: { kind: "device" } });
    assert.equal((await h.owner("POST", "rotate", { body: { agentId: "client1" } })).status, 403);
    // A device bearer token is not a browser credential and cannot satisfy the required auth.
    h.setPeer({ principal: { kind: "guest" } });
    const withDeviceBearer = await h.owner("GET", "list", {
      headers: { authorization: "Bearer static-token-owner-test" },
    });
    assert.equal(withDeviceBearer.status, 403);
    // Conversely an owner cookie cannot authenticate the executor route.
    const cookieOnly = await fetch(`${h.origin}${EXECUTOR_PATH}/hello`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "dsh-owner=opaque" },
      body: JSON.stringify({ kind: "device", declared: ["notify"] }),
    });
    assert.equal(cookieOnly.status, 401);

    h.setPeer(OWNER);
    const pairResponse = await h.owner("POST", "pair", { body: { label: "New phone", kind: "device", allow: ["notify"] } });
    assert.equal(pairResponse.status, 200);
    const code = pairResponse.body.pairing.code;
    assert.equal(pairResponse.body.pairing.code, code);
    assert.equal(pairResponse.text.includes(sha256(code)), false);
    assert.equal(pairResponse.text.includes("token"), false);

    const enrolled = await h.enroll({ code, kind: "device", declared: ["notify"] });
    assert.equal(enrolled.status, 200);
    const token = enrolled.body.result.token;
    const agentId = enrolled.body.result.agentId;
    const secrets = [token, sha256(token), code, sha256(code)];

    const list = await h.owner("GET", "list");
    assert.equal(list.status, 200);
    for (const secret of secrets) assert.equal(list.text.includes(secret), false);
    assert.equal(list.body.devices.some((device) => device.agentId === agentId), true);
    assert.equal(JSON.stringify(list.body).includes("token_hash"), false);

    const renameResponse = await h.owner("POST", "rename", { body: { agentId, label: "Renamed phone" } });
    assert.equal(renameResponse.status, 200);
    for (const secret of secrets) assert.equal(renameResponse.text.includes(secret), false);

    const rotateResponse = await h.owner("POST", "rotate", { body: { agentId } });
    assert.equal(rotateResponse.status, 200);
    assert.equal(rotateResponse.body.device.rotationRequestedAt > 0, true);
    assert.equal("rotationToken" in rotateResponse.body, false);
    for (const secret of secrets) assert.equal(rotateResponse.text.includes(secret), false);

    const revokeResponse = await h.owner("POST", "revoke", { body: { agentId, reason: "owner test" } });
    assert.equal(revokeResponse.status, 200);
    for (const secret of secrets) assert.equal(revokeResponse.text.includes(secret), false);
    assert.equal((await h.owner("GET", "nope")).status, 404);
    assert.equal((await h.owner("POST", "list", { body: {} })).status, 405);
    assert.equal((await h.owner("POST", "rename", { rawBody: "{not json" })).status, 400);
    const huge = await h.owner("POST", "rename", { rawBody: JSON.stringify({ agentId: "x", label: "x".repeat(20 * 1024) }) });
    assert.equal(huge.status, 413);
    assert.equal((await h.owner("POST", "pair", { body: { label: "No", tokens: ["x"] } })).status, 400);
  } finally {
    await h.close();
  }
});

test("owner list exposes the safe device summary the Web UI reads without credentials", async () => {
  const h = await harness();
  try {
    h.setPeer(OWNER);
    const paired = await h.owner("POST", "pair", {
      body: { label: "UI summary device", allow: ["shell"] },
    });
    assert.equal(paired.status, 200);
    const code = paired.body.pairing.code;
    const enrolled = await h.enroll({ code, kind: "dsh", declared: ["shell"] });
    assert.equal(enrolled.status, 200);
    const agentId = enrolled.body.result.agentId;
    const token = enrolled.body.result.token;
    assert.equal((await h.device("hello", { agentId, kind: "dsh", declared: ["shell"] }, token)).status, 200);
    assert.equal(
      (await h.device("health", { status: "busy", taskId: "task-ui", version: "runner-ui" }, token)).status,
      200,
    );

    const list = await h.owner("GET", "list");
    assert.equal(list.status, 200);
    const device = list.body.devices.find((candidate) => candidate.agentId === agentId);
    assert.ok(device, "the paired device must appear in the owner list");
    assert.equal(device.label, "UI summary device");
    assert.equal(device.kind, "dsh");
    assert.equal(device.status, "active");
    assert.equal(device.online, true);
    assert.equal(device.source, "paired");
    assert.equal(device.version, "runner-ui");
    assert.equal(device.health.status, "busy");
    assert.equal(device.health.taskId, "task-ui");
    assert.equal(typeof device.lastSeenAt, "number");
    assert.ok(Array.isArray(device.tokens) && device.tokens.length >= 1);
    for (const tokenInfo of device.tokens) {
      assert.deepEqual(Object.keys(tokenInfo).sort(), [
        "createdAt",
        "expired",
        "expiresAt",
        "lastUsedAt",
        "state",
      ]);
    }
    for (const secret of [token, code, sha256(token), sha256(code)]) {
      assert.equal(list.text.includes(secret), false);
    }
    assert.equal(list.text.includes("token_hash"), false);
  } finally {
    await h.close();
  }
});

test("owner API exposes and edits the shared route mapping without credentials", async () => {
  const token1 = "owner-route-token-client1-must-not-print";
  const token2 = "owner-route-token-client2-must-not-print";
  const h = await harness({
    tokens: { [token1]: "client1", [token2]: "client2" },
    agents: [staticDevice("client1"), staticDevice("client2")],
  });
  try {
    h.setPeer(OWNER);
    const routes = await h.owner("GET", "routes");
    assert.equal(routes.status, 200);
    assert.deepEqual(
      routes.body.routes.map((route) => [
        route.agentId,
        route.primary,
        route.providerName,
        route.toolName,
        route.enabled,
        route.enablement,
        route.advertised,
      ]),
      [
        ["client1", true, "device", "device_delegate", false, "unconfigured", false],
        ["client2", false, "device-client2", "device_delegate_client2", false, "unconfigured", false],
      ],
    );
    const allResponses = [routes.text];
    for (const secret of [token1, token2, sha256(token1), sha256(token2)]) {
      assert.equal(routes.text.includes(secret), false);
    }

    const list = await h.owner("GET", "list");
    assert.equal(list.status, 200);
    const listedClient2 = list.body.devices.find((device) => device.agentId === "client2");
    assert.equal(listedClient2.route.toolName, "device_delegate_client2");
    assert.equal(listedClient2.route.enablement, "unconfigured");
    assert.equal(JSON.stringify(list.body).includes("token_hash"), false);
    allResponses.push(list.text);

    const enabled = await h.owner("POST", "route", {
      body: { agentId: "client2", enabled: true },
    });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.route.enabled, true);
    assert.equal(enabled.body.route.enablement, "enabled");
    assert.equal(enabled.body.route.advertised, true);
    allResponses.push(enabled.text);

    const disabled = await h.owner("POST", "route", {
      body: { agentId: "client2", enabled: false, requires: ["shell"] },
    });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.route.enabled, false);
    assert.equal(disabled.body.route.enablement, "disabled");
    assert.equal(disabled.body.route.advertised, false);
    assert.deepEqual(disabled.body.override.requires, ["shell"]);
    allResponses.push(disabled.text);

    const subset = await h.owner("GET", "routes");
    assert.equal(subset.status, 200);
    assert.equal(subset.body.routes[1].enabled, false);
    assert.equal(subset.body.routes[1].enablement, "disabled");
    assert.deepEqual(subset.body.routes[1].requires, ["shell"]);
    allResponses.push(subset.text);

    const cleared = await h.owner("POST", "route", {
      body: { agentId: "client2", clear: true },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.cleared, true);
    allResponses.push(cleared.text);

    const afterClear = await h.owner("GET", "routes");
    assert.equal(afterClear.body.routes[1].enabled, false);
    assert.equal(afterClear.body.routes[1].enablement, "unconfigured");
    assert.equal(afterClear.body.routes[1].advertised, false);
    assert.deepEqual(afterClear.body.routes[1].requires, []);
    allResponses.push(afterClear.text);

    assert.equal((await h.owner("POST", "route", { body: { agentId: "missing", enabled: false } })).status, 404);
    assert.equal((await h.owner("POST", "route", { body: { agentId: "client1", nope: 1 } })).status, 400);
    assert.equal((await h.owner("GET", "route")).status, 405);
    for (const response of allResponses) {
      for (const secret of [token1, token2, sha256(token1), sha256(token2)]) {
        assert.equal(response.includes(secret), false);
      }
    }
  } finally {
    await h.close();
  }
});

test("revoking a device invalidates every token, removes it from routing, and notifies D1 listeners", async () => {
  const h = await harness();
  const events = [];
  let disposedCalls = 0;
  let secondCalls = 0;
  try {
    h.setPeer(OWNER);
    const pair = await h.owner("POST", "pair", { body: { label: "Revoke me", kind: "device", allow: ["notify"] } });
    const enrolled = await h.enroll({ code: pair.body.pairing.code, kind: "device", declared: ["notify"] });
    const { agentId, token } = enrolled.body.result;
    const hello = await h.device("hello", { kind: "device", declared: ["notify"] }, token);
    assert.equal(hello.body.result.accepted, true);
    assert.equal(h.gateway.agents.get(agentId)?.online, true);

    // One listener throws, one is disposed before the revoke, and one must still be told.
    h.gateway.registerDeviceRevocationListener(() => {
      throw new Error("listener failure must not block revocation");
    });
    const dispose = h.gateway.registerDeviceRevocationListener(() => {
      disposedCalls += 1;
    });
    dispose();
    h.gateway.registerDeviceRevocationListener(async (event) => {
      secondCalls += 1;
      events.push(event);
    });

    const revoke = await h.owner("POST", "revoke", { body: { agentId, reason: "stolen" } });
    assert.equal(revoke.status, 200);
    assert.equal(events.length, 1);
    assert.equal(events[0].agentId, agentId);
    assert.equal(events[0].reason, "stolen");
    assert.equal(events[0].kind, "device");
    assert.equal(events[0].source, "paired");
    assert.equal(typeof events[0].revokedAt, "number");
    assert.equal(disposedCalls, 0);
    assert.equal(secondCalls, 1);
    assert.equal("token" in events[0], false);

    assert.equal(h.gateway.agents.get(agentId), undefined);
    assert.equal(h.gateway.devices.get(agentId)?.status, "revoked");
    assert.equal(h.gateway.devices.get(agentId)?.online, false);
    assert.equal((await h.device("hello", { kind: "device", declared: ["notify"] }, token)).status, 401);
    assert.equal((await h.device("pull", { capacity: 1 }, token)).status, 401);
    assert.equal((await h.device("heartbeat", { leaseId: "x" }, token)).status, 401);

    // Revocation is idempotent and a second call does not notify listeners again.
    const again = await h.owner("POST", "revoke", { body: { agentId, reason: "second reason" } });
    assert.equal(again.status, 200);
    assert.equal(secondCalls, 1);
    assert.equal((await h.owner("POST", "rename", { body: { agentId, label: "Still here" } })).status, 200);
  } finally {
    await h.close();
  }
});

test("a revocation that predates the gateway boot reaches listeners once and never leaks a token", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-boot-revoke-"));
  const dbPath = join(dir, "memory.db");
  const staticToken = "boot-revoke-token-must-not-leak";
  // Simulate the CLI (or another process) revoking a device while the gateway is not running.
  const setup = new SqliteDeviceStore(dbPath);
  try {
    setup.importStaticDevices(
      { tokens: { [staticToken]: "boot-revoked" }, agents: [staticDevice("boot-revoked")] },
      1_000,
    );
    setup.revoke("boot-revoked", "revoked while gateway was down", 2_000);
  } finally {
    setup.close();
  }
  const h = await harness({
    dir,
    dbPath,
    tokens: { [staticToken]: "boot-revoked" },
    agents: [staticDevice("boot-revoked")],
    // Deliberately long: the boot catch-up must not depend on a reaper tick.
    reapIntervalMs: 60_000,
  });
  const events = [];
  try {
    h.gateway.registerDeviceRevocationListener((event) => events.push(event));
    assert.equal(await waitFor(() => events.length > 0), true);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      agentId: "boot-revoked",
      label: "boot-revoked",
      kind: "device",
      source: "static",
      revokedAt: 2_000,
      reason: "revoked while gateway was down",
    });
    const text = JSON.stringify(events[0]);
    assert.equal(text.includes(staticToken), false);
    assert.equal(text.includes(sha256(staticToken)), false);
    assert.equal("token" in events[0], false);
  } finally {
    await h.close();
  }
});

test("a CLI-style store revocation reaches listeners on the reaper pass once, never for active devices", async () => {
  const h = await harness({
    tokens: {
      "cli-revoked-token": "cli-revoked",
      "cli-active-token": "cli-active",
    },
    agents: [staticDevice("cli-revoked"), staticDevice("cli-active")],
    reapIntervalMs: 20,
  });
  const events = [];
  try {
    h.gateway.registerDeviceRevocationListener((event) => events.push(event));
    await sleep(80);
    assert.equal(events.length, 0);

    // A second connection writes the revocation, exactly like the local CLI does.
    const cli = new SqliteDeviceStore(h.dbPath);
    try {
      cli.revoke("cli-revoked", "cli direct", 3_000);
    } finally {
      cli.close();
    }
    assert.equal(await waitFor(() => events.length > 0), true);
    assert.equal(events.length, 1);
    assert.equal(events[0].agentId, "cli-revoked");
    assert.equal(events[0].reason, "cli direct");
    assert.equal(events[0].revokedAt, 3_000);
    assert.equal(events.some((event) => event.agentId === "cli-active"), false);

    // Several more reaper intervals must not announce the same revoked row again.
    await sleep(120);
    assert.equal(events.length, 1);
  } finally {
    await h.close();
  }
});

test("owner API revocation is announced once and later reaper passes do not repeat it", async () => {
  const h = await harness({
    tokens: { "owner-once-token": "owner-once" },
    agents: [staticDevice("owner-once")],
    reapIntervalMs: 15,
  });
  const events = [];
  try {
    h.setPeer(OWNER);
    h.gateway.registerDeviceRevocationListener((event) => events.push(event));
    await sleep(70);
    assert.equal(events.length, 0);

    const revoked = await h.owner("POST", "revoke", {
      body: { agentId: "owner-once", reason: "owner revoked" },
    });
    assert.equal(revoked.status, 200);
    assert.equal(events.length, 1);
    assert.equal(events[0].agentId, "owner-once");
    assert.equal(events[0].reason, "owner revoked");
    assert.equal(typeof events[0].revokedAt, "number");

    await sleep(120);
    assert.equal(events.length, 1);
  } finally {
    await h.close();
  }
});

test("a failing revocation listener does not stop reconciliation or the gateway", async () => {
  const h = await harness({
    tokens: { "fail-a-token": "fail-a", "fail-b-token": "fail-b" },
    agents: [staticDevice("fail-a"), staticDevice("fail-b")],
    reapIntervalMs: 15,
  });
  const events = [];
  let failures = 0;
  try {
    h.setPeer(OWNER);
    h.gateway.registerDeviceRevocationListener(() => {
      failures += 1;
      throw new Error("listener boom");
    });
    h.gateway.registerDeviceRevocationListener((event) => events.push(event));
    const cli = new SqliteDeviceStore(h.dbPath);
    try {
      cli.revoke("fail-a", "cli fail a", 4_000);
      cli.revoke("fail-b", "cli fail b", 5_000);
    } finally {
      cli.close();
    }
    assert.equal(await waitFor(() => events.length === 2), true);
    assert.deepEqual(events.map((event) => event.agentId).sort(), ["fail-a", "fail-b"]);
    assert.equal(failures, 2);

    await sleep(90);
    assert.equal(events.length, 2);
    assert.equal(failures, 2);
    assert.equal((await h.owner("GET", "list")).status, 200);
  } finally {
    await h.close();
  }
});

test("a disposed listener gets nothing and a closed gateway announces no later store revocations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-dispose-"));
  const dbPath = join(dir, "memory.db");
  const h = await harness({
    dir,
    dbPath,
    tokens: {
      "dispose-token": "dispose-device",
      "after-close-token": "after-close",
    },
    agents: [staticDevice("dispose-device"), staticDevice("after-close")],
    reapIntervalMs: 15,
    cleanup: false,
  });
  const events = [];
  const afterClose = [];
  try {
    const dispose = h.gateway.registerDeviceRevocationListener((event) => events.push(event));
    dispose();
    const cli = new SqliteDeviceStore(dbPath);
    try {
      cli.revoke("dispose-device", "cli dispose", 6_000);
    } finally {
      cli.close();
    }
    await sleep(90);
    assert.equal(events.length, 0);

    // A listener registered after the revocation is caught up once.
    const late = [];
    h.gateway.registerDeviceRevocationListener((event) => late.push(event));
    assert.equal(await waitFor(() => late.length === 1), true);
    assert.equal(late[0].agentId, "dispose-device");

    h.gateway.registerDeviceRevocationListener((event) => afterClose.push(event));
    await h.close();
    const after = new SqliteDeviceStore(dbPath);
    try {
      after.revoke("after-close", "revoked after gateway shutdown", 7_000);
    } finally {
      after.close();
    }
    await sleep(80);
    assert.equal(afterClose.length, 0);
  } finally {
    await h.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rotation: owner only marks, next auth gets a top-level token, and the old token dies on use", async () => {
  const h = await harness({
    tokens: { "old-rotation-token": "phone" },
    agents: [staticDevice("phone")],
    rotationGraceMs: 5_000,
  });
  try {
    h.setPeer(OWNER);
    const probeBodies = [];
    h.gateway.registerDeviceMethod("test.probe", async ({ agentId, body }) => {
      probeBodies.push({ agentId, body });
      return { seen: body };
    });

    h.setPeer(OWNER);
    const rotate = await h.owner("POST", "rotate", { body: { agentId: "phone" } });
    assert.equal(rotate.status, 200);
    assert.equal(rotate.body.device.rotationRequestedAt > 0, true);
    assert.equal(rotate.body.device.rotationPending, false);
    assert.equal(rotate.text.includes("rotationToken"), false);
    const issued = await h.device("test.probe", { probe: "value" }, "old-rotation-token");
    assert.equal(issued.status, 200);
    const newToken = issued.body.rotationToken;
    assert.equal(typeof newToken, "string");
    assert.notEqual(newToken, "old-rotation-token");
    assert.equal(issued.body.rotationGraceUntil > Date.now(), true);
    assert.equal(JSON.stringify(issued.body.result).includes(newToken), false);
    assert.equal(issued.body.result.seen.probe, "value");
    assert.deepEqual(probeBodies, [{ agentId: "phone", body: { probe: "value" } }]);
    assert.equal("rotationToken" in probeBodies[0].body, false);

    // Only one new token can be outstanding; another authenticated call keeps working on the old
    // credential and does not leak a second raw value.
    const again = await h.device("test.probe", { probe: "again" }, "old-rotation-token");
    assert.equal(again.status, 200);
    assert.equal("rotationToken" in again.body, false);
    assert.equal(h.gateway.devices.get("phone")?.rotationPending, true);

    // First successful use of the new token promotes it and kills the old one immediately.
    const promoted = await h.device("hello", { kind: "device", declared: ["notify"] }, newToken);
    assert.equal(promoted.status, 200);
    assert.equal(promoted.body.result.accepted, true);
    assert.equal("rotationToken" in promoted.body, false);
    assert.equal(h.gateway.devices.get("phone")?.rotationPending, false);
    assert.equal(h.gateway.devices.get("phone")?.rotationRequestedAt, null);
    assert.equal((await h.device("hello", { kind: "device", declared: ["notify"] }, "old-rotation-token")).status, 401);
    assert.equal((await h.device("pull", { capacity: 1 }, newToken)).status, 200);
  } finally {
    await h.close();
  }
});

test("a long-running task stays online while its heartbeats continue", async () => {
  const h = await harness({
    tokens: { "long-task-token": "phone" },
    agents: [staticDevice("phone")],
    staleAfterMs: 100,
    reapIntervalMs: 15,
    leaseTtlMs: 60_000,
  });
  try {
    const hello = await h.device("hello", { kind: "device", declared: ["notify"] }, "long-task-token");
    assert.equal(hello.body.result.accepted, true);
    const task = await h.gateway.tasks.submit({
      agentId: "phone",
      objective: "run longer than the stale window",
      requires: ["notify"],
    });
    const pulled = await h.device("pull", { capacity: 1 }, "long-task-token");
    const envelope = pulled.body.result.tasks[0];
    assert.equal(envelope.taskId, task.taskId);

    // Keep heartbeating past staleAfterMs. Before C2a the gateway only extended the lease, the
    // stale sweep flipped the device offline mid-task, and later routing stopped seeing it.
    for (let index = 0; index < 14; index += 1) {
      const beat = await h.device("heartbeat", { leaseId: envelope.lease.leaseId }, "long-task-token");
      assert.equal(beat.status, 200);
      assert.equal(beat.body.result.accepted, true);
      await sleep(25);
    }
    assert.equal(Date.now() - envelope.lease.acquiredAt > 250, true);
    assert.equal(h.gateway.agents.get("phone")?.online, true);
    assert.equal(h.gateway.devices.get("phone")?.online, true);
  } finally {
    await h.close();
  }
});

test("a failed or foreign heartbeat never marks a device seen", async () => {
  const h = await harness({
    tokens: { "phone-heartbeat-token": "phone", "tablet-heartbeat-token": "tablet" },
    agents: [staticDevice("phone"), staticDevice("tablet")],
  });
  try {
    await h.device("hello", { kind: "device", declared: ["notify"] }, "phone-heartbeat-token");
    const task = await h.gateway.tasks.submit({ agentId: "phone", objective: "hold a lease", requires: ["notify"] });
    const pulled = await h.device("pull", { capacity: 1 }, "phone-heartbeat-token");
    const leaseId = pulled.body.result.tasks[0].lease.leaseId;
    assert.equal(pulled.body.result.tasks[0].taskId, task.taskId);
    const phoneSeen = h.gateway.agents.get("phone")?.lastSeenAt;
    assert.equal(typeof phoneSeen, "number");

    // Another device's token cannot keep this lease alive or mark itself seen with it.
    const foreign = await h.device("heartbeat", { leaseId }, "tablet-heartbeat-token");
    assert.equal(foreign.status, 400);
    assert.equal(h.gateway.agents.get("phone")?.lastSeenAt, phoneSeen);
    assert.equal(h.gateway.agents.get("tablet")?.lastSeenAt, null);
    assert.equal(h.gateway.agents.get("tablet")?.online, false);

    // A lease that is not live fails without marking the caller seen either.
    const missing = await h.device("heartbeat", { leaseId: "no-such-lease" }, "phone-heartbeat-token");
    assert.equal(missing.status, 200);
    assert.equal(missing.body.result.accepted, false);
    assert.equal(h.gateway.agents.get("phone")?.lastSeenAt, phoneSeen);

    // The owner's own heartbeat is the only path that advances the phone's seen time.
    const own = await h.device("heartbeat", { leaseId }, "phone-heartbeat-token");
    assert.equal(own.status, 200);
    assert.equal(own.body.result.accepted, true);
    assert.equal(h.gateway.agents.get("phone")?.lastSeenAt >= phoneSeen, true);
  } finally {
    await h.close();
  }
});

test("health records independent liveness, version, and task summary without a lease", async () => {
  const h = await harness({
    tokens: { "phone-health-token": "phone" },
    agents: [staticDevice("phone")],
  });
  try {
    assert.equal(h.gateway.agents.get("phone")?.online, false);
    assert.equal(h.gateway.devices.get("phone")?.lastSeenAt, null);

    // Unauthenticated, unknown-token, and malformed health frames are rejected before anything
    // is marked seen.
    assert.equal((await h.device("health", { status: "idle" })).status, 401);
    assert.equal((await h.device("health", { status: "idle" }, "not-a-token")).status, 401);
    const spoof = await h.device(
      "health",
      { status: "idle", agentId: "phone" },
      "phone-health-token",
    );
    assert.equal(spoof.status, 400);
    assert.equal(h.gateway.agents.get("phone")?.online, false);
    assert.equal(h.gateway.devices.get("phone")?.lastSeenAt, null);

    // No hello and no pull have happened: the authenticated health frame alone brings the device
    // online and records its build and current task summary.
    const busy = await h.device(
      "health",
      {
        version: "2.1.0",
        status: "busy",
        taskId: "task-1",
        taskStartedAt: 1234,
        uptimeMs: 99,
      },
      "phone-health-token",
    );
    assert.equal(busy.status, 200);
    assert.equal(busy.body.result.accepted, true);
    const device = h.gateway.devices.get("phone");
    assert.equal(device.online, true);
    assert.equal(device.version, "2.1.0");
    assert.equal(device.lastSeenAt > 0, true);
    assert.equal(device.health.status, "busy");
    assert.equal(device.health.taskId, "task-1");
    assert.equal(device.health.taskStartedAt, 1234);
    assert.equal(device.health.uptimeMs, 99);
    assert.equal(device.health.at > 0, true);
    assert.equal(h.gateway.agents.get("phone")?.version, "2.1.0");
    assert.deepEqual(device.declared, ["notify"]);
    assert.deepEqual(device.allow, ["notify"]);
    assert.equal(JSON.stringify(device).includes("phone-health-token"), false);

    // An idle frame clears the task summary, keeps the previously reported version, and advances
    // the seen time.
    const idle = await h.device("health", { status: "idle" }, "phone-health-token");
    assert.equal(idle.status, 200);
    const after = h.gateway.devices.get("phone");
    assert.equal(after.version, "2.1.0");
    assert.equal(after.health.status, "idle");
    assert.equal("taskId" in after.health, false);
    assert.equal(after.lastSeenAt >= device.lastSeenAt, true);
    assert.equal("rotationToken" in idle.body, false);
  } finally {
    await h.close();
  }
});

test("health alone keeps a device online past the stale window and stops when it stops", async () => {
  const h = await harness({
    tokens: { "health-only-token": "phone" },
    agents: [staticDevice("phone")],
    staleAfterMs: 100,
    reapIntervalMs: 15,
    leaseTtlMs: 60_000,
  });
  try {
    // No task and no lease exists: only the health method is called.
    for (let index = 0; index < 14; index += 1) {
      const report = await h.device("health", { status: "idle" }, "health-only-token");
      assert.equal(report.status, 200);
      assert.equal(report.body.result.accepted, true);
      await sleep(25);
    }
    assert.equal(h.gateway.agents.get("phone")?.online, true);
    assert.equal(h.gateway.devices.get("phone")?.online, true);

    // Once the reports stop, the ordinary stale sweep still takes the device offline; health is
    // a liveness source, not an exemption from the stale window.
    assert.equal(await waitFor(() => h.gateway.agents.get("phone")?.online === false, 2_000), true);
    assert.equal(h.gateway.devices.get("phone")?.online, false);
  } finally {
    await h.close();
  }
});

test("concurrent authenticated responses issue at most one rotation token", async () => {
  const h = await harness({
    tokens: { "old-concurrent-rotation-token": "phone" },
    agents: [staticDevice("phone")],
    rotationGraceMs: 5_000,
  });
  try {
    h.gateway.registerDeviceMethod("test.probe", async ({ body }) => ({ saw: body }));
    h.setPeer(OWNER);
    const rotate = await h.owner("POST", "rotate", { body: { agentId: "phone" } });
    assert.equal(rotate.status, 200);
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        h.device("test.probe", { probe: "concurrent" }, "old-concurrent-rotation-token"),
      ),
    );
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.body.result.saw.probe, "concurrent");
    }
    const tokens = responses
      .map((response) => response.body.rotationToken)
      .filter((token) => typeof token === "string");
    assert.equal(tokens.length, 1);
    for (const response of responses) {
      assert.equal(JSON.stringify(response.body.result).includes(tokens[0]), false);
    }
    assert.equal(h.gateway.devices.get("phone")?.rotationPending, true);
    // The old credential remains usable until the new one is actually presented.
    assert.equal(
      (await h.device("health", { status: "idle" }, "old-concurrent-rotation-token")).status,
      200,
    );
  } finally {
    await h.close();
  }
});

test("local CLI lists, pairs, renames, rotates, and revokes without printing existing tokens or hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-gateway-cli-"));
  const dbPath = join(dir, "memory.db");
  const staticToken = "cli-static-token-must-not-print";
  const setup = new SqliteDeviceStore(dbPath);
  try {
    setup.importStaticDevices(
      { tokens: { [staticToken]: "cli-agent" }, agents: [staticDevice("cli-agent")] },
      1_000,
    );
  } finally {
    setup.close();
  }
  function run(args, env = { ...process.env, DSH_HOME: join(dir, "unused-home") }) {
    return spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env,
    });
  }
  try {
    const list = run(["--db", dbPath, "list"]);
    assert.equal(list.status, 0, list.stderr);
    assert.match(list.stdout, /cli-agent/);
    assert.equal(list.stdout.includes(staticToken), false);
    assert.equal(list.stdout.includes(sha256(staticToken)), false);

    const pair = run(["--db", dbPath, "pair", "--label", "CLI Pixel", "--kind", "device", "--allow", "notify", "--ttl-ms", "60000"]);
    assert.equal(pair.status, 0, pair.stderr);
    const code = /pairing code: (\S+)/.exec(pair.stdout)?.[1];
    assert.ok(typeof code === "string" && code.length >= 32);
    assert.equal(pair.stdout.split(code).length - 1, 1, "the raw pairing code is printed exactly once");
    const defaultPair = run(["--db", dbPath, "--json", "pair", "--label", "CLI default"]);
    assert.equal(defaultPair.status, 0, defaultPair.stderr);
    assert.equal(JSON.parse(defaultPair.stdout).kind, "dsh");
    const listAfterPair = run(["--db", dbPath, "list"]);
    assert.equal(listAfterPair.stdout.includes(code), false);
    assert.equal(listAfterPair.stdout.includes(sha256(code)), false);

    const rename = run(["--db", dbPath, "rename", "cli-agent", "CLI Renamed"]);
    assert.equal(rename.status, 0, rename.stderr);
    assert.match(rename.stdout, /CLI Renamed/);

    const rotate = run(["--db", dbPath, "rotate", "cli-agent"]);
    assert.equal(rotate.status, 0, rotate.stderr);
    assert.match(rotate.stdout, /rotation requested/);
    assert.equal(rotate.stdout.includes("token:"), false);

    const afterRotate = run(["--db", dbPath, "--json", "list"]);
    assert.equal(afterRotate.status, 0, afterRotate.stderr);
    const devices = JSON.parse(afterRotate.stdout);
    const cliAgent = devices.find((device) => device.agentId === "cli-agent");
    assert.equal(cliAgent.label, "CLI Renamed");
    assert.equal(cliAgent.rotationRequestedAt > 0, true);
    assert.equal(JSON.stringify(devices).includes(staticToken), false);
    assert.equal(JSON.stringify(devices).includes("token_hash"), false);

    const revoke = run(["--db", dbPath, "revoke", "cli-agent", "cli test"]);
    assert.equal(revoke.status, 0, revoke.stderr);
    const afterRevoke = run(["--db", dbPath, "--json", "list"]);
    const revoked = JSON.parse(afterRevoke.stdout).find((device) => device.agentId === "cli-agent");
    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.revokeReason, "cli test");

    // Without --db the store follows DSH_HOME.
    const home = join(dir, "dsh-home");
    const homeList = run(["list"], { ...process.env, DSH_HOME: home });
    assert.equal(homeList.status, 0, homeList.stderr);
    assert.equal(homeList.stdout.includes(staticToken), false);
    const homePair = run(["pair", "--label", "Home device"], { ...process.env, DSH_HOME: home });
    assert.equal(homePair.status, 0, homePair.stderr);
    assert.equal(existsSync(join(home, "memory", "memory.db")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("device directory watchers observe owner route changes and revocation", async () => {
  const h = await harness({
    tokens: { "client1-token": "client1" },
    agents: [staticDevice("client1")],
  });
  try {
    h.setPeer(OWNER);
    const changes = [];
    const dispose = h.gateway.devices.watch("client1", (change) => changes.push(change));

    const enabled = await h.owner("POST", "route", {
      body: { agentId: "client1", enabled: true },
    });
    assert.equal(enabled.status, 200);
    await waitFor(() => changes.length > 0);

    const beforeDisable = changes.length;
    const disabled = await h.owner("POST", "route", {
      body: { agentId: "client1", enabled: false },
    });
    assert.equal(disabled.status, 200);
    await waitFor(() => changes.length > beforeDisable);

    const beforeRevoke = changes.length;
    const revoked = await h.owner("POST", "revoke", {
      body: { agentId: "client1", reason: "lost" },
    });
    assert.equal(revoked.status, 200);
    await waitFor(() => changes.length > beforeRevoke);

    const afterDispose = changes.length;
    dispose();
    await h.owner("POST", "route", { body: { agentId: "client1", enabled: true } });
    await sleep(20);
    assert.equal(changes.length, afterDispose);
  } finally {
    await h.close();
  }
});

test("owner task cancel stops a running delegation, enforces session scope, and refuses unknown/terminal tasks", async () => {
  const h = await harness({
    tokens: { "client1-token": "client1" },
    agents: [staticDevice("client1")],
  });
  const cancel = async (body, peer = OWNER) => {
    h.setPeer(peer);
    const response = await fetch(`${h.origin}/_astronexus/tasks/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  };
  try {
    assert.equal(h.routes.find((route) => route.path === "/_astronexus/tasks")?.auth, "required");

    const task = await h.gateway.tasks.submit({
      agentId: "client1",
      objective: "long running work",
      origin: "agent",
      originSessionId: "session-a",
    });
    const [envelope] = await h.gateway.tasks.claim({
      agentId: "client1",
      capacity: 1,
      now: Date.now(),
      leaseTtlMs: 60_000,
    });
    assert.equal(envelope.taskId, task.taskId);

    // A non-owner and a different session cannot stop the task.
    assert.equal((await cancel({ taskId: task.taskId }, { principal: { kind: "guest" } })).status, 403);
    const foreign = await cancel({ taskId: task.taskId, sessionId: "session-b" });
    assert.equal(foreign.status, 403);
    assert.match(foreign.body.error.message, /another session/);
    assert.equal((await h.gateway.tasks.get(task.taskId))?.state, "running");

    // Its own session stops it; the lease is released and a late report is refused.
    const stopped = await cancel({ taskId: task.taskId, reason: "user pressed stop", sessionId: "session-a" });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.ok, true);
    assert.equal(stopped.body.task.state, "cancelled");
    assert.deepEqual(stopped.body.task.outcome, { kind: "cancelled", reason: "user pressed stop" });
    assert.equal((await h.gateway.tasks.get(task.taskId))?.state, "cancelled");
    await assert.rejects(
      () => h.gateway.tasks.report(envelope.lease.leaseId, { kind: "done", summary: "late" }, Date.now()),
      /lease is not live/,
    );

    // Already-terminal and unknown tasks return explicit errors.
    const again = await cancel({ taskId: task.taskId });
    assert.equal(again.status, 409);
    assert.match(again.body.error.message, /already terminal: cancelled/);
    const unknown = await cancel({ taskId: "task-that-does-not-exist" });
    assert.equal(unknown.status, 404);
    assert.match(unknown.body.error.message, /task not found/);

    // A legacy task without an origin session is owner-cancellable without a session scope.
    const legacy = await h.gateway.tasks.submit({ agentId: "client1", objective: "legacy", origin: "agent" });
    const legacyStopped = await cancel({ taskId: legacy.taskId });
    assert.equal(legacyStopped.status, 200);
    assert.equal(legacyStopped.body.task.state, "cancelled");

    assert.equal((await cancel({})).status, 400);
    assert.equal((await cancel({ taskId: legacy.taskId, extra: true })).status, 400);
  } finally {
    await h.close();
  }
});

test("owner task get projects one safe task and validates the request", async () => {
  const h = await harness({
    tokens: { "client1-token": "client1" },
    agents: [staticDevice("client1")],
  });
  const get = async (query = "", peer = OWNER) => {
    h.setPeer(peer);
    const response = await fetch(`${h.origin}/_astronexus/tasks/get${query}`);
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
  };
  try {
    const task = await h.gateway.tasks.submit({
      agentId: "client1",
      objective: "show details",
      origin: "agent",
      originSessionId: "session-a",
      projectId: "project-a",
    });
    const ok = await get(`?taskId=${encodeURIComponent(task.taskId)}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.task.taskId, task.taskId);
    assert.equal(ok.body.task.objective, "show details");
    assert.equal(ok.body.task.originSessionId, "session-a");
    assert.equal("workspaceTarget" in ok.body.task, false);
    assert.equal("cwd" in ok.body.task, false);

    assert.equal((await get(``, { principal: { kind: "guest" } })).status, 403);
    assert.equal((await get("")).status, 400);
    assert.equal((await get("?taskId=")).status, 400);
    assert.equal(
      (await get(`?taskId=${encodeURIComponent(task.taskId)}&extra=1`)).status,
      400,
    );
    assert.equal(
      (await get(`?taskId=${encodeURIComponent(task.taskId)}&taskId=other`)).status,
      400,
    );
    assert.equal((await get("?taskId=missing")).status, 404);
  } finally {
    await h.close();
  }
});

test("owner task list filters, paginates and projects safe fields only", async () => {
  const h = await harness({
    tokens: { "client1-token": "client1", "client2-token": "client2" },
    agents: [staticDevice("client1"), staticDevice("client2")],
  });
  const list = async (query = "", peer = OWNER) => {
    h.setPeer(peer);
    const response = await fetch(`${h.origin}/_astronexus/tasks/list${query}`);
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  };
  try {
    const a = await h.gateway.tasks.submit({
      agentId: "client1",
      objective: "first",
      origin: "agent",
      originSessionId: "session-a",
    });
    const b = await h.gateway.tasks.submit({
      agentId: "client2",
      objective: "second",
      origin: "agent",
      originSessionId: "session-b",
    });
    const c = await h.gateway.tasks.submit({
      agentId: "client1",
      objective: "third",
      origin: "agent",
      originSessionId: "session-a",
    });
    await h.gateway.tasks.cancel(a.taskId, "stop", Date.now());

    const all = await list();
    assert.equal(all.status, 200);
    assert.equal(all.body.ok, true);
    assert.deepEqual(
      all.body.tasks.map((task) => task.taskId),
      [c.taskId, b.taskId, a.taskId],
    );
    const expectedKeys = [
      "agentId",
      "createdAt",
      "deadlineAt",
      "endedAt",
      "model",
      "objective",
      "origin",
      "originSessionId",
      "outcome",
      "projectId",
      "provider",
      "startedAt",
      "state",
      "taskId",
      "updatedAt",
    ];
    for (const task of all.body.tasks) {
      assert.deepEqual(Object.keys(task).sort(), expectedKeys);
      assert.equal(Object.hasOwn(task, "taskGrant"), false);
      assert.equal(Object.hasOwn(task, "workspaceTarget"), false);
    }

    const pending = await list("?states=pending");
    assert.deepEqual(
      pending.body.tasks.map((task) => task.taskId),
      [c.taskId, b.taskId],
    );
    const mixed = await list("?states=done,cancelled");
    assert.deepEqual(
      mixed.body.tasks.map((task) => task.taskId),
      [a.taskId],
    );
    const byAgent = await list("?agentId=client2");
    assert.deepEqual(
      byAgent.body.tasks.map((task) => task.taskId),
      [b.taskId],
    );
    const bySession = await list("?sessionId=session-a");
    assert.deepEqual(
      bySession.body.tasks.map((task) => task.taskId),
      [c.taskId, a.taskId],
    );
    const paged = await list("?limit=1&offset=1");
    assert.deepEqual(
      paged.body.tasks.map((task) => task.taskId),
      [b.taskId],
    );

    for (const query of [
      "?states=bogus",
      "?states=",
      "?limit=0",
      "?limit=201",
      "?limit=abc",
      "?offset=-1",
      "?agentId=",
      "?unknown=1",
      "?states=pending&states=done",
    ]) {
      const bad = await list(query);
      assert.equal(bad.status, 400, `expected 400 for ${query}`);
      assert.equal(bad.body.ok, false);
    }

    const denied = await list("", { principal: { kind: "guest" } });
    assert.equal(denied.status, 403);

    h.setPeer(OWNER);
    const wrongMethod = await fetch(`${h.origin}/_astronexus/tasks/list`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);
  } finally {
    await h.close();
  }
});

/** Pick the longest registered prefix, as the web server does. */
function matchRoute(routes, url) {
  const path = String(url ?? "").split("?")[0];
  let best;
  for (const candidate of routes) {
    if (!path.startsWith(candidate.path)) continue;
    if (best === undefined || candidate.path.length > best.path.length) best = candidate;
  }
  return best;
}
