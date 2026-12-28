/**
 * Client-agent update jobs, the verified release catalog, and their append-only audit.
 *
 * This store shares `memory.db` with the other domain stores, but owns only its own tables:
 * `client_release`, `update_job`, and `update_audit`. It does not touch the task queue, the
 * device identity tables, or their contracts. The gateway supplies a device snapshot and an
 * already-verified release catalog; the store enforces the job invariants:
 *
 *   - at most one active job per device (a partial unique index, not a racy check);
 *   - only a hash of the one-time report token is stored, and the raw value is returned once by
 *     `offerJob`;
 *   - the state machine only moves forward, and `succeeded` is entered only by
 *     `reconcileHello` when the device reports the target version in `hello`;
 *   - cancellation is allowed only before the helper accepts the job;
 *   - every create/offer/report/cancel/expiry/hello transition and every refusal is appended to
 *     `update_audit`, whose UPDATE/DELETE triggers make history immutable.
 *
 * @module @astronexus/dsh-domain/executor/update-store
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  compareSemver,
  dshVersionSatisfies,
  isStableSemver,
  parseSemver,
  type VerifiedClientRelease,
} from "./client-release.ts";
import {
  CLIENT_UPDATER_DESKTOP_CAPABILITY,
  UPDATE_JOB_ACTIVE_STATES,
  UPDATE_JOB_TERMINAL_STATES,
  UPDATE_REPORT_STATES,
  clientUpdateSupport,
  type ClientUpdateSupport,
  type DeviceUpdateSummary,
  type RequestUpdateInput,
  type UpdateAuditInput,
  type UpdateAuditOutcome,
  type UpdateAuditRecord,
  type UpdateDeviceSnapshot,
  type UpdateJob,
  type UpdateJobOffer,
  type UpdateJobState,
  type UpdateReportInput,
  type UpdateReportState,
} from "./update-types.ts";

const DEFAULT_JOB_TTL_MS = 30 * 60 * 1000;
const RAW_SECRET_BYTES = 32;
const ACTIVE_STATES_SQL = UPDATE_JOB_ACTIVE_STATES.map((state) => `'${state}'`).join(", ");
const TERMINAL_STATES_SQL = UPDATE_JOB_TERMINAL_STATES.map((state) => `'${state}'`).join(", ");

/** Distinguishable failures; callers map `code` to HTTP without parsing messages. */
export type UpdateStoreErrorCode =
  | "invalid-input"
  | "not-found"
  | "release-not-found"
  | "device-revoked"
  | "unsupported-kind"
  | "legacy-client"
  | "manual-only"
  | "desktop-manual"
  | "client-version-unknown"
  | "downgrade"
  | "already-current"
  | "minimum-client-version"
  | "dsh-version-unknown"
  | "dsh-incompatible"
  | "active-job"
  | "job-not-found"
  | "token-invalid"
  | "state-transition"
  | "cancel-after-acceptance"
  | "not-active"
  | "conflict";

export class UpdateStoreError extends Error {
  readonly code: UpdateStoreErrorCode;

  constructor(code: UpdateStoreErrorCode, message: string) {
    super(message);
    this.name = "UpdateStoreError";
    this.code = code;
  }
}

/** A release record as stored in the verified catalog. */
export interface ClientReleaseRecord {
  readonly version: string;
  readonly tag: string;
  readonly channel: "stable";
  readonly manifestText: string;
  readonly manifestSha256: string;
  readonly packageName: string;
  readonly packageUrl: string;
  readonly packageTarball: string;
  readonly packageSha256: string;
  readonly packageSize: number;
  readonly dshCompatibility: string;
  readonly dshValidated: string | null;
  readonly dshNode: string | null;
  readonly minimumClientVersion: string;
  readonly requiresUpdater: boolean;
  readonly sourceRepository: string;
  readonly sourceCommit: string;
  readonly sourceRef: string;
  readonly signingKeyId: string;
  readonly distribution: string | null;
  readonly generatedAt: string | null;
  readonly verifiedAt: number;
  readonly updatedAt: number;
}

export interface UpdateAuditQuery {
  readonly agentId?: string;
  readonly jobId?: string;
  readonly limit?: number;
}

export interface UpdateJobListQuery {
  readonly agentId?: string;
  readonly limit?: number;
}

export interface SqliteUpdateStoreOptions {
  readonly now?: () => number;
  /** How long a created job remains offerable/reportable. Default thirty minutes. */
  readonly jobTtlMs?: number;
}

