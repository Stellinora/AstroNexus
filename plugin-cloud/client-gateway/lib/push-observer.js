/**
 * Owner-only DSH event observer for client-gateway push.
 *
 * The observer uses the gateway's private DSH owner session (never a client
 * connection) to subscribe to the owner-visible HTTP sources that exist in this
 * repository:
 *
 *   - `/_astronexus/permissions/stream` (session-scoped pending device requests)
 *   - `/_astronexus/tasks/stream` (task snapshots, terminal transitions)
 *   - `/_astronexus/devices/stream` (device version changes wake the update poll)
 *   - `/_astronexus/devices/update-status` (polled terminal client-update results)
 *
 * It classifies only the closed push allowlist and delegates dedupe, TTL and
 * provider dispatch to the existing `PushOutbox`. Every synthetic event carries
 * locating ids only; upstream titles, objectives, intents, capabilities and
 * credentials are never copied into a payload or audit entry.
 *
 * DSH tool approvals, `userQuestions/*` and session turn events are only
 * available through DSH's mux/`$events` streams, which this observer does not
 * consume. Those kinds are therefore not emitted until a stable owner HTTP
 * source is verified.
 *
 * @module @astronexus/dsh-plugin-client-gateway/push-observer
 */

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/u;
const SESSION_ID_LIMIT = 256;

const TASK_TERMINAL = new Set(["done", "failed", "cancelled"]);
const UPDATE_TERMINAL = new Set(["succeeded", "failed", "rolled_back", "cancelled", "expired"]);

const DEFAULT_UPDATE_POLL_MS = 30_000;
const DEFAULT_SESSION_REFRESH_MS = 15_000;
const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 60_000;
const DEFAULT_MAX_PERMISSION_STREAMS = 64;
const DEFAULT_MAX_EVENT_BYTES = 512 * 1024;
const DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024;
const DEFAULT_STREAM_IDLE_MS = 60_000;
const DEFAULT_JSON_TIMEOUT_MS = 10_000;
const DEFAULT_FLUSH_RETRY_MS = 1_000;
const DEFAULT_MAX_TRACKED = 2_000;
const DEFAULT_STABLE_CONNECTION_MS = 5_000;
const DEFAULT_MAX_PENDING_PER_SNAPSHOT = 500;
const DEFAULT_MAX_TASKS_PER_SNAPSHOT = 500;
const DEFAULT_AUTH_REFRESH_COOLDOWN_MS = 1_000;
const DEFAULT_INITIAL_TERMINAL_WINDOW_MS = 5 * 60 * 1000;

class ObserverError extends Error {
  constructor(code) {
    super(code);
    this.name = "ObserverError";
    this.code = code;
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeId(value) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value).trim();
  return ID_PATTERN.test(text) ? text : undefined;
}

function safeSessionId(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (text === "" || text.length > SESSION_ID_LIMIT || /[\u0000-\u001f\u007f]/u.test(text)) return undefined;
  return text;
}

function numberValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function errorCode(error, fallback) {
  if (error !== null && typeof error === "object" && typeof error.code === "string") {
    if (/^gateway\/[a-z0-9-]+$/u.test(error.code)) return error.code;
  }
  return fallback;
}

function isSse(headers) {
  const type = headers?.["content-type"];
  return typeof type === "string" && type.toLowerCase().startsWith("text/event-stream");
}

/** One reconnectable SSE subscription owned by the observer. */
class OwnerSseConnection {
  constructor({ observer, key, kind, sessionId, path, eventName, onEvent }) {
    this.observer = observer;
    this.key = key;
    this.kind = kind;
    this.sessionId = sessionId;
    this.path = path;
    this.eventName = eventName;
    this.onEvent = onEvent;
    this.state = "stopped";
    this.attempts = 0;
    this.stopped = true;
    this.request = undefined;
    this.response = undefined;
    this.reconnectTimer = undefined;
    this.stableTimer = undefined;
    this.buffer = "";
    this.lastEventAt = undefined;
    this.lastErrorCode = undefined;
  }

  start() {
    this.stopped = false;
    this.state = "connecting";
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.state = "stopped";
    this.clearReconnectTimer();
    this.clearStableTimer();
    this.buffer = "";
    const response = this.response;
    const request = this.request;
    this.response = undefined;
    this.request = undefined;
    if (response !== undefined) {
      try {
        response.destroy();
      } catch {
        // Already closed.
      }
    }
    if (request !== undefined) {
      try {
        request.destroy();
      } catch {
        // Already closed.
      }
    }
  }

