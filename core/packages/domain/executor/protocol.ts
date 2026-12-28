import type {
  AgentCapability,
  AgentId,
  AgentKind,
  ExecutorEnrollRequest,
  ExecutorHealth,
  ExecutorHello,
  ExecutorPullRequest,
  ExecutorReport,
  TaskEvent,
  TaskEventKind,
  TaskLogEntry,
  TaskLogKind,
  TaskOutcome,
} from "./contracts.ts";
import type { UpdateReportInput, UpdateReportState } from "./update-types.ts";

/** Rejection of one protocol frame, carrying enough detail for a JSON-RPC error reply. */
export class ProtocolError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = "ProtocolError";
    this.field = field;
  }
}

const EVENT_KINDS: readonly TaskEventKind[] = [
  "message",
  "log",
  "tool-call",
  "tool-result",
  "approval",
  "progress",
  "outcome",
];

const LOG_KINDS: readonly TaskLogKind[] = ["plan", "progress", "blocker", "decision", "result"];

/**
 * Extract a bearer token from an Authorization header.
 * @param header - raw header value, when present.
 * @returns the token, or undefined when the header is missing or malformed.
 */
export function bearerToken(header: string | undefined): string | undefined {
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : undefined;
}

/**
 * Validate one `hello` frame.
 * @param raw - decoded JSON body.
 * @returns the normalized hello.
 */
export type ParsedHello = ExecutorHello & { readonly dshVersion?: string };

export function parseHello(raw: unknown): ParsedHello {
  const body = record(raw);
  const maxConcurrency = positiveInt(body["maxConcurrency"], "maxConcurrency", 1);
  const declared = capabilityList(body["declared"], "declared");
  const version = optionalString(body["version"], "version");
  const agentId = optionalNonEmptyString(body["agentId"], "agentId");
  const dshVersion = optionalString(body["dshVersion"], "dshVersion");
  if (dshVersion !== undefined && dshVersion.length > 128) {
    throw new ProtocolError("dshVersion", "expected at most 128 characters");
  }
  return {
    ...(agentId === undefined ? {} : { agentId }),
    kind: agentKind(body["kind"]),
    declared,
    maxConcurrency,
    ...(version === undefined ? {} : { version }),
    ...(dshVersion === undefined ? {} : { dshVersion }),
  };
}

const HEALTH_FIELDS = new Set(["version", "status", "taskId", "taskStartedAt", "uptimeMs"]);
const MAX_HEALTH_VERSION_LENGTH = 128;
const MAX_HEALTH_TASK_ID_LENGTH = 200;

/**
 * Validate one independent device `health` frame.
 *
 * This body is untrusted and deliberately tiny. Unknown fields are rejected so a device cannot
 * smuggle identity, capabilities, or future privileged fields through a liveness request. The
 * authenticated bearer token already decides which device is speaking.
 * @param raw - decoded JSON body.
 * @returns the normalized health report.
 */
export function parseHealth(raw: unknown): ExecutorHealth {
  const body = record(raw);
  for (const key of Object.keys(body)) {
    if (!HEALTH_FIELDS.has(key)) throw new ProtocolError(key, "unexpected field");
  }
  const status = body["status"];
  if (status !== "idle" && status !== "busy") {
    throw new ProtocolError("status", "expected idle or busy");
  }
  const version = optionalString(body["version"], "version");
  if (version !== undefined && version.length > MAX_HEALTH_VERSION_LENGTH) {
    throw new ProtocolError(
      "version",
      `expected at most ${MAX_HEALTH_VERSION_LENGTH} characters`,
    );
  }
  const taskId = optionalNonEmptyString(body["taskId"], "taskId");
  if (taskId !== undefined && taskId.length > MAX_HEALTH_TASK_ID_LENGTH) {
    throw new ProtocolError(
      "taskId",
      `expected at most ${MAX_HEALTH_TASK_ID_LENGTH} characters`,
    );
  }
  const taskStartedAt =
    body["taskStartedAt"] === undefined || body["taskStartedAt"] === null
      ? undefined
      : nonNegativeInt(body["taskStartedAt"], "taskStartedAt");
  const uptimeMs =
    body["uptimeMs"] === undefined || body["uptimeMs"] === null
      ? undefined
      : nonNegativeInt(body["uptimeMs"], "uptimeMs");
  return {
    ...(version === undefined ? {} : { version }),
    status,
    ...(taskId === undefined ? {} : { taskId }),
    ...(taskStartedAt === undefined ? {} : { taskStartedAt }),
    ...(uptimeMs === undefined ? {} : { uptimeMs }),
  };
}

