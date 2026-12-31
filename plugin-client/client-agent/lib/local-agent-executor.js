/**
 * 在本地 DSH 宿主内执行一个云端任务。
 *
 * 每个任务创建一个新的 Agent 与 Session，提交 objective，等待 Agent 空闲，取最后一条
 * assistant 文本作为结果，然后 dispose 这个 Agent 的 handle。这里不 spawn 外部 runner
 * 进程，也不读取或写入设备 token。
 *
 * 执行器只依赖 Host 服务：agents、agentDefaultModel、可选的 sessions、agentPresets、
 * subagents、approval。路径校验使用本机 Node fs（宿主是本地 DSH NEXT）。
 * 云端审批桥由 runtime 通过 execute 的 context.approvalBridge 传入；执行器只负责在 ask
 * 策略下注册一个终端 answerer，不持有设备 token，也不知道云端协议。
 */
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";

import { normalizeApprovalPolicy, toStringArray } from "./config-values.js";
import { DEFAULT_PERMISSION_PRESET } from "./constants.js";
import { ClientAgentError, isRetryableError, messageOf } from "./errors.js";
import { fileAccessForTool, readRootsForTask, targetsOutsideRoots } from "./file-access.js";

const MAX_ERROR_LENGTH = 900;
const MAX_SUMMARY_LENGTH = 2000;

function noop() {}

