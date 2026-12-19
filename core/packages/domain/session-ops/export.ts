import { createHash } from "node:crypto";

/**
 * Lossless JSON export of one cloud conversation.
 *
 * The input is the DSH 0.3 `SessionLogSnapshot` contract: `session` (the immutable header), the
 * number of inherited events, and the complete replay-validated event log in seq order. This
 * module only shapes the bytes; reading, flushing live sessions, and validating ownership happen
 * in the plugin through DSH's native session services. The checksum covers the logical log
 * (`session` + inherited count + events), not the pretty-printed envelope, so two exports of the
 * same committed state compare equal.
 */
export const SESSION_EXPORT_FORMAT = "astronexus-session-export-v1";

export interface SessionLogSnapshot {
  /** DSH 0.3 SessionLogSnapshot.session: the cloned immutable session header. */
  readonly session: unknown;
  readonly inheritedEventCount: number;
  readonly events: readonly unknown[];
}

export interface SessionExportDocument extends SessionLogSnapshot {
  readonly format: typeof SESSION_EXPORT_FORMAT;
  readonly exportedAt: string;
  readonly sessionId: string;
  readonly eventCount: number;
  readonly sha256: string;
}

function snapshotOf(input: SessionLogSnapshot): SessionLogSnapshot {
  if (input === null || typeof input !== "object") throw new Error("session snapshot is required");
  if (input.session === null || typeof input.session !== "object" || Array.isArray(input.session)) {
    throw new Error("session must be an object");
  }
  if (!Array.isArray(input.events)) throw new Error("session events must be an array");
  const inherited = Number(input.inheritedEventCount);
  if (!Number.isSafeInteger(inherited) || inherited < 0) {
    throw new Error("inheritedEventCount must be a non-negative integer");
  }
  return {
    session: input.session,
    inheritedEventCount: inherited,
    events: input.events,
  };
}

function sha256Of(snapshot: SessionLogSnapshot): string {
  const canonical = JSON.stringify({
    session: snapshot.session,
    inheritedEventCount: snapshot.inheritedEventCount,
    events: snapshot.events,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function buildSessionExport(
  input: SessionLogSnapshot,
  exportedAt: number = Date.now(),
): SessionExportDocument {
  const snapshot = snapshotOf(input);
  const header = snapshot.session as { id?: unknown };
  const sessionId = typeof header.id === "string" ? header.id : "";
  if (sessionId === "") throw new Error("session id is required");
  return {
    format: SESSION_EXPORT_FORMAT,
    exportedAt: new Date(exportedAt).toISOString(),
    sessionId,
    session: snapshot.session,
    inheritedEventCount: snapshot.inheritedEventCount,
    eventCount: snapshot.events.length,
    events: snapshot.events,
    sha256: sha256Of(snapshot),
  };
}

/** Pretty-printed JSON plus a trailing newline; the checksum is independent of this formatting. */
export function serializeSessionExport(
  input: SessionLogSnapshot,
  exportedAt: number = Date.now(),
): string {
  return `${JSON.stringify(buildSessionExport(input, exportedAt), null, 2)}\n`;
}
