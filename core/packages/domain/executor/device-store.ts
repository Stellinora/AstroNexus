/**
 * Device identity: the durable record behind an executor bearer token.
 *
 * The gateway used to keep its whole notion of device identity in a `token -> agentId` object
 * from deployment config. That could not express renaming, revocation, or rotation: changing any
 * of them meant editing every container's config and restarting. This store keeps the identity
 * (the device) apart from its credentials (tokens), so renaming a device never moves it and
 * revoking one token does not have to delete the audit record of the device.
 *
 * Security properties enforced here:
 *
 *   - only SHA-256 hashes of device tokens and pairing codes are stored; the raw values are
 *     returned exactly once by `createPairingCode` / `redeemPairingCode` / `issueRotationToken`
 *     and never written to the database, an error message, or a log line;
 *   - the primary key of a device is its agentId. There is no second, hidden device id that a
 *     rename or re-pair could accidentally change;
 *   - a static import (the old config-based deployment) is additive and idempotent: it never
 *     overwrites a record that already exists, so a rename or revocation survives a restart;
 *   - every consume/issue/rotate/revoke path runs inside `BEGIN IMMEDIATE`, because two gateway
 *     processes (or an admin CLI and the gateway) may share the same `memory.db`.
 *
 * The store is protocol-free: protocol.ts, the gateway, the runner, and the UI are deliberately
 * not imported here. Later integration work turns HTTP results into calls on this API.
 *
 * @module @astronexus/dsh-domain/executor/device-store
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { AgentCapability, AgentId, AgentKind } from "./contracts.ts";
import type { DeviceRouteOverride, DeviceRouteOverrideInput } from "./device-routes.ts";

const DEFAULT_LEASE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const RAW_SECRET_BYTES = 32;
/**
 * The only shipped executor is the DSH worker runner, which announces `kind: "dsh"` in its
 * enroll and hello frames. A pairing code created without an explicit kind must therefore expect
 * that kind; `device` remains available when an operator asks for it explicitly.
 */
const DEFAULT_PAIRING_KIND: AgentKind = "dsh";

/** A device's lifecycle. Revocation keeps the row; it is never deleted. */
export type DeviceStatus = "active" | "revoked";

/** Where the device record came from. Static records are imported from deployment config. */
export type DeviceSource = "paired" | "static";

/**
 * Credential lifecycle. `pending` is only used by rotation: it is a new token handed to the
 * device that is waiting for its first successful authentication, at which point it becomes
 * `active` and every older token is revoked.
 */
export type DeviceTokenState = "active" | "pending" | "revoked";

/** Safe token metadata. The token hash and raw token never appear in this shape. */
export interface DeviceTokenInfo {
  readonly state: DeviceTokenState;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly lastUsedAt: number | null;
  /** True when `expiresAt` has passed as of the `now` supplied by the caller. */
  readonly expired: boolean;
}

/** Safe device view: no hashes and no raw credentials. */
export interface Device {
  readonly agentId: AgentId;
  readonly label: string;
  readonly kind: AgentKind;
  readonly declared: readonly AgentCapability[];
  readonly allow: readonly AgentCapability[];
  readonly maxConcurrency: number;
  readonly leaseTtlMs: number;
  readonly status: DeviceStatus;
  readonly source: DeviceSource;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly revokedAt: number | null;
  readonly revokeReason: string | null;
  /**
   * When the outstanding rotation was requested or issued; null once it completed, the device
   * was re-paired, or it was revoked. A request alone does not create a token, so a non-null
   * value without a `pending` token means "waiting for the operator to issue the token".
   */
  readonly rotationRequestedAt: number | null;
  readonly lastSeenAt: number | null;
  readonly version: string | null;
  /** DSH host version reported by hello, when the agent can obtain it reliably. */
  readonly dshVersion: string | null;
  /** True while an unexpired pending rotation token exists. */
  readonly rotationPending: boolean;
  /** Metadata only; deliberately no token hashes and no raw values. */
  readonly tokens: readonly DeviceTokenInfo[];
}

/**
 * Explicit route overrides for one device. These are deployment/visibility data, not identity:
 * they name the provider/tool rows a device should receive and whether it should be advertised.
 * Null fields mean "derive from the device directory and the naming defaults"; a null `enabled`
 * is the conservative unconfigured state (not advertised, not generated).
 */
export interface DeviceRouteRecord extends DeviceRouteOverride {
  readonly agentId: AgentId;
  readonly updatedAt: number;
}

/** Static import of one deployment-config agent, including its token below. */
export interface StaticDeviceAgent {
  readonly agentId: AgentId;
  readonly label?: string;
  readonly kind?: AgentKind;
  readonly declared?: readonly AgentCapability[];
  readonly allow?: readonly AgentCapability[];
  readonly maxConcurrency?: number;
  readonly leaseTtlMs?: number;
  readonly version?: string;
  readonly dshVersion?: string;
}

/** Accept the gateway's existing `{ rawToken: agentId }` map, or a Map with the same entries. */
export type StaticDeviceTokens =
  | Readonly<Record<string, string>>
  | ReadonlyMap<string, string>;

export interface ImportStaticDevicesInput {
  readonly tokens?: StaticDeviceTokens;
  readonly agents?: readonly StaticDeviceAgent[];
}

export interface ImportStaticDevicesResult {
  /** The records created by this call, including their token metadata. */
  readonly imported: readonly Device[];
  /** agentIds that already had a record; their rows and tokens were left untouched. */
  readonly skipped: readonly AgentId[];
  /** How many new token hashes were stored. */
  readonly tokens: number;
}

export interface CreatePairingCodeInput {
  readonly label?: string;
  readonly kind?: AgentKind;
  readonly allow?: readonly AgentCapability[];
  /** Bind the code to an existing (or future) agentId; omitted means "mint a new device". */
  readonly agentId?: AgentId;
  /** Lifetime of the code. Defaults to ten minutes. */
  readonly expiresInMs?: number;
}

/** The raw pairing code is returned here once and only its hash is stored. */
export interface IssuedPairingCode {
  readonly code: string;
  readonly agentId: AgentId | null;
  readonly kind: AgentKind;
  readonly expiresAt: number;
}

/** What the enrolling device reports about itself. Identity comes from the code, never here. */
export interface PairingReport {
  readonly kind?: AgentKind;
  readonly declared?: readonly AgentCapability[];
  readonly maxConcurrency?: number;
  readonly leaseTtlMs?: number;
  readonly version?: string;
  readonly dshVersion?: string;
}

/**
 * A raw device token returned once. For a pending rotation token `expiresAt` is its pickup
 * window; after the token is promoted by a successful authentication it becomes non-expiring.
 */
export interface IssuedDeviceToken {
  readonly token: string;
  readonly agentId: AgentId;
  readonly expiresAt: number | null;
  /** Only set by `issueRotationToken`: older tokens remain valid until this instant. */
  readonly graceUntil: number | null;
}

export interface RedeemPairingCodeResult {
  readonly device: Device;
  readonly token: IssuedDeviceToken;
}

