/**
 * 云端设备协议的最小 HTTP 客户端。
 *
 * 只负责 enroll 与已认证的 hello/pull/heartbeat/report 调用，不管理设备身份、凭据或轮询。
 * enroll 是匿名请求；其余调用带 Bearer token。响应顶层的 rotationToken/rotationGraceUntil
 * 原样交还调用方，由 runtime 决定是否持久化，token 不会出现在错误文本里。
 */
import { abortError, ClientAgentError, messageOf } from "./errors.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

const METHOD_PATTERN = /^[A-Za-z0-9._-]+$/;

function normalizeBase(baseUrl) {
  const base = typeof baseUrl === "string" ? baseUrl.replace(/\/+$/, "") : "";
  if (base === "") {
    throw new ClientAgentError("cloud base URL is not configured", { retryable: false, code: "configuration" });
  }
  return base;
}

function cloudErrorMessage(text) {
  if (typeof text !== "string" || text === "") return "";
  try {
    const payload = JSON.parse(text);
    return typeof payload?.error?.message === "string" ? payload.error.message : "";
  } catch {
    return "";
  }
}

/**
 * 只有 405/404 才补充设备协议路径提示；其它状态保持原样。这里不改变 URL 校验或重试语义，
 * 只是把“cloudBaseUrl 只填到主机/根路径”这个常见配置错误说明清楚，示例不含真实主机。
 */
function endpointHint(status) {
  if (status === 405) {
    return " (the endpoint refused this request; if cloudBaseUrl only points at the host or root, include the device protocol path, for example https://cloud.example/_astronexus/executor)";
  }
  if (status === 404) {
    return " (if cloudBaseUrl only points at the host or root, check that it includes the device protocol path, for example https://cloud.example/_astronexus/executor)";
  }
  return "";
}

/**
 * @param options.fetchImpl - 测试可注入的 fetch。
 * @returns { enroll, call } 两个方法；所有请求都用 POST + JSON。
 */
export function createDeviceProtocolClient({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new ClientAgentError("fetch is unavailable in this runtime", { retryable: false, code: "transport" });
  }

  async function request(url, { body, token, timeoutMs, signal } = {}) {
    const signals = [];
    if (signal !== undefined) signals.push(signal);
    let timeoutSignal;
    if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timeoutSignal = AbortSignal.timeout(timeoutMs);
      signals.push(timeoutSignal);
    }
    const combined =
      signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    const headers = { "content-type": "application/json", accept: "application/json" };
    if (typeof token === "string" && token !== "") headers.authorization = `Bearer ${token}`;

    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body ?? {}),
        ...(combined === undefined ? {} : { signal: combined }),
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (timeoutSignal?.aborted) {
        throw new ClientAgentError(`cloud request timed out after ${timeoutMs}ms`, {
          retryable: true,
          code: "timeout",
        });
      }
      throw new ClientAgentError(`cloud request failed: ${messageOf(error)}`, {
        retryable: true,
        code: "network",
      });
    }

    let text;
    try {
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (timeoutSignal?.aborted) {
        throw new ClientAgentError(`cloud request timed out after ${timeoutMs}ms`, {
          retryable: true,
          code: "timeout",
        });
      }
      throw new ClientAgentError(`cloud response could not be read: ${messageOf(error)}`, {
        retryable: true,
        code: "network",
      });
    }

    if (!response.ok) {
      const detail = cloudErrorMessage(text);
      throw new ClientAgentError(
        `cloud request failed: HTTP ${response.status}${detail === "" ? "" : ` ${detail}`}${endpointHint(response.status)}`,
        {
          status: response.status,
          retryable: response.status === 408 || response.status === 429 || response.status >= 500,
          code: "http",
        },
      );
    }

    let payload;
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      throw new ClientAgentError("cloud returned invalid JSON", { retryable: false, code: "invalid-response" });
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload) || payload.ok !== true) {
      const detail =
        typeof payload?.error?.message === "string" && payload.error.message !== ""
          ? payload.error.message
          : "invalid response";
      throw new ClientAgentError(`cloud rejected request: ${detail}`, {
        status: response.status,
        retryable: false,
        code: "rejected",
      });
    }
    if (payload.result === null || typeof payload.result !== "object" || Array.isArray(payload.result)) {
      throw new ClientAgentError("cloud response is missing result", {
        retryable: false,
        code: "invalid-response",
      });
    }

    const answer = { result: payload.result };
    if (Object.prototype.hasOwnProperty.call(payload, "rotationToken")) {
      answer.rotationToken = payload.rotationToken;
      answer.rotationGraceUntil = payload.rotationGraceUntil;
    }
    return answer;
  }

  return {
    /** 匿名配对：配对码是唯一凭据，不发送 Authorization。 */
    async enroll(baseUrl, body, options = {}) {
      return request(`${normalizeBase(baseUrl)}/enroll`, {
        body,
        timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        signal: options.signal,
      });
    },
    /** 已认证调用：hello / pull / heartbeat / report。 */
    async call(baseUrl, token, method, body, options = {}) {
      if (typeof token !== "string" || token === "") {
        throw new ClientAgentError("device token is missing", { retryable: false, code: "credential" });
      }
      if (typeof method !== "string" || !METHOD_PATTERN.test(method)) {
        throw new ClientAgentError("cloud method name is invalid", { retryable: false, code: "method" });
      }
      return request(`${normalizeBase(baseUrl)}/${method}`, {
        body,
        token,
        timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        signal: options.signal,
      });
    },
  };
}