const UPDATE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS client_release (
  version TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  channel TEXT NOT NULL,
  manifest_text TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  package_name TEXT NOT NULL,
  package_url TEXT NOT NULL,
  package_tarball TEXT NOT NULL,
  package_sha256 TEXT NOT NULL,
  package_size INTEGER NOT NULL,
  dsh_compatibility TEXT NOT NULL,
  dsh_validated TEXT,
  dsh_node TEXT,
  minimum_client_version TEXT NOT NULL,
  requires_updater INTEGER NOT NULL,
  source_repository TEXT NOT NULL,
  source_commit TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  signing_key_id TEXT NOT NULL,
  distribution TEXT,
  generated_at TEXT,
  verified_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS update_job (
  job_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  target_version TEXT NOT NULL,
  from_version TEXT,
  state TEXT NOT NULL,
  report_token_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  offered_at INTEGER,
  accepted_at INTEGER,
  expires_at INTEGER NOT NULL,
  terminal_at INTEGER,
  last_result TEXT,
  reason TEXT,
  tag TEXT,
  dsh_compatibility TEXT,
  minimum_client_version TEXT,
  requires_updater INTEGER NOT NULL DEFAULT 1,
  release_manifest_sha256 TEXT,
  requested_by TEXT
);

CREATE TABLE IF NOT EXISTS update_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  device_id TEXT,
  job_id TEXT,
  from_state TEXT,
  to_state TEXT,
  outcome TEXT NOT NULL,
  reason TEXT
);

