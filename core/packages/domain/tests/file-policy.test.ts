import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  FILE_MODES,
  MAX_OUTSIDE_REASON_CHARS,
  MODE_FILE_POLICY,
  OUTSIDE_REQUEST_DEFAULT_MODE,
  PROJECT_PERMISSIONS,
  PROJECT_PERMISSION_NAMES,
  filePolicyForMode,
  fileReadPathsOutside,
  fileReadTargets,
  fileWriteTargets,
  isProjectPermissionName,
  modeAllowsFileWrite,
  validateOutsideRequest,
} from "../permission/file-policy.ts";

test("the mode table makes cloud output/temp writable everywhere and leaves outside request-only", () => {
	assert.deepEqual(FILE_MODES, ["chat", "plan", "build"]);
	for (const mode of FILE_MODES) {
		const policy = MODE_FILE_POLICY[mode];
		assert.equal(policy.cloudOutput, "rw");
		assert.equal(policy.cloudTemp, "rw");
		assert.equal(policy.outside, "request");
	}
	assert.equal(MODE_FILE_POLICY.chat.workspaceRoots, "ro");
	assert.equal(MODE_FILE_POLICY.plan.workspaceRoots, "ro");
	assert.equal(MODE_FILE_POLICY.build.workspaceRoots, "per-root");
	assert.equal(filePolicyForMode("chat")?.workspaceRoots, "ro");
	assert.equal(filePolicyForMode("unknown"), undefined);
});

test("chat and plan allow single-file writes only inside the cloud output or temporary areas", () => {
	const context = { mode: "chat" as const, cwd: "/workspace", platformTemp: "/tmp" };
	assert.equal(modeAllowsFileWrite("write", { file_path: "/workspace/report.md" }, context), true);
	assert.equal(modeAllowsFileWrite("edit", { file_path: "report.md" }, context), true);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/tmp/scratch.txt" }, context), true);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/etc/passwd" }, context), false);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/workspace/../etc/passwd" }, context), false);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/workspace2/report.md" }, context), false);
	assert.equal(modeAllowsFileWrite("apply_patch", { input: "*** Begin Patch\n*** End Patch" }, context), false);
	assert.equal(
		modeAllowsFileWrite(
			"apply_patch",
			{ input: "*** Begin Patch\n*** Add File: report.md\n+hello\n*** End Patch" },
			context,
		),
		true,
	);
	assert.equal(
		modeAllowsFileWrite(
			"apply_patch",
			{ input: "*** Begin Patch\n*** Add File: /etc/passwd\n+x\n*** End Patch" },
			context,
		),
		false,
	);
	assert.equal(
		modeAllowsFileWrite(
			"apply_patch",
			{ input: "*** Begin Patch\n*** Update File: /etc/passwd\n@@\n-a\n+b\n*** End Patch" },
			context,
		),
		false,
	);
	assert.equal(
		modeAllowsFileWrite(
			"apply_patch",
			{
				input:
					"*** Begin Patch\n*** Update File: report.md\n*** Move to: /etc/report.md\n@@\n-a\n+b\n*** End Patch",
			},
			context,
		),
		false,
	);
	assert.equal(modeAllowsFileWrite("write", {}, context), false);
	assert.equal(modeAllowsFileWrite("write", undefined, context), false);
	assert.equal(modeAllowsFileWrite("run_code", { file_path: "/workspace/report.md" }, context), false);
});

test("configured output and temporary roots extend the allowed locations", () => {
	const context = {
		mode: "plan" as const,
		cwd: "/workspace",
		outputRoots: ["/srv/astronexus/outputs"],
		tempRoots: ["/var/tmp/astronexus"],
		platformTemp: "/tmp",
	};
	assert.equal(modeAllowsFileWrite("write", { file_path: "/srv/astronexus/outputs/report.md" }, context), true);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/var/tmp/astronexus/work.txt" }, context), true);
	assert.equal(modeAllowsFileWrite("write", { file_path: "/srv/astronexus/other/report.md" }, context), false);
});