export interface AuthenticateTokenResult {
  readonly device: Device;
  /** State of the presented credential after any promotion, with no hash or raw value. */
  readonly token: DeviceTokenInfo;
  /** True when this call promoted a pending rotation token and revoked older tokens. */
  readonly rotated: boolean;
}

/**
 * What a `hello` is allowed to update. `allow` is operator/deployment data: a gateway must pass
 * it only from trusted config, never from the device-supplied hello body.
 */
export interface HelloReport {
  readonly kind?: AgentKind;
  readonly declared?: readonly AgentCapability[];
  readonly allow?: readonly AgentCapability[];
  readonly maxConcurrency?: number;
  readonly leaseTtlMs?: number;
  /** A missing version means "no news"; it does not erase the version already known. */
  readonly version?: string;
  /** DSH host version; a missing value likewise leaves the previous one in place. */
  readonly dshVersion?: string;
}

/**
 * Distinguishable failures. Callers can map `code` to an HTTP status without inspecting text, and
 * none of these messages contains a raw token, pairing code, or their hashes.
 */
export type DeviceStoreErrorCode =
  | "device-not-found"
  | "device-revoked"
  | "device-retired"
  | "device-kind-mismatch"
  | "token-unknown"
  | "token-revoked"
  | "token-expired"
  | "pairing-code-unknown"
  | "pairing-code-expired"
  | "pairing-code-used"
  | "pairing-kind-mismatch"
  | "rotation-pending"
  | "invalid-input"
  | "conflict";

export class DeviceStoreError extends Error {
  readonly code: DeviceStoreErrorCode;

  constructor(code: DeviceStoreErrorCode, message: string) {
    super(message);
    this.name = "DeviceStoreError";
    this.code = code;
  }
}

const DEVICE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS device (
  agent_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'device',
  declared_json TEXT NOT NULL DEFAULT '[]',
  allow_json TEXT NOT NULL DEFAULT '[]',
  max_concurrency INTEGER NOT NULL DEFAULT 1,
  lease_ttl_ms INTEGER NOT NULL DEFAULT 300000,
  status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'paired',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT,
  rotation_requested_at INTEGER,
  last_seen_at INTEGER,
  version TEXT,
  dsh_version TEXT
);

CREATE TABLE IF NOT EXISTS device_token (
  token_hash TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used_at INTEGER
);

