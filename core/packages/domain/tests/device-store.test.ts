import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

import {
  DeviceStoreError,
  SqliteDeviceStore,
  type DeviceStoreErrorCode,
  type RedeemPairingCodeResult,
} from "../executor/device-store.ts";

const T0 = 1_000_000;

function sha256(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function memoryStore(now = T0) {
  let current = now;
  const store = new SqliteDeviceStore(":memory:", { now: () => current });
  return {
    store,
    setNow: (value: number) => {
      current = value;
    },
  };
}

function assertStoreError(fn: () => unknown, code: DeviceStoreErrorCode): DeviceStoreError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof DeviceStoreError, `expected DeviceStoreError ${code}`);
  assert.equal(caught.code, code);
  return caught;
}

function columnNames(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

interface DeviceWorkerSpec {
  readonly op: "redeem" | "issueRotation";
  readonly args: unknown;
}

interface DeviceWorkerOutcome {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly code?: string;
}

/** Run store operations on separate connections in separate threads, released by one barrier. */
async function runDeviceWorkers(
  specs: readonly DeviceWorkerSpec[],
  dbPath: string,
  now = T0,
): Promise<DeviceWorkerOutcome[]> {
  const barrier = new SharedArrayBuffer(4);
  const gate = new Int32Array(barrier);
  const jobs = specs.map((spec) => {
    const worker = new Worker(new URL("./device-store.worker.mjs", import.meta.url), {
      workerData: { dbPath, now, op: spec.op, args: spec.args, barrier },
    });
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let resolveResult: (outcome: DeviceWorkerOutcome) => void = () => {};
    const result = new Promise<DeviceWorkerOutcome>((resolve) => {
      resolveResult = resolve;
    });
    worker.on("message", (message: unknown) => {
      const msg = message as {
        type?: string;
        ok?: boolean;
        result?: unknown;
        error?: string;
        code?: string;
      };
      if (msg.type === "ready") {
        resolveReady();
        return;
      }
      if (msg.type === "result") {
        resolveResult({
          ok: msg.ok === true,
          ...(msg.result === undefined ? {} : { result: msg.result }),
          ...(msg.error === undefined ? {} : { error: msg.error }),
          ...(msg.code === undefined ? {} : { code: msg.code }),
        });
      }
    });
    worker.on("error", (error) => {
      resolveReady();
      resolveResult({ ok: false, error: String(error) });
    });
    worker.on("exit", (code) => {
      if (code !== 0) {
        resolveReady();
        resolveResult({ ok: false, error: `worker exited ${code}` });
      }
    });
    return { worker, ready, result };
  });
  await Promise.all(jobs.map((job) => job.ready));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  const outcomes = await Promise.all(jobs.map((job) => job.result));
  await Promise.all(jobs.map((job) => job.worker.terminate()));
  return outcomes;
}

test("pairing codes are single-use, expire, and only their hashes are stored", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-"));
  const path = join(dir, "memory.db");
  const store = new SqliteDeviceStore(path, { now: () => T0 });
  try {
    const issued = store.createPairingCode(
      { label: "Pixel", kind: "device", allow: ["shell"], expiresInMs: 60_000 },
      T0,
    );
    assert.equal(issued.agentId, null);
    assert.equal(issued.expiresAt, T0 + 60_000);
    assert.ok(issued.code.length >= 32, "pairing code should carry high entropy");
    assert.notEqual(issued.code, sha256(issued.code));

    const raw = new DatabaseSync(path);
    try {
      const codes = raw
        .prepare("SELECT * FROM device_pairing_code")
        .all() as unknown as Record<string, unknown>[];
      assert.equal(codes.length, 1);
      assert.equal(codes[0]!["code_hash"], sha256(issued.code));
      assert.equal(JSON.stringify(codes).includes(issued.code), false);
    } finally {
      raw.close();
    }

    const redeemed = store.redeemPairingCode(
      issued.code,
      { declared: ["shell"], maxConcurrency: 2, leaseTtlMs: 1234, version: "9.9.9" },
      T0 + 1,
    );
    assert.ok(redeemed.device.agentId.startsWith("device-"));
    assert.equal(redeemed.device.label, "Pixel");
    assert.equal(redeemed.device.kind, "device");
    assert.equal(redeemed.device.status, "active");
    assert.equal(redeemed.device.source, "paired");
    assert.equal(redeemed.device.version, "9.9.9");
    assert.deepEqual(redeemed.device.declared, ["shell"]);
    assert.deepEqual(redeemed.device.allow, ["shell"]);
    assert.equal(redeemed.device.maxConcurrency, 2);
    assert.equal(redeemed.device.leaseTtlMs, 1234);
    assert.equal(redeemed.device.rotationPending, false);
    assert.equal(redeemed.token.agentId, redeemed.device.agentId);
    assert.equal(redeemed.token.expiresAt, null);
    assert.equal(redeemed.token.graceUntil, null);
    assert.ok(redeemed.token.token.length >= 32);

    const after = new DatabaseSync(path);
    try {
      const tokens = after
        .prepare("SELECT * FROM device_token")
        .all() as unknown as Record<string, unknown>[];
      assert.equal(tokens.length, 1);
      assert.equal(tokens[0]!["token_hash"], sha256(redeemed.token.token));
      assert.equal(JSON.stringify(tokens).includes(redeemed.token.token), false);
      // The safe device view must not carry the raw credential or its hash.
      const view = store.getDevice(redeemed.device.agentId, T0 + 2)!;
      const serialized = JSON.stringify(view);
      assert.equal(serialized.includes(redeemed.token.token), false);
      assert.equal(serialized.includes(sha256(redeemed.token.token)), false);
      assert.equal("token_hash" in view, false);
    } finally {
      after.close();
    }

    // A consumed code never works twice.
    assertStoreError(
      () => store.redeemPairingCode(issued.code, {}, T0 + 2),
      "pairing-code-used",
    );
    // An expired code is distinguishable from an unknown one.
    const expired = store.createPairingCode({ label: "Tablet", expiresInMs: 1_000 }, T0);
    assertStoreError(
      () => store.redeemPairingCode(expired.code, {}, T0 + 1_001),
      "pairing-code-expired",
    );
    assertStoreError(
      () => store.redeemPairingCode("not-a-real-code", {}, T0),
      "pairing-code-unknown",
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pairing code defaults to dsh, honors an explicit kind, and still rejects a kind mismatch", () => {
  const { store } = memoryStore();
  try {
    const defaulted = store.createPairingCode({ label: "Default kind" }, T0);
    assert.equal(defaulted.kind, "dsh");
    const redeemedDefault = store.redeemPairingCode(
      defaulted.code,
      { declared: ["shell"] },
      T0 + 1,
    );
    assert.equal(redeemedDefault.device.kind, "dsh");

    const explicitDevice = store.createPairingCode(
      { label: "Legacy phone", kind: "device" },
      T0,
    );
    assert.equal(explicitDevice.kind, "device");
    const redeemedDevice = store.redeemPairingCode(
      explicitDevice.code,
      { kind: "device", declared: ["notify"] },
      T0 + 2,
    );
    assert.equal(redeemedDevice.device.kind, "device");

    // A code created without a kind is not a wildcard: a contradicting report is refused, and the
    // refused attempt does not consume the code.
    const strict = store.createPairingCode({ label: "Strict kind" }, T0 + 3);
    assertStoreError(
      () => store.redeemPairingCode(strict.code, { kind: "device" }, T0 + 4),
      "pairing-kind-mismatch",
    );
    const redeemedStrict = store.redeemPairingCode(strict.code, { kind: "dsh" }, T0 + 5);
    assert.equal(redeemedStrict.device.kind, "dsh");
  } finally {
    store.close();
  }
});

test("static import is idempotent and never resurrects or overwrites existing devices", () => {
  const { store } = memoryStore();
  const alphaToken = "static-token-alpha";
  const betaToken = "static-token-beta";
  try {
    const first = store.importStaticDevices(
      {
        tokens: { [alphaToken]: "alpha", [betaToken]: "beta" },
        agents: [
          {
            agentId: "alpha",
            label: "Alpha",
            declared: ["shell"],
            allow: ["shell"],
            maxConcurrency: 2,
            leaseTtlMs: 1234,
          },
          { agentId: "beta", label: "Beta", kind: "device" },
        ],
      },
      T0,
    );
    assert.equal(first.imported.length, 2);
    assert.equal(first.tokens, 2);
    assert.deepEqual(first.skipped, []);
    assert.equal(first.imported.find((device) => device.agentId === "alpha")?.label, "Alpha");
    assert.equal(first.imported.find((device) => device.agentId === "alpha")?.source, "static");
    assert.equal(
      store.authenticateToken(alphaToken, T0 + 1).device.agentId,
      "alpha",
    );

    store.rename("alpha", "Alpha Renamed");
    store.revoke("beta", "lost", T0 + 5);

    // The same config returns after a restart: the rename, the revoked state, and the lack of
    // a token for an already-imported device must all survive.
    const second = store.importStaticDevices(
      {
        tokens: {
          [alphaToken]: "alpha",
          [betaToken]: "beta",
          "new-static-token": "alpha",
        },
        agents: [
          { agentId: "alpha", label: "Original Alpha" },
          { agentId: "beta", label: "Beta" },
        ],
      },
      T0 + 10,
    );
    assert.equal(second.imported.length, 0);
    assert.equal(second.tokens, 0);
    assert.deepEqual([...second.skipped].sort(), ["alpha", "beta"]);

    const alpha = store.getDevice("alpha", T0 + 11)!;
    assert.equal(alpha.agentId, "alpha");
    assert.equal(alpha.label, "Alpha Renamed");
    assert.equal(alpha.status, "active");
    assert.equal(alpha.source, "static");
    assert.equal(alpha.maxConcurrency, 2);
    assert.equal(alpha.leaseTtlMs, 1234);
    assert.equal(store.authenticateToken(alphaToken, T0 + 12).device.agentId, "alpha");
    assertStoreError(
      () => store.authenticateToken("new-static-token", T0 + 12),
      "token-unknown",
    );

    const beta = store.getDevice("beta", T0 + 11)!;
    assert.equal(beta.status, "revoked");
    assert.equal(beta.revokedAt, T0 + 5);
    assert.equal(beta.revokeReason, "lost");
    assertStoreError(
      () => store.authenticateToken(betaToken, T0 + 12),
      "token-revoked",
    );

    // A token-only config entry is still imported with defaults (and gets its own record).
    const gamma = store.importStaticDevices(
      { tokens: { "gamma-token": "gamma" } },
      T0 + 20,
    );
    assert.equal(gamma.imported.length, 1);
    assert.equal(gamma.imported[0]!.agentId, "gamma");
    assert.equal(gamma.imported[0]!.label, "gamma");
    assert.equal(gamma.imported[0]!.source, "static");
    assert.equal(gamma.tokens, 1);
    assert.equal(store.authenticateToken("gamma-token", T0 + 21).device.agentId, "gamma");
  } finally {
    store.close();
  }
});

test("rotation keeps the old token during grace and revokes it on first use of the new one", () => {
  const { store } = memoryStore();
  const oldToken = "rotation-old-token";
  try {
    store.importStaticDevices(
      { tokens: { [oldToken]: "alpha" }, agents: [{ agentId: "alpha", label: "Alpha" }] },
      T0,
    );
    store.requestRotation("alpha", T0 + 100);
    assert.equal(store.getDevice("alpha", T0 + 100)!.rotationRequestedAt, T0 + 100);
    assert.equal(store.getDevice("alpha", T0 + 100)!.rotationPending, false);

    const issued = store.issueRotationToken("alpha", T0 + 100, 60_000);
    assert.equal(issued.agentId, "alpha");
    assert.equal(issued.expiresAt, T0 + 60_100);
    assert.equal(issued.graceUntil, T0 + 60_100);
    assert.ok(issued.token.length >= 32);
    assert.equal(store.getDevice("alpha", T0 + 101)!.rotationPending, true);

    // Only one pending rotation token may be handed out at a time.
    assertStoreError(
      () => store.issueRotationToken("alpha", T0 + 102, 60_000),
      "rotation-pending",
    );
    // The old token still works inside the grace window.
    assert.equal(store.authenticateToken(oldToken, T0 + 101).device.agentId, "alpha");
    assert.equal(
      store.authenticateToken(oldToken, T0 + 102).token.state,
      "active",
    );

    // The new token's first successful authentication promotes it and kills the old token.
    const promoted = store.authenticateToken(issued.token, T0 + 103);
    assert.equal(promoted.rotated, true);
    assert.equal(promoted.token.state, "active");
    assert.equal(promoted.token.expiresAt, null);
    assert.equal(promoted.device.rotationPending, false);
    assert.equal(promoted.device.rotationRequestedAt, null);
    assertStoreError(
      () => store.authenticateToken(oldToken, T0 + 104),
      "token-revoked",
    );
    assert.equal(store.authenticateToken(issued.token, T0 + 105).device.agentId, "alpha");

    const view = store.getDevice("alpha", T0 + 105)!;
    assert.equal(view.tokens.length, 2);
    assert.equal(view.tokens.filter((token) => token.state === "revoked").length, 1);
    assert.equal(view.tokens.filter((token) => token.state === "active").length, 1);

    // If the new token is never used, both the old and the pending token expire at the grace
    // deadline, but the device record survives and rotation can be requested again.
    const betaOld = "beta-old-token";
    store.importStaticDevices(
      { tokens: { [betaOld]: "beta" }, agents: [{ agentId: "beta" }] },
      T0,
    );
    const betaIssued = store.issueRotationToken("beta", T0, 1_000);
    assert.equal(store.authenticateToken(betaOld, T0 + 999).device.agentId, "beta");
    assertStoreError(
      () => store.authenticateToken(betaOld, T0 + 1_000),
      "token-expired",
    );
    assertStoreError(
      () => store.authenticateToken(betaIssued.token, T0 + 1_000),
      "token-expired",
    );
    assert.equal(store.getDevice("beta", T0 + 1_000)!.rotationPending, false);

    const betaNext = store.issueRotationToken("beta", T0 + 1_000, 1_000);
    assert.equal(
      store.authenticateToken(betaNext.token, T0 + 1_001).token.state,
      "active",
    );
    assertStoreError(
      () => store.authenticateToken(betaOld, T0 + 1_002),
      "token-revoked",
    );
  } finally {
    store.close();
  }
});

test("revoke invalidates every token but keeps the device record", () => {
  const { store } = memoryStore();
  const token = "revoke-me";
  try {
    store.importStaticDevices(
      { tokens: { [token]: "alpha" }, agents: [{ agentId: "alpha", label: "Alpha" }] },
      T0,
    );
    const boundCode = store.createPairingCode(
      { label: "Alpha Again", agentId: "alpha", expiresInMs: 60_000 },
      T0,
    );

    const revoked = store.revoke("alpha", "compromised", T0 + 100);
    assert.equal(revoked.agentId, "alpha");
    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.revokedAt, T0 + 100);
    assert.equal(revoked.revokeReason, "compromised");
    assert.equal(revoked.tokens.length, 1);
    assert.equal(revoked.tokens[0]!.state, "revoked");

    assertStoreError(
      () => store.authenticateToken(token, T0 + 101),
      "token-revoked",
    );
    assertStoreError(
      () => store.requestRotation("alpha", T0 + 101),
      "device-revoked",
    );
    assertStoreError(
      () => store.issueRotationToken("alpha", T0 + 101, 60_000),
      "device-revoked",
    );
    assertStoreError(
      () => store.markHello("alpha", { declared: ["shell"] }, T0 + 101),
      "device-revoked",
    );
    // A pairing code issued before revocation must not silently undo it.
    assertStoreError(
      () => store.redeemPairingCode(boundCode.code, {}, T0 + 102),
      "pairing-code-used",
    );

    // The row is still listable and readable after revocation.
    assert.equal(store.getDevice("alpha", T0 + 103)?.status, "revoked");
    assert.equal(store.listDevices(T0 + 103).length, 1);

    // Revocation is idempotent: the first timestamp and reason are preserved.
    const again = store.revoke("alpha", "another reason", T0 + 200);
    assert.equal(again.revokedAt, T0 + 100);
    assert.equal(again.revokeReason, "compromised");
  } finally {
    store.close();
  }
});

test("delete removes the device but permanently reserves its UUID", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-delete-"));
  const dbPath = join(dir, "memory.db");
  try {
    const store = new SqliteDeviceStore(dbPath, { now: () => T0 });
    try {
      store.importStaticDevices(
        { tokens: { "delete-token": "alpha" }, agents: [{ agentId: "alpha", label: "Alpha" }] },
        T0,
      );
      store.setRouteOverride("alpha", { enabled: true, primary: true }, T0 + 1);
      const bound = store.createPairingCode(
        { agentId: "alpha", label: "Alpha again", expiresInMs: 60_000 },
        T0 + 1,
      );

      const deleted = store.delete("alpha", "owner cleanup", T0 + 2);
      assert.equal(deleted.agentId, "alpha");
      assert.equal(store.getDevice("alpha", T0 + 3), undefined);
      assert.equal(store.listDevices(T0 + 3).length, 0);
      assert.equal(store.isRetired("alpha"), true);
      assert.equal(store.listRouteOverrides().length, 0);
      assertStoreError(() => store.authenticateToken("delete-token", T0 + 3), "token-unknown");
      assertStoreError(
        () => store.redeemPairingCode(bound.code, {}, T0 + 3),
        "pairing-code-unknown",
      );
      assertStoreError(
        () => store.createPairingCode({ agentId: "alpha" }, T0 + 3),
        "device-retired",
      );

      const imported = store.importStaticDevices(
        { tokens: { "another-token": "alpha" }, agents: [{ agentId: "alpha" }] },
        T0 + 4,
      );
      assert.equal(imported.imported.length, 0);
      assert.deepEqual(imported.skipped, ["alpha"]);
    } finally {
      store.close();
    }

    const reopened = new SqliteDeviceStore(dbPath, { now: () => T0 });
    try {
      assert.equal(reopened.isRetired("alpha"), true);
      assert.equal(reopened.getDevice("alpha", T0 + 5), undefined);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rename changes the label and never the identity", () => {
  const { store, setNow } = memoryStore();
  const token = "rename-token";
  try {
    store.importStaticDevices(
      {
        tokens: { [token]: "alpha" },
        agents: [{ agentId: "alpha", label: "Alpha", allow: ["shell"] }],
      },
      T0,
    );
    setNow(T0 + 50);
    const renamed = store.rename("alpha", "Renamed Alpha");
    assert.equal(renamed.agentId, "alpha");
    assert.equal(renamed.label, "Renamed Alpha");
    assert.equal(renamed.createdAt, T0);
    assert.equal(renamed.updatedAt, T0 + 50);
    assert.deepEqual(renamed.allow, ["shell"]);
    assert.equal(store.getDevice("Renamed Alpha", T0 + 51), undefined);
    assert.equal(store.getDevice("alpha", T0 + 51)?.label, "Renamed Alpha");
    assert.equal(store.authenticateToken(token, T0 + 51).device.agentId, "alpha");
    assert.equal(store.listDevices(T0 + 51)[0]!.agentId, "alpha");
    assertStoreError(() => store.rename("missing", "Nope"), "device-not-found");
  } finally {
    store.close();
  }
});

test("re-pairing a bound agentId reactivates it without reviving old tokens", () => {
  const { store } = memoryStore();
  const oldToken = "old-bound-token";
  try {
    store.importStaticDevices(
      {
        tokens: { [oldToken]: "alpha" },
        agents: [{ agentId: "alpha", label: "Alpha", allow: ["fs.read"] }],
      },
      T0,
    );
    store.revoke("alpha", "lost", T0 + 1);

    const code = store.createPairingCode(
      { label: "Alpha Repaired", agentId: "alpha", allow: ["shell"] },
      T0 + 2,
    );
    assert.equal(code.agentId, "alpha");

    const redeemed = store.redeemPairingCode(
      code.code,
      {
        declared: ["shell"],
        maxConcurrency: 2,
        leaseTtlMs: 9_000,
        version: "2.0.0",
      },
      T0 + 3,
    );
    assert.equal(redeemed.device.agentId, "alpha");
    assert.equal(redeemed.device.label, "Alpha Repaired");
    assert.equal(redeemed.device.status, "active");
    assert.equal(redeemed.device.revokedAt, null);
    assert.equal(redeemed.device.revokeReason, null);
    assert.equal(redeemed.device.source, "paired");
    assert.equal(redeemed.device.rotationRequestedAt, null);
    assert.equal(redeemed.device.createdAt, T0);
    assert.equal(redeemed.device.version, "2.0.0");
    assert.deepEqual(redeemed.device.allow, ["shell"]);
    assert.deepEqual(redeemed.device.declared, ["shell"]);
    assert.equal(redeemed.device.maxConcurrency, 2);
    assert.equal(redeemed.device.leaseTtlMs, 9_000);

    // Re-pairing revokes everything that came before, including already-revoked rows.
    assertStoreError(
      () => store.authenticateToken(oldToken, T0 + 4),
      "token-revoked",
    );
    assert.equal(store.authenticateToken(redeemed.token.token, T0 + 4).device.agentId, "alpha");
    assert.equal(store.listDevices(T0 + 4).length, 1);
    assert.equal(redeemed.device.tokens.length, 2);
    assert.equal(
      redeemed.device.tokens.filter((token) => token.state === "revoked").length,
      1,
    );
    assert.equal(
      redeemed.device.tokens.filter((token) => token.state === "active").length,
      1,
    );
  } finally {
    store.close();
  }
});

test("markHello records presence, declared capabilities, allow, and version; markTokenUsed tracks use", () => {
  const { store } = memoryStore();
  const token = "hello-token";
  try {
    store.importStaticDevices(
      {
        tokens: { [token]: "alpha" },
        agents: [
          {
            agentId: "alpha",
            label: "Alpha",
            declared: ["shell"],
            allow: ["shell"],
            maxConcurrency: 1,
            leaseTtlMs: 1_000,
            version: "1.0.0",
          },
        ],
      },
      T0,
    );
    const authenticated = store.authenticateToken(token, T0 + 1);
    assert.equal(authenticated.token.lastUsedAt, null);

    const used = store.markTokenUsed(token, T0 + 2);
    assert.equal(used.lastUsedAt, T0 + 2);
    assert.equal(store.getDevice("alpha", T0 + 2)!.tokens[0]!.lastUsedAt, T0 + 2);

    const hello = store.markHello(
      "alpha",
      {
        kind: "device",
        declared: ["shell", "fs.read"],
        allow: ["shell", "fs.read"],
        maxConcurrency: 3,
        leaseTtlMs: 2_000,
        version: "1.2.3",
      },
      T0 + 3,
    );
    assert.equal(hello.version, "1.2.3");
    assert.equal(hello.lastSeenAt, T0 + 3);
    assert.equal(hello.updatedAt, T0 + 3);
    assert.deepEqual(hello.declared, ["shell", "fs.read"]);
    assert.deepEqual(hello.allow, ["shell", "fs.read"]);
    assert.equal(hello.maxConcurrency, 3);
    assert.equal(hello.leaseTtlMs, 2_000);

    // Absent fields mean "no news": they must not erase what is already known.
    const kept = store.markHello("alpha", { declared: ["shell"] }, T0 + 4);
    assert.equal(kept.version, "1.2.3");
    assert.deepEqual(kept.declared, ["shell"]);
    assert.deepEqual(kept.allow, ["shell", "fs.read"]);
    assert.equal(kept.maxConcurrency, 3);
    assert.equal(kept.leaseTtlMs, 2_000);
    assert.equal(kept.lastSeenAt, T0 + 4);

    assertStoreError(
      () => store.markHello("alpha", { kind: "dsh" }, T0 + 5),
      "device-kind-mismatch",
    );
  } finally {
    store.close();
  }
});

test("authentication errors distinguish unknown, revoked, and expired without leaking the raw token", () => {
  const { store } = memoryStore();
  const token = "leak-check-token";
  const unknown = "unknown-raw-token-value";
  try {
    store.importStaticDevices(
      { tokens: { [token]: "alpha" }, agents: [{ agentId: "alpha" }] },
      T0,
    );
    const unknownError = assertStoreError(
      () => store.authenticateToken(unknown, T0),
      "token-unknown",
    );
    assert.equal(unknownError.message.includes(unknown), false);
    assert.equal(unknownError.message.includes(sha256(unknown)), false);

    store.revoke("alpha", "test", T0 + 1);
    const revokedError = assertStoreError(
      () => store.authenticateToken(token, T0 + 2),
      "token-revoked",
    );
    assert.equal(revokedError.message.includes(token), false);

    store.importStaticDevices(
      { tokens: { "expiry-token": "beta" }, agents: [{ agentId: "beta" }] },
      T0,
    );
    const issued = store.issueRotationToken("beta", T0, 500);
    const expiredError = assertStoreError(
      () => store.authenticateToken(issued.token, T0 + 500),
      "token-expired",
    );
    assert.equal(expiredError.message.includes(issued.token), false);
    assert.equal(expiredError.message.includes(sha256(issued.token)), false);
  } finally {
    store.close();
  }
});

test("concurrent redemption and rotation issuance have exactly one winner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-race-"));
  const path = join(dir, "memory.db");
  const setup = new SqliteDeviceStore(path, { now: () => T0 });
  try {
    const code = setup.createPairingCode(
      { label: "Racer", expiresInMs: 60_000 },
      T0,
    );
    const redeemed = await runDeviceWorkers(
      [
        { op: "redeem", args: { code: code.code, report: {} } },
        { op: "redeem", args: { code: code.code, report: {} } },
        { op: "redeem", args: { code: code.code, report: {} } },
      ],
      path,
      T0 + 1,
    );
    const winners = redeemed.filter((outcome) => outcome.ok);
    assert.equal(
      winners.length,
      1,
      `expected one redeemer, got ${JSON.stringify(
        redeemed.map((outcome) => ({ ok: outcome.ok, code: outcome.code })),
      )}`,
    );
    for (const loser of redeemed.filter((outcome) => !outcome.ok)) {
      assert.equal(loser.code, "pairing-code-used");
    }
    const enrolled = winners[0]!.result as RedeemPairingCodeResult;
    assert.ok(enrolled.device.agentId.startsWith("device-"));
    assert.equal(setup.getDevice(enrolled.device.agentId, T0 + 2)?.status, "active");
    assert.equal(
      setup.authenticateToken(enrolled.token.token, T0 + 2).device.agentId,
      enrolled.device.agentId,
    );
    assert.equal(setup.listDevices(T0 + 2).length, 1);
    assert.equal(setup.getDevice(enrolled.device.agentId, T0 + 2)!.tokens.length, 1);

    // Two operators issuing a rotation at the same time must not produce two pending tokens.
    setup.importStaticDevices(
      {
        tokens: { "race-old-token": "rotate-race" },
        agents: [{ agentId: "rotate-race" }],
      },
      T0,
    );
    const rotations = await runDeviceWorkers(
      [
        { op: "issueRotation", args: { agentId: "rotate-race", graceMs: 60_000 } },
        { op: "issueRotation", args: { agentId: "rotate-race", graceMs: 60_000 } },
      ],
      path,
      T0 + 10,
    );
    assert.equal(
      rotations.filter((outcome) => outcome.ok).length,
      1,
      `expected one issuer, got ${JSON.stringify(
        rotations.map((outcome) => ({ ok: outcome.ok, code: outcome.code })),
      )}`,
    );
    for (const loser of rotations.filter((outcome) => !outcome.ok)) {
      assert.equal(loser.code, "rotation-pending");
    }
    const rotationView = setup.getDevice("rotate-race", T0 + 11)!;
    assert.equal(rotationView.rotationPending, true);
    assert.equal(
      rotationView.tokens.filter((token) => token.state === "pending").length,
      1,
    );
    // The old token still works during the grace window after the race resolves.
    assert.equal(
      setup.authenticateToken("race-old-token", T0 + 12).device.agentId,
      "rotate-race",
    );
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an older device schema is upgraded by guarded per-table column migration", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-device-migrate-"));
  const path = join(dir, "memory.db");
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE device (agent_id TEXT PRIMARY KEY);
    INSERT INTO device (agent_id) VALUES ('legacy');
    CREATE TABLE device_token (token_hash TEXT PRIMARY KEY);
    INSERT INTO device_token (token_hash) VALUES ('legacy-token-hash');
    CREATE TABLE unrelated (id INTEGER PRIMARY KEY, value TEXT);
    INSERT INTO unrelated (id, value) VALUES (1, 'untouched');
  `);
  legacy.close();

  const store = new SqliteDeviceStore(path, { now: () => T0 });
  try {
    const device = store.getDevice("legacy", T0)!;
    assert.equal(device.agentId, "legacy");
    assert.equal(device.label, "");
    assert.equal(device.status, "active");
    assert.equal(device.source, "paired");
    assert.equal(device.createdAt, 0);
    assert.deepEqual(device.declared, []);
    assert.deepEqual(device.allow, []);
    assert.equal(device.tokens.length, 0);

    // The old token row is fail-closed: it has no agent association and is revoked.
    const raw = new DatabaseSync(path);
    try {
      const deviceColumns = columnNames(raw, "device");
      assert.ok(deviceColumns.has("label"));
      assert.ok(deviceColumns.has("version"));
      const tokenColumns = columnNames(raw, "device_token");
      assert.ok(tokenColumns.has("agent_id"));
      assert.ok(tokenColumns.has("state"));
      const token = raw
        .prepare("SELECT state, agent_id FROM device_token WHERE token_hash = 'legacy-token-hash'")
        .get() as unknown as { state: string; agent_id: string };
      assert.equal(token.state, "revoked");
      const unrelated = raw
        .prepare("SELECT value FROM unrelated WHERE id = 1")
        .get() as unknown as { value: string };
      assert.equal(unrelated.value, "untouched");
      // No global user_version counter was touched (other stores share this file).
      const version = raw.prepare("PRAGMA user_version").get() as unknown as {
        user_version: number;
      };
      assert.equal(version.user_version, 0);
    } finally {
      raw.close();
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
