/**
 * Tool-first identity-domain controls.
 *
 * The 0.2.5 surface is tool-first: the model may inspect owner-configured domains and ask the
 * owner (through the DSH approval box) to create a new domain-bound session or resolve one
 * quarantined session. Tools never accept a domain for the current session and never switch
 * it; `domain_session_create` always creates a fresh session id.
 *
 * All authorization still comes from the immutable binding store and the identity guard. The
 * current session is derived from `exec.agent`, never from tool arguments.
 */
import { RESERVED_QUARANTINE_DOMAIN_ID } from "@astronexus/dsh-domain/identity/contracts.ts";
import { RESERVED_QUARANTINE_WORKSPACE_ID } from "@astronexus/dsh-domain/workspace/contracts.ts";

import { sessionIdOf } from "./domains.js";

const TEXT_BLOCK = "text";
const QUARANTINE_DOMAIN_ID = RESERVED_QUARANTINE_DOMAIN_ID;

function renderText(value) {
  return [{ type: TEXT_BLOCK, text: JSON.stringify(value, null, 2) }];
}

function approvalArg(value, fallback) {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim().slice(0, 500)
    : fallback;
}

const DOMAIN_SUMMARY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "label",
    "description",
    "tools",
    "autoMemory",
    "archived",
  ],
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    description: { type: "string" },
    tools: {
      type: "object",
      additionalProperties: false,
      required: ["allow", "deny"],
      properties: {
        allow: { type: "array", items: { type: "string" } },
        deny: { type: "array", items: { type: "string" } },
      },
    },
    autoMemory: { type: "boolean" },
    archived: { type: "boolean" },
  },
};

function domainSummary(domain) {
  return {
    id: domain.id,
    label: domain.label,
    description: domain.description,
    tools: { allow: [...domain.tools.allow], deny: [...domain.tools.deny] },
    autoMemory: domain.autoMemory,
    archived: domain.archived,
  };
}

/**
 * Derive the calling session and its trusted domain from `exec.agent`. A missing session, a
 * missing/quarantined binding or an unconfigured domain fails closed.
 */
function requireActor(exec, domainRuntime) {
  const agent = exec && exec.agent;
  const session = agent && agent.session;
  if (!session) {
    throw new Error("Identity domain tools require an active session (exec.agent.session).");
  }
  const sessionId = sessionIdOf(session);
  if (sessionId === "") {
    throw new Error("Identity domain tools require a session with an id.");
  }
  let binding;
  try {
    binding = domainRuntime.ensureBinding(session);
  } catch {
    throw new Error("Session identity domain is unavailable; this tool call is blocked.");
  }
  if (!binding || binding.domainId === QUARANTINE_DOMAIN_ID) {
    throw new Error(
      "Session has no trusted identity domain; identity domain tools are blocked until the owner resolves it.",
    );
  }
  const domain = domainRuntime.getDomain(binding.domainId);
  if (!domain) {
    throw new Error("Session identity domain is not configured; this tool call is blocked.");
  }
  return { agent, session, sessionId, binding, domain };
}

function toolFailure(error) {
  if (error instanceof Error) return error;
  return new Error(String(error));
}

function domainListTool(domainRuntime) {
  return {
    name: "domain_list",
    description:
      "List the owner-configured identity domains and their read-only policy summaries, and report the current session's domain. This is read-only and needs no approval. Domains are owner configuration: this tool cannot create, edit, archive, or bind them, and a session's domain cannot be changed here.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: [
          "currentDomainId",
          "defaultDomainId",
          "supportsSessionDomainInheritance",
          "domains",
        ],
        properties: {
          currentDomainId: { type: "string" },
          defaultDomainId: { type: "string" },
          supportsSessionDomainInheritance: { type: "boolean" },
          domains: { type: "array", items: DOMAIN_SUMMARY_SCHEMA },
        },
      },
      render: (_args, value) => renderText(value),
    },
    async execute(_args, exec) {
      exec?.signal?.throwIfAborted?.();
      const actor = requireActor(exec, domainRuntime);
      return {
        currentDomainId: actor.binding.domainId,
        defaultDomainId: domainRuntime.defaultDomainId,
        supportsSessionDomainInheritance:
          domainRuntime.service.supportsSessionDomainInheritance === true,
        domains: domainRuntime.config.domains.map(domainSummary),
      };
    },
  };
}

