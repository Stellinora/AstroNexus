/**
 * AstroNexus file permission policy for the chat / plan / build modes.
 *
 * The model is intentionally small:
 *
 *   - a workspace is a set of device directories; the mode decides whether
 *     workspace roots are read-only or per-root writable;
 *   - the cloud output directory (the session working directory) and cloud
 *     temporary areas are writable in every mode;
 *   - anything outside those areas is request-only and is not decided here
 *     (DSH sandbox escalation / the AstroNexus permission channel own that).
 *
 * The helpers below answer two path questions: may this single-file write tool
 * call target a cloud output or temporary location while the session is in chat
 * or plan, and which file reads/search paths fall outside the cloud session
 * workspace and temporary areas. Build-mode writes stay with DSH's sandbox and
 * the future permission channel.
 */
import { tmpdir } from "node:os";
import { posix, win32 } from "node:path";

import {
  canonicalizeWorkspacePathSync,
  workspacePathStyle,
  workspacePathWithin,
} from "../identity/workspace-roots.ts";

/** Modes that carry the AstroNexus file policy. */
export type FileMode = "chat" | "plan" | "build";

export const FILE_MODES: readonly FileMode[] = Object.freeze(["chat", "plan", "build"]);

/** One access answer for a file zone. */
export type FileAccess = "ro" | "rw" | "per-root" | "request";

/** The mode table: cloud output/temp are writable, roots follow the mode, outside is request-only. */
export interface ModeFilePolicy {
  readonly workspaceRoots: "ro" | "per-root";
  readonly cloudOutput: "rw";
  readonly cloudTemp: "rw";
  readonly outside: "request";
}

export const MODE_FILE_POLICY: Readonly<Record<FileMode, ModeFilePolicy>> = Object.freeze({
  chat: Object.freeze({
    workspaceRoots: "ro",
    cloudOutput: "rw",
    cloudTemp: "rw",
    outside: "request",
  }),
  plan: Object.freeze({
    workspaceRoots: "ro",
    cloudOutput: "rw",
    cloudTemp: "rw",
    outside: "request",
  }),
  build: Object.freeze({
    workspaceRoots: "per-root",
    cloudOutput: "rw",
    cloudTemp: "rw",
    outside: "request",
  }),
});

/** Resolve the mode table entry; unknown modes fail closed. */
export function filePolicyForMode(mode: unknown): ModeFilePolicy | undefined {
  return typeof mode === "string" && Object.hasOwn(MODE_FILE_POLICY, mode)
    ? MODE_FILE_POLICY[mode as FileMode]
    : undefined;
}

/**
 * Project-level permissions. This is the limited non-file capability set agreed
 * for the permission model; the catalog is the single vocabulary used by policy
 * and docs (`key.issue`, `network`, `remote.write`). `secret.use` is deliberately
 * deferred until the product grants external service credentials.
 */
export const PROJECT_PERMISSION_NAMES = Object.freeze(["key.issue", "network", "remote.write"] as const);

export type ProjectPermissionName = (typeof PROJECT_PERMISSION_NAMES)[number];

export interface ProjectPermissionSpec {
  readonly description: string;
  /** Expected project default until the product exposes per-project configuration. */
  readonly defaultPolicy: "automatic" | "allow" | "ask" | "deny";
  readonly risk: "low" | "medium" | "high";
}

export const PROJECT_PERMISSIONS: Readonly<Record<ProjectPermissionName, ProjectPermissionSpec>> = Object.freeze({
  "key.issue": Object.freeze({
    description:
      "Issue a short-lived model credential for this project; provider/model scope and TTL are fixed by policy and the runtime triggers it only when no local key is usable. Models and tools cannot request or approve it.",
    defaultPolicy: "automatic",
    risk: "medium",
  }),
  network: Object.freeze({
    description: "Allow outbound network access from the project's agent environment.",
    defaultPolicy: "allow",
    risk: "medium",
  }),
  "remote.write": Object.freeze({
    description:
      "Allow externally persistent writes such as git push, opening pull requests, publishing packages or sending messages.",
    defaultPolicy: "ask",
    risk: "high",
  }),
});

/** True for a known project permission name. */
export function isProjectPermissionName(value: unknown): value is ProjectPermissionName {
  return typeof value === "string" && (PROJECT_PERMISSION_NAMES as readonly string[]).includes(value);
}

/** The default outside-workspace request is read-only; write access must explain itself. */
export type OutsideRequestMode = "ro" | "rw";

export const OUTSIDE_REQUEST_DEFAULT_MODE: OutsideRequestMode = "ro";