  clearReconnectTimer() {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  clearStableTimer() {
    if (this.stableTimer !== undefined) {
      clearTimeout(this.stableTimer);
      this.stableTimer = undefined;
    }
  }

  scheduleReconnect(delay) {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, Math.max(1, delay));
    this.reconnectTimer.unref?.();
  }

  failAttempt(code) {
    this.state = "backoff";
    this.lastErrorCode = code;
    this.observer.recordError(this.kind, code);
    const delay = this.observer.reconnectDelay(this.attempts);
    this.attempts += 1;
    this.scheduleReconnect(delay);
  }

  async connect() {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.state = "connecting";
    try {
      await this.observer.upstream.ensure();
    } catch (error) {
      this.failAttempt(errorCode(error, "gateway/push-observer-auth-failed"));
      return;
    }
    if (this.stopped) return;
    let request;
    try {
      request = this.observer.upstream.request("GET", this.path, {
        accept: "text/event-stream",
        "cache-control": "no-cache",
        "user-agent": "astronexus-client-gateway",
      });
    } catch {
      this.failAttempt("gateway/push-observer-request-failed");
      return;
    }
    this.request = request;
    let response;
    let settled = false;
    const finish = (code, { refreshAuth = false } = {}) => {
      if (settled) return;
      settled = true;
      this.request = undefined;
      this.response = undefined;
      this.buffer = "";
      this.clearStableTimer();
      if (response !== undefined) {
        try {
          response.destroy();
        } catch {
          // Already closed.
        }
      }
      try {
        request.destroy();
      } catch {
        // Already closed.
      }
      if (this.stopped) {
        this.state = "stopped";
        return;
      }
      this.lastErrorCode = code;
      this.observer.recordError(this.kind, code);
      this.state = "backoff";
      const delay = this.observer.reconnectDelay(this.attempts);
      this.attempts += 1;
      if (refreshAuth) {
        const schedule = () => this.scheduleReconnect(delay);
        this.observer.refreshOwnerSession().then(schedule, schedule);
      } else {
        this.scheduleReconnect(delay);
      }
    };

    request.on("response", (res) => {
      response = res;
      this.response = res;
      const status = res.statusCode ?? 0;
      if (status === 401) {
        res.resume();
        finish("gateway/push-observer-unauthorized", { refreshAuth: true });
        return;
      }
      if (status !== 200 || !isSse(res.headers)) {
        res.resume();
        finish("gateway/push-observer-stream-rejected");
        return;
      }
      this.state = "connected";
      this.clearStableTimer();
      this.stableTimer = setTimeout(() => {
        this.stableTimer = undefined;
        this.attempts = 0;
      }, this.observer.stableConnectionMs);
      this.stableTimer.unref?.();
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (settled || this.stopped) return;
        this.onData(chunk, finish);
      });
      res.on("end", () => finish("gateway/push-observer-stream-ended"));
      res.on("error", () => finish("gateway/push-observer-stream-error"));
      res.on("aborted", () => finish("gateway/push-observer-stream-aborted"));
      request.setTimeout(this.observer.streamIdleMs, () => {
        finish("gateway/push-observer-stream-timeout");
      });
    });
    request.on("error", () => finish("gateway/push-observer-request-failed"));
    request.end();
  }

  onData(chunk, finish) {
    this.buffer += chunk;
    if (this.buffer.length > this.observer.maxEventBytes) {
      finish("gateway/push-observer-event-too-large");
      return;
    }
    this.buffer = this.buffer.replace(/\r\n/gu, "\n");
    let separator = this.buffer.indexOf("\n\n");
    while (separator !== -1) {
      const raw = this.buffer.slice(0, separator);
      this.buffer = this.buffer.slice(separator + 2);
      this.dispatch(raw);
      if (this.stopped) return;
      separator = this.buffer.indexOf("\n\n");
    }
  }

  dispatch(raw) {
    let eventName = "message";
    const dataLines = [];
    for (const line of raw.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value;
      else if (field === "data") dataLines.push(value);
    }
    if (dataLines.length === 0 || eventName !== this.eventName) return;
    let data;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      this.observer.recordError(this.kind, "gateway/push-observer-invalid-json");
      return;
    }
    this.lastEventAt = this.observer.now();
    this.observer.recordEvent(this.kind);
    try {
      this.onEvent(data);
    } catch {
      this.observer.recordError(this.kind, "gateway/push-observer-handler-failed");
    }
  }
}

