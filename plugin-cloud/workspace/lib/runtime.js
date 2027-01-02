/**
 * Big-workspace runtime: definition files, immutable session/schedule bindings and
 * the stable service methods siblings read.
 *
 * Definitions remain `workspace.json` files under the trust root. v1 files stay
 * readable; new owner paths write v2 with explicit cloud roots and policy. Binding
 * rows live in the shared `memory.db` beside the identity-domain tables.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  RESERVED_QUARANTINE_WORKSPACE_ID,
  WORKSPACE_DEFAULT_ID_META_KEY,
  WORKSPACE_ENABLED_AT_META_KEY,
  WorkspaceError,
} from "@astronexus/dsh-domain/workspace/contracts.ts";
import {
  isValidWorkspaceId,
  normalizeWorkspaceDefinition,
  normalizeWorkspaceName,
  workspacePolicyOf,
} from "@astronexus/dsh-domain/workspace/config.ts";
import { SqliteWorkspaceStore } from "@astronexus/dsh-domain/workspace/sqlite-store.ts";
import {
  canonicalizeWorkspacePathSync,
  canonicalizeWorkspaceRootsSync,
  isAbsoluteWorkspacePath,
  targetWithinWorkspaceRoots,
} from "@astronexus/dsh-domain/identity/workspace-roots.ts";

const QUARANTINE = RESERVED_QUARANTINE_WORKSPACE_ID;
const POLICY_PATCH_FIELDS = [
  "cloudRoots",
  "tools",
  "permissionPreset",
  "approvalPolicy",
  "network",
  "keyIssue",
];

export function readService(ctx, name) {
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

export function sessionIdOf(session) {
  if (typeof session === "string") return session;
  if (session && typeof session.id === "string") return session.id;
  const header = session && session.header;
  return header && typeof header.id === "string" ? header.id : "";
}

function sessionCwdOf(session) {
  if (session && session.header && typeof session.header.cwd === "string") {
    return session.header.cwd;
  }
  if (session && typeof session.cwd === "string") return session.cwd;
  return undefined;
}

function isV2PolicyPatch(patch) {
  return POLICY_PATCH_FIELDS.some((field) => patch[field] !== undefined);
}

function targetFromRoot(definition, root) {
  return {
    workspaceId: definition.workspaceId,
    workspaceName: definition.name,
    device: root.device,
    path: root.path,
    role: root.role,
    mode: root.mode,
    ...(root.name === undefined ? {} : { name: root.name }),
  };
}

/**
 * Create the runtime.
 * @param {object} options
 * @param {any} options.ctx - Cordis context, used only for optional service lookups.
 * @param {{ storeRoot: string, tenant?: string, preset?: string, dbPath: string, defaultWorkspaceId?: string }} options.config
 * @param {() => number} [options.now]
 * @param {(message: string) => void} [options.log]
 */
