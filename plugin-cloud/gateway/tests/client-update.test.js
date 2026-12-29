import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  OFFICIAL_CLIENT_REPOSITORY,
  clientReleaseAssetNames,
} from "@astronexus/dsh-domain/executor/client-release.ts";
import {
  CLIENT_UPDATER_AUTO_CAPABILITY,
  CLIENT_UPDATER_DESKTOP_CAPABILITY,
  CLIENT_UPDATER_MANUAL_CAPABILITY,
  CLIENT_UPDATER_V1_CAPABILITY,
} from "@astronexus/dsh-domain/executor/update-types.ts";
import { apply } from "@astronexus/dsh-plugin-gateway";

import { CLIENT_RELEASES_API_URL } from "../client-releases.js";

const EXECUTOR_PATH = "/_astronexus/executor";
const OWNER_PATH = "/_astronexus/devices";
const OWNER = { principal: { kind: "owner" } };
const KEY_ID = "astronexus-client-test";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function responseJson(value) {
  const body = Buffer.from(JSON.stringify(value));
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === "content-length" ? String(body.length) : null) },
    arrayBuffer: async () => body,
    json: async () => value,
  };
}

function responseBytes(bytes) {
  const body = Buffer.from(bytes);
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === "content-length" ? String(body.length) : null) },
    arrayBuffer: async () => body,
    json: async () => {
      throw new Error("not json");
    },
  };
}

function releaseFixture(version = "0.2.1", options = {}) {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  const rawPublicKey = spki.subarray(spki.length - 32);
  const tag = `client-v${version}`;
  const tarballBytes = Buffer.from(options.tarballText ?? `tarball-${version}`);
  const manifest = {
    schemaVersion: 2,
    line: "client",
    product: "AstroNexus Client Agent",
    version,
    tag,
    channel: "stable",
    prerelease: false,
    distribution: "github-release",
    package: {
      name: "@astronexus/dsh-client-agent",
      version,
      tarball: `astronexus-client-${version}.tgz`,
      url: `https://github.com/${OFFICIAL_CLIENT_REPOSITORY}/releases/download/${tag}/astronexus-client-${version}.tgz`,
      sha256: sha256(tarballBytes),
      size: tarballBytes.length,
      private: true,
    },
    dsh: { compatibility: "^0.3.0-rc.2", validated: "0.3.0-rc.4", node: ">=24" },
    minimumClientVersion: "0.2.0",
    requiresUpdater: true,
    source: {
      repository: OFFICIAL_CLIENT_REPOSITORY,
      commit: "c".repeat(40),
      ref: `refs/tags/${tag}`,
    },
    signing: { keyId: KEY_ID, algorithm: "ed25519" },
    generatedAt: "2026-12-28T00:00:00Z",
    ...(options.manifestOverrides ?? {}),
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const signature = sign(null, manifestBytes, pair.privateKey);
  const signatureBytes = Buffer.from(`${signature.toString("base64")}\n`, "utf8");
  if (options.tamperSignature === true) signatureBytes[0] = signatureBytes[0] === 0x41 ? 0x42 : 0x41;
  const names = clientReleaseAssetNames(version);
  const keys = [{ keyId: KEY_ID, publicKey: rawPublicKey.toString("base64") }];
  const fetchImpl = async (url) => {
    if (url === CLIENT_RELEASES_API_URL) {
      return responseJson([
        {
          tag_name: tag,
          draft: false,
          prerelease: false,
          assets: [
            { name: names.manifest },
            { name: names.signature },
            { name: names.tarball },
          ],
        },
      ]);
    }
    if (url === names.manifestUrl) return responseBytes(manifestBytes);
    if (url === names.signatureUrl) return responseBytes(signatureBytes);
    if (url === names.tarballUrl) return responseBytes(tarballBytes);
    return {
      ok: false,
      status: 404,
      headers: { get: () => null },
      arrayBuffer: async () => Buffer.alloc(0),
      json: async () => ({}),
    };
  };
  return { version, manifest, manifestBytes, signatureBytes, tarballBytes, keys, fetchImpl, names };
}

function staticDevice(agentId, overrides = {}) {
  return {
    agentId,
    kind: "dsh",
    label: agentId,
    declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_AUTO_CAPABILITY],
    allow: [],
    version: "0.2.0",
    dshVersion: "0.3.0-rc.4",
    ...overrides,
  };
}

