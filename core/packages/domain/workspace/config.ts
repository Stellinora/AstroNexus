import {
  WORKSPACE_APPROVAL_POLICIES,
  WORKSPACE_BINDING_SOURCES,
  WORKSPACE_ROLES,
  WORKSPACE_ROOT_MODES,
  WORKSPACE_SERVICE_POLICIES,
  RESERVED_QUARANTINE_WORKSPACE_ID,
} from "./contracts.ts";
import type {
  WorkspaceApprovalPolicy,
  WorkspaceBindingSource,
  WorkspaceDefinition,
  WorkspaceRoot,
  WorkspaceRootMode,
  WorkspaceRootRole,
  WorkspaceServicePolicy,
  WorkspaceToolsConfig,
} from "./contracts.ts";
import {
  isAbsoluteWorkspacePath,
} from "../identity/workspace-roots.ts";

const WORKSPACE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const MAX_WORKSPACE_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 120;
const MAX_LABEL_LENGTH = 200;
const MAX_TENANT_LENGTH = 200;
const MAX_PRESET_LENGTH = 128;
const MAX_PATH_LENGTH = 4_096;
const MAX_ROOT_NAME_LENGTH = 64;
const MAX_ROOT_COUNT = 256;
const MAX_CLOUD_ROOTS = 128;
const MAX_TOOLS = 512;
const MAX_TOOL_NAME_LENGTH = 128;

const ROLE_SET = new Set<string>(WORKSPACE_ROLES);
const MODE_SET = new Set<string>(WORKSPACE_ROOT_MODES);
const APPROVAL_SET = new Set<string>(WORKSPACE_APPROVAL_POLICIES);
const SERVICE_POLICY_SET = new Set<string>(WORKSPACE_SERVICE_POLICIES);
const SOURCE_SET = new Set<string>(WORKSPACE_BINDING_SOURCES);

/** True for a syntactically valid workspace id usable as one trust-root folder. */
export function isValidWorkspaceId(value: unknown): value is string {
  return (
    typeof value === "string"
    && value.length > 0
    && value.length <= MAX_WORKSPACE_ID_LENGTH
    && WORKSPACE_ID_PATTERN.test(value)
  );
}

export function isReservedWorkspaceId(value: string): boolean {
  return value === RESERVED_QUARANTINE_WORKSPACE_ID;
}

export function normalizeWorkspaceBindingSource(value: unknown): WorkspaceBindingSource {
  return typeof value === "string" && SOURCE_SET.has(value)
    ? (value as WorkspaceBindingSource)
    : "unknown";
}

export function isValidApprovalPolicy(value: unknown): value is WorkspaceApprovalPolicy {
  return typeof value === "string" && APPROVAL_SET.has(value);
}

export function isValidServicePolicy(value: unknown): value is WorkspaceServicePolicy {
  return typeof value === "string" && SERVICE_POLICY_SET.has(value);
}

export function normalizeWorkspaceName(value: unknown): string {
  if (typeof value !== "string") throw new Error("a workspace name is required");
  const name = value.trim();
  if (name === "") throw new Error("a workspace name is required");
  if (name.length > MAX_NAME_LENGTH) throw new Error("the workspace name is too long");
  if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
    throw new Error(`"${name}" is not a folder name; use a single path segment`);
  }
  return name;
}

