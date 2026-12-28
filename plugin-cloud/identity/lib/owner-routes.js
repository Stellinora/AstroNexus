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
import { realpath } from "node:fs/promises";
import { posix, win32 } from "node:path";

import { DomainBindingError } from "@astronexus/dsh-domain/identity/contracts.ts";
import {
  targetWithinWorkspaceRoots,
  workspacePathStyle,
  workspaceRootsUsable,
} from "@astronexus/dsh-domain/identity/workspace-roots.ts";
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
 * Resolve the existing prefix of a local path through realpath and re-attach a missing tail.
 * A symlinked ancestor therefore cannot make an apparently in-root cwd escape the root. A
 * path that cannot be inspected (permission error, unexpected failure) returns undefined so
 * the caller fails closed.
 */
async function canonicalizeLocalPath(value) {
  const style = workspacePathStyle(value);
  if (style === undefined) return undefined;
  const path = style === "win32" ? win32 : posix;
  let current = path.resolve(value);
  const tail = [];
  for (let depth = 0; depth < 4096; depth += 1) {
    try {
      const real = await realpath(current);
      return path.join(real, ...tail.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return undefined;
      const parent = path.dirname(current);
      if (parent === current) return path.normalize(value);
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return undefined;
}

async function canonicalizeLocalRoots(roots) {
  const canonical = [];
  for (const root of roots) {
    const resolved = await canonicalizeLocalPath(root);
    if (resolved === undefined) return undefined;
    canonical.push(resolved);
  }
  return canonical;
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
  modeService,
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
  const recordAudit = (entry) => {
    try {
      audit().record(entry);
    } catch (error) {
      log(`audit write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  function listRoute(res) {
    sendJson(res, 200, {
      ok: true,
      defaultDomainId: domainRuntime.defaultDomainId,
      supportsSessionDomainInheritance: domainRuntime.service.supportsSessionDomainInheritance,
      domains: domainRuntime.config.domains,
    });
  }

  function preflightDefaults(domain) {
    if (domain.permissionPreset !== null) {
      const permissionPresets = readService(ctx, "permissionPresets");
      if (!permissionPresets || typeof permissionPresets.setPreset !== "function") {
        throw new HttpError(
          503,
          "the domain permission preset cannot be applied: permissionPresets is unavailable",
          "DOMAIN_DEFAULTS_UNAVAILABLE",
        );
      }
      const names = permissionPresets.names;
      if (Array.isArray(names) && !names.includes(domain.permissionPreset)) {
        throw new HttpError(
          400,
          `domain permissionPreset is not configured: ${domain.permissionPreset}`,
          "DOMAIN_PERMISSION_PRESET_UNKNOWN",
        );
      }
    }
    if (domain.approvalPolicy !== null) {
      const approval = readService(ctx, "approval");
      if (!approval || typeof approval.setPolicy !== "function") {
        throw new HttpError(
          503,
          "the domain approval policy cannot be applied: approval is unavailable",
          "DOMAIN_DEFAULTS_UNAVAILABLE",
        );
      }
    }
    if (domain.defaultMode === "plan") {
      const commands = readService(ctx, "commands");
      if (!commands || typeof commands.execute !== "function") {
        throw new HttpError(
          503,
          "the domain default plan mode cannot be applied: commands is unavailable",
          "DOMAIN_DEFAULTS_UNAVAILABLE",
        );
      }
    }
  }

  async function applyDefaults(domain, sessionId) {
    const agent = readService(ctx, "agents")?.get?.(sessionId);
    if (domain.permissionPreset !== null) {
      readService(ctx, "permissionPresets").setPreset({
        sessionId,
        preset: domain.permissionPreset,
      });
    }
    if (domain.approvalPolicy !== null) {
      if (!agent) {
        throw new Error("the created session has no live agent for its approval policy");
      }
      readService(ctx, "approval").setPolicy(agent, domain.approvalPolicy);
    }
    if (domain.defaultMode !== "build") {
      if (!agent) {
        throw new Error("the created session has no live agent for its default mode");
      }
      await modeService.applyDefault(agent, domain.defaultMode);
    }
    return agent;
  }

  /**
   * Enforce a non-empty `workspaceRoots` policy for one owner-created session. The target is
   * either the explicit local `cwd` or the directory behind a DSH Workspace reference. If
   * neither is present, or the reference cannot be resolved, the request fails closed rather
   * than letting DSH pick its default directory outside the domain roots.
   */
  async function checkSessionWorkspaceRoot(domain, cwd, workspaceId) {
    const roots = domain.workspaceRoots;
    if (!workspaceRootsUsable(roots)) {
      return {
        ok: false,
        status: 403,
        code: "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE",
        message: `domain "${domain.id}" workspaceRoots must contain only absolute paths`,
      };
    }
    let target;
    if (cwd !== undefined) {
      target = cwd;
    } else if (workspaceId !== undefined) {
      const resolved = resolveDshWorkspacePath(ctx, workspaceId);
      if (!resolved.ok) {
        return {
          ok: false,
          status: resolved.status,
          code: "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE",
          message: `domain "${domain.id}" workspaceRoots cannot be enforced for workspace "${workspaceId}": ${resolved.reason}`,
        };
      }
      target = resolved.path;
    } else {
      return {
        ok: false,
        status: 400,
        code: "DOMAIN_WORKSPACE_ROOT_REQUIRED",
        message: `domain "${domain.id}" restricts workspaceRoots; provide cwd or workspaceId`,
      };
    }
    if (workspacePathStyle(target) === undefined) {
      return {
        ok: false,
        status: 403,
        code: "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE",
        message: `domain "${domain.id}" workspaceRoots require an absolute session directory`,
      };
    }
    const canonicalRoots = await canonicalizeLocalRoots(roots);
    const canonicalTarget = await canonicalizeLocalPath(target);
    if (canonicalRoots === undefined || canonicalTarget === undefined) {
      return {
        ok: false,
        status: 403,
        code: "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE",
        message: `domain "${domain.id}" workspaceRoots could not be resolved safely`,
      };
    }
    if (!targetWithinWorkspaceRoots(canonicalRoots, canonicalTarget)) {
      return {
        ok: false,
        status: 403,
        code: "DOMAIN_WORKSPACE_ROOT_DENIED",
        message: `session directory "${target}" is outside the workspaceRoots of domain "${domain.id}"`,
      };
    }
    return { ok: true, roots: canonicalRoots };
  }

  async function createSessionRoute(req, res) {
    const input = recordOf(await readJson(req, maxBodyBytes));
    const domainId = textField(input, "domainId");
    const reason = optionalTextField(input, "reason");
    const cwd = optionalTextField(input, "cwd");
    const workspaceId = optionalTextField(input, "workspaceId");
    if (cwd !== undefined && workspaceId !== undefined) {
      throw new HttpError(
        400,
        "provide either cwd or workspaceId, not both",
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
    try {
      preflightDefaults(domain);
    } catch (error) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "domain.session.create",
        outcome: "error",
        reason: error instanceof Error ? error.message : String(error),
        detail: { domainId },
      });
      throw error;
    }

    let workspaceRoots;
    if (domain.workspaceRoots.length > 0) {
      const checked = await checkSessionWorkspaceRoot(domain, cwd, workspaceId);
      if (!checked.ok) {
        recordAudit({
          actor: OWNER_ACTOR,
          action: "domain.session.create",
          outcome: "denied",
          reason: reason ?? checked.message,
          detail: {
            domainId,
            code: checked.code,
            ...(cwd === undefined ? {} : { cwd }),
            ...(workspaceId === undefined ? {} : { workspaceId }),
          },
        });
        throw new HttpError(checked.status, checked.message, checked.code);
      }
      workspaceRoots = checked.roots;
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
    let created;
    try {
      const request = { sessionId };
      if (workspaceId !== undefined) request.workspaceId = workspaceId;
      else if (cwd !== undefined) request.cwd = cwd;
      if (domain.agentPreset !== null) request.agentPreset = domain.agentPreset;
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

    // Defense in depth: DSH records the canonical cwd on the session header. Verify it when
    // the created agent is readable, so a workspace directory that changed between the
    // pre-check and create cannot slip an in-root request outside the policy.
    if (workspaceRoots !== undefined) {
      const agent = readService(ctx, "agents")?.get?.(sessionId);
      if (agent) {
        const headerCwd = agent.session?.header?.cwd;
        const canonicalCreated = typeof headerCwd === "string"
          ? await canonicalizeLocalPath(headerCwd)
          : undefined;
        if (
          canonicalCreated === undefined
          || !targetWithinWorkspaceRoots(workspaceRoots, canonicalCreated)
        ) {
          recordAudit({
            actor: OWNER_ACTOR,
            action: "domain.session.create",
            outcome: "error",
            reason: reason ?? "created session directory is outside the domain workspaceRoots",
            detail: {
              domainId,
              sessionId,
              cwd: typeof headerCwd === "string" ? headerCwd : null,
            },
          });
          throw new HttpError(
            409,
            "created session directory is outside the domain workspaceRoots",
            "DOMAIN_WORKSPACE_ROOT_MISMATCH",
          );
        }
      }
    }

    try {
      await applyDefaults(domain, sessionId);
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
        "session was created and bound, but its domain defaults could not be applied",
        "DOMAIN_DEFAULTS_FAILED",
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
        agentPreset: created.agentPreset ?? null,
        defaultMode: domain.defaultMode,
      },
    });
    sendJson(res, 200, {
      ok: true,
      sessionId,
      domainId,
      agentPreset: created.agentPreset ?? null,
      mode: domain.defaultMode,
    });
  }

  async function resolveRoute(req, res) {
    const input = recordOf(await readJson(req, maxBodyBytes));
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
    sendJson(res, 200, {
      ok: true,
      sessionId,
      domainId: binding.domainId,
      source: binding.source,
    });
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
          listRoute(res);
          return;
        }
        if (route.tail === "sessions") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await createSessionRoute(req, res);
          return;
        }
        if (route.tail === "resolve") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await resolveRoute(req, res);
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