/** The enrollment request is tiny: a pairing code plus the self-report. */
export const MAX_ENROLL_BODY_BYTES = 16 * 1024;

const ENROLL_FIELDS = new Set([
  "code",
  "kind",
  "declared",
  "maxConcurrency",
  "leaseTtlMs",
  "version",
  "dshVersion",
]);
const MAX_CAPABILITY_NAMES = 64;
const MAX_CAPABILITY_NAME_LENGTH = 128;
const MAX_ENROLL_VERSION_LENGTH = 128;
const MAX_ENROLL_CONCURRENCY = 1024;
const MAX_ENROLL_LEASE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Validate one enrollment request. The body is untrusted: identity comes from the pairing code
 * and the code is the only secret it may carry. Unknown fields are rejected so a device cannot
 * smuggle an `agentId`, an `allow` list, or future privileged fields and hope a later layer reads
 * them. All failures are {@link ProtocolError}s that carry field names, never values.
 * @param raw - decoded JSON body.
 * @returns the normalized enrollment request.
 */
export type ParsedEnrollRequest = ExecutorEnrollRequest & { readonly dshVersion?: string };

export function parseEnrollRequest(raw: unknown): ParsedEnrollRequest {
  const body = record(raw);
  for (const key of Object.keys(body)) {
    if (!ENROLL_FIELDS.has(key)) throw new ProtocolError(key, "unexpected field");
  }
  const code = requiredString(body["code"], "code");
  if (code.length > 512) throw new ProtocolError("code", "expected at most 512 characters");
  const kind = body["kind"] === undefined || body["kind"] === null ? undefined : agentKind(body["kind"]);
  const declared = enrollDeclared(body["declared"]);
  const maxConcurrency = optionalPositiveInt(
    body["maxConcurrency"],
    "maxConcurrency",
    MAX_ENROLL_CONCURRENCY,
  );
  const leaseTtlMs = optionalPositiveInt(
    body["leaseTtlMs"],
    "leaseTtlMs",
    MAX_ENROLL_LEASE_TTL_MS,
  );
  const version = optionalString(body["version"], "version");
  if (version !== undefined && version.length > MAX_ENROLL_VERSION_LENGTH) {
    throw new ProtocolError("version", "expected at most 128 characters");
  }
  const dshVersion = optionalString(body["dshVersion"], "dshVersion");
  if (dshVersion !== undefined && dshVersion.length > MAX_ENROLL_VERSION_LENGTH) {
    throw new ProtocolError("dshVersion", "expected at most 128 characters");
  }
  return {
    code,
    ...(kind === undefined ? {} : { kind }),
    ...(declared === undefined ? {} : { declared }),
    ...(maxConcurrency === undefined ? {} : { maxConcurrency }),
    ...(leaseTtlMs === undefined ? {} : { leaseTtlMs }),
    ...(version === undefined ? {} : { version }),
    ...(dshVersion === undefined ? {} : { dshVersion }),
  };
}

/** `update-wait` is an empty idle poll: the device token is the only input. */
export interface UpdateWaitRequest {}

/**
 * Validate one `update-wait` frame. Unknown fields are rejected so no URL, command, profile, or
 * manifest can be smuggled into the update path.
 */
export function parseUpdateWait(raw: unknown): UpdateWaitRequest {
  const body = record(raw);
  for (const key of Object.keys(body)) {
    throw new ProtocolError(key, "unexpected field");
  }
  return {};
}

const UPDATE_REPORT_FIELDS = new Set([
  "jobId",
  "state",
  "reason",
  "error",
  "fromVersion",
  "toVersion",
  "at",
]);
const MAX_UPDATE_REASON_LENGTH = 500;
const MAX_UPDATE_ERROR_LENGTH = 1000;
const MAX_UPDATE_VERSION_LENGTH = 128;

/**
 * Validate one `update-report` frame. `succeeded` is deliberately not a reportable state: only
 * the device's next hello can confirm success.
 */
