/**
 * 读取 Host Config 的当前值并做运行时归一化。
 *
 * Config 的所有字段都声明为 volatile，Loader 传给 apply 的是带 get() 的引用；测试和
 * 旧组合也可能直接传普通值，所以这里同时接受两种形状。
 */
import {
  APPROVAL_POLICIES,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_APPROVAL_WAIT_MS,
} from "./constants.js";
import { ConfigError } from "./errors.js";

/**
 * @param config - Loader 行配置。
 * @param name - 字段名。
 * @returns 字段当前值；volatile 引用取 get() 的结果。
 */
export function readConfigField(config, name) {
  const value = config === null || config === undefined ? undefined : config[name];
  if (value !== null && typeof value === "object" && typeof value.get === "function") return value.get();
  return value;
}

/**
 * 归一化设备协议基址。空字符串表示尚未配置；其余必须是 http(s) URL，且不带凭据、查询串和片段。
 * 末尾斜杠会被去掉，因为后续按 `${base}/enroll` 这样的形式拼接路径。
 * @param value - 原始配置值。
 * @returns 归一化后的基址，或空字符串。
 */
export function normalizeCloudBaseUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "") return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("cloudBaseUrl must be a valid http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError("cloudBaseUrl must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ConfigError("cloudBaseUrl must not contain credentials");
  }
  if (url.search !== "") {
    throw new ConfigError("cloudBaseUrl must not contain a query string");
  }
  if (url.hash !== "") {
    throw new ConfigError("cloudBaseUrl must not contain a fragment");
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * 过滤出非空字符串并去重，保持首次出现的顺序。
 * @param value - 配置里的候选值。
 * @returns 归一化后的字符串数组。
 */
export function toStringArray(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (text === "" || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

/**
 * @param value - 配置里的候选策略。
 * @returns 合法策略；未知值回落到失败关闭的 never。
 */
export function normalizeApprovalPolicy(value) {
  return APPROVAL_POLICIES.includes(value) ? value : DEFAULT_APPROVAL_POLICY;
}

/**
 * @param value - 配置里的等待上限（毫秒）。
 * @returns 非负有限毫秒数；非法值回落到失败关闭的默认等待上限。
 */
export function normalizeApprovalWaitMs(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_APPROVAL_WAIT_MS;
}

/**
 * 只用于判断“连接相关配置是否变了”的稳定签名。allowedRoots、workingDirectory、
 * agentPreset、approvalPolicy、approvalWaitMs 不参与重连；下一个任务会重新读取它们。
 * @param settings - readSettings() 的结果。
 * @returns 连接相关字段的 JSON 字符串。
 */
export function connectionSignature(settings) {
  return JSON.stringify({
    cloudBaseUrl: settings.cloudBaseUrl,
    pairingCode: settings.pairingCode,
    declaredCapabilities: settings.declaredCapabilities,
  });
}
