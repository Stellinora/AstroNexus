/**
 * 插件内部的错误分类与重试判断。
 *
 * 重试策略只依赖 CloudRequestError/ClientAgentError 的 retryable 字段；没有该字段的
 * 普通 Error 用 looksTransient() 兜底判断，和现有 runner 对 4xx/5xx 的取舍保持一致。
 */

export class ClientAgentError extends Error {
  constructor(message, { status, retryable = false, code } = {}) {
    super(message);
    this.name = "ClientAgentError";
    if (status !== undefined) this.status = status;
    this.retryable = retryable;
    if (code !== undefined) this.code = code;
  }
}

export class ConfigError extends ClientAgentError {
  constructor(message) {
    super(message, { retryable: false, code: "configuration" });
    this.name = "ConfigError";
  }
}

export function messageOf(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error !== null && typeof error === "object" && typeof error.message === "string") return error.message;
  return String(error);
}

/** 和 runner 的 looksTransient 同一取舍：网络、限流、5xx 才值得重试。 */
export function looksTransient(text) {
  return /timeout|timed out|ECONN|EAI_AGAIN|ENOTFOUND|socket hang up|network error|\b429\b|\b5\d\d\b|rate limit|too many requests|overloaded|temporarily unavailable/i.test(
    String(text ?? ""),
  );
}

export function isRetryableError(error) {
  if (error === null || error === undefined) return false;
  if (typeof error === "object" && error.name === "AbortError") return false;
  if (typeof error === "object" && typeof error.retryable === "boolean") return error.retryable;
  if (typeof error === "object" && typeof error.status === "number") {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return looksTransient(messageOf(error));
}

/** 只用来生成 AbortError，供取消路径判断；不携带任何设备秘密。 */
export function abortError(message = "request aborted") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
