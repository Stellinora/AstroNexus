/**
 * 设备客户端运行时：配对、凭据解析、hello、pull、串行执行、lease heartbeat、report 与重连。
 *
 * 它与 DSH 宿主只通过 ctx 上的服务交互（credentials、configEditor、agents 等由执行器读取），
 * 不直接碰 UI 或 profile 文件。配对码只从 volatile Config 读取，成功后尽快用 configEditor
 * 清除；device token 只进 credentials。状态对象不含 token/配对码，可安全交给 Client 配置页。
 */
import { createDeviceProtocolClient, DEFAULT_REQUEST_TIMEOUT_MS } from "./device-protocol.js";
import { readDeviceCredential, writeDeviceCredential } from "./device-credentials.js";
import { createLocalAgentExecutor } from "./local-agent-executor.js";
import { createCloudApprovalBridge } from "./approval-bridge.js";
import {
  connectionSignature,
  normalizeApprovalPolicy,
  normalizeApprovalWaitMs,
  normalizeCloudBaseUrl,
  readConfigField,
  toStringArray,
} from "./config-values.js";
import { ClientAgentError, isRetryableError, messageOf } from "./errors.js";
import { createRedactor } from "./redact.js";
import { PLUGIN_VERSION, TASK_GRANT_SUPPORT_CAPABILITY } from "./constants.js";

const DEFAULT_LEASE_TTL_MS = 90_000;
const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 30_000;
const DEFAULT_POLL_IDLE_MS = 500;
const DEFAULT_HEARTBEAT_MIN_MS = 1_000;
const DEFAULT_PULL_TIMEOUT_MS = 60_000;
const STATUS_ERROR_MAX_LENGTH = 500;

function announcedCapabilities(declaredCapabilities) {
  return [...new Set([TASK_GRANT_SUPPORT_CAPABILITY, ...declaredCapabilities])];
}

function positiveNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function createLogger(ctx, redactor, override) {
  const sink = override ?? ctx?.logger;
  const emit = (level, message) => {
    const text = redactor.redact(String(message));
    if (sink !== null && sink !== undefined && typeof sink[level] === "function") {
      // Cordis 的 logger 是 printf 风格；用 %s 包住文本，避免消息里的 % 被当成占位符。
      sink[level]("%s", text);
    } else if (level === "error") {
      console.error(`[astronexus-client-agent] ${text}`);
    }
  };
  return {
    info: (message) => emit("info", message),
    warn: (message) => emit("warn", message),
    error: (message) => emit("error", message),
    debug: (message) => emit("debug", message),
  };
}

function createWakeSignal(isStopped) {
  const waiters = new Set();
  return {
    wake() {
      for (const finish of [...waiters]) finish("woke");
      waiters.clear();
    },
    wait(timeoutMs) {
      return new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = (reason) => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          waiters.delete(finish);
          resolve(reason);
        };
        waiters.add(finish);
        if (timeoutMs !== undefined) {
          timer = setTimeout(() => finish("timeout"), Math.max(0, timeoutMs));
          timer.unref?.();
        }
        if (isStopped()) finish("stopped");
      });
    },
  };
}

/**
 * @param options - { ctx, config, protocol?, credentials?, configEditor?, entry?, executor?, hooks?,
 *   logger?, retryBaseMs?, retryMaxMs?, pollIdleMs?, heartbeatMinMs?, requestTimeoutMs?,
 *   pullTimeoutMs?, now?, fetchImpl? }。
 * @returns {{ start(): void, stop(): Promise<void>, wake(): void, getStatus(): object }}
 */
