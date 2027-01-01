/**
 * Executor framework contract: agent registry, task queue, leases, and capability routing.
 *
 * DSH-free on purpose (see docs/15 §3): the queue is the only abstraction the orchestrator
 * knows. A PC runs `dsh --profile worker` per task; a phone runs a capability-scoped runner over
 * reverse connection. Both are just consumers of the same queue, so neither kind needs a branch
 * in the orchestration layer.
 *
 * The design is documented in docs/20-执行器与任务编排框架.md.
 */

import type { TaskScopedGrant, WorkspaceRootTarget } from "./workspace-target.ts";
import type { DomainQuery, DomainScoped } from "../scope.ts";

/** Stable executor identity. Config-assigned, never derived from a connection. */
export type AgentId = string;

/** How an executor is reachable. Transport lives outside this contract. */
export type AgentKind = "dsh" | "device";

/** Capabilities an executor may use for routing. `x-*` lets a deployment add its own. */
export type AgentCapability = WellKnownCapability | `x-${string}`;

export type WellKnownCapability =
  | "shell"
  | "fs.read"
  | "fs.write"
  | "git"
  | "http"
  | "notify"
  | "clipboard"
  | "intent"
  | "screenshot"
  | "accessibility"
  | "shizuku"
  | "location"
  | "battery";

/** Execution risk, used to decide whether a call needs human approval. */
export type CapabilityRisk = "low" | "high";

/** One registered executor, as the cloud knows it. */
export interface AgentDescriptor {
  readonly agentId: AgentId;
  readonly kind: AgentKind;
  /** Human-facing name shown in task lists. */
  readonly label: string;
  /** What the executor said it can do, at its last hello. */
  readonly declared: readonly AgentCapability[];
  /** Deployment allow list; the effective set is the intersection (see capabilities.ts). */
  readonly allow: readonly AgentCapability[];
  /** Concurrent tasks the executor accepts; phones default to 1. */
  readonly maxConcurrency: number;
  /** Lease lifetime granted to this executor; short for devices, longer for supervised shells. */
  readonly leaseTtlMs: number;
  /** Memory scope these tasks belong to; null means deployment default. */
  readonly projectId: string | null;
  readonly version?: string;
  /**
   * The deployment vouches for this executor: delegating its high-risk capabilities needs no
   * human. Without it, the approval gate reads `effective` — what the executor *can* do —
   * because the caller's `requires` is a routing hint, not a security boundary.
   */
  readonly trusted: boolean;
  readonly online: boolean;
  readonly lastSeenAt: number | null;
}

export type TaskState = "pending" | "running" | "done" | "failed" | "cancelled";

/** Terminal states never move again. */
export type TerminalTaskState = "done" | "failed" | "cancelled";

/**
 * Why a task exists; used for quota and quiet-hours policy later.
 *
 * Recurring and long-running work belongs to DSH's native `tool-schedule` / `tool-jobs` (mounted
 * in the Web profile), not to a self-built timer writing `schedule` rows into this queue. That
 * origin value was never produced by any caller and is retired (D6); the store rejects it.
 */
export type TaskOrigin = "human" | "agent";

/** One delegation request, as the orchestrator submits it. The task id is server-assigned. */
export interface TaskSubmit {
  /** Target executor, or omit to let routing pick by `requires`. */
  readonly agentId?: AgentId;
  /** Self-contained brief. Memory injection happens before submit, never inside the executor. */
  readonly objective: string;
  /** Capabilities the target must have; empty means "any online executor". */
  readonly requires?: readonly AgentCapability[];
  readonly projectId?: string | null;
  /**
   * Big workspace bound to the task's origin session. The gateway reads workspace policy
   * (for example `keyIssue`) from it; null/omitted on legacy tasks.
   */
  readonly workspaceId?: string | null;
  /**
   * Identity domain this task belongs to. The cloud resolves it from the origin session before
   * submitting; omitted means the store's configured default domain.
   */
  readonly domainId?: string;
  /** At most one active task per (agentId, dedupeKey); replays return the existing task. */
  readonly dedupeKey?: string;
  readonly deadlineAt?: number;
  readonly maxAttempts?: number;
  readonly origin?: TaskOrigin;
  /**
   * Cloud session that delegated this task. Attribution only, not routing: the cloud sets it
   * when creating the task; a device never supplies or overrides it.
   */
  readonly originSessionId?: string | null;
  /**
   * Directory the executor should work in, absolute **on the executor**. Absent means "the
   * default the executor was started with". The executor validates it against the
   * owner-approved workspace target when one is attached, otherwise against its local roots.
   */
  readonly cwd?: string;
  /**
   * Workspace root selected for this task. Present only when the submitter resolved a workspace
   * reference. A client-agent that supports cloud targets uses it as the cloud directory
   * authorization after local existence/realpath validation; it replaces the local allowedRoots
   * requirement for that task.
   */
  readonly workspaceTarget?: WorkspaceRootTarget;
  /**
   * Temporary owner-approved authorization for this task. It must never be copied into
   * `workspace.json`. A client-agent that advertises `x-astronexus-task-grant` validates the
   * grant path, cwd, rw mode, and expiry and uses it instead of local allowedRoots.
   */
  readonly taskGrant?: TaskScopedGrant;
  /**
   * Model the delegating agent asked the target to run for this task. Optional; the target
   * falls back to its own default when absent. A non-empty string, trimmed, at most 128
   * characters; null/undefined leave it unspecified.
   */
  readonly model?: string;
  /**
   * Provider for `model`. Same rules as `model`: optional, trimmed, non-empty, at most 128
   * characters; null/undefined leave it unspecified.
   */
  readonly provider?: string;
}

