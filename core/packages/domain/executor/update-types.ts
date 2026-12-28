/**
 * Shared types and constants for the client-agent update downlink.
 *
 * The update downlink is deliberately separate from the task protocol: a job is not a task, a
 * job token is not a device token, and success is confirmed by the device's next `hello` rather
 * than by a helper's self-report. Keeping the vocabulary here lets the protocol, the SQLite
 * store, and the gateway agree without putting update concepts into the task contracts.
 *
 * @module @astronexus/dsh-domain/executor/update-types
 */

/** Capability names announced by a client-agent that speaks the update protocol. */
export const CLIENT_UPDATER_V1_CAPABILITY = "x-astronexus-updater-v1";
export const CLIENT_UPDATER_AUTO_CAPABILITY = "x-astronexus-updater-auto";
export const CLIENT_UPDATER_MANUAL_CAPABILITY = "x-astronexus-updater-manual";
/**
 * Optional marker announced when the agent runs inside DSH Desktop. Desktop is always a manual
 * update even if an older/buggy build also announced the auto capability.
 */
export const CLIENT_UPDATER_DESKTOP_CAPABILITY = "x-astronexus-updater-desktop";

/** What the cloud may offer a device: automatic, manual only, or no update support. */
export type ClientUpdateSupport = "auto" | "manual" | "none";

/** Stable update-job states. `succeeded` is only entered by hello reconciliation. */
export type UpdateJobState =
  | "pending"
  | "offered"
  | "accepted"
  | "downloading"
  | "verified"
  | "installing"
  | "restart_pending"
  | "succeeded"
  | "failed"
  | "rolled_back"
  | "cancelled"
  | "expired";

/** States in which a job still owns the device's update slot and drains new task claims. */
export const UPDATE_JOB_ACTIVE_STATES: readonly UpdateJobState[] = [
  "pending",
  "offered",
  "accepted",
  "downloading",
  "verified",
  "installing",
  "restart_pending",
];

export const UPDATE_JOB_TERMINAL_STATES: readonly UpdateJobState[] = [
  "succeeded",
  "failed",
  "rolled_back",
  "cancelled",
  "expired",
];

/** States a device helper may report. `succeeded` is intentionally absent. */
export type UpdateReportState =
  | "accepted"
  | "downloading"
  | "verified"
  | "installing"
  | "restart_pending"
  | "failed"
  | "rolled_back";

export const UPDATE_REPORT_STATES: readonly UpdateReportState[] = [
  "accepted",
  "downloading",
  "verified",
  "installing",
  "restart_pending",
  "failed",
  "rolled_back",
];

/** Outcome recorded in the append-only audit. */
export type UpdateAuditOutcome = "accepted" | "rejected" | "success" | "failure" | "info";

/** A device snapshot the update store may use to decide whether a job is legal. */
export interface UpdateDeviceSnapshot {
  readonly agentId: string;
  readonly kind: string;
  readonly status: string;
  readonly version: string | null;
  readonly dshVersion: string | null;
  readonly declared: readonly string[];
}

/** One update job as exposed to owners, devices, and tests. Never contains a token hash. */
export interface UpdateJob {
  readonly jobId: string;
  readonly agentId: string;
  readonly targetVersion: string;
  readonly fromVersion: string | null;
  readonly state: UpdateJobState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly offeredAt: number | null;
  readonly acceptedAt: number | null;
  readonly expiresAt: number;
  readonly terminalAt: number | null;
  readonly lastResult: string | null;
  readonly reason: string | null;
  readonly tag: string | null;
  readonly dshCompatibility: string | null;
  readonly minimumClientVersion: string | null;
  readonly requiresUpdater: boolean;
  readonly releaseManifestSha256: string | null;
  readonly requestedBy: string | null;
}

/** The offer handed to an idle device: the job plus its one-time report token. */
export interface UpdateJobOffer {
  readonly job: UpdateJob;
  readonly reportToken: string;
}

/** What an owner-supplied device snapshot plus target version means for creating a job. */
export interface RequestUpdateInput {
  readonly actor: string;
  readonly device: UpdateDeviceSnapshot;
  readonly targetVersion: string;
  readonly now: number;
}

/** What a device helper may report for its job. */
export interface UpdateReportInput {
  /** Optional on the wire: the job token already binds the job; a supplied id must match it. */
  readonly jobId?: string;
  readonly state: UpdateReportState;
  readonly reason?: string;
  readonly error?: string;
  readonly fromVersion?: string;
  readonly toVersion?: string;
}

/** One row of the append-only update audit. */
export interface UpdateAuditRecord {
  readonly id: number;
  readonly at: number;
  readonly actor: string;
  readonly actorRole: string;
  readonly deviceId: string | null;
  readonly jobId: string | null;
  readonly fromState: string | null;
  readonly toState: string | null;
  readonly outcome: UpdateAuditOutcome;
  readonly reason: string | null;
}

/** Input for an explicit audit append (catalog refreshes, operator rejections). */
export interface UpdateAuditInput {
  readonly at: number;
  readonly actor: string;
  readonly actorRole: string;
  readonly deviceId?: string | null;
  readonly jobId?: string | null;
  readonly fromState?: string | null;
  readonly toState?: string | null;
  readonly outcome: UpdateAuditOutcome;
  readonly reason?: string | null;
}

/** Safe summary embedded in the owner device list and SSE snapshot. */
export interface DeviceUpdateSummary {
  readonly supported: ClientUpdateSupport;
  readonly currentVersion: string | null;
  readonly dshVersion: string | null;
  readonly state: UpdateJobState | null;
  readonly jobId: string | null;
  readonly targetVersion: string | null;
  readonly lastResult: string | null;
  readonly reason: string | null;
  readonly updatedAt: number | null;
}

/**
 * Derive the update support a device announced. `v1` alone is enough to speak the protocol but
 * not to update automatically; both `auto` and `manual` is contradictory and fails closed to
 * manual. A Desktop marker always wins and means manual.
 * @param declared - capability names from the device's latest hello.
 * @returns auto, manual, or none.
 */
export function clientUpdateSupport(declared: readonly string[]): ClientUpdateSupport {
  if (!declared.includes(CLIENT_UPDATER_V1_CAPABILITY)) return "none";
  if (declared.includes(CLIENT_UPDATER_DESKTOP_CAPABILITY)) return "manual";
  if (
    declared.includes(CLIENT_UPDATER_AUTO_CAPABILITY) &&
    !declared.includes(CLIENT_UPDATER_MANUAL_CAPABILITY)
  ) {
    return "auto";
  }
  return "manual";
}

/** The action a device helper should take next for a job state. */
export function updateJobAction(
  state: UpdateJobState,
): "wait" | "continue" | "restart" | "manual" | "none" {
  switch (state) {
    case "pending":
    case "offered":
      return "wait";
    case "accepted":
    case "downloading":
    case "verified":
    case "installing":
      return "continue";
    case "restart_pending":
      return "restart";
    case "failed":
    case "rolled_back":
      return "manual";
    default:
      return "none";
  }
}
