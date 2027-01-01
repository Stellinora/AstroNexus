/**
 * AstroNexus identity and mode.
 *
 * Identity is the immutable session scope (session/header plus deployment
 * owner/tenant labels plus the immutable identity-domain and big-workspace
 * bindings). Mode is the mutable working posture:
 *   build (default) - normal execution
 *   chat            - conversation; writes only to cloud deliverables/temp
 *   plan            - DSH plan mode plus the same file-write boundary
 *
 * `plan` deliberately keeps DSH `dsh-plan-mode` as the only plan state; this
 * plugin only adds the AN mode projection, the chat/build state, and the hard
 * tool guard. The mode event is registered in DSH's known event vocabulary by
 * core/patches/0007-session-mode-event.patch.
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { DOMAIN_SERVICE, WORKSPACE_SERVICE } from "@astronexus/dsh-domain/executor/services.ts";
import { toolOwnership, unclassifiedToolNames } from "@astronexus/dsh-domain/policy/tool-ownership.ts";
import { RESERVED_QUARANTINE_WORKSPACE_ID } from "@astronexus/dsh-domain/workspace/contracts.ts";

import {
  fileReadPathsOutside,
  fileReadTargets,
  modeAllowsFileWrite,
} from "@astronexus/dsh-domain/permission/file-policy.ts";

import {
  createDomainRuntime,
  normalizeIdentityDomainConfig,
  sessionIdOf,
} from "./domains.js";
import {
  createDomainOwnerHandler,
  DOMAIN_OWNER_PATH,
} from "./owner-routes.js";
import {
  createDomainModelTools,
  domainToolApproval,
} from "./model-tools.js";

export const name = "astronexus-identity";
export const inject = ["tools", "systemPrompt", "sessionProjections", "agents"];

const IDENTITY_SERVICE = "astronexusIdentity";
const MODE_SERVICE = "astronexusMode";
const MODE_EVENT = "astronexus/mode";
const MODE_PROJECTION = "astronexusMode";
const MODES = Object.freeze(["plan", "chat", "build"]);
const STORED_MODES = new Set(["chat", "build"]);
const DEFAULT_MODE = "build";
const MODE_RANK = Object.freeze({ build: 0, chat: 1, plan: 2 });
const QUARANTINE_DOMAIN_ID = "quarantine";

/**
 * Tools that can mutate files, processes, workspaces, memory, or delegate work.
 * The guard denies these in plan/chat, except that deliverable writes
 * (`write`, `edit`, and targets of `apply_patch`) inside the cloud output/temp
 * areas are allowed.
 * Deny names are accepted even when the tool is not currently registered, so
 * the list can cover optional plugins.
 */
const DENY_TOOLS = new Set([
  "bash",
  "pwsh",
  "write",
  "edit",
  "apply_patch",
  "run_code",
  "device_delegate",
  "subagent",
  "subagent_fork",
  "workflow",
  "send_message",
  "wait_agent",
  "interrupt_agent",
  "create_goal",
  "update_goal",
  "job_kill",
  "schedule_create",
  "schedule_edit",
  "memory_remember",
  "memory_correct",
  "memory_forget",
  "experience_remember",
  "experience_feedback",
  "experience_forget",
  "workspace_create",
  "workspace_root_add",
  "workspace_task_grant",
  "workspace_root_remove",
  "workspace_delete",
  "document_convert",
  "document_recalculate",
  "plugin_manager",
  "plugin_market",
  // 0.2.5 tool-first owner operations. These mutate identity domains, client updates, or
  // episode state and must never be callable from plan/chat. Read-only 0.2.5 tools
  // (domain_list, client_release_list, client_update_status, client_update_audit,
  // permission_usage_list) are intentionally absent.
  "domain_session_create",
  "domain_resolve",
  "episode_forget",
  "client_update",
  "client_update_cancel",
]);

const PLAN_POLICY = `AstroNexus mode plan: file writes are allowed only inside the session working directory (deliverables) and temporary areas. File reads outside the session working directory and temporary areas require owner approval. Shell, workspace mutations, memory writes, and delegation tools are blocked. Follow the plan-mode guidance above; do not instead attempt blocked tool calls.`;
const CHAT_POLICY = `AstroNexus mode chat: answer and discuss using read, search, web, memory-read, skill, and deliverable-write tools. File reads outside the session working directory and temporary areas require owner approval. File writes are limited to the session working directory (deliverables) and temporary areas; shell, workspace mutations, memory writes, and delegation tools are blocked. Ask the user to switch to build mode for other changes.`;

function modeUnavailable(message = "Session mode state is unavailable.") {
  const error = new Error(message);
  error.code = "MODE_STATE_UNAVAILABLE";
  return error;
}

function modeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function moreRestrictive(left, right) {
  return (MODE_RANK[left] ?? 0) >= (MODE_RANK[right] ?? 0) ? left : right;
}

function readService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === "function") {
      const value = ctx.get(name);
      if (value !== undefined && value !== null) return value;
    }
    return ctx ? ctx[name] : undefined;
  } catch {
    return undefined;
  }
}

const stateSchema = {
  parse(value) {
    if (!value || typeof value !== "object" || !STORED_MODES.has(value.mode)) {
      throw modeUnavailable("Invalid astronexus mode state.");
    }
    return {
      mode: value.mode,
      sessionId: typeof value.sessionId === "string" ? value.sessionId : "",
      domainId: typeof value.domainId === "string" && value.domainId !== "" ? value.domainId : null,
    };
  },
};

