/**
 * Gateway-owned SSE push streams.
 *
 * A client opens `GET /client/push/stream` while its process is alive. The
 * stream is bound to the gateway session id carried by the access token, never
 * to a caller-supplied client id or query parameter. The outbox delivers the
 * same content-free payload v1 object to active streams for a subscription's
 * session and suppresses the provider for that session while a stream accepts
 * the write. UnifiedPush/FCM remain the fallback when no stream is active or a
 * write fails.
 *
 * Streams are in-memory per gateway process and never replay events: a client
 * that reconnects must resynchronise from DSH state. This module only owns
 * presence, keepalive comments and safe writes; it does not authenticate
 * requests or build payloads.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-stream
 */

import { GatewayError } from "./http.js";

/** Default keepalive comment interval. */
export const PUSH_STREAM_KEEPALIVE_MS = 15_000;

/** Default concurrent SSE streams per gateway session. */
export const PUSH_STREAM_MAX_PER_SESSION = 4;

const CONNECTED_COMMENT = ": connected\n\n";
const KEEPALIVE_COMMENT = ": keepalive\n\n";

/** A safe push-stream failure. */
export class PushStreamError extends GatewayError {
  constructor(status, code, message) {
    super(status, code, message);
    this.name = "PushStreamError";
  }
}

/** In-memory registry of active push SSE streams keyed by gateway session id. */
export class PushStreamRegistry {
  /**
   * @param options - per-session limit, keepalive interval and clock.
   */
  constructor({
    maxStreamsPerSession = PUSH_STREAM_MAX_PER_SESSION,
    keepaliveMs = PUSH_STREAM_KEEPALIVE_MS,
    now = Date.now,
  } = {}) {
    if (!Number.isFinite(maxStreamsPerSession) || maxStreamsPerSession < 1) {
      throw new TypeError("client-gateway: push stream limit must be a positive number");
    }
    if (!Number.isFinite(keepaliveMs) || keepaliveMs < 1) {
      throw new TypeError("client-gateway: push stream keepalive must be a positive number");
    }
    this.maxStreamsPerSession = Math.floor(maxStreamsPerSession);
    this.keepaliveMs = Math.floor(keepaliveMs);
    this.now = now;
    /** @type {Map<string, Set<object>>} */
    this.streams = new Map();
  }

  /** Number of active streams for one session. */
  count(sessionId) {
    return this.streams.get(sessionId)?.size ?? 0;
  }

  /** Number of active streams across all sessions. */
  countAll() {
    let total = 0;
    for (const set of this.streams.values()) total += set.size;
    return total;
  }

  /** Whether a session currently has at least one stream. */
  hasSession(sessionId) {
    return this.count(sessionId) > 0;
  }

  /** Active session ids, in insertion order. */
  activeSessions() {
    return [...this.streams.keys()];
  }

  /**
   * Register one SSE response for a session.
   * @param options - session id, owner id and the writable SSE response.
   * @returns the stream record.
   */
  register({ sessionId, ownerId = "owner", res } = {}) {
    if (typeof sessionId !== "string" || sessionId === "") {
      throw new PushStreamError(400, "gateway/push-session-required", "an access token with a session is required");
    }
    if (res === null || typeof res !== "object" || typeof res.write !== "function" || typeof res.on !== "function") {
      throw new TypeError("client-gateway: push stream requires a writable response");
    }
    if (this.count(sessionId) >= this.maxStreamsPerSession) {
      throw new PushStreamError(
        409,
        "gateway/push-stream-limit-exceeded",
        "push stream limit reached for this session",
      );
    }
    const record = {
      sessionId,
      ownerId,
      res,
      openedAt: this.now(),
      closed: false,
      timer: undefined,
      cleanup: undefined,
    };
    let set = this.streams.get(sessionId);
    if (set === undefined) {
      set = new Set();
      this.streams.set(sessionId, set);
    }
    set.add(record);
    record.cleanup = () => this.remove(record);
    res.on("close", record.cleanup);
    res.on("end", record.cleanup);
    res.on("error", record.cleanup);
    record.timer = setInterval(() => {
      this.write(record, KEEPALIVE_COMMENT);
    }, this.keepaliveMs);
    if (typeof record.timer.unref === "function") record.timer.unref();
    return record;
  }

  /** Remove one stream record, clearing its timer and response listeners. */
  unregister(record) {
    return this.remove(record);
  }

  remove(record) {
    if (record === null || typeof record !== "object" || record.closed === true) return false;
    record.closed = true;
    if (record.timer !== undefined) {
      clearInterval(record.timer);
      record.timer = undefined;
    }
    const set = this.streams.get(record.sessionId);
    if (set !== undefined) {
      set.delete(record);
      if (set.size === 0) this.streams.delete(record.sessionId);
    }
    if (typeof record.res.off === "function" && record.cleanup !== undefined) {
      record.res.off("close", record.cleanup);
      record.res.off("end", record.cleanup);
      record.res.off("error", record.cleanup);
    }
    return true;
  }

  /** Write one SSE chunk safely, dropping a dead stream instead of throwing. */
  write(record, chunk) {
    if (record.closed === true || record.res.writableEnded === true || record.res.destroyed === true) {
      this.remove(record);
      return false;
    }
    try {
      record.res.write(chunk);
      return true;
    } catch {
      this.remove(record);
      return false;
    }
  }

  /**
   * Deliver one content-free push payload to every stream of a session.
   * @returns the number of streams the event was written to.
   */
  deliver(sessionId, payload) {
    const set = this.streams.get(sessionId);
    if (set === undefined || set.size === 0) return 0;
    let data;
    try {
      data = JSON.stringify(payload);
    } catch {
      return 0;
    }
    if (typeof data !== "string") return 0;
    const frame = `event: push\ndata: ${data}\n\n`;
    let written = 0;
    for (const record of [...set]) {
      if (this.write(record, frame)) written += 1;
    }
    return written;
  }

  /** End and remove every stream for one session (logout/revocation). */
  closeSession(sessionId) {
    const set = this.streams.get(sessionId);
    if (set === undefined) return 0;
    let closed = 0;
    for (const record of [...set]) {
      this.remove(record);
      try {
        record.res.end();
      } catch {
        // The peer is already gone.
      }
      closed += 1;
    }
    return closed;
  }

  /** End and remove all streams (gateway shutdown). */
  closeAll() {
    let closed = 0;
    for (const sessionId of [...this.streams.keys()]) closed += this.closeSession(sessionId);
    return closed;
  }

  /** The initial comment written when a stream opens. */
  static get connectedComment() {
    return CONNECTED_COMMENT;
  }
}