export const MAX_OUTSIDE_REASON_CHARS = 500;

export type OutsideRequestValidation =
  | { readonly ok: true; readonly mode: OutsideRequestMode; readonly reason: string }
  | {
      readonly ok: false;
      readonly code:
        | "OUTSIDE_REQUEST_INVALID_MODE"
        | "OUTSIDE_RW_REASON_REQUIRED"
        | "OUTSIDE_REASON_TOO_LONG";
      readonly message: string;
    };

/**
 * Validate an outside-workspace access request. An omitted mode means `ro`;
 * `rw` requires a non-empty machine/owner-readable reason.
 */
export function validateOutsideRequest(input: unknown): OutsideRequestValidation {
  const record = typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  const rawMode = record.mode === undefined ? OUTSIDE_REQUEST_DEFAULT_MODE : record.mode;
  if (rawMode !== "ro" && rawMode !== "rw") {
    return {
      ok: false,
      code: "OUTSIDE_REQUEST_INVALID_MODE",
      message: "outside access mode must be ro or rw",
    };
  }
  const rawReason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (rawMode === "rw" && rawReason === "") {
    return {
      ok: false,
      code: "OUTSIDE_RW_REASON_REQUIRED",
      message: "write access outside the workspace requires a reason",
    };
  }
  if (rawReason.length > MAX_OUTSIDE_REASON_CHARS) {
    return {
      ok: false,
      code: "OUTSIDE_REASON_TOO_LONG",
      message: `outside access reason may contain at most ${String(MAX_OUTSIDE_REASON_CHARS)} characters`,
    };
  }
  return { ok: true, mode: rawMode, reason: rawReason };
}

/** Tools that write one UTF-8 file through a `file_path` argument. */
const WRITE_TOOLS = Object.freeze(["write", "edit"]);

/** Read/search tools whose file targets are exercised by the cloud read guard. */
const READ_TOOLS = Object.freeze(["read", "read_image", "glob", "grep"]);

const PATCH_FILE_HEADER = /^\*\*\* (?:Add File|Update File|Delete File): (.*)$/;
const PATCH_MOVE_HEADER = /^\*\*\* Move to: (.*)$/;

/**
 * Parse every file target out of a DSH `apply_patch` input. The patch format
 * prefixes content lines (`+`, `-`, ` `), so a line starting with `*** ` is a
 * directive. Unknown directives, an empty path, or a missing Begin/End/target
 * makes the whole patch unreviewable and therefore fail closed.
 */
function patchWriteTargets(input: string): readonly string[] | undefined {
  const targets: string[] = [];
  let begin = false;
  let end = false;
  for (const line of input.split(/\r?\n/)) {
    if (!line.startsWith("*** ")) continue;
    if (line === "*** Begin Patch") {
      begin = true;
      continue;
    }
    if (line === "*** End Patch") {
      end = true;
      continue;
    }
    if (line === "*** End of File") continue;
    const file = PATCH_FILE_HEADER.exec(line);
    if (file) {
      const target = (file[1] ?? "").trim();
      if (target === "") return undefined;
      targets.push(target);
      continue;
    }
    const move = PATCH_MOVE_HEADER.exec(line);
    if (move) {
      const target = (move[1] ?? "").trim();
      if (target === "") return undefined;
      targets.push(target);
      continue;
    }
    return undefined;
  }
  if (!begin || !end || targets.length === 0) return undefined;
  return targets;
}

/**
 * Raw target paths for the file-write tools the mode guard can reason about:
 * `write`/`edit` through `file_path`, and every target of an `apply_patch`.
 */
export function fileWriteTargets(toolName: string, args: unknown): readonly string[] | undefined {
  const record = typeof args === "object" && args !== null && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
  if (WRITE_TOOLS.includes(toolName)) {
    const filePath = record?.file_path;
    if (typeof filePath !== "string" || filePath.trim() === "") return undefined;
    return [filePath];
  }
  if (toolName === "apply_patch") {
    const input = record?.input;
    if (typeof input !== "string") return undefined;
    return patchWriteTargets(input);
  }
  return undefined;
}

/**
 * Raw target paths for the file read/search tools. `read`/`read_image` name a
 * file in `file_path`; `glob`/`grep` name an optional directory or file in
 * `path`, and an omitted value means the session workspace (no outside target).
 * Shell, code, plugin tools and other read surfaces are not classified here.
 */
export function fileReadTargets(toolName: string, args: unknown): readonly string[] | undefined {
  const record = typeof args === "object" && args !== null && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
  if (!READ_TOOLS.includes(toolName)) return undefined;
  const target = toolName === "glob" || toolName === "grep" ? record?.path : record?.file_path;
  if (typeof target !== "string" || target.trim() === "") return undefined;
  return [target];
}