test("a relative write with no usable session directory fails closed", () => {
	assert.equal(
		modeAllowsFileWrite("write", { file_path: "report.md" }, { mode: "chat", platformTemp: "/tmp" }),
		false,
	);
	assert.equal(
		modeAllowsFileWrite("write", { file_path: "report.md" }, { mode: "chat", cwd: "relative", platformTemp: "/tmp" }),
		false,
	);
});

test("build mode does not decide paths here (DSH sandbox and the outside channel own them)", () => {
	assert.equal(modeAllowsFileWrite("write", { file_path: "/etc/passwd" }, { mode: "build" }), true);
	assert.equal(modeAllowsFileWrite("write", undefined, { mode: "build" }), true);
});

test("a symlinked output directory cannot escape the cloud output area", () => {
	if (process.platform === "win32") return;
	const root = mkdtempSync(join(process.cwd(), ".astronexus-file-policy-"));
	try {
		const output = join(root, "output");
		const outside = join(root, "outside");
		mkdirSync(output);
		mkdirSync(outside);
		symlinkSync(outside, join(output, "link"));
		const context = { mode: "chat" as const, cwd: output, platformTemp: join(root, "tmp") };
		assert.equal(modeAllowsFileWrite("write", { file_path: join(output, "report.md") }, context), true);
		assert.equal(modeAllowsFileWrite("write", { file_path: join(output, "link", "report.md") }, context), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("fileWriteTargets handles single-file write tools and every apply_patch target", () => {
	assert.deepEqual(fileWriteTargets("write", { file_path: "/workspace/a.md" }), ["/workspace/a.md"]);
	assert.deepEqual(fileWriteTargets("edit", { file_path: "a.md" }), ["a.md"]);
	assert.equal(fileWriteTargets("read", { file_path: "/workspace/a.md" }), undefined);
	assert.equal(fileWriteTargets("write", { file_path: " " }), undefined);
	assert.equal(fileWriteTargets("write", null), undefined);
	assert.deepEqual(
		fileWriteTargets("apply_patch", {
			input:
				"*** Begin Patch\n*** Add File: /workspace/a.md\n+one\n*** Update File: /workspace/b.md\n@@\n-one\n+two\n*** Delete File: /workspace/c.md\n*** End Patch",
		}),
		["/workspace/a.md", "/workspace/b.md", "/workspace/c.md"],
	);
	assert.equal(fileWriteTargets("apply_patch", { input: "*** Begin Patch\n*** End Patch" }), undefined);
	assert.equal(
		fileWriteTargets("apply_patch", { input: "*** Begin Patch\n*** Rename File: x\n*** End Patch" }),
		undefined,
	);
});

test("outside requests default to read-only and require a reason before granting write", () => {
	assert.equal(OUTSIDE_REQUEST_DEFAULT_MODE, "ro");
	assert.deepEqual(validateOutsideRequest({}), { ok: true, mode: "ro", reason: "" });
	assert.deepEqual(validateOutsideRequest({ mode: "ro", reason: "  inspect logs  " }), {
		ok: true,
		mode: "ro",
		reason: "inspect logs",
	});
	const write = validateOutsideRequest({ mode: "rw", reason: " publish the build artifact " });
	assert.equal(write.ok, true);
	if (write.ok) {
		assert.equal(write.mode, "rw");
		assert.equal(write.reason, "publish the build artifact");
	}
	const missing = validateOutsideRequest({ mode: "rw" });
	assert.equal(missing.ok, false);
	if (!missing.ok) assert.equal(missing.code, "OUTSIDE_RW_REASON_REQUIRED");
	const blank = validateOutsideRequest({ mode: "rw", reason: "   " });
	assert.equal(blank.ok, false);
	const invalid = validateOutsideRequest({ mode: "read-write" });
	assert.equal(invalid.ok, false);
	if (!invalid.ok) assert.equal(invalid.code, "OUTSIDE_REQUEST_INVALID_MODE");
	const tooLong = validateOutsideRequest({ mode: "rw", reason: "x".repeat(MAX_OUTSIDE_REASON_CHARS + 1) });
	assert.equal(tooLong.ok, false);
	if (!tooLong.ok) assert.equal(tooLong.code, "OUTSIDE_REASON_TOO_LONG");
});

test("the project permission catalog is the small agreed set", () => {
	assert.deepEqual(PROJECT_PERMISSION_NAMES, ["key.issue", "network", "remote.write"]);
	assert.equal(PROJECT_PERMISSIONS["key.issue"].defaultPolicy, "automatic");
	assert.equal(PROJECT_PERMISSIONS.network.defaultPolicy, "allow");
	assert.equal(PROJECT_PERMISSIONS["remote.write"].defaultPolicy, "ask");
	for (const name of PROJECT_PERMISSION_NAMES) assert.equal(isProjectPermissionName(name), true);
	assert.equal(isProjectPermissionName("secret.use"), false);
});

test("fileReadTargets classifies built-in read and file-search tools only", () => {
	assert.deepEqual(fileReadTargets("read", { file_path: "/workspace/a.md" }), ["/workspace/a.md"]);
	assert.deepEqual(fileReadTargets("read_image", { file_path: "shot.png" }), ["shot.png"]);
	assert.deepEqual(fileReadTargets("glob", { pattern: "**/*.ts", path: "/etc" }), ["/etc"]);
	assert.deepEqual(fileReadTargets("grep", { pattern: "secret", path: "/workspace" }), ["/workspace"]);
	assert.equal(fileReadTargets("glob", { pattern: "**/*.ts" }), undefined);
	assert.equal(fileReadTargets("grep", { pattern: "secret", path: "  " }), undefined);
	assert.equal(fileReadTargets("write", { file_path: "/workspace/a.md" }), undefined);
	assert.equal(fileReadTargets("bash", { command: "cat /etc/passwd" }), undefined);
	assert.equal(fileReadTargets("read", { file_path: " " }), undefined);
	assert.equal(fileReadTargets("read", null), undefined);
});

test("fileReadPathsOutside checks the session workspace and temporary areas", () => {
	const context = { cwd: "/workspace", platformTemp: "/tmp" };
	assert.deepEqual(fileReadPathsOutside(["/workspace/report.md"], context), []);
	assert.deepEqual(fileReadPathsOutside(["report.md"], context), []);
	assert.deepEqual(fileReadPathsOutside(["/tmp/scratch.txt"], context), []);
	assert.deepEqual(fileReadPathsOutside(["/etc/passwd"], context), ["/etc/passwd"]);
	assert.deepEqual(fileReadPathsOutside(["/workspace/../etc/passwd"], context), ["/etc/passwd"]);
	assert.deepEqual(fileReadPathsOutside(["/workspace2/report.md"], context), ["/workspace2/report.md"]);
	assert.deepEqual(fileReadPathsOutside(["relative.md"], { platformTemp: "/tmp" }), ["relative.md"]);
	assert.deepEqual(fileReadPathsOutside([], context), []);
});

test("fileReadPathsOutside refuses a read through a symlink that leaves the workspace", () => {
	if (process.platform === "win32") return;
	const root = mkdtempSync(join(process.cwd(), ".astronexus-read-policy-"));
	try {
		const workspace = join(root, "workspace");
		const outside = join(root, "outside");
		const scratch = join(root, "tmp");
		mkdirSync(workspace);
		mkdirSync(outside);
		mkdirSync(scratch);
		symlinkSync(outside, join(workspace, "link"), "dir");
		const outsidePaths = fileReadPathsOutside(
			[join(workspace, "link", "secret.txt")],
			{ cwd: workspace, platformTemp: scratch },
		);
		assert.equal(outsidePaths.length, 1);
		assert.match(outsidePaths[0] ?? "", /secret\.txt$/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
