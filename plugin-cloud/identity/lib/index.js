/**
 * AstroNexus identity and mode.
 *
 * Identity is the immutable session scope (session/header plus deployment
 * owner/tenant/workspace labels). Mode is the mutable working posture:
 *   build (default) - normal execution
 *   chat            - read-only conversation
 *   plan            - DSH plan mode plus hard read-only tool gating
 *
 * `plan` deliberately keeps DSH `dsh-plan-mode` as the only plan state; this
 * plugin only adds the AN mode projection, the chat/build state, and the hard
 * tool guard. The mode event is registered in DSH's known event vocabulary by
 * core/patches/0007-session-mode-event.patch.
 */

export const name = "astronexus-identity";
export const inject = ["tools", "systemPrompt", "sessionProjections", "agents"];

const IDENTITY_SERVICE = "astronexusIdentity";
const MODE_SERVICE = "astronexusMode";
const MODE_EVENT = "astronexus/mode";
const MODE_PROJECTION = "astronexusMode";
const MODES = Object.freeze(["plan", "chat", "build"]);
const STORED_MODES = new Set(["chat", "build"]);
const DEFAULT_MODE = "build";

/**
 * Tools that can mutate files, processes, workspaces, memory, or delegate work.
 * The guard denies these in plan/chat. Deny names are accepted even when the
 * tool is not currently registered, so the list can cover optional plugins.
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
]);

const PLAN_POLICY = `AstroNexus mode plan is enforced read-only: file writes, shell, workspace mutations, memory writes, and delegation tools are blocked. Follow the plan-mode guidance above; do not attempt mutating tool calls.`;
const CHAT_POLICY = `AstroNexus mode chat is read-only: answer and discuss using read, search, web, memory-read, and skill tools. File writes, shell, workspace mutations, memory writes, and delegation tools are blocked. Ask the user to switch to build mode when changes are needed.`;

function modeUnavailable(message = "Session mode state is unavailable.") {
  const error = new Error(message);
  error.code = "MODE_STATE_UNAVAILABLE";
  return error;
}

const stateSchema = {
  parse(value) {
    if (!value || typeof value !== "object" || !STORED_MODES.has(value.mode)) {
      throw modeUnavailable("Invalid astronexus mode state.");
    }
    return { mode: value.mode };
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
    return value;
  },
};

const MODE_VIEWS = Object.freeze({
  chat: Object.freeze({ mode: "chat", modes: MODES, readOnly: true }),
  build: Object.freeze({ mode: "build", modes: MODES, readOnly: false }),
});

const modeProjectionDefinition = {
  key: MODE_PROJECTION,
  stateSchema,
  stateVersion: 1,
  init: () => ({ mode: DEFAULT_MODE }),
  apply(state, event) {
    if (event.type !== MODE_EVENT) return state;
    const mode = event.data && event.data.mode;
    if (!STORED_MODES.has(mode)) {
      throw modeUnavailable("Invalid astronexus/mode event payload.");
    }
    return state.mode === mode ? state : { mode };
  },
  wire: {
    viewSchema,
    view(state) {
      const view = MODE_VIEWS[state.mode];
      if (!view) throw modeUnavailable("Invalid astronexus mode state.");
      return view;
    },
  },
};

function normalizeIdentityConfig(raw) {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const ownerId = typeof value.ownerId === "string" && value.ownerId.trim() !== ""
    ? value.ownerId.trim()
    : "owner";
  const tenantId = typeof value.tenantId === "string" ? value.tenantId.trim() : "";
  const workspaceId = typeof value.workspaceId === "string" && value.workspaceId.trim() !== ""
    ? value.workspaceId.trim()
    : null;
  const configuredIdentityId = typeof value.identityId === "string" && value.identityId.trim() !== ""
    ? value.identityId.trim()
    : "";
  return {
    identityId: configuredIdentityId || "default",
    ownerId,
    tenantId,
    workspaceId,
  };
}

function sessionIdentity(session, config) {
  const header = session && session.header && typeof session.header === "object" ? session.header : {};
  return Object.freeze({
    identityId: config.identityId,
    sessionId: typeof session?.id === "string" ? session.id : "",
    ownerId: config.ownerId,
    tenantId: config.tenantId,
    workspaceId: config.workspaceId,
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

function createModeService(ctx, projection, config) {
  const pendingModes = new WeakMap();
  const storedMode = (session) => {
    if (!projection || typeof projection.stateOf !== "function") throw modeUnavailable();
    const state = projection.stateOf(session);
    if (!state || !STORED_MODES.has(state.mode)) throw modeUnavailable();
    return state.mode;
  };
  const committedMode = (agent) => {
    const plan = planState(ctx, agent);
    if (plan && plan.active === true) return "plan";
    return storedMode(agent.session);
  };
  const targetMode = (agent) => {
    const plan = planState(ctx, agent);
    if (plan && (plan.active === true || plan.pending === true)) return "plan";
    const pending = pendingModes.get(agent.session);
    return pending === undefined ? storedMode(agent.session) : pending;
  };
  const service = {
    get(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      const stored = storedMode(agent.session);
      const plan = planState(ctx, agent);
      const pending = pendingModes.get(agent.session);
      const mode = plan && (plan.active === true || plan.pending === true)
        ? "plan"
        : (pending === undefined ? stored : pending);
      return {
        mode,
        committed: plan && plan.active === true ? "plan" : stored,
        stored,
        pending: pending === undefined ? null : pending,
        plan: plan === null ? null : { active: plan.active === true, pending: plan.pending === true },
      };
    },
    committed(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      return committedMode(agent);
    },
    target(agent) {
      if (!agent || !agent.session) throw modeUnavailable();
      return targetMode(agent);
    },
    set(agent, mode) {
      if (!agent || !agent.session) throw modeUnavailable();
      if (!STORED_MODES.has(mode)) throw new Error(`Unknown AstroNexus mode: ${mode}`);
      const session = agent.session;
      const current = storedMode(session);
      const pending = pendingModes.get(session);
      if (mode === (pending === undefined ? current : pending)) {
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

function createIdentityService(config) {
  return {
    get(target) {
      const session = target && target.session ? target.session : target;
      if (!session) throw new Error("AstroNexus identity requires a session.");
      return sessionIdentity(session, config);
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
  const projection = await ctx.sessionProjections.register(modeProjectionDefinition);
  registerEffect(ctx, () => () => {
    try {
      const result = projection && typeof projection.dispose === "function" ? projection.dispose() : undefined;
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // Disposal must not destabilize host shutdown.
    }
  });

  const identityService = createIdentityService(identityConfig);
  const modeService = createModeService(ctx, projection, identityConfig);
  if (typeof ctx.provide === "function") {
    registerEffect(ctx, () => ctx.provide(IDENTITY_SERVICE, identityService));
    registerEffect(ctx, () => ctx.provide(MODE_SERVICE, modeService));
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
          return `Current AstroNexus mode: ${state.mode}.${pending}`;
        } catch {
          return "Current AstroNexus mode: unavailable; mutating tools are blocked.";
        }
      },
    }));
  }

  // A global monotonic guard is evaluated after pre-execute policy and before
  // the tool body, so dynamically registered tools cannot bypass the mode.
  if (ctx.tools && typeof ctx.tools.guard === "function") {
    registerEffect(ctx, () => ctx.tools.guard((exec) => {
      const agent = exec && exec.agent;
      if (!agent) return undefined;
      let mode;
      try {
        mode = modeService.committed(agent);
      } catch {
        return {
          reason: "Session mode state is unavailable; this tool call is blocked.",
          info: { name: exec.name, code: "MODE_STATE_UNAVAILABLE" },
        };
      }
      if (mode === "build" || !DENY_TOOLS.has(exec.name)) return undefined;
      const reason = `Mode "${mode}" does not allow tool "${exec.name}". Switch to build mode to use it.`;
      return {
        reason,
        info: { name: exec.name, code: "MODE_DENIED", reason },
      };
    }));
  }

  // A queued mode switch commits at the next accepted pre-step. The append is
  // intentionally outside session/event publication; a failed append keeps the
  // pending switch for a later accepted step.
  if (typeof ctx.on === "function") {
    ctx.on("agent/pre-step", async ({ agent, signal }, next) => {
      const decision = await next();
      if (!agent || (decision && decision.kind === "reject") || (signal && signal.aborted)) return decision;
      const pending = modeService.pending(agent.session);
      if (pending === undefined) return decision;
      try {
        agent.session.append(MODE_EVENT, { mode: pending });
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
            return {
              kind: "success",
              text: `Current mode: ${state.mode}. Usage: /mode plan|chat|build`,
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
            if (!commands || typeof commands.execute !== "function") {
              return { kind: "error", text: "Plan mode is unavailable in this deployment." };
            }
            const execution = await commands.execute(agent, "/plan", [], signal);
            if (!execution) return { kind: "error", text: "Plan mode is unavailable in this deployment." };
            return execution.result;
          }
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
  if (typeof ctx.inject === "function") {
    ctx.inject(["commands"], registerModeCommand);
  } else {
    registerModeCommand(ctx);
  }
}