const viewSchema = {
  parse(value) {
    if (
      !value ||
      typeof value !== "object" ||
      !STORED_MODES.has(value.mode) ||
      !Array.isArray(value.modes) ||
      typeof value.readOnly !== "boolean"
    ) {
      throw modeUnavailable("Invalid astronexus mode view.");
    }
    if (value.domainId !== undefined && value.domainId !== null && typeof value.domainId !== "string") {
      throw modeUnavailable("Invalid astronexus mode view.");
    }
    if (value.domain !== undefined && value.domain !== null && typeof value.domain !== "object") {
      throw modeUnavailable("Invalid astronexus mode view.");
    }
    return value;
  },
};

function domainViewInfo(domain) {
  if (!domain) return null;
  return Object.freeze({
    id: domain.id,
    label: domain.label,
    description: domain.description,
    autoMemory: domain.autoMemory,
    archived: domain.archived,
  });
}

/**
 * The `astronexusMode` projection. Operation modes stay plan/chat/build; the domain is
 * read-only data carried in the same view so clients can show a domain badge. Modes are
 * session-scoped and are no longer whitelisted by an identity domain. The projection state
 * carries the immutable binding's domain id and is refreshed on each mode event when a
 * legacy/late binding appears.
 */
function createModeProjectionDefinition(domainRuntime) {
  const views = new Map();
  const viewFor = (state) => {
    const key = `${state.mode}:${state.domainId ?? ""}`;
    const cached = views.get(key);
    if (cached !== undefined) return cached;
    const domain = state.domainId === null || state.domainId === QUARANTINE_DOMAIN_ID
      ? undefined
      : domainRuntime.getDomain(state.domainId);
    const view = Object.freeze({
      mode: state.mode,
      modes: MODES,
      readOnly: state.mode !== "build",
      domainId: state.domainId ?? null,
      domain: domainViewInfo(domain),
    });
    views.set(key, view);
    return view;
  };
  return {
    key: MODE_PROJECTION,
    stateSchema,
    stateVersion: 2,
    init(header) {
      const sessionId = header && typeof header.id === "string" ? header.id : "";
      const binding = sessionId === "" ? undefined : domainRuntime.getSession(sessionId);
      return {
        mode: DEFAULT_MODE,
        sessionId,
        domainId: binding === undefined ? null : binding.domainId,
      };
    },
    apply(state, event) {
      if (event.type !== MODE_EVENT) return state;
      const mode = event.data && event.data.mode;
      if (!STORED_MODES.has(mode)) {
        throw modeUnavailable("Invalid astronexus/mode event payload.");
      }
      const sessionId = typeof state.sessionId === "string" ? state.sessionId : "";
      const binding = sessionId === ""
        ? undefined
        : domainRuntime.getSession(sessionId);
      const domainId = binding === undefined ? state.domainId : binding.domainId;
      if (state.mode === mode && state.domainId === domainId) return state;
      return { mode, sessionId, domainId };
    },
    wire: {
      viewSchema,
      view(state) {
        return viewFor(state);
      },
    },
  };
}

function normalizeIdentityConfig(raw) {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const ownerId = typeof value.ownerId === "string" && value.ownerId.trim() !== ""
    ? value.ownerId.trim()
    : "owner";
  const tenantId = typeof value.tenantId === "string" ? value.tenantId.trim() : "";
  const configuredIdentityId = typeof value.identityId === "string" && value.identityId.trim() !== ""
    ? value.identityId.trim()
    : "";
  return {
    identityId: configuredIdentityId || "default",
    ownerId,
    tenantId,
  };
}

/**
 * The cloud output directory is the Session working directory reported by the
 * working-directory service. Header cwd is a fallback for compositions that
 * do not expose that service. A relative or absent value fails closed in the
 * mode guard's file-write check.
 */
function sessionWorkingDirectory(ctx, agent) {
  const session = agent && agent.session ? agent.session : undefined;
  if (!session) return undefined;
  try {
    const workingDirectory = typeof ctx.get === "function" ? ctx.get("workingDirectory") : undefined;
    if (workingDirectory && typeof workingDirectory.get === "function") {
      const cwd = workingDirectory.get(session);
      if (typeof cwd === "string" && cwd !== "") return cwd;
    }
  } catch {
    // Fall through to the immutable header cwd.
  }
  const header = session.header && typeof session.header === "object" ? session.header : undefined;
  return header && typeof header.cwd === "string" && header.cwd !== "" ? header.cwd : undefined;
}

/**
 * The immutable session working directory used for workspace admission. This deliberately
 * reads the SessionHeader (the same source as the workspace service's session/created check)
 * instead of a mutable working-directory view.
 */
function sessionHeaderCwd(agent) {
  const session = agent && agent.session ? agent.session : undefined;
  const header = session && session.header && typeof session.header === "object"
    ? session.header
    : undefined;
  return header && typeof header.cwd === "string" && header.cwd !== "" ? header.cwd : undefined;
}

/**
 * Reads (and path-based searches) outside the cloud session workspace or the
 * platform temporary area go through the owner approval box. The session cwd is
 * the cloud output/workspace area; an unknown or unreadable boundary fails
 * closed by asking. This is the cloud mirror of the device file-read guard; DSH
 * sandbox escalation still owns writes. Shell/code/plugin tools are not covered.
 */