CREATE TABLE IF NOT EXISTS device_pairing_code (
  code_hash TEXT PRIMARY KEY,
  agent_id TEXT,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'device',
  allow_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE TABLE IF NOT EXISTS device_route (
  agent_id TEXT PRIMARY KEY,
  provider_name TEXT,
  tool_name TEXT,
  requires_json TEXT,
  enabled INTEGER,
  is_primary INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- A deleted device keeps only its UUID here. The row is not a device and is never listed,
-- routed, or manageable; it exists so the UUID is never assigned to another device again.
CREATE TABLE IF NOT EXISTS device_tombstone (
  agent_id TEXT PRIMARY KEY,
  deleted_at INTEGER NOT NULL,
  reason TEXT NOT NULL
);
`;

/**
 * Columns added after a table was first deployed. `CREATE TABLE IF NOT EXISTS` says nothing
 * about an existing table, so each missing column is added with a guarded `ALTER TABLE`. We do
 * not use a global `PRAGMA user_version`: the memory, task, permission and device stores share
 * the default `memory.db`, and one global counter would make them fight over its meaning.
 */
const DEVICE_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "label", sql: "ALTER TABLE device ADD COLUMN label TEXT NOT NULL DEFAULT ''" },
  { name: "kind", sql: "ALTER TABLE device ADD COLUMN kind TEXT NOT NULL DEFAULT 'device'" },
  { name: "declared_json", sql: "ALTER TABLE device ADD COLUMN declared_json TEXT NOT NULL DEFAULT '[]'" },
  { name: "allow_json", sql: "ALTER TABLE device ADD COLUMN allow_json TEXT NOT NULL DEFAULT '[]'" },
  { name: "max_concurrency", sql: "ALTER TABLE device ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 1" },
  { name: "lease_ttl_ms", sql: "ALTER TABLE device ADD COLUMN lease_ttl_ms INTEGER NOT NULL DEFAULT 300000" },
  { name: "status", sql: "ALTER TABLE device ADD COLUMN status TEXT NOT NULL DEFAULT 'active'" },
  { name: "source", sql: "ALTER TABLE device ADD COLUMN source TEXT NOT NULL DEFAULT 'paired'" },
  { name: "created_at", sql: "ALTER TABLE device ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0" },
  { name: "updated_at", sql: "ALTER TABLE device ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0" },
  { name: "revoked_at", sql: "ALTER TABLE device ADD COLUMN revoked_at INTEGER" },
  { name: "revoke_reason", sql: "ALTER TABLE device ADD COLUMN revoke_reason TEXT" },
  { name: "rotation_requested_at", sql: "ALTER TABLE device ADD COLUMN rotation_requested_at INTEGER" },
  { name: "last_seen_at", sql: "ALTER TABLE device ADD COLUMN last_seen_at INTEGER" },
  { name: "version", sql: "ALTER TABLE device ADD COLUMN version TEXT" },
  { name: "dsh_version", sql: "ALTER TABLE device ADD COLUMN dsh_version TEXT" },
];

const TOKEN_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "agent_id", sql: "ALTER TABLE device_token ADD COLUMN agent_id TEXT NOT NULL DEFAULT ''" },
  // Unknown legacy rows are fail-closed: without a known state they must not authenticate.
  { name: "state", sql: "ALTER TABLE device_token ADD COLUMN state TEXT NOT NULL DEFAULT 'revoked'" },
  { name: "created_at", sql: "ALTER TABLE device_token ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0" },
  { name: "expires_at", sql: "ALTER TABLE device_token ADD COLUMN expires_at INTEGER" },
  { name: "last_used_at", sql: "ALTER TABLE device_token ADD COLUMN last_used_at INTEGER" },
];

const PAIRING_CODE_ADDED_COLUMNS: readonly { readonly name: string; readonly sql: string }[] = [
  { name: "agent_id", sql: "ALTER TABLE device_pairing_code ADD COLUMN agent_id TEXT" },
  { name: "label", sql: "ALTER TABLE device_pairing_code ADD COLUMN label TEXT NOT NULL DEFAULT ''" },
  { name: "kind", sql: "ALTER TABLE device_pairing_code ADD COLUMN kind TEXT NOT NULL DEFAULT 'device'" },
  { name: "allow_json", sql: "ALTER TABLE device_pairing_code ADD COLUMN allow_json TEXT NOT NULL DEFAULT '[]'" },
  { name: "created_at", sql: "ALTER TABLE device_pairing_code ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0" },
  // 0 means already expired for an unknown legacy row.
  { name: "expires_at", sql: "ALTER TABLE device_pairing_code ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0" },
  { name: "consumed_at", sql: "ALTER TABLE device_pairing_code ADD COLUMN consumed_at INTEGER" },
];

/** Created after the column migration, because the indexes reference the migrated columns. */
const DEVICE_INDEXES = `
CREATE INDEX IF NOT EXISTS device_status ON device(status);
CREATE INDEX IF NOT EXISTS device_token_agent ON device_token(agent_id, state);
-- At most one pending rotation token per device; this is what makes "issue once" a database
-- invariant rather than a check two writers could race past.
CREATE UNIQUE INDEX IF NOT EXISTS device_token_pending
  ON device_token(agent_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS device_pairing_code_agent
  ON device_pairing_code(agent_id);
CREATE INDEX IF NOT EXISTS device_pairing_code_expires
  ON device_pairing_code(expires_at);
`;

interface DeviceRow {
  agent_id: string;
  label: string;
  kind: string;
  declared_json: string;
  allow_json: string;
  max_concurrency: number;
  lease_ttl_ms: number;
  status: string;
  source: string;
  created_at: number;
  updated_at: number;
  revoked_at: number | null;
  revoke_reason: string | null;
  rotation_requested_at: number | null;
  last_seen_at: number | null;
  version: string | null;
  dsh_version: string | null;
}

interface TokenRow {
  token_hash: string;
  agent_id: string;
  state: string;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
}

interface PairingCodeRow {
  code_hash: string;
  agent_id: string | null;
  label: string;
  kind: string;
  allow_json: string;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

interface DeviceRouteRow {
  agent_id: string;
  provider_name: string | null;
  tool_name: string | null;
  requires_json: string | null;
  enabled: number | null;
  is_primary: number | null;
  updated_at: number;
}

interface TombstoneRow {
  agent_id: string;
  deleted_at: number;
  reason: string;
}

export interface SqliteDeviceStoreOptions {
  readonly now?: () => number;
  /** Default pairing-code lifetime. Default ten minutes. */
  readonly pairingCodeTtlMs?: number;
  /** Default lease time stored on a newly created device. Default five minutes. */
  readonly leaseTtlMs?: number;
}

/**
 * The default path follows the same convention as the memory, task, and permission stores:
 * `$DSH_HOME/memory/memory.db`, or `~/.dsh/memory/memory.db` when `DSH_HOME` is unset.
 */
export function defaultDeviceStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env["DSH_HOME"] || join(homedir(), ".dsh");
  return join(home, "memory", "memory.db");
}

/**
 * SQLite device identity store.
 *
 * All methods are synchronous, like the permission store: they only read/write the local
 * database. The gateway route handler can call them directly and remains responsible for
 * translating {@link DeviceStoreErrorCode} values into HTTP responses.
 */
export class SqliteDeviceStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #pairingCodeTtlMs: number;
  readonly #leaseTtlMs: number;

  constructor(path: string = defaultDeviceStorePath(), options: SqliteDeviceStoreOptions = {}) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL;");
    this.#db.exec("PRAGMA busy_timeout = 5000;");
    this.#db.exec("PRAGMA foreign_keys = ON;");
    this.#db.exec(DEVICE_SCHEMA_SQL);
    this.#migrate();
    this.#db.exec(DEVICE_INDEXES);
    this.#now = options.now ?? (() => Date.now());
    const pairingCodeTtlMs = positiveNumber(
      "pairingCodeTtlMs",
      options.pairingCodeTtlMs ?? DEFAULT_PAIRING_CODE_TTL_MS,
    );
    const leaseTtlMs = positiveNumber("leaseTtlMs", options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS);
    this.#pairingCodeTtlMs = pairingCodeTtlMs;
    this.#leaseTtlMs = leaseTtlMs;
  }

  /**
   * Import the old config-based executors as static devices, once.
   *
   * The import is additive: an agentId that already has a device row is skipped entirely, even
   * if the config now has a different label or an additional token. That is what lets a rename or
   * a revocation survive a gateway restart that still carries the original config. Tokens are
   * only stored for records created by this very call.
   *
   * The token map may mention an agentId that is not in `agents`; that id is still imported with
   * defaults, so a deployment that only configures tokens does not silently lose a credential.
   * `agents` entries without a token become tokenless static records.
   *
   * @param input - deployment config: raw tokens keyed to agentIds, plus agent metadata.
   * @param now - cloud time for created/updated timestamps.
   * @returns what was created and what was left alone. No raw token is returned.
   */
  importStaticDevices(input: ImportStaticDevicesInput, now: number): ImportStaticDevicesResult {
    const agents = new Map<AgentId, StaticDeviceAgent>();
    for (const agent of input.agents ?? []) {
      const agentId = requireAgentId(agent.agentId, "agentId");
      if (!agents.has(agentId)) agents.set(agentId, agent);
    }

    const tokenHashes: { readonly hash: string; readonly agentId: AgentId }[] = [];
    for (const [raw, target] of tokenEntries(input.tokens)) {
      const agentId = requireAgentId(target, "token target agentId");
      // Hash before the transaction: the raw value is not needed for anything else and must not
      // be retained any longer than the caller already holds it.
      tokenHashes.push({ hash: credentialHash(raw, "device token"), agentId });
      if (!agents.has(agentId)) agents.set(agentId, { agentId });
    }

    return this.#transaction(() => {
      const created: AgentId[] = [];
      const createdSet = new Set<AgentId>();
      const skipped: AgentId[] = [];

      for (const [agentId, agent] of agents) {
        if (this.#deviceRow(agentId) || this.#tombstoneRow(agentId)) {
          skipped.push(agentId);
          continue;
        }
        const label = agent.label === undefined ? agentId : requireLabel(agent.label);
        const kind = inputKind(agent.kind, "kind");
        const declared = normalizeCapabilities(agent.declared, "declared");
        const allow = normalizeCapabilities(agent.allow, "allow");
        const maxConcurrency = positiveInteger("maxConcurrency", agent.maxConcurrency ?? 1);
        const leaseTtlMs = positiveInteger("leaseTtlMs", agent.leaseTtlMs ?? this.#leaseTtlMs);
        const version = agent.version === undefined ? null : requireString(agent.version, "version");
        const dshVersion =
          agent.dshVersion === undefined ? null : requireString(agent.dshVersion, "dshVersion");
        this.#db
          .prepare(
            `INSERT INTO device (agent_id, label, kind, declared_json, allow_json,
                                 max_concurrency, lease_ttl_ms, status, source,
                                 created_at, updated_at, revoked_at, revoke_reason,
                                 rotation_requested_at, last_seen_at, version, dsh_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'static', ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
          )
          .run(
            agentId,
            label,
            kind,
            JSON.stringify(declared),
            JSON.stringify(allow),
            maxConcurrency,
            leaseTtlMs,
            now,
            now,
            version,
            dshVersion,
          );
        created.push(agentId);
        createdSet.add(agentId);
      }

      let tokens = 0;
      const insertToken = this.#db.prepare(
        `INSERT OR IGNORE INTO device_token
           (token_hash, agent_id, state, created_at, expires_at, last_used_at)
         VALUES (?, ?, 'active', ?, NULL, NULL)`,
      );
      for (const entry of tokenHashes) {
        if (!createdSet.has(entry.agentId)) continue;
        const result = insertToken.run(entry.hash, entry.agentId, now);
        if (Number(result.changes) === 1) tokens += 1;
      }

      const imported = created.map((agentId) => this.#readDevice(agentId, now));
      return {
        imported: imported.filter((device): device is Device => device !== undefined),
        skipped,
        tokens,
      };
    });
  }

  /**
   * Create a one-time pairing code. Only the SHA-256 hash is stored; the raw code is returned
   * here and can never be recovered from the store.
   */
  createPairingCode(input: CreatePairingCodeInput, now: number): IssuedPairingCode {
    const boundAgentId =
      input.agentId === undefined ? null : requireAgentId(input.agentId, "agentId");
    const label =
      input.label === undefined
        ? (boundAgentId ?? "Paired device")
        : requireLabel(input.label);
    const allow = normalizeCapabilities(input.allow, "allow");
    const ttlMs = positiveNumber(
      "expiresInMs",
      input.expiresInMs ?? this.#pairingCodeTtlMs,
    );
    const raw = newRawSecret();
    const expiresAt = now + ttlMs;

    return this.#transaction(() => {
      // An omitted kind means "the kind this deployment actually runs" for a new device. When
      // the code is bound to an existing device, keep that record's kind: re-pairing must not
      // invalidate an operator's earlier (possibly legacy `device`) identity choice. An explicit
      // kind is never corrected here; a contradiction still fails at redemption.
      if (boundAgentId !== null && this.#tombstoneRow(boundAgentId)) {
        throw new DeviceStoreError(
          "device-retired",
          `device identity was deleted and cannot be reused: ${boundAgentId}`,
        );
      }
      const existing = boundAgentId === null ? undefined : this.#deviceRow(boundAgentId);
      const kind =
        input.kind === undefined || input.kind === null
          ? existing === undefined
            ? DEFAULT_PAIRING_KIND
            : parseKind(existing.kind, "kind")
          : parseKind(input.kind, "kind");
      this.#db
        .prepare(
          `INSERT INTO device_pairing_code
             (code_hash, agent_id, label, kind, allow_json, created_at, expires_at, consumed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(credentialHash(raw, "pairing code"), boundAgentId, label, kind, JSON.stringify(allow), now, expiresAt);
      return { code: raw, agentId: boundAgentId, kind, expiresAt };
    });
  }

  /**
   * Consume a pairing code and enroll (or re-enroll) its device.
   *
   * The code is the authority for identity: a bound code reuses its agentId, an unbound code
   * mints a new one, and an `agentId` in the device report is not trusted. A bound code for an
   * existing device reactivates it if it was revoked, applies the code's label/allow and the
   * report's declared capabilities, and **revokes every existing token before issuing a new
   * one**. Old tokens are therefore never resurrected by re-pairing, including tokens that were
   * already revoked. Other unconsumed codes bound to the same device are invalidated so a stale
   * pairing code cannot later displace the new credential.
   *
   * @param code - raw pairing code from the device.
   * @param report - what the device reports about itself (capabilities, limits, version).
   * @param now - cloud time.
   * @throws DeviceStoreError with a pairing-code-* code for unknown/used/expired codes.
   */
  redeemPairingCode(code: string, report: PairingReport, now: number): RedeemPairingCodeResult {
    const codeHash = credentialHash(code, "pairing code");
    const reportKind =
      report.kind === undefined ? undefined : parseKind(report.kind, "kind");
    const reportDeclared =
      report.declared === undefined
        ? undefined
        : normalizeCapabilities(report.declared, "declared");
    const reportMaxConcurrency =
      report.maxConcurrency === undefined
        ? undefined
        : positiveInteger("maxConcurrency", report.maxConcurrency);
    const reportLeaseTtlMs =
      report.leaseTtlMs === undefined
        ? undefined
        : positiveInteger("leaseTtlMs", report.leaseTtlMs);
    const reportVersion =
      report.version === undefined ? undefined : requireString(report.version, "version");
    const reportDshVersion =
      report.dshVersion === undefined
        ? undefined
        : requireString(report.dshVersion, "dshVersion");

    return this.#transaction(() => {
      const codeRow = this.#pairingCodeRow(codeHash);
      if (!codeRow) {
        throw new DeviceStoreError("pairing-code-unknown", "pairing code is not recognized");
      }
      if (codeRow.consumed_at !== null) {
        throw new DeviceStoreError("pairing-code-used", "pairing code has already been used");
      }
      if (Number(codeRow.expires_at) <= now) {
        throw new DeviceStoreError("pairing-code-expired", "pairing code has expired");
      }
      if (codeRow.agent_id !== null && this.#tombstoneRow(codeRow.agent_id)) {
        throw new DeviceStoreError(
          "device-retired",
          "the device identity behind this pairing code was deleted",
        );
      }

      const kind = parseKind(codeRow.kind, "kind");
      if (reportKind !== undefined && reportKind !== kind) {
        throw new DeviceStoreError(
          "pairing-kind-mismatch",
          "the device reported a kind different from the pairing code",
        );
      }

      const existing =
        codeRow.agent_id === null ? undefined : this.#deviceRow(codeRow.agent_id);
      const agentId = codeRow.agent_id ?? this.#newAgentId();
      if (existing && existing.kind !== kind) {
        throw new DeviceStoreError(
          "device-kind-mismatch",
          "the pairing code kind does not match the existing device",
        );
      }

      // Consume only after every validity check. The conditional update is a second guard
      // against two consumers; the IMMEDIATE transaction already serializes them.
      const consumed = this.#db
        .prepare(
          "UPDATE device_pairing_code SET consumed_at = ? WHERE code_hash = ? AND consumed_at IS NULL",
        )
        .run(now, codeHash);
      if (Number(consumed.changes) !== 1) {
        throw new DeviceStoreError("pairing-code-used", "pairing code has already been used");
      }

      const label = requireLabel(requireString(codeRow.label, "label"));
      const allow = parseCapabilities(codeRow.allow_json);
      const declared =
        reportDeclared ??
        (existing === undefined ? [] : parseCapabilities(existing.declared_json));
      const maxConcurrency =
        reportMaxConcurrency ??
        (existing === undefined ? 1 : Number(existing.max_concurrency));
      const leaseTtlMs =
        reportLeaseTtlMs ??
        (existing === undefined ? this.#leaseTtlMs : Number(existing.lease_ttl_ms));
      const version = reportVersion ?? existing?.version ?? null;
      const dshVersion = reportDshVersion ?? existing?.dsh_version ?? null;

      if (existing) {
        this.#db
          .prepare(
            `UPDATE device SET
               label = ?, kind = ?, declared_json = ?, allow_json = ?,
               max_concurrency = ?, lease_ttl_ms = ?,
               status = 'active', source = 'paired', updated_at = ?,
               revoked_at = NULL, revoke_reason = NULL, rotation_requested_at = NULL,
               version = ?, dsh_version = ?
             WHERE agent_id = ?`,
          )
          .run(
            label,
            kind,
            JSON.stringify(declared),
            JSON.stringify(allow),
            maxConcurrency,
            leaseTtlMs,
            now,
            version,
            dshVersion,
            agentId,
          );
      } else {
        this.#db
          .prepare(
            `INSERT INTO device (agent_id, label, kind, declared_json, allow_json,
                                 max_concurrency, lease_ttl_ms, status, source,
                                 created_at, updated_at, revoked_at, revoke_reason,
                                 rotation_requested_at, last_seen_at, version, dsh_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'paired', ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
          )
          .run(
            agentId,
            label,
            kind,
            JSON.stringify(declared),
            JSON.stringify(allow),
            maxConcurrency,
            leaseTtlMs,
            now,
            now,
            version,
            dshVersion,
          );
      }

      // Any old credential dies now. Revoked rows stay revoked; active/pending rows are
      // explicitly revoked rather than deleted so the audit trail remains.
      this.#db
        .prepare(
          "UPDATE device_token SET state = 'revoked' WHERE agent_id = ? AND state IN ('active', 'pending')",
        )
        .run(agentId);
      this.#db
        .prepare(
          `UPDATE device_pairing_code SET consumed_at = ?
           WHERE agent_id = ? AND consumed_at IS NULL AND code_hash <> ?`,
        )
        .run(now, agentId, codeHash);

      const issued = this.#issueActiveToken(agentId, now);
      return { device: this.#readDevice(agentId, now)!, token: issued };
    });
  }

  /**
   * Resolve a bearer token to its device.
   *
   * A token is usable while its state is `active` or `pending` and its own `expires_at` has not
   * passed. Authentication with a `pending` rotation token promotes that token to `active`,
   * clears its pickup-window expiry (it is now a normal, non-expiring device token), and revokes
   * every other token of the device. This is the second half of rotation: the old token remains
   * valid during the grace window, but the moment the device proves it holds the new token the
   * old one stops working.
   *
   * `last_used_at` is deliberately not updated here; callers record request usage with
   * {@link markTokenUsed} so an authentication probe is distinguishable from real work.
   */
  authenticateToken(raw: string, now: number): AuthenticateTokenResult {
    const tokenHash = credentialHash(raw, "device token");
    return this.#transaction(() => {
      const token = this.#tokenRow(tokenHash);
      if (!token) {
        throw new DeviceStoreError("token-unknown", "device token is not recognized");
      }
      if (token.state === "revoked") {
        throw new DeviceStoreError("token-revoked", "device token has been revoked");
      }
      if (token.state !== "active" && token.state !== "pending") {
        throw new DeviceStoreError("token-revoked", "device token is not usable");
      }
      if (token.expires_at !== null && Number(token.expires_at) <= now) {
        throw new DeviceStoreError("token-expired", "device token has expired");
      }

      const device = this.#deviceRow(token.agent_id);
      if (!device) {
        throw new DeviceStoreError("device-not-found", "device for this token no longer exists");
      }
      if (device.status !== "active") {
        throw new DeviceStoreError("device-revoked", "device has been revoked");
      }

      let rotated = false;
      if (token.state === "pending") {
        // The device has now used the new token: it is promoted and every old token is killed
        // immediately, before the grace window would otherwise have ended. Clearing expires_at
        // is important: the pending pickup window must not become the active token's lifetime.
        this.#db
          .prepare(
            "UPDATE device_token SET state = 'active', expires_at = NULL WHERE token_hash = ? AND state = 'pending'",
          )
          .run(tokenHash);
        this.#db
          .prepare(
            `UPDATE device_token SET state = 'revoked'
             WHERE agent_id = ? AND token_hash <> ? AND state IN ('active', 'pending')`,
          )
          .run(token.agent_id, tokenHash);
        this.#db
          .prepare(
            "UPDATE device SET updated_at = ?, rotation_requested_at = NULL WHERE agent_id = ?",
          )
          .run(now, token.agent_id);
        rotated = true;
      }

      const current = this.#tokenRow(tokenHash)!;
      return {
        device: this.#readDevice(token.agent_id, now)!,
        token: toTokenInfo(current, now),
        rotated,
      };
    });
  }

  /**
   * Record that a token was used for real work. The caller already authenticated it; this only
   * advances `last_used_at`. Revoked and expired credentials still fail, so a race with a
   * revocation cannot make a dead token look used.
   */
  markTokenUsed(raw: string, now: number): DeviceTokenInfo {
    const tokenHash = credentialHash(raw, "device token");
    return this.#transaction(() => {
      const token = this.#tokenRow(tokenHash);
      if (!token) {
        throw new DeviceStoreError("token-unknown", "device token is not recognized");
      }
      if (token.state === "revoked") {
        throw new DeviceStoreError("token-revoked", "device token has been revoked");
      }
      if (token.expires_at !== null && Number(token.expires_at) <= now) {
        throw new DeviceStoreError("token-expired", "device token has expired");
      }
      this.#db
        .prepare("UPDATE device_token SET last_used_at = ? WHERE token_hash = ?")
        .run(now, tokenHash);
      return toTokenInfo({ ...token, last_used_at: now }, now);
    });
  }

  /** Every device, oldest first, as safe views. `now` only affects `expired`/`rotationPending`. */
  listDevices(now: number): readonly Device[] {
    const rows = this.#db
      .prepare("SELECT * FROM device ORDER BY created_at ASC, agent_id ASC")
      .all() as unknown as DeviceRow[];
    const tokens = new Map<AgentId, TokenRow[]>();
    for (const token of this.#allTokenRows()) {
      const list = tokens.get(token.agent_id);
      if (list) list.push(token);
      else tokens.set(token.agent_id, [token]);
    }
    return rows.map((row) => this.#deviceView(row, tokens.get(row.agent_id) ?? [], now));
  }

  /** One device as a safe view, or undefined. */
  getDevice(agentId: AgentId, now: number): Device | undefined {
    return this.#readDevice(requireAgentId(agentId, "agentId"), now);
  }

  /** True when the UUID belonged to a deleted device and is reserved forever. */
  isRetired(agentId: AgentId): boolean {
    return this.#tombstoneRow(requireAgentId(agentId, "agentId")) !== undefined;
  }

  /**
   * Record an independent liveness report from a device runner.
   *
   * This is the health-path counterpart to {@link markHello}: it advances `last_seen_at` and
   * adopts a newly reported runner version, but it never changes capabilities, deployment allow
   * lists, concurrency, lease TTL, or the operator-facing `updated_at`. A revoked or missing
   * device throws the same store errors as authentication, so the gateway still answers 401.
   * @param agentId - authenticated device.
   * @param now - cloud time.
   * @param version - runner build, when reported; absent means "no news".
   * @returns the refreshed safe device view.
   */
  markSeen(agentId: AgentId, now: number, version?: string): Device {
    const id = requireAgentId(agentId, "agentId");
    const nextVersion = version === undefined ? undefined : requireString(version, "version");
    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      if (row.status !== "active") {
        throw new DeviceStoreError("device-revoked", `device has been revoked: ${id}`);
      }
      this.#db
        .prepare(
          `UPDATE device SET last_seen_at = ?, version = COALESCE(?, version)
           WHERE agent_id = ?`,
        )
        .run(now, nextVersion ?? null, id);
      return this.#readDevice(id, now)!;
    });
  }

  /** Every explicit route override, ordered by agentId. Safe views: names/capabilities only. */
  listRouteOverrides(): readonly DeviceRouteRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM device_route ORDER BY agent_id ASC")
      .all() as unknown as DeviceRouteRow[];
    return rows.map((row) => routeView(row));
  }

  /** One device's explicit route override, or undefined when it uses the derived defaults. */
  getRouteOverride(agentId: AgentId): DeviceRouteRecord | undefined {
    const row = this.#routeRow(requireAgentId(agentId, "agentId"));
    return row === undefined ? undefined : routeView(row);
  }

  /**
   * Patch one device's route override. Omitted fields keep their current override value; `null`
   * clears a field back to the derived default. Marking a device primary clears the same explicit
   * marker on every other row in the same transaction, so "one primary" is a store invariant.
   *
   * The mapping is validated by the resolver when it is read/generated, not here: the operator
   * may be midway through re-pointing two devices when the first write lands.
   *
   * @param agentId - existing device (revoked rows may still carry overrides for history).
   * @param input - fields to patch.
   * @param now - cloud time for `updatedAt`.
   * @returns the full override row after the write, never credential material.
   */
  setRouteOverride(
    agentId: AgentId,
    input: DeviceRouteOverrideInput,
    now: number,
  ): DeviceRouteRecord {
    const id = requireAgentId(agentId, "agentId");
    return this.#transaction(() => {
      if (!this.#deviceRow(id)) {
        throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      }
      const existing = this.#routeRow(id);
      const providerName =
        input.providerName === undefined
          ? (existing?.provider_name ?? null)
          : optionalRouteName(input.providerName, "providerName");
      const toolName =
        input.toolName === undefined
          ? (existing?.tool_name ?? null)
          : optionalRouteName(input.toolName, "toolName");
      const requires =
        input.requires === undefined
          ? existing?.requires_json === undefined || existing.requires_json === null
            ? null
            : parseCapabilities(existing.requires_json)
          : input.requires === null
            ? null
            : normalizeCapabilities(input.requires, "requires");
      const enabled =
        input.enabled === undefined
          ? (existing?.enabled ?? null)
          : optionalFlag(input.enabled, "enabled");
      const primary =
        input.primary === undefined
          ? (existing?.is_primary ?? null)
          : optionalFlag(input.primary, "primary");

      if (primary === 1) {
        this.#db
          .prepare("UPDATE device_route SET is_primary = NULL WHERE agent_id <> ? AND is_primary = 1")
          .run(id);
      }
      this.#db
        .prepare(
          `INSERT INTO device_route
             (agent_id, provider_name, tool_name, requires_json, enabled, is_primary, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET
             provider_name = excluded.provider_name,
             tool_name = excluded.tool_name,
             requires_json = excluded.requires_json,
             enabled = excluded.enabled,
             is_primary = excluded.is_primary,
             updated_at = excluded.updated_at`,
        )
        .run(
          id,
          providerName,
          toolName,
          requires === null ? null : JSON.stringify(requires),
          enabled,
          primary,
          now,
        );
      return routeView(this.#routeRow(id)!);
    });
  }

  /** Remove one device's explicit route override so it returns to the derived defaults. */
  clearRouteOverride(agentId: AgentId): void {
    const id = requireAgentId(agentId, "agentId");
    this.#transaction(() => {
      if (!this.#deviceRow(id)) {
        throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      }
      this.#db.prepare("DELETE FROM device_route WHERE agent_id = ?").run(id);
    });
  }

  /**
   * Change only the display label. The agentId (the primary key and bearer identity) is not
   * touched, and this works for revoked devices too so old audit rows can still be labelled.
   */
  rename(agentId: AgentId, label: string): Device {
    const id = requireAgentId(agentId, "agentId");
    const nextLabel = requireLabel(label);
    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      const now = this.#now();
      this.#db
        .prepare("UPDATE device SET label = ?, updated_at = ? WHERE agent_id = ?")
        .run(nextLabel, now, id);
      return this.#readDevice(id, now)!;
    });
  }

  /**
   * Record an operator's request to rotate a device's credential. This does not revoke or create
   * anything; the token is handed over once by {@link issueRotationToken}.
   */
  requestRotation(agentId: AgentId, now: number): Device {
    const id = requireAgentId(agentId, "agentId");
    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      if (row.status !== "active") {
        throw new DeviceStoreError("device-revoked", "revoked device cannot rotate credentials");
      }
      this.#db
        .prepare(
          `UPDATE device SET rotation_requested_at = ?, updated_at = ?
           WHERE agent_id = ?`,
        )
        .run(now, now, id);
      return this.#readDevice(id, now)!;
    });
  }

  /**
   * Issue a new pending token for a device. Only one pending token may exist per device.
   *
   * Semantics of the grace period:
   *
   *   - the new token is inserted in state `pending` and expires at `now + graceMs`; it is a
   *     pickup window, not the token's final lifetime, and is removed when the token is promoted;
   *   - older `active` tokens keep working during that window, but their `expires_at` is capped
   *     at `now + graceMs` (it is never extended). If the device does not use the new token before
   *     the window closes, both old and new credentials stop working;
   *   - when the new token is first used successfully, `authenticateToken` promotes it to
   *     `active`, sets its expiry to NULL, and unconditionally revokes every older token.
   *
   * A second call while an unexpired pending token exists throws `rotation-pending`. Once that
   * pending token has expired it is revoked and a fresh one may be issued. Tokens are returned
   * here exactly once; only their hashes are persisted.
   *
   * @param agentId - active device.
   * @param now - cloud time.
   * @param graceMs - how long old tokens remain valid if the new token is not used.
   * @returns the raw pending token plus its pickup deadline and old-token grace deadline.
   */
  issueRotationToken(agentId: AgentId, now: number, graceMs: number): IssuedDeviceToken {
    const id = requireAgentId(agentId, "agentId");
    const grace = positiveNumber("graceMs", graceMs);
    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      if (row.status !== "active") {
        throw new DeviceStoreError("device-revoked", "revoked device cannot rotate credentials");
      }

      const pending = this.#db
        .prepare(
          "SELECT * FROM device_token WHERE agent_id = ? AND state = 'pending' LIMIT 1",
        )
        .get(id) as unknown as TokenRow | undefined;
      if (pending) {
        const expired = pending.expires_at !== null && Number(pending.expires_at) <= now;
        if (!expired) {
          throw new DeviceStoreError(
            "rotation-pending",
            "a rotation token is already pending for this device",
          );
        }
        this.#db
          .prepare("UPDATE device_token SET state = 'revoked' WHERE token_hash = ?")
          .run(pending.token_hash);
      }

      const graceUntil = now + grace;
      // Cap, never extend, the lifetime of existing active credentials.
      this.#db
        .prepare(
          `UPDATE device_token SET expires_at =
             CASE WHEN expires_at IS NULL OR expires_at > ? THEN ? ELSE expires_at END
           WHERE agent_id = ? AND state = 'active'`,
        )
        .run(graceUntil, graceUntil, id);

      const raw = newRawSecret();
      this.#db
        .prepare(
          `INSERT INTO device_token
             (token_hash, agent_id, state, created_at, expires_at, last_used_at)
           VALUES (?, ?, 'pending', ?, ?, NULL)`,
        )
        .run(credentialHash(raw, "device token"), id, now, graceUntil);
      this.#db
        .prepare(
          `UPDATE device SET rotation_requested_at = COALESCE(rotation_requested_at, ?),
                             updated_at = ?
           WHERE agent_id = ?`,
        )
        .run(now, now, id);

      return { token: raw, agentId: id, expiresAt: graceUntil, graceUntil };
    });
  }

  /**
   * Record a device's `hello`: seen time, declared capabilities, version, and limits.
   *
   * `declared`, `maxConcurrency`, and `version` are what the device reports. `allow` is the
   * deployment's half of the capability intersection and is only changed when the caller passes
   * trusted operator data (never a device hello body). A missing `version` leaves the previous
   * one in place, so an older runner cannot erase what a newer one already reported. `kind` is
   * checked against the device record but never changed by a hello.
   */
  markHello(agentId: AgentId, report: HelloReport, now: number): Device {
    const id = requireAgentId(agentId, "agentId");
    const reportKind =
      report.kind === undefined ? undefined : parseKind(report.kind, "kind");
    const declared =
      report.declared === undefined
        ? undefined
        : normalizeCapabilities(report.declared, "declared");
    const allow =
      report.allow === undefined ? undefined : normalizeCapabilities(report.allow, "allow");
    const maxConcurrency =
      report.maxConcurrency === undefined
        ? undefined
        : positiveInteger("maxConcurrency", report.maxConcurrency);
    const leaseTtlMs =
      report.leaseTtlMs === undefined
        ? undefined
        : positiveInteger("leaseTtlMs", report.leaseTtlMs);
    const version =
      report.version === undefined ? undefined : requireString(report.version, "version");
    const dshVersion =
      report.dshVersion === undefined
        ? undefined
        : requireString(report.dshVersion, "dshVersion");

    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      if (row.status !== "active") {
        throw new DeviceStoreError("device-revoked", `device has been revoked: ${id}`);
      }
      if (reportKind !== undefined && reportKind !== row.kind) {
        throw new DeviceStoreError(
          "device-kind-mismatch",
          "hello kind does not match the device record",
        );
      }
      this.#db
        .prepare(
          `UPDATE device SET
             declared_json = ?, allow_json = ?, max_concurrency = ?, lease_ttl_ms = ?,
             version = ?, dsh_version = ?, last_seen_at = ?, updated_at = ?
           WHERE agent_id = ?`,
        )
        .run(
          JSON.stringify(declared ?? parseCapabilities(row.declared_json)),
          JSON.stringify(allow ?? parseCapabilities(row.allow_json)),
          maxConcurrency ?? Number(row.max_concurrency),
          leaseTtlMs ?? Number(row.lease_ttl_ms),
          version ?? row.version,
          dshVersion ?? row.dsh_version,
          now,
          now,
          id,
        );
      return this.#readDevice(id, now)!;
    });
  }

  /**
   * Revoke a device: every currently active/pending token is invalidated immediately and the
   * device row is kept (status/revokedAt/revokeReason). Outstanding pairing codes bound to this
   * device are consumed too, otherwise a pre-issued code could silently undo the revocation.
   *
   * Revocation is idempotent: a second call keeps the first `revokedAt` and reason. Tokens and
   * codes are still swept defensively.
   */
  revoke(agentId: AgentId, reason: string, now: number): Device {
    const id = requireAgentId(agentId, "agentId");
    const revocationReason = requireString(reason, "reason");
    return this.#transaction(() => {
      const row = this.#deviceRow(id);
      if (!row) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);

      this.#db
        .prepare(
          "UPDATE device_token SET state = 'revoked' WHERE agent_id = ? AND state IN ('active', 'pending')",
        )
        .run(id);
      this.#db
        .prepare(
          "UPDATE device_pairing_code SET consumed_at = ? WHERE agent_id = ? AND consumed_at IS NULL",
        )
        .run(now, id);
      if (row.status !== "revoked") {
        this.#db
          .prepare(
            `UPDATE device SET status = 'revoked', revoked_at = ?, revoke_reason = ?,
                               rotation_requested_at = NULL, updated_at = ?
             WHERE agent_id = ?`,
          )
          .run(now, revocationReason, now, id);
      }
      return this.#readDevice(id, now)!;
    });
  }

  /**
   * Delete a device permanently. The device row, its tokens, pairing codes and route override
   * are removed; only a tombstone with the UUID is kept so the UUID can never be assigned to
   * another device. Reads after this return no device.
   */
  delete(agentId: AgentId, reason: string, now: number): Device {
    const id = requireAgentId(agentId, "agentId");
    const deletionReason = requireString(reason, "reason");
    return this.#transaction(() => {
      const before = this.#readDevice(id, now);
      if (!before) throw new DeviceStoreError("device-not-found", `no such device: ${id}`);
      this.#db.prepare("DELETE FROM device_token WHERE agent_id = ?").run(id);
      this.#db.prepare("DELETE FROM device_pairing_code WHERE agent_id = ?").run(id);
      this.#db.prepare("DELETE FROM device_route WHERE agent_id = ?").run(id);
      this.#db.prepare("DELETE FROM device WHERE agent_id = ?").run(id);
      this.#db
        .prepare(
          `INSERT INTO device_tombstone (agent_id, deleted_at, reason)
           VALUES (?, ?, ?)
           ON CONFLICT(agent_id) DO NOTHING`,
        )
        .run(id, now, deletionReason);
      return before;
    });
  }

  /** Close the database. Idempotent, like the task store: ownership may be handed around. */
  close(): void {
    if (this.#db.isOpen === false) return;
    this.#db.close();
  }

  #migrate(): void {
    this.#addMissingColumns("device", DEVICE_ADDED_COLUMNS);
    this.#addMissingColumns("device_token", TOKEN_ADDED_COLUMNS);
    this.#addMissingColumns("device_pairing_code", PAIRING_CODE_ADDED_COLUMNS);
  }

  #addMissingColumns(
    table: "device" | "device_token" | "device_pairing_code",
    columns: readonly { readonly name: string; readonly sql: string }[],
  ): void {
    const existing = new Set(
      (this.#db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map(
        (column) => column.name,
      ),
    );
    for (const column of columns) {
      if (!existing.has(column.name)) this.#db.exec(column.sql);
    }
  }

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
      if (error instanceof DeviceStoreError) throw error;
      // A lost unique race is a conflict, not an internal fault. The caller can retry or report
      // it; the message deliberately contains no credential material.
      if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
        throw new DeviceStoreError(
          "conflict",
          "device identity write conflicted with a concurrent change",
        );
      }
      throw error;
    }
  }

  #deviceRow(agentId: string): DeviceRow | undefined {
    return this.#db
      .prepare("SELECT * FROM device WHERE agent_id = ? LIMIT 1")
      .get(agentId) as unknown as DeviceRow | undefined;
  }

  #tombstoneRow(agentId: string): TombstoneRow | undefined {
    return this.#db
      .prepare("SELECT * FROM device_tombstone WHERE agent_id = ? LIMIT 1")
      .get(agentId) as unknown as TombstoneRow | undefined;
  }

  #tokenRow(tokenHash: string): TokenRow | undefined {
    return this.#db
      .prepare("SELECT * FROM device_token WHERE token_hash = ? LIMIT 1")
      .get(tokenHash) as unknown as TokenRow | undefined;
  }

  #pairingCodeRow(codeHash: string): PairingCodeRow | undefined {
    return this.#db
      .prepare("SELECT * FROM device_pairing_code WHERE code_hash = ? LIMIT 1")
      .get(codeHash) as unknown as PairingCodeRow | undefined;
  }

  #routeRow(agentId: string): DeviceRouteRow | undefined {
    return this.#db
      .prepare("SELECT * FROM device_route WHERE agent_id = ? LIMIT 1")
      .get(agentId) as unknown as DeviceRouteRow | undefined;
  }

  #tokenRows(agentId: string): TokenRow[] {
    return this.#db
      .prepare(
        "SELECT * FROM device_token WHERE agent_id = ? ORDER BY created_at ASC, token_hash ASC",
      )
      .all(agentId) as unknown as TokenRow[];
  }

  #allTokenRows(): TokenRow[] {
    return this.#db
      .prepare("SELECT * FROM device_token ORDER BY created_at ASC, token_hash ASC")
      .all() as unknown as TokenRow[];
  }

  #readDevice(agentId: string, now: number): Device | undefined {
    const row = this.#deviceRow(agentId);
    if (!row) return undefined;
    return this.#deviceView(row, this.#tokenRows(agentId), now);
  }

  #deviceView(row: DeviceRow, tokens: readonly TokenRow[], now: number): Device {
    const tokenViews = tokens.map((token) => toTokenInfo(token, now));
    return {
      agentId: row.agent_id,
      label: row.label,
      kind: parseKind(row.kind, "kind"),
      declared: parseCapabilities(row.declared_json),
      allow: parseCapabilities(row.allow_json),
      maxConcurrency: Number(row.max_concurrency),
      leaseTtlMs: Number(row.lease_ttl_ms),
      status: row.status === "revoked" ? "revoked" : "active",
      source: row.source === "static" ? "static" : "paired",
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
      revokeReason: row.revoke_reason,
      rotationRequestedAt:
        row.rotation_requested_at === null ? null : Number(row.rotation_requested_at),
      lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
      version: row.version,
      dshVersion: row.dsh_version,
      rotationPending: tokenViews.some((token) => token.state === "pending" && !token.expired),
      tokens: tokenViews,
    };
  }

  #newAgentId(): AgentId {
    for (;;) {
      const candidate = `device-${randomUUID()}`;
      if (!this.#deviceRow(candidate) && !this.#tombstoneRow(candidate)) return candidate;
    }
  }

  #issueActiveToken(agentId: AgentId, now: number): IssuedDeviceToken {
    const raw = newRawSecret();
    this.#db
      .prepare(
        `INSERT INTO device_token
           (token_hash, agent_id, state, created_at, expires_at, last_used_at)
         VALUES (?, ?, 'active', ?, NULL, NULL)`,
      )
      .run(credentialHash(raw, "device token"), agentId, now);
    return { token: raw, agentId, expiresAt: null, graceUntil: null };
  }
}

