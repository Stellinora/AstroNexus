/**
 * Job-token cloud reporting for the helper.
 *
 * The helper never receives the device token. It reports only with the job-scoped
 * `reportToken` from the private handoff request, and never puts that token in a body,
 * log line or result file.
 */
import {
  DEFAULT_REPORT_TIMEOUT_MS,
  REPORT_STATES,
  TERMINAL_JOB_STATES,
} from "./constants.js";
import { redactSecret, truncate, updaterError } from "./errors.js";
import { validateCloudBaseUrl, validateJobId } from "./request.js";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeDetail(value, max) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return truncate(value.trim(), max);
}

/**
 * @param {object} options
 * @param {string} options.cloudBaseUrl
 * @param {string} options.jobId
 * @param {string} options.reportToken
 * @param {Function} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.retries]
 * @param {number} [options.retryDelayMs]
 * @param {boolean} [options.allowInsecureHttp]
 * @param {Function} [options.sleep]
 */
export function createUpdateReporter({
  cloudBaseUrl,
  jobId,
  reportToken,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_REPORT_TIMEOUT_MS,
  retries = 2,
  retryDelayMs = 250,
  allowInsecureHttp = false,
  sleep = delay,
}) {
  if (typeof reportToken !== "string" || reportToken === "") {
    throw updaterError("request-invalid", "job report token is missing");
  }
  const base = validateCloudBaseUrl(cloudBaseUrl, { allowInsecureHttp });
  const safeJobId = validateJobId(jobId);

  async function once(method, body) {
    if (typeof fetchImpl !== "function") {
      throw updaterError("fetch-unavailable", "fetch is unavailable in this runtime");
    }
    const signal =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    let response;
    try {
      response = await fetchImpl(`${base}/${method}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${reportToken}`,
        },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      const code = error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "network";
      throw updaterError(code, redactSecret(`${method} request failed`, reportToken), error);
    }
    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw updaterError("network", redactSecret(`${method} response could not be read`, reportToken), error);
    }
    let payload;
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      throw updaterError("invalid-response", `${method} returned invalid JSON`);
    }
    if (response.ok !== true || payload?.ok !== true) {
      const detail =
        typeof payload?.error?.message === "string" && payload.error.message !== ""
          ? payload.error.message
          : `HTTP ${response.status ?? "unknown"}`;
      throw updaterError(
        "http",
        redactSecret(`${method} failed: ${truncate(detail, 300)}`, reportToken),
        Object.assign(new Error(detail), { status: response.status }),
      );
    }
    return payload.result;
  }

  async function call(method, body) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await once(method, body);
      } catch (error) {
        lastError = error;
        const status = error?.cause?.status ?? error?.status;
        const retryable =
          error?.code === "network"
          || error?.code === "timeout"
          || (error?.code === "http" && (status === 408 || status === 429 || status >= 500));
        if (!retryable || attempt === retries) break;
        await sleep(retryDelayMs * (attempt + 1));
      }
    }
    throw lastError;
  }

  return {
    jobId: safeJobId,
    async report(state, details = {}) {
      if (!REPORT_STATES.includes(state)) {
        throw updaterError("report-invalid", `unsupported update report state: ${String(state)}`);
      }
      const body = { jobId: safeJobId, state };
      const reason = sanitizeDetail(details.reason, 500);
      const error = sanitizeDetail(details.error, 900);
      const fromVersion = sanitizeDetail(details.fromVersion, 64);
      const toVersion = sanitizeDetail(details.toVersion, 64);
      if (reason !== undefined) body.reason = reason;
      if (error !== undefined) body.error = error;
      if (fromVersion !== undefined) body.fromVersion = fromVersion;
      if (toVersion !== undefined) body.toVersion = toVersion;
      return await call("update-report", body);
    },
    async status() {
      return await call("update-status", { jobId: safeJobId });
    },
  };
}

export function isTerminalJobState(state) {
  return TERMINAL_JOB_STATES.includes(state);
}