function outsideReadApproval(ctx, exec) {
  const agent = exec && exec.agent;
  if (!agent) return undefined;
  const targets = fileReadTargets(exec.name, exec.arguments);
  if (targets === undefined || targets.length === 0) return undefined;
  const cwd = sessionWorkingDirectory(ctx, agent);
  const outside = fileReadPathsOutside(targets, { cwd });
  if (outside.length === 0) return undefined;
  const paths = outside.join(", ");
  return {
    kind: "ask",
    reason: `approve reading files outside the session workspace: ${paths}`,
    displayReason: {
      en: `Allow reading files outside the session workspace? ${paths}`,
      zh: `允许读取会话工作区外的文件吗？${paths}`,
    },
  };
}

function sessionIdentity(session, config, domainId, workspaceId) {
  const header = session && session.header && typeof session.header === "object" ? session.header : {};
  return Object.freeze({
    identityId: config.identityId,
    sessionId: typeof session?.id === "string" ? session.id : "",
    domainId: typeof domainId === "string" && domainId !== "" ? domainId : null,
    ownerId: config.ownerId,
    tenantId: config.tenantId,
    workspaceId: typeof workspaceId === "string" && workspaceId !== "" ? workspaceId : null,
    cwd: typeof header.cwd === "string" ? header.cwd : null,
    createdAt: typeof header.createdAt === "number" ? header.createdAt : null,
    origin: typeof header.origin === "string" ? header.origin : "ordinary",
    parentSession: typeof header.parentSession === "string" ? header.parentSession : null,
    isSeeded: header.isSeeded === true,
    delegationDepth: typeof header.delegationDepth === "number" ? header.delegationDepth : 0,
    agentPreset: typeof header.agentPreset === "string" ? header.agentPreset : null,
  });
}

function registerEffect(ctx, fn) {
  if (ctx && typeof ctx.effect === "function") return ctx.effect(fn);
  return fn();
}

function planState(ctx, agent) {
  try {
    if (!ctx.sessionProjections || typeof ctx.sessionProjections.stateOf !== "function") return null;
    const state = ctx.sessionProjections.stateOf(agent.session, "plan");
    if (!state || typeof state !== "object") return null;
    const wanted = state.running && state.running.wanted !== undefined
      ? state.running.wanted
      : state.wanted;
    return {
      active: state.active === true,
      pending: wanted !== null && wanted !== undefined && wanted !== state.active,
    };
  } catch {
    return null;
  }
}

function hasOpenTurn(ctx, session) {
  try {
    const boundary = ctx.agents && typeof ctx.agents.turnBoundaryOf === "function"
      ? ctx.agents.turnBoundaryOf(session)
      : undefined;
    return boundary !== undefined && boundary.openTurnStartSeq !== null;
  } catch {
    return true;
  }
}

