/**
 * Identity-domain workspace-root policy.
 *
 * `workspaceRoots` entries are absolute filesystem paths, not workspace ids or virtual
 * target references. A domain with a non-empty list only admits a session directory or
 * device target that is the same path as one of its roots or lies below it. A relative,
 * empty or otherwise unresolvable entry makes the whole list unusable: callers must fail
 * closed rather than silently ignore an entry they cannot interpret.
 *
 * Containment is purely lexical. Cloud callers that can touch the local filesystem
 * canonicalize the roots and target first (see the identity owner routes) so a symlink
 * cannot turn an in-root path into an escape; device targets stay lexical because the
 * device owns the real path and validates it again locally.
 */
import { posix, win32 } from "node:path";

export type WorkspacePathStyle = "posix" | "win32";

/**
 * Identify the absolute-path convention of one root or target.
 * @returns `posix` for `/...`, `win32` for `C:\...`/`C:/...` or a UNC path, else undefined.
 */
export function workspacePathStyle(value: unknown): WorkspacePathStyle | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  if (/^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value)) return "win32";
  if (value.startsWith("/")) return "posix";
  return undefined;
}

/** True for an absolute POSIX or Windows path. */
export function isAbsoluteWorkspacePath(value: unknown): boolean {
  return workspacePathStyle(value) !== undefined;
}

function normalizeWorkspacePath(value: string, style: WorkspacePathStyle): string {
  if (style === "win32") return win32.resolve(value).toLowerCase();
  return posix.resolve(value);
}

/**
 * True when `target` is `root` itself or lies below it.
 * A relative root/target, or paths from different conventions, never match.
 */
export function workspacePathWithin(root: string, target: string): boolean {
  const rootStyle = workspacePathStyle(root);
  const targetStyle = workspacePathStyle(target);
  if (rootStyle === undefined || targetStyle === undefined || rootStyle !== targetStyle) {
    return false;
  }
  const path = rootStyle === "win32" ? win32 : posix;
  const normalizedRoot = normalizeWorkspacePath(root, rootStyle);
  const normalizedTarget = normalizeWorkspacePath(target, targetStyle);
  if (normalizedRoot === normalizedTarget) return true;
  const relative = path.relative(normalizedRoot, normalizedTarget);
  return (
    relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  );
}

/** False when any entry cannot be interpreted as an absolute path. */
export function workspaceRootsUsable(roots: readonly string[]): boolean {
  return roots.every((root) => isAbsoluteWorkspacePath(root));
}

/**
 * True when a target is inside at least one root. An unusable list matches nothing, so an
 * owner typo cannot widen access and callers fail closed.
 */
export function targetWithinWorkspaceRoots(roots: readonly string[], target: string): boolean {
  if (!workspaceRootsUsable(roots)) return false;
  return roots.some((root) => workspacePathWithin(root, target));
}
