/**
 * Content-free push payload v1 and the event classifier.
 *
 * Push is an attention hint, never a data channel. The payload carries only a
 * gateway-generated opaque id, a closed-set kind, a timestamp and a small set of
 * locating ids. Titles, message text, tool arguments/results, tokens, cookies and
 * provider credentials are never copied from an upstream event.
 *
 * The classifier is deliberately a pure allowlist. An observer must still be
 * wired to an owner-only DSH event source; this module does not subscribe to
 * anything by itself.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push
 */

import { randomUUID } from "node:crypto";

/** Payload schema version fixed by docs/57. */
export const PUSH_PAYLOAD_VERSION = 1;

/** Closed set of pushable attention kinds. */
export const PUSH_KINDS = Object.freeze([
  "approval.requested",
  "question.requested",
  "job.completed",
  "job.failed",
  "session.completed",
  "session.failed",
  "client.update.completed",
  "client.update.failed",
  "security.alert",
]);

/** Locating ids that may appear in a payload `target`. */
export const PUSH_TARGET_KEYS = Object.freeze([
  "sessionId",
  "jobId",
  "requestId",
  "questionId",
  "deviceId",
  "updateId",
]);

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/u;

const ALIASES = new Map([
  ["approval.requested", "approval.requested"],
  ["permission.requested", "approval.requested"],
  ["permission.pending", "approval.requested"],
  ["permissions.pending", "approval.requested"],
  ["question.requested", "question.requested"],
  ["userQuestion.requested", "question.requested"],
  ["userQuestions.requested", "question.requested"],
  ["userQuestions.pending", "question.requested"],
  ["job.completed", "job.completed"],
  ["job.failed", "job.failed"],
  ["session.completed", "session.completed"],
  ["session.failed", "session.failed"],
  ["client.update.completed", "client.update.completed"],
  ["client.update.failed", "client.update.failed"],
  ["security.alert", "security.alert"],
  ["security.alert.raised", "security.alert"],
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeId(value) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim();
  return ID_PATTERN.test(text) ? text : undefined;
}

function normalizedStatus(value) {
  return typeof value === "string" ? value.toLowerCase() : undefined;
}

function completedStatus(status) {
  return status === "completed" || status === "complete" || status === "succeeded" || status === "success" || status === "done";
}

function failedStatus(status) {
  return status === "failed" || status === "failure" || status === "error";
}

/**
 * Keep only known locating ids. Any other property, including tokens, cookies,
 * text or nested objects, is dropped.
 * @param input - candidate target object.
 * @returns sanitized target, or undefined when empty.
 */
export function sanitizePushTarget(input) {
  if (!isRecord(input)) return undefined;
  const target = {};
  for (const key of PUSH_TARGET_KEYS) {
    const value = safeId(input[key]);
    if (value !== undefined) target[key] = value;
  }
  return Object.keys(target).length > 0 ? target : undefined;
}

function targetFromEvent(event, data, nested) {
  return sanitizePushTarget({
    sessionId: event.sessionId ?? data.sessionId ?? nested.sessionId,
    jobId: event.jobId ?? data.jobId ?? nested.jobId,
    requestId: event.requestId ?? event.approvalId ?? event.permissionRequestId ?? data.requestId ?? nested.requestId,
    questionId: event.questionId ?? event.question?.id ?? data.questionId ?? nested.questionId,
    deviceId: event.deviceId ?? event.device?.id ?? data.deviceId ?? nested.deviceId,
    updateId: event.updateId ?? event.update?.id ?? data.updateId ?? nested.updateId,
  });
}

function terminalKind(base, status) {
  if (completedStatus(status)) return `${base}.completed`;
  if (failedStatus(status)) return `${base}.failed`;
  return undefined;
}

function dedupeComponent(value) {
  return safeId(value);
}

function prefixed(kind, value) {
  return value === undefined ? undefined : `${kind}:${value}`;
}

/**
 * Build a stable dedupe key from the upstream identity, never from message content.
 * The key stays server-side; only the opaque payload id leaves the gateway.
 * @param event - upstream event candidate.
 * @param kind - classified kind.
 * @param target - sanitized target.
 * @returns dedupe key, or undefined when the event has no stable identity.
 */
export function pushDedupeKey(event, kind, target) {
  const eventId = dedupeComponent(event.eventId ?? event.id);
  const safeTarget = target ?? {};
  switch (kind) {
    case "approval.requested":
      return prefixed(kind, safeTarget.requestId ?? eventId ?? safeTarget.sessionId);
    case "question.requested":
      return prefixed(kind, safeTarget.questionId ?? eventId ?? safeTarget.sessionId);
    case "job.completed":
    case "job.failed":
      return prefixed(kind, safeTarget.jobId ?? eventId ?? safeTarget.sessionId);
    case "session.completed":
    case "session.failed": {
      const sequence = dedupeComponent(event.seq ?? event.sequence);
      const session = safeTarget.sessionId ?? eventId;
      return session === undefined ? undefined : prefixed(kind, `${session}:${sequence ?? eventId ?? kind}`);
    }
    case "client.update.completed":
    case "client.update.failed":
      return prefixed(kind, safeTarget.updateId ?? safeTarget.deviceId ?? eventId);
    case "security.alert":
      return prefixed(kind, eventId ?? safeTarget.deviceId ?? safeTarget.requestId);
    default:
      return undefined;
  }
}

/**
 * Classify one owner-visible upstream event into the closed push allowlist.
 * Unknown shapes, device/executor events and unsupported statuses fail closed.
 * @param event - flat event candidate; content fields are ignored.
 * @returns `{ kind, target, dedupeKey }` or undefined.
 */
export function classifyPushEvent(event) {
  if (!isRecord(event)) return undefined;
  if (event.ownerVisible === false || event.executor === true || event.deviceAgent === true) return undefined;
  if (event.visibility === "device" || event.visibility === "executor") return undefined;
  if (event.source === "device" || event.source === "executor") return undefined;
  if (event.actorKind === "device") return undefined;

  const data = isRecord(event.data) ? event.data : {};
  const nested = isRecord(event.target) ? event.target : {};
  const rawKind =
    typeof event.kind === "string"
      ? event.kind
      : typeof event.type === "string"
        ? event.type
        : typeof event.event === "string"
          ? event.event
          : undefined;
  if (rawKind === undefined) return undefined;

  const status = normalizedStatus(event.status ?? data.status);
  let kind = ALIASES.get(rawKind);

  if (kind === undefined) {
    if (rawKind === "job.finished" || rawKind === "job.terminal" || rawKind === "job") {
      kind = terminalKind("job", status);
    } else if (rawKind === "session.finished" || rawKind === "session.terminal" || rawKind === "session") {
      kind = terminalKind("session", status);
    } else if (rawKind === "client.update.finished" || rawKind === "client.update.terminal" || rawKind === "client.update") {
      kind = terminalKind("client.update", status);
    }
  }

  if (kind === undefined) return undefined;

  // A terminal event can carry the opposite status; trust the status over the label.
  if (kind === "job.completed" && failedStatus(status)) kind = "job.failed";
  if (kind === "job.failed" && completedStatus(status)) kind = "job.completed";
  if (kind === "session.completed" && failedStatus(status)) kind = "session.failed";
  if (kind === "session.failed" && completedStatus(status)) kind = "session.completed";
  if (kind === "client.update.completed" && failedStatus(status)) kind = "client.update.failed";
  if (kind === "client.update.failed" && completedStatus(status)) kind = "client.update.completed";

  const target = targetFromEvent(event, data, nested);
  return { kind, target, dedupeKey: pushDedupeKey(event, kind, target) };
}

/**
 * Build the content-free v1 payload.
 * @param options - kind, optional target, optional opaque id and unix-second timestamp.
 * @returns payload object with exactly `v`, `id`, `kind`, `ts` and optional `target`.
 */
export function buildPushPayload({ kind, target, id = randomUUID(), ts = Math.floor(Date.now() / 1000) } = {}) {
  if (!PUSH_KINDS.includes(kind)) {
    throw new TypeError(`client-gateway: unsupported push kind ${String(kind)}`);
  }
  if (typeof id !== "string" || id === "") {
    throw new TypeError("client-gateway: push payload id must be a non-empty string");
  }
  if (typeof ts !== "number" || !Number.isFinite(ts)) {
    throw new TypeError("client-gateway: push payload ts must be a finite number");
  }
  const payload = {
    v: PUSH_PAYLOAD_VERSION,
    id,
    kind,
    ts: Math.floor(ts),
  };
  const safeTarget = sanitizePushTarget(target);
  if (safeTarget !== undefined) payload.target = safeTarget;
  return payload;
}

/**
 * Validate that a value is exactly a content-free v1 payload.
 * @param payload - decoded client-side payload.
 * @returns whether the schema is valid.
 */
export function isPushPayload(payload) {
  if (!isRecord(payload)) return false;
  if (payload.v !== PUSH_PAYLOAD_VERSION) return false;
  if (typeof payload.id !== "string" || payload.id === "") return false;
  if (!PUSH_KINDS.includes(payload.kind)) return false;
  if (typeof payload.ts !== "number" || !Number.isFinite(payload.ts)) return false;
  const allowed = new Set(["v", "id", "kind", "ts", "target"]);
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) return false;
  }
  if (payload.target !== undefined) {
    if (!isRecord(payload.target)) return false;
    for (const [key, value] of Object.entries(payload.target)) {
      if (!PUSH_TARGET_KEYS.includes(key) || safeId(value) === undefined) return false;
    }
  }
  return true;
}