export function normalizeWorkspaceRoot(raw: unknown, field = "root"): WorkspaceRoot {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${field} must be an object`);
  }
  const source = raw as Record<string, unknown>;
  const device = typeof source.device === "string" ? source.device.trim() : "";
  if (device === "") throw new Error(`${field}.device is required`);
  if (device === "cloud") {
    throw new Error(
      `${field}.device cannot be "cloud"; the cloud is the trust root, not an accessible directory`,
    );
  }
  const path = typeof source.path === "string" ? source.path.trim() : "";
  if (path === "") throw new Error(`${field}.path is required`);
  if (!isAbsoluteWorkspacePath(path)) {
    throw new Error(`${field}.path must be an absolute path`);
  }
  if (path.length > MAX_PATH_LENGTH) throw new Error(`${field}.path is too long`);
  const role = typeof source.role === "string" ? source.role.trim() : "primary";
  if (!ROLE_SET.has(role)) {
    throw new Error(`${field}.role is invalid; use one of ${WORKSPACE_ROLES.join(", ")}`);
  }
  const mode = typeof source.mode === "string" ? source.mode.trim() : "rw";
  if (!MODE_SET.has(mode)) {
    throw new Error(`${field}.mode is invalid; use one of ${WORKSPACE_ROOT_MODES.join(", ")}`);
  }
  const alias = typeof source.name === "string" ? source.name.trim() : "";
  if (alias !== "" && !/^[A-Za-z0-9._-]{1,64}$/.test(alias)) {
    throw new Error(`${field}.name is invalid; use letters, digits, dot, dash, or underscore`);
  }
  if (alias.length > MAX_ROOT_NAME_LENGTH) throw new Error(`${field}.name is too long`);
  return {
    device,
    path,
    role: role as WorkspaceRootRole,
    mode: mode as WorkspaceRootMode,
    ...(alias === "" ? {} : { name: alias }),
  };
}

function normalizeStringList(
  value: unknown,
  field: string,
  maxItems: number,
  maxLength: number,
): readonly string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.length > maxItems) throw new Error(`${field} has too many items`);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") throw new Error(`${field} must contain strings`);
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    if (trimmed.length > maxLength) throw new Error(`${field} contains an item that is too long`);
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeOptionalText(
  value: unknown,
  fallback: string,
  maxLength: number,
  field: string,
): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  if (trimmed.length > maxLength) throw new Error(`${field} is too long`);
  return trimmed;
}

function normalizeBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
  return value;
}

function normalizeNullablePreset(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > MAX_PRESET_LENGTH) throw new Error(`${field} is too long`);
  return trimmed;
}

function normalizeApprovalPolicy(value: unknown, field: string): WorkspaceApprovalPolicy | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isValidApprovalPolicy(value)) {
    throw new Error(`${field} must be one of ${WORKSPACE_APPROVAL_POLICIES.join(", ")}`);
  }
  return value;
}

function normalizeServicePolicy(
  value: unknown,
  fallback: WorkspaceServicePolicy,
  field: string,
): WorkspaceServicePolicy {
  if (value === undefined || value === null || value === "") return fallback;
  if (!isValidServicePolicy(value)) {
    throw new Error(`${field} must be one of ${WORKSPACE_SERVICE_POLICIES.join(", ")}`);
  }
  return value;
}

function normalizeTools(value: unknown, field: string): WorkspaceToolsConfig {
  if (value === undefined || value === null) return { allow: [], deny: [] };
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  const source = value as Record<string, unknown>;
  const allow = normalizeStringList(
    source.allow,
    `${field}.allow`,
    MAX_TOOLS,
    MAX_TOOL_NAME_LENGTH,
  );
  const deny = normalizeStringList(
    source.deny,
    `${field}.deny`,
    MAX_TOOLS,
    MAX_TOOL_NAME_LENGTH,
  );
  const overlap = allow.find((tool) => deny.includes(tool));
  if (overlap !== undefined) {
    throw new Error(`${field} lists ${overlap} in both allow and deny`);
  }
  return { allow, deny };
}

/**
 * Normalize one workspace definition.
 *
 * v1 was the historical device-root-only format and remains readable. A v1
 * definition with no cloud roots keeps the old “no cloud-cwd restriction”
 * behavior; v2 requires at least one absolute cloud root. Policy fields present
 * in either version are honored, so a manual edit cannot silently disappear.
 */
export function normalizeWorkspaceDefinition(raw: unknown, field = "workspace"): WorkspaceDefinition {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${field} must be an object`);
  }
  const source = raw as Record<string, unknown>;
  const versionRaw = source.version === undefined ? 1 : source.version;
  if (versionRaw !== 1 && versionRaw !== 2) {
    throw new Error(`${field}.version must be 1 or 2`);
  }
  const version = versionRaw as 1 | 2;
  const workspaceId = typeof source.workspaceId === "string" ? source.workspaceId.trim() : "";
  if (!isValidWorkspaceId(workspaceId)) {
    throw new Error(`${field}.workspaceId is invalid: ${String(source.workspaceId)}`);
  }
  if (isReservedWorkspaceId(workspaceId)) {
    throw new Error(`${field}.workspaceId is reserved: ${workspaceId}`);
  }
  const name = normalizeWorkspaceName(source.name);
  const rawRoots = source.roots;
  if (rawRoots !== undefined && !Array.isArray(rawRoots)) {
    throw new Error(`${field}.roots must be an array`);
  }
  if (Array.isArray(rawRoots) && rawRoots.length > MAX_ROOT_COUNT) {
    throw new Error(`${field}.roots has too many items`);
  }
  const roots: WorkspaceRoot[] = [];
  const seenRoots = new Set<string>();
  const seenRootNames = new Set<string>();
  for (const [index, entry] of (rawRoots ?? []).entries()) {
    const root = normalizeWorkspaceRoot(entry, `${field}.roots[${index}]`);
    const key = `${root.device}\u0000${root.path}`;
    if (seenRoots.has(key)) continue;
    if (root.name !== undefined) {
      if (seenRootNames.has(root.name)) {
        throw new Error(`${field}.roots uses the name "${root.name}" more than once`);
      }
      seenRootNames.add(root.name);
    }
    seenRoots.add(key);
    roots.push(root);
  }
  const cloudRootsRaw = normalizeStringList(
    source.cloudRoots,
    `${field}.cloudRoots`,
    MAX_CLOUD_ROOTS,
    MAX_PATH_LENGTH,
  );
  for (const [index, root] of cloudRootsRaw.entries()) {
    if (!isAbsoluteWorkspacePath(root)) {
      throw new Error(`${field}.cloudRoots[${index}] must be an absolute path`);
    }
  }
  if (version === 2 && cloudRootsRaw.length === 0) {
    throw new Error(`${field}.cloudRoots must contain at least one absolute path for a v2 workspace`);
  }
  const tools = normalizeTools(source.tools, `${field}.tools`);
  const permissionPreset = normalizeNullablePreset(
    source.permissionPreset,
    `${field}.permissionPreset`,
  );
  const approvalPolicy = normalizeApprovalPolicy(
    source.approvalPolicy,
    `${field}.approvalPolicy`,
  );
  const network = normalizeServicePolicy(
    source.network,
    "allow",
    `${field}.network`,
  );
  const keyIssue = normalizeServicePolicy(
    source.keyIssue,
    "allow",
    `${field}.keyIssue`,
  );
  const archived = normalizeBoolean(source.archived, false, `${field}.archived`);
  return Object.freeze({
    version,
    workspaceId,
    name,
    tenant: normalizeOptionalText(source.tenant, "", MAX_TENANT_LENGTH, `${field}.tenant`),
    preset: normalizeOptionalText(source.preset, "", MAX_PRESET_LENGTH, `${field}.preset`),
    cloudRoots: Object.freeze(cloudRootsRaw),
    roots: Object.freeze(roots),
    tools: Object.freeze({
      allow: Object.freeze(tools.allow),
      deny: Object.freeze(tools.deny),
    }),
    permissionPreset,
    approvalPolicy,
    network,
    keyIssue,
    archived,
    createdAt: normalizeTimestamp(source.createdAt, `${field}.createdAt`),
    updatedAt: normalizeTimestamp(source.updatedAt, `${field}.updatedAt`),
  });
}

function normalizeTimestamp(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return trimmed;
}

export function workspacePolicyOf(definition: WorkspaceDefinition): {
  readonly permissionPreset: string | null;
  readonly approvalPolicy: WorkspaceApprovalPolicy | null;
  readonly tools: WorkspaceToolsConfig;
  readonly network: WorkspaceServicePolicy;
  readonly keyIssue: WorkspaceServicePolicy;
} {
  return Object.freeze({
    permissionPreset: definition.permissionPreset,
    approvalPolicy: definition.approvalPolicy,
    tools: definition.tools,
    network: definition.network,
    keyIssue: definition.keyIssue,
  });
}

/** Count how many fields differ from the legacy v1 shape; used to decide an upgrade. */
export function hasV2PolicyFields(raw: Record<string, unknown>): boolean {
  return ["cloudRoots", "tools", "permissionPreset", "approvalPolicy", "network", "keyIssue"]
    .some((key) => raw[key] !== undefined);
}