-- Audit rows are history, not mutable state. Both triggers are deliberately unconditional.
CREATE TRIGGER IF NOT EXISTS update_audit_no_update
BEFORE UPDATE ON update_audit
BEGIN
  SELECT RAISE(ABORT, 'update_audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS update_audit_no_delete
BEFORE DELETE ON update_audit
BEGIN
  SELECT RAISE(ABORT, 'update_audit is append-only');
END;
`;

const UPDATE_INDEXES = `
CREATE INDEX IF NOT EXISTS update_job_agent ON update_job(agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS update_job_state ON update_job(state);
-- One active job per device: the database, not a read-then-write check, owns the invariant.
CREATE UNIQUE INDEX IF NOT EXISTS update_job_one_active
  ON update_job(agent_id) WHERE state IN (${ACTIVE_STATES_SQL});
CREATE UNIQUE INDEX IF NOT EXISTS update_job_token
  ON update_job(report_token_hash) WHERE report_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS update_audit_device ON update_audit(device_id, id DESC);
CREATE INDEX IF NOT EXISTS update_audit_job ON update_audit(job_id, id DESC);
`;

interface ReleaseRow {
  version: string;
  tag: string;
  channel: string;
  manifest_text: string;
  manifest_sha256: string;
  package_name: string;
  package_url: string;
  package_tarball: string;
  package_sha256: string;
  package_size: number;
  dsh_compatibility: string;
  dsh_validated: string | null;
  dsh_node: string | null;
  minimum_client_version: string;
  requires_updater: number;
  source_repository: string;
  source_commit: string;
  source_ref: string;
  signing_key_id: string;
  distribution: string | null;
  generated_at: string | null;
  verified_at: number;
  updated_at: number;
}

interface JobRow {
  job_id: string;
  agent_id: string;
  target_version: string;
  from_version: string | null;
  state: string;
  report_token_hash: string | null;
  created_at: number;
  updated_at: number;
  offered_at: number | null;
  accepted_at: number | null;
  expires_at: number;
  terminal_at: number | null;
  last_result: string | null;
  reason: string | null;
  tag: string | null;
  dsh_compatibility: string | null;
  minimum_client_version: string | null;
  requires_updater: number;
  release_manifest_sha256: string | null;
  requested_by: string | null;
}

interface AuditRow {
  id: number;
  at: number;
  actor: string;
  actor_role: string;
  device_id: string | null;
  job_id: string | null;
  from_state: string | null;
  to_state: string | null;
  outcome: string;
  reason: string | null;
}

/** Same path convention as the memory, task, permission, and device stores. */
export function defaultUpdateStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env["DSH_HOME"] || join(homedir(), ".dsh");
  return join(home, "memory", "memory.db");
}

/**
 * SQLite update store. Synchronous like the other domain stores; callers translate errors.
 */
export class SqliteUpdateStore {
  readonly #db: DatabaseSync;
  readonly #jobTtlMs: number;

  constructor(path: string = defaultUpdateStorePath(), options: SqliteUpdateStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec(UPDATE_SCHEMA_SQL);
    this.#db.exec(UPDATE_INDEXES);
    const jobTtlMs = options.jobTtlMs ?? DEFAULT_JOB_TTL_MS;
    if (typeof jobTtlMs !== "number" || !Number.isFinite(jobTtlMs) || jobTtlMs <= 0) {
      throw new UpdateStoreError("invalid-input", "jobTtlMs must be a positive finite number");
    }
    this.#jobTtlMs = jobTtlMs;
  }

  // ---------------------------------------------------------------------------------------------
  // Verified release catalog
  // ---------------------------------------------------------------------------------------------

  /**
   * Insert or refresh one already-verified release. A different manifest for an already-cached
   * version is refused: a published release is immutable, and silently replacing it would make
   * the catalog a mutable trust anchor.
   */
  upsertRelease(release: VerifiedClientRelease, now: number): ClientReleaseRecord {
    if (release.channel !== "stable" || !isStableSemver(release.version)) {
      throw new UpdateStoreError("invalid-input", "only stable client releases may be cached");
    }
    const existing = this.#releaseRow(release.version);
    if (existing !== undefined) {
      if (
        existing.manifest_sha256 !== release.manifestSha256 ||
        existing.package_sha256 !== release.packageSha256
      ) {
        throw new UpdateStoreError(
          "conflict",
          "a different manifest is already cached for this release version",
        );
      }
    }
    this.#transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO client_release
             (version, tag, channel, manifest_text, manifest_sha256, package_name, package_url,
              package_tarball, package_sha256, package_size, dsh_compatibility, dsh_validated,
              dsh_node, minimum_client_version, requires_updater, source_repository,
              source_commit, source_ref, signing_key_id, distribution, generated_at,
              verified_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(version) DO UPDATE SET
             verified_at = excluded.verified_at,
             updated_at = excluded.updated_at`,
        )
        .run(
          release.version,
          release.tag,
          release.channel,
          release.manifestText,
          release.manifestSha256,
          release.packageName,
          release.packageUrl,
          release.packageTarball,
          release.packageSha256,
          release.packageSize,
          release.dshCompatibility,
          release.dshValidated,
          release.dshNode,
          release.minimumClientVersion,
          release.requiresUpdater ? 1 : 0,
          release.sourceRepository,
          release.sourceCommit,
          release.sourceRef,
          release.signingKeyId,
          release.distribution,
          release.generatedAt,
          now,
          now,
        );
    });
    return this.#releaseView(this.#releaseRow(release.version)!);
  }

  getRelease(version: string): ClientReleaseRecord | undefined {
    const row = this.#releaseRow(requireString(version, "version"));
    return row === undefined ? undefined : this.#releaseView(row);
  }

  /** Every verified release, newest SemVer first. */
  listReleases(): readonly ClientReleaseRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM client_release")
      .all() as unknown as ReleaseRow[];
    return rows
      .map((row) => this.#releaseView(row))
      .sort((left, right) => {
        const order = compareSemver(left.version, right.version);
        if (order === undefined || order === 0) return left.version.localeCompare(right.version);
        return -order;
      });
  }

  /** When the catalog last accepted a verified release, or null when it is empty. */
  catalogRefreshedAt(): number | null {
    const row = this.#db
      .prepare("SELECT MAX(verified_at) AS at FROM client_release")
      .get() as unknown as { at: number | null } | undefined;
    return row === undefined || row.at === null ? null : Number(row.at);
  }

  // ---------------------------------------------------------------------------------------------
  // Owner job creation / cancellation
  // ---------------------------------------------------------------------------------------------

  /**
   * Create one pending update job for a device after validating the target against the verified
   * catalog and the device's announced capabilities/versions. Every refusal is audited.
   */
  requestUpdate(input: RequestUpdateInput): UpdateJob {
    const now = input.now;
    const actor = requireString(input.actor, "actor");
    const device = input.device;
    requireString(device.agentId, "device.agentId");
    const targetVersion = requireString(input.targetVersion, "targetVersion");
    const reject = (code: UpdateStoreErrorCode, reason: string): never => {
      this.#appendAudit({
        at: now,
        actor,
        actorRole: "owner",
        deviceId: device.agentId,
        jobId: null,
        fromState: null,
        toState: null,
        outcome: "rejected",
        reason,
      });
      throw new UpdateStoreError(code, updateErrorMessage(code));
    };

    this.#expireJobs(now);
    if (!isStableSemver(targetVersion)) reject("invalid-input", "target-version-invalid");
    const release = this.#releaseRow(targetVersion);
    if (release === undefined) reject("release-not-found", "release-not-in-catalog");
    const releaseRecord = release!;
    if (device.status !== "active") reject("device-revoked", "device-revoked");
    if (device.kind !== "dsh") reject("unsupported-kind", "unsupported-kind");
    const support = clientUpdateSupport(device.declared);
    if (support === "none") reject("legacy-client", "legacy-client");
    if (device.declared.includes(CLIENT_UPDATER_DESKTOP_CAPABILITY)) {
      reject("desktop-manual", "desktop-manual");
    }
    if (support !== "auto") reject("manual-only", "manual-only");
    if (device.version === null || parseSemver(device.version) === undefined) {
      reject("client-version-unknown", "client-version-unknown");
    }
    const currentVersion = device.version!;
    const order = compareSemver(targetVersion, currentVersion)!;
    if (order === 0) reject("already-current", "already-current");
    if (order < 0) reject("downgrade", "downgrade");
    if (compareSemver(currentVersion, releaseRecord.minimum_client_version)! < 0) {
      reject("minimum-client-version", "minimum-client-version");
    }
    if (device.dshVersion === null || parseSemver(device.dshVersion) === undefined) {
      reject("dsh-version-unknown", "dsh-version-unknown");
    }
    if (!dshVersionSatisfies(device.dshVersion!, releaseRecord.dsh_compatibility)) {
      reject("dsh-incompatible", "dsh-incompatible");
    }
    if (this.#activeJobRow(device.agentId) !== undefined) {
      reject("active-job", "active-job");
    }

    try {
      return this.#transaction(() => {
        const jobId = `update-${randomUUID()}`;
        const expiresAt = now + this.#jobTtlMs;
        this.#db
          .prepare(
            `INSERT INTO update_job
               (job_id, agent_id, target_version, from_version, state, report_token_hash,
                created_at, updated_at, offered_at, accepted_at, expires_at, terminal_at,
                last_result, reason, tag, dsh_compatibility, minimum_client_version,
                requires_updater, release_manifest_sha256, requested_by)
             VALUES (?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            jobId,
            device.agentId,
            targetVersion,
            device.version,
            now,
            now,
            expiresAt,
            releaseRecord.tag,
            releaseRecord.dsh_compatibility,
            releaseRecord.minimum_client_version,
            releaseRecord.requires_updater ? 1 : 0,
            releaseRecord.manifest_sha256,
            actor,
          );
        this.#appendAudit({
          at: now,
          actor,
          actorRole: "owner",
          deviceId: device.agentId,
          jobId,
          fromState: null,
          toState: "pending",
          outcome: "accepted",
          reason: "created",
        });
        return this.#jobView(this.#jobRow(jobId)!);
      });
    } catch (error) {
      if (error instanceof UpdateStoreError && error.code === "conflict") {
        this.#appendAudit({
          at: now,
          actor,
          actorRole: "owner",
          deviceId: device.agentId,
          jobId: null,
          fromState: null,
          toState: null,
          outcome: "rejected",
          reason: "active-job",
        });
        throw new UpdateStoreError("active-job", updateErrorMessage("active-job"));
      }
      throw error;
    }
  }

  /** Cancel a job only before the helper accepted it. Refusals are audited. */
  cancel(jobId: string, actor: string, reason: string, now: number): UpdateJob {
    const id = requireString(jobId, "jobId");
    const who = requireString(actor, "actor");
    const why = normalizeReason(reason) ?? "owner cancelled";
    this.#expireJobs(now);
    const row = this.#jobRow(id);
    if (row === undefined) {
      this.#appendAudit({
        at: now,
        actor: who,
        actorRole: "owner",
        deviceId: null,
        jobId: id,
        fromState: null,
        toState: null,
        outcome: "rejected",
        reason: "job-not-found",
      });
      throw new UpdateStoreError("job-not-found", "update job not found");
    }
    const reject = (code: UpdateStoreErrorCode, auditReason: string): never => {
      this.#appendAudit({
        at: now,
        actor: who,
        actorRole: "owner",
        deviceId: row.agent_id,
        jobId: id,
        fromState: row.state,
        toState: null,
        outcome: "rejected",
        reason: auditReason,
      });
      throw new UpdateStoreError(code, updateErrorMessage(code));
    };
    if (isTerminalState(row.state)) reject("not-active", "terminal");
    if (row.state !== "pending" && row.state !== "offered") {
      reject("cancel-after-acceptance", "cancel-after-acceptance");
    }
    return this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE update_job SET state = 'cancelled', terminal_at = ?, updated_at = ?,
                                  last_result = 'cancelled', reason = ?
           WHERE job_id = ?`,
        )
        .run(now, now, why, id);
      this.#appendAudit({
        at: now,
        actor: who,
        actorRole: "owner",
        deviceId: row.agent_id,
        jobId: id,
        fromState: row.state,
        toState: "cancelled",
        outcome: "accepted",
        reason: why,
      });
      return this.#jobView(this.#jobRow(id)!);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Device offer / report / status
  // ---------------------------------------------------------------------------------------------

  /**
   * Offer the device's pending job, or re-offer an offered one with a fresh report token. Jobs
   * already accepted or later are not offered again. The raw token is returned here exactly once.
   */
  offerJob(agentId: string, now: number): UpdateJobOffer | null {
    const id = requireString(agentId, "agentId");
    this.#expireJobs(now);
    return this.#transaction(() => {
      const row = this.#activeJobRow(id);
      if (row === undefined) return null;
      if (row.state !== "pending" && row.state !== "offered") return null;
      const reportToken = newRawSecret();
      this.#db
        .prepare(
          `UPDATE update_job SET state = 'offered', offered_at = ?, updated_at = ?,
                                  report_token_hash = ?
           WHERE job_id = ?`,
        )
        .run(now, now, hashSecret(reportToken), row.job_id);
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: id,
        jobId: row.job_id,
        fromState: row.state,
        toState: "offered",
        outcome: "accepted",
        reason: row.state === "offered" ? "re-offered" : "offered",
      });
      return { job: this.#jobView(this.#jobRow(row.job_id)!), reportToken };
    });
  }

  /**
   * Authenticate a job token. The token is scoped to one job; callers must still require it only
   * on update-report/update-status and compare the requested jobId.
   */
  authenticateJobToken(rawToken: string, now: number): UpdateJob {
    const raw = requireString(rawToken, "job token");
    const row = this.#db
      .prepare("SELECT * FROM update_job WHERE report_token_hash = ? LIMIT 1")
      .get(hashSecret(raw)) as unknown as JobRow | undefined;
    if (row === undefined) throw new UpdateStoreError("token-invalid", "job token is not valid");
    this.#expireJobs(now);
    return this.#jobView(this.#jobRow(row.job_id)!);
  }

  /** Record one helper state report. Success cannot be reported: only hello confirms it. */
  report(jobId: string, rawToken: string, input: UpdateReportInput, now: number): UpdateJob {
    const id = requireString(jobId, "jobId");
    const tokenJob = this.authenticateJobToken(rawToken, now);
    if (tokenJob.jobId !== id) {
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: tokenJob.agentId,
        jobId: tokenJob.jobId,
        fromState: tokenJob.state,
        toState: null,
        outcome: "rejected",
        reason: "job-mismatch",
      });
      throw new UpdateStoreError("token-invalid", "job token does not match this job");
    }
    const row = this.#jobRow(id)!;
    const state = input.state;
    const reject = (code: UpdateStoreErrorCode, auditReason: string): never => {
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: row.agent_id,
        jobId: id,
        fromState: row.state,
        toState: state,
        outcome: "rejected",
        reason: auditReason,
      });
      throw new UpdateStoreError(code, updateErrorMessage(code));
    };
    if (!UPDATE_REPORT_STATES.includes(state)) reject("invalid-input", "invalid-report-state");
    if (row.state === state) return this.#jobView(row);
    if (row.state === "expired") reject("state-transition", "expired");
    if (isTerminalState(row.state)) reject("state-transition", "terminal");
    if (!allowedReportTransition(row.state as UpdateJobState, state)) {
      reject("state-transition", "invalid-transition");
    }
    const reason = normalizeReason(input.reason ?? input.error);
    const terminal = state === "failed" || state === "rolled_back";
    return this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE update_job SET state = ?, updated_at = ?, last_result = ?, reason = ?,
                                  accepted_at = COALESCE(accepted_at, ?),
                                  terminal_at = CASE WHEN ? = 1 THEN ? ELSE terminal_at END
           WHERE job_id = ?`,
        )
        .run(
          state,
          now,
          state,
          reason,
          state === "accepted" ? now : null,
          terminal ? 1 : 0,
          now,
          id,
        );
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: row.agent_id,
        jobId: id,
        fromState: row.state,
        toState: state,
        outcome: terminal ? "failure" : "accepted",
        reason: reason ?? state,
      });
      return this.#jobView(this.#jobRow(id)!);
    });
  }

  /** Safe status for a device holding the job token. */
  status(jobId: string, rawToken: string, now: number): UpdateJob {
    const id = requireString(jobId, "jobId");
    const tokenJob = this.authenticateJobToken(rawToken, now);
    if (tokenJob.jobId !== id) {
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: tokenJob.agentId,
        jobId: tokenJob.jobId,
        fromState: tokenJob.state,
        toState: null,
        outcome: "rejected",
        reason: "job-mismatch",
      });
      throw new UpdateStoreError("token-invalid", "job token does not match this job");
    }
    return tokenJob;
  }

  // ---------------------------------------------------------------------------------------------
  // Read paths, expiry, hello reconciliation
  // ---------------------------------------------------------------------------------------------

  getJob(jobId: string, now: number): UpdateJob | undefined {
    const row = this.#jobRow(requireString(jobId, "jobId"));
    if (row === undefined) return undefined;
    this.#expireJobs(now);
    const current = this.#jobRow(row.job_id);
    return current === undefined ? undefined : this.#jobView(current);
  }

  getActiveJob(agentId: string, now: number): UpdateJob | undefined {
    const id = requireString(agentId, "agentId");
    this.#expireJobs(now);
    const row = this.#activeJobRow(id);
    return row === undefined ? undefined : this.#jobView(row);
  }

  hasActiveJob(agentId: string, now: number): boolean {
    return this.getActiveJob(agentId, now) !== undefined;
  }

  latestJobForAgent(agentId: string, now: number): UpdateJob | undefined {
    const id = requireString(agentId, "agentId");
    this.#expireJobs(now);
    const row = this.#db
      .prepare(
        "SELECT * FROM update_job WHERE agent_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(id) as unknown as JobRow | undefined;
    return row === undefined ? undefined : this.#jobView(row);
  }

  listJobs(now: number, query: UpdateJobListQuery = {}): readonly UpdateJob[] {
    this.#expireJobs(now);
    const limit = normalizeLimit(query.limit, 100, 500);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (typeof query.agentId === "string") {
      clauses.push("agent_id = ?");
      params.push(requireString(query.agentId, "agentId"));
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    const rows = this.#db
      .prepare(
        `SELECT * FROM update_job ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params, limit) as unknown as JobRow[];
    return rows.map((row) => this.#jobView(row));
  }

  /**
   * Mark active jobs past their deadline expired. Called lazily by reads and by the gateway
   * reaper; each expiry is audited once.
   */
  expireJobs(now: number): readonly UpdateJob[] {
    return this.#expireJobs(now);
  }

  #expireJobs(now: number): readonly UpdateJob[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM update_job
         WHERE state IN (${ACTIVE_STATES_SQL}) AND expires_at <= ?
         ORDER BY created_at ASC`,
      )
      .all(now) as unknown as JobRow[];
    if (rows.length === 0) return [];
    return this.#transaction(() => {
      const expired: UpdateJob[] = [];
      for (const row of rows) {
        const result = this.#db
          .prepare(
            `UPDATE update_job SET state = 'expired', terminal_at = ?, updated_at = ?,
                                    last_result = 'expired', reason = 'expired'
             WHERE job_id = ? AND state = ?`,
          )
          .run(now, now, row.job_id, row.state);
        if (Number(result.changes) !== 1) continue;
        this.#appendAudit({
          at: now,
          actor: "system",
          actorRole: "system",
          deviceId: row.agent_id,
          jobId: row.job_id,
          fromState: row.state,
          toState: "expired",
          outcome: "failure",
          reason: "expired",
        });
        expired.push(this.#jobView(this.#jobRow(row.job_id)!));
      }
      return expired;
    });
  }

  /**
   * Success reconciliation: the device's new `hello` reports the job's target version. This is
   * the only path that may enter `succeeded`; helper reports are not trusted for success.
   */
  reconcileHello(agentId: string, version: string, now: number): UpdateJob | undefined {
    const id = requireString(agentId, "agentId");
    const reported = requireString(version, "version");
    this.#expireJobs(now);
    const row = this.#activeJobRow(id);
    if (row === undefined || row.target_version !== reported) return undefined;
    return this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE update_job SET state = 'succeeded', terminal_at = ?, updated_at = ?,
                                  last_result = 'succeeded', reason = 'hello-target-version'
           WHERE job_id = ?`,
        )
        .run(now, now, row.job_id);
      this.#appendAudit({
        at: now,
        actor: "device",
        actorRole: "device",
        deviceId: id,
        jobId: row.job_id,
        fromState: row.state,
        toState: "succeeded",
        outcome: "success",
        reason: "hello-target-version",
      });
      return this.#jobView(this.#jobRow(row.job_id)!);
    });
  }

  /**
   * Fail an active job because the device can no longer run the updater (for example it stopped
   * announcing automatic support). This keeps the drain from outliving the capability that
   * justified it. The failure is audited like any other terminal transition.
   */
  failActiveJob(agentId: string, reason: string, now: number): UpdateJob | undefined {
    const id = requireString(agentId, "agentId");
    const why = normalizeReason(reason) ?? "updater-unavailable";
    this.#expireJobs(now);
    const row = this.#activeJobRow(id);
    if (row === undefined) return undefined;
    return this.#transaction(() => {
      this.#db
        .prepare(
          `UPDATE update_job SET state = 'failed', terminal_at = ?, updated_at = ?,
                                  last_result = 'failed', reason = ?
           WHERE job_id = ?`,
        )
        .run(now, now, why, row.job_id);
      this.#appendAudit({
        at: now,
        actor: "system",
        actorRole: "system",
        deviceId: id,
        jobId: row.job_id,
        fromState: row.state,
        toState: "failed",
        outcome: "failure",
        reason: why,
      });
      return this.#jobView(this.#jobRow(row.job_id)!);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Audit
  // ---------------------------------------------------------------------------------------------

  /** Append one owner/system audit event (for example a catalog refresh outcome). */
  recordCatalogRefresh(actor: string, ok: boolean, reason: string | null, now: number): void {
    this.#appendAudit({
      at: now,
      actor: requireString(actor, "actor"),
      actorRole: "owner",
      deviceId: null,
      jobId: null,
      fromState: null,
      toState: null,
      outcome: ok ? "success" : "failure",
      reason: reason === null ? null : normalizeReason(reason),
    });
  }

  /** Newest-first audit rows, optionally filtered by device/job. */
  listAudit(query: UpdateAuditQuery = {}): readonly UpdateAuditRecord[] {
    const limit = normalizeLimit(query.limit, 100, 500);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (typeof query.agentId === "string") {
      clauses.push("device_id = ?");
      params.push(requireString(query.agentId, "agentId"));
    }
    if (typeof query.jobId === "string") {
      clauses.push("job_id = ?");
      params.push(requireString(query.jobId, "jobId"));
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    const rows = this.#db
      .prepare(`SELECT * FROM update_audit ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit) as unknown as AuditRow[];
    return rows.map(auditView);
  }

  /** Safe summary for the owner device list/SSE. */
  deviceUpdateSummary(device: UpdateDeviceSnapshot, now: number): DeviceUpdateSummary {
    const job = this.getActiveJob(device.agentId, now) ?? this.latestJobForAgent(device.agentId, now);
    return {
      supported: clientUpdateSupport(device.declared),
      currentVersion: device.version,
      dshVersion: device.dshVersion,
      state: job?.state ?? null,
      jobId: job?.jobId ?? null,
      targetVersion: job?.targetVersion ?? null,
      lastResult: job?.lastResult ?? null,
      reason: job?.reason ?? null,
      updatedAt: job?.updatedAt ?? null,
    };
  }

  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  // ---------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------

  #transaction<T>(body: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth reporting.
      }
      if (error instanceof UpdateStoreError) throw error;
      if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
        throw new UpdateStoreError(
          "conflict",
          "update state write conflicted with a concurrent change",
        );
      }
      throw error;
    }
  }

  #appendAudit(input: UpdateAuditInput): void {
    this.#db
      .prepare(
        `INSERT INTO update_audit
           (at, actor, actor_role, device_id, job_id, from_state, to_state, outcome, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.at,
        input.actor,
        input.actorRole,
        input.deviceId ?? null,
        input.jobId ?? null,
        input.fromState ?? null,
        input.toState ?? null,
        input.outcome,
        input.reason ?? null,
      );
  }

  #releaseRow(version: string): ReleaseRow | undefined {
    return this.#db
      .prepare("SELECT * FROM client_release WHERE version = ? LIMIT 1")
      .get(version) as unknown as ReleaseRow | undefined;
  }

  #jobRow(jobId: string): JobRow | undefined {
    return this.#db
      .prepare("SELECT * FROM update_job WHERE job_id = ? LIMIT 1")
      .get(jobId) as unknown as JobRow | undefined;
  }

  #activeJobRow(agentId: string): JobRow | undefined {
    return this.#db
      .prepare(
        `SELECT * FROM update_job WHERE agent_id = ? AND state IN (${ACTIVE_STATES_SQL}) LIMIT 1`,
      )
      .get(agentId) as unknown as JobRow | undefined;
  }

  #releaseView(row: ReleaseRow): ClientReleaseRecord {
    return {
      version: row.version,
      tag: row.tag,
      channel: "stable",
      manifestText: row.manifest_text,
      manifestSha256: row.manifest_sha256,
      packageName: row.package_name,
      packageUrl: row.package_url,
      packageTarball: row.package_tarball,
      packageSha256: row.package_sha256,
      packageSize: Number(row.package_size),
      dshCompatibility: row.dsh_compatibility,
      dshValidated: row.dsh_validated,
      dshNode: row.dsh_node,
      minimumClientVersion: row.minimum_client_version,
      requiresUpdater: Number(row.requires_updater) === 1,
      sourceRepository: row.source_repository,
      sourceCommit: row.source_commit,
      sourceRef: row.source_ref,
      signingKeyId: row.signing_key_id,
      distribution: row.distribution,
      generatedAt: row.generated_at,
      verifiedAt: Number(row.verified_at),
      updatedAt: Number(row.updated_at),
    };
  }

  #jobView(row: JobRow): UpdateJob {
    return {
      jobId: row.job_id,
      agentId: row.agent_id,
      targetVersion: row.target_version,
      fromVersion: row.from_version,
      state: row.state as UpdateJobState,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      offeredAt: row.offered_at === null ? null : Number(row.offered_at),
      acceptedAt: row.accepted_at === null ? null : Number(row.accepted_at),
      expiresAt: Number(row.expires_at),
      terminalAt: row.terminal_at === null ? null : Number(row.terminal_at),
      lastResult: row.last_result,
      reason: row.reason,
      tag: row.tag,
      dshCompatibility: row.dsh_compatibility,
      minimumClientVersion: row.minimum_client_version,
      requiresUpdater: Number(row.requires_updater) === 1,
      releaseManifestSha256: row.release_manifest_sha256,
      requestedBy: row.requested_by,
    };
  }
}

