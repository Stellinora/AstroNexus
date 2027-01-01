/**
 * Workspaces: a cloud trust root listing the directories each workspace may reach.
 *
 * A workspace is not a repository and not a directory. It is a logical identity
 * plus the list of directories that identity may reach on each device. The cloud
 * keeps that list — a *trust root* — under `<storeRoot>/<workspaceId>/workspace.json`.
 * That directory holds the definition only; it is never itself an accessible root.
 *
 * This plugin deliberately imports nothing from DSH: it is a standalone package that
 * must load from `/opt/astronexus/workspace` in the cloud image and from any other
 * path in a desktop profile, where DSH's own packages are not resolvable.
 *
 * @module @astronexus/dsh-plugin-workspace
 */
import { randomUUID } from "node:crypto";
import { readFile, readdir, rename, rm, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";

import { WORKSPACE_SERVICE } from "@astronexus/dsh-domain/executor/services.ts";
import { RESERVED_QUARANTINE_WORKSPACE_ID } from "@astronexus/dsh-domain/workspace/contracts.ts";
import {
  parseTaskGrantRef,
  parseWorkspaceTargetRef,
  taskGrantExpired,
  taskGrantRef,
  workspaceTargetRef,
} from "@astronexus/dsh-domain/executor/workspace-target.ts";

import { createWorkspaceOwnerHandler, WORKSPACE_OWNER_PATH } from "./lib/owner-routes.js";
import { createWorkspaceRuntime, readService } from "./lib/runtime.js";

/** Stable Loader identity. */
const name = "astronexus-workspace";

/** Services this plugin reads. */
const inject = ["tools", "commands", "agents"];

const ROLES = ["primary", "mirror", "archive", "scratch"];
const MODES = ["ro", "rw"];

const DEFAULTS = {
  storeRoot: "/workspaces",
  tenant: "",
  preset: "",
  dbPath: "",
  defaultWorkspaceId: "",
  bootstrapDefaultWorkspace: false,
  bootstrapCloudRoot: "",
};

/** How long a task-scoped grant stays redeemable before it is treated as gone. */
const TASK_GRANT_TTL_MS = 30 * 60 * 1000;

/**
 * Validate the row's raw configuration without a schema library.
 * @param raw - whatever the Loader passed.
 * @returns the effective configuration.
 */
function readConfig(raw) {
  const source = raw !== null && typeof raw === "object" ? raw : {};
  const config = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    if (key === "bootstrapDefaultWorkspace") {
      if (typeof value !== "boolean") {
        throw new Error('workspace config "bootstrapDefaultWorkspace" must be a boolean');
      }
      config[key] = value;
      continue;
    }
    if (typeof value !== "string") throw new Error(`workspace config "${key}" must be a string`);
    config[key] = value.trim();
  }
  if (config.storeRoot === "") config.storeRoot = DEFAULTS.storeRoot;
  return config;
}

/** A single path segment usable as a workspace name. */
function checkedName(value) {
  const trimmed = String(value ?? "").trim();
  if (trimmed === "") throw new Error("a workspace name is required");
  if (trimmed.length > 120) throw new Error("the workspace name is too long");
  if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..")
    throw new Error(`"${trimmed}" is not a folder name; use a single path segment`);
  return trimmed;
}

/** A path is absolute if either the POSIX or the Windows convention says so. */
function isAbsoluteOnSomeDevice(path) {
  return posix.isAbsolute(path) || win32.isAbsolute(path);
}

/** @returns the store root, created on first use. */
async function storeRoot(config) {
  const root = resolve(config.storeRoot);
  await mkdir(root, { recursive: true });
  return root;
}

/** @returns the directory holding one workspace's trust root. */
function workspaceDir(root, workspaceId) {
  return join(root, workspaceId);
}

/** @returns the definition file inside a workspace's trust root. */
function definitionFile(root, workspaceId) {
  return join(workspaceDir(root, workspaceId), "workspace.json");
}

