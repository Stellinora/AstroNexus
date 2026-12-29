/**
 * Append-only JSONL audit for gateway decisions.
 *
 * Callers pass only decision metadata. Tokens, cookies, owner secrets and upstream
 * response headers must never be placed in an audit entry; the helper deliberately
 * accepts a closed set of fields and drops anything else.
 *
 * @module @astronexus/dsh-plugin-client-gateway/audit
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const FIELDS = [
  "event",
  "outcome",
  "reason",
  "principal",
  "auth",
  "method",
  "path",
  "status",
  "upstreamStatus",
  "origin",
  "remoteAddress",
  "requestId",
  "durationMs",
  "pairingId",
  "sessionId",
  "elevationRequestId",
  "elevationGrantId",
  "approverSessionId",
  "actorSessionId",
  "expiresAt",
  "scopes",
  "requiredScopes",
  "scope",
  "subscriptionId",
  "provider",
  "platform",
  "kind",
  "operation",
  "attempt",
  "removed",
  "count",
];

function scalar(value) {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  );
}

function stringList(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? [...value] : undefined;
}

/** One append-only audit sink. */
export class AuditLog {
  /**
   * @param path - resolved JSONL file path.
   * @param options - clock and diagnostic sink.
   */
  constructor(path, { now = Date.now, log = () => {} } = {}) {
    this.path = path;
    this.now = now;
    this.log = log;
    mkdirSync(dirname(path), { recursive: true });
  }

  /**
   * Append one entry. An audit failure is reported to the diagnostic sink but does
   * not rewrite an already-decided response; activation and the startup directory
   * check are where an unusable audit path fails closed.
   * @param entry - closed-set decision metadata.
   */
  record(entry) {
    const output = { timestamp: new Date(this.now()).toISOString() };
    for (const field of FIELDS) {
      const value = entry[field];
      if (field === "scopes" || field === "requiredScopes") {
        const list = stringList(value);
        if (list !== undefined) output[field] = list;
      } else if (value !== undefined && scalar(value)) {
        output[field] = value;
      }
    }
    try {
      appendFileSync(this.path, `${JSON.stringify(output)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      this.log("audit write failed:", error instanceof Error ? error.message : String(error));
    }
  }
}