function toTokenInfo(row: TokenRow, now: number): DeviceTokenInfo {
  const state =
    row.state === "active" || row.state === "pending" || row.state === "revoked"
      ? row.state
      : "revoked";
  const expiresAt = row.expires_at === null ? null : Number(row.expires_at);
  return {
    state,
    createdAt: Number(row.created_at),
    expiresAt,
    lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
    expired: expiresAt !== null && expiresAt <= now,
  };
}

function routeView(row: DeviceRouteRow): DeviceRouteRecord {
  return {
    agentId: row.agent_id,
    providerName: row.provider_name,
    toolName: row.tool_name,
    requires:
      row.requires_json === null || row.requires_json === undefined
        ? null
        : parseCapabilities(row.requires_json),
    enabled: row.enabled === null ? null : Number(row.enabled) === 1,
    primary: row.is_primary === null ? null : Number(row.is_primary) === 1,
    updatedAt: Number(row.updated_at),
  };
}

function optionalRouteName(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new DeviceStoreError("invalid-input", `${field} must be a non-empty string or null`);
  }
  return value.trim();
}

function optionalFlag(value: unknown, field: string): 0 | 1 | null {
  if (value === null) return null;
  if (typeof value !== "boolean") {
    throw new DeviceStoreError("invalid-input", `${field} must be a boolean or null`);
  }
  return value ? 1 : 0;
}