/** @returns the definition, or undefined when absent. */
async function readDefinition(root, workspaceId) {
  try {
    return JSON.parse(await readFile(definitionFile(root, workspaceId), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw new Error(`workspace "${workspaceId}" is unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** @returns every stored definition. */
async function readAll(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const definition = await readDefinition(root, entry.name);
      if (definition !== undefined) found.push(definition);
    } catch {
      // A broken trust root must not hide the healthy ones.
    }
  }
  return found;
}

/** Find one definition by id, name, or a unique id prefix. */
async function requireDefinition(root, reference) {
  const wanted = String(reference ?? "").trim();
  if (wanted === "") throw new Error("pass a workspace id or name");
  const direct = await readDefinition(root, wanted);
  if (direct !== undefined) return direct;
  const all = await readAll(root);
  const byName = all.filter((entry) => entry.name === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new Error(`more than one workspace is named "${wanted}"; pass its id`);
  const byPrefix = all.filter((entry) => entry.workspaceId.startsWith(wanted));
  if (byPrefix.length === 1) return byPrefix[0];
  if (byPrefix.length > 1) throw new Error(`"${wanted}" matches several workspaces; pass more of the id`);
  const known = all.map((entry) => `${entry.name} (${entry.workspaceId.slice(0, 8)})`).join(", ");
  throw new Error(`no workspace matches "${wanted}"${known === "" ? "" : `; known: ${known}`}`);
}

/** Write one definition back to its trust root, atomically. */
async function writeDefinition(root, definition) {
  definition.updatedAt = new Date().toISOString();
  const dir = workspaceDir(root, definition.workspaceId);
  await mkdir(dir, { recursive: true });
  // Write beside the target and rename: a crash mid-write must not leave a
  // half-parsed trust root, because that file is the only record of what the
  // workspace may reach.
  const temporary = join(dir, `.workspace.${process.pid}.${Date.now()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(definition, null, 2)}\n`, "utf8");
  await rename(temporary, definitionFile(root, definition.workspaceId));
  return definition;
}

/** Normalize and validate one accessible directory. */
function normalizeRoot(input) {
  const device = String(input.device ?? "").trim();
  if (device === "") throw new Error("a device is required, such as an executor id");
  if (device === "cloud")
    throw new Error("the cloud is the trust root, not an accessible directory; list the device that holds the files");
  const path = String(input.path ?? "").trim();
  if (path === "") throw new Error("a path is required");
  if (!isAbsoluteOnSomeDevice(path))
    throw new Error(`"${path}" is not an absolute path; relative paths mean different things per device`);
  const role = String(input.role ?? "primary").trim();
  if (!ROLES.includes(role)) throw new Error(`unknown role "${role}"; use one of ${ROLES.join(", ")}`);
  const mode = String(input.mode ?? "rw").trim();
  if (!MODES.includes(mode)) throw new Error(`unknown access mode "${mode}"; use ro or rw`);
  const alias = String(input.name ?? "").trim();
  if (alias !== "" && !/^[A-Za-z0-9._-]{1,64}$/.test(alias))
    throw new Error(`"${alias}" is not usable as a root name; use letters, digits, dot, dash, or underscore`);
  return { device, path, role, mode, ...(alias === "" ? {} : { name: alias }) };
}

/** Attach a root; identical (device, path) is idempotent, a reused name is a conflict. */
function attachRoot(definition, root) {
  const samePath = definition.roots.find((entry) => entry.device === root.device && entry.path === root.path);
  if (samePath !== undefined) return { changed: false, duplicate: samePath };
  if (root.name !== undefined) {
    const sameName = definition.roots.find((entry) => entry.name === root.name);
    if (sameName !== undefined)
      throw new Error(`root name "${root.name}" is already used by ${sameName.device}:${sameName.path}`);
  }
  definition.roots.push(root);
  return { changed: true, duplicate: undefined };
}

/**
 * Choose a root deterministically.
 *
 * A workspace may span several repositories, so several roots can be `primary`.
 * The caller narrows by root name, device, and access intent; when more than one
 * still matches, the first in declaration order wins and the result says so.
 */
function resolveRoot(definition, options = {}) {
  const intent = options.intent === "write" ? "write" : "read";
  const roots = definition.roots.map((root, index) => ({ root, index }));
  const byIntent = roots.filter(({ root }) => (intent === "write" ? root.mode === "rw" : true));
  const byDevice = options.device === undefined ? byIntent : byIntent.filter(({ root }) => root.device === options.device);
  const byName = options.name === undefined ? byDevice : byDevice.filter(({ root }) => root.name === options.name);
  if (byName.length === 0) {
    const reason = byIntent.length === 0 ? (intent === "write" ? "no writable root" : "no roots") : "nothing matched the filters";
    return { ok: false, reason, intent, root: undefined, candidates: [] };
  }
  byName.sort((a, b) => a.index - b.index);
  const candidates = byName.map(({ root }) => `${root.name ?? root.path} (${root.device}:${root.path})`);
  return { ok: true, intent, root: byName[0].root, ambiguous: byName.length > 1, candidates };
}

/** @returns a compact view of a root for tool output. */
function publicRoot(root) {
  return {
    device: root.device,
    path: root.path,
    role: root.role,
    mode: root.mode,
    ...(root.name === undefined ? {} : { name: root.name }),
  };
}

/** Build a filesystem-safe, stable-looking workspace id. */
function newWorkspaceId() {
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** JSON Schema for one root entry. */
const ROOT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["device", "path", "role", "mode"],
  properties: {
    device: { type: "string" },
    path: { type: "string" },
    role: { type: "string" },
    mode: { type: "string" },
    name: { type: "string" },
  },
};

/** JSON Schema for an array of roots. */
const ROOTS_SCHEMA = { type: "array", items: ROOT_SCHEMA };

function approvalArg(value, fallback) {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 500) : fallback;
}

/**
 * Directory access changes are owner decisions. The cloud agent may ask for a
 * change, but the tool call only proceeds after the owner answers the
 * approval box with allowed-once. Read-only listing tools are not gated.
 * @param exec - tools/pre-execute input.
 * @returns PreToolDecision ask request, or undefined when the call is not a
 * directory-list mutation.
 */
function directoryWriteApproval(exec) {
  const name = typeof exec?.name === "string" ? exec.name : "";
  const args = exec?.arguments !== null && typeof exec?.arguments === "object" ? exec.arguments : {};
  if (name === "workspace_root_add") {
    const workspace = approvalArg(args.workspace, "(workspace)");
    const device = approvalArg(args.device, "(device)");
    const path = approvalArg(args.path, "(path)");
    const mode = args.mode === "ro" ? "ro" : "rw";
    return {
      kind: "ask",
      reason: `approve adding directory ${path} on device ${device} to workspace ${workspace} (${mode})`,
      displayReason: {
        en: `Allow ${device}:${path} in workspace ${workspace} (${mode})?`,
        zh: `允许把 ${device} 的 ${path} 加入工作区 ${workspace}（${mode}）吗？`,
      },
    };
  }
  if (name === "workspace_task_grant") {
    const device = approvalArg(args.device, "(device)");
    const path = approvalArg(args.path, "(path)");
    const mode = args.mode === "ro" ? "ro" : "rw";
    return {
      kind: "ask",
      reason: `approve temporary directory ${path} on device ${device} for this task (${mode})`,
      displayReason: {
        en: `Allow temporary access to ${device}:${path} for this task (${mode})?`,
        zh: `允许本次任务临时访问 ${device} 的 ${path}（${mode}）吗？`,
      },
    };
  }
  if (name === "workspace_root_remove") {
    const workspace = approvalArg(args.workspace, "(workspace)");
    const target = args.name !== undefined
      ? approvalArg(args.name, "(name)")
      : `${approvalArg(args.device, "(device)")}:${approvalArg(args.path, "(path)")}`;
    return {
      kind: "ask",
      reason: `approve removing directory ${target} from workspace ${workspace}`,
      displayReason: {
        en: `Remove ${target} from workspace ${workspace}?`,
        zh: `从工作区 ${workspace} 移除 ${target} 吗？`,
      },
    };
  }
  if (name === "workspace_delete") {
    const workspace = approvalArg(args.workspace, "(workspace)");
    return {
      kind: "ask",
      reason: `approve deleting workspace ${workspace}`,
      displayReason: {
        en: `Delete workspace ${workspace} and its directory list?`,
        zh: `删除工作区 ${workspace} 及其目录名单吗？`,
      },
    };
  }
  return undefined;
}

/**
 * Register the tools and the commands.
 * @param ctx - context carrying tools and commands.
 * @param rawConfig - the row's configuration, validated here.
 */
function apply(ctx, rawConfig) {
  const config = readConfig(rawConfig);
  const clock = rawConfig && typeof rawConfig.now === "function" ? rawConfig.now : () => Date.now();
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = config.dbPath || join(home, "memory", "memory.db");
  const workspaceConfig = {
    ...config,
    dbPath,
  };
  const runtime = createWorkspaceRuntime({
    ctx,
    config: workspaceConfig,
    now: clock,
  });
  if (typeof ctx.inject === "function") {
    // Best-effort migration for schedules created before big workspaces existed.
    // Schedules already bound by 0009 are untouched; old rows are bound once.
    ctx.inject(["schedule"], (scope) => {
      const scheduleService = (scope && scope.schedule) || readService(scope, "schedule");
      if (!scheduleService) return;
      void runtime.migrateLegacySchedules(scheduleService).catch(() => {});
    });
  }
  if (typeof ctx.effect === "function") {
    ctx.effect(() => () => {
      try {
        runtime.close();
      } catch {
        // Disposal must not destabilize host shutdown.
      }
    });
  }

  // The approval pipeline turns this ask into the owner approval box. Without
  // an answerer (headless/no owner), directory-list mutations fail closed.
  if (typeof ctx.on === "function") {
    ctx.on("tools/pre-execute", async (exec, next) => {
      const decision = directoryWriteApproval(exec);
      return decision === undefined ? next() : decision;
    });
  }
  if (typeof ctx.on === "function") {
    // Bind at creation/restore before the session is usable. A synchronous
    // throw vetoes creation when a new session's directory is outside its
    // workspace's cloud roots. Quarantined/preserved bindings are left for the
    // tool guard to fail closed.
    ctx.on("session/created", (session) => runtime.sessionCreated(session), { prepend: true });
  }
  if (typeof ctx.on === "function") {
    // Every agent creation/resume gets the bound workspace's permission ceiling
    // and approval policy, whether it came from native DSH or an owner route.
    ctx.on("agent/created", (payload) => {
      const agent = payload && payload.agent ? payload.agent : payload;
      runtime.applyAgentPolicy(agent);
    }, { prepend: true });
  }

  /**
   * Ephemeral task-scoped grants. They are keyed by grant id, checked against the session that
   * requested them, and consumed by the one dispatch that carries them. Nothing here is written
   * to `workspace.json`; a cloud restart intentionally loses unredeemed grants (fail closed).
   */
  const taskGrants = new Map();

  const targetFromRoot = (definition, root) => ({
    ...(definition === undefined
      ? {}
      : { workspaceId: definition.workspaceId, workspaceName: definition.name }),
    device: root.device,
    path: root.path,
    role: root.role,
    mode: root.mode,
    ...(root.name === undefined ? {} : { name: root.name }),
  });

  const targetFromGrant = (grant) => ({
    ...(grant.workspaceId === undefined ? {} : { workspaceId: grant.workspaceId }),
    ...(grant.workspaceName === undefined ? {} : { workspaceName: grant.workspaceName }),
    device: grant.device,
    path: grant.path,
    role: grant.role,
    mode: grant.mode,
    ...(grant.name === undefined ? {} : { name: grant.name }),
  });

  /**
   * Handle for sibling plugins. Read paths can resolve the trust root and the two kinds of
   * temporary dispatch references. `ownerAddRoot` / `ownerRemoveRoot` mutate workspace.json only
   * for callers that have already completed an owner-authenticated decision (the permission
   * owner route); the model-facing workspace_root_add/remove tools still go through the
   * tools/pre-execute approval hook above. Grant consumption only affects the in-memory grant
   * table.
   */
  const service = {
    resolve: async (reference, options = {}) => {
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, reference);
      const intent = options.intent === "write" ? "write" : "read";
      const picked = resolveRoot(definition, {
        intent,
        ...(options.device === undefined ? {} : { device: options.device }),
        ...(options.name === undefined ? {} : { name: options.name }),
      });
      if (!picked.ok) {
        return { ok: false, intent, reason: picked.reason, candidates: picked.candidates };
      }
      return {
        ok: true,
        intent,
        root: publicRoot(picked.root),
        workspaceId: definition.workspaceId,
        workspaceName: definition.name,
        ambiguous: picked.ambiguous,
        candidates: picked.candidates,
      };
    },
    list: async () => {
      const root = await storeRoot(config);
      const all = await readAll(root);
      return all.map((definition) => ({
        workspaceId: definition.workspaceId,
        name: definition.name,
        rootCount: definition.roots.length,
      }));
    },
    /**
     * Create an empty workspace for an already owner-authenticated action (the permission panel
     * when no workspace exists yet). A repeated name reuses the existing workspace. Like
     * ownerAddRoot this skips the model-tool approval gate and is never a model-facing tool.
     */
    ownerCreateWorkspace: async (input = {}) => {
      const label = checkedName(input.name);
      const root = await storeRoot(config);
      const all = await readAll(root);
      const existing = all.find((entry) => entry.name === label);
      if (existing !== undefined) {
        return {
          workspaceId: existing.workspaceId,
          name: existing.name,
          created: false,
          rootCount: existing.roots.length,
        };
      }
      const definition = {
        version: 1,
        workspaceId: newWorkspaceId(),
        name: label,
        tenant: typeof input.tenant === "string" ? input.tenant.trim() : config.tenant,
        preset: typeof input.preset === "string" ? input.preset.trim() : config.preset,
        roots: [],
        createdAt: new Date().toISOString(),
      };
      await writeDefinition(root, definition);
      return {
        workspaceId: definition.workspaceId,
        name: definition.name,
        created: true,
        rootCount: 0,
      };
    },
    /**
     * Add one root for an already owner-authenticated action. This is the service path used by
     * the permission owner route after the human chose "add to workspace". It deliberately skips
     * the tools/pre-execute approval gate, so callers must already have recorded/validated the
     * owner's decision; it never becomes a model-callable tool by itself.
     */
    ownerAddRoot: async (input = {}) => {
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, input.workspace);
      const entry = normalizeRoot(input);
      const { changed } = attachRoot(definition, entry);
      if (changed) await writeDefinition(root, definition);
      return {
        workspaceId: definition.workspaceId,
        workspaceName: definition.name,
        changed,
        rootCount: definition.roots.length,
      };
    },
    /** Remove one root for rollback or owner cleanup; only called by owner-authenticated flows. */
    ownerRemoveRoot: async (input = {}) => {
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, input.workspace);
      const before = definition.roots.length;
      definition.roots = definition.roots.filter((entry) => {
        if (input.name !== undefined && entry.name === input.name) return false;
        if (input.device !== undefined && input.path !== undefined && entry.device === input.device && entry.path === input.path) return false;
        return true;
      });
      const removed = definition.roots.length !== before;
      if (removed) await writeDefinition(root, definition);
      return {
        workspaceId: definition.workspaceId,
        changed: removed,
        removed,
        rootCount: definition.roots.length,
      };
    },
    /**
     * Find one device's primary writable root across every workspace.
     *
     * The device fallback for a task with no explicit workspace target: only a root declared
     * role=primary and mode=rw is eligible, so a read-only or mirror root is never selected.
     * When several workspaces hold one, they are ordered by workspaceId and the first root in
     * declaration order wins, keeping the choice deterministic. Returns null when none exists.
     */
    primaryRoot: async (deviceId) => {
      const device = String(deviceId ?? "").trim();
      if (device === "") return null;
      const root = await storeRoot(config);
      const all = (await readAll(root)).sort((a, b) =>
        String(a.workspaceId).localeCompare(String(b.workspaceId)),
      );
      for (const definition of all) {
        const entry = definition.roots.find(
          (candidate) =>
            candidate.device === device && candidate.role === "primary" && candidate.mode === "rw",
        );
        if (entry !== undefined) return targetFromRoot(definition, entry);
      }
      return null;
    },
    resolveTarget: async (reference, options = {}) => {
      const permanent = parseWorkspaceTargetRef(reference);
      if (permanent !== undefined) {
        if (options.originSessionId !== undefined) {
          const binding = runtime.sessionWorkspace(options.originSessionId);
          if (
            binding !== undefined &&
            (binding.workspaceId === RESERVED_QUARANTINE_WORKSPACE_ID ||
              binding.workspaceId !== permanent.workspaceId)
          ) {
            return {
              ok: false,
              reason: "workspace target does not belong to the origin session's workspace",
            };
          }
        }
        const root = await storeRoot(config);
        const definition = await readDefinition(root, permanent.workspaceId);
        if (definition === undefined) {
          return { ok: false, reason: `no workspace matches "${permanent.workspaceId}"` };
        }
        const rootEntry = definition.roots.find(
          (entry) => entry.device === permanent.device && entry.path === permanent.path,
        );
        if (rootEntry === undefined) {
          return {
            ok: false,
            reason: `workspace "${definition.name}" has no root ${permanent.device}:${permanent.path}`,
          };
        }
        return { ok: true, target: targetFromRoot(definition, rootEntry) };
      }
      const grantId = parseTaskGrantRef(reference);
      if (grantId === undefined) return { ok: false, reason: "unrecognized workspace target reference" };
      const grant = taskGrants.get(grantId);
      if (grant === undefined) {
        return { ok: false, reason: "task-scoped grant is unknown or already consumed" };
      }
      if (taskGrantExpired(grant, Date.now())) {
        taskGrants.delete(grantId);
        return { ok: false, reason: "task-scoped grant has expired" };
      }
      if (
        options.originSessionId === undefined ||
        grant.issuedForSessionId !== options.originSessionId
      ) {
        return { ok: false, reason: "task-scoped grant belongs to another conversation" };
      }
      return { ok: true, target: targetFromGrant(grant), grant };
    },
    consumeTaskGrant: async (grantId, options = {}) => {
      const grant = taskGrants.get(grantId);
      if (grant === undefined) return false;
      if (taskGrantExpired(grant, Date.now())) {
        taskGrants.delete(grantId);
        return false;
      }
      if (
        options.originSessionId === undefined ||
        grant.issuedForSessionId !== options.originSessionId
      ) {
        return false;
      }
      taskGrants.delete(grantId);
      return true;
    },
  };

  // Binding/default/lifecycle methods live in the runtime. Keep the historical
  // trust-root tools and grants on the same service object so siblings see one
  // stable `astronexusWorkspaces` handle.
  Object.assign(service, runtime.service);

  const ownerHandler = createWorkspaceOwnerHandler({
    service,
    runtime,
    dbPath,
    clock,
    log: () => {},
  });
  if (typeof ctx.effect === "function") {
    ctx.effect(() => () => ownerHandler.close());
  }
  const installWorkspaceOwnerRoutes = (host) => {
    const webServer = (host && host.webServer) || readService(ctx, "webServer");
    if (!webServer || typeof webServer.register !== "function") return;
    const dispose = webServer.register({
      kind: "prefix",
      path: WORKSPACE_OWNER_PATH,
      auth: "required",
      handler: ownerHandler.handler,
    });
    if (typeof dispose === "function" && typeof ctx.effect === "function") {
      ctx.effect(() => dispose);
    }
  };
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], installWorkspaceOwnerRoutes);
  } else {
    installWorkspaceOwnerRoutes(ctx);
  }

  // A minimal host (a test harness, or an embedder) may have no service registry; the tools
  // still work, only siblings lose the read handle.
  if (typeof ctx.provide === "function") {
    ctx.effect(() => ctx.provide(WORKSPACE_SERVICE, service));
  }

  ctx.tools.register({
    name: "workspace_create",
    description:
      "Create a workspace trust root. A workspace is an identity plus the directories it may reach on each device; the cloud directory stores that list and is not itself an accessible directory. Add reachable directories with workspace_root_add.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["name"],
      properties: {
        name: { type: "string", description: "Workspace name, a single path segment such as \"acme\"." },
        tenant: { type: "string", description: "Owner of the workspace. Defaults to the plugin's tenant." },
        preset: { type: "string", description: "Tool preset for sessions opened in this workspace." },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["workspaceId", "name", "trustRoot", "created", "roots"],
        properties: {
          workspaceId: { type: "string" },
          name: { type: "string" },
          trustRoot: { type: "string" },
          created: { type: "boolean" },
          roots: ROOTS_SCHEMA,
        },
      },
      render: (_args, value) => [
        { type: "text", text: `${value.created ? "Created" : "Reused"} workspace ${value.name}; trust root ${value.trustRoot}` },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      const label = checkedName(args.name);
      const root = await storeRoot(config);
      const all = await readAll(root);
      const existing = all.find((entry) => entry.name === label);
      if (existing !== undefined) {
        return {
          workspaceId: existing.workspaceId,
          name: existing.name,
          trustRoot: workspaceDir(root, existing.workspaceId),
          created: false,
          roots: existing.roots.map(publicRoot),
        };
      }
      const definition = {
        version: 2,
        workspaceId: newWorkspaceId(),
        name: label,
        tenant: (args.tenant ?? config.tenant).trim(),
        preset: (args.preset ?? config.preset).trim(),
        cloudRoots: [runtime.service.defaultCloudRoot()],
        roots: [],
        createdAt: new Date().toISOString(),
      };
      await writeDefinition(root, definition);
      return {
        workspaceId: definition.workspaceId,
        name: definition.name,
        trustRoot: workspaceDir(root, definition.workspaceId),
        created: true,
        roots: [],
      };
    },
  });

  ctx.tools.register({
    name: "workspace_root_add",
    description:
      "Permanently allow a directory for a workspace by writing it to workspace.json. The owner must approve the change in the approval box. Use it when the user explicitly asks to allow this directory, or when you need access and must ask the owner; never claim the model itself has approved. A directory the user named for just this task is a task-scoped grant (workspace_task_grant) and must never be written here; a device-reported allowedRoots list is only a candidate and must not be copied here automatically. The directory stays where it is; the same directory added twice is a no-op; reusing a root name for a different directory is rejected.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["workspace", "device", "path", "permanent"],
      properties: {
        workspace: { type: "string", description: "Workspace id, name, or unique id prefix." },
        device: { type: "string", description: "Device id that holds the directory." },
        path: { type: "string", description: "Absolute path on that device; POSIX or Windows form." },
        name: { type: "string", description: "Root alias, unique within the workspace, such as \"api\" or \"web\"." },
        role: { type: "string", description: "primary (default), mirror, archive, or scratch." },
        mode: { type: "string", description: "rw (default) or ro." },
        permanent: {
          type: "boolean",
          description: "Must be true. Set it only when the user explicitly said to allow this directory permanently; it records that this is a permanent trust-root change.",
        },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["workspaceId", "changed", "rootCount"],
        properties: {
          workspaceId: { type: "string" },
          changed: { type: "boolean" },
          rootCount: { type: "integer" },
        },
      },
      render: (_args, value) => [
        { type: "text", text: `${value.changed ? "Added" : "Already recorded"}; the workspace now reaches ${value.rootCount} directories` },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      if (args.permanent !== true) {
        throw new Error(
          "workspace_root_add writes a permanent trust-root entry; pass permanent: true only when the user explicitly asked to allow this directory permanently. Use workspace_task_grant for a task-scoped grant.",
        );
      }
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, args.workspace);
      const entry = normalizeRoot(args);
      const { changed } = attachRoot(definition, entry);
      if (changed) await writeDefinition(root, definition);
      return { workspaceId: definition.workspaceId, changed, rootCount: definition.roots.length };
    },
  });

  ctx.tools.register({
    name: "workspace_roots",
    description:
      "Show a workspace: its trust root, the directories it may reach, and which directory would be chosen for reading and for writing under the given filters. When several match, the choice is flagged as arbitrary: do not treat that as a decision — narrow it with workspace_resolve or ask the user.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["workspace"],
      properties: {
        workspace: { type: "string", description: "Workspace id, name, or unique id prefix." },
        name: { type: "string", description: "Restrict selection to this root alias." },
        device: { type: "string", description: "Restrict selection to this device." },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["workspaceId", "name", "trustRoot", "roots", "arbitrary"],
        properties: {
          workspaceId: { type: "string" },
          name: { type: "string" },
          tenant: { type: "string" },
          preset: { type: "string" },
          trustRoot: { type: "string" },
          roots: ROOTS_SCHEMA,
          readTarget: { type: "string" },
          writeTarget: { type: "string" },
          arbitrary: { type: "boolean" },
        },
      },
      render: (_args, value) => [
        {
          type: "text",
          text:
            `${value.name} — ${value.roots.length} reachable directories\n` +
            value.roots.map((entry) => `  ${entry.name ?? "-"}  ${entry.role}/${entry.mode}  ${entry.device}:${entry.path}`).join("\n"),
        },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, args.workspace);
      const filter = { name: args.name, device: args.device };
      const read = resolveRoot(definition, { intent: "read", ...filter });
      const write = resolveRoot(definition, { intent: "write", ...filter });
      const target = (result) => (result.ok ? `${result.root.device}:${result.root.path}` : undefined);
      return {
        workspaceId: definition.workspaceId,
        name: definition.name,
        ...(definition.tenant === "" ? {} : { tenant: definition.tenant }),
        ...(definition.preset === "" ? {} : { preset: definition.preset }),
        trustRoot: workspaceDir(root, definition.workspaceId),
        roots: definition.roots.map(publicRoot),
        ...(target(read) === undefined ? {} : { readTarget: target(read) }),
        ...(target(write) === undefined ? {} : { writeTarget: target(write) }),
        arbitrary: Boolean(read.ambiguous || write.ambiguous),
      };
    },
  });

  ctx.tools.register({
    name: "workspace_resolve",
    description:
      "Resolve one workspace root without guessing. Filters by workspace (id, name, or unique id prefix), optional device, optional root alias, and read/write intent. Success returns the single matching root and a targetRef. If several roots still match, ok is false, ambiguous is true, and the candidates are listed: ask the user which root they mean rather than picking one. To delegate a device subagent to the returned root, pass its targetRef string as the cwd argument of that device's delegate tool; the cloud resolves it and the device still validates its own allowedRoots. targetRef is a virtual reference, not a cloud directory.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["workspace"],
      properties: {
        workspace: { type: "string", description: "Workspace id, name, or unique id prefix." },
        device: { type: "string", description: "Restrict to this device id." },
        name: { type: "string", description: "Restrict to this root alias." },
        intent: { type: "string", description: "read (default) or write; write keeps only mode=rw roots." },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["ok", "workspaceId", "workspaceName", "intent", "ambiguous", "candidates"],
        properties: {
          ok: { type: "boolean" },
          workspaceId: { type: "string" },
          workspaceName: { type: "string" },
          intent: { type: "string" },
          root: ROOT_SCHEMA,
          targetRef: { type: "string" },
          reason: { type: "string" },
          ambiguous: { type: "boolean" },
          candidates: { type: "array", items: { type: "string" } },
        },
      },
      render: (_args, value) => {
        if (value.ok === true) {
          const root = value.root;
          return [
            {
              type: "text",
              text:
                `Resolved ${value.workspaceName} root ${root.name ?? "(unnamed)"} — ${root.role}/${root.mode} on ${root.device}:${root.path}\n` +
                `targetRef: ${value.targetRef}\n` +
                "To delegate a device subagent to this root, pass this targetRef as the cwd argument of that device's delegate tool.",
            },
          ];
        }
        const candidates = value.candidates.length === 0 ? "" : `\nCandidates:\n${value.candidates.map((entry) => `  ${entry}`).join("\n")}`;
        return [
          {
            type: "text",
            text:
              `Could not select one root for ${value.workspaceName}: ${value.reason}${candidates}\n` +
              (value.ambiguous ? "Ask the user which root they mean; do not guess." : "Report this rather than inventing a target."),
          },
        ];
      },
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, args.workspace);
      const intent = args.intent === "write" ? "write" : "read";
      const picked = resolveRoot(definition, {
        intent,
        ...(args.device === undefined ? {} : { device: args.device }),
        ...(args.name === undefined ? {} : { name: args.name }),
      });
      if (!picked.ok) {
        return {
          ok: false,
          workspaceId: definition.workspaceId,
          workspaceName: definition.name,
          intent,
          reason: picked.reason,
          ambiguous: false,
          candidates: [],
        };
      }
      if (picked.ambiguous) {
        return {
          ok: false,
          workspaceId: definition.workspaceId,
          workspaceName: definition.name,
          intent,
          reason: `${picked.candidates.length} roots match; pass device or name to narrow it, or ask the user`,
          ambiguous: true,
          candidates: picked.candidates,
        };
      }
      return {
        ok: true,
        workspaceId: definition.workspaceId,
        workspaceName: definition.name,
        intent,
        root: publicRoot(picked.root),
        targetRef: workspaceTargetRef({
          workspaceId: definition.workspaceId,
          device: picked.root.device,
          path: picked.root.path,
        }),
        ambiguous: false,
        candidates: [],
      };
    },
  });

  ctx.tools.register({
    name: "workspace_task_grant",
    description:
      "Create a temporary, task-scoped grant for one directory the user explicitly assigned in this conversation. This NEVER writes workspace.json and is not a permanent allow. The owner must approve the grant in the approval box; never claim the model itself has approved. Use workspace_root_add instead only when the user explicitly says to allow the directory permanently. A device-reported allowedRoots entry is a candidate, not a reason to call this tool. The returned targetRef can be passed as the cwd argument of a device delegate tool; the device still validates the directory's absolute path, existence, and realpath. The grant belongs to the current conversation, expires, and is consumed by one dispatch.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["device", "path", "userApproved"],
      properties: {
        device: { type: "string", description: "Device id that holds the directory." },
        path: { type: "string", description: "Absolute path on that device; POSIX or Windows form." },
        name: { type: "string", description: "Optional root alias for this task." },
        role: { type: "string", description: "scratch (default) or another declared role." },
        mode: { type: "string", description: "rw (default) or ro." },
        workspace: { type: "string", description: "Optional workspace id/name for attribution; this does not add the directory to it." },
        userApproved: {
          type: "boolean",
          description: "Must be true. Set it only when the user explicitly assigned this directory for this task; never for an inference or a device-reported root.",
        },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["grantId", "targetRef", "device", "path", "role", "mode", "permanent", "expiresAt"],
        properties: {
          grantId: { type: "string" },
          targetRef: { type: "string" },
          device: { type: "string" },
          path: { type: "string" },
          role: { type: "string" },
          mode: { type: "string" },
          name: { type: "string" },
          workspaceId: { type: "string" },
          permanent: { type: "boolean" },
          expiresAt: { type: "integer" },
        },
      },
      render: (_args, value) => [
        {
          type: "text",
          text:
            `Task-scoped grant ${value.grantId} for ${value.device}:${value.path} (${value.mode}); not written to workspace.json.\n` +
            `targetRef: ${value.targetRef}\n` +
            "Pass this targetRef as the cwd argument of the device's delegate tool. The device validates the grant path and the task cwd.",
        },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      if (args.userApproved !== true) {
        throw new Error(
          "workspace_task_grant requires userApproved: true; create a grant only when the user explicitly assigned this directory for this task",
        );
      }
      const sessionId = typeof exec?.agent?.id === "string" ? exec.agent.id : "";
      if (sessionId === "") {
        throw new Error("a task-scoped grant requires the owning conversation (exec.agent.id)");
      }
      const entry = normalizeRoot({
        device: args.device,
        path: args.path,
        name: args.name,
        role: args.role ?? "scratch",
        mode: args.mode,
      });
      let workspaceId;
      let workspaceName;
      if (args.workspace !== undefined) {
        const root = await storeRoot(config);
        const definition = await requireDefinition(root, args.workspace);
        workspaceId = definition.workspaceId;
        workspaceName = definition.name;
      }
      const now = Date.now();
      const grant = {
        kind: "task-scoped",
        grantId: `grant-${randomUUID()}`,
        authorization: "user-explicit",
        device: entry.device,
        path: entry.path,
        role: entry.role,
        mode: entry.mode,
        ...(entry.name === undefined ? {} : { name: entry.name }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(workspaceName === undefined ? {} : { workspaceName }),
        issuedAt: now,
        expiresAt: now + TASK_GRANT_TTL_MS,
        issuedForSessionId: sessionId,
      };
      taskGrants.set(grant.grantId, grant);
      return {
        grantId: grant.grantId,
        targetRef: taskGrantRef(grant.grantId),
        device: grant.device,
        path: grant.path,
        role: grant.role,
        mode: grant.mode,
        ...(grant.name === undefined ? {} : { name: grant.name }),
        ...(grant.workspaceId === undefined ? {} : { workspaceId: grant.workspaceId }),
        permanent: false,
        expiresAt: grant.expiresAt,
      };
    },
  });

  ctx.tools.register({
    name: "workspace_root_remove",
    description: "Remove one directory from a workspace's reachable list, by root name or by device and path. The owner must approve the change in the approval box.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["workspace"],
      properties: {
        workspace: { type: "string", description: "Workspace id, name, or unique id prefix." },
        name: { type: "string", description: "Root alias to remove." },
        device: { type: "string", description: "Device of the root to remove; use together with path." },
        path: { type: "string", description: "Path of the root to remove; use together with device." },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["workspaceId", "removed", "rootCount"],
        properties: {
          workspaceId: { type: "string" },
          removed: { type: "boolean" },
          rootCount: { type: "integer" },
        },
      },
      render: (_args, value) => [
        { type: "text", text: `${value.removed ? "Removed" : "No such root"}; ${value.rootCount} directories remain` },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, args.workspace);
      const before = definition.roots.length;
      definition.roots = definition.roots.filter((entry) => {
        if (args.name !== undefined && entry.name === args.name) return false;
        if (args.device !== undefined && args.path !== undefined && entry.device === args.device && entry.path === args.path) return false;
        return true;
      });
      const removed = definition.roots.length !== before;
      if (removed) await writeDefinition(root, definition);
      return { workspaceId: definition.workspaceId, removed, rootCount: definition.roots.length };
    },
  });

  ctx.tools.register({
    name: "workspace_list",
    description:
      "List every workspace in the trust store with its directory count and whether it has a writable directory. Use it before asking the user which workspace to work in.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["storeRoot", "workspaces"],
        properties: {
          storeRoot: { type: "string" },
          workspaces: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["workspaceId", "name", "rootCount", "writable"],
              properties: {
                workspaceId: { type: "string" },
                name: { type: "string" },
                tenant: { type: "string" },
                rootCount: { type: "integer" },
                writable: { type: "boolean" },
              },
            },
          },
        },
      },
      render: (_args, value) => [
        {
          type: "text",
          text:
            value.workspaces.length === 0
              ? "No workspaces yet."
              : value.workspaces.map((entry) => `${entry.name}  ${entry.rootCount} dirs  ${entry.writable ? "writable" : "read-only"}`).join("\n"),
        },
      ],
    },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted?.();
      const root = await storeRoot(config);
      const all = await readAll(root);
      return {
        storeRoot: root,
        workspaces: all
          .map((definition) => ({
            workspaceId: definition.workspaceId,
            name: definition.name,
            ...(definition.tenant === "" ? {} : { tenant: definition.tenant }),
            rootCount: definition.roots.length,
            writable: definition.roots.some((entry) => entry.mode === "rw"),
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
  });

  ctx.tools.register({
    name: "workspace_delete",
    description:
      "Delete a workspace's trust root. This removes the record of which directories it may reach; it never touches the directories on the devices. Requires confirm: true and owner approval in the approval box.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["workspace", "confirm"],
      properties: {
        workspace: { type: "string", description: "Workspace id, name, or unique id prefix." },
        confirm: { type: "boolean", description: "Must be true; deletion is not reversible." },
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["workspaceId", "name", "trustRoot", "deleted"],
        properties: {
          workspaceId: { type: "string" },
          name: { type: "string" },
          trustRoot: { type: "string" },
          deleted: { type: "boolean" },
        },
      },
      render: (_args, value) => [
        { type: "text", text: `${value.deleted ? "Deleted" : "Not deleted"} ${value.name}; device directories were left untouched` },
      ],
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      if (args.confirm !== true) throw new Error("pass confirm: true to delete a workspace");
      const root = await storeRoot(config);
      const definition = await requireDefinition(root, args.workspace);
      if (runtime.workspaceHasBindings(definition.workspaceId)) {
        throw new Error(
          "workspace has bound sessions or schedules; archive it instead of deleting its trust root",
        );
      }
      const dir = workspaceDir(root, definition.workspaceId);
      await rm(dir, { recursive: true, force: true });
      return { workspaceId: definition.workspaceId, name: definition.name, trustRoot: dir, deleted: true };
    },
  });

  ctx.effect(
    () =>
      ctx.commands.register({
        name: "ws-new",
        description: "按名称创建工作区：/ws-new <名称>",
        input: { hint: "<名称>" },
        handler: async (invocation) => {
          const label = invocation.rawInput.trim();
          if (label === "") return { kind: "error", text: "Usage: /ws-new <name>" };
          try {
            const root = await storeRoot(config);
            const existing = (await readAll(root)).find((entry) => entry.name === label);
            if (existing !== undefined) {
              return {
                kind: "success",
                text: `Workspace ${existing.name} already exists (${existing.workspaceId}); ${existing.roots.length} directories`,
              };
            }
            const definition = {
              version: 2,
              workspaceId: newWorkspaceId(),
              name: checkedName(label),
              tenant: config.tenant,
              preset: config.preset,
              cloudRoots: [runtime.service.defaultCloudRoot()],
              roots: [],
              createdAt: new Date().toISOString(),
            };
            await writeDefinition(root, definition);
            return {
              kind: "success",
              text: `Created workspace ${definition.name} (${definition.workspaceId}); add directories with /ws-root ${definition.name} add <device>:<path>`,
            };
          } catch (error) {
            return { kind: "error", text: `${error instanceof Error ? error.message : String(error)}` };
          }
        },
      }),
    "workspace /ws-new",
  );

  ctx.effect(
    () =>
      ctx.commands.register({
        name: "ws-root",
        description: "查看或添加工作区可达目录：/ws-root <工作区> | /ws-root <工作区> add <设备>:<路径> [rw|ro] [角色] [名称]",
        input: { hint: "<工作区> [add <设备>:<路径> [rw|ro] [角色] [名称]]" },
        handler: async (invocation) => {
          const parts = invocation.rawInput.trim().split(/\s+/).filter(Boolean);
          try {
            const root = await storeRoot(config);
            if (parts.length === 0) throw new Error("Usage: /ws-root <workspace> [add <device>:<path> [rw|ro] [role] [name]]");
            const definition = await requireDefinition(root, parts[0]);
            if (parts.length === 1) {
              if (definition.roots.length === 0) return { kind: "success", text: `${definition.name}: no reachable directories yet` };
              const list = definition.roots
                .map((entry) => `  ${entry.name ?? "-"}  ${entry.role}/${entry.mode}  ${entry.device}:${entry.path}`)
                .join("\n");
              return { kind: "success", text: `${definition.name} (${definition.roots.length})\n${list}` };
            }
            if (parts[1] !== "add") throw new Error("Usage: /ws-root <workspace> add <device>:<path> [rw|ro] [role] [name]");
            const location = parts[2] ?? "";
            const separator = location.indexOf(":");
            if (separator <= 0) throw new Error("expect device:path, for example example-pc:/srv/acme-api");
            const entry = normalizeRoot({
              device: location.slice(0, separator),
              path: location.slice(separator + 1),
              mode: parts[3],
              role: parts[4],
              name: parts[5],
            });
            const { changed } = attachRoot(definition, entry);
            if (changed) await writeDefinition(root, definition);
            return {
              kind: "success",
              text: `${changed ? "Added" : "Already recorded"} ${entry.device}:${entry.path}; ${definition.roots.length} directories`,
            };
          } catch (error) {
            return { kind: "error", text: `${error instanceof Error ? error.message : String(error)}` };
          }
        },
      }),
    "workspace /ws-root",
  );
}

export { apply, inject, name, resolveRoot, readConfig };