export type TaskOutcome =
  | {
      readonly kind: "done";
      readonly summary: string;
      readonly exitCode?: number;
      /** Session id of the local agent created for this task, when the executor reports one. */
      readonly localSessionId?: string;
      /**
       * Structured result reported by the executor, when it has one. `summary` stays
       * human-readable; a caller that expects structured data reads this.
       */
      readonly value?: unknown;
    }
  | {
      readonly kind: "failed";
      readonly error: string;
      readonly retryable: boolean;
      readonly localSessionId?: string;
    }
  | {
      readonly kind: "cancelled";
      readonly reason: string;
      readonly localSessionId?: string;
    };

export interface Task extends DomainScoped {
  readonly taskId: string;
  readonly agentId: AgentId;
  readonly projectId: string | null;
  /** Big workspace bound to the origin session; null for legacy tasks. */
  readonly workspaceId: string | null;
  readonly objective: string;
  readonly requires: readonly AgentCapability[];
  readonly state: TaskState;
  /** Attempts already started; incremented when a lease is granted. */
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly dedupeKey: string | null;
  readonly origin: TaskOrigin;
  /** Cloud session that delegated the task; null for tasks submitted before this field existed. */
  readonly originSessionId: string | null;
  /** Absolute directory on the executor, when the submitter named one. */
  readonly cwd: string | null;
  /** Owner-approved workspace root selected for this task; used for cloud-target authorization. */
  readonly workspaceTarget: WorkspaceRootTarget | null;
  /** Task-scoped grant carried by this task, if any. Never stored in the trust root. */
  readonly taskGrant: TaskScopedGrant | null;
  /** Requested model for this task; null when the submitter left it unspecified. */
  readonly model: string | null;
  /** Requested provider for this task; null when the submitter left it unspecified. */
  readonly provider: string | null;
  readonly deadlineAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly outcome: TaskOutcome | null;
}

/** Exactly one live lease per task; it is what makes an executor the only writer of a report. */
export interface Lease {
  readonly leaseId: string;
  readonly taskId: string;
  readonly agentId: AgentId;
  readonly attempt: number;
  readonly acquiredAt: number;
  readonly expiresAt: number;
}

/** Event kinds worth keeping; `outcome` mirrors the terminal report for stream consumers. */
export type TaskEventKind =
  | "message"
  | "log"
  | "tool-call"
  | "tool-result"
  | "approval"
  | "progress"
  | "outcome";