function auditView(row: AuditRow): UpdateAuditRecord {
  return {
    id: Number(row.id),
    at: Number(row.at),
    actor: row.actor,
    actorRole: row.actor_role,
    deviceId: row.device_id,
    jobId: row.job_id,
    fromState: row.from_state,
    toState: row.to_state,
    outcome: row.outcome as UpdateAuditOutcome,
    reason: row.reason,
  };
}

function allowedReportTransition(from: UpdateJobState, to: UpdateReportState): boolean {
  switch (from) {
    case "offered":
      return to === "accepted" || to === "failed";
    case "accepted":
      return (
        to === "downloading" ||
        to === "verified" ||
        to === "installing" ||
        to === "failed" ||
        to === "rolled_back"
      );
    case "downloading":
      return (
        to === "verified" || to === "installing" || to === "failed" || to === "rolled_back"
      );
    case "verified":
      return to === "installing" || to === "failed" || to === "rolled_back";
    case "installing":
      return to === "restart_pending" || to === "failed" || to === "rolled_back";
    case "restart_pending":
      return to === "failed" || to === "rolled_back";
    default:
      return false;
  }
}

function isTerminalState(state: string): boolean {
  return (UPDATE_JOB_TERMINAL_STATES as readonly string[]).includes(state);
}

function updateErrorMessage(code: UpdateStoreErrorCode): string {
  switch (code) {
    case "release-not-found":
      return "target version is not in the verified release catalog";
    case "device-revoked":
      return "device is revoked";
    case "unsupported-kind":
      return "device kind does not support client updates";
    case "legacy-client":
      return "client agent has no updater capability";
    case "manual-only":
      return "client agent only supports manual updates";
    case "desktop-manual":
      return "DSH Desktop updates are manual only";
    case "client-version-unknown":
      return "device client version is unknown";
    case "downgrade":
      return "downgrade is not allowed";
    case "already-current":
      return "device already runs the target version";
    case "minimum-client-version":
      return "device client version is below the release minimum";
    case "dsh-version-unknown":
      return "device DSH version is unknown";
    case "dsh-incompatible":
      return "device DSH version is not compatible with this release";
    case "active-job":
      return "device already has an active update job";
    case "job-not-found":
      return "update job not found";
    case "token-invalid":
      return "job token is not valid for this job";
    case "state-transition":
      return "update job cannot make that transition";
    case "cancel-after-acceptance":
      return "update job can only be cancelled before acceptance";
    case "not-active":
      return "update job is no longer active";
    case "conflict":
      return "update state conflicts with a concurrent change";
    case "invalid-input":
      return "invalid update request";
    default:
      return "update request failed";
  }
}

function normalizeReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return trimmed.slice(0, 500);
}

function normalizeLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < 1) {
    throw new UpdateStoreError("invalid-input", "limit must be a positive integer");
  }
  return Math.min(number, max);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new UpdateStoreError("invalid-input", `${field} must be a non-empty string`);
  }
  return value;
}

function hashSecret(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function newRawSecret(): string {
  return randomBytes(RAW_SECRET_BYTES).toString("base64url");
}
