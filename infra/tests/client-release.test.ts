import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI = join(ROOT, "release/scripts/client-release.mjs");

const readRoot = (relative: string) => readFileSync(join(ROOT, relative), "utf8");
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

type ClientPackage = {
  name: string;
  version: string;
  private?: boolean;
  description?: string;
  engines?: { node?: string; dsh?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  bundledDependencies?: string[];
  dsh?: { bundle?: { patch?: string }; client?: unknown };
  exports?: Record<string, unknown>;
  files?: string[];
};

type ClientMeta = {
  schemaVersion: number;
  line: string;
  product: string;
  version: string;
  channel: string;
  prerelease: boolean;
  tag: string;
  repository: string;
  package: { name: string; path: string };
  dsh: { compatibility: string; validated: string };
  node: string;
};

type ClientManifest = {
  schemaVersion: number;
  line: string;
  product: string;
  version: string;
  tag: string;
  channel: string;
  prerelease: boolean;
  distribution: string;
  package: {
    name: string;
    version: string;
    tarball: string;
    sha256: string;
    private: boolean;
    dependencies: Record<string, string>;
  };
  dsh: { compatibility: string; validated: string; node: string };
  source: { repository: string; commit: string; ref: string; workflowRun?: string };
  generatedAt: string;
};

type WorkflowStep = {
  name?: string;
  uses?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};

type WorkflowJob = {
  permissions?: Record<string, string>;
  if?: string;
  environment?: string;
  outputs?: Record<string, string>;
  steps?: WorkflowStep[];
};

type WorkflowFile = {
  on?: {
    push?: { tags?: string[]; branches?: unknown };
    workflow_dispatch?: unknown;
    pull_request?: unknown;
    schedule?: unknown;
    workflow_run?: { workflows?: string[]; types?: string[] };
  };
  permissions?: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
};

const META = JSON.parse(readRoot("release/client.json")) as ClientMeta;
const PACKAGE = JSON.parse(readRoot(`${META.package.path}/package.json`)) as ClientPackage;

const REQUIRED_TARBALL_ENTRIES = [
  "package/package.json",
  "package/index.js",
  "package/client.js",
  "package/cordis.patch.yml",
  "package/icon.svg",
  "package/README.md",
  "package/lib/config-schema.js",
  "package/lib/config-values.js",
  "package/lib/constants.js",
  "package/lib/device-credentials.js",
  "package/lib/device-protocol.js",
  "package/lib/errors.js",
  "package/lib/local-agent-executor.js",
  "package/lib/plugin.js",
  "package/lib/redact.js",
  "package/lib/runtime.js",
  "package/locale/en.json",
  "package/locale/zh.json",
];

// Mirrors release/scripts/client-release.mjs: the runtime dependency closure is vendored into
// package/node_modules by pnpm pack through bundledDependencies, so a directory install that DSH
// merely links still resolves @deepseek-ai/schemastery without a registry fetch.
const REQUIRED_BUNDLED_ENTRIES = [
  "package/node_modules/@deepseek-ai/schemastery/package.json",
  "package/node_modules/@deepseek-ai/schemastery/lib/index.mjs",
  "package/node_modules/@deepseek-ai/cosmokit/package.json",
  "package/node_modules/@deepseek-ai/cosmokit/lib/index.js",
];
const ALLOWED_BUNDLED_ENTRY =
  /^package\/node_modules\/(?:@deepseek-ai\/(?:schemastery|cosmokit)|@standard-schema\/spec)\//;

const canRunPackTests =
  process.platform !== "win32" &&
  spawnSync("pnpm", ["--version"], { stdio: "ignore" }).status === 0 &&
  spawnSync("tar", ["--version"], { stdio: "ignore" }).status === 0 &&
  spawnSync("bash", ["-c", "command -v sha256sum >/dev/null"], { stdio: "ignore" }).status === 0;

function runNode(args: string[], env: NodeJS.ProcessEnv = {}) {
  // Keep these tests independent of GitHub Actions build metadata unless a test passes it explicitly.
  const inherited = { ...process.env };
  delete inherited.GITHUB_RUN_ID;
  delete inherited.GITHUB_OUTPUT;
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...inherited, ...env },
  });
}