export function createWorkspaceRuntime({ ctx, config, now = () => Date.now(), log = () => {} }) {
  if (!config || typeof config.storeRoot !== "string") {
    throw new Error("workspace config is required");
  }
  const root = resolve(config.storeRoot);
  mkdirSync(root, { recursive: true });
  const dbPath = config.dbPath;
  if (typeof dbPath !== "string" || dbPath === "") {
    throw new Error("workspace dbPath is required");
  }

  const readRawFile = (workspaceId) => {
    if (!isValidWorkspaceId(workspaceId) || workspaceId === QUARANTINE) return undefined;
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(root, workspaceId, "workspace.json"), "utf8"));
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") return undefined;
      throw new Error(
        `workspace "${workspaceId}" is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`workspace "${workspaceId}" definition must be an object`);
    }
    return raw;
  };

  const readAllRaw = () => {
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const found = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidWorkspaceId(entry.name) || entry.name === QUARANTINE) {
        continue;
      }
      try {
        const raw = readRawFile(entry.name);
        if (raw !== undefined) found.push(raw);
      } catch {
        // A broken definition must not hide healthy workspaces.
      }
    }
    return found;
  };

  const normalizeOrUndefined = (raw) => {
    try {
      return normalizeWorkspaceDefinition(raw);
    } catch (error) {
      log(`workspace definition skipped: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };

  const definitions = () => {
    const result = [];
    for (const raw of readAllRaw()) {
      const definition = normalizeOrUndefined(raw);
      if (definition !== undefined) result.push(definition);
    }
    return result;
  };

  const definitionExists = (workspaceId) => {
    if (!isValidWorkspaceId(workspaceId) || workspaceId === QUARANTINE) return false;
    try {
      const raw = readRawFile(workspaceId);
      return raw !== undefined && normalizeOrUndefined(raw) !== undefined;
    } catch {
      return false;
    }
  };

  const writeRaw = (raw) => {
    const definition = normalizeWorkspaceDefinition(raw);
    const next = {
      ...raw,
      version: definition.version,
      workspaceId: definition.workspaceId,
      updatedAt: new Date(now()).toISOString(),
    };
    const validated = normalizeWorkspaceDefinition(next);
    const dir = join(root, validated.workspaceId);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, "workspace.json");
    const temporary = join(dir, `.workspace.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(temporary, target);
    return validated;
  };

  const workspaceDefinition = (workspaceId) => {
    if (!isValidWorkspaceId(workspaceId) || workspaceId === QUARANTINE) return undefined;
    try {
      const raw = readRawFile(workspaceId);
      if (raw === undefined) return undefined;
      return normalizeOrUndefined(raw);
    } catch {
      return undefined;
    }
  };

  const store = new SqliteWorkspaceStore(dbPath, {
    now,
    isKnownWorkspace: definitionExists,
  });

  let enabledAt = Number(store.getMeta(WORKSPACE_ENABLED_AT_META_KEY));
  if (!Number.isFinite(enabledAt)) {
    const raw = store.getMeta(WORKSPACE_ENABLED_AT_META_KEY);
    if (raw !== undefined) {
      store.close();
      throw new Error("astronexus-workspace workspace_enabled_at is corrupt");
    }
    enabledAt = now();
    store.setMeta(WORKSPACE_ENABLED_AT_META_KEY, String(enabledAt));
  }

  const liveSession = (sessionId) => {
    const agents = readService(ctx, "agents");
    if (!agents || typeof agents.get !== "function") return undefined;
    const agent = agents.get(sessionId);
    if (agent && agent.session) return agent.session;
    return agent && (agent.header || agent.id) ? agent : undefined;
  };

  const domainService = () => readService(ctx, "astronexusDomains");

  const legacyWorkspaceForSession = (sessionId) => {
    const domains = domainService();
    if (!domains || typeof domains.sessionDomain !== "function") return undefined;
    try {
      const binding = domains.sessionDomain(sessionId);
      if (!binding || typeof binding.domainId !== "string" || binding.domainId === "quarantine") {
        return undefined;
      }
      return store.getLegacyWorkspace(binding.domainId);
    } catch {
      return undefined;
    }
  };

  const legacyWorkspaceForDefaultDomain = () => {
    const domains = domainService();
    if (!domains || typeof domains.defaultDomainId !== "string") return undefined;
    try {
      return store.getLegacyWorkspace(domains.defaultDomainId);
    } catch {
      return undefined;
    }
  };

  const resolveDefaultWorkspaceId = () => {
    if (typeof config.defaultWorkspaceId === "string" && config.defaultWorkspaceId !== "") {
      const configured = config.defaultWorkspaceId;
      if (!definitionExists(configured)) {
        throw new WorkspaceError(
          `default workspace is not defined: ${configured}`,
          "WORKSPACE_DEFAULT_UNAVAILABLE",
        );
      }
      return configured;
    }
    const storedDefault = store.getMeta(WORKSPACE_DEFAULT_ID_META_KEY);
    if (typeof storedDefault === "string" && storedDefault !== "") {
      if (!definitionExists(storedDefault)) {
        throw new WorkspaceError(
          `default workspace is not defined: ${storedDefault}`,
          "WORKSPACE_DEFAULT_UNAVAILABLE",
        );
      }
      return storedDefault;
    }
    const legacy = legacyWorkspaceForDefaultDomain();
    if (legacy !== undefined) {
      if (!definitionExists(legacy)) {
        throw new WorkspaceError(
          `legacy workspace is not defined: ${legacy}`,
          "WORKSPACE_DEFAULT_UNAVAILABLE",
        );
      }
      return legacy;
    }
    const all = definitions();
    if (all.length === 1) return all[0].workspaceId;
    throw new WorkspaceError(
      all.length === 0
        ? "no workspace is configured; create one before starting a session"
        : "defaultWorkspaceId is not configured and several workspaces exist",
      "WORKSPACE_DEFAULT_UNAVAILABLE",
    );
  };

  const defaultWorkspaceId = () => resolveDefaultWorkspaceId();

  const validateCwdForDefinition = (definition, cwd) => {
    if (definition.cloudRoots.length === 0) return { ok: true };
    if (typeof cwd !== "string" || cwd.trim() === "") {
      return {
        ok: false,
        code: "WORKSPACE_CWD_REQUIRED",
        reason: `workspace "${definition.name}" requires a session directory inside its cloud roots`,
      };
    }
    if (!isAbsoluteWorkspacePath(cwd)) {
      return {
        ok: false,
        code: "WORKSPACE_CWD_UNRESOLVABLE",
        reason: `session directory "${cwd}" is not an absolute path`,
      };
    }
    const canonicalRoots = canonicalizeWorkspaceRootsSync(definition.cloudRoots);
    const canonicalCwd = canonicalizeWorkspacePathSync(cwd);
    if (canonicalRoots === undefined || canonicalCwd === undefined) {
      return {
        ok: false,
        code: "WORKSPACE_CWD_UNRESOLVABLE",
        reason: "the session directory or its workspace cloud roots could not be resolved safely",
      };
    }
    if (!targetWithinWorkspaceRoots(canonicalRoots, canonicalCwd)) {
      return {
        ok: false,
        code: "WORKSPACE_CWD_OUTSIDE",
        reason: `session directory "${cwd}" is outside the cloud roots of workspace "${definition.name}"`,
      };
    }
    return { ok: true };
  };

  const validateSessionCwd = (workspaceId, cwd) => {
    const definition = workspaceDefinition(workspaceId);
    if (definition === undefined) {
      return {
        ok: false,
        code: "WORKSPACE_UNKNOWN",
        reason: `workspace is not defined: ${String(workspaceId)}`,
      };
    }
    return validateCwdForDefinition(definition, cwd);
  };

  const workspaceToolDecision = (workspaceId, toolName) => {
    const definition = workspaceDefinition(workspaceId);
    if (definition === undefined) {
      return {
        allowed: false,
        code: "WORKSPACE_UNKNOWN",
        reason: `workspace is not defined: ${String(workspaceId)}`,
      };
    }
    const name = typeof toolName === "string" ? toolName : "";
    if (definition.tools.deny.includes(name)) {
      return {
        allowed: false,
        code: "WORKSPACE_TOOL_DENIED",
        reason: `workspace "${definition.name}" does not allow tool "${name}"`,
      };
    }
    if (definition.tools.allow.length > 0 && !definition.tools.allow.includes(name)) {
      return {
        allowed: false,
        code: "WORKSPACE_TOOL_NOT_ALLOWED",
        reason: `workspace "${definition.name}" restricts tools to its allow list; tool "${name}" is not allowed`,
      };
    }
    return { allowed: true };
  };

  function quarantine(sessionId, parentSessionId, scheduleId) {
    return store.quarantineSession({
      sessionId,
      source: "quarantine",
      parentSessionId: parentSessionId ?? null,
      scheduleId: scheduleId ?? null,
    });
  }

  function bindOrdinary(session, sessionId) {
    const workspaceId = resolveDefaultWorkspaceId();
    const definition = workspaceDefinition(workspaceId);
    if (definition === undefined) {
      throw new WorkspaceError(
        `default workspace is not defined: ${workspaceId}`,
        "WORKSPACE_DEFAULT_UNAVAILABLE",
      );
    }
    if (definition.archived) {
      throw new WorkspaceError(
        `default workspace is archived: ${workspaceId}`,
        "WORKSPACE_ARCHIVED",
      );
    }
    const cwdCheck = validateCwdForDefinition(definition, sessionCwdOf(session));
    if (!cwdCheck.ok) {
      throw new WorkspaceError(
        cwdCheck.reason ?? "session directory is outside the workspace cloud roots",
        cwdCheck.code ?? "WORKSPACE_CWD_UNRESOLVABLE",
      );
    }
    return store.bindSession({ sessionId, workspaceId, source: "owner" });
  }

  function ensureBinding(session, visiting = new Set()) {
    const sessionId = sessionIdOf(session);
    if (sessionId === "") throw new Error("session id is required for a workspace binding");
    const existing = store.getSession(sessionId);
    if (existing !== undefined) return existing;
    const header = session && session.header && typeof session.header === "object"
      ? session.header
      : session;
    const createdAt = Number(header && header.createdAt);
    const legacy = Number.isFinite(createdAt) && createdAt < enabledAt;

    if (legacy) {
      // Legacy sessions are lazily assigned to the migration mapping/default workspace.
      // A missing mapping, missing definition, archived definition or out-of-root cwd is
      // quarantined rather than silently admitted to some other workspace.
      let workspaceId;
      try {
        workspaceId = legacyWorkspaceForSession(sessionId);
        if (workspaceId === undefined) workspaceId = resolveDefaultWorkspaceId();
      } catch {
        return quarantine(sessionId, null, null);
      }
      const definition = workspaceDefinition(workspaceId);
      if (definition === undefined || definition.archived) {
        return quarantine(sessionId, null, null);
      }
      if (!validateCwdForDefinition(definition, sessionCwdOf(session)).ok) {
        return quarantine(sessionId, null, null);
      }
      return store.bindSession({
        sessionId,
        workspaceId,
        source: "legacy",
      });
    }

    if (visiting.has(sessionId)) {
      throw new WorkspaceError(
        `session ${sessionId} has a cyclic parentSession chain`,
        "WORKSPACE_BINDING_CONFLICT",
      );
    }
    visiting.add(sessionId);
    const parentSessionId = header && typeof header.parentSession === "string" &&
        header.parentSession.trim() !== ""
      ? header.parentSession.trim()
      : null;
    const origin = header && typeof header.origin === "string" ? header.origin : undefined;
    const seeded = header && header.isSeeded === true;
    if (parentSessionId !== null) {
      let parent = store.getSession(parentSessionId);
      if (parent === undefined) {
        const liveParent = liveSession(parentSessionId);
        if (liveParent) {
          try {
            parent = ensureBinding(liveParent, visiting);
          } catch (error) {
            log(
              `parent workspace binding failed for ${parentSessionId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
      if (parent === undefined || parent.workspaceId === QUARANTINE) {
        return quarantine(sessionId, parentSessionId, null);
      }
      return store.bindSession({
        sessionId,
        workspaceId: parent.workspaceId,
        source: origin === "subagent" ? "subagent" : "fork",
        parentSessionId,
      });
    }
    if (seeded || origin !== undefined) {
      return quarantine(sessionId, null, null);
    }
    const binding = bindOrdinary(session, sessionId);
    return binding;
  }

  function sessionCreated(session) {
    const sessionId = sessionIdOf(session);
    if (sessionId === "") return;
    const binding = ensureBinding(session);
    if (binding === undefined || binding.workspaceId === QUARANTINE) return;
    const definition = workspaceDefinition(binding.workspaceId);
    if (definition === undefined) return;
    const cwdCheck = validateCwdForDefinition(definition, sessionCwdOf(session));
    if (!cwdCheck.ok) {
      throw new WorkspaceError(
        cwdCheck.reason ?? "session directory is outside the workspace cloud roots",
        cwdCheck.code ?? "WORKSPACE_CWD_UNRESOLVABLE",
      );
    }
  }

  function sessionWorkspace(sessionId) {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (id === "") return undefined;
    const existing = store.getSession(id);
    if (existing !== undefined) return existing;
    const live = liveSession(id);
    if (!live) return undefined;
    const header = live.header && typeof live.header === "object" ? live.header : live;
    const createdAt = Number(header && header.createdAt);
    if (Number.isFinite(createdAt) && createdAt < enabledAt) {
      try {
        return ensureBinding(live);
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  function requireActorWorkspace(actorSessionId) {
    if (typeof actorSessionId !== "string" || actorSessionId.trim() === "") {
      throw new WorkspaceError(
        "bindSchedule requires an actorSessionId or an explicit workspaceId",
        "WORKSPACE_BINDING_NOT_FOUND",
      );
    }
    const actorId = actorSessionId.trim();
    let binding = store.getSession(actorId);
    if (binding === undefined) {
      const live = liveSession(actorId);
      if (live) {
        try {
          binding = ensureBinding(live);
        } catch {
          binding = undefined;
        }
      }
    }
    if (binding === undefined) {
      throw new WorkspaceError(
        `actor session ${actorId} has no workspace binding`,
        "WORKSPACE_BINDING_NOT_FOUND",
      );
    }
    if (binding.workspaceId === QUARANTINE) {
      throw new WorkspaceError(
        `actor session ${actorId} is quarantined`,
        "WORKSPACE_BINDING_CONFLICT",
      );
    }
    return binding.workspaceId;
  }

  function bindSchedule(inputOrScheduleId, actorSessionId, workspaceId) {
    let scheduleId;
    let actor = null;
    let explicit;
    if (inputOrScheduleId !== null && typeof inputOrScheduleId === "object") {
      scheduleId = inputOrScheduleId.scheduleId;
      actor = inputOrScheduleId.actorSessionId ?? null;
      explicit = inputOrScheduleId.workspaceId;
    } else {
      scheduleId = inputOrScheduleId;
      actor = actorSessionId ?? null;
      explicit = workspaceId;
    }
    if (typeof scheduleId !== "string" || scheduleId.trim() === "") {
      throw new Error("bindSchedule requires a scheduleId");
    }
    let resolved = explicit;
    if (resolved === undefined && actor !== null) {
      resolved = requireActorWorkspace(actor);
    } else if (resolved !== undefined && actor !== null) {
      const actorWorkspace = requireActorWorkspace(actor);
      if (actorWorkspace !== resolved) {
        throw new WorkspaceError(
          `schedule workspace ${resolved} does not match actor session workspace ${actorWorkspace}`,
          "WORKSPACE_BINDING_CONFLICT",
        );
      }
    }
    if (resolved === undefined) {
      const existing = store.getSchedule(scheduleId);
      resolved = existing === undefined ? resolveDefaultWorkspaceId() : existing.workspaceId;
    }
    if (resolved === QUARANTINE) {
      throw new WorkspaceError("quarantine cannot be a schedule workspace", "WORKSPACE_BINDING_CONFLICT");
    }
    const definition = workspaceDefinition(resolved);
    if (definition === undefined) {
      throw new WorkspaceError(`workspace is not defined: ${resolved}`, "WORKSPACE_UNKNOWN");
    }
    if (definition.archived) {
      throw new WorkspaceError(`workspace is archived: ${resolved}`, "WORKSPACE_ARCHIVED");
    }
    return store.bindSchedule({
      scheduleId,
      workspaceId: resolved,
      actorSessionId: actor,
    });
  }

  function inheritSchedule(sessionId, scheduleId) {
    if (typeof scheduleId !== "string" || scheduleId.trim() === "") {
      throw new WorkspaceError("inheritSchedule requires a scheduleId", "WORKSPACE_BINDING_NOT_FOUND");
    }
    const schedule = store.getSchedule(scheduleId);
    if (schedule === undefined) {
      throw new WorkspaceError(
        `schedule ${scheduleId} has no workspace binding`,
        "WORKSPACE_BINDING_NOT_FOUND",
      );
    }
    if (schedule.workspaceId === QUARANTINE) {
      throw new WorkspaceError(`schedule ${scheduleId} is quarantined`, "WORKSPACE_BINDING_CONFLICT");
    }
    return store.bindSession({
      sessionId,
      workspaceId: schedule.workspaceId,
      source: "schedule",
      scheduleId,
    });
  }

  /**
   * One-time best-effort migration for schedules created before the big-workspace
   * feature. Schedules without a workspace row would otherwise fail closed in
   * inheritSchedule. Only schedules older than workspace_enabled_at are touched;
   * their identity domain is bound to the configured default when it is missing,
   * and their workspace uses the domain's legacy mapping or the default workspace.
   */
  async function migrateLegacySchedules(scheduleService) {
    if (!scheduleService || typeof scheduleService.list !== "function") return 0;
    let migrated = 0;
    let offset = 0;
    for (let page = 0; page < 20; page += 1) {
      let result;
      try {
        result = await scheduleService.list({ limit: 500, offset });
      } catch (error) {
        log(`legacy schedule listing failed: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      const items = Array.isArray(result?.items) ? result.items : [];
      for (const item of items) {
        const scheduleId = typeof item?.id === "string" ? item.id.trim() : "";
        if (scheduleId === "" || store.getSchedule(scheduleId) !== undefined) continue;
        const createdAt = Date.parse(item?.createdAt ?? "");
        if (!Number.isFinite(createdAt) || createdAt >= enabledAt) continue;
        let domainId;
        const domains = domainService();
        if (domains && typeof domains.scheduleDomain === "function") {
          try {
            const binding = domains.scheduleDomain(scheduleId);
            if (binding && typeof binding.domainId === "string") domainId = binding.domainId;
          } catch {
            // The identity service is optional; workspace migration can still use the default.
          }
        }
        if (
          domainId === undefined
          && domains
          && typeof domains.bindSchedule === "function"
          && typeof domains.defaultDomainId === "string"
        ) {
          try {
            domains.bindSchedule({
              scheduleId,
              domainId: domains.defaultDomainId,
              actorSessionId: null,
            });
            domainId = domains.defaultDomainId;
          } catch (error) {
            log(
              `legacy schedule domain binding failed for ${scheduleId}: ${error instanceof Error ? error.message : String(error)}`,
            );
            continue;
          }
        }
        let workspaceId = domainId === undefined ? undefined : store.getLegacyWorkspace(domainId);
        if (workspaceId === undefined) {
          try {
            workspaceId = resolveDefaultWorkspaceId();
          } catch {
            continue;
          }
        }
        const definition = workspaceDefinition(workspaceId);
        if (definition === undefined || definition.archived) continue;
        try {
          store.bindSchedule({ scheduleId, workspaceId, actorSessionId: null });
          migrated += 1;
        } catch (error) {
          log(
            `legacy schedule workspace binding failed for ${scheduleId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const total = Number.isFinite(result?.total) ? result.total : undefined;
      if (items.length < 500 || (total !== undefined && offset + items.length >= total)) break;
      offset += items.length;
    }
    if (migrated > 0) log(`migrated ${migrated} legacy schedule workspace binding(s)`);
    return migrated;
  }

  function inheritFork(childSessionId, sourceSessionId) {
    if (store.getSession(sourceSessionId) === undefined) {
      const live = liveSession(sourceSessionId);
      if (live) {
        const header = live.header && typeof live.header === "object" ? live.header : live;
        const createdAt = Number(header && header.createdAt);
        if (Number.isFinite(createdAt) && createdAt < enabledAt) {
          try {
            ensureBinding(live);
          } catch {
            // The store call below produces the canonical fail-closed error.
          }
        }
      }
    }
    return store.inheritFork(childSessionId, sourceSessionId);
  }

  function ownerBindSession(sessionId, workspaceId) {
    let id = sessionId;
    let requested = workspaceId;
    if (sessionId !== null && typeof sessionId === "object") {
      id = sessionId.sessionId;
      requested = sessionId.workspaceId;
    }
    if (typeof id !== "string" || id.trim() === "") throw new Error("sessionId is required");
    const target = requested === undefined || requested === null
      ? resolveDefaultWorkspaceId()
      : requested;
    const definition = workspaceDefinition(target);
    if (definition === undefined) {
      throw new WorkspaceError(`workspace is not defined: ${String(target)}`, "WORKSPACE_UNKNOWN");
    }
    if (definition.archived) {
      throw new WorkspaceError(`workspace is archived: ${target}`, "WORKSPACE_ARCHIVED");
    }
    return store.bindSession({ sessionId: id, workspaceId: target, source: "owner" });
  }

  function ownerResolveQuarantine(sessionId, workspaceId) {
    const definition = workspaceDefinition(workspaceId);
    if (definition === undefined) {
      throw new WorkspaceError(`workspace is not defined: ${String(workspaceId)}`, "WORKSPACE_UNKNOWN");
    }
    if (definition.archived) {
      throw new WorkspaceError(`workspace is archived: ${workspaceId}`, "WORKSPACE_ARCHIVED");
    }
    return store.resolveQuarantine({ sessionId, workspaceId, source: "resolve" });
  }

  function newWorkspaceId() {
    for (let budget = 0; budget < 8; budget += 1) {
      const id = `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      if (definitionExists(id) === false) return id;
    }
    throw new Error("could not allocate a unique workspace id");
  }

  function nameExists(name, exceptId) {
    for (const raw of readAllRaw()) {
      if (raw.workspaceId === exceptId) continue;
      try {
        const definition = normalizeWorkspaceDefinition(raw);
        if (definition.name === name) return true;
      } catch {
        // ignore an unreadable definition for name-duplication purposes
      }
    }
    return false;
  }

  function bootstrapCloudRoot() {
    if (typeof config.bootstrapCloudRoot === "string" && config.bootstrapCloudRoot !== "") {
      return config.bootstrapCloudRoot;
    }
    const working = readService(ctx, "workingDirectory");
    if (
      working
      && typeof working.defaultDirectory === "string"
      && working.defaultDirectory !== ""
    ) {
      return working.defaultDirectory;
    }
    return process.cwd();
  }

  /**
   * Create the minimal default workspace for a fresh deployment. Without it the
   * dual-binding rule would reject every new session. Only runs when the owner
   * opted in through config, no workspace exists, no default is configured and
   * no legacy migration mapping is present. The cloud root is DSH's own default
   * session directory, so this adds no capability the host did not already give
   * cloud sessions; device roots and tool policies stay empty.
   */
  function bootstrapDefaultWorkspace() {
    if (config.bootstrapDefaultWorkspace !== true) return;
    if (typeof config.defaultWorkspaceId === "string" && config.defaultWorkspaceId !== "") return;
    if (store.getMeta(WORKSPACE_DEFAULT_ID_META_KEY) !== undefined) return;
    if (definitions().length > 0) return;
    if (legacyWorkspaceForDefaultDomain() !== undefined) return;
    const directory = bootstrapCloudRoot();
    if (typeof directory !== "string" || !isAbsoluteWorkspacePath(directory)) return;
    const created = ownerCreateWorkspace({
      name: "default",
      version: 2,
      cloudRoots: [directory],
    });
    store.setMeta(WORKSPACE_DEFAULT_ID_META_KEY, created.workspaceId);
    log(
      `created bootstrap workspace "${created.name}" (${created.workspaceId}) with cloud root ${directory}`,
    );
  }

  /**
   * Create a workspace for an owner-authenticated path. A caller that supplies
   * v2 fields (or explicitly requests version 2) gets a v2 definition; the
   * historical `{ name }` call still creates a v1 definition for compatibility.
   */
  function ownerCreateWorkspace(input = {}) {
    if (input === null || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("workspace input must be an object");
    }
    const name = normalizeWorkspaceName(input.name);
    const existingRaw = readAllRaw()
      .map((raw) => ({ raw, definition: normalizeOrUndefined(raw) }))
      .find(({ definition }) => definition !== undefined && definition.name === name);
    if (existingRaw !== undefined && existingRaw.definition !== undefined) {
      return {
        workspaceId: existingRaw.definition.workspaceId,
        name: existingRaw.definition.name,
        created: false,
        rootCount: existingRaw.definition.roots.length,
        version: existingRaw.definition.version,
        definition: existingRaw.definition,
      };
    }
    if (nameExists(name, undefined)) {
      throw new Error(`workspace name "${name}" is already in use`);
    }
    const workspaceId = newWorkspaceId();
    const cloudRootMode = input.cloudRootMode === "auto" ? "auto" : "manual";
    let cloudRoots = Array.isArray(input.cloudRoots) ? [...input.cloudRoots] : undefined;
    if (cloudRootMode === "auto") {
      const base = bootstrapCloudRoot();
      if (typeof base !== "string" || !isAbsoluteWorkspacePath(base)) {
        throw new Error("the cloud workspace directory is unavailable");
      }
      const directory = join(base, name);
      mkdirSync(directory, { recursive: true });
      cloudRoots = [directory];
    }
    const wantsV2 = input.version === 2 || isV2PolicyPatch(input) || cloudRootMode === "auto";
    const raw = {
      version: wantsV2 ? 2 : 1,
      workspaceId,
      name,
      tenant: typeof input.tenant === "string" ? input.tenant.trim() : (config.tenant ?? ""),
      preset: typeof input.preset === "string" ? input.preset.trim() : (config.preset ?? ""),
      roots: Array.isArray(input.roots) ? input.roots : [],
      createdAt: new Date(now()).toISOString(),
      ...(cloudRoots === undefined ? {} : { cloudRoots }),
      ...(input.tools === undefined ? {} : { tools: input.tools }),
      ...(input.permissionPreset === undefined ? {} : { permissionPreset: input.permissionPreset }),
      ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
      ...(input.network === undefined ? {} : { network: input.network }),
      ...(input.keyIssue === undefined ? {} : { keyIssue: input.keyIssue }),
      ...(input.archived === undefined ? {} : { archived: input.archived }),
    };
    const definition = writeRaw(raw);
    return {
      workspaceId: definition.workspaceId,
      name: definition.name,
      created: true,
      rootCount: definition.roots.length,
      version: definition.version,
      definition,
    };
  }

  function ownerEditWorkspace(workspaceId, patch = {}) {
    const raw = readRawFile(workspaceId);
    if (raw === undefined) {
      throw new WorkspaceError(`workspace is not defined: ${String(workspaceId)}`, "WORKSPACE_UNKNOWN");
    }
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("workspace patch must be an object");
    }
    const current = normalizeWorkspaceDefinition(raw);
    const allowed = [
      "name",
      "tenant",
      "preset",
      ...POLICY_PATCH_FIELDS,
    ];
    const update = {};
    for (const field of allowed) {
      if (patch[field] !== undefined) update[field] = patch[field];
    }
    if (update.name !== undefined) {
      const nextName = normalizeWorkspaceName(update.name);
      update.name = nextName;
      if (nameExists(nextName, current.workspaceId)) {
        throw new Error(`workspace name "${nextName}" is already in use`);
      }
    }
    const next = { ...raw, ...update };
    if (current.version === 1 && isV2PolicyPatch(update)) {
      next.version = 2;
    }
    return writeRaw(next);
  }

  function ownerArchiveWorkspace(workspaceId, archived = true) {
    if (typeof archived !== "boolean") throw new Error("archived must be a boolean");
    const raw = readRawFile(workspaceId);
    if (raw === undefined) {
      throw new WorkspaceError(`workspace is not defined: ${String(workspaceId)}`, "WORKSPACE_UNKNOWN");
    }
    return writeRaw({ ...raw, archived });
  }

  function ownerListWorkspaces() {
    return definitions()
      .map((definition) => ({
        ...definition,
        sessionBindingCount: store.countSessionBindings(definition.workspaceId),
        scheduleBindingCount: store.countScheduleBindings(definition.workspaceId),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.workspaceId.localeCompare(b.workspaceId));
  }

  function ownerSetLegacyWorkspace(domainId, workspaceId) {
    if (!definitionExists(workspaceId)) {
      throw new WorkspaceError(`workspace is not defined: ${String(workspaceId)}`, "WORKSPACE_UNKNOWN");
    }
    store.setLegacyWorkspace(domainId, workspaceId);
    return { domainId, workspaceId };
  }

  function workspaceHasBindings(workspaceId) {
    return store.countSessionBindings(workspaceId) > 0 || store.countScheduleBindings(workspaceId) > 0;
  }

  async function primaryRoot(deviceId, options = {}) {
    const device = String(deviceId ?? "").trim();
    if (device === "") return null;
    let candidates;
    if (options && typeof options.workspaceId === "string" && options.workspaceId !== "") {
      const definition = workspaceDefinition(options.workspaceId);
      if (definition === undefined || definition.archived) return null;
      candidates = [definition];
    } else {
      candidates = definitions()
        .filter((definition) => !definition.archived)
        .sort((a, b) => String(a.workspaceId).localeCompare(String(b.workspaceId)));
    }
    for (const definition of candidates) {
      const entry = definition.roots.find(
        (root) => root.device === device && root.role === "primary" && root.mode === "rw",
      );
      if (entry !== undefined) return targetFromRoot(definition, entry);
    }
    return null;
  }

  function workspacePolicy(workspaceId) {
    const definition = workspaceDefinition(workspaceId);
    return definition === undefined ? undefined : workspacePolicyOf(definition);
  }

  /**
   * Apply the bound workspace's DSH permission preset and approval policy to a
   * live agent. Called for every agent creation/resume so native DSH sessions
   * and owner-created sessions get the same ceiling. A missing preset service
   * or an unknown preset name fails closed instead of running with a wider
   * default.
   */
  function applyAgentPolicy(agent) {
    const session = agent && agent.session ? agent.session : undefined;
    const sessionId = sessionIdOf(session);
    if (sessionId === "") return;
    let binding = store.getSession(sessionId);
    if (binding === undefined) {
      try {
        binding = ensureBinding(session);
      } catch {
        return;
      }
    }
    if (!binding || binding.workspaceId === QUARANTINE) return;
    const definition = workspaceDefinition(binding.workspaceId);
    if (definition === undefined || definition.archived) return;
    if (definition.permissionPreset !== null) {
      const permissionPresets = readService(ctx, "permissionPresets");
      if (!permissionPresets || typeof permissionPresets.set !== "function") {
        throw new WorkspaceError(
          "the workspace permission preset cannot be applied: permissionPresets is unavailable",
          "WORKSPACE_DEFAULTS_UNAVAILABLE",
        );
      }
      const names = permissionPresets.names;
      if (Array.isArray(names) && !names.includes(definition.permissionPreset)) {
        throw new WorkspaceError(
          `workspace permissionPreset is not configured: ${definition.permissionPreset}`,
          "WORKSPACE_PERMISSION_PRESET_UNKNOWN",
        );
      }
      permissionPresets.set(session, definition.permissionPreset);
    }
    if (definition.approvalPolicy !== null) {
      const approval = readService(ctx, "approval");
      if (!approval || typeof approval.setPolicy !== "function") {
        throw new WorkspaceError(
          "the workspace approval policy cannot be applied: approval is unavailable",
          "WORKSPACE_DEFAULTS_UNAVAILABLE",
        );
      }
      approval.setPolicy(agent, definition.approvalPolicy);
    }
  }

  bootstrapDefaultWorkspace();

  const service = {
    defaultWorkspaceId,
    defaultCloudRoot: bootstrapCloudRoot,
    sessionWorkspace,
    workspaceDefinition,
    workspacePolicy,
    validateSessionCwd,
    workspaceToolDecision,
    primaryRoot,
    inheritFork,
    bindSchedule,
    inheritSchedule,
    migrateLegacySchedules,
    scheduleWorkspace: (scheduleId) => store.getSchedule(scheduleId),
    ownerBindSession,
    ownerCreateWorkspace,
    ownerEditWorkspace,
    ownerArchiveWorkspace,
    ownerResolveQuarantine,
    ownerListWorkspaces,
    ownerSetLegacyWorkspace,
    workspaceHasBindings,
    supportsSessionWorkspaceInheritance: true,
  };

  return {
    service,
    store,
    defaultWorkspaceId,
    sessionWorkspace,
    workspaceDefinition,
    validateSessionCwd,
    workspaceToolDecision,
    workspacePolicy,
    applyAgentPolicy,
    primaryRoot,
    ownerListWorkspaces,
    ownerCreateWorkspace,
    ownerEditWorkspace,
    ownerArchiveWorkspace,
    ownerResolveQuarantine,
    ownerBindSession,
    ownerSetLegacyWorkspace,
    workspaceHasBindings,
    sessionCreated,
    inheritFork,
    bindSchedule,
    inheritSchedule,
    migrateLegacySchedules,
    scheduleWorkspace: (scheduleId) => store.getSchedule(scheduleId),
    getSession: (sessionId) => store.getSession(sessionId),
    close: () => store.close(),
  };
}
