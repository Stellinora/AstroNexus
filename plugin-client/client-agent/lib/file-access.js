/**
 * Device-side file-tool access classification for the cloud approval bridge.
 *
 * The DSH sandbox already decides writes; this module adds the target paths that
 * the cloud owner needs to see for file approvals, and lets the local agent
 * require cloud approval for file reads outside the task's workspace roots.
 * Only the built-in file tools are classified. Shell/code escapes and plugin
 * tools remain outside this boundary.
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";

const READ_TOOLS = new Set(["read", "read_image"]);
const WRITE_TOOLS = new Set(["write", "edit", "apply_patch"]);
const PATCH_FILE_HEADER = /^\*\*\* (?:Add File|Update File|Delete File): (.*)$/;
const PATCH_MOVE_HEADER = /^\*\*\* Move to: (.*)$/;

function realpathIfPresent(path) {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function canonicalPath(value, cwd) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const raw = value.trim();
  const base = typeof cwd === "string" && cwd !== "" ? cwd : undefined;
  const resolved = isAbsolute(raw) ? resolve(raw) : base === undefined ? undefined : resolve(base, raw);
  if (resolved === undefined) return undefined;
  return realpathIfPresent(resolved) ?? resolved;
}

/**
 * File paths named by a DSH apply_patch input. Best-effort: a malformed input
 * simply contributes no targets, and the approval falls back to the old scope.
 */
function patchTargets(input) {
  if (typeof input !== "string") return [];
  const targets = [];
  for (const line of input.split(/\r?\n/)) {
    if (!line.startsWith("*** ")) continue;
    if (line === "*** Begin Patch" || line === "*** End Patch" || line === "*** End of File") continue;
    const file = PATCH_FILE_HEADER.exec(line);
    if (file !== null) {
      const target = (file[1] ?? "").trim();
      if (target !== "") targets.push(target);
      continue;
    }
    const move = PATCH_MOVE_HEADER.exec(line);
    if (move !== null) {
      const target = (move[1] ?? "").trim();
      if (target !== "") targets.push(target);
    }
  }
  return targets;
}

/**
 * Classify one tool call.
 * @param toolName - DSH tool name.
 * @param args - parsed tool arguments.
 * @param cwd - task working directory used to resolve relative paths.
 * @returns `{ mode: "read" | "write", toolName, targets }` or undefined for non-file tools.
 */
export function fileAccessForTool(toolName, args, cwd) {
  if (!READ_TOOLS.has(toolName) && !WRITE_TOOLS.has(toolName)) return undefined;
  const record = args !== null && typeof args === "object" && !Array.isArray(args) ? args : undefined;
  const mode = READ_TOOLS.has(toolName) ? "read" : "write";
  let rawTargets = [];
  if (toolName === "apply_patch") {
    rawTargets = patchTargets(record?.input);
  } else {
    const filePath = record?.file_path;
    if (typeof filePath === "string" && filePath.trim() !== "") rawTargets = [filePath];
  }
  const targets = [...new Set(rawTargets.map((value) => canonicalPath(value, cwd)).filter((value) => value !== undefined))];
  if (targets.length === 0) return undefined;
  return { mode, toolName, targets };
}

function insideRoot(root, target) {
  const caseInsensitive = process.platform === "win32";
  const normalizedRoot = caseInsensitive ? root.toLowerCase() : root;
  const normalizedTarget = caseInsensitive ? target.toLowerCase() : target;
  if (normalizedTarget === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedTarget.startsWith(prefix);
}

/**
 * Every local root the task may read without a cloud question: the task root,
 * configured allowedRoots, and the platform temporary area. The process temp
 * allowance matches DSH's workspace-write sandbox exception.
 */
export function readRootsForTask(cwd, allowedRoots = []) {
  const roots = [];
  const add = (value) => {
    if (typeof value !== "string" || value.trim() === "") return;
    const raw = value.trim();
    if (!isAbsolute(raw)) return;
    roots.push(realpathIfPresent(raw) ?? resolve(raw));
  };
  add(cwd);
  if (Array.isArray(allowedRoots)) {
    for (const root of allowedRoots) add(root);
  }
  add(tmpdir());
  if (process.platform !== "win32") add("/tmp");
  return [...new Set(roots)];
}

/** Targets that are outside every allowed root. */
export function targetsOutsideRoots(targets, roots) {
  if (!Array.isArray(targets) || !Array.isArray(roots)) return [];
  return targets.filter((target) => !roots.some((root) => insideRoot(root, target)));
}