export function createClientAgentRuntime(options = {}) {
  const ctx = options.ctx ?? {};
  const config = options.config ?? {};
  const redactor = createRedactor();
  const log = createLogger(ctx, redactor, options.logger);
  const cloud = options.protocol ?? createDeviceProtocolClient({ fetchImpl: options.fetchImpl });
  const localExecutor =
    options.executor ?? createLocalAgentExecutor(ctx, { hooks: options.hooks, logger: log });
  const retryBase = positiveNumber(options.retryBaseMs, DEFAULT_RETRY_BASE_MS);
  const retryMax = Math.max(retryBase, positiveNumber(options.retryMaxMs, DEFAULT_RETRY_MAX_MS));
  const pollIdleMs = positiveNumber(options.pollIdleMs, DEFAULT_POLL_IDLE_MS);
  const heartbeatFloorMs = positiveNumber(options.heartbeatMinMs, DEFAULT_HEARTBEAT_MIN_MS);
  const requestTimeoutMs = positiveNumber(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  const pullTimeoutMs = positiveNumber(options.pullTimeoutMs, DEFAULT_PULL_TIMEOUT_MS);
  const now = typeof options.now === "function" ? options.now : Date.now;

  let stopped = false;
  let runPromise;
  let activeSession;
  let activeIdentity;
  let currentCredential = null;
  let credentialGeneration = 0;
  let rotationChain = Promise.resolve();
  let leaseTtlMs = DEFAULT_LEASE_TTL_MS;
  let ignoredPairingCode;
  let publicIdentity = null;
  let knownSignature;

  const status = {
    state: "unconfigured",
    lastError: null,
    lastErrorAt: null,
    lastHelloAt: null,
    updatedAt: now(),
  };

  const wakeSignal = createWakeSignal(() => stopped);

  function getService(name) {
    return typeof ctx.get === "function" ? ctx.get(name) : undefined;
  }

  function readSettings() {
    const cloudBaseUrl = normalizeCloudBaseUrl(readConfigField(config, "cloudBaseUrl"));
    const rawPairingCode = readConfigField(config, "pairingCode");
    const pairingCode = typeof rawPairingCode === "string" ? rawPairingCode.trim() : "";
    const allowedRoots = toStringArray(readConfigField(config, "allowedRoots"));
    const rawWorkingDirectory = readConfigField(config, "workingDirectory");
    const workingDirectory = typeof rawWorkingDirectory === "string" ? rawWorkingDirectory.trim() : "";
    const rawAgentPreset = readConfigField(config, "agentPreset");
    const agentPreset = typeof rawAgentPreset === "string" ? rawAgentPreset.trim() : "";
    const rawPermissionPreset = readConfigField(config, "permissionPreset");
    const permissionPreset = typeof rawPermissionPreset === "string" ? rawPermissionPreset.trim() : "";
    const declaredCapabilities = toStringArray(readConfigField(config, "declaredCapabilities"));
    const approvalPolicy = normalizeApprovalPolicy(readConfigField(config, "approvalPolicy"));
    const approvalWaitMs = normalizeApprovalWaitMs(readConfigField(config, "approvalWaitMs"));
    return {
      cloudBaseUrl,
      pairingCode,
      allowedRoots,
      workingDirectory,
      agentPreset,
      permissionPreset,
      declaredCapabilities,
      approvalPolicy,
      approvalWaitMs,
    };
  }

  function observeSettings() {
    try {
      const settings = readSettings();
      return { settings, signature: connectionSignature(settings) };
    } catch (error) {
      const message = messageOf(error);
      return { error: message, signature: `invalid:${message}` };
    }
  }

  function setState(next, { error, clearError } = {}) {
    status.state = next;
    status.updatedAt = now();
    if (error !== undefined) {
      status.lastError = redactor.redact(String(error)).slice(0, STATUS_ERROR_MAX_LENGTH);
      status.lastErrorAt = now();
    } else if (clearError === true) {
      status.lastError = null;
      status.lastErrorAt = null;
    }
  }

  function setPublicIdentity(credential) {
    publicIdentity =
      credential === null || credential === undefined
        ? null
        : {
            agentId: credential.agentId,
            deviceLabel: credential.deviceLabel ?? null,
            cloudBaseUrl: credential.cloudBaseUrl,
          };
  }

  function makeRuntimeCredential(credential) {
    redactor.remember(credential.token);
    return {
      agentId: credential.agentId,
      token: credential.token,
      tokenExpiresAt:
        typeof credential.tokenExpiresAt === "number" && Number.isFinite(credential.tokenExpiresAt)
          ? credential.tokenExpiresAt
          : null,
      cloudBaseUrl: credential.cloudBaseUrl,
      deviceLabel: credential.deviceLabel ?? null,
      generation: ++credentialGeneration,
    };
  }

  function isExpired(credential) {
    return (
      typeof credential.tokenExpiresAt === "number"
      && Number.isFinite(credential.tokenExpiresAt)
      && credential.tokenExpiresAt <= now()
    );
  }

  async function enroll(settings, code, signal) {
    const response = await cloud.enroll(
      settings.cloudBaseUrl,
      {
        code,
        kind: "dsh",
        declared: announcedCapabilities(settings.declaredCapabilities),
        maxConcurrency: 1,
        version: PLUGIN_VERSION,
      },
      { signal, timeoutMs: requestTimeoutMs },
    );
    const result = response.result;
    if (typeof result.agentId !== "string" || result.agentId.trim() === "") {
      throw new ClientAgentError("enrollment response is missing agentId", {
        retryable: false,
        code: "enroll",
      });
    }
    if (typeof result.token !== "string" || result.token === "") {
      throw new ClientAgentError("enrollment response is missing token", {
        retryable: false,
        code: "enroll",
      });
    }
    return {
      agentId: result.agentId.trim(),
      token: result.token,
      tokenExpiresAt:
        typeof result.tokenExpiresAt === "number" && Number.isFinite(result.tokenExpiresAt)
          ? result.tokenExpiresAt
          : null,
      label:
        typeof result.label === "string" && result.label !== "" ? result.label.slice(0, 200) : null,
      ...(typeof result.leaseTtlMs === "number" && Number.isFinite(result.leaseTtlMs) && result.leaseTtlMs > 0
        ? { leaseTtlMs: result.leaseTtlMs }
        : {}),
    };
  }

  async function clearPairingCode(consumedCode) {
    const editor = options.configEditor ?? getService("configEditor");
    const pluginEntry = options.entry ?? ctx.fiber?.entry;
    if (
      editor === undefined
      || typeof editor.edit !== "function"
      || pluginEntry === undefined
      || consumedCode === ""
    ) {
      log.warn("the pairing code could not be cleared automatically; clear it from the plugin configuration page");
      return false;
    }
    try {
      await editor.edit(pluginEntry, (current) => {
        if (current === null || typeof current !== "object" || Array.isArray(current)) return current;
        const currentCode = typeof current.pairingCode === "string" ? current.pairingCode.trim() : "";
        if (currentCode === "" || currentCode !== consumedCode) return current;
        const next = { ...current };
        delete next.pairingCode;
        return next;
      });
      log.info("pairing code cleared from the plugin configuration");
      return true;
    } catch (error) {
      log.warn(`the pairing code could not be cleared automatically: ${redactor.redact(messageOf(error))}`);
      return false;
    }
  }

  async function resolveIdentity(settings) {
    const store = options.credentials ?? getService("credentials");
    if (store === undefined) {
      throw new ClientAgentError("the DSH credentials service is unavailable; the device token cannot be stored", {
        retryable: true,
        code: "credentials-unavailable",
      });
    }
    const storedResult = await readDeviceCredential(store);
    if (storedResult.status === "invalid") {
      log.warn("the stored device credential has an invalid shape; it will be ignored");
    }
    const stored = storedResult.status === "ok" ? storedResult.credential : undefined;
    const storedUsable =
      stored !== undefined && stored.cloudBaseUrl === settings.cloudBaseUrl && !isExpired(stored)
        ? stored
        : undefined;
    if (stored !== undefined && stored.cloudBaseUrl !== settings.cloudBaseUrl) {
      log.warn("the stored device credential belongs to a different cloudBaseUrl and will not be sent to this endpoint");
    } else if (stored !== undefined && storedUsable === undefined && isExpired(stored)) {
      log.warn("the stored device token has expired");
    }

    const code = settings.pairingCode;
    if (code !== "" && code !== ignoredPairingCode) {
      redactor.remember(code);
      setState("pairing", { clearError: true });
      log.info(`pairing with the cloud endpoint ${settings.cloudBaseUrl}`);
      const controller = new AbortController();
      activeIdentity = controller;
      let enrolled;
      try {
        enrolled = await enroll(settings, code, controller.signal);
      } catch (error) {
        if (activeIdentity === controller) activeIdentity = undefined;
        if (stopped) throw error;
        if (storedUsable !== undefined && !isRetryableError(error)) {
          log.warn(
            `pairing with the cloud failed (${redactor.redact(messageOf(error))}); continuing with the stored device credential`,
          );
          ignoredPairingCode = code;
          currentCredential = makeRuntimeCredential(storedUsable);
          setPublicIdentity(storedUsable);
          return currentCredential;
        }
        currentCredential = null;
        setPublicIdentity(null);
        throw error;
      }
      if (activeIdentity === controller) activeIdentity = undefined;
      ignoredPairingCode = code;
      const credential = {
        ...enrolled,
        cloudBaseUrl: settings.cloudBaseUrl,
        deviceLabel: enrolled.label ?? null,
      };
      redactor.remember(credential.token);
      try {
        await writeDeviceCredential(store, credential);
      } catch (error) {
        currentCredential = null;
        setPublicIdentity(null);
        throw new ClientAgentError(
          `paired with the cloud as ${credential.agentId}, but the device token could not be saved to DSH credentials: ${messageOf(error)}`,
          { retryable: false, code: "credential-persist" },
        );
      }
      if (typeof enrolled.leaseTtlMs === "number") leaseTtlMs = enrolled.leaseTtlMs;
      await clearPairingCode(code);
      currentCredential = makeRuntimeCredential(credential);
      setPublicIdentity(credential);
      log.info(`paired with the cloud as ${credential.agentId}`);
      return currentCredential;
    }

    if (storedUsable !== undefined) {
      currentCredential = makeRuntimeCredential(storedUsable);
      setPublicIdentity(storedUsable);
      return currentCredential;
    }

    currentCredential = null;
    setPublicIdentity(null);
    if (stored !== undefined && stored.cloudBaseUrl !== settings.cloudBaseUrl) {
      setState("error", {
        error:
          "the stored device credential belongs to a different cloudBaseUrl; enter a new pairing code for this endpoint",
      });
    } else if (stored !== undefined && isExpired(stored)) {
      setState("error", { error: "the stored device token has expired; enter a new pairing code" });
    } else if (storedResult.status === "invalid") {
      setState("error", { error: "the stored device credential is invalid; enter a new pairing code" });
    } else {
      setState("unconfigured", { clearError: true });
    }
    return undefined;
  }

  async function applyRotation(nextToken, graceUntil, used) {
    if (
      currentCredential === null
      || currentCredential.token !== used.token
      || currentCredential.generation !== used.generation
    ) {
      log.warn("ignored a device token rotation for a superseded credential");
      return;
    }
    if (typeof nextToken !== "string" || nextToken.trim() === "") {
      log.warn("ignored a malformed device token rotation");
      return;
    }
    if (typeof graceUntil !== "number" || !Number.isFinite(graceUntil)) {
      log.warn("device token rotation did not include a valid grace window");
    }
    if (nextToken === currentCredential.token) return;
    const store = options.credentials ?? getService("credentials");
    if (store === undefined) {
      log.warn("device token rotation could not be persisted: the DSH credentials service is unavailable");
      return;
    }
    const oldToken = currentCredential.token;
    redactor.remember(oldToken);
    redactor.remember(nextToken);
    try {
      await writeDeviceCredential(store, {
        agentId: currentCredential.agentId,
        token: nextToken,
        tokenExpiresAt: null,
        cloudBaseUrl: currentCredential.cloudBaseUrl,
        deviceLabel: currentCredential.deviceLabel,
      });
    } catch (error) {
      log.warn(
        `device token rotation could not be persisted; keeping the current token: ${redactor.redact(messageOf(error))}`,
      );
      return;
    }
    currentCredential = {
      ...currentCredential,
      token: nextToken,
      tokenExpiresAt: null,
      generation: ++credentialGeneration,
    };
    log.info("device token rotated and persisted in DSH credentials");
  }

  function queueRotation(nextToken, graceUntil, used) {
    rotationChain = rotationChain
      .catch(() => {})
      .then(() => applyRotation(nextToken, graceUntil, used))
      .catch((error) => {
        log.warn(`device token rotation failed: ${redactor.redact(messageOf(error))}`);
      });
    return rotationChain;
  }

  async function authedCall(baseUrl, method, body, { signal, timeoutMs } = {}) {
    const attempt = async (number) => {
      const used = currentCredential;
      if (used === null) {
        throw new ClientAgentError("the device credential is not initialized", {
          retryable: false,
          code: "credential",
        });
      }
      const usedGeneration = used.generation;
      let response;
      try {
        response = await cloud.call(baseUrl, used.token, method, body, { signal, timeoutMs });
      } catch (error) {
        if (number === 1 && error?.status === 401) {
          await rotationChain.catch(() => {});
          if (currentCredential !== null && currentCredential.generation !== usedGeneration) {
            return attempt(2);
          }
        }
        throw error;
      }
      if (response.rotationToken !== undefined) {
        await queueRotation(response.rotationToken, response.rotationGraceUntil, used);
      }
      return response;
    };
    return attempt(1);
  }

  function normalizeOutcome(outcome) {
    if (outcome === null || typeof outcome !== "object" || Array.isArray(outcome)) {
      return { kind: "failed", error: "the executor returned an invalid outcome", retryable: false };
    }
    const localSessionId =
      typeof outcome.localSessionId === "string" && outcome.localSessionId.trim() !== ""
        ? outcome.localSessionId.trim().slice(0, 200)
        : undefined;
    const local = localSessionId === undefined ? {} : { localSessionId };
    if (outcome.kind === "done") {
      const text = typeof outcome.summary === "string" ? outcome.summary.trim() : "";
      const result = {
        kind: "done",
        summary: redactor.redact(text === "" ? "(no output)" : text).slice(0, 2000),
        ...local,
      };
      if (outcome.value !== undefined) {
        try {
          result.value = JSON.parse(JSON.stringify(outcome.value));
        } catch {
          // 非 JSON 的结构化结果不进入 wire；只保留可读 summary。
        }
      }
      return result;
    }
    if (outcome.kind === "failed") {
      const text = typeof outcome.error === "string" && outcome.error !== "" ? outcome.error : "task failed";
      return {
        kind: "failed",
        error: redactor.redact(text).slice(0, 900),
        retryable: outcome.retryable === true,
        ...local,
      };
    }
    if (outcome.kind === "cancelled") {
      const reason = typeof outcome.reason === "string" && outcome.reason !== "" ? outcome.reason : "task cancelled";
      return { kind: "cancelled", reason: redactor.redact(reason).slice(0, 500), ...local };
    }
    return {
      kind: "failed",
      error: `the executor returned an unknown outcome kind: ${String(outcome.kind)}`,
      retryable: false,
    };
  }

  async function runTask(envelope, session) {
    const taskId = typeof envelope?.taskId === "string" ? envelope.taskId : "";
    const lease = envelope?.lease;
    const leaseId = typeof lease?.leaseId === "string" ? lease.leaseId : "";
    if (taskId === "" || leaseId === "") {
      log.error("pulled a task without a taskId or leaseId; skipping it");
      return;
    }
    log.info(`task ${taskId} started (attempt ${envelope.attempt ?? "?"})`);
    const baseUrl = session.settings.cloudBaseUrl;
    const sessionSignal = session.controller.signal;
    const heartbeatController = new AbortController();
    const cancelController = new AbortController();
    const cancelWatchController = new AbortController();
    const combined = AbortSignal.any([
      sessionSignal,
      heartbeatController.signal,
      cancelController.signal,
    ]);
    const cancelWatchSignal = AbortSignal.any([combined, cancelWatchController.signal]);
    let heartbeatTimer;
    let heartbeatInFlight = false;
    const applyCancel = (cancel) => {
      if (
        cancel === null ||
        typeof cancel !== "object" ||
        cancel.taskId !== taskId ||
        cancelController.signal.aborted
      ) {
        return false;
      }
      const reason =
        typeof cancel.reason === "string" && cancel.reason !== "" ? cancel.reason : "cancelled";
      log.info(`task ${taskId} was cancelled by its owner: ${redactor.redact(reason)}`);
      // Abort only this task's execution signal; the heartbeat/session signals stay healthy.
      cancelController.abort();
      return true;
    };
    const beat = async () => {
      if (heartbeatInFlight || combined.aborted) return;
      heartbeatInFlight = true;
      try {
        const response = await authedCall(
          baseUrl,
          "heartbeat",
          { leaseId },
          { signal: combined, timeoutMs: requestTimeoutMs },
        );
        const result = response.result;
        if (applyCancel(result?.cancel)) return;
        if (result?.accepted === false) {
          log.warn(
            `lease for task ${taskId} was rejected: ${redactor.redact(String(response.result.reason ?? "unknown"))}`,
          );
          heartbeatController.abort();
        }
      } catch (error) {
        if (!combined.aborted && !stopped) {
          log.warn(`lease heartbeat failed for task ${taskId}: ${redactor.redact(messageOf(error))}`);
        }
        if (!heartbeatController.signal.aborted) heartbeatController.abort();
      } finally {
        heartbeatInFlight = false;
      }
    };
    heartbeatTimer = setInterval(() => {
      void beat();
    }, Math.max(heartbeatFloorMs, Math.floor(leaseTtlMs / 3)));
    heartbeatTimer.unref?.();

    // New runners watch for an owner cancellation over a long poll, so stop latency is not
    // tied to the heartbeat interval. Old cloud gateways return 404; the heartbeat path below
    // remains the compatibility fallback. A terminal/expired lease also ends the watch.
    const watchCancel = async () => {
      let retryDelay = retryBase;
      let warned = false;
      while (!cancelWatchSignal.aborted) {
        try {
          const response = await authedCall(
            baseUrl,
            "cancel-wait",
            { leaseId, taskId },
            {
              signal: cancelWatchSignal,
              // Must outlast the gateway's capped cancel-wait window, even when the normal
              // request timeout is shorter than pullTimeoutMs.
              timeoutMs: Math.max(requestTimeoutMs, pullTimeoutMs) + 5_000,
            },
          );
          retryDelay = retryBase;
          if (applyCancel(response.result?.cancel)) return;
          if (response.result?.terminal === true) return;
        } catch (error) {
          if (cancelWatchSignal.aborted) return;
          if (!isRetryableError(error)) {
            log.info(
              `cancel-wait unavailable for task ${taskId}; using heartbeat fallback: ${redactor.redact(messageOf(error))}`,
            );
            return;
          }
          if (!warned) {
            log.warn(
              `cancel-wait transient failure for task ${taskId}; retrying: ${redactor.redact(messageOf(error))}`,
            );
            warned = true;
          }
          await new Promise((resolve) => {
            if (cancelWatchSignal.aborted) {
              resolve();
              return;
            }
            const onAbort = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              cancelWatchSignal.removeEventListener("abort", onAbort);
              resolve();
            }, retryDelay);
            timer.unref?.();
            cancelWatchSignal.addEventListener("abort", onAbort, { once: true });
          });
          retryDelay = Math.min(retryMax, retryDelay * 2);
        }
      }
    };
    void watchCancel();

    let outcome;
    try {
      const observed = observeSettings();
      const taskSettings = observed.error === undefined ? observed.settings : session.settings;
      // The bridge stays on the host side: the task's local agent receives only this narrow
      // callable, never the device token or the cloud protocol client.
      const approvalBridge = createCloudApprovalBridge({
        taskId,
        leaseId,
        waitMs: taskSettings.approvalWaitMs,
        signal: combined,
        logger: log,
        call: async (method, body, callOptions = {}) => {
          const response = await authedCall(baseUrl, method, body, callOptions);
          return response.result;
        },
      });
      outcome = await localExecutor.execute(envelope, {
        signal: combined,
        lease,
        settings: taskSettings,
        approvalBridge,
      });
    } catch (error) {
      outcome = { kind: "failed", error: messageOf(error), retryable: isRetryableError(error) };
    } finally {
      clearInterval(heartbeatTimer);
      cancelWatchController.abort();
    }

    if (stopped || sessionSignal.aborted) {
      log.warn(`task ${taskId} was not reported because the session is closing`);
      return;
    }
    const normalized = normalizeOutcome(outcome);
    try {
      const response = await authedCall(
        baseUrl,
        "report",
        { taskId, leaseId, outcome: normalized },
        { signal: sessionSignal, timeoutMs: requestTimeoutMs },
      );
      if (response.result?.accepted === false) {
        log.warn(`report for task ${taskId} was refused: ${redactor.redact(String(response.result.reason ?? "unknown"))}`);
      } else {
        log.info(`task ${taskId} reported as ${normalized.kind}`);
      }
    } catch (error) {
      if (!stopped && !sessionSignal.aborted) {
        log.warn(`report for task ${taskId} failed: ${redactor.redact(messageOf(error))}`);
      }
    }
  }

  async function connectAndPoll(settings, session) {
    const signal = session.controller.signal;
    const baseUrl = settings.cloudBaseUrl;
    const helloResponse = await authedCall(
      baseUrl,
      "hello",
      {
        kind: "dsh",
        declared: announcedCapabilities(settings.declaredCapabilities),
        maxConcurrency: 1,
        version: PLUGIN_VERSION,
      },
      { signal, timeoutMs: requestTimeoutMs },
    );
    const hello = helloResponse.result;
    if (hello?.accepted !== true) {
      const reason = typeof hello?.reason === "string" && hello.reason !== "" ? hello.reason : "unknown";
      throw new ClientAgentError(`hello rejected: ${reason}`, { retryable: false, code: "hello" });
    }
    if (typeof hello.leaseTtlMs === "number" && Number.isFinite(hello.leaseTtlMs) && hello.leaseTtlMs > 0) {
      leaseTtlMs = hello.leaseTtlMs;
    }
    setState("connected", { clearError: true });
    status.lastHelloAt = now();
    status.updatedAt = now();
    session.connected = true;
    log.info(
      `connected to the cloud endpoint ${baseUrl} as ${currentCredential?.agentId ?? "unknown"}`,
    );

    while (!stopped && !signal.aborted) {
      const before = observeSettings();
      if (before.error !== undefined) {
        knownSignature = before.signature;
        session.restart = true;
        break;
      }
      if (before.signature !== session.connectionSignature) {
        knownSignature = before.signature;
        session.restart = true;
        break;
      }
      knownSignature = before.signature;

      const pullResponse = await authedCall(
        baseUrl,
        "pull",
        { capacity: 1 },
        { signal, timeoutMs: pullTimeoutMs },
      );
      const tasks = pullResponse.result?.tasks;
      if (!Array.isArray(tasks)) {
        throw new ClientAgentError("pull response is missing tasks", { retryable: false, code: "pull" });
      }
      if (signal.aborted) break;
      for (const envelope of tasks) {
        if (stopped || signal.aborted) break;
        await runTask(envelope, session);
      }
      if (stopped || signal.aborted) break;

      const after = observeSettings();
      if (after.error !== undefined) {
        knownSignature = after.signature;
        session.restart = true;
        break;
      }
      if (after.signature !== session.connectionSignature) {
        knownSignature = after.signature;
        session.restart = true;
        break;
      }
      knownSignature = after.signature;
      if (tasks.length === 0) {
        await wakeSignal.wait(pollIdleMs);
        if (stopped || signal.aborted) break;
      }
    }
  }

  async function run() {
    let backoffMs = retryBase;
    while (!stopped) {
      const observed = observeSettings();
      knownSignature = observed.signature;
      if (observed.error !== undefined) {
        setState("error", { error: observed.error });
        await wakeSignal.wait();
        continue;
      }
      const settings = observed.settings;
      if (settings.cloudBaseUrl === "") {
        currentCredential = null;
        setPublicIdentity(null);
        setState("unconfigured", { clearError: true });
        await wakeSignal.wait();
        continue;
      }

      let resolved;
      try {
        resolved = await resolveIdentity(settings);
      } catch (error) {
        if (stopped) break;
        const retryable = isRetryableError(error);
        const message = messageOf(error);
        log.warn(`device connection setup failed: ${redactor.redact(message)}`);
        if (retryable) {
          setState("disconnected", { error: message });
          await wakeSignal.wait(backoffMs);
          backoffMs = Math.min(backoffMs * 2, retryMax);
        } else {
          setState("error", { error: message });
          await wakeSignal.wait();
          backoffMs = retryBase;
        }
        continue;
      }
      if (resolved === undefined) {
        await wakeSignal.wait();
        backoffMs = retryBase;
        continue;
      }

      const afterResolve = observeSettings();
      knownSignature = afterResolve.signature;
      if (afterResolve.error !== undefined) {
        setState("error", { error: afterResolve.error });
        await wakeSignal.wait();
        continue;
      }
      if (
        afterResolve.settings.cloudBaseUrl === ""
        || connectionSignature(afterResolve.settings) !== connectionSignature(settings)
      ) {
        // 解析期间清掉了配对码或改了连接配置；回到循环顶部重新读取。
        continue;
      }

      const sessionSettings = afterResolve.settings;
      const session = {
        controller: new AbortController(),
        settings: sessionSettings,
        connectionSignature: connectionSignature(sessionSettings),
        connected: false,
        restart: false,
      };
      activeSession = session;
      if (stopped) {
        session.controller.abort();
        if (activeSession === session) activeSession = undefined;
        break;
      }
      setState("connecting", { clearError: true });
      try {
        await connectAndPoll(sessionSettings, session);
        if (stopped) break;
        if (session.restart) {
          backoffMs = retryBase;
          continue;
        }
        // 正常退出但既不是 stop 也不是配置变化：按一次可重试断开处理。
        backoffMs = retryBase;
        await wakeSignal.wait(backoffMs);
      } catch (error) {
        if (stopped) break;
        if (session.restart) {
          backoffMs = retryBase;
          continue;
        }
        const retryable = isRetryableError(error);
        const message = messageOf(error);
        if (retryable) {
          if (session.connected) backoffMs = retryBase;
          log.warn(`cloud connection lost: ${redactor.redact(message)}`);
          setState("disconnected", { error: message });
          await wakeSignal.wait(backoffMs);
          backoffMs = Math.min(backoffMs * 2, retryMax);
        } else {
          log.error(`cloud connection failed: ${redactor.redact(message)}`);
          setState("error", { error: message });
          await wakeSignal.wait();
          backoffMs = retryBase;
        }
      } finally {
        if (activeSession === session) activeSession = undefined;
      }
    }
  }

  function start() {
    if (stopped || runPromise !== undefined) return;
    runPromise = run()
      .catch((error) => {
        if (!stopped) {
          log.error(`cloud agent runtime stopped unexpectedly: ${redactor.redact(messageOf(error))}`);
        }
      })
      .finally(() => {
        runPromise = undefined;
      });
  }

  async function stop() {
    if (stopped) {
      if (runPromise !== undefined) await runPromise;
      return;
    }
    stopped = true;
    setState("stopped");
    activeSession?.controller.abort();
    activeIdentity?.abort();
    wakeSignal.wake();
    if (runPromise !== undefined) await runPromise;
  }

  function wake() {
    if (stopped) return;
    const observed = observeSettings();
    if (observed.signature === knownSignature) return;
    knownSignature = observed.signature;
    wakeSignal.wake();
    if (activeSession !== undefined && observed.signature !== activeSession.connectionSignature) {
      activeSession.restart = true;
      activeSession.controller.abort();
    }
  }

  function getStatus() {
    const observed = observeSettings();
    const settings = observed.error === undefined ? observed.settings : null;
    const configured = settings !== null && settings.cloudBaseUrl !== "";
    const rawPairingCode = readConfigField(config, "pairingCode");
    const pairingCodePresent = typeof rawPairingCode === "string" && rawPairingCode.trim() !== "";
    const paired =
      currentCredential !== null && configured && currentCredential.cloudBaseUrl === settings.cloudBaseUrl;
    const connected = status.state === "connected" && paired;
    const effectiveState =
      observed.error !== undefined && status.state !== "stopped" ? "error" : status.state;
    return {
      version: PLUGIN_VERSION,
      state: effectiveState,
      connected,
      configured,
      pairingCodePresent,
      paired,
      agentId: paired ? publicIdentity?.agentId ?? null : null,
      deviceLabel: paired ? publicIdentity?.deviceLabel ?? null : null,
      cloudBaseUrl: settings !== null && settings.cloudBaseUrl !== "" ? settings.cloudBaseUrl : null,
      configError: observed.error === undefined ? null : redactor.redact(observed.error),
      lastHelloAt: status.lastHelloAt,
      lastError: status.lastError,
      lastErrorAt: status.lastErrorAt,
      updatedAt: status.updatedAt,
    };
  }

  return { start, stop, wake, getStatus };
}