/** One gateway process's owner-only DSH event observer. */
export class PushObserver {
  /**
   * @param options - private upstream session, push outbox, clock and safe timings.
   */
  constructor({ upstream, outbox, now = Date.now, log = () => {}, config = {}, random = Math.random } = {}) {
    if (upstream === undefined || upstream === null) {
      throw new TypeError("client-gateway: push observer requires an upstream owner session");
    }
    if (outbox === undefined || outbox === null) {
      throw new TypeError("client-gateway: push observer requires a push outbox");
    }
    this.upstream = upstream;
    this.outbox = outbox;
    this.now = now;
    this.log = log;
    this.random = random;
    this.enabled = config.enabled === true;
    this.updatePollMs = positiveInteger(config.updatePollMs, DEFAULT_UPDATE_POLL_MS);
    this.sessionRefreshMs = positiveInteger(config.sessionRefreshMs, DEFAULT_SESSION_REFRESH_MS);
    this.reconnectBaseMs = positiveInteger(config.reconnectBaseMs, DEFAULT_RECONNECT_BASE_MS);
    this.reconnectMaxMs = Math.max(
      this.reconnectBaseMs,
      positiveInteger(config.reconnectMaxMs, DEFAULT_RECONNECT_MAX_MS),
    );
    this.maxPermissionStreams = positiveInteger(
      config.maxPermissionStreams,
      DEFAULT_MAX_PERMISSION_STREAMS,
    );
    this.maxEventBytes = positiveInteger(config.maxEventBytes, DEFAULT_MAX_EVENT_BYTES);
    this.maxJsonBytes = positiveInteger(config.maxJsonBytes, DEFAULT_MAX_JSON_BYTES);
    this.streamIdleMs = positiveInteger(config.streamIdleMs, DEFAULT_STREAM_IDLE_MS);
    this.jsonTimeoutMs = positiveInteger(config.jsonTimeoutMs, DEFAULT_JSON_TIMEOUT_MS);
    this.flushRetryMs = positiveInteger(config.flushRetryMs, DEFAULT_FLUSH_RETRY_MS);
    this.maxTracked = positiveInteger(config.maxTracked, DEFAULT_MAX_TRACKED);
    this.maxPendingPerSnapshot = positiveInteger(
      config.maxPendingPerSnapshot,
      DEFAULT_MAX_PENDING_PER_SNAPSHOT,
    );
    this.maxTasksPerSnapshot = positiveInteger(
      config.maxTasksPerSnapshot,
      DEFAULT_MAX_TASKS_PER_SNAPSHOT,
    );
    this.authRefreshCooldownMs = positiveInteger(
      config.authRefreshCooldownMs,
      DEFAULT_AUTH_REFRESH_COOLDOWN_MS,
    );
    this.stableConnectionMs = positiveInteger(
      config.stableConnectionMs,
      DEFAULT_STABLE_CONNECTION_MS,
    );
    this.initialTerminalWindowMs = positiveInteger(
      config.initialTerminalWindowMs,
      DEFAULT_INITIAL_TERMINAL_WINDOW_MS,
    );

    this.running = false;
    this.startedAt = undefined;
    this.stoppedAt = undefined;
    this.connections = new Map();
    this.permissionSessionIds = new Set();
    this.permissionTruncated = false;
    this.permissionsLoaded = false;
    this.jsonRequests = new Set();

    this.tasks = { baseline: false, states: new Map(), lastSnapshotAt: undefined };
    this.devices = { baseline: false, versions: new Map() };
    this.updates = { baseline: false, states: new Map(), lastPollAt: undefined, healthy: false };

    this.snapshots = { tasks: 0, devices: 0, permissions: 0, updates: 0 };
    this.counters = { events: 0, enqueued: 0, duplicates: 0, denied: 0, errors: 0 };
    this.errors = { tasks: undefined, devices: undefined, permissions: undefined, updates: undefined };
    this.lastError = undefined;

    this.sessionTimer = undefined;
    this.sessionInFlight = false;
    this.sessionAgain = false;
    this.sessionFailures = 0;
    this.updateTimer = undefined;
    this.updateInFlight = false;
    this.updateAgain = false;
    this.updateFailures = 0;

    this.refreshPromise = undefined;
    this.lastRefreshAt = undefined;
    this.flushPromise = undefined;
    this.flushAgain = false;
    this.flushRetryTimer = undefined;
  }

