/**
 * Owner-only identity-domain HTTP routes.
 *
 *   GET  /_astronexus/domains           list owner-configured domains (read-only policy summary)
 *   POST /_astronexus/domains/sessions  create one session pre-bound to a domain
 *   POST /_astronexus/domains/resolve   resolve one quarantined session (single transition)
 *
 * Every route requires the owner principal and is registered with the web server's required
 * auth, so a device bearer token cannot reach it. Session creation goes through DSH's own
 * `sessionController.create`; the generated session id is durably pre-bound to the domain before
 * the call, so `session/created` keeps the owner domain instead of applying the ordinary rules.
 * The returned session id is verified against the pre-bound id.
 * Mutations are audited in the shared `memory.db` append-only session_ops_audit table.
 */
import { randomUUID } from "node:crypto";

import { DomainBindingError } from "@astronexus/dsh-domain/identity/contracts.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";

import {
  HttpError,
  methodNotAllowed,
  optionalTextField,
  readJson,
  recordOf,
  sendJson,
  splitRoute,
  textField,
} from "./http.js";

export const DOMAIN_OWNER_PATH = "/_astronexus/domains";
const OWNER_ACTOR = "owner";
const DOMAIN_MUTATION_FIELDS = new Set(["id", "label", "description", "tools", "autoMemory", "archived"]);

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

function mapBindingError(error) {
  if (!(error instanceof DomainBindingError)) return undefined;
  if (error.code === "DOMAIN_BINDING_NOT_FOUND") {
    return new HttpError(404, error.message, error.code);
  }
  if (error.code === "DOMAIN_UNKNOWN") {
    return new HttpError(400, error.message, error.code);
  }
  return new HttpError(409, error.message, error.code);
}

function mapControllerError(error) {
  const code = error && typeof error.code === "string" ? error.code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "gateway/internal") return new HttpError(502, "session creation failed", code);
  if (code !== undefined) return new HttpError(400, message, code);
  return new HttpError(500, "session creation failed", "SESSION_CREATE_FAILED");
}

/**
 * Resolve one DSH Workspace reference to its canonical directory. The workspace registry is
 * the only trusted mapping; without it a workspace id is not safely resolvable.
 */
function resolveDshWorkspacePath(ctx, workspaceId) {
  const registry = readService(ctx, "workspaceRegistry");
  if (!registry || typeof registry.get !== "function") {
    return { ok: false, status: 503, reason: "workspaceRegistry is unavailable" };
  }
  let workspace;
  try {
    workspace = registry.get(workspaceId);
  } catch {
    return { ok: false, status: 503, reason: "workspaceRegistry failed to resolve the workspace" };
  }
  if (!workspace || typeof workspace.path !== "string" || workspace.path === "") {
    return { ok: false, status: 409, reason: `workspace "${workspaceId}" was not found` };
  }
  return { ok: true, path: workspace.path };
}

/**
 * @param {object} options
 * @returns {{ handler: (req: any, res: any, peer: any) => Promise<void>, close: () => void }}
 */