function subscribe(target, event, listener) {
  if (target === null || target === undefined || typeof target.on !== "function") return noop;
  const disposer = target.on(event, listener);
  return typeof disposer === "function" ? disposer : noop;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the working directory of one tool execution (an agent's own session
 * directory, which a subagent may not share with the task root). Falls back to
 * the task root when the service or session is unavailable.
 */
function executionCwd(targets, exec, fallback) {
  for (const target of targets) {
    try {
      const service = target && typeof target.get === "function" ? target.get("workingDirectory") : undefined;
      const cwd = service && typeof service.get === "function" ? service.get(exec?.agent?.session) : undefined;
      if (typeof cwd === "string" && cwd !== "") return cwd;
    } catch {
      // Try the next context, then the task root.
    }
  }
  return fallback;
}

function realpathIfPresent(path) {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function insideOneOf(path, roots) {
  const caseInsensitive = process.platform === "win32";
  const candidate = caseInsensitive ? path.toLowerCase() : path;
  for (const root of roots) {
    const normalizedRoot = caseInsensitive ? root.toLowerCase() : root;
    if (candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}${sep}`)) return true;
  }
  return false;
}

/**
 * Validate one cloud-approved directory target (a permanent workspace root or a
 * task-scoped grant) and return its realpath-resolved task directory.
 * @param requestedCwd - task cwd, or null/empty to use the target path.
 * @param target - object carrying at least `path` and `mode`.
 * @param label - "workspace target" or "task grant", for diagnostics.
 * @returns {{cwd: string}|{error: string}}
 */
function resolveCloudTarget(requestedCwd, target, label) {
  if (typeof target !== "object" || target === null || Array.isArray(target)) {
    return { error: `${label} is invalid` };
  }
  if (target.mode !== "rw" && target.mode !== "ro") {
    return { error: `${label} mode must be ro or rw` };
  }
  const targetPath = typeof target.path === "string" ? target.path.trim() : "";
  if (targetPath === "" || !isAbsolute(targetPath)) {
    return { error: `${label} path must be an absolute path` };
  }
  const targetReal = realpathIfPresent(targetPath);
  if (targetReal === undefined) return { error: `${label} does not exist` };
  if (!isDirectory(targetReal)) return { error: `${label} is not a directory` };

  const requested = typeof requestedCwd === "string" ? requestedCwd.trim() : "";
  const readOnly = target.mode === "ro" ? { readOnly: true } : {};
  if (requested === "") return { cwd: targetReal, ...readOnly };
  if (!isAbsolute(requested)) return { error: "task cwd must be an absolute path" };
  const requestedReal = realpathIfPresent(requested);
  if (requestedReal === undefined) return { error: "task cwd does not exist" };
  if (!isDirectory(requestedReal)) return { error: "task cwd is not a directory" };
  if (requestedReal !== targetReal) {
    return { error: `task cwd does not match the cloud ${label}` };
  }
  return { cwd: requestedReal, ...readOnly };
}

/**
 * Validate all cloud directory authorizations attached to a task. A permanent
 * workspace target or an owner-approved task-scoped grant replaces the local
 * allowedRoots requirement; a grant additionally has to be unexpired.
 * @param requestedCwd - task cwd.
 * @param workspaceTarget - owner-approved WorkspaceRootTarget, if any.
 * @param taskGrant - owner-approved TaskScopedGrant, if any.
 * @returns {{cwd: string}|{error: string}|undefined} undefined when the task
 * carries no cloud authorization and must use the local fallback.
 */
function resolveCloudAuthorization(requestedCwd, workspaceTarget, taskGrant) {
  let authorized;
  let readOnly = false;
  if (workspaceTarget !== undefined && workspaceTarget !== null) {
    const result = resolveCloudTarget(requestedCwd, workspaceTarget, "workspace target");
    if (result.error !== undefined) return result;
    authorized = result;
    readOnly = result.readOnly === true;
  }
  if (taskGrant !== undefined && taskGrant !== null) {
    if (typeof taskGrant !== "object" || Array.isArray(taskGrant)) {
      return { error: "task grant is invalid" };
    }
    if (taskGrant.kind !== "task-scoped") return { error: "task grant is invalid" };
    if (taskGrant.authorization !== "user-explicit") {
      return { error: "task grant is not an accepted authorization" };
    }
    if (
      typeof taskGrant.expiresAt !== "number"
      || !Number.isFinite(taskGrant.expiresAt)
      || taskGrant.expiresAt <= Date.now()
    ) {
      return { error: "task grant has expired" };
    }
    const result = resolveCloudTarget(requestedCwd, taskGrant, "task grant");
    if (result.error !== undefined) return result;
    if (authorized !== undefined && authorized.cwd !== result.cwd) {
      return { error: "task cwd does not match both the cloud workspace target and task grant" };
    }
    authorized = result;
    readOnly = readOnly || result.readOnly === true;
  }
  if (authorized === undefined) return undefined;
  return { cwd: authorized.cwd, ...(readOnly ? { readOnly: true } : {}) };
}

/**
 * 任务带有云端 workspace target 或 task grant 时以云端授权为准；否则把 cwd
 * 限制在本机 allowedRoots/workingDirectory 内。返回已解析的绝对路径；只读根带
 * `readOnly: true`，写入该根需要另行向 owner 申请。
 * 错误信息不包含本机根目录，避免把宿主目录结构交给云端。
 * @param requestedCwd - 任务 envelope 里的 cwd，null/空表示使用默认目录。
 * @param settings - allowedRoots 与 workingDirectory。
 * @param workspaceTarget - 云端已批准的工作区根；存在时替代本机目录限制。
 * @param taskGrant - 云端 owner 批准的临时目录授权；存在时替代本机目录限制。
 * @returns {{cwd: string}|{error: string}}
 */
export function resolveExecutionCwd(requestedCwd, settings, workspaceTarget, taskGrant) {
  const cloud = resolveCloudAuthorization(requestedCwd, workspaceTarget, taskGrant);
  if (cloud !== undefined) {
    return cloud;
  }

  const configuredRoots = toStringArray(settings?.allowedRoots);
  const workingDirectory = typeof settings?.workingDirectory === "string" ? settings.workingDirectory.trim() : "";

  if (workingDirectory !== "" && !isAbsolute(workingDirectory)) {
    return { error: "workingDirectory must be an absolute path" };
  }
  if (workingDirectory !== "" && configuredRoots.length === 0) configuredRoots.push(workingDirectory);
  if (configuredRoots.length === 0) {
    return { error: "no allowedRoots or workingDirectory is configured" };
  }

  const roots = [];
  for (const raw of configuredRoots) {
    if (typeof raw !== "string" || raw.trim() === "") continue;
    if (!isAbsolute(raw)) return { error: "an allowed root is not an absolute path" };
    const resolved = realpathIfPresent(raw) ?? resolve(raw);
    roots.push(resolved);
  }
  if (roots.length === 0) return { error: "no allowedRoots or workingDirectory is configured" };

  const requested = typeof requestedCwd === "string" ? requestedCwd.trim() : "";
  if (requested === "") {
    let defaultDirectory;
    if (workingDirectory !== "") {
      defaultDirectory = realpathIfPresent(workingDirectory);
      if (defaultDirectory === undefined || !isDirectory(defaultDirectory)) {
        return { error: "workingDirectory does not exist or is not a directory" };
      }
    } else {
      defaultDirectory = roots[0];
      if (!isDirectory(defaultDirectory)) {
        return { error: "the default allowed root does not exist or is not a directory" };
      }
    }
    if (!insideOneOf(defaultDirectory, roots)) {
      return { error: "workingDirectory is outside the configured allowedRoots" };
    }
    return { cwd: defaultDirectory };
  }
  if (!isAbsolute(requested)) return { error: "task cwd must be an absolute path" };
  const real = realpathIfPresent(requested);
  if (real === undefined) return { error: "task cwd does not exist" };
  if (!isDirectory(real)) return { error: "task cwd is not a directory" };
  if (!insideOneOf(real, roots)) return { error: "task cwd is outside this host's allowedRoots" };
  return { cwd: real };
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function createUserMessage(objective) {
  return deepFreeze({
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text: objective }],
    source: { kind: "user" },
  });
}

function extractText(content) {
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
      text += block.text;
    }
  }
  return text;
}

function cancelled(reason) {
  return { kind: "cancelled", reason };
}

/**
 * 任务级模型覆盖：缺省、null 或空白回退默认选择；非字符串是非法任务载荷，直接拒绝。
 * @returns {{ value?: string, error?: string }}
 */
function readModelOverride(value, field) {
  if (value === undefined || value === null) return {};
  if (typeof value !== "string") return { error: `task ${field} must be a string` };
  const trimmed = value.trim();
  if (trimmed === "") return {};
  return { value: trimmed };
}

function failed(message, retryable) {
  return {
    kind: "failed",
    error: String(message).slice(0, MAX_ERROR_LENGTH),
    retryable: retryable === true,
  };
}

function reasonOfCancel(cause) {
  if (cause === null || typeof cause !== "object") return "task aborted";
  switch (cause.kind) {
    case "user":
      return "cancelled by the local user";
    case "parent":
      return "cancelled by the parent agent";
    case "hook":
      return typeof cause.reason === "string" && cause.reason !== "" ? cause.reason : "cancelled by a hook";
    case "disposed":
      return "the local agent was disposed";
    default:
      return "task aborted";
  }
}

const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 从 DSH profile 的 llm-pi-ai 配置中找 provider 的 apiKeyEnv。profile 可能把
 * providers 写在 llm-pi-ai 行的 dict 里，也可能使用 llm-pi-ai-provider 行；
 * 两种形状都识别。读不到配置（provider 未配置/未知）时返回 undefined。
 */
function findProviderApiKeyEnvInConfig(config, provider) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return undefined;
  const providers = config.providers;
  if (providers !== null && typeof providers === "object" && !Array.isArray(providers)) {
    const row = providers[provider];
    if (row !== null && typeof row === "object" && !Array.isArray(row) && typeof row.apiKeyEnv === "string") {
      const value = row.apiKeyEnv.trim();
      if (value !== "") return value;
    }
  }
  if (config.provider === provider && typeof config.apiKeyEnv === "string") {
    const value = config.apiKeyEnv.trim();
    if (value !== "") return value;
  }
  return undefined;
}

function readProviderApiKeyEnv(ctx, provider) {
  if (typeof provider !== "string" || provider.trim() === "") return undefined;
  const configEditor = typeof ctx?.get === "function" ? ctx.get("configEditor") : undefined;
  if (configEditor === undefined || configEditor === null) return undefined;
  try {
    if (typeof configEditor.entries === "function") {
      for (const entry of configEditor.entries()) {
        const apiKeyEnv = findProviderApiKeyEnvInConfig(entry?.options?.config, provider);
        if (apiKeyEnv !== undefined) return apiKeyEnv;
      }
    }
    if (typeof configEditor.configuration === "function") {
      for (const row of configEditor.configuration()) {
        const fromOverride = findProviderApiKeyEnvInConfig(row?.override, provider);
        if (fromOverride !== undefined) return fromOverride;
        const fromInherited = findProviderApiKeyEnvInConfig(row?.inherited, provider);
        if (fromInherited !== undefined) return fromInherited;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function environmentValue(ctx, name) {
  const launchEnvironment = typeof ctx?.get === "function" ? ctx.get("launchEnvironment") : undefined;
  if (launchEnvironment !== undefined && launchEnvironment !== null && typeof launchEnvironment.get === "function") {
    return launchEnvironment.get(name)?.value;
  }
  return process.env[name];
}

/**
 * 读取任务 envelope 里的任务级临时模型 key。云端在 claim 时已按任务定好模型并签发，
 * 缺省/空串/已过期视为没有；旧云端不带这个字段时返回 undefined，走设备本地 key。
 * @param task - 云端 TaskEnvelope。
 * @returns 可用的临时 key，或 undefined。
 */
function readTaskTemporaryKey(task) {
  const key = task?.temporaryKey;
  if (key === null || typeof key !== "object" || Array.isArray(key)) return undefined;
  const apiKey = typeof key.apiKey === "string" ? key.apiKey.trim() : "";
  if (apiKey === "") return undefined;
  if (typeof key.expiresAt === "number" && Number.isFinite(key.expiresAt) && key.expiresAt <= Date.now()) {
    return undefined;
  }
  return {
    apiKey,
    ...(typeof key.keyId === "string" && key.keyId !== "" ? { keyId: key.keyId } : {}),
    ...(typeof key.expiresAt === "number" && Number.isFinite(key.expiresAt) ? { expiresAt: key.expiresAt } : {}),
  };
}

/**
 * 读取本任务要应用的 DSH permission preset。缺省时默认 workspace-write，
 * 让任务工作区与临时区可写、工作区外写经审批升级；空字符串表示不覆盖部署默认权限。
 * @param settings - readSettings() 的结果。
 * @returns 预设名，或空字符串。
 */
function readPermissionPreset(settings) {
  const raw = settings?.permissionPreset;
  if (raw === undefined || raw === null) return DEFAULT_PERMISSION_PRESET;
  return typeof raw === "string" ? raw.trim() : DEFAULT_PERMISSION_PRESET;
}

/**
 * 把本次任务的临时 key 写进该 provider 的凭据引用（`apiKeyEnv`），让本次 Agent 的模型请求
 * 通过 DSH 正常的凭据解析拿到它。设备本地已有可用凭据（环境变量或凭据文件）时优先使用本地
 * key，不覆盖它；只有本地没有可用 key 时才应用任务临时 key。DSH 的 credentials 服务按每次
 * 操作重新 resolve，所以无需重启；credentials-local 是唯一内置实现，写入会短暂落盘到 0600
 * 的凭据文件。返回一个幂等的恢复函数：应用过临时 key 时用 unset 让本地 env/.env 回退重新
 * 生效；未应用（本地已有 key、provider 无 apiKeyEnv、凭据服务不可写）时返回 noop。
 * @param ctx - Host 插件上下文。
 * @param provider - 本次任务的 provider 路由名。
 * @param temporaryKey - envelope 带来的临时 key。
 * @param log - 日志器。
 * @param taskId - 任务 id，仅用于日志。
 * @returns 恢复函数。
 */
async function applyTaskTemporaryKey(ctx, provider, temporaryKey, log, taskId) {
  const apiKeyEnv = readProviderApiKeyEnv(ctx, provider);
  if (apiKeyEnv === undefined || !CREDENTIAL_REF_PATTERN.test(apiKeyEnv)) {
    log.warn(`task ${taskId}: temporary key not applied; provider ${provider} has no usable apiKeyEnv`);
    return noop;
  }
  const credentials = typeof ctx?.get === "function" ? ctx.get("credentials") : undefined;
  if (
    credentials === undefined
    || credentials === null
    || typeof credentials.set !== "function"
    || typeof credentials.unset !== "function"
  ) {
    log.warn(`task ${taskId}: temporary key not applied; the DSH credentials service cannot store it`);
    return noop;
  }
  if (typeof credentials.describe === "function") {
    let info;
    try {
      info = await credentials.describe(apiKeyEnv);
    } catch (error) {
      // Unknown local credential state is not evidence that the credential is absent. Writing
      // the task key here could overwrite a local BYOK value and then clear it after the task.
      log.warn(
        `task ${taskId}: temporary key not applied because the local credential state for ${apiKeyEnv} could not be checked: ${messageOf(error)}`,
      );
      return noop;
    }
    if (info?.configured === true) {
      // BYOK: the device already has a usable provider credential; the cloud task key is
      // the fallback only when no local key exists.
      return noop;
    }
  }
  try {
    await credentials.set(apiKeyEnv, temporaryKey.apiKey);
  } catch (error) {
    log.warn(`task ${taskId}: could not apply the task temporary key to ${apiKeyEnv}: ${messageOf(error)}`);
    return noop;
  }
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    try {
      await credentials.unset(apiKeyEnv);
    } catch (error) {
      log.warn(`task ${taskId}: could not restore the provider credential ${apiKeyEnv}: ${messageOf(error)}`);
    }
  };
}

/**
 * 把一个 turn/end 原因映射为云端 TaskOutcome。blocked 等需要人工介入的原因按失败返回，
 * 而不是无限等待。
 */
function outcomeFromReason(reason, text) {
  if (reason === null || typeof reason !== "object") {
    return failed("the local agent ended without a turn result", false);
  }
  switch (reason.kind) {
    case "completed":
      return { kind: "done", summary: (text || "").trim().slice(0, MAX_SUMMARY_LENGTH) || "(no output)" };
    case "aborted":
      return cancelled(reasonOfCancel(reason.reason));
    case "error": {
      const failure = reason.error;
      const code = typeof failure?.code === "string" && failure.code !== "" ? `${failure.code}: ` : "";
      const message = typeof failure?.message === "string" && failure.message !== "" ? failure.message : "model request failed";
      return failed(`${code}${message}`, isRetryableError(failure));
    }
    case "blocked":
      return failed("the local agent turn was blocked", false);
    case "max-tokens":
      return failed("the local agent reached its maximum token limit", false);
    case "interrupted":
      return failed("the local agent run was interrupted", true);
    case "forked":
      return failed("the local agent was forked during the task", false);
    default:
      return failed(`the local agent ended with an unsupported reason: ${String(reason.kind)}`, false);
  }
}

/**
 * @param ctx - Host 插件上下文。
 * @param options - { hooks: { prepareAgent? }, logger? }。
 * @returns {{execute: (task: object, context?: object) => Promise<object>}}
 */
export function createLocalAgentExecutor(ctx, options = {}) {
  const hooks = options.hooks ?? {};
  const log = {
    info: typeof options.logger?.info === "function" ? options.logger.info.bind(options.logger) : noop,
    warn: typeof options.logger?.warn === "function" ? options.logger.warn.bind(options.logger) : noop,
    error: typeof options.logger?.error === "function" ? options.logger.error.bind(options.logger) : noop,
    debug: typeof options.logger?.debug === "function" ? options.logger.debug.bind(options.logger) : noop,
  };

  /**
   * @param task - 云端 TaskEnvelope。
   * @param context - { signal?, lease?, settings? }。
   * @returns TaskOutcome。
   */
  async function execute(task, context = {}) {
    const signal = context.signal;
    const settings = context.settings ?? {};
    const objective = typeof task?.objective === "string" ? task.objective : "";
    if (objective.trim() === "") return failed("task objective is empty", false);
    if (signal?.aborted) return cancelled("task aborted");

    const cwdResult = resolveExecutionCwd(task?.cwd, settings, task?.workspaceTarget, task?.taskGrant);
    if (cwdResult.error !== undefined) return failed(cwdResult.error, false);
    // File-tool reads outside the task's workspace roots need a cloud owner decision. Writes
    // go through DSH's sandbox escalation, and the same target paths enrich that request.
    const fileReadRoots = readRootsForTask(cwdResult.cwd, settings.allowedRoots);

    const agents = ctx.get("agents");
    const agentDefaultModel = ctx.get("agentDefaultModel");
    if (agents === undefined || typeof agents.create !== "function") {
      return failed("the local agents service is unavailable", false);
    }
    if (agentDefaultModel === undefined || typeof agentDefaultModel.currentSelection !== "function") {
      return failed("the local agentDefaultModel service is unavailable", false);
    }
    const sessions = ctx.get("sessions");
    const agentPresets = ctx.get("agentPresets");
    const subagents = ctx.get("subagents");
    const approval = ctx.get("approval");
    const approvalPolicy = normalizeApprovalPolicy(settings.approvalPolicy);

    const agentPreset = typeof settings.agentPreset === "string" ? settings.agentPreset.trim() : "";
    let presetId;
    let presetMount = noop;
    if (agentPreset !== "") {
      if (agentPresets === undefined) {
        return failed("agentPreset is configured but the agentPresets service is unavailable", false);
      }
      try {
        const resolved = await agentPresets.resolve(agentPreset);
        if (resolved === null || typeof resolved !== "object" || typeof resolved.id !== "string" || resolved.id === "") {
          return failed("agentPresets.resolve returned no preset id", false);
        }
        presetId = resolved.id;
        if (typeof agentPresets.mount !== "function") {
          return failed("the agentPresets service cannot mount presets", false);
        }
        presetMount = async (agentCtx) => {
          await agentPresets.mount(agentCtx, presetId);
        };
      } catch (error) {
        return failed(`could not resolve agent preset: ${messageOf(error)}`, false);
      }
    } else if (agentPresets !== undefined) {
      // 有 preset 花名册时，和 DSH Web 会话一样加入部署默认 preset；没有默认时失败，
      // 而不是悄悄跑一个没有工具/persona 的裸 Agent。
      try {
        const resolved = await agentPresets.resolve(undefined);
        if (resolved === null || typeof resolved !== "object" || typeof resolved.id !== "string" || resolved.id === "") {
          return failed("agentPresets.resolve returned no default preset id", false);
        }
        presetId = resolved.id;
        if (typeof agentPresets.mount !== "function") {
          return failed("the agentPresets service cannot mount presets", false);
        }
        presetMount = async (agentCtx) => {
          await agentPresets.mount(agentCtx, presetId);
        };
      } catch (error) {
        return failed(`could not resolve the default agent preset: ${messageOf(error)}`, false);
      }
    }

    let selected;
    try {
      selected = agentDefaultModel.currentSelection();
    } catch (error) {
      return failed(`could not read the default model selection: ${messageOf(error)}`, false);
    }
    if (
      selected === null
      || typeof selected !== "object"
      || typeof selected.provider !== "string"
      || typeof selected.model !== "string"
    ) {
      return failed("no default model selection is available", false);
    }
    // 任务可带 model/provider 覆盖本次执行的选择，只作用于本次 agents.create 的 agentOptions，
    // 不写回全局默认；缺省/空串回退默认模型，显式给出的字段固定为该值，非字符串则直接失败。
    const modelOverride = readModelOverride(task?.model, "model");
    const providerOverride = readModelOverride(task?.provider, "provider");
    if (modelOverride.error !== undefined) return failed(modelOverride.error, false);
    if (providerOverride.error !== undefined) return failed(providerOverride.error, false);
    const taskModel = modelOverride.value;
    const taskProvider = providerOverride.value;
    // 云端在 claim 时已把任务级临时 key 放进 envelope；有就临时覆盖该 provider 的凭据
    // 引用，任务结束恢复/清理；没有（旧云端）则沿用设备本地 env/credentials 中的 key。
    const temporaryKey = readTaskTemporaryKey(task);
    // 和 dsh-api-session-controller 一样用 live accessor，未覆盖的维度继续跟随默认模型。
    const agentOptions = {
      get provider() {
        return taskProvider ?? agentDefaultModel.currentSelection().provider;
      },
      get model() {
        return taskModel ?? agentDefaultModel.currentSelection().model;
      },
      get reasoningEffort() {
        return agentDefaultModel.currentSelection().reasoningEffort;
      },
    };

    let handle;
    let stopAgentErrors = noop;
    let stopSessionEvents = noop;
    let stopApprovalAnswerer = noop;
    let stopPreExecute = noop;
    let removeAbortListener = noop;
    // callId -> file target classification for approvals on this task. Bounded so a long task
    // that never asks for approval cannot accumulate one entry per file read/write.
    const pendingFileCalls = new Map();
    let restoreTemporaryKey = noop;
    let outcome = { started: false, text: "", reason: undefined };
    let agentFailure;
    let foldFailure;
    let localSessionId;
    let permissionWarning;
    const withLocalSession = (result) =>
      localSessionId === undefined ? result : { ...result, localSessionId };
    const withPermissionWarning = (result) => {
      if (permissionWarning === undefined) return result;
      if (result.kind === "done") {
        return { ...result, summary: `${result.summary}\n\n[sandbox] ${permissionWarning}` };
      }
      if (result.kind === "failed") {
        return { ...result, error: `${result.error} [sandbox] ${permissionWarning}` };
      }
      return result;
    };

    try {
      const setup = async (agentCtx, agent) => {
        await presetMount(agentCtx);
        if (typeof hooks.prepareAgent === "function") {
          await hooks.prepareAgent({ agentCtx, agent, task, context });
        }
        // File-tool calls are visible to pre-execute; remember their targets by callId so a
        // DSH approval request can carry fs.read/fs.write + explicit paths to the cloud. Reads
        // outside the task's workspace roots return `ask`; writes remain DSH sandbox escalations.
        stopPreExecute = subscribe(agentCtx, "tools/pre-execute", async (exec, next) => {
          const access = fileAccessForTool(exec?.name, exec?.arguments, executionCwd([agentCtx, ctx], exec, cwdResult.cwd));
          const callId = typeof exec?.callId === "string" ? exec.callId : "";
          if (access !== undefined && callId !== "" && approvalPolicy === "ask") {
            pendingFileCalls.set(callId, access);
            if (pendingFileCalls.size > 200) {
              const oldest = pendingFileCalls.keys().next().value;
              if (oldest !== undefined) pendingFileCalls.delete(oldest);
            }
          }
          if (access?.mode === "read") {
            const outside = targetsOutsideRoots(access.targets, fileReadRoots);
            if (outside.length > 0) {
              return {
                kind: "ask",
                reason: `Read outside the task workspace requires cloud approval: ${outside.join(", ")}`,
              };
            }
          }
          if (access?.mode === "write" && cwdResult.readOnly === true) {
            const outside = targetsOutsideRoots(access.targets, [cwdResult.cwd]);
            const inside = access.targets.filter((target) => !outside.includes(target));
            if (inside.length > 0) {
              access.readOnlyRoot = true;
              return {
                kind: "ask",
                reason: `Write inside a read-only workspace root requires cloud approval: ${inside.join(", ")}`,
              };
            }
          }
          return typeof next === "function" ? next() : undefined;
        });
        // Under ask, register a terminal answerer for this agent (and its scoped descendants).
        // It runs before ordinary listeners and never calls next(): a local UI answerer must not
        // approve a task that belongs to the cloud owner. Without a bridge the answerer is
        // itself terminal and fails closed. The `never` policy rejects before dispatch.
        if (approvalPolicy === "ask") {
          if (typeof agentCtx?.on !== "function") {
            throw new ClientAgentError("the local agent has no scoped event context for approval requests", {
              retryable: false,
              code: "approval-answerer",
            });
          }
          const answerFromBridge =
            typeof context.approvalBridge?.answer === "function"
              ? (request) => {
                  const callId = typeof request?.callId === "string" ? request.callId : "";
                  const access = callId === "" ? undefined : pendingFileCalls.get(callId);
                  if (callId !== "") pendingFileCalls.delete(callId);
                  if (access === undefined) {
                    return context.approvalBridge.answer(request, { cwd: cwdResult.cwd });
                  }
                  return context.approvalBridge.answer(request, {
                    cwd: cwdResult.cwd,
                    capability: access.mode === "read" ? "fs.read" : "fs.write",
                    scope: {
                      paths: access.targets,
                      ...(access.pathKinds === undefined ? {} : { pathKinds: access.pathKinds }),
                    },
                    what: access.readOnlyRoot === true
                      ? `Write inside a read-only workspace root: ${access.targets.join(", ")}`
                      : `${access.mode === "read" ? "Read" : "Write"} outside the task workspace: ${access.targets.join(", ")}`,
                  });
                }
              : () => "unavailable";
          const disposer = agentCtx.on(
            "approval/request",
            (request) =>
              Promise.resolve()
                .then(() => answerFromBridge(request))
                .catch(() => "unavailable"),
            { prepend: true },
          );
          if (typeof disposer === "function") stopApprovalAnswerer = disposer;
        }
      };
      const sessionId = `session-${randomUUID()}`;
      if (temporaryKey !== undefined) {
        restoreTemporaryKey = await applyTaskTemporaryKey(
          ctx,
          taskProvider ?? selected.provider,
          temporaryKey,
          log,
          task?.taskId,
        );
      }
      handle = await agents.create({
        sessionId,
        meta: { cwd: cwdResult.cwd, ...(presetId === undefined ? {} : { agentPreset: presetId }) },
        agentOptions,
        ...(signal === undefined ? {} : { signal }),
        setup,
      });
      localSessionId = sessionId;
      const agent = handle?.agent;
      if (agent === undefined || typeof agent !== "object" || agent.session === undefined || typeof agent.followup !== "function") {
        throw new ClientAgentError("agents.create returned an invalid agent handle", {
          retryable: false,
          code: "agent-create",
        });
      }
      if (typeof agent.ctx?.on !== "function") {
        throw new ClientAgentError("the local agent has no scoped event context", {
          retryable: false,
          code: "agent-events",
        });
      }

      // 默认按 workspace-write 执行设备任务：在首次 turn 前给本次 Session 应用
      // permission preset，工作区外的写由 DSH sandbox 升级并经云端 owner 审批。
      // 显式 approvalPolicy 在下面设置，预设里的 approval 旋钮不会覆盖本插件的审批配置。
      // 服务缺失或调用失败只告警并继续，不阻塞任务，但把说明带回任务结果。
      const permissionPreset = readPermissionPreset(settings);
      if (permissionPreset !== "") {
        try {
          const permissionPresets = ctx.get("permissionPresets");
          if (
            permissionPresets === undefined
            || permissionPresets === null
            || typeof permissionPresets.set !== "function"
          ) {
            throw new Error("the DSH permissionPresets service is unavailable");
          }
          permissionPresets.set(agent.session, permissionPreset);
        } catch (error) {
          permissionWarning = `permission preset "${permissionPreset}" was not applied: ${messageOf(error)}`;
          log.warn(`task ${task?.taskId ?? "unknown"}: ${permissionWarning}`);
        }
      }

      // 每个任务的 Agent 都显式设置审批策略；默认 ask 经云端 owner 申请，没有答案时失败关闭。
      if (approval !== undefined) {
        if (typeof approval.setPolicy !== "function") {
          throw new ClientAgentError("the approval service cannot set a policy", {
            retryable: false,
            code: "approval-policy",
          });
        }
        approval.setPolicy(agent, approvalPolicy);
      }

      const onAbort = () => {
        try {
          agent.cancel({ kind: "hook", reason: "cloud task aborted" });
        } catch {
          // Agent 可能已被宿主 dispose；取消失败不影响 dispose。
        }
      };
      if (signal !== undefined) {
        if (signal.aborted) onAbort();
        else {
          signal.addEventListener("abort", onAbort, { once: true });
          removeAbortListener = () => signal.removeEventListener("abort", onAbort);
        }
      }

      stopAgentErrors = subscribe(agent.ctx, "agent/error", (payload) => {
        if (payload?.agent !== agent) return;
        agentFailure = { error: payload.error, atOffset: agent.session.seq };
      });
      stopSessionEvents = subscribe(agent.ctx, "session/event", (session, event) => {
        if (session !== agent.session || foldFailure !== undefined) return;
        try {
          if (event?.type === "turn/end" && agentFailure !== undefined && event.seq >= agentFailure.atOffset) {
            agentFailure = undefined;
          }
          if (event?.type === "turn/start") {
            outcome.started = true;
            outcome.reason = undefined;
            return;
          }
          if (!outcome.started) return;
          if (event?.type === "assistant/message") {
            const text = extractText(event.data?.message?.content);
            if (text !== "") outcome.text = text;
          }
          if (event?.type === "turn/end") outcome.reason = event.data?.reason;
        } catch (error) {
          foldFailure = { error };
        }
      });

      await agent.whenIdle();
      if (signal?.aborted) return withLocalSession(withPermissionWarning(cancelled("task aborted")));

      agent.followup(createUserMessage(objective));

      // 和 dsh-headless 一样等待子代理树里由本次任务引出的工作；whenIdle 只代表当前
      // Agent 暂时没有活动驱动，不保证所有子任务都结束。
      while (true) {
        await agent.whenIdle();
        if (signal?.aborted) break;
        const idleSeq = agent.session.seq;
        const childWork =
          typeof subagents?.waitForTreeWork === "function" ? await subagents.waitForTreeWork(agent) : false;
        if (!childWork && agent.status === "idle" && agent.session.seq === idleSeq) break;
      }

      if (signal?.aborted) return withLocalSession(withPermissionWarning(cancelled("task aborted")));
      if (typeof sessions?.flush === "function") {
        try {
          await sessions.flush(agent.session);
        } catch (error) {
          log.warn(`could not flush the local task session: ${messageOf(error)}`);
        }
      }
      if (agentFailure !== undefined) throw agentFailure.error;
      if (foldFailure !== undefined) throw foldFailure.error;
      return withLocalSession(withPermissionWarning(outcomeFromReason(outcome.reason, outcome.text)));
    } catch (error) {
      if (signal?.aborted) return withLocalSession(withPermissionWarning(cancelled("task aborted")));
      return withLocalSession(withPermissionWarning(failed(messageOf(error), isRetryableError(error))));
    } finally {
      stopAgentErrors();
      stopSessionEvents();
      stopApprovalAnswerer();
      stopPreExecute();
      pendingFileCalls.clear();
      removeAbortListener();
      const disposer = handle?.dispose;
      if (typeof disposer === "function") {
        try {
          await disposer.call(handle);
        } catch (error) {
          log.warn(`could not dispose the local task agent: ${messageOf(error)}`);
        }
      }
      await restoreTemporaryKey();
    }
  }

  return { execute };
}