function domainSessionCreateTool(domainRuntime, operations, sessionWorkspaceId) {
  return {
    name: "domain_session_create",
    description:
      "Create a NEW session pre-bound to an owner-configured identity domain and a big workspace, using the same creation logic as the owner route (domain/workspace validation, workspace cloud-root enforcement, dual pre-binding and workspace defaults). The owner must approve this call in the approval box; without an answerer it fails closed. This never switches the current session's domain or workspace. Pass workspaceId to choose a different big workspace; by default the new session inherits the calling session's big workspace. Pass cwd when the chosen workspace restricts its cloudRoots.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["domainId"],
      properties: {
        domainId: {
          type: "string",
          description: "Owner-configured domain id to bind the new session to.",
        },
        workspaceId: {
          type: "string",
          description:
            "Optional big-workspace id for the new session. Defaults to the calling session's bound big workspace.",
        },
        cwd: {
          type: "string",
          description:
            "Absolute working directory for the new session. Must be inside the chosen big workspace's cloudRoots.",
        },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId", "domainId", "workspaceId", "mode"],
        properties: {
          sessionId: { type: "string" },
          domainId: { type: "string" },
          workspaceId: { type: "string" },
          mode: { type: "string" },
        },
      },
      render: (_args, value) => renderText(value),
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted?.();
      const actor = requireActor(exec, domainRuntime);
      const domainId =
        typeof args?.domainId === "string" && args.domainId.trim() !== ""
          ? args.domainId.trim()
          : "";
      if (domainId === "") {
        throw new Error("domain_session_create requires a non-empty domainId.");
      }
      const input = { domainId };
      if (args?.workspaceId !== undefined) {
        const requestedWorkspaceId =
          typeof args.workspaceId === "string" ? args.workspaceId.trim() : "";
        if (requestedWorkspaceId === "") {
          throw new Error("domain_session_create workspaceId must be a non-empty string.");
        }
        input.workspaceId = requestedWorkspaceId;
      } else {
        const inherited = typeof sessionWorkspaceId === "function"
          ? sessionWorkspaceId(actor.sessionId)
          : null;
        if (
          typeof inherited !== "string"
          || inherited.trim() === ""
          || inherited === RESERVED_QUARANTINE_WORKSPACE_ID
        ) {
          throw new Error(
            "The calling session has no trusted big-workspace binding; pass workspaceId explicitly.",
          );
        }
        input.workspaceId = inherited;
      }
      if (args?.cwd !== undefined) input.cwd = args.cwd;
      let result;
      try {
        result = await operations.createSession(input, {
          actor: "owner",
          actorSessionId: actor.sessionId,
          via: "tool",
        });
      } catch (error) {
        throw toolFailure(error);
      }
      // The new id is always different from the caller's; the caller's own bindings are never
      // written. Return only the new session's domain, workspace and mode.
      return {
        sessionId: result.sessionId,
        domainId: result.domainId,
        workspaceId: result.workspaceId,
        mode: result.mode,
      };
    },
  };
}

