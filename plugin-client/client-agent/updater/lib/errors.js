/** Error type for updater failures; the code is safe to report, the message is local-only. */
export class UpdaterError extends Error {
  /**
   * @param {string} message - local diagnostic text (never contains a job/device token).
   * @param {{ code?: string, cause?: unknown }} options
   */
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "UpdaterError";
    this.code = options.code ?? "updater-error";
  }
}

export function updaterError(code, message, cause) {
  return new UpdaterError(message, { code, ...(cause === undefined ? {} : { cause }) });
}

export function messageOf(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Replace a known secret in text before it can reach logs, reports or result files. */
export function redactSecret(text, secret) {
  const value = String(text ?? "");
  if (typeof secret !== "string" || secret === "") return value;
  return value.split(secret).join("[redacted]");
}

export function truncate(text, max = 500) {
  const value = String(text ?? "");
  return value.length <= max ? value : `${value.slice(0, max)}...`;
}
