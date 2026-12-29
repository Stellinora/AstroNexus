#!/usr/bin/env node
// 云端（cloud）产品发行线的元数据校验与 GitHub Release 资产打包。
//
// 设计边界（见 release/README.md）：
// - 产品版本只来自 release/cloud.json；DSH 基座版本来自 infra/docker/Dockerfile 的
//   DSH_VERSION。本脚本只断言二者与元数据一致，绝不把产品版本写进 DSH 版本或反之。
// - 正式 release 必须显式给出 GHCR 镜像 digest，bundle 内固定为
//   repository:tag@sha256:...；workflow_dispatch 的 verification 构建不发布镜像，
//   产物带 -verification 后缀，manifest 标记 image.published=false，部署脚本会拒绝它。
// - 镜像不使用 latest；tag 使用 cloud-v<产品版本>。
//
// 用法：
//   node release/scripts/cloud-release.mjs meta [--mode release|verification]
//        [--check-tag <tag>] [--get <KEY>] [--github-output]
//   node release/scripts/cloud-release.mjs build --mode release|verification --out <空目录>
//        --commit <40 位 git sha> --source-ref <refs/...>
//        [--image-digest sha256:<64 位>] [--run-id <id>] [--generated-at <UTC Z 时间>]
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `cloud release metadata and asset builder

  meta  Validate release/cloud.json against the repository and print CI outputs.
  build Validate metadata and stage the deployment package and release assets.

  meta options:
    --mode release|verification   Default: release
    --check-tag <tag>             Require the tag to equal the metadata tag
    --get <KEY>                   Print one output value only
    --github-output               Append outputs to $GITHUB_OUTPUT

  build options:
    --mode release|verification   Default: release
    --out <dir>                   Required; must be absent or empty
    --image-digest <sha256:...>   Required in release mode, rejected in verification mode
    --commit <40-hex sha>         Required
    --source-ref <refs/...>       Required; release mode requires refs/tags/cloud-v<version>
    --run-id <id>                 Optional workflow run id
    --generated-at <UTC time>     Optional YYYY-MM-DDTHH:MM:SSZ override

  Examples:
    node release/scripts/cloud-release.mjs meta --mode release --check-tag cloud-v0.3.0-alpha.3 --github-output
    node release/scripts/cloud-release.mjs build --mode release --out /tmp/cloud-assets \\
      --image-digest sha256:<64-hex> --commit <40-hex> --source-ref refs/tags/cloud-v0.3.0-alpha.3
`;

function fail(message) {
  console.error(`[cloud-release] ${message}`);
  process.exit(1);
}

function parseOptions(argv, booleanOptions = new Set()) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--") || argument === "--") {
      throw new Error(`unexpected argument: ${argument}`);
    }
    const equals = argument.indexOf("=");
    const key = equals === -1 ? argument.slice(2) : argument.slice(2, equals);
    if (booleanOptions.has(key)) {
      if (equals !== -1) throw new Error(`--${key} does not take a value`);
      options[key] = true;
      continue;
    }
    if (equals !== -1) {
      options[key] = argument.slice(equals + 1);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`--${key} requires a value`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

function ensureKnownOptions(options, allowed) {
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) throw new Error(`unknown option --${key}`);
  }
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function parseMode(value) {
  const mode = value ?? "release";
  if (mode !== "release" && mode !== "verification") {
    throw new Error("--mode must be release or verification");
  }
  return mode;
}

