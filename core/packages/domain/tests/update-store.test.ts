import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { VerifiedClientRelease } from "../executor/client-release.ts";
import {
  SqliteUpdateStore,
  UpdateStoreError,
  type ClientReleaseRecord,
  type UpdateStoreErrorCode,
} from "../executor/update-store.ts";
import {
  CLIENT_UPDATER_AUTO_CAPABILITY,
  CLIENT_UPDATER_DESKTOP_CAPABILITY,
  CLIENT_UPDATER_MANUAL_CAPABILITY,
  CLIENT_UPDATER_V1_CAPABILITY,
  type UpdateDeviceSnapshot,
} from "../executor/update-types.ts";

const T0 = 2_000_000;

function release(version: string, overrides: Partial<VerifiedClientRelease> = {}): VerifiedClientRelease {
  const tag = `client-v${version}`;
  const sha = "a".repeat(64);
  return {
    version,
    tag,
    channel: "stable",
    product: "AstroNexus Client Agent",
    manifestText: JSON.stringify({ version, tag }),
    manifestSha256: "b".repeat(64),
    packageName: "@astronexus/dsh-client-agent",
    packageUrl: `https://github.com/Stellinora/AstroNexus/releases/download/${tag}/astronexus-client-${version}.tgz`,
    packageTarball: `astronexus-client-${version}.tgz`,
    packageSha256: sha,
    packageSize: 1234,
    dshCompatibility: "^0.3.0-rc.2",
    dshValidated: "0.3.0-rc.4",
    dshNode: ">=24",
    minimumClientVersion: "0.2.0",
    requiresUpdater: true,
    sourceRepository: "Stellinora/AstroNexus",
    sourceCommit: "c".repeat(40),
    sourceRef: `refs/tags/${tag}`,
    signingKeyId: "test-key",
    distribution: "github-release",
    generatedAt: "2026-12-28T00:00:00Z",
    ...overrides,
  };
}

function memoryStore(now = T0, jobTtlMs = 60_000) {
  let current = now;
  const store = new SqliteUpdateStore(":memory:", { now: () => current, jobTtlMs });
  store.upsertRelease(release("0.2.1"), now);
  return {
    store,
    setNow: (value: number) => {
      current = value;
    },
  };
}

function device(overrides: Partial<UpdateDeviceSnapshot> = {}): UpdateDeviceSnapshot {
  return {
    agentId: "client1",
    kind: "dsh",
    status: "active",
    version: "0.2.0",
    dshVersion: "0.3.0-rc.4",
    declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_AUTO_CAPABILITY],
    ...overrides,
  };
}

function assertStoreError(fn: () => unknown, code: UpdateStoreErrorCode): UpdateStoreError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof UpdateStoreError, `expected UpdateStoreError ${code}`);
  assert.equal(caught.code, code);
  return caught;
}

function request(store: SqliteUpdateStore, overrides: Partial<UpdateDeviceSnapshot> = {}, now = T0) {
  return store.requestUpdate({
    actor: "owner",
    device: device(overrides),
    targetVersion: "0.2.1",
    now,
  });
}

test("verified releases are stored, listed, and immutable per version", () => {
  const store = new SqliteUpdateStore(":memory:", { now: () => T0 });
  try {
    const first = store.upsertRelease(release("0.2.1"), T0);
    assert.equal(first.version, "0.2.1");
    assert.equal(first.packageSha256, "a".repeat(64));
    assert.equal(first.requiresUpdater, true);
    assert.equal(store.catalogRefreshedAt(), T0);

    store.upsertRelease(release("0.2.0", { minimumClientVersion: "0.2.0" }), T0 + 1);
    assert.deepEqual(
      store.listReleases().map((item: ClientReleaseRecord) => item.version),
      ["0.2.1", "0.2.0"],
    );
    assert.equal(store.getRelease("0.2.1")?.tag, "client-v0.2.1");
    assert.equal(store.getRelease("9.9.9"), undefined);

    // A different manifest for the same version is refused rather than silently replacing it.
    assertStoreError(
      () => store.upsertRelease(release("0.2.1", { manifestSha256: "d".repeat(64) }), T0 + 2),
      "conflict",
    );
    assert.equal(store.getRelease("0.2.1")?.manifestSha256, "b".repeat(64));
  } finally {
    store.close();
  }
});