export function parseUpdateReport(raw: unknown): UpdateReportInput {
  const body = record(raw);
  for (const key of Object.keys(body)) {
    if (!UPDATE_REPORT_FIELDS.has(key)) throw new ProtocolError(key, "unexpected field");
  }
  const jobId = optionalNonEmptyString(body["jobId"], "jobId");
  if (jobId !== undefined && jobId.length > 200) {
    throw new ProtocolError("jobId", "expected at most 200 characters");
  }
  const rawState = requiredString(body["state"], "state");
  if (rawState === "succeeded") {
    throw new ProtocolError("state", "success is confirmed by hello, not reported");
  }
  const state = rawState as UpdateReportState;
  if (
    state !== "accepted" &&
    state !== "downloading" &&
    state !== "verified" &&
    state !== "installing" &&
    state !== "restart_pending" &&
    state !== "failed" &&
    state !== "rolled_back"
  ) {
    throw new ProtocolError("state", "unknown update state");
  }
  const reason = optionalString(body["reason"], "reason");
  if (reason !== undefined && reason.length > MAX_UPDATE_REASON_LENGTH) {
    throw new ProtocolError("reason", `expected at most ${MAX_UPDATE_REASON_LENGTH} characters`);
  }
  const error = optionalString(body["error"], "error");
  if (error !== undefined && error.length > MAX_UPDATE_ERROR_LENGTH) {
    throw new ProtocolError("error", `expected at most ${MAX_UPDATE_ERROR_LENGTH} characters`);
  }
  const fromVersion = optionalString(body["fromVersion"], "fromVersion");
  if (fromVersion !== undefined && fromVersion.length > MAX_UPDATE_VERSION_LENGTH) {
    throw new ProtocolError("fromVersion", "expected at most 128 characters");
  }
  const toVersion = optionalString(body["toVersion"], "toVersion");
  if (toVersion !== undefined && toVersion.length > MAX_UPDATE_VERSION_LENGTH) {
    throw new ProtocolError("toVersion", "expected at most 128 characters");
  }
  if (body["at"] !== undefined && body["at"] !== null) {
    nonNegativeInt(body["at"], "at");
  }
  return {
    ...(jobId === undefined ? {} : { jobId }),
    state,
    ...(reason === undefined ? {} : { reason }),
    ...(error === undefined ? {} : { error }),
    ...(fromVersion === undefined ? {} : { fromVersion }),
    ...(toVersion === undefined ? {} : { toVersion }),
  };
}

/** Validate one `update-status` frame: the job token is the credential; the job id is optional. */
export function parseUpdateStatus(raw: unknown): { readonly jobId?: string } {
  const body = record(raw);
  for (const key of Object.keys(body)) {
    if (key !== "jobId") throw new ProtocolError(key, "unexpected field");
  }
  const jobId = optionalNonEmptyString(body["jobId"], "jobId");
  if (jobId !== undefined && jobId.length > 200) {
    throw new ProtocolError("jobId", "expected at most 200 characters");
  }
  return jobId === undefined ? {} : { jobId };
}

/**
 * Validate one `pull` frame.
 * @param raw - decoded JSON body.
 * @returns the normalized request.
 */
export function parsePull(raw: unknown): ExecutorPullRequest {
  const body = record(raw);
  return { capacity: positiveInt(body["capacity"], "capacity", 1) };
}

/**
 * Validate one `report` frame.
 * @param raw - decoded JSON body.
 * @returns the normalized report.
 */
export function parseReport(raw: unknown): ExecutorReport {
  const body = record(raw);
  return {
    taskId: requiredString(body["taskId"], "taskId"),
    leaseId: requiredString(body["leaseId"], "leaseId"),
    outcome: outcome(body["outcome"]),
  };
}

/**
 * Validate one `event` frame.
 * @param raw - decoded JSON body.
 * @returns the normalized event.
 */
export function parseEvent(raw: unknown): TaskEvent {
  const body = record(raw);
  const kind = requiredString(body["kind"], "kind") as TaskEventKind;
  if (!EVENT_KINDS.includes(kind)) throw new ProtocolError("kind", `unknown kind ${kind}`);
  const payload = body["payload"];
  return {
    taskId: requiredString(body["taskId"], "taskId"),
    leaseId: requiredString(body["leaseId"], "leaseId"),
    seq: nonNegativeInt(body["seq"], "seq"),
    at: nonNegativeInt(body["at"], "at"),
    kind,
    payload: payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {},
  };
}

/**
 * Validate one `log` frame.
 * @param raw - decoded JSON body.
 * @returns the normalized log entry.
 */
export function parseLog(raw: unknown): TaskLogEntry {
  const body = record(raw);
  const kind = requiredString(body["kind"], "kind") as TaskLogKind;
  if (!LOG_KINDS.includes(kind)) throw new ProtocolError("kind", `unknown kind ${kind}`);
  return {
    taskId: requiredString(body["taskId"], "taskId"),
    leaseId: requiredString(body["leaseId"], "leaseId"),
    at: nonNegativeInt(body["at"], "at"),
    kind,
    text: requiredString(body["text"], "text").slice(0, 2000),
  };
}