function domainResolveTool(domainRuntime, operations) {
  return {
    name: "domain_resolve",
    description:
      "Resolve ONE quarantined session to an owner-configured real domain, using the same single-transition logic as the owner route. The owner must approve this call in the approval box; without an answerer it fails closed. This never resolves or switches the current session's own domain; pass another quarantined sessionId.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["sessionId", "domainId"],
      properties: {
        sessionId: {
          type: "string",
          description: "The quarantined session to resolve. Must not be the current session.",
        },
        domainId: {
          type: "string",
          description: "Owner-configured real domain to bind the quarantined session to.",
        },
        reason: {
          type: "string",
          description: "Optional owner-facing reason recorded in the audit log.",
        },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["sessionId", "domainId", "source"],
        properties: {
          sessionId: { type: "string" },
          domainId: { type: "string" },
          source: { type: "string" },
        },
      },
      render: (_args, value) => renderText(value),
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted?.();
      const actor = requireActor(exec, domainRuntime);
      const sessionId =
        typeof args?.sessionId === "string" && args.sessionId.trim() !== ""
          ? args.sessionId.trim()
          : "";
      const domainId =
        typeof args?.domainId === "string" && args.domainId.trim() !== ""
          ? args.domainId.trim()
          : "";
      if (sessionId === "") {
        throw new Error("domain_resolve requires a non-empty sessionId.");
      }
      if (domainId === "") {
        throw new Error("domain_resolve requires a non-empty domainId.");
      }
      if (sessionId === actor.sessionId) {
        throw new Error(
          "domain_resolve cannot change the current session's domain; resolve a different quarantined session.",
        );
      }
      const input = { sessionId, domainId };
      if (args?.reason !== undefined) input.reason = args.reason;
      let result;
      try {
        result = await operations.resolve(input, {
          actor: "owner",
          actorSessionId: actor.sessionId,
          via: "tool",
        });
      } catch (error) {
        throw toolFailure(error);
      }
      return {
        sessionId: result.sessionId,
        domainId: result.domainId,
        source: result.source,
      };
    },
  };
}

/** Build the three identity-domain tools for one plugin activation. */
export function createDomainModelTools({ domainRuntime, operations, sessionWorkspaceId }) {
  return [
    domainListTool(domainRuntime),
    domainSessionCreateTool(domainRuntime, operations, sessionWorkspaceId),
    domainResolveTool(domainRuntime, operations),
  ];
}

/**
 * Owner approval for the two mutating domain tools. The DSH approval pipeline turns this
 * `ask` into the owner approval box. With no answerer (headless), the pipeline refuses the
 * call, so the tool body never runs. Read-only tools return undefined and proceed.
 */
export function domainToolApproval(exec) {
  const name = typeof exec?.name === "string" ? exec.name : "";
  const args =
    exec?.arguments !== null && typeof exec?.arguments === "object" ? exec.arguments : {};
  if (name === "domain_session_create") {
    const domainId = approvalArg(args.domainId, "(domain)");
    const cwdText = args.cwd === undefined ? "" : approvalArg(args.cwd, "(cwd)");
    const workspaceEn =
      args.workspaceId === undefined
        ? " in the inherited big workspace"
        : ` in big workspace ${approvalArg(args.workspaceId, "(workspace)")}`;
    const workspaceZh =
      args.workspaceId === undefined
        ? "（继承当前大工作区）"
        : `（大工作区 ${approvalArg(args.workspaceId, "(workspace)")}）`;
    return {
      kind: "ask",
      reason: `approve creating a new session in identity domain ${domainId}${workspaceEn}${cwdText === "" ? "" : ` in ${cwdText}`}`,
      displayReason: {
        en: `Create a new session in identity domain ${domainId}${workspaceEn}${cwdText === "" ? "" : ` in ${cwdText}`}? The current session's domain and big workspace will not change.`,
        zh: `在身份域 ${domainId}${workspaceZh}${cwdText === "" ? "" : `（目录 ${cwdText}）`}中新建会话吗？当前会话的域和大工作区不会改变。`,
      },
    };
  }
  if (name === "domain_resolve") {
    const sessionId = approvalArg(args.sessionId, "(session)");
    const domainId = approvalArg(args.domainId, "(domain)");
    return {
      kind: "ask",
      reason: `approve resolving quarantined session ${sessionId} to domain ${domainId}`,
      displayReason: {
        en: `Resolve quarantined session ${sessionId} to domain ${domainId}?`,
        zh: `把隔离会话 ${sessionId} 解析到域 ${domainId} 吗？`,
      },
    };
  }
  return undefined;
}