function loadMetadata() {
  const metaPath = join(ROOT, "release/cloud.json");
  let meta;
  try {
    meta = JSON.parse(readText(metaPath));
  } catch (error) {
    throw new Error(`cannot read ${metaPath}: ${error.message}`);
  }

  const errors = [];
  const check = (condition, message) => {
    if (!condition) errors.push(message);
  };

  check(meta !== null && typeof meta === "object" && !Array.isArray(meta), "release/cloud.json must be an object");
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
    throw new Error(errors.join("\n"));
  }

  check(meta.schemaVersion === 1, "schemaVersion must be 1");
  check(meta.line === "cloud", "line must be cloud");
  check(typeof meta.product === "string" && meta.product.length > 0, "product must be a non-empty string");

  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;
  const versionMatch = typeof meta.version === "string" ? meta.version.match(semver) : null;
  check(Boolean(versionMatch), "version must be a SemVer product version such as 0.1.0");
  check(typeof meta.prerelease === "boolean", "prerelease must be true or false");
  if (versionMatch) {
    const prereleasePart = versionMatch[4] ?? null;
    check(meta.prerelease === (prereleasePart !== null), "prerelease must match whether version has a prerelease suffix");
    const expectedChannel = prereleasePart ? prereleasePart.split(".")[0] : "stable";
    check(meta.channel === expectedChannel, `channel must be ${expectedChannel} for version ${meta.version}`);
  }
  check(typeof meta.channel === "string" && /^[a-z][a-z0-9-]*$/.test(meta.channel ?? ""), "channel must be lowercase [a-z0-9-]");
  check(typeof meta.tag === "string" && meta.tag === `cloud-v${meta.version}`, "tag must be cloud-v<version>");
  check(
    typeof meta.repository === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(meta.repository ?? ""),
    "repository must be owner/name",
  );

  const image = meta.image;
  check(image !== null && typeof image === "object" && !Array.isArray(image), "image must be an object");
  const imageRepository = image?.repository;
  check(
    typeof imageRepository === "string" && /^ghcr\.io\/[a-z0-9-]+\/[a-z0-9._-]+$/.test(imageRepository ?? ""),
    "image.repository must be a ghcr.io owner/name reference without a tag or digest",
  );
  check(image?.platform === "linux/amd64", "image.platform must be linux/amd64");

  const base = meta.base;
  check(base !== null && typeof base === "object" && !Array.isArray(base), "base must be an object");

  const dockerfilePath = join(ROOT, "infra/docker/Dockerfile");
  if (!existsSync(dockerfilePath)) {
    errors.push("infra/docker/Dockerfile is missing");
  } else {
    const dockerfile = readText(dockerfilePath);
    const dshArg = dockerfile.match(/^ARG\s+DSH_VERSION=(\S+)\s*$/m)?.[1];
    check(
      dshArg === base?.dsh,
      `base.dsh (${base?.dsh}) must equal Dockerfile ARG DSH_VERSION (${dshArg ?? "missing"})`,
    );
    const nodeArg = dockerfile.match(/^ARG\s+NODE_IMAGE=node:([^-\s]+)-bookworm-slim@sha256:([0-9a-f]{64})\s*$/m);
    check(
      nodeArg?.[1] === base?.node,
      `base.node (${base?.node}) must equal the Dockerfile NODE_IMAGE Node version (${nodeArg?.[1] ?? "missing"})`,
    );
    check(Boolean(nodeArg), "Dockerfile NODE_IMAGE must pin the official node image by digest");
  }

  const bundlePath = join(ROOT, "plugin-cloud/bundle/package.json");
  if (!existsSync(bundlePath)) {
    errors.push("plugin-cloud/bundle/package.json is missing");
  } else {
    try {
      const bundle = JSON.parse(readText(bundlePath));
      check(
        bundle?.engines?.dsh === base?.dsh,
        `base.dsh (${base?.dsh}) must equal plugin-cloud/bundle engines.dsh (${bundle?.engines?.dsh ?? "missing"})`,
      );
    } catch (error) {
      errors.push(`cannot parse plugin-cloud/bundle/package.json: ${error.message}`);
    }
  }

  if (errors.length > 0) throw new Error(errors.join("\n"));
  return meta;
}

function buildOutputs(meta, mode) {
  return {
    PRODUCT_VERSION: meta.version,
    RELEASE_TAG: meta.tag,
    DSH_VERSION: meta.base.dsh,
    NODE_VERSION: meta.base.node,
    IMAGE_REPOSITORY: meta.image.repository,
    IMAGE_PLATFORM: meta.image.platform,
    REPOSITORY: meta.repository,
    CHANNEL: meta.channel,
    PRERELEASE: String(meta.prerelease),
    RELEASE_MODE: mode,
  };
}