function parseCapabilities(json: string): AgentCapability[] {
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is AgentCapability => typeof item === "string");
  } catch {
    return [];
  }
}

function normalizeCapabilities(value: unknown, field: string): AgentCapability[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new DeviceStoreError("invalid-input", `${field} must be an array of capability names`);
  }
  const result: AgentCapability[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    if (typeof item !== "string" || item.trim() === "") {
      throw new DeviceStoreError(
        "invalid-input",
        `${field}[${index}] must be a non-empty string`,
      );
    }
    result.push(item as AgentCapability);
  }
  return result;
}

function parseKind(value: unknown, field: string): AgentKind {
  if (value !== "dsh" && value !== "device") {
    throw new DeviceStoreError("invalid-input", `${field} must be "dsh" or "device"`);
  }
  return value;
}

function inputKind(value: unknown, field: string): AgentKind {
  return value === undefined || value === null ? "device" : parseKind(value, field);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new DeviceStoreError("invalid-input", `${field} must be a string`);
  }
  return value;
}

function requireLabel(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new DeviceStoreError("invalid-input", "label must be a non-empty string");
  }
  return value;
}

function requireAgentId(value: unknown, field: string): AgentId {
  if (typeof value !== "string" || value.trim() === "") {
    throw new DeviceStoreError("invalid-input", `${field} must be a non-empty string`);
  }
  return value;
}

function positiveInteger(field: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new DeviceStoreError("invalid-input", `${field} must be a positive integer`);
  }
  return value;
}

function positiveNumber(field: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new DeviceStoreError("invalid-input", `${field} must be a positive finite number`);
  }
  return value;
}

function credentialHash(raw: unknown, what: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new DeviceStoreError("invalid-input", `${what} must be a non-empty string`);
  }
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function newRawSecret(): string {
  return randomBytes(RAW_SECRET_BYTES).toString("base64url");
}

function tokenEntries(
  tokens: StaticDeviceTokens | undefined,
): readonly (readonly [string, string])[] {
  if (tokens === undefined) return [];
  if (tokens instanceof Map) return [...tokens.entries()];
  return Object.entries(tokens);
}
