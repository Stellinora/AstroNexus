/**
 * Bridge from one DSH tool-approval request to the cloud owner.
 *
 * The client-agent host already holds the device token. This module receives a narrow `call`
 * function from the runtime, attaches the current task and lease, and turns one DSH
 * `approval/request` into:
 *
 *   permission.authorize -> (maybe) permission.wait -> DSH outcome
 *
 * Nothing passed to the local agent contains the token or cloud URL.
 *
 * The device always asks for one use (`requested: "single"`). The human may still grant a
 * permanent, task, or single permission in the owner UI; single is consumed by the cloud when
 * `permission.wait` returns it, while a task grant is only matched by the same cloud task. There
 * is no local grant cache and no local approval path. Missing credentials, a rejected request,
 * an expired grant, a timeout, or an aborted task all end in an outcome that denies the tool call.
 *
 * Paragraph grants are not implementable without the device-side obligation injection and
 * `permission_end` surface. If the owner grants one anyway, this bridge revokes it best-effort
 * and fails the tool call closed instead of pretending the paragraph semantics were honored.
 *
 * @module @astronexus/dsh-client-agent/approval-bridge
 */
import { randomUUID } from "node:crypto";

import { messageOf } from "./errors.js";

const DEFAULT_WAIT_MS = 60_000;
const WAIT_CHUNK_MS = 20_000;
const AUTHORIZE_TIMEOUT_MS = 15_000;
const WAIT_GRACE_MS = 10_000;
const CLEANUP_TIMEOUT_MS = 5_000;
const MAX_TOOL_NAME_LENGTH = 120;
const MAX_REASON_LENGTH = 4_000;

function noop() {}

function isAborted(signal) {
  return signal !== undefined && signal !== null && signal.aborted === true;
}