function runMeta(argv) {
  const options = parseOptions(argv, new Set(["github-output"]));
  ensureKnownOptions(options, new Set(["mode", "check-tag", "get", "github-output"]));
  const mode = parseMode(options.mode);
  const meta = loadMetadata();

  if (options["check-tag"] !== undefined && options["check-tag"] !== meta.tag) {
    throw new Error(`tag ${options["check-tag"]} does not match ${meta.tag}; cloud release tags must be cloud-v<version>`);
  }

  const outputs = buildOutputs(meta, mode);
  if (options.get !== undefined) {
    if (!(options.get in outputs)) throw new Error(`unknown output ${options.get}`);
    process.stdout.write(`${outputs[options.get]}\n`);
    return;
  }

  if (options["github-output"]) {
    const outputFile = process.env.GITHUB_OUTPUT;
    if (!outputFile) throw new Error("GITHUB_OUTPUT is not set");
    appendFileSync(outputFile, `${Object.entries(outputs).map(([key, value]) => `${key}=${value}`).join("\n")}\n`);
  }

  console.log(
    `cloud release metadata: mode=${mode} product=${meta.version} tag=${meta.tag} dsh=${meta.base.dsh} image=${meta.image.repository}:${meta.tag}`,
  );
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function listFiles(dir, base = dir) {
  const entries = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...listFiles(absolute, base));
    } else if (entry.isFile()) {
      entries.push(relative(base, absolute).split(sep).join("/"));
    }
  }
  return entries;
}

function renderTemplate(template, variables, sourceName) {
  let rendered = template;
  for (const [key, value] of Object.entries(variables)) {
    rendered = rendered.replaceAll(`@${key}@`, String(value));
  }
  const unresolved = [...new Set(rendered.match(/@[A-Z][A-Z0-9_]*@/g) ?? [])];
  if (unresolved.length > 0) {
    throw new Error(`${sourceName} has unresolved template placeholders: ${unresolved.join(", ")}`);
  }
  return rendered;
}