export function createDomainOwnerHandler({
  ctx,
  domainRuntime,
  clock = () => Date.now(),
  dbPath,
  maxBodyBytes,
  log = () => {},
}) {
  let auditStore;
  const audit = () => {
    if (auditStore === undefined) {
      auditStore = new SqliteSessionOpsAuditStore(dbPath, { now: clock });
    }
    return auditStore;
  };
  const recordAuditRaw = (entry) => {
    try {
      audit().record(entry);
    } catch (error) {
      log(`audit write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /**
   * Attach tool-route provenance without changing the owner HTTP audit shape. The actor is
   * still `owner` because the DSH approval box is the owner's decision; the approving
   * conversation session is recorded alongside it for tool calls.
   */
  const auditMeta = (entry, meta) => {
    const extra = {};
    if (meta && typeof meta.via === "string" && meta.via !== "") extra.via = meta.via;
    if (meta && typeof meta.actorSessionId === "string" && meta.actorSessionId !== "") {
      extra.actorSessionId = meta.actorSessionId;
    }
    return {
      ...entry,
      actor: meta && typeof meta.actor === "string" && meta.actor !== "" ? meta.actor : entry.actor,
      ...(Object.keys(extra).length === 0
        ? {}
        : { detail: { ...(entry.detail ?? {}), ...extra } }),
    };
  };

  function listRoute() {
    return {
      ok: true,
      defaultDomainId: domainRuntime.defaultDomainId,
      supportsSessionDomainInheritance: domainRuntime.service.supportsSessionDomainInheritance,
      domains: domainRuntime.config.domains,
    };
  }

  function rejectUnknownDomainFields(input) {
    for (const key of Object.keys(input)) {
      if (!DOMAIN_MUTATION_FIELDS.has(key)) {
        throw new HttpError(400, `unexpected field: ${key}`, "DOMAIN_INVALID");
      }
    }
  }

  function mapDomainMutationError(error) {
    if (error instanceof HttpError) return error;
    if (error instanceof DomainBindingError) {
      return mapBindingError(error) ?? new HttpError(409, error.message, error.code);
    }
    return new HttpError(
      400,
      error instanceof Error ? error.message : String(error),
      "DOMAIN_INVALID",
    );
  }

  async function createDomainRoute(input, res, meta = {}) {
    const recordAudit = (entry) => recordAuditRaw(auditMeta(entry, meta));
    let value;
    try {
      value = recordOf(input);
      rejectUnknownDomainFields(value);
      const domain = domainRuntime.createDomain(value);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.create",
        outcome: "ok",
        detail: { domainId: domain.id },
      });
      const payload = { ok: true, domain };
      if (res !== undefined) sendJson(res, 200, payload);
      return payload;
    } catch (error) {
      const mapped = mapDomainMutationError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.create",
        outcome: "error",
        reason: mapped.message,
        ...(value && typeof value.id === "string" ? { detail: { domainId: value.id } } : {}),
      });
      throw mapped;
    }
  }

  async function updateDomainRoute(input, res, meta = {}) {
    const recordAudit = (entry) => recordAuditRaw(auditMeta(entry, meta));
    let value;
    try {
      value = recordOf(input);
      rejectUnknownDomainFields(value);
      const domain = domainRuntime.updateDomain(value);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.update",
        outcome: "ok",
        detail: { domainId: domain.id },
      });
      const payload = { ok: true, domain };
      if (res !== undefined) sendJson(res, 200, payload);
      return payload;
    } catch (error) {
      const mapped = mapDomainMutationError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.update",
        outcome: "error",
        reason: mapped.message,
        ...(value && typeof value.id === "string" ? { detail: { domainId: value.id } } : {}),
      });
      throw mapped;
    }
  }

  async function archiveDomainRoute(input, res, meta = {}) {
    const recordAudit = (entry) => recordAuditRaw(auditMeta(entry, meta));
    let value;
    try {
      value = recordOf(input);
      rejectUnknownDomainFields(value);
      const id = textField(value, "id");
      if (typeof value.archived !== "boolean") {
        throw new HttpError(400, "archived must be a boolean", "DOMAIN_INVALID");
      }
      const domain = domainRuntime.archiveDomain(id, value.archived);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.archive",
        outcome: "ok",
        detail: { domainId: domain.id, archived: domain.archived },
      });
      const payload = { ok: true, domain };
      if (res !== undefined) sendJson(res, 200, payload);
      return payload;
    } catch (error) {
      const mapped = mapDomainMutationError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.archive",
        outcome: "error",
        reason: mapped.message,
        ...(value && typeof value.id === "string" ? { detail: { domainId: value.id } } : {}),
      });
      throw mapped;
    }
  }

  function requireBigWorkspaceService() {
    const service = readService(ctx, "astronexusWorkspaces");
    if (
      !service
      || typeof service.workspaceDefinition !== "function"
      || typeof service.ownerBindSession !== "function"
      || typeof service.defaultWorkspaceId !== "function"
      || typeof service.sessionWorkspace !== "function"
      || typeof service.validateSessionCwd !== "function"
    ) {
      throw new HttpError(503, "big workspace service is unavailable", "WORKSPACE_UNAVAILABLE");
    }
    return service;
  }

  function mapWorkspaceError(error) {
    if (error instanceof HttpError) return error;
    const code = error && typeof error.code === "string"
      ? error.code
      : "WORKSPACE_OPERATION_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    if (code === "WORKSPACE_UNKNOWN") return new HttpError(400, message, code);
    if (code === "WORKSPACE_UNAVAILABLE") return new HttpError(503, message, code);
    return new HttpError(409, message, code);
  }

  /**
   * Resolve the request's big workspace or the configured default. A missing default, unknown
   * id or archived definition is a hard failure; a session never silently lands elsewhere.
   */
  function resolveBigWorkspace(service, requestedWorkspaceId) {
    let workspaceId;
    try {
      workspaceId = typeof requestedWorkspaceId === "string" && requestedWorkspaceId.trim() !== ""
        ? requestedWorkspaceId.trim()
        : service.defaultWorkspaceId();
    } catch (error) {
      throw mapWorkspaceError(error);
    }
    if (typeof workspaceId !== "string" || workspaceId.trim() === "") {
      throw new HttpError(409, "no default big workspace is available", "WORKSPACE_DEFAULT_UNAVAILABLE");
    }
    workspaceId = workspaceId.trim();
    let workspace;
    try {
      workspace = service.workspaceDefinition(workspaceId);
    } catch (error) {
      throw mapWorkspaceError(error);
    }
    if (!workspace) {
      throw new HttpError(400, `unknown big workspace: ${workspaceId}`, "WORKSPACE_UNKNOWN");
    }
    if (workspace.archived === true) {
      throw new HttpError(409, `big workspace is archived: ${workspaceId}`, "WORKSPACE_ARCHIVED");
    }
    return { workspaceId, workspace };
  }

  function preflightWorkspaceDefaults(workspace) {
    if (workspace.permissionPreset !== null && workspace.permissionPreset !== undefined) {
      const permissionPresets = readService(ctx, "permissionPresets");
      if (!permissionPresets || typeof permissionPresets.set !== "function") {
        throw new HttpError(
          503,
          "the workspace permission preset cannot be applied: permissionPresets is unavailable",
          "WORKSPACE_DEFAULTS_UNAVAILABLE",
        );
      }
      const names = permissionPresets.names;
      if (Array.isArray(names) && !names.includes(workspace.permissionPreset)) {
        throw new HttpError(
          400,
          `workspace permissionPreset is not configured: ${workspace.permissionPreset}`,
          "WORKSPACE_PERMISSION_PRESET_UNKNOWN",
        );
      }
    }
    if (workspace.approvalPolicy !== null && workspace.approvalPolicy !== undefined) {
      const approval = readService(ctx, "approval");
      if (!approval || typeof approval.setPolicy !== "function") {
        throw new HttpError(
          503,
          "the workspace approval policy cannot be applied: approval is unavailable",
          "WORKSPACE_DEFAULTS_UNAVAILABLE",
        );
      }
    }
  }

  async function applyWorkspaceDefaults(workspace, sessionId) {
    const agent = readService(ctx, "agents")?.get?.(sessionId);
    if (workspace.permissionPreset !== null && workspace.permissionPreset !== undefined) {
      // The DSH Remote `permissionPresets/set` entry point is locked to product control
      // (core/patches/0010); owner-created sessions apply the workspace policy through the
      // service's internal setter, the same product-controlled path used everywhere else.
      if (!agent) {
        throw new Error("the created session has no live agent for its permission preset");
      }
      readService(ctx, "permissionPresets").set(agent.session, workspace.permissionPreset);
    }
    if (workspace.approvalPolicy !== null && workspace.approvalPolicy !== undefined) {
      if (!agent) {
        throw new Error("the created session has no live agent for its approval policy");
      }
      readService(ctx, "approval").setPolicy(agent, workspace.approvalPolicy);
    }
    return agent;
  }

  function validateWorkspaceCwd(service, workspaceId, target) {
    if (typeof service.validateSessionCwd !== "function") {
      throw new HttpError(
        503,
        "the workspace cwd policy is unavailable",
        "WORKSPACE_POLICY_UNAVAILABLE",
      );
    }
    let checked;
    try {
      checked = service.validateSessionCwd(workspaceId, target);
    } catch (error) {
      throw mapWorkspaceError(error);
    }
    if (!checked || checked.ok !== true) {
      throw new HttpError(
        403,
        checked && typeof checked.reason === "string"
          ? checked.reason
          : "session directory is outside the big workspace cloudRoots",
        checked && typeof checked.code === "string" ? checked.code : "WORKSPACE_CWD_DENIED",
      );
    }
  }

  async function createSessionRoute(input, res, meta = {}) {
    const recordAudit = (entry) => recordAuditRaw(auditMeta(entry, meta));
    const domainId = textField(input, "domainId");
    const reason = optionalTextField(input, "reason");
    const cwd = optionalTextField(input, "cwd");
    const requestedWorkspaceId = optionalTextField(input, "workspaceId");
    const dshWorkspaceId = optionalTextField(input, "dshWorkspaceId");
    if (cwd !== undefined && dshWorkspaceId !== undefined) {
      throw new HttpError(
        400,
        "provide either cwd or dshWorkspaceId, not both",
        "INVALID_BODY",
      );
    }
    const domain = domainRuntime.getDomain(domainId);
    if (domain === undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "denied",
        reason: reason ?? `unknown domain: ${domainId}`,
        detail: { domainId },
      });
      throw new HttpError(400, `unknown domain: ${domainId}`, "DOMAIN_UNKNOWN");
    }
    if (domain.archived) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "denied",
        reason: reason ?? "domain is archived",
        detail: { domainId },
      });
      throw new HttpError(409, `domain is archived: ${domainId}`, "DOMAIN_ARCHIVED");
    }
    if (input.agentPreset !== undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "denied",
        reason: reason ?? "agentPreset is no longer accepted by identity-domain session creation",
        detail: { domainId },
      });
      throw new HttpError(
        400,
        "agentPreset is no longer accepted by identity-domain session creation; DSH agent presets are product defaults",
        "INVALID_BODY",
      );
    }

    let workspaceService;
    let workspaceId;
    let workspace;
    try {
      workspaceService = requireBigWorkspaceService();
      const selected = resolveBigWorkspace(workspaceService, requestedWorkspaceId);
      workspaceId = selected.workspaceId;
      workspace = selected.workspace;
      preflightWorkspaceDefaults(workspace);
    } catch (error) {
      const mapped = mapWorkspaceError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? mapped.message,
        detail: {
          domainId,
          ...(requestedWorkspaceId === undefined ? {} : { workspaceId: requestedWorkspaceId }),
        },
      });
      throw mapped;
    }

    const controller = readService(ctx, "sessionController");
    if (!controller || typeof controller.create !== "function") {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: "session controller unavailable",
        detail: { domainId },
      });
      throw new HttpError(503, "session creation service is unavailable", "DOMAIN_OPS_UNAVAILABLE");
    }

    // Pre-validate the explicit target when one was supplied. Sessions created without a target
    // are still checked by the workspace's session/created listener after DSH picks its cwd.
    if (cwd !== undefined || dshWorkspaceId !== undefined) {
      try {
        let target = cwd;
        if (dshWorkspaceId !== undefined) {
          const resolved = resolveDshWorkspacePath(ctx, dshWorkspaceId);
          if (!resolved.ok) {
            throw new HttpError(
              resolved.status === 503 ? 503 : 400,
              `DSH workspace "${dshWorkspaceId}" cannot be resolved: ${resolved.reason}`,
              "DSH_WORKSPACE_UNRESOLVED",
            );
          }
          target = resolved.path;
        }
        validateWorkspaceCwd(workspaceService, workspaceId, target);
      } catch (error) {
        const mapped = mapWorkspaceError(error);
        recordAudit({
          actor: OWNER_ACTOR,
          action: "domain.session.create",
          outcome: "denied",
          reason: reason ?? mapped.message,
          detail: {
            domainId,
            workspaceId,
            code: mapped.code,
            ...(cwd === undefined ? {} : { cwd }),
            ...(dshWorkspaceId === undefined ? {} : { dshWorkspaceId }),
          },
        });
        throw mapped;
      }
    }

    const sessionId = `session-${randomUUID()}`;
    // Pre-bind the generated id before DSH creates the session. `session/created` therefore
    // sees a real owner binding and never falls through to the ordinary default/quarantine
    // rules. The id is a fresh UUID, so a pre-existing binding is an unexpected conflict.
    // The store is insert-only: if DSH later fails or returns another id, this row remains
    // for an id that was never attached to a session (it cannot admit a session).
    try {
      domainRuntime.bindOwnerSession(sessionId, domainId);
    } catch (error) {
      const mapped = mapBindingError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? (mapped ? mapped.message : "domain pre-binding failed"),
        detail: { domainId, sessionId },
      });
      throw mapped ?? new HttpError(500, "domain pre-binding failed", "DOMAIN_BINDING_FAILED");
    }
    // Pre-bind the workspace before creation as well. The UUID is fresh, so a conflict can
    // only mean another actor incorrectly reused it; no session is created in that case.
    try {
      workspaceService.ownerBindSession(sessionId, workspaceId);
    } catch (error) {
      const mapped = mapWorkspaceError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? mapped.message,
        detail: { domainId, workspaceId, sessionId },
      });
      throw mapped;
    }
    let created;
    try {
      const request = { sessionId };
      if (dshWorkspaceId !== undefined) request.workspaceId = dshWorkspaceId;
      else if (cwd !== undefined) request.cwd = cwd;
      created = await controller.create(request);
    } catch (error) {
      const mapped = mapControllerError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? mapped.message,
        detail: { domainId, preBoundSessionId: sessionId },
      });
      throw mapped;
    }

    const returnedId = created && typeof created.sessionId === "string" ? created.sessionId : "";
    if (returnedId !== sessionId) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? "session controller returned a different session id",
        detail: {
          domainId,
          requestedSessionId: sessionId,
          returnedSessionId: returnedId || null,
          preBoundSessionId: sessionId,
        },
      });
      throw new HttpError(
        409,
        "session controller returned a different session id",
        "SESSION_ID_MISMATCH",
      );
    }

    // Minimal hosts may not dispatch `session/created`; bind the verified id explicitly.
    let binding = domainRuntime.getSession(sessionId);
    if (binding === undefined) {
      try {
        binding = domainRuntime.bindOwnerSession(sessionId, domainId);
      } catch (error) {
        const mapped = mapBindingError(error);
        recordAudit({
          actor: OWNER_ACTOR,
          action: "domain.session.create",
          outcome: "error",
          reason: reason ?? (mapped ? mapped.message : "domain binding failed"),
          detail: { domainId, sessionId },
        });
        throw mapped ?? new HttpError(500, "domain binding failed", "DOMAIN_BINDING_FAILED");
      }
    }
    if (binding.domainId !== domainId) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "conflict",
        reason: reason ?? "created session was bound to another domain",
        detail: { domainId, sessionId, actualDomainId: binding.domainId },
      });
      throw new HttpError(
        409,
        "created session was bound to another domain",
        "DOMAIN_BINDING_CONFLICT",
      );
    }

    // Verify the workspace binding DSH actually sees. A missing or changed binding is a
    // conflict; never silently bind the session to another workspace.
    let workspaceBinding;
    try {
      workspaceBinding = workspaceService.sessionWorkspace(sessionId);
    } catch (error) {
      const mapped = mapWorkspaceError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? mapped.message,
        detail: { domainId, workspaceId, sessionId },
      });
      throw mapped;
    }
    if (!workspaceBinding || workspaceBinding.workspaceId !== workspaceId) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "conflict",
        reason: reason ?? "created session was bound to another workspace",
        detail: {
          domainId,
          workspaceId,
          sessionId,
          actualWorkspaceId: workspaceBinding ? workspaceBinding.workspaceId : null,
        },
      });
      throw new HttpError(
        409,
        "created session was bound to another big workspace",
        "WORKSPACE_BINDING_CONFLICT",
      );
    }

    // Defense in depth: DSH records the canonical cwd on the session header. Verify it when
    // the created agent is readable, so a late directory choice cannot slip outside the
    // workspace cloudRoots between the pre-check and creation.
    const agent = readService(ctx, "agents")?.get?.(sessionId);
    if (agent) {
      try {
        validateWorkspaceCwd(workspaceService, workspaceId, agent.session?.header?.cwd);
      } catch (error) {
        const mapped = error instanceof HttpError ? error : mapWorkspaceError(error);
        recordAudit({
          actor: OWNER_ACTOR,
          action: "domain.session.create",
          outcome: "error",
          reason: reason ?? mapped.message,
          detail: {
            domainId,
            workspaceId,
            sessionId,
            cwd: typeof agent.session?.header?.cwd === "string" ? agent.session.header.cwd : null,
          },
        });
        throw new HttpError(
          409,
          "created session directory is outside the big workspace cloudRoots",
          "WORKSPACE_CWD_MISMATCH",
        );
      }
    }

    try {
      await applyWorkspaceDefaults(workspace, sessionId);
    } catch (error) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: reason ?? (error instanceof Error ? error.message : String(error)),
        detail: { domainId, sessionId },
      });
      throw new HttpError(
        500,
        "session was created and bound, but its workspace defaults could not be applied",
        "WORKSPACE_DEFAULTS_FAILED",
      );
    }

    recordAudit({
      actor: OWNER_ACTOR,
      action: "domain.session.create",
      outcome: "ok",
      sessionId,
      ...(reason === undefined ? {} : { reason }),
      detail: {
        domainId,
        workspaceId,
      },
    });
    const payload = {
      ok: true,
      sessionId,
      domainId,
      workspaceId,
      mode: "build",
    };
    if (res !== undefined) sendJson(res, 200, payload);
    return payload;
  }

  async function resolveRoute(input, res, meta = {}) {
    const recordAudit = (entry) => recordAuditRaw(auditMeta(entry, meta));
    const sessionId = textField(input, "sessionId");
    const domainId = textField(input, "domainId");
    const reason = optionalTextField(input, "reason");
    const domain = domainRuntime.getDomain(domainId);
    if (domain === undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.resolve",
        sessionId,
        outcome: "denied",
        reason: reason ?? `unknown domain: ${domainId}`,
        detail: { domainId },
      });
      throw new HttpError(400, `unknown domain: ${domainId}`, "DOMAIN_UNKNOWN");
    }
    if (domain.archived) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.resolve",
        sessionId,
        outcome: "denied",
        reason: reason ?? "domain is archived",
        detail: { domainId },
      });
      throw new HttpError(409, `domain is archived: ${domainId}`, "DOMAIN_ARCHIVED");
    }
    let binding;
    try {
      binding = domainRuntime.resolveQuarantine(sessionId, domainId);
    } catch (error) {
      const mapped = mapBindingError(error) ??
        new HttpError(500, "quarantine resolution failed", "DOMAIN_RESOLVE_FAILED");
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.resolve",
        sessionId,
        outcome: mapped.status === 409 ? "conflict" : "error",
        reason: reason ?? mapped.message,
        detail: { domainId },
      });
      throw mapped;
    }
    recordAudit({
      actor: OWNER_ACTOR,
      action: "domain.resolve",
      sessionId,
      outcome: "ok",
      ...(reason === undefined ? {} : { reason }),
      detail: { domainId, source: binding.source },
    });
    const payload = {
      ok: true,
      sessionId,
      domainId: binding.domainId,
      source: binding.source,
    };
    if (res !== undefined) sendJson(res, 200, payload);
    return payload;
  }

  return {
    async handler(req, res, peer) {
      try {
        if (peer?.principal?.kind !== "owner") {
          sendJson(res, 403, { ok: false, error: { message: "owner access required" } });
          return;
        }
        const route = splitRoute(req.url, DOMAIN_OWNER_PATH);
        if (route === undefined || route.tail.includes("/")) {
          sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
          return;
        }
        const method = String(req.method ?? "GET").toUpperCase();
        if (route.tail === "" || route.tail === "list") {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          sendJson(res, 200, listRoute());
          return;
        }
        if (route.tail === "create") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await createDomainRoute(recordOf(await readJson(req, maxBodyBytes)), res);
          return;
        }
        if (route.tail === "update") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await updateDomainRoute(recordOf(await readJson(req, maxBodyBytes)), res);
          return;
        }
        if (route.tail === "archive") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await archiveDomainRoute(recordOf(await readJson(req, maxBodyBytes)), res);
          return;
        }
        if (route.tail === "sessions") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await createSessionRoute(recordOf(await readJson(req, maxBodyBytes)), res);
          return;
        }
        if (route.tail === "resolve") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await resolveRoute(recordOf(await readJson(req, maxBodyBytes)), res);
          return;
        }
        sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, {
            ok: false,
            error: {
              message: error.message,
              ...(typeof error.code === "string" ? { code: error.code } : {}),
            },
          });
          return;
        }
        // Unexpected errors may contain store details; never echo them.
        log(`domain owner route failed: ${error instanceof Error ? error.message : String(error)}`);
        sendJson(res, 500, { ok: false, error: { message: "internal error" } });
      }
    },
    // Shared with the model tools so owner HTTP and owner-approved tool calls execute the
    // exact same validation, binding, workspace-default and audit logic.
    list() {
      return listRoute();
    },
    createDomain(input, meta) {
      return createDomainRoute(input, undefined, meta);
    },
    updateDomain(input, meta) {
      return updateDomainRoute(input, undefined, meta);
    },
    archiveDomain(input, meta) {
      return archiveDomainRoute(input, undefined, meta);
    },
    createSession(input, meta) {
      return createSessionRoute(input, undefined, meta);
    },
    resolve(input, meta) {
      return resolveRoute(input, undefined, meta);
    },
    close() {
      if (auditStore !== undefined) {
        try {
          const result = auditStore.close();
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // Disposal must not destabilize host shutdown.
        }
      }
    },
  };
}
