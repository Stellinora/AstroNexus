import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  fileAccessForTool,
  readRootsForTask,
  targetsOutsideRoots,
} from "../lib/file-access.js";

test("fileAccessForTool classifies built-in file tools and resolves targets", () => {
  const tree = mkdtempSync(join(tmpdir(), "astronexus-file-access-"));
  try {
    const nested = join(tree, "nested");
    mkdirSync(nested);
    writeFileSync(join(tree, "report.md"), "hello");
    assert.deepEqual(fileAccessForTool("read", { file_path: "report.md" }, tree), {
      mode: "read",
      toolName: "read",
      targets: [resolve(tree, "report.md")],
    });
    assert.deepEqual(fileAccessForTool("read_image", { file_path: join(tree, "report.md") }, tree), {
      mode: "read",
      toolName: "read_image",
      targets: [resolve(tree, "report.md")],
    });
    assert.deepEqual(fileAccessForTool("write", { file_path: "nested/new.txt" }, tree), {
      mode: "write",
      toolName: "write",
      targets: [resolve(tree, "nested/new.txt")],
    });
    assert.equal(fileAccessForTool("edit", { file_path: join(tree, "report.md") }, tree)?.mode, "write");
    assert.deepEqual(fileAccessForTool("glob", { pattern: "**/*.ts", path: "nested" }, tree), {
      mode: "read",
      toolName: "glob",
      targets: [resolve(tree, "nested")],
      pathKinds: { [resolve(tree, "nested")]: "directory" },
    });
    assert.deepEqual(fileAccessForTool("grep", { pattern: "hello", path: "nested" }, tree), {
      mode: "read",
      toolName: "grep",
      targets: [resolve(tree, "nested")],
      pathKinds: { [resolve(tree, "nested")]: "directory" },
    });
    assert.deepEqual(fileAccessForTool("grep", { pattern: "hello", path: join(tree, "report.md") }, tree), {
      mode: "read",
      toolName: "grep",
      targets: [resolve(tree, "report.md")],
    });
    assert.equal(fileAccessForTool("glob", { pattern: "**/*.ts" }, tree), undefined);
    assert.equal(fileAccessForTool("grep", { pattern: "hello", path: "missing" }, tree)?.pathKinds, undefined);
    assert.equal(fileAccessForTool("bash", { command: "cat report.md" }, tree), undefined);
    assert.equal(fileAccessForTool("read", { file_path: "  " }, tree), undefined);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
});

test("apply_patch targets include add, update, delete, and move paths", () => {
  const tree = mkdtempSync(join(tmpdir(), "astronexus-file-access-"));
  try {
    const access = fileAccessForTool(
      "apply_patch",
      {
        input:
          "*** Begin Patch\n*** Add File: a.txt\n+one\n*** Update File: b.txt\n*** Move to: c.txt\n@@\n-x\n+y\n*** Delete File: d.txt\n*** End Patch",
      },
      tree,
    );
    assert.deepEqual(access, {
      mode: "write",
      toolName: "apply_patch",
      targets: [resolve(tree, "a.txt"), resolve(tree, "b.txt"), resolve(tree, "c.txt"), resolve(tree, "d.txt")],
    });
    assert.equal(fileAccessForTool("apply_patch", { input: "not a patch" }, tree), undefined);
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
});

test("symlinked read targets resolve to the real path for containment", () => {
  if (process.platform === "win32") return;
  const tree = mkdtempSync(join(tmpdir(), "astronexus-file-access-"));
  const outside = mkdtempSync(join(tmpdir(), "astronexus-file-outside-"));
  try {
    const inside = join(tree, "inside");
    mkdirSync(inside);
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(inside, "link.txt"));
    const access = fileAccessForTool("read", { file_path: join(inside, "link.txt") }, tree);
    assert.deepEqual(access?.targets, [join(outside, "secret.txt")]);
    assert.deepEqual(targetsOutsideRoots(access?.targets, [tree]), [join(outside, "secret.txt")]);
  } finally {
    rmSync(tree, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("read roots include the task root, allowed roots and the platform temp area", () => {
  const roots = readRootsForTask("/workspace/task", ["/workspace/other", "relative", "/workspace/task"]);
  assert.equal(roots.includes("/workspace/task"), true);
  assert.equal(roots.includes("/workspace/other"), true);
  assert.equal(roots.includes(tmpdir()), true);
  if (process.platform !== "win32") assert.equal(roots.includes("/tmp"), true);
  assert.equal(roots.some((root) => root === "relative"), false);
  assert.deepEqual(targetsOutsideRoots(["/workspace/task/a", "/workspace/other/b", "/etc/passwd"], roots), ["/etc/passwd"]);
});
