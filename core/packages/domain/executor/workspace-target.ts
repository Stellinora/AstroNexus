/**
 * Workspace targets and task-scoped grants.
 *
 * A permanent root lives in the cloud workspace trust root (`workspace.json`). A task-scoped
 * grant is the other, deliberately smaller thing: the user named a directory for *this* task,
 * the cloud records it only on the task (and in its in-memory grant table until dispatch), and
 * nothing is written to `workspace.json`.
 *
 * The cloud native delegation tool has one free-form per-call field, `cwd`. To carry a target
 * root without forwarding the cloud's own directory, the workspace tools hand the model a
 * virtual reference in that field:
 *
 *   - `/.astronexus/workspace-target/<token>` selects one permanent root;
 *   - `/.astronexus/task-grant/<grantId>` selects one task-scoped grant.
 *
 * Those references are absolute paths only so DSH's subagent manager leaves them untouched; the
 * device provider parses them before queueing a task and never forwards the virtual path itself.
 * The resolved device directory is sent with the owner-approved workspace target. A client-agent
 * that supports cloud targets uses that target as the cloud directory authorization after local
 * existence/realpath validation; other executors may still require their own allowedRoots. A
 * task-scoped grant additionally requires the client to advertise `x-astronexus-task-grant`;
 * that client validates the grant path, cwd, rw mode, and expiry. The virtual reference itself
 * is only a lookup key; approval happens when the workspace entry is changed or the temporary
 * grant call is approved.
 *
 * @module @astronexus/dsh-domain/executor/workspace-target
 */

/** A root selected for one task, with the workspace identity needed for audit. */
export interface WorkspaceRootTarget {
  /** Absent for a task-scoped grant that the user attached to no particular workspace. */
  readonly workspaceId?: string;
  /** Absent when the grant names only a device directory. */
  readonly workspaceName?: string;
  readonly device: string;
  readonly path: string;
  readonly role: string;
  readonly mode: "ro" | "rw";
  readonly name?: string;
}

/**
 * An authorization the user gave for one task only. It is intentionally not a shape accepted
 * by the workspace trust-root writer. The cloud fails closed unless the device advertises
 * `x-astronexus-task-grant`; a supporting client-agent validates the grant path, cwd, rw mode,
 * expiry, and realpath instead of requiring local allowedRoots.
 */
export interface TaskScopedGrant {
  readonly kind: "task-scoped";
  readonly grantId: string;
  readonly authorization: "user-explicit";
  readonly device: string;
  readonly path: string;
  readonly role: string;
  readonly mode: "ro" | "rw";
  readonly name?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly issuedForSessionId: string;
}

/** Capability a device must advertise before it may receive a task-scoped grant. */
export const WORKSPACE_TASK_GRANT_CAPABILITY = "x-astronexus-task-grant";

export const WORKSPACE_TARGET_PREFIX = "/.astronexus/workspace-target/";
export const TASK_GRANT_PREFIX = "/.astronexus/task-grant/";

/** The identifying part of a permanent-root reference. */
export interface WorkspaceTargetRef {
  readonly workspaceId: string;
  readonly device: string;
  readonly path: string;
}

/**
 * Build the virtual path that selects one permanent workspace root.
 * @param target - workspace + device + path, the record's unique identity.
 * @returns an absolute virtual path the subagent tool can carry in `cwd`.
 */
export function workspaceTargetRef(target: WorkspaceTargetRef): string {
  const encoded = Buffer.from(
    JSON.stringify({
      workspaceId: target.workspaceId,
      device: target.device,
      path: target.path,
    }),
    "utf8",
  ).toString("base64url");
  return `${WORKSPACE_TARGET_PREFIX}${encoded}`;
}

/**
 * Parse a permanent-root reference. A malformed/foreign path is `undefined`; the caller keeps
 * its existing behavior for an unknown cloud cwd instead of treating every string as a target.
 * @param ref - candidate value from the subagent request's `cwd`.
 * @returns the target identity, or undefined when this is not our reference.
 */
export function parseWorkspaceTargetRef(ref: unknown): WorkspaceTargetRef | undefined {
  if (typeof ref !== "string" || !ref.startsWith(WORKSPACE_TARGET_PREFIX)) return undefined;
  const token = ref.slice(WORKSPACE_TARGET_PREFIX.length);
  if (token === "" || token.includes("/")) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown;
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return undefined;
    const value = decoded as Record<string, unknown>;
    if (
      typeof value.workspaceId !== "string" ||
      value.workspaceId === "" ||
      typeof value.device !== "string" ||
      value.device === "" ||
      typeof value.path !== "string" ||
      value.path === ""
    ) {
      return undefined;
    }
    return { workspaceId: value.workspaceId, device: value.device, path: value.path };
  } catch {
    return undefined;
  }
}

/** Build the virtual path that selects one in-memory task-scoped grant. */
export function taskGrantRef(grantId: string): string {
  return `${TASK_GRANT_PREFIX}${grantId}`;
}

/**
 * Parse a task-grant reference.
 * @param ref - candidate value from the subagent request's `cwd`.
 * @returns the grant id, or undefined when this is not a task-grant reference.
 */
export function parseTaskGrantRef(ref: unknown): string | undefined {
  if (typeof ref !== "string" || !ref.startsWith(TASK_GRANT_PREFIX)) return undefined;
  const grantId = ref.slice(TASK_GRANT_PREFIX.length);
  return /^[A-Za-z0-9_-]{1,128}$/.test(grantId) ? grantId : undefined;
}

/** True for either of the virtual target reference kinds. */
export function isWorkspaceTargetReference(ref: unknown): boolean {
  return parseWorkspaceTargetRef(ref) !== undefined || parseTaskGrantRef(ref) !== undefined;
}

/** Whether a grant has expired at a given instant. */
export function taskGrantExpired(grant: TaskScopedGrant, now: number): boolean {
  return !Number.isFinite(grant.expiresAt) || grant.expiresAt <= now;
}
