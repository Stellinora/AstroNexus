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
 * canonicalize the roots and target first through the helpers below so a symlink cannot
 * turn an in-root path into an escape; device targets stay lexical because the device owns
 * the real path and validates it again locally.
 */
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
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

const MAX_CANONICALIZE_DEPTH = 4096;

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Resolve the existing prefix of a local path through realpath and re-attach a missing tail.
 * A symlinked ancestor therefore cannot make an apparently in-root target escape the root.
 * Returns undefined for a relative path or a path that cannot be inspected (permission
 * error, unexpected failure), so callers fail closed instead of using an unverified target.
 */
export async function canonicalizeWorkspacePath(value: unknown): Promise<string | undefined> {
  const style = workspacePathStyle(value);
  if (style === undefined) return undefined;
  const raw = value as string;
  const path = style === "win32" ? win32 : posix;
  let current = path.resolve(raw);
  const tail: string[] = [];
  for (let depth = 0; depth < MAX_CANONICALIZE_DEPTH; depth += 1) {
    try {
      const real = await realpath(current);
      return path.join(real, ...tail.reverse());
    } catch (error) {
      const code = errnoCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
      const parent = path.dirname(current);
      if (parent === current) return path.normalize(raw);
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return undefined;
}

/**
 * Synchronous counterpart of {@link canonicalizeWorkspacePath}. Session creation can veto a
 * synchronous `session/created` listener, so it must verify the target without yielding.
 */
export function canonicalizeWorkspacePathSync(value: unknown): string | undefined {
  const style = workspacePathStyle(value);
  if (style === undefined) return undefined;
  const raw = value as string;
  const path = style === "win32" ? win32 : posix;
  let current = path.resolve(raw);
  const tail: string[] = [];
  for (let depth = 0; depth < MAX_CANONICALIZE_DEPTH; depth += 1) {
    try {
      const real = realpathSync(current);
      return path.join(real, ...tail.reverse());
    } catch (error) {
      const code = errnoCode(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
      const parent = path.dirname(current);
      if (parent === current) return path.normalize(raw);
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return undefined;
}

/** Canonicalize every configured root; an unreadable or relative entry makes the list unusable. */
export async function canonicalizeWorkspaceRoots(
  roots: readonly string[],
): Promise<string[] | undefined> {
  const canonical: string[] = [];
  for (const root of roots) {
    const resolved = await canonicalizeWorkspacePath(root);
    if (resolved === undefined) return undefined;
    canonical.push(resolved);
  }
  return canonical;
}

/** Synchronous counterpart of {@link canonicalizeWorkspaceRoots}. */
export function canonicalizeWorkspaceRootsSync(
  roots: readonly string[],
): string[] | undefined {
  const canonical: string[] = [];
  for (const root of roots) {
    const resolved = canonicalizeWorkspacePathSync(root);
    if (resolved === undefined) return undefined;
    canonical.push(resolved);
  }
  return canonical;
}