/** Ordered, append-only stream for one task; `seq` starts at 1 and never repeats. */
export interface TaskEvent {
  readonly taskId: string;
  readonly leaseId: string;
  readonly seq: number;
  readonly at: number;
  readonly kind: TaskEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * Rolling, human-readable summary an executor writes while it works.
 *
 * The raw `TaskEvent` stream is for audit and reflection; putting it in front of the cloud agent
 * would burn its whole context. `TaskLog` is what the agent reads to answer "how is it going",
 * and what a phone board renders.
 */
export type TaskLogKind = "plan" | "progress" | "blocker" | "decision" | "result";

export interface TaskLogEntry {
  readonly taskId: string;
  readonly leaseId: string;
  readonly at: number;
  readonly kind: TaskLogKind;
  /** One or two sentences, already condensed; never a raw tool payload. */
  readonly text: string;
}

/**
 * Mode B ("remote hands"): the cloud agent keeps its own tool loop and executes individual
 * tools on an executor. Deliberately NOT ACP — an ACP round trip is a whole agent turn, which
 * would make one `read` cost a model call.
 */
export type RemoteToolName = "read" | "write" | "edit" | "glob" | "grep" | "bash";

export interface RemoteToolCall {
  readonly agentId: AgentId;
  readonly tool: RemoteToolName;
  readonly args: Readonly<Record<string, unknown>>;
  /** Working directory on the executor; the caller must pass the same one it planned against. */
  readonly cwd: string;
  readonly timeoutMs?: number;
}

export interface RemoteToolResult {
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
  readonly durationMs: number;
}

/** One persistent channel per executor; callers must not open a connection per call. */
export interface RemoteToolChannel {
  exec(call: RemoteToolCall, signal?: AbortSignal): Promise<RemoteToolResult>;
}

/** What an executor pulls: the task plus the lease it just acquired. */
export interface TaskEnvelope {
  readonly taskId: string;
  readonly lease: Lease;
  /** Absolute directory on this executor, or null for its default. */
  readonly cwd: string | null;
  /** Owner-approved workspace root attached by the cloud; the device still validates `cwd`. */
  readonly workspaceTarget?: WorkspaceRootTarget;
  /** Task-scoped grant, present only for a task the cloud resolved from such a grant. */
  readonly taskGrant?: TaskScopedGrant;
  /** Requested model for this task; absent when unspecified so old workers keep their shape. */
  readonly model?: string;
  /** Requested provider for this task; absent when unspecified so old workers keep their shape. */
  readonly provider?: string;
  /**
   * Upstream provider credential the cloud issued for this pull. Present only in the claim
   * response; never stored on the task, audited, or logged. The device uses it directly instead
   * of asking the cloud for a temporary key.
   */
  readonly temporaryKey?: TaskTemporaryKey;
  readonly objective: string;
  readonly requires: readonly AgentCapability[];
  readonly projectId: string | null;
  /** Big workspace bound to the origin session; null for legacy tasks. */
  readonly workspaceId: string | null;
  readonly deadlineAt: number | null;
  readonly attempt: number;
}

/** One task-scoped credential handed to the claiming device with the task envelope. */
export interface TaskTemporaryKey {
  /** Real upstream provider key; returned only in this claim response. */
  readonly apiKey: string;
  /** Safe metadata id of the audited temporary-key record backing this delivery. */
  readonly keyId: string;
  readonly expiresAt: number;
}

/** One pull from one executor: how many tasks, how long a lease, at which cloud time. */
export interface ClaimRequest {
  readonly agentId: AgentId;
  readonly capacity: number;
  readonly now: number;
  /** Lease lifetime; the gateway passes the target descriptor's `leaseTtlMs`. */
  readonly leaseTtlMs: number;
}

/**
 * Cloud-side queue and state store. One implementation, SQLite, same database as memory.
 *
 * Invariants the implementation must keep:
 * - `claim` grants at most one live lease per task and increments `attempts`;
 * - `report` and `appendEvent` reject a lease that is not the live one;
 * - `reapExpired` turns an expired `running` lease back into `pending`, or into `failed`
 *   once `maxAttempts` is exhausted, and is safe to run concurrently with `claim`.
 */
export interface TaskListQuery extends DomainQuery {
  /** Restrict to these states; an empty array matches nothing. */
  readonly states?: readonly string[];
  readonly agentId?: AgentId;
  readonly originSessionId?: string;
  /** Page size; stores default to 50 and cap at 200. */
  readonly limit?: number;
  readonly offset?: number;
}

export interface TaskStore {
  submit(input: TaskSubmit): Promise<Task>;
  /** Grant up to `capacity` pending tasks to one executor, oldest first. */
  claim(request: ClaimRequest): Promise<readonly TaskEnvelope[]>;
  heartbeat(leaseId: string, now: number): Promise<Lease>;
  /**
   * Read a lease row that has not been released, without extending it.
   *
   * It may already be past `expiresAt` if the reaper has not run; callers that use it for
   * authorization must compare `expiresAt` with their clock. This is a read path for other
   * channels (such as a device's permission request) that need to prove a task is still held by
   * the device that is asking.
   */
  getLease(leaseId: string): Promise<Lease | undefined>;
  /**
   * Read a lease row even after it has been released (for example by a cancellation).
   * Heartbeats use this to turn the owner's cancel into an explicit notice instead of a
   * generic "lease is not live" rejection.
   */
  getLeaseRecord(leaseId: string): Promise<Lease | undefined>;
  report(leaseId: string, outcome: TaskOutcome, now: number): Promise<Task>;
  /** Cancel by task id: a pending task has no lease yet, and a human cancels outcomes, not leases. */
  cancel(taskId: string, reason: string, now: number): Promise<Task>;
  get(taskId: string): Promise<Task | undefined>;
  /** List tasks newest-first by `createdAt`, optionally filtered and paginated. */
  list(query?: TaskListQuery): Promise<readonly Task[]>;
  appendEvent(event: TaskEvent): Promise<void>;
  events(taskId: string, afterSeq?: number): Promise<readonly TaskEvent[]>;
  /** Condensed progress the cloud agent may read; keep this small on purpose. */
  appendLog(entry: TaskLogEntry): Promise<void>;
  readLog(taskId: string, limit?: number): Promise<readonly TaskLogEntry[]>;
  reapExpired(now: number): Promise<readonly Task[]>;
}

/**
 * Transport-agnostic executor protocol. Both backends implement these six calls; only the
 * framing differs (a spawned `dsh` per task for `dsh`, JSON frames over a reverse socket for `device`).
 */
export interface ExecutorClient {
  hello(hello: ExecutorHello): Promise<ExecutorWelcome>;
  /** Acquire work; an empty array means keep polling or wait for the next heartbeat window. */
  pull(leaseIdFreeDemand: ExecutorPullRequest): Promise<ExecutorPullResult>;
  heartbeat(leaseId: string): Promise<ExecutorHeartbeatResult>;
  /**
   * Independent device liveness report. Not tied to a lease: a runner sends it while idle,
   * during long tasks, and while its lease is being retried.
   */
  health(report: ExecutorHealthReport): Promise<ExecutorHealthResult>;
  report(report: ExecutorReport): Promise<{ readonly accepted: boolean }>;
  event(event: TaskEvent): Promise<void>;
}

/** Cloud-to-runner notice that the task behind this lease was cancelled by its owner. */
export interface ExecutorHeartbeatCancel {
  readonly taskId: string;
  readonly reason: string;
}

/**
 * Heartbeat result. `cancel` is additive: older clouds omit it and older runners ignore it.
 * A cancelled task returns `accepted: false` together with `cancel` so an older runner still
 * aborts its local work through the existing rejection path, while a new runner can tell an
 * owner cancellation apart from a lost lease (`accepted: false` without `cancel`).
 */
export interface ExecutorHeartbeatResult {
  readonly accepted?: boolean;
  readonly expiresAt?: number;
  readonly reason?: string;
  readonly cancel?: ExecutorHeartbeatCancel;
}

export interface ExecutorHello {
  /**
   * The device's self-declared id. Kept for older runners; the gateway authenticates the bearer
   * token and rejects a mismatch. New runners may omit it.
   */
  readonly agentId?: AgentId;
  readonly kind: AgentKind;
  readonly version?: string;
  readonly declared: readonly AgentCapability[];
  readonly maxConcurrency: number;
}

/** What a new device sends to redeem a pairing code. Identity comes from the code, never here. */
export interface ExecutorEnrollRequest {
  /** The raw, one-time pairing code. Only its hash is stored, so it is never echoed back. */
  readonly code: string;
  readonly kind?: AgentKind;
  readonly declared?: readonly AgentCapability[];
  readonly maxConcurrency?: number;
  readonly leaseTtlMs?: number;
  readonly version?: string;
}

export interface ExecutorWelcome {
  readonly accepted: boolean;
  /** Effective set granted by the deployment, already intersected with `allow`. */
  readonly granted: readonly AgentCapability[];
  readonly leaseTtlMs: number;
  /** Present when `accepted` is false. */
  readonly reason?: string;
}

/**
 * Independent device liveness report. Unlike a lease heartbeat this is not tied to a task: a
 * device runner sends it while idle, during long tasks, and while its lease is being retried.
 * It carries only a small runtime summary; it never changes declared capabilities, limits, or
 * deployment policy.
 */
export interface ExecutorHealthReport {
  readonly version?: string;
  readonly status: "idle" | "busy";
  /** The task the runner is currently executing, when `status` is `busy`. */
  readonly taskId?: string;
  /** When that task started, on the device clock. */
  readonly taskStartedAt?: number;
  readonly uptimeMs?: number;
}

/** Kept as an alias for existing protocol code; new callers should use {@link ExecutorHealthReport}. */
export type ExecutorHealth = ExecutorHealthReport;

/**
 * Health acknowledgement. `accepted` is `true` from the current cloud; `now` is the cloud clock
 * when recorded. An older or stricter cloud may answer `accepted: false` with a `reason`.
 */
export interface ExecutorHealthResult {
  readonly accepted?: boolean;
  readonly now?: number;
  readonly reason?: string;
}

export interface ExecutorPullRequest {
  /** How many more tasks this executor can take right now. */
  readonly capacity: number;
}

export interface ExecutorPullResult {
  readonly tasks: readonly TaskEnvelope[];
}

export interface ExecutorReport {
  readonly leaseId: string;
  readonly taskId: string;
  readonly outcome: TaskOutcome;
}
