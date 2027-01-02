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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI = join(ROOT, "release/scripts/cloud-release.mjs");
const FW = "astronexus-cloud";

const readRoot = (relative: string) => readFileSync(join(ROOT, relative), "utf8");
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

type CloudMeta = {
  schemaVersion: number;
  line: string;
  product: string;
  version: string;
  channel: string;
  prerelease: boolean;
  tag: string;
  repository: string;
  image: { repository: string; platform: string };
  base: { dsh: string; node: string };
};

type ReleaseManifest = {
  schemaVersion: number;
  line: string;
  product: string;
  version: string;
  tag: string;
  channel: string;
  prerelease: boolean;
  distribution: string;
  dsh: { version: string; node: string };
  image: {
    repository: string;
    tag: string;
    digest: string | null;
    ref: string | null;
    platform: string;
    published: boolean;
  };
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
  name?: string;
  needs?: string | string[];
  if?: string;
  environment?: string;
  permissions?: Record<string, string>;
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

const META = JSON.parse(readRoot("release/cloud.json")) as CloudMeta;
const IMAGE_DIGEST = `sha256:${"a".repeat(64)}`;
const COMMIT = "b".repeat(40);
const IMAGE_REF = `${META.image.repository}:${META.tag}@${IMAGE_DIGEST}`;

const canRunShellTests =
  process.platform !== "win32" &&
  spawnSync("bash", ["-c", "command -v tar >/dev/null && command -v sha256sum >/dev/null"], { stdio: "ignore" })
    .status === 0;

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

function getJob(workflow: WorkflowFile, name: "image" | "package" | "release"): WorkflowJob {
  const job = workflow.jobs[name];
  if (!job) throw new Error(`missing workflow job ${name}`);
  return job;
}

function getStep(job: WorkflowJob, name: string): WorkflowStep {
  const step = (job.steps ?? []).find((candidate) => candidate.name === name);
  if (!step) throw new Error(`missing workflow step ${name}`);
  return step;
}

function buildArgs(
  outDir: string,
  mode: "release" | "verification",
  options: { digest?: string; sourceRef?: string; commit?: string } = {},
): string[] {
  const args = [
    "build",
    "--mode",
    mode,
    "--out",
    outDir,
    "--commit",
    options.commit ?? COMMIT,
    "--source-ref",
    options.sourceRef ?? (mode === "release" ? `refs/tags/${META.tag}` : "refs/heads/main"),
    "--generated-at",
    "2026-12-19T16:00:00Z",
  ];
  if (options.digest !== undefined) args.push("--image-digest", options.digest);
  return args;
}

function buildReleaseAssets(tmp: string): { outDir: string; manifest: ReleaseManifest; extracted: string; packageDir: string } {
  const outDir = join(tmp, "assets");
  const run = runNode(buildArgs(outDir, "release", { digest: IMAGE_DIGEST }));
  assert.equal(run.status, 0, `release build failed: ${run.stderr}`);
  const manifestPath = join(outDir, `${FW}-${META.version}.manifest.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ReleaseManifest;
  const extracted = join(tmp, "extracted");
  mkdirSync(extracted, { recursive: true });
  const tar = spawnSync("tar", ["-xzf", join(outDir, `${FW}-${META.version}.tar.gz`), "-C", extracted], {
    encoding: "utf8",
  });
  assert.equal(tar.status, 0, tar.stderr);
  return { outDir, manifest, extracted, packageDir: join(extracted, `${FW}-${META.version}`) };
}

test("cloud release metadata keeps product version, release tag and DSH base separate", () => {
  const meta = META;
  assert.equal(meta.schemaVersion, 1);
  assert.equal(meta.line, "cloud");
  assert.equal(meta.version, "0.3.3");
  assert.equal(meta.prerelease, false);
  assert.equal(meta.channel, "stable");
  assert.equal(meta.tag, `cloud-v${meta.version}`);
  assert.equal(meta.base.dsh, "0.3.0-rc.4");
  assert.equal(meta.base.node, "24.22.3");
  assert.equal(meta.image.repository, "ghcr.io/stellinora/astronexus-dsh");
  assert.equal(meta.image.platform, "linux/amd64");
  assert.equal(/latest/.test(`${meta.tag} ${meta.image.repository}`), false);

  // 产品版本不是 DSH 版本；DSH 基座仍独立记录在 Dockerfile 与 bundle engines 中。
  const dockerfile = readRoot("infra/docker/Dockerfile");
  assert.equal(dockerfile.match(/^ARG\s+DSH_VERSION=(\S+)$/m)?.[1], meta.base.dsh);
  assert.equal(dockerfile.match(/^ARG\s+NODE_IMAGE=node:([^-\s]+)-bookworm-slim@sha256:([0-9a-f]{64})$/m)?.[1], meta.base.node);
  const bundle = JSON.parse(readRoot("plugin-cloud/bundle/package.json")) as { engines?: { dsh?: string } };
  assert.equal(bundle.engines?.dsh, meta.base.dsh);
  assert.notEqual(meta.version, meta.base.dsh);

  const valid = runNode(["meta", "--mode", "release", "--check-tag", meta.tag, "--get", "RELEASE_TAG"]);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout.trim(), meta.tag);

  const wrongTag = runNode(["meta", "--mode", "release", "--check-tag", "v0.3.3"]);
  assert.notEqual(wrongTag.status, 0, "a generic v* tag must not be accepted as the cloud release tag");
  assert.match(wrongTag.stderr, /does not match/);

  const wrongMode = runNode(["meta", "--mode", "publish"]);
  assert.notEqual(wrongMode.status, 0);
});

test("meta writes the expected GitHub Actions outputs", () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-meta-"));
  try {
    const output = join(tmp, "github-output");
    writeFileSync(output, "");
    const run = runNode(["meta", "--mode", "verification", "--github-output"], { GITHUB_OUTPUT: output });
    assert.equal(run.status, 0, run.stderr);
    const text = readFileSync(output, "utf8");
    assert.match(text, /^PRODUCT_VERSION=0\.3\.3$/m);
    assert.match(text, /^RELEASE_TAG=cloud-v0\.3\.3$/m);
    assert.match(text, /^DSH_VERSION=0\.3\.0-rc\.4$/m);
    assert.match(text, /^RELEASE_MODE=verification$/m);
    assert.match(text, /^PRERELEASE=false$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("frozen DSH vendor tarball, checksum and resolved tree match the cloud base version", () => {
  const version = META.base.dsh;
  const tarball = join(ROOT, "infra/vendor/dsh", `deepseek-ai-dsh-${version}.tgz`);
  assert.ok(existsSync(tarball), `vendor tarball for cloud base ${version} must exist`);
  const checksumLine = readRoot("infra/vendor/dsh/SHA256SUMS")
    .split("\n")
    .find((line) => line.endsWith(`./deepseek-ai-dsh-${version}.tgz`));
  assert.ok(checksumLine, `SHA256SUMS must list deepseek-ai-dsh-${version}.tgz`);
  assert.equal(
    checksumLine.split(/\s+/)[0],
    sha256(tarball),
    "vendor tarball must match its recorded SHA-256",
  );
  assert.match(
    readRoot("infra/vendor/dsh/resolved-tree.txt"),
    new RegExp(`^@deepseek-ai/dsh@${version.replace(/\./g, "\\.")}$`, "m"),
    "resolved-tree.txt must be regenerated for the frozen cloud base",
  );
});

test("cloud build and release workflows are separate and keep dispatch build-only", () => {
  const buildWorkflow = parseYaml(readRoot(".github/workflows/build-cloud.yml")) as WorkflowFile;
  const on = buildWorkflow.on;
  assert.deepEqual(on?.push?.tags, ["cloud-v*"], "only cloud-v* tags may trigger the cloud release line");
  assert.equal(on?.push?.branches, undefined);
  assert.ok(on?.workflow_dispatch !== undefined, "workflow_dispatch must stay available");
  assert.equal(Object.hasOwn(on ?? {}, "pull_request"), false, "pull requests must not publish");
  assert.equal(Object.hasOwn(on ?? {}, "schedule"), false);

  assert.deepEqual(buildWorkflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(buildWorkflow.jobs), ["image"], "the build workflow must not package or release");
  const image = getJob(buildWorkflow, "image");
  assert.deepEqual(image.permissions, { contents: "read", packages: "write" });

  // build-only: login, immutable-tag guard and image push happen only on tag push.
  const login = getStep(image, "Login to GHCR");
  assert.equal(login.if, "github.event_name == 'push'");
  const build = getStep(image, "Build and push");
  assert.match(String(build.with?.push ?? ""), /github\.event_name == 'push'/);
  assert.match(String(build.with?.tags ?? ""), /RELEASE_TAG/);
  assert.equal(/:latest\b/.test(String(build.with?.tags ?? "")), false, "cloud image tags must not use latest");
  const overwriteGuard = getStep(image, "Refuse to overwrite an existing cloud image tag (tag push only)");
  assert.equal(overwriteGuard.if, "github.event_name == 'push'");
  assert.match(overwriteGuard.run ?? "", /docker buildx imagetools inspect/);
  const tagCheck = getStep(image, "Verify tag commit is on main (tag push only)");
  assert.equal(tagCheck.if, "github.event_name == 'push'");
  assert.match(tagCheck.run ?? "", /git merge-base --is-ancestor/);

  const writeMetadata = getStep(image, "Write cloud build metadata (tag push only)");
  assert.match(writeMetadata.run ?? "", /imageDigest/);
  const uploadMetadata = getStep(image, "Upload cloud build metadata (tag push only)");
  assert.equal(uploadMetadata.if, "github.event_name == 'push'");
  assert.equal(String(uploadMetadata.with?.name ?? ""), "cloud-build");

  // Official actions (actions/* and docker/*) plus gh CLI only; no third-party release action.
  for (const job of Object.values(buildWorkflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses !== undefined) {
        assert.match(step.uses, /^(actions|docker)\//, `${step.name ?? "step"} uses an unexpected action`);
      }
    }
  }

  const releaseWorkflow = parseYaml(readRoot(".github/workflows/release-cloud.yml")) as WorkflowFile;
  assert.equal(Object.hasOwn(releaseWorkflow.on ?? {}, "push"), false, "release is driven by the completed build run, not by a second tag trigger");
  assert.deepEqual(releaseWorkflow.on?.workflow_run?.workflows, ["build cloud"]);
  assert.deepEqual(releaseWorkflow.on?.workflow_run?.types, ["completed"]);
  assert.deepEqual(releaseWorkflow.permissions, { contents: "read", actions: "read" });
  assert.deepEqual(Object.keys(releaseWorkflow.jobs).sort(), ["package", "release"]);

  const pkg = getJob(releaseWorkflow, "package");
  const release = getJob(releaseWorkflow, "release");
  assert.deepEqual(pkg.permissions, { actions: "read", contents: "read" });
  assert.deepEqual(release.permissions, { actions: "read", contents: "write" });
  assert.match(pkg.if ?? "", /workflow_run\.event == 'push'/);
  assert.match(pkg.if ?? "", /workflow_run\.conclusion == 'success'/);
  for (const output of ["product_version", "release_tag", "dsh_version", "image_digest", "prerelease"]) {
    assert.ok(output in (pkg.outputs ?? {}), `package job must expose ${output}`);
  }
  const checkout = getStep(pkg, "Checkout release commit");
  assert.equal(String(checkout.with?.ref ?? ""), "${{ github.event.workflow_run.head_sha }}");
  const downloadBuild = getStep(pkg, "Download cloud build metadata");
  assert.equal(String(downloadBuild.with?.name ?? ""), "cloud-build");
  assert.equal(String(downloadBuild.with?.["run-id"] ?? ""), "${{ github.event.workflow_run.id }}");
  assert.ok(getStep(pkg, "Read cloud build metadata"));
  assert.ok(getStep(pkg, "Validate cloud build metadata against release metadata"));
  assert.ok(getStep(pkg, "Build deployment package assets"));
  const uploadAssets = getStep(pkg, "Upload release assets");
  assert.equal(String(uploadAssets.with?.name ?? ""), "cloud-release-assets");

  assert.match(release.if ?? "", /needs\.package\.result == 'success'/);
  assert.equal(release.environment, "cloud-release");
  const publish = getStep(release, "Verify tag, manifest and checksums; publish GitHub release");
  assert.match(publish.run ?? "", /sha256sum -c SHA256SUMS/);
  assert.match(publish.run ?? "", /gh api .*commits\/\$RELEASE_TAG/);
  assert.match(publish.run ?? "", /gh release view/);
  assert.match(publish.run ?? "", /gh release create "\$RELEASE_TAG"/);
  assert.match(publish.run ?? "", /--verify-tag/);
  assert.match(publish.run ?? "", /--prerelease/);
  assert.match(publish.run ?? "", /--latest=false/);
  assert.match(publish.run ?? "", /release_args\+=\(--latest\)/, "stable metadata must publish with --latest");
  assert.match(publish.run ?? "", /\$\{DSH_VERSION\}/);
  assert.match(publish.env?.SOURCE_SHA ?? "", /workflow_run\.head_sha/);
  const releaseCommand = (publish.run ?? "").split("gh release create").pop() ?? "";
  assert.match(releaseCommand, /"\$bundle" "\$manifest" "\$deploy"/);
  assert.equal(
    /"\$upgrade"|RELEASE_NOTES\.md|SHA256SUMS/.test(releaseCommand),
    false,
    "only the bundle, manifest and deploy bootstrap may be GitHub Release assets",
  );

  for (const job of Object.values(releaseWorkflow.jobs)) {
    if (job === release) continue;
    for (const step of job.steps ?? []) {
      assert.equal(/gh release create/.test(step.run ?? ""), false, "only the release job may create a Release");
    }
  }
  for (const job of Object.values(releaseWorkflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses !== undefined) {
        assert.match(step.uses, /^(actions|docker)\//, `${step.name ?? "step"} uses an unexpected action`);
      }
    }
  }
  for (const job of [image, pkg]) {
    for (const step of job.steps ?? []) {
      assert.equal(/gh release create/.test(step.run ?? ""), false, "only the release job may create a Release");
    }
  }
});

test("workflow matrix is the 3x3 check/build/release layout plus the Android release", () => {
  const directory = join(ROOT, ".github/workflows");
  const files = readdirSync(directory).filter((name) => name.endsWith(".yml")).sort();
  assert.deepEqual(files, [
    "build-client-agent.yml",
    "build-client-ui.yml",
    "build-cloud.yml",
    "check-client-agent.yml",
    "check-client-ui.yml",
    "check-cloud.yml",
    "release-android.yml",
    "release-client-agent.yml",
    "release-client-ui.yml",
    "release-cloud.yml",
  ]);
  for (const removed of ["core-tests.yml", "cloud-image.yml", "client-release.yml"]) {
    assert.equal(existsSync(join(directory, removed)), false, `${removed} must stay removed`);
  }

  const expectedTriggers: Record<string, string[]> = {
    "check-cloud.yml": ["pull_request", "push", "workflow_dispatch"],
    "check-client-agent.yml": ["pull_request", "push", "workflow_dispatch"],
    "check-client-ui.yml": ["workflow_dispatch"],
    "build-cloud.yml": ["push", "workflow_dispatch"],
    "build-client-agent.yml": ["push", "workflow_dispatch"],
    "build-client-ui.yml": ["workflow_dispatch"],
    "release-cloud.yml": ["workflow_run"],
    "release-client-agent.yml": ["workflow_run"],
    "release-client-ui.yml": ["workflow_dispatch"],
    "release-android.yml": ["push"],
  };
  for (const [file, expected] of Object.entries(expectedTriggers)) {
    const workflow = parseYaml(readRoot(`.github/workflows/${file}`)) as WorkflowFile;
    assert.deepEqual(Object.keys(workflow.on ?? {}).sort(), [...expected].sort(), `${file} triggers`);
  }
});

test("production compose and Dockerfile COPY sources are valid", () => {
  const compose = parseYaml(readRoot("infra/docker/compose.prod.yml")) as {
    services?: Record<string, { image?: string; build?: unknown }>;
  };
  assert.match(compose.services?.dsh?.image ?? "", /\$\{ASTRO_IMAGE:\?/);
  assert.equal(compose.services?.dsh?.build, undefined);

  const dockerfile = readRoot("infra/docker/Dockerfile");
  const copySources = dockerfile
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("COPY "))
    .flatMap((line) => line.split(/\s+/).slice(1).filter((part) => !part.startsWith("--")).slice(0, -1));
  assert.ok(copySources.length > 0, "Dockerfile should COPY repo files");
  for (const source of copySources) {
    assert.ok(existsSync(join(ROOT, source)), `Dockerfile COPY source is missing: ${source}`);
  }
});

test("release build stages pinned assets with version, DSH base and verifiable checksums", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-release-build-"));
  try {
    const { outDir, manifest, packageDir } = buildReleaseAssets(tmp);
    const expectedAssets = [
      "RELEASE_NOTES.md",
      "SHA256SUMS",
      `${FW}-${META.version}.manifest.json`,
      `${FW}-${META.version}.tar.gz`,
      `cloud-deploy-${META.version}.sh`,
      `cloud-upgrade-${META.version}.sh`,
    ].sort();
    assert.deepEqual(readdirSync(outDir).sort(), expectedAssets);

    assert.equal(manifest.version, META.version);
    assert.equal(manifest.tag, META.tag);
    assert.equal(manifest.prerelease, false);
    assert.equal(manifest.distribution, "github-release");
    assert.equal(manifest.dsh.version, META.base.dsh);
    assert.equal(manifest.image.ref, IMAGE_REF);
    assert.equal(manifest.image.digest, IMAGE_DIGEST);
    assert.equal(manifest.image.published, true);
    assert.equal(manifest.source.commit, COMMIT);
    assert.equal(manifest.source.ref, `refs/tags/${META.tag}`);
    assert.equal(/latest/.test(JSON.stringify(manifest)), false);

    const packageFiles = [
      ".env.example",
      "README.md",
      "SHA256SUMS",
      "backup.sh",
      "compose.prod.yml",
      "cordis.patch.example.yml",
      "deploy.sh",
      "dsh.env.example",
      "release.env",
      "release.json",
      "restore.sh",
      "upgrade.sh",
    ].sort();
    assert.deepEqual(readdirSync(packageDir).sort(), packageFiles);

    // 外部资产与包内文件的 SHA-256 都能用标准 sha256sum 复核；清单路径必须是相对、无穿越。
    for (const cwd of [outDir, packageDir]) {
      const check = spawnSync("sha256sum", ["-c", "SHA256SUMS"], { cwd, encoding: "utf8" });
      assert.equal(check.status, 0, check.stderr || check.stdout);
    }
    const externalChecksums = readFileSync(join(outDir, "SHA256SUMS"), "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const match = line.match(/^([0-9a-f]{64})  (.+)$/);
        assert.ok(match, `bad checksum line: ${line}`);
        return { hash: match[1] as string, name: match[2] as string };
      });
    assert.deepEqual(
      externalChecksums.map((entry) => entry.name).sort(),
      expectedAssets.filter((name) => name !== "SHA256SUMS").sort(),
    );
    for (const entry of externalChecksums) {
      assert.match(entry.hash, /^[0-9a-f]{64}$/);
      assert.equal(entry.name.includes("/"), false);
      assert.equal(entry.name.includes(".."), false);
    }

    // 包内固定镜像：.env.example 的 ASTRO_IMAGE 必须等于 manifest 的 tag@digest。
    const envExample = readFileSync(join(packageDir, ".env.example"), "utf8");
    assert.ok(envExample.split("\n").includes(`ASTRO_IMAGE=${IMAGE_REF}`), "package env example must pin tag@digest");
    assert.equal(/:latest\b/.test(envExample), false);
    const releaseEnv = readFileSync(join(packageDir, "release.env"), "utf8");
    assert.match(releaseEnv, new RegExp(`^IMAGE_REF=${IMAGE_REF.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    assert.match(releaseEnv, new RegExp(`^DSH_VERSION=${META.base.dsh.replace(/\./g, "\\.")}$`, "m"));
    assert.match(releaseEnv, /^IMAGE_PUBLISHED=true$/m);
    assert.match(releaseEnv, /^RELEASE_MODE=release$/m);

    const readme = readFileSync(join(packageDir, "README.md"), "utf8");
    assert.match(readme, new RegExp(META.version.replace(/\./g, "\\.")));
    assert.match(readme, new RegExp(META.base.dsh.replace(/\./g, "\\.")));
    assert.ok(readme.includes(IMAGE_REF));
    assert.match(readme, /cloud-deploy-/);
    assert.match(readme, /bash upgrade\.sh/);
    assert.equal(/cloud-upgrade-/.test(readme), false, "bundle README must not reference a removed release upgrade bootstrap");

    const notes = readFileSync(join(outDir, "RELEASE_NOTES.md"), "utf8");
    assert.ok(notes.includes(META.version));
    assert.ok(notes.includes(META.base.dsh));
    assert.ok(notes.includes(IMAGE_DIGEST));
    assert.ok(notes.includes(sha256(join(outDir, `${FW}-${META.version}.tar.gz`))));
    assert.match(notes, /cloud-deploy-/);
    assert.match(notes, /bash upgrade\.sh/);
    assert.equal(/cloud-upgrade-/.test(notes), false, "release notes must not reference a removed release upgrade bootstrap");
    assert.equal(
      /sha256sum -c SHA256SUMS/.test(notes),
      false,
      "release notes must not instruct users to verify a removed outer SHA256SUMS asset",
    );
    // 稳定版发行说明不能继续把本版本描述为 beta 预发布。
    assert.match(notes, /正式版（stable）/);
    assert.equal(/\*\*预发布（prerelease）\*\*/.test(notes), false);
    assert.equal(/本版本为 beta 预发布/.test(notes), false);
    assert.equal(/已知边界（beta）/.test(readme), false);

    // 生成物里不能残留模板占位符（@KEY@）。
    const textAssets = [
      "RELEASE_NOTES.md",
      `${FW}-${META.version}.manifest.json`,
      `cloud-deploy-${META.version}.sh`,
      `cloud-upgrade-${META.version}.sh`,
    ];
    for (const file of textAssets) {
      assert.equal(/@[A-Z][A-Z0-9_]*@/.test(readFileSync(join(outDir, file), "utf8")), false, `${file} has a placeholder`);
    }
    for (const file of packageFiles) {
      if (file === "SHA256SUMS") continue;
      assert.equal(
        /@[A-Z][A-Z0-9_]*@/.test(readFileSync(join(packageDir, file), "utf8")),
        false,
        `${file} has a placeholder`,
      );
    }

    // 包内脚本与生成的 bootstrap 脚本语法正确。
    for (const file of ["deploy.sh", "upgrade.sh", "backup.sh", "restore.sh"]) {
      const syntax = spawnSync("bash", ["-n", join(packageDir, file)], { encoding: "utf8" });
      assert.equal(syntax.status, 0, `${file}: ${syntax.stderr}`);
    }
    for (const file of [`cloud-deploy-${META.version}.sh`, `cloud-upgrade-${META.version}.sh`]) {
      const syntax = spawnSync("bash", ["-n", join(outDir, file)], { encoding: "utf8" });
      assert.equal(syntax.status, 0, `${file}: ${syntax.stderr}`);
    }

    const bootstrap = readFileSync(join(outDir, `cloud-deploy-${META.version}.sh`), "utf8");
    assert.ok(bootstrap.includes(`ASSET_SHA256="${sha256(join(outDir, `${FW}-${META.version}.tar.gz`))}"`));
    assert.ok(bootstrap.includes(`TAG="${META.tag}"`));
    assert.ok(bootstrap.includes(`REPOSITORY="${META.repository}"`));
    assert.match(bootstrap, /sha256sum -c -/);
    assert.match(bootstrap, /releases\/download/);

    // build-only 防护：release 模式必须显式 digest，verification 模式不接受 digest。
    const noDigest = runNode(buildArgs(join(tmp, "no-digest"), "release"));
    assert.notEqual(noDigest.status, 0, "release build must require an image digest");
    assert.match(noDigest.stderr, /image-digest/);
    const withDigest = runNode(buildArgs(join(tmp, "verify-with-digest"), "verification", { digest: IMAGE_DIGEST }));
    assert.notEqual(withDigest.status, 0, "verification build must not claim a published digest");
    assert.match(withDigest.stderr, /verification builds must not set --image-digest/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("verification build is clearly distinct and deployment scripts refuse it", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-verification-"));
  try {
    const outDir = join(tmp, "assets");
    const run = runNode(buildArgs(outDir, "verification"));
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(readdirSync(outDir).sort(), [
      "SHA256SUMS",
      `${FW}-${META.version}-verification.manifest.json`,
      `${FW}-${META.version}-verification.tar.gz`,
    ]);
    assert.equal(existsSync(join(outDir, `cloud-deploy-${META.version}.sh`)), false);
    assert.equal(existsSync(join(outDir, `cloud-upgrade-${META.version}.sh`)), false);
    assert.equal(existsSync(join(outDir, "RELEASE_NOTES.md")), false);

    const manifest = JSON.parse(readFileSync(join(outDir, `${FW}-${META.version}-verification.manifest.json`), "utf8")) as ReleaseManifest;
    assert.equal(manifest.distribution, "workflow-artifact-verification");
    assert.equal(manifest.image.published, false);
    assert.equal(manifest.image.digest, null);
    assert.equal(manifest.image.ref, null);
    assert.equal(manifest.version, META.version);
    assert.equal(manifest.dsh.version, META.base.dsh);
    assert.equal(manifest.source.ref, "refs/heads/main");

    const extracted = join(tmp, "extracted");
    mkdirSync(extracted, { recursive: true });
    const tar = spawnSync("tar", ["-xzf", join(outDir, `${FW}-${META.version}-verification.tar.gz`), "-C", extracted], {
      encoding: "utf8",
    });
    assert.equal(tar.status, 0, tar.stderr);
    const packageDir = join(extracted, `${FW}-${META.version}-verification`);

    const help = runBash(join(packageDir, "deploy.sh"), ["--help"]);
    assert.equal(help.status, 0, help.stderr);
    const deploy = runBash(join(packageDir, "deploy.sh"), []);
    assert.notEqual(deploy.status, 0, "verification package must not be deployable");
    assert.match(deploy.stderr, /验证构建/);
    assert.match(deploy.stderr, /拒绝部署/);
    const upgrade = runBash(join(packageDir, "upgrade.sh"), ["--target", packageDir]);
    assert.notEqual(upgrade.status, 0, "verification package must not be upgradeable");
    assert.match(upgrade.stderr, /验证构建/);
    assert.match(upgrade.stderr, /拒绝升级/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("cloud deploy bootstrap downloads the pinned release, prepares config, then deploys with the pinned image", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-bootstrap-"));
  try {
    const { outDir } = buildReleaseAssets(tmp);
    const bin = join(tmp, "bin");
    mkdirSync(bin, { recursive: true });
    const dockerLog = join(tmp, "docker.log");
    const setupLog = join(tmp, "setup.log");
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
    writeExecutable(
      join(bin, "docker"),
      [
        `printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"`,
        'case "$*" in',
        '  *"--user 10001:10001"*)',
        '    if [ -f "$FAKE_PROBE_STATE" ]; then exit 0; fi',
        '    : > "$FAKE_PROBE_STATE"',
        "    exit 1 ;;",
        "esac",
        "exit 0",
      ].join("\n"),
    );
    writeExecutable(join(bin, "gh"), `printf 'gh %s\\n' "$*" >> "$FAKE_SETUP_LOG"\nexit 1`);
    writeFileSync(setupLog, "");

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      ASTRO_RELEASE_BASE_URL: "https://releases.invalid/astronexus/",
      FAKE_CURL_SOURCE: join(outDir, `${FW}-${META.version}.tar.gz`),
      FAKE_DOCKER_LOG: dockerLog,
      FAKE_PROBE_STATE: join(tmp, "workspace-probe.state"),
      FAKE_SETUP_LOG: setupLog,
    };
    const bootstrap = join(outDir, `cloud-deploy-${META.version}.sh`);
    const target = join(tmp, "astronexus-cloud");

    // 第一次：下载、校验、解包、创建配置骨架；不需要 Docker。
    const prepare = runBash(bootstrap, ["--dir", target, "--", "--prepare"], env);
    assert.equal(prepare.status, 0, prepare.stderr);
    assert.equal(existsSync(dockerLog), false, "prepare must not invoke Docker");
    assert.ok(readFileSync(join(target, ".env"), "utf8").includes(`ASTRO_IMAGE=${IMAGE_REF}`));
    assert.ok(readFileSync(join(target, "release.env"), "utf8").includes(`PRODUCT_VERSION=${META.version}`));
    assert.equal(statSync(join(target, ".env")).mode & 0o777, 0o600);
    assert.equal(statSync(join(target, "dsh.env")).mode & 0o777, 0o600);

    // 第二次（填好占位符后）：复用同一版本目录，用固定的 tag@digest 完成部署。
    const dshEnvPath = join(target, "dsh.env");
    writeFileSync(dshEnvPath, readFileSync(dshEnvPath, "utf8").replace("REPLACE_WITH_CLOUD_PROVIDER_KEY", "test-only-placeholder"));
    const deploy = runBash(bootstrap, ["--dir", target], env);
    assert.equal(deploy.status, 0, deploy.stderr);
    const dockerCalls = readFileSync(dockerLog, "utf8");
    assert.match(dockerCalls, new RegExp(`pull ${IMAGE_REF.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(dockerCalls, /compose -f compose\.prod\.yml up -d --wait --wait-timeout 180/);
    assert.match(
      dockerCalls,
      /compose -f compose\.prod\.yml exec -T dsh node \/opt\/astronexus\/gateway\/cli\.mjs doctor/,
      "deploy must run the post-start device-route doctor",
    );
    assert.match(
      dockerCalls,
      /--user 0:0 .*--entrypoint chown .* 10001:10001 \/workspace/,
      "deploy must repair a workspace root that container uid 10001 cannot write",
    );
    assert.match(deploy.stdout, /WORKSPACE_DIR 属主已修正为 10001:10001/);
    assert.equal(/gh /.test(readFileSync(setupLog, "utf8")), false, "the bootstrap must use the configured HTTPS source, not gh");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

type FakeInstall = {
  target: string;
  backupDir: string;
  bin: string;
  log: string;
  oldImage: string;
  oldVersion: string;
};

function writeOldDeployment(tmp: string, name: string, backupExitCode = 0): FakeInstall {
  const target = join(tmp, `${name}-target`);
  const backupDir = join(tmp, `${name}-backups`);
  const bin = join(tmp, `${name}-bin`);
  const log = join(tmp, `${name}.log`);
  mkdirSync(target, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const oldImage = "ghcr.io/stellinora/astronexus-dsh:cloud-v0.0.9@sha256:" + "9".repeat(64);
  const oldVersion = "0.0.9";
  writeFileSync(join(target, ".env"), `ASTRO_IMAGE=${oldImage}\nDSH_HOME_VOLUME=old-volume\nCUSTOM_SETTING=keep-me\n`);
  writeFileSync(join(target, "compose.prod.yml"), "services: {}\n");
  writeFileSync(join(target, "restore.sh"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(target, "backup.sh"), `#!/usr/bin/env bash\nprintf 'stale-backup image=%s volume=%s dir=%s\\n' "$ASTRO_IMAGE" "$DSH_HOME_VOLUME" "$1" >> "$FAKE_LOG"\nexit ${backupExitCode}\n`);
  writeFileSync(join(target, "release.env"), `PRODUCT_VERSION=${oldVersion}\nRELEASE_MODE=release\nIMAGE_REF=${oldImage}\n`);
  writeFileSync(join(target, "cordis.patch.yml"), "[]\n# user-owned config must survive\n");
  writeFileSync(join(target, "dsh.env"), "# user-owned secret file must survive\n");
  writeExecutable(join(bin, "docker"), `printf 'docker %s\\n' "$*" >> "$FAKE_LOG"\nexit 0`);
  return { target, backupDir, bin, log, oldImage, oldVersion };
}

function writeBundleBackup(packageDir: string, log: string, backupExitCode: number): void {
  const path = join(packageDir, "backup.sh");
  writeFileSync(
    path,
    `#!/usr/bin/env bash\nprintf 'backup image=%s volume=%s dir=%s source=bundle\\n' "$ASTRO_IMAGE" "$DSH_HOME_VOLUME" "$1" >> "${log}"\nexit ${backupExitCode}\n`,
  );
  chmodSync(path, 0o755);
}

test("upgrade stops, backs up, replaces managed files, repins the image and preserves user config", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-upgrade-"));
  try {
    const { packageDir, manifest } = buildReleaseAssets(tmp);
    // The target's stale backup.sh would fail; the new bundle's fixed backup.sh must be used.
    const install = writeOldDeployment(tmp, "old", 1);
    writeBundleBackup(packageDir, install.log, 0);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${install.bin}:${process.env.PATH ?? ""}`,
      FAKE_LOG: install.log,
    };

    const run = runBash(
      join(packageDir, "upgrade.sh"),
      ["--target", install.target, "--backup-dir", install.backupDir, "--no-start"],
      env,
    );
    assert.equal(run.status, 0, run.stderr);
    const log = readFileSync(install.log, "utf8").trim().split("\n");
    const stopIndex = log.findIndex((line) => line.includes("docker compose -f compose.prod.yml stop dsh"));
    const backupIndex = log.findIndex((line) => line.startsWith("backup "));
    const configIndex = log.findIndex((line) => line.includes("docker compose -f compose.prod.yml config --quiet"));
    assert.ok(stopIndex >= 0, "upgrade must stop the service first");
    assert.ok(backupIndex > stopIndex, "backup must run after the service is stopped");
    assert.ok(configIndex > backupIndex, "new config validation must run after the backup");
    assert.ok(log[backupIndex]?.includes(`image=${install.oldImage}`));
    assert.ok(log[backupIndex]?.includes("volume=old-volume"));
    assert.ok(log[backupIndex]?.includes("source=bundle"), "upgrade must use the new bundle's backup.sh");
    assert.equal(log.some((line) => line.startsWith("stale-backup ")), false, "the target's stale backup.sh must not run");
    assert.equal(log.some((line) => line.includes(" up -d")), false, "--no-start must not start the service");
    assert.ok(
      log.some((line) => line.includes("--user 10001:10001") && line.includes(String(manifest.image.ref))),
      "upgrade must probe workspace writability with the new image",
    );

    const updatedEnv = readFileSync(join(install.target, ".env"), "utf8");
    assert.ok(updatedEnv.includes(`ASTRO_IMAGE=${manifest.image.ref}`));
    assert.ok(updatedEnv.includes("CUSTOM_SETTING=keep-me"), "unmanaged .env values must be preserved");
    assert.equal(readFileSync(join(install.target, "release.env"), "utf8").includes(`PRODUCT_VERSION=${META.version}`), true);
    assert.ok(readFileSync(join(install.target, "README.md"), "utf8").includes(META.version));
    assert.equal(readFileSync(join(install.target, "cordis.patch.yml"), "utf8"), "[]\n# user-owned config must survive\n");
    assert.equal(readFileSync(join(install.target, "dsh.env"), "utf8"), "# user-owned secret file must survive\n");
    assert.equal(statSync(join(install.target, ".env")).mode & 0o777, 0o600);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("upgrade aborts without changing config and tries to restart the old service when backup fails", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-upgrade-fail-"));
  try {
    const { packageDir } = buildReleaseAssets(tmp);
    // The stale target backup.sh would succeed; only the bundle backup.sh fails, proving
    // the failure path is driven by the script that actually ran.
    const install = writeOldDeployment(tmp, "oldfail", 0);
    writeBundleBackup(packageDir, install.log, 1);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${install.bin}:${process.env.PATH ?? ""}`,
      FAKE_LOG: install.log,
    };
    const beforeEnv = readFileSync(join(install.target, ".env"), "utf8");
    const beforeRelease = readFileSync(join(install.target, "release.env"), "utf8");

    const run = runBash(
      join(packageDir, "upgrade.sh"),
      ["--target", install.target, "--backup-dir", install.backupDir, "--no-start"],
      env,
    );
    assert.notEqual(run.status, 0, "a failed backup must abort the upgrade");
    assert.match(run.stderr, /备份失败/);
    const log = readFileSync(install.log, "utf8");
    assert.match(log, /^backup .*source=bundle$/m);
    assert.equal(/^stale-backup /m.test(log), false, "the target's stale backup.sh must not run");
    assert.match(log, /docker compose -f compose\.prod\.yml start dsh/, "the script should try to restart the old service");
    assert.equal(readFileSync(join(install.target, ".env"), "utf8"), beforeEnv, ".env must stay unchanged");
    assert.equal(readFileSync(join(install.target, "release.env"), "utf8"), beforeRelease, "release.env must stay unchanged");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("upgrade rejects an incomplete bundle before stopping the service or touching the target", { skip: !canRunShellTests }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "astro-cloud-upgrade-incomplete-"));
  try {
    const { packageDir } = buildReleaseAssets(tmp);
    const install = writeOldDeployment(tmp, "incomplete");
    rmSync(join(packageDir, "README.md"));
    const beforeEnv = readFileSync(join(install.target, ".env"), "utf8");
    const run = runBash(
      join(packageDir, "upgrade.sh"),
      ["--target", install.target, "--backup-dir", install.backupDir, "--no-start"],
      {
        ...process.env,
        PATH: `${install.bin}:${process.env.PATH ?? ""}`,
        FAKE_LOG: install.log,
      },
    );
    assert.notEqual(run.status, 0, "an incomplete bundle must not be applied");
    assert.match(run.stderr, /缺少 README\.md/);
    assert.equal(existsSync(install.log), false, "no Docker command may run for an incomplete bundle");
    assert.equal(readFileSync(join(install.target, ".env"), "utf8"), beforeEnv);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