function createModeService(ctx, projection, config, domainRuntime) {
  const pendingModes = new WeakMap();
  const storedMode = (session) => {
    if (!projection || typeof projection.stateOf !== "function") throw modeUnavailable();
    const state = projection.stateOf(session);
    if (!state || !STORED_MODES.has(state.mode)) throw modeUnavailable();
    return state.mode;
  };
  const ownCommitted = (agent) => {
    const plan = planState(ctx, agent);
    if (plan && plan.active === true) return "plan";
    return storedMode(agent.session);
  };
  const ownTarget = (agent) => {
    const plan = planState(ctx, agent);
    if (plan && (plan.active === true || plan.pending === true)) return "plan";
    const pending = pendingModes.get(agent.session);
    return pending === undefined ? storedMode(agent.session) : pending;
  };
  const parentIdOf = (agent) => {
    const header = agent && agent.session && agent.session.header;
    const parent = header && header.parentSession;
    return typeof parent === "string" && parent.trim() !== "" ? parent.trim() : null;
  };
  /**
   * Most restrictive operation mode along the parentSession chain. A missing/unreadable
   * ancestor is reported as unknown, never as the permissive build mode.
   */
  const ancestorCeiling = (agent, seen = new Set()) => {
    const parentId = parentIdOf(agent);
    if (parentId === null) return { mode: "build", unknown: false, parentId: null };
    const sessionId = agent && agent.session && agent.session.id;
    if (typeof sessionId === "string") {
      if (seen.has(sessionId)) return { mode: null, unknown: true, parentId };
      seen.add(sessionId);
    }
    if (seen.has(parentId)) return { mode: null, unknown: true, parentId };
    const parentAgent = ctx.agents && typeof ctx.agents.get === "function"
      ? ctx.agents.get(parentId)
      : undefined;
    if (!parentAgent || !parentAgent.session) {
      return { mode: null, unknown: true, parentId };
    }
    let parentTarget;
    try {
      parentTarget = ownTarget(parentAgent);
    } catch {
      return { mode: null, unknown: true, parentId };
    }
    const upper = ancestorCeiling(parentAgent, seen);
    if (upper.unknown) return { mode: null, unknown: true, parentId };
    return {
      mode: moreRestrictive(parentTarget, upper.mode),
      unknown: false,
      parentId,
    };
  };
  const domainInfoOfSession = (session) => {
    try {
      const binding = domainRuntime.ensureBinding(session);
      if (!binding) return { domainId: null, domain: undefined };
      const domain = binding.domainId === QUARANTINE_DOMAIN_ID
        ? undefined
        : domainRuntime.getDomain(binding.domainId);
      return { domainId: binding.domainId, domain };
    } catch {
      return { domainId: null, domain: undefined };
    }
  };
  const assertAllowed = (agent, mode) => {
    const ceiling = ancestorCeiling(agent);
    if (ceiling.unknown) {
      if (mode !== "plan") {
        throw modeError(
          "MODE_ANCESTOR_UNAVAILABLE",
          "An ancestor session mode is unavailable; only plan mode is allowed.",
        );
      }
      return;
    }
    if (MODE_RANK[mode] < MODE_RANK[ceiling.mode]) {
      throw modeError(
        "MODE_ANCESTOR_CEILING",
        `Mode "${mode}" is less restrictive than the ancestor session ceiling "${ceiling.mode}".`,
      );
    }
  };
  const evaluate = (agent) => {
    const own = ownCommitted(agent);
    const ownTargetMode = ownTarget(agent);
    const ceiling = ancestorCeiling(agent);
    if (ceiling.unknown) {
      return {
        own,
        ownTarget: ownTargetMode,
        ceiling: null,
        ancestorUnknown: true,
        effective: null,
        effectiveTarget: null,
      };
    }
    return {
      own,
      ownTarget: ownTargetMode,
      ceiling: ceiling.mode,
      ancestorUnknown: false,
      effective: moreRestrictive(own, ceiling.mode),
      effectiveTarget: moreRestrictive(ownTargetMode, ceiling.mode),
    };
  };
  const commitPlan = async (agent) => {
    const commands = readService(ctx, "commands");
    if (!commands || typeof commands.execute !== "function") return false;
    const execution = await commands.execute(agent, "/plan", [], new AbortController().signal);
    if (!execution) return false;
    if (execution.result && execution.result.kind === "error") return false;
    return true;
  };
  const service = {
    get(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      const stored = storedMode(agent.session);
      const plan = planState(ctx, agent);
      const pending = pendingModes.get(agent.session);
      const ownMode = plan && (plan.active === true || plan.pending === true)
        ? "plan"
        : (pending === undefined ? stored : pending);
      const ownCommittedMode = plan && plan.active === true ? "plan" : stored;
      const ceiling = ancestorCeiling(agent);
      const info = domainInfoOfSession(agent.session);
      const effectiveMode = ceiling.unknown ? "plan" : moreRestrictive(ownMode, ceiling.mode);
      const effectiveCommitted = ceiling.unknown
        ? null
        : moreRestrictive(ownCommittedMode, ceiling.mode);
      return {
        mode: effectiveMode,
        committed: effectiveCommitted,
        stored,
        pending: pending === undefined ? null : pending,
        plan: plan === null ? null : { active: plan.active === true, pending: plan.pending === true },
        ceiling: ceiling.unknown ? null : ceiling.mode,
        ancestorUnknown: ceiling.unknown,
        domainId: info.domainId,
        domain: domainViewInfo(info.domain),
      };
    },
    committed(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      const result = evaluate(agent);
      if (result.ancestorUnknown) {
        throw modeError(
          "MODE_ANCESTOR_UNAVAILABLE",
          "An ancestor session mode is unavailable; mutating tools are blocked.",
        );
      }
      return result.effective;
    },
    target(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      const result = evaluate(agent);
      if (result.ancestorUnknown) return "plan";
      return result.effectiveTarget;
    },
    evaluate(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      return evaluate(agent);
    },
    assertAllowed(agent, mode) {
      if (!agent || !agent.session) throw modeUnavailable();
      assertAllowed(agent, mode);
    },
    set(agent, mode) {
      if (!agent || !agent.session) throw modeUnavailable();
      if (!STORED_MODES.has(mode)) throw new Error(`Unknown AstroNexus mode: ${mode}`);
      assertAllowed(agent, mode);
      const session = agent.session;
      const current = storedMode(session);
      const pending = pendingModes.get(session);
      if (mode === (pending === undefined ? current : pending)) {
        if (pending !== undefined && !hasOpenTurn(ctx, session)) {
          session.append(MODE_EVENT, { mode });
          pendingModes.delete(session);
          return "committed";
        }
        return pending === undefined ? "noop" : "queued";
      }
      if (hasOpenTurn(ctx, session)) {
        pendingModes.set(session, mode);
        return "queued";
      }
      session.append(MODE_EVENT, { mode });
      pendingModes.delete(session);
      return "committed";
    },
    commitPlan(agent) {
      return commitPlan(agent);
    },
    pending(session) {
      return pendingModes.get(session);
    },
    clearPending(session) {
      if (session !== undefined) pendingModes.delete(session);
    },
    hasOpenTurn(session) {
      return hasOpenTurn(ctx, session);
    },
  };
  return service;
}

function createIdentityService(config, domainRuntime, sessionWorkspaceId) {
  return {
    get(target) {
      const session = target && target.session ? target.session : target;
      if (!session) throw new Error("AstroNexus identity requires a session.");
      let domainId = null;
      try {
        const sessionId = sessionIdOf(session);
        let binding = sessionId === "" ? undefined : domainRuntime.getSession(sessionId);
        if (binding === undefined && session.header && typeof session.header === "object") {
          binding = domainRuntime.ensureBinding(session);
        }
        domainId = binding ? binding.domainId : null;
      } catch {
        // Identity is still readable when the binding cannot be resolved; consumers fail
        // closed on the null domain rather than guessing a default.
        domainId = null;
      }
      let workspaceId = null;
      try {
        workspaceId = typeof sessionWorkspaceId === "function"
          ? sessionWorkspaceId(sessionIdOf(session))
          : null;
      } catch {
        // A broken workspace service must not make the identity snapshot throw; consumers
        // fail closed on the missing workspace binding instead of guessing one.
        workspaceId = null;
      }
      return sessionIdentity(session, config, domainId, workspaceId);
    },
  };
}

