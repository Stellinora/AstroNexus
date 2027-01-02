/**
 * Owner-only big-workspace HTTP routes.
 *
 *   GET  /_astronexus/workspaces                 list definitions and default
 *   POST /_astronexus/workspaces                 create a v2 workspace
 *   POST /_astronexus/workspaces/edit            edit metadata/policy
 *   POST /_astronexus/workspaces/roots           add one device root
 *   POST /_astronexus/workspaces/roots/remove    remove one device root
 *   POST /_astronexus/workspaces/archive         archive/unarchive
 *   POST /_astronexus/workspaces/resolve         resolve a quarantined binding
 *
 * The route is registered behind the web server's required auth and additionally
 * verifies the owner principal. Mutations are audited in the shared memory.db.
 */
import { WorkspaceError } from "@astronexus/dsh-domain/workspace/contracts.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";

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

export const WORKSPACE_OWNER_PATH = "/_astronexus/workspaces";
const OWNER_ACTOR = "owner";

function cloudRootBase(service) {
  try {
    const value = typeof service.defaultCloudRoot === "function" ? service.defaultCloudRoot() : "";
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

function validateManualCloudRoots(service, cloudRoots) {
  const baseRaw = cloudRootBase(service);
  if (baseRaw === "" || !isAbsolute(baseRaw)) {
    throw new HttpError(
      400,
      "the default cloud directory is unavailable",
      "WORKSPACE_CLOUD_ROOT_BASE_UNAVAILABLE",
    );
  }
  let base;
  try {
    base = realpathSync(baseRaw);
    if (!statSync(base).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new HttpError(
      400,
      "the default cloud directory is unavailable",
      "WORKSPACE_CLOUD_ROOT_BASE_UNAVAILABLE",
    );
  }
  for (const root of cloudRoots) {
    if (typeof root !== "string" || root.trim() === "" || !isAbsolute(root)) {
      throw new HttpError(
        400,
        "each cloud root must be an absolute directory path",
        "WORKSPACE_CLOUD_ROOT_INVALID",
      );
    }
    let resolved;
    let stats;
    try {
      resolved = realpathSync(root);
      stats = statSync(resolved);
    } catch {
      throw new HttpError(400, `cloud root does not exist: ${root}`, "WORKSPACE_CLOUD_ROOT_MISSING");
    }
    if (!stats.isDirectory()) {
      throw new HttpError(
        400,
        `cloud root is not a directory: ${root}`,
        "WORKSPACE_CLOUD_ROOT_NOT_DIRECTORY",
      );
    }
    const rel = relative(base, resolved);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new HttpError(
        400,
        `cloud root must be inside the default cloud directory: ${baseRaw}`,
        "WORKSPACE_CLOUD_ROOT_OUTSIDE",
      );
    }
  }
}

function mapError(error) {
  if (error instanceof HttpError) return error;
  if (error instanceof WorkspaceError) {
    switch (error.code) {
      case "WORKSPACE_UNKNOWN":
      case "WORKSPACE_BINDING_NOT_FOUND":
        return new HttpError(404, error.message, error.code);
      case "WORKSPACE_DEFAULT_UNAVAILABLE":
      case "WORKSPACE_ARCHIVED":
      case "WORKSPACE_BINDING_CONFLICT":
        return new HttpError(409, error.message, error.code);
      default:
        return new HttpError(400, error.message, error.code);
    }
  }
  return new HttpError(
    400,
    error instanceof Error ? error.message : String(error),
  );
}

export function createWorkspaceOwnerHandler({
  service,
  runtime,
  dbPath,
  clock = () => Date.now(),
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
      audit().record({ actor: OWNER_ACTOR, ...entry });
    } catch (error) {
      log(`workspace audit write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  async function mutated(action, sessionId, detail, operation) {
    try {
      const result = await operation();
      recordAudit({
        action,
        outcome: "ok",
        ...(sessionId === undefined ? {} : { sessionId }),
        detail,
      });
      return result;
    } catch (error) {
      const mapped = mapError(error);
      recordAudit({
        action,
        outcome: mapped.status === 409 ? "conflict" : "denied",
        ...(sessionId === undefined ? {} : { sessionId }),
        reason: mapped.message,
        detail,
      });
      throw mapped;
    }
  }

  function requireWorkspace(workspaceId) {
    const definition = service.workspaceDefinition(workspaceId);
    if (definition === undefined) {
      throw new HttpError(404, `workspace is not defined: ${workspaceId}`, "WORKSPACE_UNKNOWN");
    }
    if (definition.archived) {
      throw new HttpError(409, `workspace is archived: ${workspaceId}`, "WORKSPACE_ARCHIVED");
    }
    return definition;
  }

  function defaultStatus() {
    try {
      return { defaultWorkspaceId: service.defaultWorkspaceId(), defaultWorkspaceError: null };
    } catch (error) {
      const mapped = mapError(error);
      return {
        defaultWorkspaceId: null,
        defaultWorkspaceError: {
          code: mapped.code ?? "WORKSPACE_DEFAULT_UNAVAILABLE",
          message: mapped.message,
        },
      };
    }
  }

  async function list() {
    return {
      ok: true,
      ...defaultStatus(),
      supportsSessionWorkspaceInheritance: true,
      cloudRootBase: cloudRootBase(service),
      workspaces: service.ownerListWorkspaces(),
      legacyMappings: typeof runtime?.store?.legacyWorkspaces === "function"
        ? runtime.store.legacyWorkspaces()
        : [],
    };
  }

  async function create(input) {
    const cloudRootMode = input.cloudRootMode === undefined ? "manual" : input.cloudRootMode;
    if (cloudRootMode !== "auto" && cloudRootMode !== "manual") {
      throw new HttpError(400, "cloudRootMode must be auto or manual", "WORKSPACE_CLOUD_ROOT_MODE");
    }
    const cloudRoots = input.cloudRoots;
    if (
      cloudRootMode === "manual"
      && (!Array.isArray(cloudRoots) || cloudRoots.length === 0)
    ) {
      throw new HttpError(
        400,
        "cloudRoots must be a non-empty array for a v2 workspace",
        "WORKSPACE_CLOUD_ROOTS_REQUIRED",
      );
    }
    if (cloudRootMode === "manual") validateManualCloudRoots(service, cloudRoots);
    return mutated(
      "workspace.create",
      undefined,
      {
        name: typeof input.name === "string" ? input.name.trim() : null,
        cloudRoots: cloudRootMode === "auto" ? [] : cloudRoots,
        cloudRootMode,
      },
      () => service.ownerCreateWorkspace({
        ...input,
        version: 2,
        cloudRootMode,
        cloudRoots: cloudRootMode === "auto" ? [] : cloudRoots,
      }),
    );
  }

  function publicCreateResult(result) {
    if (
      result !== null
      && typeof result === "object"
      && result.definition !== null
      && typeof result.definition === "object"
    ) {
      return {
        ...result.definition,
        created: result.created === true,
        rootCount: Number.isInteger(result.rootCount) ? result.rootCount : result.definition.roots.length,
      };
    }
    return result;
  }

  async function edit(input) {
    const workspaceId = textField(input, "workspaceId");
    const patch = input.patch !== undefined ? recordOf(input.patch) : input;
    const { workspaceId: _ignored, ...fields } = patch;
    return mutated(
      "workspace.edit",
      undefined,
      { workspaceId, fields: Object.keys(fields) },
      () => service.ownerEditWorkspace(workspaceId, fields),
    );
  }

  async function addRoot(input) {
    const workspaceId = textField(input, "workspaceId");
    requireWorkspace(workspaceId);
    const { workspaceId: _ignored, ...root } = input;
    return mutated(
      "workspace.root.add",
      undefined,
      { workspaceId, device: root.device ?? null, path: root.path ?? null },
      () => service.ownerAddRoot({
        ...root,
        workspace: workspaceId,
      }),
    );
  }

  async function removeRoot(input) {
    const workspaceId = textField(input, "workspaceId");
    requireWorkspace(workspaceId);
    const name = optionalTextField(input, "name");
    const device = optionalTextField(input, "device");
    const path = optionalTextField(input, "path");
    if ((device === undefined) !== (path === undefined) || (name === undefined && device === undefined)) {
      throw new HttpError(400, "provide root name, or both device and path", "INVALID_BODY");
    }
    return mutated(
      "workspace.root.remove",
      undefined,
      { workspaceId, name: name ?? null, device: device ?? null, path: path ?? null },
      () => service.ownerRemoveRoot({
        workspace: workspaceId,
        ...(name === undefined ? {} : { name }),
        ...(device === undefined ? {} : { device }),
        ...(path === undefined ? {} : { path }),
      }),
    );
  }

  async function archive(input, forced) {
    const workspaceId = textField(input, "workspaceId");
    const archived = typeof forced === "boolean"
      ? forced
      : (input.archived === undefined ? true : input.archived);
    if (typeof archived !== "boolean") {
      throw new HttpError(400, "archived must be a boolean", "INVALID_BODY");
    }
    return mutated(
      "workspace.archive",
      undefined,
      { workspaceId, archived },
      () => service.ownerArchiveWorkspace(workspaceId, archived),
    );
  }

  async function resolve(input) {
    const sessionId = textField(input, "sessionId");
    const workspaceId = textField(input, "workspaceId");
    return mutated(
      "workspace.resolve",
      sessionId,
      { workspaceId },
      () => service.ownerResolveQuarantine(sessionId, workspaceId),
    );
  }

  async function definition(query) {
    const workspaceId = query.get("workspaceId") ?? query.get("workspace");
    if (typeof workspaceId !== "string" || workspaceId.trim() === "") {
      throw new HttpError(400, "workspaceId is required", "INVALID_BODY");
    }
    const found = service.workspaceDefinition(workspaceId.trim());
    if (found === undefined) {
      throw new HttpError(404, `workspace is not defined: ${workspaceId}`, "WORKSPACE_UNKNOWN");
    }
    return found;
  }

  return {
    async handler(req, res, peer) {
      try {
        if (peer?.principal?.kind !== "owner") {
          sendJson(res, 403, {
            ok: false,
            error: { message: "owner access required", code: "OWNER_REQUIRED" },
          });
          return;
        }
        const route = splitRoute(req.url, WORKSPACE_OWNER_PATH);
        if (route === undefined) {
          sendJson(res, 404, { ok: false, error: { message: "unknown route", code: "NOT_FOUND" } });
          return;
        }
        const method = String(req.method ?? "GET").toUpperCase();
        const tail = route.tail;
        if (tail === "create") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await create(input);
          sendJson(res, 200, { ok: true, workspace: publicCreateResult(result) });
          return;
        }
        if (tail === "" || tail === "list") {
          if (method === "GET") {
            sendJson(res, 200, await list());
            return;
          }
          if (tail === "" && method === "POST") {
            const input = recordOf(await readJson(req, maxBodyBytes));
            const result = await create(input);
            sendJson(res, 200, { ok: true, workspace: publicCreateResult(result) });
            return;
          }
          methodNotAllowed(res, tail === "" ? "GET, POST" : "GET");
          return;
        }
        if (tail === "definition") {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          sendJson(res, 200, { ok: true, workspace: await definition(route.query) });
          return;
        }
        if (tail === "edit" || tail === "update") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await edit(input);
          sendJson(res, 200, { ok: true, workspace: result });
          return;
        }
        if (tail === "roots") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await addRoot(input);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }
        if (tail === "roots/remove") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await removeRoot(input);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }
        if (tail === "archive" || tail === "unarchive") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await archive(input, tail === "unarchive" ? false : undefined);
          sendJson(res, 200, { ok: true, workspace: result });
          return;
        }
        if (tail === "resolve") {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          const input = recordOf(await readJson(req, maxBodyBytes));
          const result = await resolve(input);
          sendJson(res, 200, { ok: true, binding: result });
          return;
        }
        sendJson(res, 404, { ok: false, error: { message: "unknown route", code: "NOT_FOUND" } });
      } catch (error) {
        const mapped = mapError(error);
        if (mapped.status >= 500) {
          log(`workspace owner route failed: ${mapped.message}`);
        }
        sendJson(res, mapped.status, {
          ok: false,
          error: {
            message: mapped.message,
            ...(typeof mapped.code === "string" ? { code: mapped.code } : {}),
          },
        });
      }
    },
    list,
    create,
    edit,
    addRoot,
    removeRoot,
    archive,
    resolve,
    definition,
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