test("owner requests refuse legacy, desktop, manual, incompatible, downgrade, and active devices with audited reasons", () => {
  const { store } = memoryStore();
  try {
    const legacy = assertStoreError(() => request(store, { declared: [] }), "legacy-client");
    assert.match(legacy.message, /updater/);
    assertStoreError(
      () =>
        request(store, {
          declared: [
            CLIENT_UPDATER_V1_CAPABILITY,
            CLIENT_UPDATER_AUTO_CAPABILITY,
            CLIENT_UPDATER_DESKTOP_CAPABILITY,
          ],
        }),
      "desktop-manual",
    );
    assertStoreError(
      () =>
        request(store, {
          declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_MANUAL_CAPABILITY],
        }),
      "manual-only",
    );
    assertStoreError(() => request(store, { dshVersion: null }), "dsh-version-unknown");
    assertStoreError(() => request(store, { dshVersion: "0.2.9" }), "dsh-incompatible");
    assertStoreError(() => request(store, { version: "0.1.6" }), "minimum-client-version");
    assertStoreError(() => request(store, { version: "0.2.2" }), "downgrade");
    assertStoreError(() => request(store, { version: "0.2.1" }), "already-current");

    const job = request(store);
    assert.equal(job.state, "pending");
    assert.equal(job.targetVersion, "0.2.1");
    assert.equal(job.fromVersion, "0.2.0");
    assert.equal(Object.hasOwn(job, "reportToken"), false);
    assertStoreError(() => request(store), "active-job");

    const audit = store.listAudit();
    assert.ok(audit.some((row) => row.outcome === "rejected" && row.reason === "legacy-client"));
    assert.ok(audit.some((row) => row.reason === "desktop-manual"));
    assert.ok(audit.some((row) => row.reason === "dsh-incompatible"));
    assert.ok(audit.some((row) => row.reason === "active-job"));
    assert.ok(audit.some((row) => row.outcome === "accepted" && row.toState === "pending"));
    // Audit never carries a raw report token.
    assert.equal(JSON.stringify(audit).includes("reportToken"), false);
  } finally {
    store.close();
  }
});

test("a job token is issued once, stays scoped to its job, and success only comes from hello", () => {
  const { store } = memoryStore();
  try {
    const job = request(store);
    assert.equal(job.state, "pending");
    const offer = store.offerJob("client1", T0 + 1);
    assert.ok(offer);
    assert.equal(offer.job.state, "offered");
    assert.ok(offer.reportToken.length >= 32);
    // Re-offer invalidates the previous token and hands out a fresh one.
    const second = store.offerJob("client1", T0 + 2);
    assert.ok(second);
    assert.notEqual(second.reportToken, offer.reportToken);
    assertStoreError(
      () => store.authenticateJobToken(offer.reportToken, T0 + 2),
      "token-invalid",
    );
    const token = second.reportToken;

    const accepted = store.report(
      job.jobId,
      token,
      { jobId: job.jobId, state: "accepted" },
      T0 + 3,
    );
    assert.equal(accepted.state, "accepted");
    assert.equal(accepted.acceptedAt, T0 + 3);
    assert.equal(store.offerJob("client1", T0 + 4), null);

    for (const state of ["downloading", "verified", "installing", "restart_pending"] as const) {
      const next = store.report(job.jobId, token, { jobId: job.jobId, state }, T0 + 5);
      assert.equal(next.state, state);
    }

    // A helper cannot report success, and a backwards transition is refused.
    assertStoreError(
      () =>
        store.report(
          job.jobId,
          token,
          { jobId: job.jobId, state: "succeeded" as never },
          T0 + 6,
        ),
      "invalid-input",
    );
    assertStoreError(
      () =>
        store.report(
          job.jobId,
          token,
          { jobId: job.jobId, state: "downloading" },
          T0 + 7,
        ),
      "state-transition",
    );

    // Wrong job id with a valid token is refused and audited.
    assertStoreError(
      () => store.report("other-job", token, { jobId: "other-job", state: "failed" }, T0 + 8),
      "token-invalid",
    );
    assert.ok(
      store
        .listAudit({ jobId: job.jobId })
        .some((row) => row.outcome === "rejected" && row.reason === "job-mismatch"),
    );

    const reconciled = store.reconcileHello("client1", "0.2.1", T0 + 9);
    assert.equal(reconciled?.state, "succeeded");
    assert.equal(reconciled?.reason, "hello-target-version");
    assert.ok(
      store
        .listAudit({ jobId: job.jobId })
        .some((row) => row.outcome === "success" && row.toState === "succeeded"),
    );
    // A late helper report after success is a terminal-state refusal.
    assertStoreError(
      () => store.report(job.jobId, token, { jobId: job.jobId, state: "failed" }, T0 + 10),
      "state-transition",
    );
    // A hello with a different version leaves the terminal job alone.
    assert.equal(store.reconcileHello("client1", "0.2.2", T0 + 11), undefined);
  } finally {
    store.close();
  }
});

