/**
 * In-memory fixed-window rate limiter keyed by the caller's socket address.
 *
 * The gateway is a single-process front door; this is a request budget, not a
 * distributed quota. Keys are pruned opportunistically so an attacker cannot grow
 * the map without bound.
 *
 * @module @astronexus/dsh-plugin-client-gateway/rate-limit
 */

/** One fixed-window limiter. */
export class RateLimiter {
  /**
   * @param options - window length, request budget and clock.
   */
  constructor({ windowMs, max, now = Date.now } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.now = now;
    this.buckets = new Map();
  }

  /**
   * Consume one request from a key.
   * @param key - usually a remote address.
   * @returns whether the request may proceed and the retry delay when it may not.
   */
  take(key) {
    const current = this.now();
    let bucket = this.buckets.get(key);
    if (bucket === undefined || current >= bucket.resetAt) {
      bucket = { count: 0, resetAt: current + this.windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (this.buckets.size > 4096) this.prune(current);
    if (bucket.count > this.max) {
      return { allowed: false, retryAfterMs: Math.max(0, bucket.resetAt - current) };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Drop expired windows. */
  prune(current = this.now()) {
    for (const [key, bucket] of this.buckets) {
      if (current >= bucket.resetAt) this.buckets.delete(key);
    }
  }
}