function runBuild(argv) {
  const options = parseOptions(argv);
  ensureKnownOptions(
    options,
    new Set(["mode", "out", "image-digest", "commit", "source-ref", "run-id", "generated-at"]),
  );
  const mode = parseMode(options.mode);
  const meta = loadMetadata();

  const outDir = options.out;
  if (!outDir) throw new Error("--out is required");
  const resolvedOut = resolve(outDir);
  if (existsSync(resolvedOut)) {
    if (!statSync(resolvedOut).isDirectory()) throw new Error("--out must be a directory");
    if (readdirSync(resolvedOut).length > 0) throw new Error("--out must be empty");
  }

  const commit = options.commit ?? "";
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("--commit must be a full 40-character lowercase git SHA");

  const sourceRef = options["source-ref"] ?? "";
  if (!/^refs\/(heads|tags)\/.+$/.test(sourceRef)) {
    throw new Error("--source-ref must be a full git ref such as refs/heads/main or refs/tags/cloud-v...");
  }

  const runId = options["run-id"] ?? process.env.GITHUB_RUN_ID ?? "";
  if (runId !== "" && !/^[0-9]+$/.test(runId)) throw new Error("--run-id must be numeric when provided");

  const generatedAt = options["generated-at"] ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(generatedAt) || Number.isNaN(Date.parse(generatedAt))) {
    throw new Error("--generated-at must be a UTC timestamp like 2026-12-19T16:00:00Z");
  }

  const imageDigest = options["image-digest"] ?? "";
  const imagePublished = mode === "release";
  if (imagePublished) {
    if (!/^sha256:[0-9a-f]{64}$/.test(imageDigest)) {
      throw new Error("release builds require --image-digest sha256:<64 hex>; use --mode verification for build-only checks");
    }
    if (sourceRef !== `refs/tags/${meta.tag}`) {
      throw new Error(`release builds require --source-ref refs/tags/${meta.tag}, got ${sourceRef}`);
    }
  } else {
    if (imageDigest !== "") throw new Error("verification builds must not set --image-digest because no image is published");
  }

  const suffix = imagePublished ? "" : "-verification";
  const packageName = `astronexus-cloud-${meta.version}${suffix}`;
  const bundleAsset = `${packageName}.tar.gz`;
  const manifestAsset = `${packageName}.manifest.json`;
  const deployAsset = imagePublished ? `cloud-deploy-${meta.version}.sh` : null;
  const upgradeAsset = imagePublished ? `cloud-upgrade-${meta.version}.sh` : null;
  const notesAsset = imagePublished ? "RELEASE_NOTES.md" : null;
  const distribution = imagePublished ? "github-release" : "workflow-artifact-verification";
  const imageRef = imagePublished ? `${meta.image.repository}:${meta.tag}@${imageDigest}` : null;

  const sourceFiles = [
    ["infra/docker/compose.prod.yml", "compose.prod.yml"],
    ["infra/docker/.env.example", null],
    ["infra/docker/dsh.env.example", "dsh.env.example"],
    ["infra/docker/cordis.patch.example.yml", "cordis.patch.example.yml"],
    ["infra/docker/backup.sh", "backup.sh"],
    ["infra/docker/restore.sh", "restore.sh"],
    ["release/cloud/deploy.sh", "deploy.sh"],
    ["release/cloud/upgrade.sh", "upgrade.sh"],
    ["release/cloud/README.md.in", null],
    ["release/cloud/bootstrap.sh.in", null],
    ["release/cloud/release-notes.md.in", null],
  ];
  for (const [source] of sourceFiles) {
    if (!existsSync(join(ROOT, source))) throw new Error(`required source file is missing: ${source}`);
  }

  mkdirSync(resolvedOut, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "astronexus-cloud-release-"));
  const packageDir = join(workDir, packageName);
  try {
    mkdirSync(packageDir, { recursive: true });
    for (const [source, target] of sourceFiles) {
      if (target !== null) copyFileSync(join(ROOT, source), join(packageDir, target));
    }

    for (const script of ["backup.sh", "restore.sh", "deploy.sh", "upgrade.sh"]) {
      chmodSync(join(packageDir, script), 0o755);
    }

    let envExample = readText(join(ROOT, "infra/docker/.env.example"));
    if (imagePublished) {
      if (!/^ASTRO_IMAGE=/m.test(envExample)) {
        throw new Error("infra/docker/.env.example must contain an ASTRO_IMAGE= line");
      }
      // 替换整行，避免把“仓库:占位符”再拼成一个完整引用；包内固定为 repo:tag@digest。
      envExample = envExample.replace(/^ASTRO_IMAGE=.*$/m, `ASTRO_IMAGE=${imageRef}`);
    }
    writeFileSync(join(packageDir, ".env.example"), envExample);

    const variables = {
      PRODUCT_VERSION: meta.version,
      RELEASE_TAG: meta.tag,
      DSH_VERSION: meta.base.dsh,
      NODE_VERSION: meta.base.node,
      IMAGE_REPOSITORY: meta.image.repository,
      IMAGE_PLATFORM: meta.image.platform,
      IMAGE_REF: imageRef ?? "(not published — verification build)",
      IMAGE_DIGEST: imageDigest || "(not published — verification build)",
      IMAGE_PUBLISHED: String(imagePublished),
      RELEASE_REPOSITORY: meta.repository,
      CHANNEL: meta.channel,
      RELEASE_CHANNEL_LABEL: meta.prerelease ? `预发布（${meta.channel}）` : `正式版（${meta.channel}）`,
      RELEASE_CUTOVER_NOTE: meta.prerelease
        ? "不是生产 cutover 声明"
        : "不等于生产已 cutover，部署/升级仍需按维护窗口与仓库流程执行",
      PACKAGE_NAME: packageName,
      BUNDLE_ASSET: bundleAsset,
      MANIFEST_ASSET: manifestAsset,
      DEPLOY_ASSET: deployAsset ?? "(not generated for verification builds)",
      UPGRADE_ASSET: upgradeAsset ?? "(not generated for verification builds)",
      RELEASE_NOTES_ASSET: notesAsset ?? "(not generated for verification builds)",
      COMMIT: commit,
      SOURCE_REF: sourceRef,
      RUN_ID: runId || "(local)",
      GENERATED_AT: generatedAt,
      DISTRIBUTION: distribution,
      DISTRIBUTION_LABEL: imagePublished
        ? `GitHub Release ${meta.tag} (published)`
        : "workflow_dispatch build verification artifact (not published; do not deploy)",
    };

    const readme = renderTemplate(
      readText(join(ROOT, "release/cloud/README.md.in")),
      variables,
      "release/cloud/README.md.in",
    );
    writeFileSync(join(packageDir, "README.md"), readme);

    const releaseEnv = [
      "# Generated by release/scripts/cloud-release.mjs; do not edit by hand.",
      "RELEASE_SCHEMA_VERSION=1",
      `PRODUCT_VERSION=${meta.version}`,
      `RELEASE_TAG=${meta.tag}`,
      `DSH_VERSION=${meta.base.dsh}`,
      `NODE_VERSION=${meta.base.node}`,
      `IMAGE_REPOSITORY=${meta.image.repository}`,
      `IMAGE_TAG=${meta.tag}`,
      `IMAGE_DIGEST=${imageDigest}`,
      `IMAGE_REF=${imageRef ?? ""}`,
      `IMAGE_PUBLISHED=${imagePublished}`,
      `RELEASE_MODE=${mode}`,
      `RELEASE_DISTRIBUTION=${distribution}`,
      `RELEASE_REPOSITORY=${meta.repository}`,
      `RELEASE_COMMIT=${commit}`,
      `RELEASE_REF=${sourceRef}`,
      `RELEASE_ASSET=${bundleAsset}`,
      "",
    ].join("\n");
    writeFileSync(join(packageDir, "release.env"), releaseEnv);

    const manifest = {
      schemaVersion: 1,
      line: "cloud",
      product: meta.product,
      version: meta.version,
      tag: meta.tag,
      channel: meta.channel,
      prerelease: meta.prerelease,
      distribution,
      dsh: { version: meta.base.dsh, node: meta.base.node },
      image: {
        repository: meta.image.repository,
        tag: meta.tag,
        digest: imagePublished ? imageDigest : null,
        ref: imageRef,
        platform: meta.image.platform,
        published: imagePublished,
      },
      source: {
        repository: meta.repository,
        commit,
        ref: sourceRef,
        ...(runId ? { workflowRun: runId } : {}),
      },
      generatedAt,
    };
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(join(packageDir, "release.json"), manifestText);

    const internalChecksums = listFiles(packageDir)
      .filter((file) => file !== "SHA256SUMS")
      .sort()
      .map((file) => `${sha256File(join(packageDir, file))}  ${file}`)
      .join("\n");
    writeFileSync(join(packageDir, "SHA256SUMS"), `${internalChecksums}\n`);

    const tarResult = spawnSync(
      "tar",
      ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-C", workDir, "-czf", join(resolvedOut, bundleAsset), packageName],
      { encoding: "utf8" },
    );
    if (tarResult.error) throw new Error(`tar is required to build the deployment bundle: ${tarResult.error.message}`);
    if (tarResult.status !== 0) throw new Error(`tar failed: ${tarResult.stderr}`);

    const bundleSha256 = sha256File(join(resolvedOut, bundleAsset));

    writeFileSync(join(resolvedOut, manifestAsset), manifestText);

    const bootstrapTemplate = readText(join(ROOT, "release/cloud/bootstrap.sh.in"));
    for (const [asset, action] of [
      [deployAsset, "deploy"],
      [upgradeAsset, "upgrade"],
    ]) {
      if (!asset) continue;
      const script = renderTemplate(
        bootstrapTemplate,
        { ...variables, ACTION: action, BUNDLE_SHA256: bundleSha256 },
        "release/cloud/bootstrap.sh.in",
      );
      writeFileSync(join(resolvedOut, asset), script);
      chmodSync(join(resolvedOut, asset), 0o755);
    }

    if (notesAsset) {
      const notes = renderTemplate(
        readText(join(ROOT, "release/cloud/release-notes.md.in")),
        { ...variables, BUNDLE_SHA256: bundleSha256 },
        "release/cloud/release-notes.md.in",
      );
      writeFileSync(join(resolvedOut, notesAsset), notes);
    }

    const expectedAssets = [bundleAsset, manifestAsset, deployAsset, upgradeAsset, notesAsset].filter(Boolean).sort();
    const stagedAssets = readdirSync(resolvedOut).sort();
    if (JSON.stringify(expectedAssets) !== JSON.stringify(stagedAssets)) {
      throw new Error(`unexpected staged assets: ${stagedAssets.join(", ")}`);
    }

    const assetChecksums = stagedAssets
      .map((file) => `${sha256File(join(resolvedOut, file))}  ${file}`)
      .join("\n");
    writeFileSync(join(resolvedOut, "SHA256SUMS"), `${assetChecksums}\n`);

    console.log(`[cloud-release] built ${mode} package ${packageName} from ${commit}`);
    console.log(`[cloud-release] image: ${imageRef ?? "(not published)"}`);
    for (const file of [...stagedAssets, "SHA256SUMS"]) console.log(`[cloud-release] asset: ${file}`);
    console.log(`[cloud-release] output: ${resolvedOut}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    console.log(USAGE);
    return;
  }
  const [command, ...rest] = args;
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(USAGE);
    return;
  }
  if (command === "meta") runMeta(rest);
  else if (command === "build") runBuild(rest);
  else throw new Error(`unknown command ${command}\n\n${USAGE}`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