test("one active job per device is a database invariant and cancellation is pre-acceptance only", () => {
  const { store } = memoryStore();
  try {
    const first = request(store);
    assertStoreError(() => request(store), "active-job");
    const cancelled = store.cancel(first.jobId, "owner", "not now", T0 + 1);
    assert.equal(cancelled.state, "cancelled");
    assert.equal(cancelled.terminalAt, T0 + 1);
    assertStoreError(() => store.cancel(first.jobId, "owner", "again", T0 + 2), "not-active");

    const second = request(store, {}, T0 + 3);
    const offer = store.offerJob("client1", T0 + 4);
    assert.ok(offer);
    store.report(second.jobId, offer.reportToken, { jobId: second.jobId, state: "accepted" }, T0 + 5);
    assertStoreError(
      () => store.cancel(second.jobId, "owner", "too late", T0 + 6),
      "cancel-after-acceptance",
    );
    assert.ok(
      store
        .listAudit({ jobId: second.jobId })
        .some((row) => row.outcome === "rejected" && row.reason === "cancel-after-acceptance"),
    );
    // The refused cancellation did not free the device slot.
    assertStoreError(() => request(store, {}, T0 + 7), "active-job");
  } finally {
    store.close();
  }
});

test("expiry terminates active jobs, audits once, and stops offering", () => {
  const { store, setNow } = memoryStore(T0, 1_000);
  try {
    const job = request(store);
    const offer = store.offerJob("client1", T0 + 1);
    assert.ok(offer);
    setNow(T0 + 1_001);
    assert.equal(store.getActiveJob("client1", T0 + 1_001), undefined);
    assert.equal(store.offerJob("client1", T0 + 1_002), null);
    assert.equal(store.getJob(job.jobId, T0 + 1_003)?.state, "expired");
    const expiries = store
      .listAudit({ jobId: job.jobId })
      .filter((row) => row.toState === "expired");
    assert.equal(expiries.length, 1);
    assert.equal(expiries[0]?.outcome, "failure");
    assertStoreError(
      () =>
        store.report(
          job.jobId,
          offer.reportToken,
          { jobId: job.jobId, state: "failed" },
          T0 + 1_004,
        ),
      "state-transition",
    );
  } finally {
    store.close();
  }
});

test("audit is append-only: direct SQL UPDATE and DELETE are rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-update-audit-"));
  const path = join(dir, "memory.db");
  const store = new SqliteUpdateStore(path, { now: () => T0 });
  try {
    store.upsertRelease(release("0.2.1"), T0);
    const job = store.requestUpdate({
      actor: "owner",
      device: device(),
      targetVersion: "0.2.1",
      now: T0,
    });
    const offer = store.offerJob("client1", T0 + 1);
    assert.ok(offer);
    assert.ok(store.listAudit({ jobId: job.jobId }).length >= 1);
    const raw = new DatabaseSync(path);
    try {
      const tokenRow = raw
        .prepare("SELECT report_token_hash FROM update_job WHERE job_id = ?")
        .get(job.jobId) as unknown as { report_token_hash: string };
      assert.equal(
        tokenRow.report_token_hash,
        createHash("sha256").update(offer.reportToken, "utf8").digest("hex"),
      );
      assert.notEqual(tokenRow.report_token_hash, offer.reportToken);
      assert.throws(
        () => raw.exec("UPDATE update_audit SET reason = 'tampered'"),
        /append-only/,
      );
      assert.throws(() => raw.exec("DELETE FROM update_audit"), /append-only/);
      const rows = raw.prepare("SELECT COUNT(*) AS count FROM update_audit").get() as unknown as {
        count: number;
      };
      assert.ok(Number(rows.count) >= 1);
    } finally {
      raw.close();
    }
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("device update summary reports support, current version, active/last job, and never secrets", () => {
  const { store } = memoryStore();
  try {
    const snapshot = device();
    const before = store.deviceUpdateSummary(snapshot, T0);
    assert.equal(before.supported, "auto");
    assert.equal(before.currentVersion, "0.2.0");
    assert.equal(before.state, null);
    assert.equal(before.jobId, null);

    const job = request(store);
    const summary = store.deviceUpdateSummary(snapshot, T0 + 1);
    assert.equal(summary.state, "pending");
    assert.equal(summary.jobId, job.jobId);
    assert.equal(summary.targetVersion, "0.2.1");
    assert.equal(JSON.stringify(summary).includes("token"), false);

    const manual = store.deviceUpdateSummary(
      device({
        agentId: "manual",
        declared: [CLIENT_UPDATER_V1_CAPABILITY, CLIENT_UPDATER_MANUAL_CAPABILITY],
      }),
      T0,
    );
    assert.equal(manual.supported, "manual");
    const legacy = store.deviceUpdateSummary(
      device({ agentId: "legacy", declared: [] }),
      T0,
    );
    assert.equal(legacy.supported, "none");
  } finally {
    store.close();
  }
});