function resolveTarget(value: string, cwd: string | undefined): string | undefined {
  if (workspacePathStyle(value) !== undefined) return value;
  if (typeof cwd !== "string" || cwd === "" || workspacePathStyle(cwd) === undefined) return undefined;
  const style = workspacePathStyle(cwd);
  return (style === "win32" ? win32 : posix).resolve(cwd, value);
}

function canonicalRoots(roots: readonly string[]): string[] {
  const canonical = [];
  for (const root of roots) {
    const resolved = canonicalizeWorkspacePathSync(root);
    if (resolved !== undefined) canonical.push(resolved);
  }
  return [...new Set(canonical)];
}

export interface FileAccessRoots {
  /** Session working directory: the cloud output/deliverable area. */
  readonly cwd?: string;
  /** Extra cloud output directories (configured by the deployment). */
  readonly outputRoots?: readonly string[];
  /** Extra temporary areas (configured by the deployment). */
  readonly tempRoots?: readonly string[];
  /** Platform temporary root; defaults to os.tmpdir(). */
  readonly platformTemp?: string;
}

function temporaryRoots(context: FileAccessRoots): string[] {
  const roots = [];
  for (const root of context.tempRoots ?? []) roots.push(root);
  const platformTemp = context.platformTemp ?? tmpdir();
  roots.push(platformTemp);
  if (workspacePathStyle(platformTemp) === "posix") roots.push("/tmp");
  return roots;
}

function outputRoots(context: FileAccessRoots): string[] {
  const roots = [];
  if (typeof context.cwd === "string" && context.cwd !== "") roots.push(context.cwd);
  for (const root of context.outputRoots ?? []) roots.push(root);
  return roots;
}

export interface ModeWriteContext extends FileAccessRoots {
  readonly mode: FileMode;
}

/**
 * Whether a file tool call may write while the mode is chat or plan.
 *
 * `write`, `edit`, and every target of an `apply_patch` are handled here; the
 * mode guard still denies the shell, code, workspace, memory and delegation
 * surfaces in these modes. Targets must resolve (including symlinked
 * ancestors) inside the cloud output directory or a temporary area. Build mode
 * returns true because DSH sandbox plus the outside-access channel own its
 * path decision.
 */
export function modeAllowsFileWrite(toolName: string, args: unknown, context: ModeWriteContext): boolean {
  if (context.mode === "build") return true;
  if (context.mode !== "chat" && context.mode !== "plan") return false;
  const targets = fileWriteTargets(toolName, args);
  if (targets === undefined || targets.length === 0) return false;
  const outputs = canonicalRoots(outputRoots(context));
  const temps = canonicalRoots(temporaryRoots(context));
  if (outputs.length === 0 && temps.length === 0) return false;
  for (const target of targets) {
    const resolved = resolveTarget(target, context.cwd);
    if (resolved === undefined) return false;
    const canonical = canonicalizeWorkspacePathSync(resolved);
    if (canonical === undefined) return false;
    const allowed = outputs.some((root) => workspacePathWithin(root, canonical))
      || temps.some((root) => workspacePathWithin(root, canonical));
    if (!allowed) return false;
  }
  return true;
}

/**
 * Which read/search targets resolve outside the cloud session workspace (cwd)
 * and temporary areas. Paths are canonicalized (including symlinked ancestors);
 * a target that cannot be resolved fails closed by being returned as outside.
 * The cloud DSH guard turns this list into an owner approval request.
 */
export function fileReadPathsOutside(
  targets: readonly string[],
  context: FileAccessRoots,
): readonly string[] {
  if (!Array.isArray(targets) || targets.length === 0) return [];
  const outputs = canonicalRoots(outputRoots(context));
  const temps = canonicalRoots(temporaryRoots(context));
  const outside: string[] = [];
  for (const target of targets) {
    if (typeof target !== "string" || target.trim() === "") continue;
    const raw = target.trim();
    const resolved = resolveTarget(raw, context.cwd);
    if (resolved === undefined) {
      outside.push(raw);
      continue;
    }
    const canonical = canonicalizeWorkspacePathSync(resolved);
    if (canonical === undefined) {
      outside.push(resolved);
      continue;
    }
    const allowed = outputs.some((root) => workspacePathWithin(root, canonical))
      || temps.some((root) => workspacePathWithin(root, canonical));
    if (!allowed) outside.push(canonical);
  }
  return outside;
}