function runBash(script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function writeExecutable(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function buildArgs(
  outDir: string,
  mode: "release" | "verification",
  options: { sourceRef?: string; commit?: string; runId?: string } = {},
): string[] {
  const args = [
    "build",
    "--mode",
    mode,
    "--out",
    outDir,
    "--commit",
    options.commit ?? "b".repeat(40),
    "--source-ref",
    options.sourceRef ?? (mode === "release" ? `refs/tags/${META.tag}` : "refs/heads/main"),
    "--generated-at",
    "2026-12-19T16:00:00Z",
  ];
  if (options.runId !== undefined) args.push("--run-id", options.runId);
  return args;
}

function buildAssets(tmp: string, mode: "release" | "verification"): string {
  const outDir = join(tmp, mode === "release" ? "release-assets" : "verification-assets");
  const run = runNode(buildArgs(outDir, mode, mode === "release" ? { runId: "12345" } : {}));
  assert.equal(run.status, 0, `${mode} build failed: ${run.stderr}`);
  return outDir;
}

function extractTarball(tarballPath: string, outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  const run = spawnSync("tar", ["-xzf", tarballPath, "-C", outDir], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
}

function assertTarballEntries(tarballPath: string): string[] {
  const list = spawnSync("tar", ["-tzf", tarballPath], { encoding: "utf8" });
  assert.equal(list.status, 0, list.stderr);
  const entries = list.stdout.split("\n").filter(Boolean).sort();
  for (const required of [...REQUIRED_TARBALL_ENTRIES, ...REQUIRED_BUNDLED_ENTRIES]) {
    assert.ok(entries.includes(required), `tarball should include ${required}`);
  }
  const unexpected = entries.filter(
    (entry) => entry.startsWith("package/node_modules/") && !ALLOWED_BUNDLED_ENTRY.test(entry),
  );
  assert.deepEqual(unexpected, [], "only the bundled runtime dependency closure may be in package/node_modules");
  assert.equal(entries.some((entry) => /^package\/tests\//.test(entry)), false, "tarball must not contain tests");
  return entries;
}

test("client release metadata matches the client-agent package and rejects non-client tags", () => {
  assert.equal(META.schemaVersion, 1);
  assert.equal(META.line, "client");
  assert.equal(META.product, "AstroNexus Client Agent");
  assert.equal(META.version, "0.1.2");
  assert.equal(META.prerelease, false);
  assert.equal(META.channel, "stable");
  assert.equal(META.tag, `client-v${META.version}`);
  assert.equal(META.package.name, "@astronexus/dsh-client-agent");
  assert.equal(META.package.path, "plugin-client/client-agent");
  assert.equal(META.dsh.compatibility, "^0.3.0-rc.2");
  assert.equal(META.dsh.validated, "0.3.0-rc.4");
  assert.equal(META.node, ">=24");

  assert.equal(PACKAGE.name, META.package.name);
  assert.equal(PACKAGE.version, META.version);
  assert.equal(PACKAGE.engines?.dsh, META.dsh.compatibility);
  assert.equal(PACKAGE.engines?.node, META.node);
  assert.equal(PACKAGE.private, true, "the npm-style tarball distribution keeps the package private");
  assert.ok(PACKAGE.dsh?.bundle?.patch, "the package must declare a bundle patch");
  assert.ok(existsSync(join(ROOT, META.package.path, PACKAGE.dsh?.bundle?.patch ?? "missing")), "bundle patch file exists");
  assert.ok(PACKAGE.dsh?.client, "the package must expose the Client Configure page");
  for (const [key, target] of Object.entries(PACKAGE.exports ?? {})) {
    if (typeof target === "string" && !target.includes("*")) {
      assert.ok(existsSync(join(ROOT, META.package.path, target)), `exports["${key}"] points at an existing file`);
    }
  }
  assert.ok(existsSync(join(ROOT, META.package.path, "lib")), "lib/ exists");
  for (const file of ["index.js", "client.js", "cordis.patch.yml", "icon.svg", "README.md", "locale/en.json", "locale/zh.json"]) {
    assert.ok(existsSync(join(ROOT, META.package.path, file)), `${file} exists`);
  }

  // 发布依赖必须能从 registry 解析；不能把本地 workspace/link 当发布方案。
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
    for (const [name, spec] of Object.entries(PACKAGE[field] ?? {})) {
      assert.equal(
        /^(workspace:|link:|file:|portal:)/.test(spec) || spec.startsWith(".") || spec.startsWith("/"),
        false,
        `${field}.${name} must not use a local specifier (${spec})`,
      );
    }
  }
  assert.match(PACKAGE.dependencies?.["@deepseek-ai/schemastery"] ?? "", /^~?3\.20\./);
  assert.ok(
    Array.isArray(PACKAGE.bundledDependencies) &&
      PACKAGE.bundledDependencies.includes("@deepseek-ai/schemastery"),
    "the package must bundle @deepseek-ai/schemastery for directory installs",
  );
  assert.equal(PACKAGE.name, "@astronexus/dsh-client-agent");
  assert.equal(PACKAGE.version, "0.1.2");

  const valid = runNode(["meta", "--mode", "release", "--check-tag", META.tag, "--get", "RELEASE_TAG"]);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout.trim(), META.tag);

  for (const badTag of ["v0.1.2", `cloud-v${META.version}`]) {
    const bad = runNode(["meta", "--mode", "release", "--check-tag", badTag]);
    assert.notEqual(bad.status, 0, `${badTag} must not be accepted for the client release line`);
    assert.match(bad.stderr, /does not match/);
  }

  const wrongMode = runNode(["meta", "--mode", "publish"]);
  assert.notEqual(wrongMode.status, 0);
});

test("meta writes the expected GitHub Actions outputs", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-meta-"));
  try {
    const output = join(tmp, "github-output");
    writeFileSync(output, "");
    const run = runNode(["meta", "--mode", "verification", "--github-output"], { GITHUB_OUTPUT: output });
    assert.equal(run.status, 0, run.stderr);
    const text = readFileSync(output, "utf8");
    assert.match(text, /^PRODUCT=AstroNexus Client Agent$/m);
    assert.match(text, /^PRODUCT_VERSION=0\.1\.2$/m);
    assert.match(text, /^RELEASE_TAG=client-v0\.1\.2$/m);
    assert.match(text, /^PACKAGE_NAME=@astronexus\/dsh-client-agent$/m);
    assert.match(text, /^DSH_COMPATIBILITY=\^0\.3\.0-rc\.2$/m);
    assert.match(text, /^DSH_VALIDATED=0\.3\.0-rc\.4$/m);
    assert.match(text, /^PRERELEASE=false$/m);
    assert.match(text, /^RELEASE_MODE=verification$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("client-agent build and release workflows are separate and keep dispatch verification-only", () => {
  const buildWorkflow = parseYaml(readRoot(".github/workflows/build-client-agent.yml")) as WorkflowFile;
  const on = buildWorkflow.on;
  assert.deepEqual(on?.push?.tags, ["client-v*"], "only client-v* tags may trigger the client release line");
  assert.equal(on?.push?.branches, undefined);
  assert.ok(on?.workflow_dispatch !== undefined, "workflow_dispatch must stay available");
  assert.equal(Object.hasOwn(on ?? {}, "pull_request"), false, "pull requests must not publish");
  assert.equal(Object.hasOwn(on ?? {}, "schedule"), false);
  assert.deepEqual(buildWorkflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(buildWorkflow.jobs), ["build"]);
  const build = buildWorkflow.jobs.build;
  if (!build) throw new Error("missing build-job");

  const buildSteps = build.steps ?? [];
  const tagCheck = buildSteps.find((step) => step.name === "Verify tag commit is on main (tag push only)");
  assert.ok(tagCheck, "tag ancestry check exists");
  assert.equal(tagCheck.if, "github.event_name == 'push'");
  assert.match(tagCheck.run ?? "", /git merge-base --is-ancestor/);
  const packStep = buildSteps.find((step) => step.name === "Pack client agent tarball");
  assert.ok(packStep);
  assert.match(packStep.run ?? "", /client-release\.mjs pack/);
  const installStep = buildSteps.find((step) => step.name === "Install dependencies");
  assert.ok(installStep, "the client release build must install workspace dependencies before packing");
  assert.match(installStep.run ?? "", /pnpm install --frozen-lockfile/);
  assert.ok(
    buildSteps.indexOf(installStep) < buildSteps.indexOf(packStep),
    "dependency installation must precede pnpm pack so bundledDependencies are present",
  );
  assert.ok(buildSteps.find((step) => step.name === "Write client build metadata"));
  const uploadBuild = buildSteps.find((step) => step.name === "Upload client build artifact");
  assert.ok(uploadBuild);
  assert.equal(String(uploadBuild.with?.name ?? ""), "client-agent-build");
  for (const name of Object.keys(buildWorkflow.jobs)) {
    for (const step of buildWorkflow.jobs[name]?.steps ?? []) {
      assert.equal(/gh release create/.test(step.run ?? ""), false, "the build workflow must not create a GitHub Release");
      assert.equal(/\b(?:npm|pnpm)\s+publish\b/.test(step.run ?? ""), false, "client release must not publish to npm");
      if (step.uses !== undefined) {
        assert.match(step.uses, /^(actions|pnpm|docker)\//, `${step.name ?? "step"} uses an unexpected action`);
      }
    }
  }

  const releaseWorkflow = parseYaml(readRoot(".github/workflows/release-client-agent.yml")) as WorkflowFile;
  assert.equal(Object.hasOwn(releaseWorkflow.on ?? {}, "push"), false, "release is driven by the completed build run, not by a second tag trigger");
  assert.deepEqual(releaseWorkflow.on?.workflow_run?.workflows, ["build client agent"]);
  assert.deepEqual(releaseWorkflow.on?.workflow_run?.types, ["completed"]);
  assert.deepEqual(releaseWorkflow.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(Object.keys(releaseWorkflow.jobs).sort(), ["package", "release"]);

  const pkg = releaseWorkflow.jobs.package;
  const release = releaseWorkflow.jobs.release;
  if (!pkg) throw new Error("missing package job");
  if (!release) throw new Error("missing release job");
  assert.deepEqual(pkg.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(release.permissions, { actions: "read", contents: "write" });
  assert.match(pkg.if ?? "", /workflow_run\.event == 'push'/);
  assert.match(pkg.if ?? "", /workflow_run\.conclusion == 'success'/);
  const pkgSteps = pkg.steps ?? [];
  const releaseSteps = release.steps ?? [];
  for (const output of ["product", "product_version", "release_tag", "package_name", "dsh_compatibility", "prerelease"]) {
    assert.ok(output in (pkg.outputs ?? {}), `package job must expose ${output}`);
  }
  const checkout = pkgSteps.find((step) => step.name === "Checkout release commit");
  assert.ok(checkout);
  assert.equal(String(checkout.with?.ref ?? ""), "${{ github.event.workflow_run.head_sha }}");
  const downloadBuild = pkgSteps.find((step) => step.name === "Download client build artifact");
  assert.ok(downloadBuild);
  assert.equal(String(downloadBuild.with?.name ?? ""), "client-agent-build");
  assert.equal(String(downloadBuild.with?.["run-id"] ?? ""), "${{ github.event.workflow_run.id }}");
  assert.ok(pkgSteps.find((step) => step.name === "Read client build metadata"));
  assert.ok(pkgSteps.find((step) => step.name === "Validate client build metadata against release metadata"));
  const buildAssets = pkgSteps.find((step) => step.name === "Build client release assets from prebuilt tarball");
  assert.ok(buildAssets);
  assert.match(buildAssets.run ?? "", /--prebuilt-tarball/);
  const uploadRelease = pkgSteps.find((step) => step.name === "Upload release assets");
  assert.ok(uploadRelease);
  assert.equal(String(uploadRelease.with?.name ?? ""), "client-release-assets");

  assert.match(release.if ?? "", /needs\.package\.result == 'success'/);
  assert.equal(release.environment, "client-agent-release");

  const publish = releaseSteps.find((step) => step.name === "Verify tag, manifest and checksums; publish GitHub release");
  assert.ok(publish);
  assert.match(publish.run ?? "", /sha256sum -c SHA256SUMS/);
  assert.match(publish.run ?? "", /gh api .*commits\/\$RELEASE_TAG/);
  assert.match(publish.run ?? "", /gh release view/);
  assert.match(publish.run ?? "", /gh release create "\$RELEASE_TAG"/);
  assert.match(publish.run ?? "", /--verify-tag/);
  assert.match(publish.run ?? "", /--prerelease/);
  assert.match(publish.run ?? "", /--latest=false/);
  assert.match(publish.run ?? "", /release_args\+=\(--latest\)/, "stable metadata must publish with --latest");
  assert.match(publish.run ?? "", /client-install-/);
  assert.match(publish.run ?? "", /astronexus-client-/);
  const releaseCommand = (publish.run ?? "").split("gh release create").pop() ?? "";
  assert.match(releaseCommand, /"\$tarball" "\$manifest"/);
  assert.equal(
    /"\$install_script"|INSTALL\.md|RELEASE_NOTES\.md|SHA256SUMS/.test(releaseCommand),
    false,
    "only the plugin tarball and manifest may be GitHub Release assets",
  );

  // 只有 release job 可以创建 GitHub Release；build-only dispatch 不会走到它。
  for (const name of Object.keys(releaseWorkflow.jobs)) {
    if (name === "release") continue;
    for (const step of releaseWorkflow.jobs[name]?.steps ?? []) {
      assert.equal(/gh release create/.test(step.run ?? ""), false, `job ${name} must not create a GitHub Release`);
      assert.equal(/\b(?:npm|pnpm)\s+publish\b/.test(step.run ?? ""), false, "client release must not publish to npm");
    }
  }
  assert.equal(releaseSteps.some((step) => /\b(?:npm|pnpm)\s+publish\b/.test(step.run ?? "")), false);

  for (const job of Object.values(releaseWorkflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses !== undefined) {
        assert.match(step.uses, /^(actions|pnpm|docker)\//, `${step.name ?? "step"} uses an unexpected action`);
      }
    }
  }
});

test("release build stages a versioned plugin tarball with manifest, install docs and verifiable checksums", { skip: !canRunPackTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-release-build-"));
  try {
    const outDir = buildAssets(tmp, "release");
    const tarballName = `astronexus-client-${META.version}.tgz`;
    const manifestName = `astronexus-client-${META.version}.manifest.json`;
    const installScriptName = `client-install-${META.version}.sh`;
    const expectedAssets = [tarballName, manifestName, "INSTALL.md", "RELEASE_NOTES.md", installScriptName, "SHA256SUMS"].sort();
    assert.deepEqual(readdirSync(outDir).sort(), expectedAssets);

    const manifest = JSON.parse(readFileSync(join(outDir, manifestName), "utf8")) as ClientManifest;
    const tarballPath = join(outDir, tarballName);
    assert.equal(manifest.version, META.version);
    assert.equal(manifest.tag, META.tag);
    assert.equal(manifest.prerelease, false);
    assert.equal(manifest.distribution, "github-release");
    assert.equal(manifest.package.name, META.package.name);
    assert.equal(manifest.package.version, META.version);
    assert.equal(manifest.package.tarball, tarballName);
    assert.equal(manifest.package.sha256, sha256(tarballPath));
    assert.equal(manifest.package.private, true);
    assert.match(manifest.package.dependencies["@deepseek-ai/schemastery"] ?? "", /^~?3\.20\./);
    assert.equal(manifest.dsh.compatibility, META.dsh.compatibility);
    assert.equal(manifest.dsh.validated, META.dsh.validated);
    assert.equal(manifest.dsh.node, META.node);
    assert.equal(manifest.source.commit, "b".repeat(40));
    assert.equal(manifest.source.ref, `refs/tags/${META.tag}`);
    assert.equal(manifest.source.workflowRun, "12345");

    assertTarballEntries(tarballPath);

    const packedJson = spawnSync("tar", ["-xOzf", tarballPath, "package/package.json"], { encoding: "utf8" });
    assert.equal(packedJson.status, 0, packedJson.stderr);
    const packed = JSON.parse(packedJson.stdout) as ClientPackage;
    assert.equal(packed.name, META.package.name);
    assert.equal(packed.version, META.version);
    assert.equal(packed.private, true);
    assert.equal(packed.engines?.dsh, META.dsh.compatibility);
    assert.equal(packed.engines?.node, META.node);
    assert.ok(packed.bundledDependencies?.includes("@deepseek-ai/schemastery"));
    for (const [name, spec] of Object.entries(packed.dependencies ?? {})) {
      assert.equal(/^(workspace:|link:|file:|portal:)/.test(spec) || spec.startsWith("."), false, `${name} resolves from a registry`);
    }

    // 所有资产都能用标准 sha256sum 复核，清单路径都是相对文件名。
    const check = spawnSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: outDir, encoding: "utf8" });
    assert.equal(check.status, 0, check.stderr || check.stdout);
    const checksumNames = readFileSync(join(outDir, "SHA256SUMS"), "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const match = line.match(/^([0-9a-f]{64})  (.+)$/);
        assert.ok(match, `bad checksum line: ${line}`);
        return (match[2] as string);
      })
      .sort();
    assert.deepEqual(checksumNames, expectedAssets.filter((name) => name !== "SHA256SUMS").sort());

    const install = readFileSync(join(outDir, "INSTALL.md"), "utf8");
    assert.ok(install.includes(META.version));
    assert.ok(install.includes(META.package.name));
    assert.ok(install.includes(META.dsh.compatibility));
    assert.ok(install.includes(manifest.package.sha256));
    assert.ok(install.includes("dsh plugin --profile <profile> add"));
    assert.ok(install.includes("@deepseek-ai/schemastery"));
    assert.match(install, /sha256sum -c SHA256SUMS/);
    assert.match(install, /禁止外发/);
    const notes = readFileSync(join(outDir, "RELEASE_NOTES.md"), "utf8");
    assert.ok(notes.includes(META.version));
    assert.ok(notes.includes(META.dsh.compatibility));
    assert.ok(notes.includes(META.package.name));
    assert.ok(notes.includes(tarballName));
    assert.ok(notes.includes(manifest.package.sha256));
    assert.match(notes, /正式版（stable）/);
    assert.equal(/为\*\*预发布（prerelease）\*\*/.test(notes), false);
    assert.match(notes, /@deepseek-ai\/schemastery/);
    for (const [label, text] of [
      ["INSTALL.md", install],
      ["RELEASE_NOTES.md", notes],
    ] as const) {
      assert.ok(text.includes("Add plugin"), `${label} explains the DSH Desktop GUI entry`);
      assert.ok(text.includes("package/"), `${label} names the inner package directory`);
      assert.ok(text.includes("bundledDependencies"), `${label} explains the bundled runtime dependency`);
      assert.ok(text.includes("/_astronexus/executor"), `${label} shows the complete device-protocol path`);
      assert.ok(text.includes("allowedRoots"), `${label} calls out the task-directory prerequisite`);
      assert.ok(text.includes("device_delegate"), `${label} notes the cloud-side delegation enablement`);
      assert.ok(text.includes("401"), `${label} tells the user to regenerate an expired pairing code`);
    }

    const installScript = readFileSync(join(outDir, installScriptName), "utf8");
    assert.ok(installScript.includes(`ASSET="${tarballName}"`));
    assert.ok(installScript.includes(`ASSET_SHA256="${manifest.package.sha256}"`));
    assert.ok(installScript.includes(`TAG="${META.tag}"`));
    assert.ok(installScript.includes(`REPOSITORY="${META.repository}"`));
    assert.match(installScript, /plugin --profile/);
    assert.match(installScript, /gh release download/);
    for (const file of [installScriptName, "RELEASE_NOTES.md", "INSTALL.md"]) {
      assert.equal(/@[A-Z][A-Z0-9_]*@/.test(readFileSync(join(outDir, file), "utf8")), false, `${file} has an unresolved placeholder`);
    }
    const syntax = spawnSync("bash", ["-n", join(outDir, installScriptName)], { encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verification build is clearly distinct and has no install/release assets", { skip: !canRunPackTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-verification-"));
  try {
    const outDir = buildAssets(tmp, "verification");
    const tarballName = `astronexus-client-${META.version}-verification.tgz`;
    const manifestName = `astronexus-client-${META.version}-verification.manifest.json`;
    assert.deepEqual(readdirSync(outDir).sort(), ["SHA256SUMS", manifestName, tarballName].sort());
    assert.equal(existsSync(join(outDir, "INSTALL.md")), false);
    assert.equal(existsSync(join(outDir, "RELEASE_NOTES.md")), false);
    assert.equal(existsSync(join(outDir, `client-install-${META.version}.sh`)), false);

    const manifest = JSON.parse(readFileSync(join(outDir, manifestName), "utf8")) as ClientManifest;
    assert.equal(manifest.distribution, "workflow-artifact-verification");
    assert.equal(manifest.package.tarball, tarballName);
    assert.equal(manifest.package.sha256, sha256(join(outDir, tarballName)));
    assert.equal(manifest.source.ref, "refs/heads/main");
    assert.equal(manifest.source.workflowRun, undefined);
    assert.equal(manifest.version, META.version);
    assert.equal(manifest.tag, META.tag);
    assert.equal(manifest.dsh.compatibility, META.dsh.compatibility);

    // 包本身仍可被 tar 检查；verification 只是在发行层与 release 资产分开。
    assertTarballEntries(join(outDir, tarballName));

    // release 模式不接受 branch ref；verification 模式不应被误当作正式发布。
    const wrongRef = runNode(buildArgs(join(tmp, "bad-ref"), "release", { sourceRef: "refs/heads/main" }));
    assert.notEqual(wrongRef.status, 0);
    assert.match(wrongRef.stderr, /release builds require --source-ref refs\/tags\/client-v/);
    const wrongMode = runNode(["build", "--mode", "publish", "--out", join(tmp, "bad-mode"), "--commit", "b".repeat(40), "--source-ref", `refs/tags/${META.tag}`]);
    assert.notEqual(wrongMode.status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("client install bootstrap downloads, verifies, and invokes dsh plugin add only with an explicit profile", { skip: !canRunPackTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-bootstrap-"));
  try {
    const outDir = buildAssets(tmp, "release");
    const bin = join(tmp, "bin");
    mkdirSync(bin, { recursive: true });
    const dshLog = join(tmp, "dsh.log");
    const pnpmLog = join(tmp, "pnpm.log");
    writeExecutable(
      join(bin, "curl"),
      [
        'dest=""',
        'while [ "$#" -gt 0 ]; do',
        '  case "$1" in',
        '    -o) dest="$2"; shift 2 ;;',
        "    *) shift ;;",
        "  esac",
        "done",
        '[ -n "$dest" ] || exit 2',
        'cp "$FAKE_CURL_SOURCE" "$dest"',
      ].join("\n"),
    );
    writeExecutable(join(bin, "gh"), "exit 1");
    writeExecutable(join(bin, "dsh"), `printf 'dsh %s\\n' "$*" >> "$FAKE_DSH_LOG"\nexit 0`);
    writeExecutable(join(bin, "pnpm"), `printf 'pnpm %s\\n' "$*" >> "$FAKE_PNPM_LOG"\nexit 0`);
    const homeDir = join(tmp, "home");
    const dshHome = join(tmp, "dsh-home");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(dshHome, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: homeDir,
      DSH_HOME: dshHome,
      ASTRO_RELEASE_BASE_URL: "https://releases.invalid/astronexus/",
      FAKE_CURL_SOURCE: join(outDir, `astronexus-client-${META.version}.tgz`),
      FAKE_DSH_LOG: dshLog,
      FAKE_PNPM_LOG: pnpmLog,
    };
    const script = join(outDir, `client-install-${META.version}.sh`);

    const noProfile = runBash(script, [], env);
    assert.notEqual(noProfile.status, 0, "the installer must not guess or touch a profile");
    assert.match(noProfile.stderr, /--profile <profile>/);
    assert.equal(existsSync(dshLog), false);

    const install = runBash(script, ["--profile", "test-profile"], env);
    assert.equal(install.status, 0, install.stderr);
    const calls = readFileSync(dshLog, "utf8");
    const expectedTarball = join(dshHome, "astronexus-client-agent", "releases", META.version, `astronexus-client-${META.version}.tgz`);
    const escapedTarball = expectedTarball.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(calls, new RegExp(`^dsh plugin --profile test-profile add ${escapedTarball}$`, "m"));
    assert.ok(existsSync(expectedTarball), "the downloaded tarball stays at the stable path referenced by the profile");
    assert.equal(existsSync(pnpmLog), false, "the installer only checks pnpm; DSH performs the install");

    const downloadDir = join(tmp, "downloads");
    const downloadOnly = runBash(script, ["--download-only", "--download-dir", downloadDir], env);
    assert.equal(downloadOnly.status, 0, downloadOnly.stderr);
    assert.ok(existsSync(join(downloadDir, `astronexus-client-${META.version}.tgz`)));
    assert.match(downloadOnly.stdout, /仅下载：/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("pack output can be consumed by the release build through --prebuilt-tarball", { skip: !canRunPackTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-prebuilt-"));
  try {
    const packDir = join(tmp, "pack");
    const pack = runNode(["pack", "--mode", "release", "--out", packDir]);
    assert.equal(pack.status, 0, pack.stderr);
    const tarballName = `astronexus-client-${META.version}.tgz`;
    assert.deepEqual(readdirSync(packDir), [tarballName]);
    const packedTarball = join(packDir, tarballName);

    assertTarballEntries(packedTarball);

    const outDir = join(tmp, "release-assets");
    const args = buildArgs(outDir, "release", { runId: "67890" });
    args.push("--prebuilt-tarball", packedTarball);
    const build = runNode(args);
    assert.equal(build.status, 0, build.stderr);

    const manifestName = `astronexus-client-${META.version}.manifest.json`;
    const manifest = JSON.parse(readFileSync(join(outDir, manifestName), "utf8")) as ClientManifest;
    assert.equal(manifest.distribution, "github-release");
    assert.equal(manifest.package.tarball, tarballName);
    assert.equal(manifest.package.sha256, sha256(join(outDir, tarballName)));
    assert.equal(manifest.source.workflowRun, "67890");
    assert.equal(
      readFileSync(join(outDir, tarballName)).equals(readFileSync(packedTarball)),
      true,
      "the release build uses the prebuilt tarball bytes rather than repacking",
    );
    assert.deepEqual(
      readdirSync(outDir).sort(),
      [tarballName, manifestName, "INSTALL.md", "RELEASE_NOTES.md", `client-install-${META.version}.sh`, "SHA256SUMS"].sort(),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the packed tarball is self-contained when DSH links the extracted package directory", { skip: !canRunPackTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-client-bundled-"));
  try {
    const packDir = join(tmp, "pack");
    const pack = runNode(["pack", "--mode", "release", "--out", packDir]);
    assert.equal(pack.status, 0, pack.stderr);
    const tarball = join(packDir, `astronexus-client-${META.version}.tgz`);
    assertTarballEntries(tarball);

    // A DSH Desktop directory install links the selected directory instead of installing its
    // dependencies. Extracting the tarball and importing the inner package/ reproduces that layout:
    // no profile node_modules and no registry install is involved.
    const extracted = join(tmp, "extracted");
    extractTarball(tarball, extracted);
    const packageDir = join(extracted, "package");
    assert.ok(existsSync(join(packageDir, "package.json")));
    assert.ok(existsSync(join(packageDir, "node_modules", "@deepseek-ai", "schemastery", "package.json")));
    assert.ok(existsSync(join(packageDir, "node_modules", "@deepseek-ai", "cosmokit", "package.json")));

    const entry = pathToFileURL(join(packageDir, "index.js")).href;
    const load = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        [
          'const mod = await import(process.env.PLUGIN_ENTRY);',
          'if (mod.name !== "astronexus-client-agent") process.exit(2);',
          'if (mod.Config === undefined) process.exit(3);',
          'if (Reflect.get(mod.Config, Symbol.for("schemastery")) !== true) process.exit(4);',
          'console.log(typeof mod.apply, typeof mod.Config);',
        ].join("\n"),
      ],
      { encoding: "utf8", cwd: tmp, env: { ...process.env, PLUGIN_ENTRY: entry } },
    );
    assert.equal(load.status, 0, `bundled plugin entry failed to load: ${load.stderr}`);
    assert.equal(load.stdout.trim(), "function function");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