function commandResultText(outcome, mode) {
  if (outcome === "queued") return `Switching to ${mode} mode (applies from the next step).`;
  if (outcome === "noop") return `Already in ${mode} mode.`;
  if (outcome === "cancelled") return `Leaving ${mode} mode was cancelled.`;
  return `Mode: ${mode}.`;
}

export async function apply(ctx, rawConfig = {}) {
  if (!ctx || !ctx.sessionProjections || typeof ctx.sessionProjections.register !== "function") {
    throw modeUnavailable("DSH sessionProjections service is unavailable.");
  }
  const config = rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig) ? rawConfig : {};
  const identityConfig = normalizeIdentityConfig(config);
  // Invalid owner security fields throw here and fail activation before any service is exposed.
  const domainConfig = normalizeIdentityDomainConfig(config);
  const clock = typeof config.now === "function" ? config.now : () => Date.now();
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = typeof config.dbPath === "string" && config.dbPath.trim() !== ""
    ? config.dbPath.trim()
    : join(home, "memory", "memory.db");
  const debug = config.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-identity]", ...args);
  };
  const domainRuntime = createDomainRuntime({
    config: domainConfig,
    dbPath,
    now: clock,
    resolveLiveSession: (sessionId) => {
      const agents = readService(ctx, "agents");
      const agent = agents && typeof agents.get === "function" ? agents.get(sessionId) : undefined;
      return agent && agent.session;
    },
    log,
  });
  registerEffect(ctx, () => () => {
    try {
      domainRuntime.close();
    } catch {
      // Disposal must not destabilize host shutdown.
    }
  });
  const projection = await ctx.sessionProjections.register(
    createModeProjectionDefinition(domainRuntime),
  );
  registerEffect(ctx, () => () => {
    try {
      const result = projection && typeof projection.dispose === "function" ? projection.dispose() : undefined;
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // Disposal must not destabilize host shutdown.
    }
  });

  const sessionWorkspaceId = (sessionId) => {
    const workspaceService = readService(ctx, WORKSPACE_SERVICE);
    if (!workspaceService || typeof workspaceService.sessionWorkspace !== "function") return null;
    try {
      const binding = workspaceService.sessionWorkspace(sessionId);
      return binding && typeof binding.workspaceId === "string" && binding.workspaceId !== ""
        ? binding.workspaceId
        : null;
    } catch {
      return null;
    }
  };
  const identityService = createIdentityService(identityConfig, domainRuntime, sessionWorkspaceId);
  const modeService = createModeService(ctx, projection, identityConfig, domainRuntime);
  // One owner-operation instance backs both the owner HTTP routes and the owner-approved
  // model tools, so validation, binding, workspace defaults and audit are identical.
  const domainOperations = createDomainOwnerHandler({
    ctx,
    domainRuntime,
    clock,
    dbPath,
    log,
  });
  registerEffect(ctx, () => () => domainOperations.close());
  if (typeof ctx.provide === "function") {
    registerEffect(ctx, () => ctx.provide(IDENTITY_SERVICE, identityService));
    registerEffect(ctx, () => ctx.provide(MODE_SERVICE, modeService));
    registerEffect(ctx, () => ctx.provide(DOMAIN_SERVICE, domainRuntime.service));
  }

  // Prompt guidance is a posture, not an authorization mechanism. The tool
  // guard below is the hard boundary; permissions/sandbox stay authoritative.
  if (ctx.systemPrompt && typeof ctx.systemPrompt.section === "function") {
    registerEffect(ctx, () => ctx.systemPrompt.section({
      name: "astronexus:mode:policy",
      order: 510,
      text: (context) => {
        const agent = context && context.agent;
        if (!agent) return "";
        try {
          const mode = modeService.target(agent);
          if (mode === "plan") return PLAN_POLICY;
          if (mode === "chat") return CHAT_POLICY;
          return "";
        } catch {
          return "Session mode state is unavailable. Mutating tools are blocked until the mode can be read.";
        }
      },
    }));
    registerEffect(ctx, () => ctx.systemPrompt.section({
      name: "astronexus:mode:status",
      order: 511,
      text: (context) => {
        const agent = context && context.agent;
        if (!agent) return "";
        try {
          const state = modeService.get(agent);
          const pending = state.pending === null ? "" : ` Switching to ${state.pending} at the next step.`;
          const domain = state.domainId === null ? "unbound" : state.domainId;
          const ancestor = state.ancestorUnknown
            ? " Ancestor mode state is unavailable; mutating tools are blocked."
            : "";
          return `Current AstroNexus mode: ${state.mode}. Domain: ${domain}.${pending}${ancestor}`;
        } catch {
          return "Current AstroNexus mode: unavailable; mutating tools are blocked.";
        }
      },
    }));
  }

  // Owner approval for the two mutating identity-domain tools and for cloud
  // file reads/search paths outside the session workspace or temporary area.
  // Returning `ask` hands the decision to the DSH approval box; without an
  // answerer (headless) the call fails closed. domain_list is read-only and is
  // not gated.
  if (typeof ctx.on === "function") {
    const registerApproval = () =>
      ctx.on("tools/pre-execute", async (exec, next) => {
        const decision = domainToolApproval(exec);
        if (decision !== undefined) return decision;
        const readDecision = outsideReadApproval(ctx, exec);
        return readDecision === undefined ? next() : readDecision;
      });
    if (typeof ctx.effect === "function") ctx.effect(registerApproval);
    else registerApproval();
  }

  // A global monotonic guard is evaluated after pre-execute policy and before
  // the tool body, so dynamically registered tools cannot bypass the identity,
  // workspace, tool-ownership or mode boundaries.
  if (ctx.tools && typeof ctx.tools.guard === "function") {
    registerEffect(ctx, () => ctx.tools.guard((exec) => {
      const agent = exec && exec.agent;
      if (!agent) return undefined;
      const toolName = typeof exec.name === "string" ? exec.name : "";
      const blocked = (code, reason) => ({
        reason,
        info: { name: exec.name, code, reason },
      });

      // Both immutable bindings are required for every tool, including shared tools and
      // read-only tools. A session with an unresolved or quarantined axis fails closed.
      let binding;
      try {
        binding = domainRuntime.ensureBinding(agent.session);
      } catch {
        return blocked("DOMAIN_UNAVAILABLE", "Session identity domain is unavailable; this tool call is blocked.");
      }
      if (!binding || binding.domainId === QUARANTINE_DOMAIN_ID) {
        return blocked("DOMAIN_UNRESOLVED", "Session has no trusted identity domain; this tool call is blocked.");
      }
      const domain = domainRuntime.getDomain(binding.domainId);
      if (!domain) {
        return blocked("DOMAIN_UNRESOLVED", "Session identity domain is not configured; this tool call is blocked.");
      }

      const workspaceService = readService(ctx, WORKSPACE_SERVICE);
      if (
        !workspaceService
        || typeof workspaceService.sessionWorkspace !== "function"
        || typeof workspaceService.workspaceDefinition !== "function"
      ) {
        return blocked("WORKSPACE_UNAVAILABLE", "The big-workspace service is unavailable; this tool call is blocked.");
      }
      let workspaceBinding;
      try {
        workspaceBinding = workspaceService.sessionWorkspace(sessionIdOf(agent.session));
      } catch {
        return blocked("WORKSPACE_UNAVAILABLE", "Session workspace binding could not be read; this tool call is blocked.");
      }
      if (
        !workspaceBinding
        || typeof workspaceBinding.workspaceId !== "string"
        || workspaceBinding.workspaceId === ""
        || workspaceBinding.workspaceId === RESERVED_QUARANTINE_WORKSPACE_ID
      ) {
        return blocked("WORKSPACE_UNRESOLVED", "Session has no trusted big-workspace binding; this tool call is blocked.");
      }
      let workspace;
      try {
        workspace = workspaceService.workspaceDefinition(workspaceBinding.workspaceId);
      } catch {
        return blocked("WORKSPACE_UNAVAILABLE", "The big-workspace definition could not be read; this tool call is blocked.");
      }
      if (!workspace) {
        return blocked("WORKSPACE_UNRESOLVED", "Session big workspace is not configured; this tool call is blocked.");
      }
      if (workspace.archived === true) {
        return blocked("WORKSPACE_ARCHIVED", `Big workspace "${workspaceBinding.workspaceId}" is archived; this tool call is blocked.`);
      }

      const ownership = toolOwnership(toolName);
      if (ownership === undefined) {
        return blocked(
          "TOOL_OWNERSHIP_UNCLASSIFIED",
          `Tool "${toolName}" is not classified by the AstroNexus ownership policy; this tool call is blocked.`,
        );
      }

      // Workspace axis: local/device tools must stay inside the workspace roots and pass its
      // tool policy. DSH sandbox/permission/approval remain authoritative for actual execution.
      if (ownership === "workspace" || ownership === "both") {
        if (typeof workspaceService.validateSessionCwd !== "function") {
          return blocked("WORKSPACE_POLICY_UNAVAILABLE", "The big-workspace cwd policy is unavailable; this tool call is blocked.");
        }
        let cwdDecision;
        try {
          cwdDecision = workspaceService.validateSessionCwd(
            workspaceBinding.workspaceId,
            sessionHeaderCwd(agent),
          );
        } catch {
          return blocked("WORKSPACE_CWD_DENIED", "The session working directory could not be validated against the big workspace.");
        }
        if (!cwdDecision || cwdDecision.ok !== true) {
          return blocked(
            cwdDecision && typeof cwdDecision.code === "string"
              ? cwdDecision.code
              : "WORKSPACE_CWD_DENIED",
            cwdDecision && typeof cwdDecision.reason === "string"
              ? cwdDecision.reason
              : "Session working directory is outside the big workspace cloudRoots.",
          );
        }
        if (typeof workspaceService.workspaceToolDecision !== "function") {
          return blocked("WORKSPACE_POLICY_UNAVAILABLE", "The big-workspace tool policy is unavailable; this tool call is blocked.");
        }
        let toolDecision;
        try {
          toolDecision = workspaceService.workspaceToolDecision(workspaceBinding.workspaceId, toolName);
        } catch {
          return blocked("WORKSPACE_TOOL_DENIED", "The big-workspace tool policy could not be evaluated.");
        }
        if (!toolDecision || toolDecision.allowed !== true) {
          return blocked(
            toolDecision && typeof toolDecision.code === "string"
              ? toolDecision.code
              : "WORKSPACE_TOOL_DENIED",
            toolDecision && typeof toolDecision.reason === "string"
              ? toolDecision.reason
              : `Big workspace "${workspaceBinding.workspaceId}" does not allow tool "${toolName}".`,
          );
        }
      }

      // Identity axis: the identity domain owns memory/history/account tools. Work tools are
      // governed by the workspace above and are no longer restricted by identity-domain tool
      // lists.
      if (ownership === "identity" || ownership === "both") {
        if (domain.tools.deny.includes(toolName)) {
          const reason = `Identity domain "${domain.id}" does not allow identity tool "${toolName}".`;
          return blocked("DOMAIN_TOOL_DENIED", reason);
        }
        if (domain.tools.allow.length > 0 && !domain.tools.allow.includes(toolName)) {
          const reason = `Identity domain "${domain.id}" restricts identity tools to its allow list; tool "${toolName}" is not allowed.`;
          return blocked("DOMAIN_TOOL_NOT_ALLOWED", reason);
        }
      }

      let evaluation;
      try {
        evaluation = modeService.evaluate(agent);
      } catch {
        return blocked("MODE_STATE_UNAVAILABLE", "Session mode state is unavailable; this tool call is blocked.");
      }
      if (evaluation.ancestorUnknown) {
        if (!DENY_TOOLS.has(exec.name)) return undefined;
        const reason = "An ancestor session mode is unavailable; mutating tools are blocked.";
        return blocked("MODE_ANCESTOR_UNAVAILABLE", reason);
      }
      const mode = evaluation.effective;
      if (mode === "build" || !DENY_TOOLS.has(exec.name)) return undefined;
      if (exec.name === "write" || exec.name === "edit" || exec.name === "apply_patch") {
        const allowed = modeAllowsFileWrite(exec.name, exec.arguments, {
          mode,
          cwd: sessionWorkingDirectory(ctx, agent),
        });
        if (allowed) return undefined;
        const reason = `Mode "${mode}" allows file writes only inside the session output directory or a temporary area.`;
        return blocked("MODE_WRITE_TARGET_DENIED", reason);
      }
      const reason = `Mode "${mode}" does not allow tool "${exec.name}". Switch to build mode to use it.`;
      return blocked("MODE_DENIED", reason);
    }));
  }

  // Startup/change audit for the ownership table. Runtime enforcement is the guard above;
  // this only makes a newly added DSH tool visible before its first blocked call. Duplicate
  // registrations are audited once and the plugin never throws from this observer.
  if (ctx.tools && typeof ctx.tools.getAll === "function") {
    const reportedUnclassified = new Set();
    const reportUnclassifiedTools = () => {
      let definitions;
      try {
        definitions = ctx.tools.getAll();
      } catch {
        return;
      }
      if (!Array.isArray(definitions)) return;
      const unknown = unclassifiedToolNames(
        definitions
          .map((definition) => definition && definition.name)
          .filter((name) => typeof name === "string"),
      );
      for (const name of unknown) {
        if (reportedUnclassified.has(name)) continue;
        reportedUnclassified.add(name);
        try {
          console.warn(
            `[astronexus-identity] tool "${name}" has no workspace/identity ownership classification; calls will be denied.`,
          );
        } catch {
          // Auditing must not destabilize the host.
        }
      }
    };
    registerEffect(ctx, () => {
      let dispose = () => {};
      if (typeof ctx.on === "function") {
        try {
          const result = ctx.on("tools/change", reportUnclassifiedTools);
          if (typeof result === "function") dispose = result;
        } catch {
          // A host without this event still gets the one-time audit below.
        }
      }
      reportUnclassifiedTools();
      return () => {
        try {
          if (typeof dispose === "function") dispose();
        } catch {
          // Disposal must not destabilize the host.
        }
      };
    });
  }

  // A queued mode switch commits at the next accepted pre-step. The append is
  // intentionally outside session/event publication; a failed append keeps the
  // pending switch for a later accepted step.
  if (typeof ctx.on === "function") {
    // Bind the session at creation, before it becomes usable. Existing owner/schedule/fork
    // pre-bindings are kept; a missing parent or an untrusted seeded session fails closed
    // to quarantine. The domain comes only from immutable SessionHeader metadata and the
    // plugin store, never from model/tool input.
    ctx.on("session/created", (session) => {
      try {
        const sessionId = sessionIdOf(session);
        if (sessionId === "") return;
        const binding = domainRuntime.ensureBinding(session);
        if (binding === undefined || binding.domainId === QUARANTINE_DOMAIN_ID) return;
        const domain = domainRuntime.getDomain(binding.domainId);
        // A binding to a domain the owner no longer configures is already blocked by the tool
        // guard (DOMAIN_UNRESOLVED); keep the historical admission behavior for that case.
        if (!domain) return;
        // Workspace binding and workspace cwd enforcement belong to astronexus-workspace.
        // Modes are session-scoped and start at build; the identity domain no longer supplies
        // a default mode.
      } catch (error) {
        log(`session/created domain binding failed: ${error instanceof Error ? error.message : String(error)}`);
        // A session that cannot receive a trusted domain must not be admitted.
        throw error;
      }
    }, { prepend: true });
    ctx.on("agent/pre-step", async ({ agent, signal }, next) => {
      const decision = await next();
      if (!agent || (decision && decision.kind === "reject") || (signal && signal.aborted)) return decision;
      const pending = modeService.pending(agent.session);
      if (pending === undefined) return decision;
      try {
        if (pending === "plan") {
          const applied = await modeService.commitPlan(agent);
          if (!applied) {
            log("pending plan default could not be applied; leaving it pending");
            return decision;
          }
        } else {
          agent.session.append(MODE_EVENT, { mode: pending });
        }
        modeService.clearPending(agent.session);
      } catch (error) {
        try {
          console.warn("[astronexus-identity] failed to commit mode switch:", error);
        } catch {
          // logging must not destabilize the session feed
        }
      }
      return decision;
    });
    ctx.on("workspace/session-archived", (request) => {
      try {
        const id = typeof request === "string"
          ? request
          : (request && typeof request === "object"
            ? (request.sessionId ?? request.session?.id ?? request.id)
            : undefined);
        if (typeof id !== "string" || id === "") return;
        const agent = ctx.agents && typeof ctx.agents.get === "function" ? ctx.agents.get(id) : undefined;
        if (agent && agent.session) modeService.clearPending(agent.session);
      } catch {
        // Archive cleanup is best-effort and must not destabilize the host.
      }
    });
  }

  const registerModeCommand = (commandCtx) => {
    const commands = commandCtx && commandCtx.commands;
    if (!commands || typeof commands.register !== "function") return;
    registerEffect(commandCtx, () => commands.register({
      name: "mode",
      description: "Switch the session mode (plan, chat, build)",
      input: { hint: "[plan|chat|build]" },
      handler: async (invocation) => {
        const agent = invocation && invocation.agent;
        if (!agent) return { kind: "error", text: "Mode switching requires a session." };
        if (Array.isArray(invocation.attachments) && invocation.attachments.length > 0) {
          return { kind: "error", text: "/mode does not accept attachments." };
        }
        const mode = typeof invocation.rawInput === "string" ? invocation.rawInput.trim().toLowerCase() : "";
        if (mode === "") {
          try {
            const state = modeService.get(agent);
            const domain = state.domainId === null ? "unbound" : state.domainId;
            return {
              kind: "success",
              text: `Current mode: ${state.mode}. Domain: ${domain}. Usage: /mode plan|chat|build`,
            };
          } catch (error) {
            return { kind: "error", text: error instanceof Error ? error.message : String(error) };
          }
        }
        if (mode !== "plan" && !STORED_MODES.has(mode)) {
          return { kind: "error", text: "Usage: /mode plan|chat|build" };
        }
        try {
          const signal = invocation && invocation.signal
            ? invocation.signal
            : new AbortController().signal;
          if (mode === "plan") {
            modeService.assertAllowed(agent, "plan");
            if (!commands || typeof commands.execute !== "function") {
              return { kind: "error", text: "Plan mode is unavailable in this deployment." };
            }
            const execution = await commands.execute(agent, "/plan", [], signal);
            if (!execution) return { kind: "error", text: "Plan mode is unavailable in this deployment." };
            return execution.result;
          }
          // Check the ancestor ceiling before leaving plan; a rejected switch must not first
          // drop the stricter plan state.
          modeService.assertAllowed(agent, mode);
          const plan = planState(ctx, agent);
          if (plan && (plan.active === true || plan.pending === true)) {
            if (!commands || typeof commands.execute !== "function") {
              return { kind: "error", text: "Plan mode is unavailable; cannot leave plan mode." };
            }
            const off = await commands.execute(agent, "/plan off", [], signal);
            if (!off) return { kind: "error", text: "Plan mode is unavailable; cannot leave plan mode." };
            if (off.result.kind === "error") return off.result;
          }
          const outcome = modeService.set(agent, mode);
          return { kind: "success", text: commandResultText(outcome, mode) };
        } catch (error) {
          return { kind: "error", text: error instanceof Error ? error.message : String(error) };
        }
      },
    }));
    registerEffect(commandCtx, () => commands.register({
      name: "identity",
      description: "Show the immutable session identity",
      handler: (invocation) => {
        const agent = invocation && invocation.agent;
        if (!agent || !agent.session) {
          return { kind: "error", text: "Identity requires a session." };
        }
        try {
          const identity = identityService.get(agent.session);
          const lines = [
            "Session identity",
            `identityId: ${identity.identityId}`,
            `sessionId: ${identity.sessionId}`,
            `domainId: ${identity.domainId || "(unbound)"}`,
            `ownerId: ${identity.ownerId}`,
            `tenantId: ${identity.tenantId || "(unset)"}`,
            `workspaceId: ${identity.workspaceId || "(unbound)"}`,
            `cwd: ${identity.cwd || "(unset)"}`,
            `origin: ${identity.origin}`,
          ];
          return { kind: "success", text: lines.join("\n") };
        } catch (error) {
          return { kind: "error", text: error instanceof Error ? error.message : String(error) };
        }
      },
    }));
  };
  const installDomainModelTools = (toolCtx) => {
    const tools = toolCtx && toolCtx.tools;
    if (!tools || typeof tools.register !== "function") return;
    for (const tool of createDomainModelTools({
      domainRuntime,
      operations: domainOperations,
      sessionWorkspaceId,
    })) {
      registerEffect(toolCtx, () => tools.register(tool));
    }
  };
  const installDomainOwnerRoutes = (host) => {
    const webServer = (host && host.webServer) || readService(ctx, "webServer");
    if (!webServer || typeof webServer.register !== "function") return;
    const dispose = webServer.register({
      kind: "prefix",
      path: DOMAIN_OWNER_PATH,
      // Explicit: the default is required, and a device bearer token must never pass.
      auth: "required",
      handler: domainOperations.handler,
    });
    if (typeof dispose === "function") registerEffect(host || ctx, () => dispose);
  };
  if (typeof ctx.inject === "function") {
    ctx.inject(["tools"], installDomainModelTools);
    ctx.inject(["commands"], registerModeCommand);
    ctx.inject(["webServer"], installDomainOwnerRoutes);
  } else {
    installDomainModelTools(ctx);
    registerModeCommand(ctx);
    installDomainOwnerRoutes(ctx);
  }
}