/** Reject payloads above this size before parsing; a task brief is never this large. */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * Reject anything that cannot survive a JSON round trip unchanged.
 *
 * A structured outcome value is persisted as JSON and read back by a different process, so
 * Date, Map, class instances, undefined holes and cycles are all errors here rather than a
 * silent shape change later.
 */
export function plainJson(value: unknown, field: string): unknown {
  const seen = new Set<object>();
  const walk = (item: unknown, path: string): unknown => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new ProtocolError(path, "expected a finite number");
      return item;
    }
    if (Array.isArray(item)) {
      if (seen.has(item)) throw new ProtocolError(path, "cycle");
      seen.add(item);
      const out = item.map((entry, index) => walk(entry, `${path}[${index}]`));
      seen.delete(item);
      return out;
    }
    if (typeof item === "object") {
      const object = item as Record<string, unknown>;
      if (seen.has(object)) throw new ProtocolError(path, "cycle");
      seen.add(object);
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(object)) {
        if (entry === undefined) continue;
        out[key] = walk(entry, `${path}.${key}`);
      }
      seen.delete(object);
      return out;
    }
    throw new ProtocolError(path, `expected plain JSON, got ${typeof item}`);
  };
  return walk(value, field);
}

function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ProtocolError("body", "expected a JSON object");
  }
  return raw as Record<string, unknown>;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ProtocolError(field, "expected a non-empty string");
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ProtocolError(field, "expected a string");
  return value;
}

function optionalNonEmptyString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, field);
}

function nonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ProtocolError(field, "expected a non-negative integer");
  }
  return value;
}

function positiveInt(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ProtocolError(field, "expected a positive integer");
  }
  return value;
}

function optionalPositiveInt(value: unknown, field: string, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ProtocolError(field, `expected a positive integer no larger than ${max}`);
  }
  return value;
}

function capabilityList(value: unknown, field: string): readonly AgentCapability[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ProtocolError(field, "expected an array");
  return value.map((item, index) => requiredString(item, `${field}[${index}]`)) as AgentCapability[];
}

function enrollDeclared(value: unknown): readonly AgentCapability[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new ProtocolError("declared", "expected an array");
  if (value.length > MAX_CAPABILITY_NAMES) {
    throw new ProtocolError("declared", `expected at most ${MAX_CAPABILITY_NAMES} capabilities`);
  }
  return value.map((item, index) => {
    const name = requiredString(item, `declared[${index}]`);
    if (name.length > MAX_CAPABILITY_NAME_LENGTH) {
      throw new ProtocolError(
        `declared[${index}]`,
        `expected at most ${MAX_CAPABILITY_NAME_LENGTH} characters`,
      );
    }
    return name as AgentCapability;
  });
}

function agentKind(value: unknown): AgentKind {
  if (value === undefined || value === null) return "device";
  if (value !== "dsh" && value !== "device") {
    throw new ProtocolError("kind", "expected dsh or device");
  }
  return value;
}

function outcome(value: unknown): TaskOutcome {
  const body = record(value);
  const kind = requiredString(body["kind"], "outcome.kind");
  const localSessionId = optionalNonEmptyString(body["localSessionId"], "outcome.localSessionId");
  if (kind === "done") {
    const exitCode = body["exitCode"];
    const value = body["value"];
    return {
      kind: "done",
      summary: requiredString(body["summary"], "outcome.summary"),
      ...(typeof exitCode === "number" ? { exitCode } : {}),
      ...(localSessionId === undefined ? {} : { localSessionId }),
      // Structured answers ride `value`; only plain JSON is accepted so the store can
      // round-trip it through JSON without surprises.
      ...(value === undefined ? {} : { value: plainJson(value, "outcome.value") }),
    };
  }
  if (kind === "failed") {
    return {
      kind: "failed",
      error: requiredString(body["error"], "outcome.error"),
      retryable: body["retryable"] === true,
      ...(localSessionId === undefined ? {} : { localSessionId }),
    };
  }
  if (kind === "cancelled") {
    return {
      kind: "cancelled",
      reason: requiredString(body["reason"], "outcome.reason"),
      ...(localSessionId === undefined ? {} : { localSessionId }),
    };
  }
  throw new ProtocolError("outcome.kind", `unknown kind ${kind}`);
}
