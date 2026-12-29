/**
 * Push outbox: dedupe, at-least-once retry and fail-closed provider dispatch.
 *
 * The outbox is in-memory in alpha.5. It is deliberately decoupled from the
 * relay path and from the still-missing DSH owner event observer: an observer
 * calls `enqueue` for owner-visible events and `flush` on its own schedule.
 *
 * Duplicate upstream identities are suppressed for a configurable window. A
 * failed provider send is audited; a configured-off provider is never treated
 * as success. Provider `UNREGISTERED` results remove the subscription.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-outbox
 */

import { randomUUID } from "node:crypto";

import { buildPushPayload, classifyPushEvent } from "./push.js";

const HIGH_PRIORITY_KINDS = new Set(["approval.requested", "question.requested", "security.alert"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** In-memory push outbox for one gateway process. */
export class PushOutbox {
  /**
   * @param options - registry, provider registry, optional SSE stream registry,
   *   audit sink and retry policy.
   */
  constructor({
    registry,
    providers,
    streams,
    audit = { record() {} },
    now = Date.now,
    ttlMs = 10 * 60 * 1000,
    maxAttempts = 5,
    baseBackoffMs = 1000,
    maxBackoffMs = 60_000,
    dedupeWindowMs = 24 * 60 * 60 * 1000,
    maxEntries = 1000,
    log = () => {},
  } = {}) {
    if (registry === undefined) throw new TypeError("client-gateway: push outbox requires a registry");
    if (providers === undefined) throw new TypeError("client-gateway: push outbox requires providers");
    this.registry = registry;
    this.providers = providers;
    this.streams = streams;
    this.audit = audit;
    this.now = now;
    this.ttlMs = ttlMs;
    this.maxAttempts = maxAttempts;
    this.baseBackoffMs = baseBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.dedupeWindowMs = dedupeWindowMs;
    this.maxEntries =
      typeof maxEntries === "number" && Number.isFinite(maxEntries) && maxEntries > 0
        ? Math.floor(maxEntries)
        : 1000;
    this.log = log;
    this.entries = new Map();
    this.seen = new Map();
  }

  pruneSeen(current) {
    for (const [key, seenAt] of this.seen) {
      if (current - seenAt > this.dedupeWindowMs) this.seen.delete(key);
    }
  }

  pruneEntries(current) {
    for (const [id, entry] of this.entries) {
      if (entry.status !== "pending" && current - entry.createdAt > this.dedupeWindowMs) {
        this.entries.delete(id);
      }
    }
  }

  /**
   * Queue one owner-visible event. Duplicate dedupe keys are rejected.
   * @param event - flat upstream event candidate.
   * @returns `{ ok: true, entry }` or a safe rejection.
   */
  enqueue(event) {
    const classified = classifyPushEvent(event);
    if (classified === undefined) {
      this.audit.record({
        event: "push.denied",
        outcome: "denied",
        reason: "gateway/push-event-unsupported",
      });
      return { ok: false, code: "gateway/push-event-unsupported" };
    }
    const current = this.now();
    this.pruneSeen(current);
    this.pruneEntries(current);
    if (classified.dedupeKey !== undefined && this.seen.has(classified.dedupeKey)) {
      return { ok: false, duplicate: true, code: "gateway/push-duplicate", kind: classified.kind };
    }
    if (this.entries.size >= this.maxEntries) {
      this.audit.record({
        event: "push.denied",
        outcome: "denied",
        reason: "gateway/push-outbox-full",
      });
      return { ok: false, code: "gateway/push-outbox-full" };
    }
    const id = randomUUID();
    const entry = {
      id,
      payloadId: randomUUID(),
      kind: classified.kind,
      target: classified.target,
      dedupeKey: classified.dedupeKey ?? id,
      createdAt: current,
      expiresAt: current + this.ttlMs,
      attempts: 0,
      nextAttemptAt: current,
      status: "pending",
      lastError: undefined,
    };
    this.entries.set(id, entry);
    if (classified.dedupeKey !== undefined) this.seen.set(classified.dedupeKey, current);
    return {
      ok: true,
      entry: {
        id: entry.id,
        kind: entry.kind,
        dedupeKey: entry.dedupeKey,
        expiresAt: entry.expiresAt,
      },
    };
  }

  payloadFor(entry) {
    return buildPushPayload({
      kind: entry.kind,
      target: entry.target,
      id: entry.payloadId,
      ts: Math.floor(entry.createdAt / 1000),
    });
  }

  retryOrFail(entry, current) {
    if (entry.attempts >= this.maxAttempts) {
      entry.status = "failed";
      return;
    }
    entry.status = "pending";
    entry.nextAttemptAt =
      current + Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.max(0, entry.attempts - 1));
  }

  /**
   * Send all due entries to active owner subscriptions.
   * @param options - owner id.
   * @returns delivery summary; failures are explicit and audited.
   */
  async flush({ ownerId = "owner" } = {}) {
    const current = this.now();
    const summary = {
      ok: true,
      processed: 0,
      delivered: 0,
      failed: 0,
      skipped: 0,
      results: [],
    };
    for (const entry of [...this.entries.values()]) {
      if (entry.status !== "pending") continue;
      if (entry.expiresAt <= current) {
        entry.status = "expired";
        entry.lastError = "gateway/push-outbox-expired";
        this.audit.record({
          event: "push.fail",
          outcome: "error",
          reason: "gateway/push-outbox-expired",
          kind: entry.kind,
        });
        summary.failed += 1;
        summary.results.push({ id: entry.id, kind: entry.kind, ok: false, code: "gateway/push-outbox-expired" });
        continue;
      }
      if (entry.nextAttemptAt > current) {
        summary.skipped += 1;
        continue;
      }
      summary.processed += 1;
      const payload = this.payloadFor(entry);
      const targets = this.registry.dispatchTargets(ownerId);
      if (targets.length === 0) {
        // A live app stream is itself a push consumer: it can receive attention events even
        // before the killed-process UnifiedPush subscription has been registered. Prefer it
        // when there are no provider targets at all; a stream write failure still falls through
        // to the existing no-subscription retry.
        if (this.streams !== undefined && typeof this.streams.activeSessions === "function") {
          let streamed = 0;
          for (const sessionId of this.streams.activeSessions()) {
            let written = 0;
            try {
              written = this.streams.deliver(sessionId, payload);
            } catch (error) {
              this.log("push stream deliver failed:", error instanceof Error ? error.message : String(error));
              written = 0;
            }
            if (typeof written === "number" && written > 0) streamed += 1;
          }
          if (streamed > 0) {
            entry.status = "sent";
            entry.lastError = undefined;
            summary.delivered += 1;
            this.audit.record({
              event: "push.dispatch",
              outcome: "ok",
              kind: entry.kind,
              provider: "stream",
              attempt: entry.attempts + 1,
            });
            summary.results.push({ id: entry.id, kind: entry.kind, ok: true, delivered: streamed });
            continue;
          }
        }
        entry.attempts += 1;
        entry.lastError = "gateway/push-no-subscriptions";
        this.audit.record({
          event: "push.fail",
          outcome: "error",
          reason: "gateway/push-no-subscriptions",
          kind: entry.kind,
          attempt: entry.attempts,
        });
        this.retryOrFail(entry, current);
        summary.failed += 1;
        summary.results.push({ id: entry.id, kind: entry.kind, ok: false, code: "gateway/push-no-subscriptions" });
        continue;
      }

      const priority = HIGH_PRIORITY_KINDS.has(entry.kind) ? "high" : "normal";
      const collapseKey =
        entry.target !== undefined && entry.target.sessionId !== undefined
          ? `${entry.kind}:${entry.target.sessionId}`
          : undefined;
      let delivered = 0;
      let retryable = false;
      let lastCode = "gateway/push-provider-error";
      const streamAttempted = new Set();
      const streamDelivered = new Set();

      for (const target of targets) {
        // A live SSE stream for the target's session is the preferred transport:
        // the app already has the event, so the provider must not notify it again.
        // Deliver at most once per session even when that session has several
        // provider subscriptions; later targets reuse the same presence decision.
        if (this.streams !== undefined && typeof target.sessionId === "string" && target.sessionId !== "") {
          let streamed = streamDelivered.has(target.sessionId);
          if (!streamed && !streamAttempted.has(target.sessionId)) {
            streamAttempted.add(target.sessionId);
            let written = 0;
            try {
              written = this.streams.deliver(target.sessionId, payload);
            } catch (error) {
              this.log("push stream deliver failed:", error instanceof Error ? error.message : String(error));
              written = 0;
            }
            if (typeof written === "number" && written > 0) {
              streamDelivered.add(target.sessionId);
              streamed = true;
            }
          }
          if (streamed) {
            delivered += 1;
            this.audit.record({
              event: "push.dispatch",
              outcome: "ok",
              kind: entry.kind,
              provider: "stream",
              platform: target.platform,
              subscriptionId: target.id,
              attempt: entry.attempts + 1,
            });
            continue;
          }
        }
        const provider = this.providers.get(target.provider);
        let result;
        if (provider === undefined) {
          result = { ok: false, code: "gateway/push-provider-unsupported", retryable: false };
        } else if (!provider.configured) {
          result = { ok: false, code: "gateway/push-provider-not-configured", retryable: true, failClosed: true };
        } else {
          try {
            result = await provider.send({
              token: target.token,
              keys: target.keys,
              payload,
              subscription: { id: target.id, provider: target.provider, platform: target.platform },
              priority,
              collapseKey,
              ttlSeconds: Math.max(1, Math.floor((entry.expiresAt - current) / 1000)),
            });
          } catch (error) {
            this.log("push provider send failed:", error instanceof Error ? error.message : String(error));
            result = { ok: false, code: "gateway/push-provider-error", retryable: true };
          }
        }
        if (result !== null && typeof result === "object" && result.ok === true) {
          delivered += 1;
          this.registry.recordSuccess(target.id);
          this.audit.record({
            event: "push.dispatch",
            outcome: "ok",
            kind: entry.kind,
            provider: target.provider,
            platform: target.platform,
            subscriptionId: target.id,
            attempt: entry.attempts + 1,
          });
          continue;
        }
        const code =
          result !== null && typeof result === "object" && typeof result.code === "string"
            ? result.code
            : "gateway/push-provider-error";
        lastCode = code;
        if (
          (result !== null && typeof result === "object" && result.unregistered === true) ||
          code.includes("unregistered")
        ) {
          const removed = this.registry.removeUnregistered(target.id);
          this.audit.record({
            event: "push.revoke",
            outcome: "ok",
            reason: "unregistered",
            kind: entry.kind,
            provider: target.provider,
            platform: target.platform,
            subscriptionId: target.id,
            count: removed ? 1 : 0,
          });
          continue;
        }
        this.registry.recordFailure(target.id);
        this.audit.record({
          event: "push.fail",
          outcome: "error",
          reason: code,
          kind: entry.kind,
          provider: target.provider,
          platform: target.platform,
          subscriptionId: target.id,
          attempt: entry.attempts + 1,
        });
        if (result !== null && typeof result === "object" && result.retryable === false) {
          // A non-retryable provider rejection still leaves other targets worth trying.
          lastCode = code;
        } else {
          retryable = true;
        }
      }

      entry.attempts += 1;
      if (delivered > 0) {
        entry.status = "sent";
        entry.lastError = undefined;
        summary.delivered += 1;
        summary.results.push({ id: entry.id, kind: entry.kind, ok: true, delivered });
      } else {
        entry.lastError = lastCode;
        if (retryable) this.retryOrFail(entry, current);
        else entry.status = "failed";
        summary.failed += 1;
        summary.results.push({ id: entry.id, kind: entry.kind, ok: false, code: lastCode });
      }
    }
    this.pruneEntries(current);
    summary.ok = summary.failed === 0;
    return summary;
  }

  /** Convenience: enqueue one event and immediately flush due entries. */
  async dispatch(event, options = {}) {
    const queued = this.enqueue(event);
    if (!queued.ok) return queued;
    const flushed = await this.flush(options);
    return { ...queued, flush: flushed };
  }
}