  /** Start all owner sources. A disabled observer never opens a connection. */
  start() {
    if (!this.enabled || this.running) return false;
    this.running = true;
    this.startedAt = this.now();
    this.stoppedAt = undefined;
    this.tasks = { baseline: false, states: new Map(), lastSnapshotAt: undefined };
    this.devices = { baseline: false, versions: new Map() };
    this.updates = { baseline: false, states: new Map(), lastPollAt: undefined, healthy: false };
    this.errors = { tasks: undefined, devices: undefined, permissions: undefined, updates: undefined };
    this.lastError = undefined;
    this.permissionsLoaded = false;
    this.permissionTruncated = false;
    this.addConnection({
      key: "tasks",
      kind: "tasks",
      path: "/_astronexus/tasks/stream",
      eventName: "tasks",
      onEvent: (data) => this.processTasks(data),
    });
    this.addConnection({
      key: "devices",
      kind: "devices",
      path: "/_astronexus/devices/stream",
      eventName: "devices",
      onEvent: (data) => this.processDevices(data),
    });
    this.scheduleSessionRefresh(0);
    this.scheduleUpdatePoll(0);
    return true;
  }

  /** Stop every source and release timers/sockets. Idempotent. */
  stop() {
    const wasRunning = this.running;
    this.running = false;
    if (wasRunning) this.stoppedAt = this.now();
    this.clearTimer("sessionTimer");
    this.clearTimer("updateTimer");
    this.clearTimer("flushRetryTimer");
    for (const connection of this.connections.values()) connection.stop();
    this.connections.clear();
    this.permissionSessionIds.clear();
    this.permissionTruncated = false;
    this.permissionsLoaded = false;
    for (const request of this.jsonRequests) {
      try {
        request.destroy();
      } catch {
        // Already closed.
      }
    }
    this.jsonRequests.clear();
    this.tasks.states.clear();
    this.devices.versions.clear();
    this.updates.states.clear();
    this.tasks.baseline = false;
    this.devices.baseline = false;
    this.updates.baseline = false;
    this.updates.healthy = false;
    this.flushAgain = false;
    return wasRunning;
  }

  /** Safe, content-free status for tests and diagnostics. */
  status() {
    const connectionStatus = (kind) => {
      const list = [...this.connections.values()].filter((connection) => connection.kind === kind);
      const connected = list.filter((connection) => connection.state === "connected").length;
      let state = this.running ? "starting" : "stopped";
      if (list.length > 0) {
        if (connected > 0) state = "connected";
        else if (list.some((connection) => connection.state === "connecting")) state = "connecting";
        else if (list.some((connection) => connection.state === "backoff")) state = "backoff";
        else state = "stopped";
      }
      const eventTimes = list
        .map((connection) => connection.lastEventAt)
        .filter((value) => typeof value === "number");
      return {
        state,
        connections: list.length,
        connected,
        lastEventAt: eventTimes.length > 0 ? Math.max(...eventTimes) : undefined,
        lastErrorCode: this.errors[kind]?.code,
        snapshots: this.snapshots[kind],
      };
    };
    const permissions = connectionStatus("permissions");
    permissions.sessions = this.permissionSessionIds.size;
    permissions.truncated = this.permissionTruncated;
    if (permissions.connections === 0 && this.running && this.permissionsLoaded) {
      permissions.state = "idle";
    }
    return {
      enabled: this.enabled,
      running: this.running,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      sources: {
        tasks: connectionStatus("tasks"),
        devices: connectionStatus("devices"),
        permissions,
        updates: {
          state: this.running
            ? this.updates.lastPollAt === undefined
              ? "starting"
              : this.updates.healthy
                ? "polling"
                : "error"
            : "stopped",
          lastPollAt: this.updates.lastPollAt,
          lastErrorCode: this.errors.updates?.code,
          snapshots: this.snapshots.updates,
        },
      },
      counters: { ...this.counters },
      lastError: this.lastError === undefined ? undefined : { ...this.lastError },
    };
  }