async function harness(options = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "astronexus-client-update-"));
  const dbPath = options.dbPath ?? join(dir, "memory.db");
  const routes = [];
  const disposers = [];
  const tools = new Map();
  const hooks = {};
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
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    on(event, listener) {
      (hooks[event] ??= []).push(listener);
      return () => {
        const index = hooks[event]?.indexOf(listener) ?? -1;
        if (index >= 0) hooks[event].splice(index, 1);
      };
    },
  };
  apply(ctx, {
    dbPath,
    path: EXECUTOR_PATH,
    tokens: options.tokens ?? {},
    agents: options.agents ?? [],
    leaseTtlMs: 60_000,
    pullTimeoutMs: options.pullTimeoutMs ?? 100,
    updateWaitTimeoutMs: options.updateWaitTimeoutMs ?? 100,
    pollMs: options.pollMs ?? 20,
    staleAfterMs: 5 * 60 * 1000,
    reapIntervalMs: 100_000,
    rotationGraceMs: 60_000,
    deviceStreamPollMs: 5,
    deviceStreamHeartbeatMs: 100_000,
    updateJobTtlMs: options.updateJobTtlMs ?? 60_000,
    clientReleaseSigningKeys: options.clientReleaseSigningKeys,
    clientReleaseFetch: options.clientReleaseFetch,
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
  async function device(method, body = {}, token = undefined) {
    const response = await fetch(`${origin}${EXECUTOR_PATH}/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  }
  async function owner(method, route, request = {}) {
    const response = await fetch(`${origin}${OWNER_PATH}/${route}`, {
      method,
      headers: { "content-type": "application/json", ...(request.headers ?? {}) },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text), text };
  }
  return {
    dir,
    dbPath,
    routes,
    tools,
    hooks,
    gateway,
    origin,
    setPeer(peer) {
      currentPeer = peer;
    },
    device,
    owner,
    async close() {
      if (closed) return;
      closed = true;
      for (const disposer of disposers.reverse()) {
        try {
          disposer();
        } catch {
          // Keep closing every registration.
        }
      }
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      if (options.cleanup !== false) rmSync(dir, { recursive: true, force: true });
    },
  };
}

function matchRoute(routes, pathname) {
  for (const route of routes) {
    if (route.kind === "prefix") {
      if (pathname === route.path || pathname.startsWith(`${route.path}/`)) return route;
    } else if (pathname === route.path) {
      return route;
    }
  }
  return undefined;
}

async function refresh(h, body = {}) {
  return h.owner("POST", "client-releases-refresh", { body });
}

async function createUpdate(h, agentId, targetVersion = "0.2.1") {
  return h.owner("POST", "update", { body: { agentId, targetVersion } });
}

test("owner API refreshes the verified catalog, creates jobs, scopes tokens, and confirms success only by hello", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1", { dshVersion: undefined })],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    // Owner-only: no peer, a guest, and a device bearer token are all refused.
    h.setPeer(undefined);
    assert.equal((await h.owner("GET", "client-releases")).status, 403);
    assert.equal((await h.owner("GET", "update-status")).status, 403);
    assert.equal((await h.owner("GET", "update-audit")).status, 403);
    h.setPeer({ principal: { kind: "guest" } });
    assert.equal((await h.owner("POST", "update", { body: { agentId: "client1", targetVersion: "0.2.1" } })).status, 403);
    assert.equal((await h.owner("POST", "update-cancel", { body: { jobId: "x" } })).status, 403);
    assert.equal(
      (
        await h.owner("GET", "client-releases", {
          headers: { authorization: "Bearer device-token-client1" },
        })
      ).status,
      403,
    );

    h.setPeer(OWNER);
    // The DSH version is persisted from hello (the client does not send it in enroll for
    // compatibility with cloud 0.2.3).
    const initialHello = await h.device(
      "hello",
      {
        kind: "dsh",
        declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_AUTO_CAPABILITY],
        version: "0.2.0",
        dshVersion: "0.3.0-rc.4",
      },
      "device-token-client1",
    );
    assert.equal(initialHello.status, 200);
    // Request bodies cannot supply a URL/repo/channel/command/profile.
    assert.equal((await refresh(h, { url: "https://evil.example/release.tgz" })).status, 400);
    assert.equal((await refresh(h, {})).status, 200);
    const catalog = await h.owner("GET", "client-releases");
    assert.equal(catalog.status, 200);
    assert.equal(catalog.body.releases.length, 1);
    assert.equal(catalog.body.releases[0].version, "0.2.1");
    assert.equal(catalog.body.releases[0].sourceRepository, OFFICIAL_CLIENT_REPOSITORY);
    assert.equal(catalog.body.releases[0].packageUrl, fixture.names.tarballUrl);
    assert.equal(catalog.text.includes("PRIVATE KEY"), false);

    const created = await createUpdate(h, "client1");
    assert.equal(created.status, 200);
    assert.equal(created.body.job.state, "pending");
    const jobId = created.body.job.jobId;

    // Device list/SSE summary is safe and includes the active job.
    const list = await h.owner("GET", "list");
    const listed = list.body.devices.find((device) => device.agentId === "client1");
    assert.equal(listed.update.supported, "auto");
    assert.equal(listed.update.currentVersion, "0.2.0");
    assert.equal(listed.update.dshVersion, "0.3.0-rc.4");
    assert.equal(listed.update.state, "pending");
    assert.equal(listed.update.jobId, jobId);
    assert.equal(list.text.includes("reportToken"), false);

    const offer = await h.device("update-wait", {}, "device-token-client1");
    assert.equal(offer.status, 200);
    const job = offer.body.result.job;
    assert.ok(job, "idle device should receive the pending job");
    assert.equal(job.jobId, jobId);
    assert.equal(job.targetVersion, "0.2.1");
    assert.ok(job.reportToken.length >= 32);
    assert.equal(JSON.stringify(job).includes("http"), false);
    assert.equal(JSON.stringify(job).includes("command"), false);
    assert.equal(JSON.stringify(job).includes("profile"), false);
    const reportToken = job.reportToken;
    assert.equal(
      (await h.device("update-wait", { url: "https://evil.example/x" }, "device-token-client1")).status,
      400,
    );
    assert.equal(
      (await h.device("update-report", { jobId, state: "accepted", url: "https://evil.example/x" }, reportToken))
        .status,
      400,
    );

    // Job token scope: device tokens never reach report/status, and a job token never reaches
    // device methods. A job token is also bound to its own jobId.
    assert.equal(
      (await h.device("update-report", { jobId, state: "accepted" }, "device-token-client1")).status,
      401,
    );
    assert.equal(
      (await h.device("update-report", { jobId, state: "accepted" }, reportToken)).status,
      200,
    );
    assert.equal(
      (await h.device("update-report", { jobId: "other-job", state: "failed" }, reportToken)).status,
      401,
    );
    assert.equal((await h.device("hello", { kind: "dsh", declared: [] }, reportToken)).status, 401);
    assert.equal((await h.device("update-wait", {}, reportToken)).status, 401);
    assert.equal((await h.device("pull", { capacity: 1 }, reportToken)).status, 401);

    const status = await h.device("update-status", { jobId }, reportToken);
    assert.equal(status.status, 200);
    assert.equal(status.body.result.state, "accepted");
    assert.equal(status.body.result.action, "continue");
    assert.equal(status.body.result.targetVersion, "0.2.1");
    assert.equal(JSON.stringify(status.body).includes("reportToken"), false);
    // The job token already binds the job; the body id is optional.
    const implicitStatus = await h.device("update-status", {}, reportToken);
    assert.equal(implicitStatus.status, 200);
    assert.equal(implicitStatus.body.result.state, "accepted");

    for (const state of ["downloading", "verified", "installing", "restart_pending"]) {
      const report = await h.device("update-report", { jobId, state }, reportToken);
      assert.equal(report.status, 200);
      assert.equal(report.body.result.state, state);
    }
    // A helper cannot declare success; only the new hello can.
    assert.equal(
      (await h.device("update-report", { jobId, state: "succeeded" }, reportToken)).status,
      400,
    );
    assert.equal(
      (await h.owner("GET", "update-status?jobId=" + encodeURIComponent(jobId))).body.job.state,
      "restart_pending",
    );

    const hello = await h.device(
      "hello",
      {
        kind: "dsh",
        declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_AUTO_CAPABILITY],
        version: "0.2.1",
      },
      "device-token-client1",
    );
    assert.equal(hello.status, 200);
    const succeeded = await h.owner("GET", "update-status?jobId=" + encodeURIComponent(jobId));
    assert.equal(succeeded.body.job.state, "succeeded");
    assert.equal(succeeded.body.job.reason, "hello-target-version");

    const audit = await h.owner("GET", "update-audit?jobId=" + encodeURIComponent(jobId));
    assert.equal(audit.status, 200);
    assert.ok(audit.body.audit.some((row) => row.toState === "succeeded" && row.outcome === "success"));
    assert.ok(audit.body.audit.some((row) => row.toState === "offered"));
    assert.equal(JSON.stringify(audit.body).includes(reportToken), false);

    // No downgrade / already-current refusal after success.
    const again = await createUpdate(h, "client1");
    assert.equal(again.status, 400);
    assert.equal(again.body.error.code, "already-current");
  } finally {
    await h.close();
  }
});

test("an active job drains pull and update-wait refuses to offer while a task lease is live", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    assert.equal((await createUpdate(h, "client1")).status, 200);

    // Pull stops claiming new tasks while the job is active.
    await h.gateway.tasks.submit({ agentId: "client1", objective: "queued during update" });
    const drained = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.equal(drained.status, 200);
    assert.deepEqual(drained.body.result.tasks, []);

    // A live lease blocks the offer. Claim directly to simulate work that started before the job.
    const claimed = await h.gateway.tasks.claim({
      agentId: "client1",
      capacity: 1,
      now: Date.now(),
      leaseTtlMs: 60_000,
    });
    assert.equal(claimed.length, 1);
    const blocked = await h.device("update-wait", {}, "device-token-client1");
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.result.job, null);
    await h.gateway.tasks.report(
      claimed[0].lease.leaseId,
      { kind: "done", summary: "finished" },
      Date.now(),
    );
    await h.gateway.tasks.submit({ agentId: "client1", objective: "queued after the lease" });

    // Once the lease is released, the job is offered and pull remains drained.
    const offer = await h.device("update-wait", {}, "device-token-client1");
    assert.ok(offer.body.result.job);
    const stillDrained = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.deepEqual(stillDrained.body.result.tasks, []);

    // Cancelling the offered job releases the drain so the queued task can run again.
    const cancelled = await h.owner("POST", "update-cancel", {
      body: { jobId: offer.body.result.job.jobId, reason: "not now" },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.job.state, "cancelled");
    const resumed = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.equal(resumed.body.result.tasks.length, 1);
  } finally {
    await h.close();
  }
});

test("legacy/desktop/manual/incompatible/downgrade requests are refused and audited; cancel is pre-acceptance only", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-normal": "normal" },
    agents: [
      staticDevice("legacy", { declared: [], version: "0.1.6" }),
      staticDevice("desktop", {
        declared: [
          CLIENT_UPDATER_V1_CAPABILITY,
          CLIENT_UPDATER_AUTO_CAPABILITY,
          CLIENT_UPDATER_DESKTOP_CAPABILITY,
        ],
      }),
      staticDevice("manual", {
        declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_MANUAL_CAPABILITY],
      }),
      staticDevice("incompatible", { dshVersion: "0.2.9" }),
      staticDevice("newer", { version: "0.2.2" }),
      staticDevice("normal"),
    ],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);

    const expected = [
      ["legacy", "legacy-client"],
      ["desktop", "desktop-manual"],
      ["manual", "manual-only"],
      ["incompatible", "dsh-incompatible"],
      ["newer", "downgrade"],
    ];
    for (const [agentId, code] of expected) {
      const response = await createUpdate(h, agentId);
      assert.equal(response.status, 400, `${agentId} should be refused`);
      assert.equal(response.body.error.code, code);
      const audit = await h.owner("GET", `update-audit?agentId=${encodeURIComponent(agentId)}`);
      assert.ok(
        audit.body.audit.some((row) => row.outcome === "rejected" && row.reason === code),
        `${agentId} refusal should be audited`,
      );
    }
    const missing = await createUpdate(h, "normal", "9.9.9");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "release-not-found");

    // Bodies carrying a URL/command/profile/sha256/manifest are rejected outright.
    for (const extra of [
      { url: "https://evil.example/x.tgz" },
      { command: "sh -c evil" },
      { profile: "desktop" },
      { sha256: "a".repeat(64) },
      { manifest: {} },
    ]) {
      const response = await h.owner("POST", "update", {
        body: { agentId: "normal", targetVersion: "0.2.1", ...extra },
      });
      assert.equal(response.status, 400);
      assert.match(response.body.error.message, /unexpected field/);
    }

    // Cancel before acceptance succeeds; after acceptance it is refused and audited.
    const first = await createUpdate(h, "normal");
    assert.equal(first.status, 200);
    const cancelled = await h.owner("POST", "update-cancel", {
      body: { jobId: first.body.job.jobId, reason: "not now" },
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.job.state, "cancelled");

    const second = await createUpdate(h, "normal");
    const offer = await h.device("update-wait", {}, "device-token-normal");
    const job = offer.body.result.job;
    assert.ok(job);
    const accepted = await h.device(
      "update-report",
      { jobId: job.jobId, state: "accepted" },
      job.reportToken,
    );
    assert.equal(accepted.status, 200);
    const late = await h.owner("POST", "update-cancel", { body: { jobId: job.jobId } });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, "cancel-after-acceptance");
    const audit = await h.owner("GET", `update-audit?jobId=${encodeURIComponent(job.jobId)}`);
    assert.ok(
      audit.body.audit.some(
        (row) => row.outcome === "rejected" && row.reason === "cancel-after-acceptance",
      ),
    );
    assert.equal(second.status, 200);
  } finally {
    await h.close();
  }
});

test("catalog refresh fails closed on missing keys and invalid signatures", async () => {
  const fixture = releaseFixture();
  const noKeys = await harness({
    agents: [staticDevice("client1")],
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    noKeys.setPeer(OWNER);
    const response = await refresh(noKeys, {});
    assert.equal(response.status, 502);
    assert.equal(response.body.error.code, "no-signing-keys");
    const catalog = await noKeys.owner("GET", "client-releases");
    assert.deepEqual(catalog.body.releases, []);
    const audit = await noKeys.owner("GET", "update-audit");
    assert.ok(audit.body.audit.some((row) => row.outcome === "failure"));
  } finally {
    await noKeys.close();
  }

  const badSignature = releaseFixture("0.2.1", { tamperSignature: true });
  const h = await harness({
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: badSignature.keys,
    clientReleaseFetch: badSignature.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    const response = await refresh(h, {});
    assert.equal(response.status, 200);
    assert.equal(response.body.added, 0);
    assert.equal(response.body.releases.length, 0);
    assert.ok(response.body.errors.some((error) => error.code === "invalid-signature"));
    const catalog = await h.owner("GET", "client-releases");
    assert.deepEqual(catalog.body.releases, []);
  } finally {
    await h.close();
  }
});

class FakeStreamResponse extends EventEmitter {
  constructor() {
    super();
    this.status = 0;
    this.headers = {};
    this.chunks = [];
    this.writableEnded = false;
  }
  writeHead(status, headers = {}) {
    this.status = status;
    this.headers = { ...headers };
  }
  write(chunk) {
    if (this.writableEnded) return false;
    this.chunks.push(String(chunk));
    return true;
  }
  end(body) {
    if (body !== undefined) this.chunks.push(String(body));
    this.writableEnded = true;
    this.emit("finish");
    return this;
  }
  get text() {
    return this.chunks.join("");
  }
}

test("owner SSE device snapshot carries the safe update summary", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const created = await createUpdate(h, "client1");
    assert.equal(created.status, 200);
    const route = h.routes.find((candidate) => candidate.path === OWNER_PATH);
    assert.ok(route);
    const res = new FakeStreamResponse();
    await route.handler(
      { url: `${OWNER_PATH}/stream`, method: "GET" },
      res,
      OWNER,
    );
    assert.equal(res.status, 200);
    const frame = res.text
      .split("\n\n")
      .find((candidate) => candidate.startsWith("event: devices\n"));
    assert.ok(frame);
    const snapshot = JSON.parse(frame.slice(frame.indexOf("data: ") + 6));
    const device = snapshot.devices.find((candidate) => candidate.agentId === "client1");
    assert.equal(device.update.supported, "auto");
    assert.equal(device.update.currentVersion, "0.2.0");
    assert.equal(device.update.state, "pending");
    assert.equal(device.update.jobId, created.body.job.jobId);
    assert.equal(res.text.includes("reportToken"), false);
    res.emit("close");
  } finally {
    await h.close();
  }
});

function rootExec(header = {}) {
  return {
    signal: { throwIfAborted() {} },
    agent: {
      id: "root-session",
      session: {
        id: "root-session",
        header: { id: "root-session", isSeeded: false, ...header },
      },
    },
  };
}

function childExec(header = {}) {
  return {
    signal: { throwIfAborted() {} },
    agent: {
      id: "child-session",
      session: {
        id: "child-session",
        header: { id: "child-session", isSeeded: false, ...header },
      },
    },
  };
}

function preExecuteOf(h) {
  return h.hooks["tools/pre-execute"]?.[0];
}

test("registers the five client update tools and asks only for mutating calls", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    assert.deepEqual(
      [...h.tools.keys()].sort(),
      [
        "client_release_list",
        "client_update",
        "client_update_audit",
        "client_update_cancel",
        "client_update_status",
      ],
    );
    const preExecute = preExecuteOf(h);
    assert.equal(typeof preExecute, "function");
    const allowNext = async () => ({ kind: "allow" });
    for (const name of ["client_release_list", "client_update_status", "client_update_audit"]) {
      const decision = await preExecute({ name, arguments: {} }, allowNext);
      assert.equal(decision.kind, "allow", `${name} must not require approval`);
    }
    const updateAsk = await preExecute(
      {
        name: "client_update",
        arguments: { agentId: "client1", targetVersion: "0.2.1" },
        agent: rootExec().agent,
      },
      allowNext,
    );
    assert.equal(updateAsk.kind, "ask");
    assert.match(updateAsk.reason, /client1/);
    assert.match(updateAsk.reason, /0\.2\.1/);
    assert.match(updateAsk.reason, /verified official catalog/);
    assert.match(updateAsk.displayReason.en, /client1/);
    assert.match(updateAsk.displayReason.zh, /client1/);
    const cancelAsk = await preExecute(
      {
        name: "client_update_cancel",
        arguments: { jobId: "update-123", reason: "not now" },
        agent: rootExec().agent,
      },
      allowNext,
    );
    assert.equal(cancelAsk.kind, "ask");
    assert.match(cancelAsk.reason, /update-123/);
    assert.match(cancelAsk.reason, /not now/);
    assert.match(cancelAsk.displayReason.en, /Only jobs not yet accepted/);
    assert.match(cancelAsk.displayReason.zh, /尚未接受/);
    const unrelated = await preExecute({ name: "workspace_roots", arguments: {} }, allowNext);
    assert.equal(unrelated.kind, "allow");
  } finally {
    await h.close();
  }
});

test("read-only update tools expose the verified catalog, safe status, and audit without secrets", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const releases = await h.tools.get("client_release_list").execute({}, {});
    assert.equal(releases.releases.length, 1);
    assert.equal(releases.releases[0].version, "0.2.1");
    assert.equal(releases.releases[0].sourceRepository, OFFICIAL_CLIENT_REPOSITORY);
    assert.equal(releases.refreshedAt > 0, true);
    assert.equal(releases.truncated, false);
    const releaseText = JSON.stringify(releases);
    assert.equal(releaseText.includes("packageUrl"), false);
    assert.equal(releaseText.includes("manifestText"), false);
    assert.equal(releaseText.includes("http"), false);
    assert.equal(releaseText.includes("reportToken"), false);

    // Read-only tools work without an agent/session and without approval.
    const emptyStatus = await h.tools.get("client_update_status").execute({}, {});
    assert.deepEqual(emptyStatus.jobs, []);
    assert.equal(emptyStatus.job, null);
    assert.equal(emptyStatus.found, false);
    const emptyAudit = await h.tools.get("client_update_audit").execute({}, {});
    assert.ok(emptyAudit.audit.some((row) => row.outcome === "success" && row.reason?.includes("added=1")));

    const created = await h.tools
      .get("client_update")
      .execute({ agentId: "client1", targetVersion: "0.2.1" }, rootExec());
    assert.equal(created.job.state, "pending");
    assert.equal(created.job.action, "wait");
    assert.equal(created.job.targetVersion, "0.2.1");

    const byJob = await h.tools.get("client_update_status").execute({ jobId: created.job.jobId }, {});
    assert.equal(byJob.found, true);
    assert.equal(byJob.job.jobId, created.job.jobId);
    assert.equal(byJob.jobs.length, 1);
    const byAgent = await h.tools.get("client_update_status").execute({ agentId: "client1" }, {});
    assert.equal(byAgent.jobs.length, 1);
    assert.equal(byAgent.jobs[0].agentId, "client1");
    const allJobs = await h.tools.get("client_update_status").execute({ limit: 1 }, {});
    assert.equal(allJobs.jobs.length, 1);
    assert.equal(allJobs.truncated, false);

    const audit = await h.tools.get("client_update_audit").execute({ jobId: created.job.jobId }, {});
    assert.ok(audit.audit.some((row) => row.toState === "pending" && row.outcome === "accepted"));
    const limitedAudit = await h.tools.get("client_update_audit").execute({ limit: 1 }, {});
    assert.equal(limitedAudit.audit.length, 1);
    assert.equal(limitedAudit.truncated, true);

    // Offering hands the raw report token to the device only; status/audit must never show it.
    const offer = await h.device("update-wait", {}, "device-token-client1");
    const reportToken = offer.body.result.job.reportToken;
    assert.ok(reportToken.length >= 32);
    const afterOfferStatus = await h.tools
      .get("client_update_status")
      .execute({ jobId: created.job.jobId }, {});
    const afterOfferAudit = await h.tools
      .get("client_update_audit")
      .execute({ jobId: created.job.jobId }, {});
    assert.equal(JSON.stringify(afterOfferStatus).includes(reportToken), false);
    assert.equal(JSON.stringify(afterOfferStatus).includes("reportToken"), false);
    assert.equal(JSON.stringify(afterOfferAudit).includes(reportToken), false);
    assert.equal(JSON.stringify(afterOfferAudit).includes("reportToken"), false);
  } finally {
    await h.close();
  }
});

test("mutating update tools ask the owner and fail closed without an answerer or root session", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const preExecute = preExecuteOf(h);
    const allowNext = async () => ({ kind: "allow" });

    // The approval seam resolves `ask` only through an owner answerer. With no answerer (or a
    // rejected/cancelled approval) DSH denies before the body; the gateway must never emit
    // `allow` for a mutating update call, and a direct call without the root session fails.
    const noAnswerer = await preExecute(
      {
        name: "client_update",
        arguments: { agentId: "client1", targetVersion: "0.2.1" },
        agent: rootExec().agent,
      },
      allowNext,
    );
    assert.equal(noAnswerer.kind, "ask");
    assert.notEqual(noAnswerer.kind, "allow");

    await assert.rejects(
      () =>
        h.tools
          .get("client_update")
          .execute({ agentId: "client1", targetVersion: "0.2.1" }, {}),
      /owner root session/,
    );
    await assert.rejects(
      () => h.tools.get("client_update_cancel").execute({ jobId: "update-x" }, {}),
      /owner root session/,
    );
    const status = await h.tools.get("client_update_status").execute({}, {});
    assert.deepEqual(status.jobs, []);
    const audit = await h.tools.get("client_update_audit").execute({}, {});
    assert.equal(audit.audit.some((row) => row.toState === "pending"), false);
  } finally {
    await h.close();
  }
});

test("client_update requires the root session and rejects child/subagent sessions", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const update = h.tools.get("client_update");
    const cancel = h.tools.get("client_update_cancel");
    const args = { agentId: "client1", targetVersion: "0.2.1" };

    await assert.rejects(
      () => update.execute(args, childExec({ origin: "subagent", parentSession: "root-session" })),
      /owner root session/,
    );
    await assert.rejects(
      () => update.execute(args, childExec({ parentSession: "root-session" })),
      /owner root session/,
    );
    await assert.rejects(
      () => update.execute(args, childExec({ isSeeded: true })),
      /owner root session/,
    );
    await assert.rejects(
      () => update.execute(args, childExec({ origin: "side" })),
      /owner root session/,
    );
    await assert.rejects(
      () => update.execute(args, childExec({ origin: "rewind" })),
      /owner root session/,
    );
    await assert.rejects(
      () => update.execute(args, childExec({ delegationDepth: 1 })),
      /owner root session/,
    );
    await assert.rejects(
      () => cancel.execute({ jobId: "update-x" }, childExec({ origin: "subagent", parentSession: "root-session" })),
      /owner root session/,
    );
    const status = await h.tools.get("client_update_status").execute({}, {});
    assert.deepEqual(status.jobs, []);

    // A genuine root session (no child metadata) succeeds.
    const created = await update.execute(args, rootExec());
    assert.equal(created.job.state, "pending");
    assert.equal(created.job.agentId, "client1");
  } finally {
    await h.close();
  }
});

test("client_update validates the official catalog target and refuses legacy/manual/desktop devices", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [
      staticDevice("legacy", { declared: [], version: "0.1.6" }),
      staticDevice("manual", {
        declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_MANUAL_CAPABILITY],
      }),
      staticDevice("desktop", {
        declared: [
          CLIENT_UPDATER_V1_CAPABILITY,
          CLIENT_UPDATER_AUTO_CAPABILITY,
          CLIENT_UPDATER_DESKTOP_CAPABILITY,
        ],
      }),
      staticDevice("client1"),
    ],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const update = h.tools.get("client_update");
    const exec = rootExec();

    await assert.rejects(
      () => update.execute({ agentId: "legacy", targetVersion: "0.2.1" }, exec),
      /no updater capability/,
    );
    await assert.rejects(
      () => update.execute({ agentId: "manual", targetVersion: "0.2.1" }, exec),
      /manual updates/,
    );
    await assert.rejects(
      () => update.execute({ agentId: "desktop", targetVersion: "0.2.1" }, exec),
      /DSH Desktop/,
    );
    await assert.rejects(
      () => update.execute({ agentId: "client1", targetVersion: "9.9.9" }, exec),
      /not in the verified release catalog/,
    );
    await assert.rejects(
      () => update.execute({ agentId: "missing", targetVersion: "0.2.1" }, exec),
      /device not found/,
    );

    // Bodies carrying a URL/command/profile/sha256/manifest are rejected before any store call.
    for (const extra of [
      { url: "https://evil.example/x.tgz" },
      { command: "sh -c evil" },
      { profile: "desktop" },
      { sha256: "a".repeat(64) },
      { manifest: {} },
    ]) {
      await assert.rejects(
        () => update.execute({ agentId: "client1", targetVersion: "0.2.1", ...extra }, exec),
        /unexpected field/,
      );
    }
    const status = await h.tools.get("client_update_status").execute({}, {});
    assert.deepEqual(status.jobs, [], "refusals and unexpected fields must not create a job");
    const audit = await h.tools.get("client_update_audit").execute({}, {});
    for (const reason of [
      "legacy-client",
      "manual-only",
      "desktop-manual",
      "release-not-in-catalog",
    ]) {
      assert.ok(
        audit.audit.some((row) => row.outcome === "rejected" && row.reason === reason),
        `${reason} refusal must be audited`,
      );
    }
  } finally {
    await h.close();
  }
});

test("a tool-created update drains pull and waits for a running task before offering", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const created = await h.tools
      .get("client_update")
      .execute({ agentId: "client1", targetVersion: "0.2.1" }, rootExec());
    assert.equal(created.job.state, "pending");

    await h.gateway.tasks.submit({ agentId: "client1", objective: "queued during update" });
    const drained = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.equal(drained.status, 200);
    assert.deepEqual(drained.body.result.tasks, []);

    // A running lease blocks the offer even though the job exists.
    const claimed = await h.gateway.tasks.claim({
      agentId: "client1",
      capacity: 1,
      now: Date.now(),
      leaseTtlMs: 60_000,
    });
    assert.equal(claimed.length, 1);
    const blocked = await h.device("update-wait", {}, "device-token-client1");
    assert.equal(blocked.body.result.job, null);
    await h.gateway.tasks.report(
      claimed[0].lease.leaseId,
      { kind: "done", summary: "finished" },
      Date.now(),
    );
    await h.gateway.tasks.submit({ agentId: "client1", objective: "queued after the lease" });

    const offered = await h.device("update-wait", {}, "device-token-client1");
    assert.ok(offered.body.result.job);
    assert.equal(offered.body.result.job.jobId, created.job.jobId);
    const stillDrained = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.deepEqual(stillDrained.body.result.tasks, []);

    // Cancelling the offered job (through the tool) releases the drain.
    const cancelled = await h.tools
      .get("client_update_cancel")
      .execute({ jobId: created.job.jobId, reason: "not now" }, rootExec());
    assert.equal(cancelled.job.state, "cancelled");
    const resumed = await h.device("pull", { capacity: 1 }, "device-token-client1");
    assert.equal(resumed.body.result.tasks.length, 1);
  } finally {
    await h.close();
  }
});

test("client_update_cancel is pre-acceptance only and audits refusals", async () => {
  const fixture = releaseFixture();
  const h = await harness({
    tokens: { "device-token-client1": "client1" },
    agents: [staticDevice("client1")],
    clientReleaseSigningKeys: fixture.keys,
    clientReleaseFetch: fixture.fetchImpl,
  });
  try {
    h.setPeer(OWNER);
    assert.equal((await refresh(h, {})).status, 200);
    const update = h.tools.get("client_update");
    const cancel = h.tools.get("client_update_cancel");
    const exec = rootExec();

    const first = await update.execute({ agentId: "client1", targetVersion: "0.2.1" }, exec);
    const cancelled = await cancel.execute({ jobId: first.job.jobId, reason: "not now" }, exec);
    assert.equal(cancelled.job.state, "cancelled");
    const firstAudit = await h.tools
      .get("client_update_audit")
      .execute({ jobId: first.job.jobId }, {});
    assert.ok(
      firstAudit.audit.some(
        (row) =>
          row.outcome === "accepted" && row.toState === "cancelled" && row.reason === "not now",
      ),
    );

    const second = await update.execute({ agentId: "client1", targetVersion: "0.2.1" }, exec);
    const offer = await h.device("update-wait", {}, "device-token-client1");
    const job = offer.body.result.job;
    assert.equal(job.jobId, second.job.jobId);
    const accepted = await h.device(
      "update-report",
      { jobId: job.jobId, state: "accepted" },
      job.reportToken,
    );
    assert.equal(accepted.status, 200);
    await assert.rejects(
      () => cancel.execute({ jobId: job.jobId }, exec),
      /before acceptance/,
    );
    const lateAudit = await h.tools
      .get("client_update_audit")
      .execute({ jobId: job.jobId }, {});
    assert.ok(
      lateAudit.audit.some(
        (row) => row.outcome === "rejected" && row.reason === "cancel-after-acceptance",
      ),
    );
    await assert.rejects(() => cancel.execute({ jobId: "update-missing" }, exec), /not found/);
    const missingAudit = await h.tools
      .get("client_update_audit")
      .execute({ jobId: "update-missing" }, {});
    assert.ok(
      missingAudit.audit.some((row) => row.outcome === "rejected" && row.reason === "job-not-found"),
    );
  } finally {
    await h.close();
  }
});