function combineSignals(...signals) {
  const active = signals.filter((signal) => signal !== undefined && signal !== null);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

function nonNegativeNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function textOf(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function objectResult(result) {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("cloud permission response is invalid");
  }
  return result;
}

function grantedKind(result) {
  return result.kind === "single" || result.kind === "permanent" || result.kind === "task"
    ? result.kind
    : undefined;
}

/**
 * @param options - `{ taskId, leaseId, call, waitMs?, signal?, logger? }`.
 *   `call(method, body, { signal, timeoutMs })` must resolve to the cloud `result` object.
 * @returns `{ answer(request, { cwd? }) }` returning a DSH `ApprovalOutcome`.
 */
export function createCloudApprovalBridge(options = {}) {
  const taskId = typeof options.taskId === "string" ? options.taskId : "";
  const leaseId = typeof options.leaseId === "string" ? options.leaseId : "";
  if (taskId === "" || leaseId === "") {
    throw new Error("the approval bridge needs the current taskId and leaseId");
  }
  if (typeof options.call !== "function") {
    throw new Error("the approval bridge needs a cloud call function");
  }

  const call = options.call;
  const taskSignal = options.signal;
  const waitBudgetMs = nonNegativeNumber(options.waitMs, DEFAULT_WAIT_MS);
  const logger = options.logger ?? {};
  const warn = typeof logger.warn === "function" ? logger.warn.bind(logger) : noop;
  const debug = typeof logger.debug === "function" ? logger.debug.bind(logger) : noop;
  const now = typeof options.now === "function" ? options.now : Date.now;

  async function send(method, body, { requestSignal, timeoutMs } = {}) {
    const result = await call(
      method,
      { ...body, taskId, leaseId },
      { signal: combineSignals(taskSignal, requestSignal), timeoutMs },
    );
    return objectResult(result);
  }

  /** Best-effort cleanup; cleanup failures never upgrade an outcome and never log request bodies. */
  async function cleanup(method, body) {
    try {
      await call(method, { ...body, taskId, leaseId }, { timeoutMs: CLEANUP_TIMEOUT_MS });
    } catch (error) {
      debug(`cloud approval cleanup ${method} did not complete: ${messageOf(error)}`);
    }
  }

  async function finish(result, toolName) {
    const status = typeof result.status === "string" ? result.status : "";
    if (status === "granted") {
      if (grantedKind(result) !== undefined) return "allowed-once";
      if (result.kind === "paragraph" && typeof result.grantId === "string" && result.grantId !== "") {
        await cleanup("permission.end", {
          grantId: result.grantId,
          reason: "client-agent does not implement paragraph obligations; grant revoked",
        });
      }
      warn(`cloud approval for tool ${toolName} returned an unsupported grant kind`);
      return "unavailable";
    }
    if (status === "denied") return "rejected";
    if (status === "cancelled" || status === "expired" || status === "consumed" || status === "revoked") {
      return "cancelled";
    }
    return "unavailable";
  }

  /** Poll the cloud pending request in bounded chunks. It never decides anything locally. */
  async function waitForDecision(requestId, requestSignal, toolName) {
    const deadline = now() + waitBudgetMs;
    for (;;) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        // A local wait limit is not a cancellation. The cloud request stays pending until its own
        // TTL; this one-shot tool call still fails closed and never receives a grant.
        warn(`the cloud owner did not answer tool ${toolName} in time; the tool call fails closed`);
        return { terminal: "unavailable" };
      }
      const chunk = Math.max(1, Math.min(remaining, WAIT_CHUNK_MS));
      let result;
      try {
        result = await send(
          "permission.wait",
          { requestId, waitMs: chunk },
          { requestSignal, timeoutMs: chunk + WAIT_GRACE_MS },
        );
      } catch (error) {
        if (isAborted(requestSignal) || isAborted(taskSignal)) {
          await cleanup("permission.cancel", { requestId });
          return { terminal: "cancelled" };
        }
        warn(`cloud approval wait for tool ${toolName} failed: ${messageOf(error)}`);
        return { terminal: "unavailable" };
      }
      if (result.status !== "pending") return { result };
    }
  }

  async function answer(request, answerOptions = {}) {
    const requestSignal = request?.signal;
    if (isAborted(requestSignal) || isAborted(taskSignal)) return "cancelled";

    const toolName = textOf(request?.toolName, MAX_TOOL_NAME_LENGTH) || "unknown";
    const callId = typeof request?.callId === "string" && request.callId !== "" ? request.callId : undefined;
    const rawReason = textOf(request?.reason, MAX_REASON_LENGTH);
    const cwd = typeof answerOptions.cwd === "string" && answerOptions.cwd !== "" ? answerOptions.cwd : undefined;
    const overrideScope =
      answerOptions.scope !== null
      && typeof answerOptions.scope === "object"
      && !Array.isArray(answerOptions.scope)
        ? answerOptions.scope
        : undefined;
    const capability =
      textOf(answerOptions.capability, MAX_TOOL_NAME_LENGTH) || toolName;
    const what =
      textOf(answerOptions.what, MAX_REASON_LENGTH)
      || `Run the local tool "${toolName}" with extra permission.`;
    const why =
      rawReason === "" ? `The local tool "${toolName}" requested approval before running.` : rawReason;
    const body = {
      clientRequestId: `approval:${callId ?? randomUUID()}`,
      capability,
      ...(overrideScope !== undefined
        ? { scope: overrideScope }
        : cwd === undefined
          ? {}
          : { scope: { cwd } }),
      intent: {
        what,
        why,
        how: [`Run the "${toolName}" tool call through the DSH approval channel.`],
        risk:
          "Allows this tool call beyond the agent's base configuration; the device's own sandbox and user boundaries still apply.",
        fallback: "The tool call does not run and the agent reports what it could not do.",
      },
      requested: "single",
      ...(callId === undefined ? {} : { callId }),
    };

    let result;
    try {
      result = await send("permission.authorize", body, {
        requestSignal,
        timeoutMs: AUTHORIZE_TIMEOUT_MS,
      });
    } catch (error) {
      if (isAborted(requestSignal) || isAborted(taskSignal)) return "cancelled";
      // Do not log the intent or reason: only the tool name and the transport error are diagnostic.
      warn(`cloud approval request for tool ${toolName} failed before a decision: ${messageOf(error)}`);
      return "unavailable";
    }

    if (result.status === "pending") {
      const requestId =
        typeof result.requestId === "string" && result.requestId !== "" ? result.requestId : undefined;
      if (requestId === undefined) {
        warn(`cloud approval request for tool ${toolName} returned no request id`);
        return "unavailable";
      }
      const waited = await waitForDecision(requestId, requestSignal, toolName);
      if (waited.terminal !== undefined) return waited.terminal;
      result = waited.result;
    }
    return finish(result, toolName);
  }

  return { answer };
}