  addConnection(options) {
    const connection = new OwnerSseConnection({ observer: this, ...options });
    this.connections.set(options.key, connection);
    connection.start();
    return connection;
  }

  clearTimer(name) {
    const timer = this[name];
    if (timer !== undefined) {
      clearTimeout(timer);
      this[name] = undefined;
    }
  }

  pruneMap(map) {
    if (map.size <= this.maxTracked) return;
    for (const key of map.keys()) {
      map.delete(key);
      if (map.size <= this.maxTracked) break;
    }
  }

  recordError(kind, code) {
    this.counters.errors += 1;
    const entry = { code, at: this.now() };
    if (Object.hasOwn(this.errors, kind)) this.errors[kind] = entry;
    this.lastError = { kind, code, at: entry.at };
    this.log(`push observer ${kind}: ${code}`);
  }

  recordEvent(kind) {
    this.counters.events += 1;
    this.log(`push observer ${kind}: event`);
  }

  reconnectDelay(attempt) {
    const exponent = Math.min(Math.max(0, attempt), 20);
    const ceiling = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** exponent);
    const jitter = 0.5 + this.random() * 0.5;
    return Math.max(1, Math.floor(ceiling * jitter));
  }

  /** Refresh the private owner Cookie at most once per cooldown window. */
  refreshOwnerSession() {
    if (this.refreshPromise !== undefined) return this.refreshPromise;
    const current = this.now();
    if (
      this.lastRefreshAt !== undefined &&
      current - this.lastRefreshAt < this.authRefreshCooldownMs
    ) {
      return Promise.resolve();
    }
    this.refreshPromise = Promise.resolve()
      .then(() => this.upstream.refreshAfterUnauthorized())
      .then((value) => {
        this.lastRefreshAt = this.now();
        return value;
      })
      .finally(() => {
        this.refreshPromise = undefined;
      });
    return this.refreshPromise;
  }

  enqueue(event) {
    const result = this.outbox.enqueue(event);
    if (result.ok) this.counters.enqueued += 1;
    else if (result.duplicate) this.counters.duplicates += 1;
    else this.counters.denied += 1;
    return result;
  }

  requestFlush() {
    if (!this.running) return;
    if (this.flushPromise !== undefined) {
      this.flushAgain = true;
      return;
    }
    this.flushPromise = this.runFlush().finally(() => {
      this.flushPromise = undefined;
      if (this.flushAgain && this.running) {
        this.flushAgain = false;
        this.requestFlush();
      }
    });
  }

  async runFlush() {
    do {
      this.flushAgain = false;
      let summary;
      try {
        summary = await this.outbox.flush({ ownerId: "owner" });
      } catch {
        this.recordError("outbox", "gateway/push-observer-flush-failed");
        this.scheduleFlushRetry();
        break;
      }
      if (summary.failed > 0 || summary.skipped > 0) this.scheduleFlushRetry();
    } while (this.flushAgain && this.running);
  }

  scheduleFlushRetry() {
    if (!this.running || this.flushRetryTimer !== undefined) return;
    this.flushRetryTimer = setTimeout(() => {
      this.flushRetryTimer = undefined;
      this.requestFlush();
    }, this.flushRetryMs);
    this.flushRetryTimer.unref?.();
  }

  scheduleSessionRefresh(delay) {
    if (!this.running) return;
    this.clearTimer("sessionTimer");
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = undefined;
      void this.refreshPermissions();
    }, Math.max(0, delay));
    this.sessionTimer.unref?.();
  }

  async refreshPermissions() {
    if (!this.running) return;
    if (this.sessionInFlight) {
      this.sessionAgain = true;
      return;
    }
    this.sessionInFlight = true;
    try {
      const data = await this.fetchJson("/_astronexus/sessions/list");
      if (!this.running) return;
      if (!isRecord(data) || data.ok === false || !Array.isArray(data.sessions)) {
        throw new ObserverError("gateway/push-observer-invalid-snapshot");
      }
      this.applyPermissionSessions(data.sessions);
      this.sessionFailures = 0;
      this.scheduleSessionRefresh(this.sessionRefreshMs);
    } catch (error) {
      if (this.running) {
        this.recordError("permissions", errorCode(error, "gateway/push-observer-sessions-failed"));
        this.sessionFailures += 1;
        this.scheduleSessionRefresh(
          Math.min(this.sessionRefreshMs, this.reconnectDelay(this.sessionFailures - 1)),
        );
      }
    } finally {
      this.sessionInFlight = false;
      if (this.sessionAgain && this.running) {
        this.sessionAgain = false;
        this.scheduleSessionRefresh(0);
      }
    }
  }

  applyPermissionSessions(sessions) {
    const candidates = [];
    for (const session of sessions) {
      if (!isRecord(session) || session.archived === true) continue;
      const id = safeSessionId(session.sessionId);
      if (id === undefined) continue;
      candidates.push({
        id,
        createdAt: numberValue(session.createdAt) ?? 0,
      });
    }
    candidates.sort(
      (left, right) =>
        right.createdAt - left.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    const unique = [];
    const seen = new Set();
    for (const candidate of candidates) {
      if (seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      unique.push(candidate.id);
    }
    this.permissionTruncated = unique.length > this.maxPermissionStreams;
    this.permissionsLoaded = true;
    const wanted = new Set(unique.slice(0, this.maxPermissionStreams));
    for (const [key, connection] of [...this.connections]) {
      if (connection.kind !== "permissions") continue;
      if (wanted.has(connection.sessionId)) continue;
      connection.stop();
      this.connections.delete(key);
      this.permissionSessionIds.delete(connection.sessionId);
    }
    for (const sessionId of wanted) {
      if (this.permissionSessionIds.has(sessionId)) continue;
      this.permissionSessionIds.add(sessionId);
      this.addConnection({
        key: `permissions:${sessionId}`,
        kind: "permissions",
        sessionId,
        path: `/_astronexus/permissions/stream?sessionId=${encodeURIComponent(sessionId)}&limit=1`,
        eventName: "permissions",
        onEvent: (data) => this.processPermissions(sessionId, data),
      });
    }
  }

  processPermissions(sessionId, data) {
    if (!this.running) return;
    if (!isRecord(data) || data.ok === false || !Array.isArray(data.pending)) {
      this.recordError("permissions", "gateway/push-observer-invalid-snapshot");
      return;
    }
    this.snapshots.permissions += 1;
    const current = this.now();
    const pending = data.pending.slice(0, this.maxPendingPerSnapshot);
    let queued = 0;
    for (const request of pending) {
      if (!isRecord(request)) continue;
      const requestId = safeId(request.requestId);
      if (requestId === undefined) continue;
      if (request.status !== undefined && request.status !== "pending") continue;
      const expiresAt = numberValue(request.expiresAt);
      if (expiresAt !== undefined && expiresAt <= current) continue;
      const targetSessionId = safeId(request.sessionId) ?? safeId(sessionId);
      const deviceId = safeId(request.deviceId);
      const result = this.enqueue({
        type: "permission.requested",
        status: "pending",
        requestId,
        ownerVisible: true,
        ...(targetSessionId === undefined ? {} : { sessionId: targetSessionId }),
        ...(deviceId === undefined ? {} : { deviceId }),
      });
      if (result.ok) queued += 1;
    }
    if (queued > 0) this.requestFlush();
  }

  processTasks(data) {
    if (!this.running) return;
    if (!isRecord(data) || data.ok === false || !Array.isArray(data.tasks)) {
      this.recordError("tasks", "gateway/push-observer-invalid-snapshot");
      return;
    }
    this.snapshots.tasks += 1;
    const current = this.now();
    const tasks = data.tasks.slice(0, this.maxTasksPerSnapshot);
    if (!this.tasks.baseline) {
      let queued = 0;
      for (const task of tasks) {
        if (!isRecord(task)) continue;
        const taskId = safeId(task.taskId);
        if (taskId === undefined || typeof task.state !== "string") continue;
        this.tasks.states.set(taskId, task.state);
        if (!TASK_TERMINAL.has(task.state) || task.state === "cancelled") continue;
        const endedAt = numberValue(task.endedAt);
        if (endedAt === undefined || current - endedAt > this.initialTerminalWindowMs) continue;
        const status = task.state === "done" ? "completed" : "failed";
        const sessionId = safeId(task.originSessionId);
        const result = this.enqueue({
          type: "job.finished",
          status,
          jobId: taskId,
          ownerVisible: true,
          ...(sessionId === undefined ? {} : { sessionId }),
        });
        if (result.ok) queued += 1;
      }
      this.tasks.baseline = true;
      this.tasks.lastSnapshotAt = current;
      this.pruneMap(this.tasks.states);
      if (queued > 0) this.requestFlush();
      return;
    }
    let queued = 0;
    for (const task of tasks) {
      if (!isRecord(task)) continue;
      const taskId = safeId(task.taskId);
      if (taskId === undefined || typeof task.state !== "string") continue;
      const state = task.state;
      const previous = this.tasks.states.get(taskId);
      this.tasks.states.delete(taskId);
      this.tasks.states.set(taskId, state);
      if (!TASK_TERMINAL.has(state)) continue;
      if (state === "cancelled") continue;
      if (previous !== undefined && TASK_TERMINAL.has(previous)) continue;
      if (previous === undefined) {
        const endedAt = numberValue(task.endedAt);
        if (endedAt === undefined || endedAt <= (this.tasks.lastSnapshotAt ?? 0)) continue;
      }
      const status = state === "done" ? "completed" : "failed";
      const sessionId = safeId(task.originSessionId);
      const result = this.enqueue({
        type: "job.finished",
        status,
        jobId: taskId,
        ownerVisible: true,
        ...(sessionId === undefined ? {} : { sessionId }),
      });
      if (result.ok) queued += 1;
    }
    this.tasks.lastSnapshotAt = current;
    this.pruneMap(this.tasks.states);
    if (queued > 0) this.requestFlush();
  }

  processDevices(data) {
    if (!this.running) return;
    if (!isRecord(data) || data.ok === false || !Array.isArray(data.devices)) {
      this.recordError("devices", "gateway/push-observer-invalid-snapshot");
      return;
    }
    this.snapshots.devices += 1;
    let changed = false;
    for (const device of data.devices.slice(0, this.maxTracked)) {
      if (!isRecord(device)) continue;
      const agentId = safeId(device.agentId);
      if (agentId === undefined) continue;
      const next = {
        version: typeof device.version === "string" ? device.version : null,
        dshVersion: typeof device.dshVersion === "string" ? device.dshVersion : null,
        status: typeof device.status === "string" ? device.status : null,
      };
      const previous = this.devices.versions.get(agentId);
      if (
        this.devices.baseline &&
        (previous === undefined ||
          previous.version !== next.version ||
          previous.dshVersion !== next.dshVersion ||
          previous.status !== next.status)
      ) {
        changed = true;
      }
      this.devices.versions.delete(agentId);
      this.devices.versions.set(agentId, next);
    }
    this.devices.baseline = true;
    this.pruneMap(this.devices.versions);
    if (changed) this.requestUpdatePoll();
  }

  scheduleUpdatePoll(delay) {
    if (!this.running) return;
    this.clearTimer("updateTimer");
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined;
      void this.pollUpdates();
    }, Math.max(0, delay));
    this.updateTimer.unref?.();
  }

  requestUpdatePoll() {
    if (!this.running) return;
    if (this.updateInFlight) {
      this.updateAgain = true;
      return;
    }
    this.scheduleUpdatePoll(0);
  }

  async pollUpdates() {
    if (!this.running) return;
    if (this.updateInFlight) {
      this.updateAgain = true;
      return;
    }
    this.updateInFlight = true;
    try {
      const data = await this.fetchJson("/_astronexus/devices/update-status?limit=500");
      if (!this.running) return;
      this.processUpdates(data);
      this.updates.healthy = true;
      this.updateFailures = 0;
      this.scheduleUpdatePoll(this.updatePollMs);
    } catch (error) {
      if (this.running) {
        this.updates.healthy = false;
        this.recordError("updates", errorCode(error, "gateway/push-observer-update-status-failed"));
        this.updateFailures += 1;
        this.scheduleUpdatePoll(
          Math.min(this.updatePollMs, this.reconnectDelay(this.updateFailures - 1)),
        );
      }
    } finally {
      this.updateInFlight = false;
      if (this.updateAgain && this.running) {
        this.updateAgain = false;
        this.scheduleUpdatePoll(0);
      }
    }
  }

  processUpdates(data) {
    if (!this.running) return;
    if (!isRecord(data) || data.ok === false || !Array.isArray(data.jobs)) {
      this.recordError("updates", "gateway/push-observer-invalid-snapshot");
      return;
    }
    this.snapshots.updates += 1;
    const current = this.now();
    const jobs = data.jobs.slice(0, this.maxTracked);
    if (!this.updates.baseline) {
      let queued = 0;
      for (const job of jobs) {
        if (!isRecord(job)) continue;
        const jobId = safeId(job.jobId);
        if (jobId === undefined || typeof job.state !== "string") continue;
        this.updates.states.set(jobId, job.state);
        if (!UPDATE_TERMINAL.has(job.state) || job.state === "cancelled") continue;
        const terminalAt = numberValue(job.terminalAt);
        if (terminalAt === undefined || current - terminalAt > this.initialTerminalWindowMs) continue;
        const status = job.state === "succeeded" ? "completed" : "failed";
        const deviceId = safeId(job.agentId);
        const result = this.enqueue({
          type: "client.update.finished",
          status,
          updateId: jobId,
          ownerVisible: true,
          ...(deviceId === undefined ? {} : { deviceId }),
        });
        if (result.ok) queued += 1;
      }
      this.updates.baseline = true;
      this.updates.lastPollAt = current;
      this.pruneMap(this.updates.states);
      if (queued > 0) this.requestFlush();
      return;
    }
    let queued = 0;
    for (const job of jobs) {
      if (!isRecord(job)) continue;
      const jobId = safeId(job.jobId);
      if (jobId === undefined || typeof job.state !== "string") continue;
      const state = job.state;
      const previous = this.updates.states.get(jobId);
      this.updates.states.delete(jobId);
      this.updates.states.set(jobId, state);
      if (!UPDATE_TERMINAL.has(state)) continue;
      if (state === "cancelled") continue;
      if (previous !== undefined && UPDATE_TERMINAL.has(previous)) continue;
      if (previous === undefined) {
        const terminalAt = numberValue(job.terminalAt);
        if (terminalAt === undefined || terminalAt <= (this.updates.lastPollAt ?? 0)) continue;
      }
      const status = state === "succeeded" ? "completed" : "failed";
      const deviceId = safeId(job.agentId);
      const result = this.enqueue({
        type: "client.update.finished",
        status,
        updateId: jobId,
        ownerVisible: true,
        ...(deviceId === undefined ? {} : { deviceId }),
      });
      if (result.ok) queued += 1;
    }
    this.updates.lastPollAt = current;
    this.pruneMap(this.updates.states);
    if (queued > 0) this.requestFlush();
  }

  async fetchJson(path) {
    let response = await this.requestJson(path);
    if (response.status === 401) {
      await this.refreshOwnerSession();
      response = await this.requestJson(path);
    }
    if (response.status !== 200) {
      throw new ObserverError(
        response.status === 401
          ? "gateway/push-observer-unauthorized"
          : "gateway/push-observer-request-rejected",
      );
    }
    try {
      return JSON.parse(response.body.toString("utf8"));
    } catch {
      throw new ObserverError("gateway/push-observer-invalid-json");
    }
  }

  async requestJson(path) {
    try {
      await this.upstream.ensure();
    } catch (error) {
      throw new ObserverError(errorCode(error, "gateway/push-observer-auth-failed"));
    }
    return await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (code) => {
        if (settled) return;
        settled = true;
        reject(new ObserverError(code));
      };
      let request;
      try {
        request = this.upstream.request("GET", path, {
          accept: "application/json",
          "user-agent": "astronexus-client-gateway",
        });
      } catch {
        fail("gateway/push-observer-request-failed");
        return;
      }
      this.jsonRequests.add(request);
      request.on("close", () => this.jsonRequests.delete(request));
      request.setTimeout(this.jsonTimeoutMs, () => {
        fail("gateway/push-observer-timeout");
        request.destroy();
      });
      request.on("error", () => fail("gateway/push-observer-request-failed"));
      request.on("response", (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 200) {
          response.resume();
          if (!settled) {
            settled = true;
            resolve({ status, body: Buffer.alloc(0) });
          }
          return;
        }
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > this.maxJsonBytes) {
            fail("gateway/push-observer-response-too-large");
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({ status, body: Buffer.concat(chunks) });
        });
        response.on("error", () => fail("gateway/push-observer-response-failed"));
        response.on("aborted", () => fail("gateway/push-observer-response-failed"));
        response.on("close", () => fail("gateway/push-observer-response-failed"));
      });
      request.end();
    });
  }
}

export default PushObserver;
