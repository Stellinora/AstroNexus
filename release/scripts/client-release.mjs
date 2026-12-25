#!/usr/bin/env node
// 客户端（client）产品发行线的元数据校验与 GitHub Release 资产打包。
//
// 设计边界（见 release/README.md）：
// - 产品版本、Release 标签、包名、DSH 兼容范围只来自 release/client.json；
//   包的 name/version/engines/dsh/依赖必须与元数据一致，且不能使用 workspace:/link:/file: 等
//   本地依赖说明符。
// - 本发行物是 GitHub Release 上的 npm 风格插件 tarball（用 pnpm pack 生成），不是镜像，
//   也不发布到 npm registry；包内的 private 字段保持原样。
// - client-v<产品版本> 标签才进入正式发布路径；workflow_dispatch 只生成 -verification 验证
//   产物，不创建 GitHub Release。
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `client release metadata and asset builder

  meta  Validate release/client.json against the client package and print CI outputs.
  pack  Validate metadata and pack the client-agent tarball without staging release assets.
  build Validate metadata, pack (or consume a prebuilt) tarball, and stage release assets.

  meta options:
    --mode release|verification   Default: release
    --check-tag <tag>             Require the tag to equal the metadata tag
    --get <KEY>                   Print one output value only
    --github-output               Append outputs to $GITHUB_OUTPUT

  build options:
    --mode release|verification   Default: release
    --out <dir>                   Required; must be absent or empty
    --commit <40-hex sha>         Required
    --source-ref <refs/...>       Required; release mode requires refs/tags/client-v<version>
    --prebuilt-tarball <file>     Use a tarball produced by pack instead of running pnpm pack
    --run-id <id>                 Optional workflow run id
    --generated-at <UTC time>     Optional YYYY-MM-DDTHH:MM:SSZ override

  pack options:
    --mode release|verification   Default: release
    --out <dir>                   Required; must be absent or empty

  Examples:
    node release/scripts/client-release.mjs meta --mode release --check-tag client-v0.1.3 --github-output
    node release/scripts/client-release.mjs pack --mode release --out /tmp/client-pack
    node release/scripts/client-release.mjs build --mode release --out /tmp/client-assets \\
      --commit <40-hex> --source-ref refs/tags/client-v0.1.3 \\
      --prebuilt-tarball /tmp/client-pack/astronexus-client-0.1.3.tgz

  Prerequisites: pnpm (unless build uses --prebuilt-tarball) and GNU tar on PATH.
  The workflow pins pnpm 12.15.0.`
;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;
const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const SCOPED_PACKAGE_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const REPOSITORY_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// 这些文件是 client-agent host 插件在当前发布形态下的最小发布集合。新增/改名发布文件时
// 应同步更新本列表与 infra/tests/client-release.test.ts。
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

// 这些运行时依赖通过 package.json 的 bundledDependencies 随 tarball 自包含（pnpm pack 会把
// 传递闭包写进 package/node_modules）。这样 CLI 装 tarball、以及把 tarball 解压后从 DSH
// Desktop 的 Plugins → Add plugin 选择内层 package/ 目录（DSH 只链接该目录），都不再要求
// 目标 profile 另外从 npm registry 解析运行时依赖。
const REQUIRED_BUNDLED_ENTRIES = [
  "package/node_modules/@deepseek-ai/schemastery/package.json",
  "package/node_modules/@deepseek-ai/schemastery/lib/index.mjs",
  "package/node_modules/@deepseek-ai/cosmokit/package.json",
  "package/node_modules/@deepseek-ai/cosmokit/lib/index.js",
];

// 只允许真正随插件分发的依赖子树进入 tarball；其它 node_modules 内容（开发依赖、.pnpm
// 缓存或意外多打的包）仍然禁止，避免把 tarball 当成本地依赖快照发布。
const ALLOWED_BUNDLED_PREFIXES = [
  "package/node_modules/@deepseek-ai/schemastery/",
  "package/node_modules/@deepseek-ai/cosmokit/",
  "package/node_modules/@standard-schema/spec/",
];

const REQUIRED_BUNDLED_DECLARATION = "@deepseek-ai/schemastery";
const REQUIRED_BUNDLED_PACKAGES = [REQUIRED_BUNDLED_DECLARATION, "@deepseek-ai/cosmokit"];

function fail(message) {
  console.error(`[client-release] ${message}`);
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

function isSafeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("/") || value.includes("\\")) {
    return false;
  }
  return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function checkDependencySpecifiers(packageJson, errors, label) {
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const dependencies = packageJson?.[field];
    if (dependencies === undefined) continue;
    if (dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies)) {
      errors.push(`${label}.${field} must be an object`);
      continue;
    }
    for (const [name, specifier] of Object.entries(dependencies)) {
      if (typeof specifier !== "string" || specifier.length === 0) {
        errors.push(`${label}.${field}.${name} must be a non-empty dependency specifier`);
        continue;
      }
      if (
        /^(workspace:|link:|file:|portal:)/.test(specifier) ||
        specifier.startsWith(".") ||
        specifier.startsWith("/") ||
        /^[A-Za-z]:[\\/]/.test(specifier)
      ) {
        errors.push(
          `${label}.${field}.${name} uses a local specifier (${specifier}); release tarballs must resolve dependencies from a registry`,
        );
      }
    }
  }
}

function loadMetadata() {
  const metaPath = join(ROOT, "release/client.json");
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

  check(meta !== null && typeof meta === "object" && !Array.isArray(meta), "release/client.json must be an object");
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
    throw new Error(errors.join("\n"));
  }

  check(meta.schemaVersion === 1, "schemaVersion must be 1");
  check(meta.line === "client", "line must be client");
  check(typeof meta.product === "string" && meta.product.length > 0, "product must be a non-empty string");

  const versionMatch = typeof meta.version === "string" ? meta.version.match(SEMVER) : null;
  check(Boolean(versionMatch), "version must be a SemVer product version such as 0.1.0");
  check(typeof meta.prerelease === "boolean", "prerelease must be true or false");
  if (versionMatch) {
    const prereleasePart = versionMatch[4] ?? null;
    check(meta.prerelease === (prereleasePart !== null), "prerelease must match whether version has a prerelease suffix");
    const expectedChannel = prereleasePart ? prereleasePart.split(".")[0] : "stable";
    check(meta.channel === expectedChannel, `channel must be ${expectedChannel} for version ${meta.version}`);
  }
  check(typeof meta.channel === "string" && /^[a-z][a-z0-9-]*$/.test(meta.channel ?? ""), "channel must be lowercase [a-z0-9-]");
  check(typeof meta.tag === "string" && meta.tag === `client-v${meta.version}`, "tag must be client-v<version>");
  check(
    typeof meta.repository === "string" && REPOSITORY_SLUG.test(meta.repository ?? ""),
    "repository must be owner/name",
  );
  check(
    typeof meta.package?.name === "string" && SCOPED_PACKAGE_NAME.test(meta.package.name),
    "package.name must be a scoped package name such as @scope/name",
  );
  check(isSafeRelativePath(meta.package?.path), "package.path must be a safe relative path inside the repository");
  check(
    typeof meta.dsh?.compatibility === "string" && meta.dsh.compatibility.length > 0,
    "dsh.compatibility must be a non-empty DSH engine range",
  );
  check(
    typeof meta.dsh?.validated === "string" && EXACT_SEMVER.test(meta.dsh.validated),
    "dsh.validated must be an exact DSH version such as 0.3.0-rc.2",
  );
  check(typeof meta.node === "string" && meta.node.length > 0, "node must be a non-empty Node engine range");

  let packageJson = null;
  let packageDir = null;
  if (isSafeRelativePath(meta.package?.path)) {
    const candidate = resolve(ROOT, meta.package.path);
    if (!candidate.startsWith(`${ROOT}${sep}`)) {
      errors.push("package.path escapes the repository");
    } else if (!existsSync(join(candidate, "package.json"))) {
      errors.push(`package.path does not contain package.json: ${meta.package.path}`);
    } else {
      packageDir = candidate;
      try {
        packageJson = JSON.parse(readText(join(candidate, "package.json")));
      } catch (error) {
        errors.push(`cannot parse ${meta.package.path}/package.json: ${error.message}`);
      }
    }
  }

  if (packageJson !== null) {
    check(packageJson.name === meta.package?.name, `package.name (${meta.package?.name}) must equal package.json name (${packageJson.name})`);
    check(packageJson.version === meta.version, `version (${meta.version}) must equal package.json version (${packageJson.version})`);
    check(
      packageJson.engines?.dsh === meta.dsh?.compatibility,
      `dsh.compatibility (${meta.dsh?.compatibility}) must equal package.json engines.dsh (${packageJson.engines?.dsh ?? "missing"})`,
    );
    check(
      packageJson.engines?.node === meta.node,
      `node (${meta.node}) must equal package.json engines.node (${packageJson.engines?.node ?? "missing"})`,
    );
    checkDependencySpecifiers(packageJson, errors, "package.json");

    const requiredFiles = ["index.js", "client.js", "cordis.patch.yml", "icon.svg", "README.md", "locale/en.json", "locale/zh.json"];
    for (const file of requiredFiles) {
      check(
        packageDir !== null && existsSync(join(packageDir, file)),
        `client package is missing ${file}`,
      );
    }
    check(
      packageDir !== null && existsSync(join(packageDir, "lib")) && statSync(join(packageDir, "lib")).isDirectory(),
      "client package is missing the lib/ directory",
    );

    const patchPath = packageJson.dsh?.bundle?.patch;
    check(typeof patchPath === "string" && patchPath.length > 0, "package.json dsh.bundle.patch must be set");
    if (typeof patchPath === "string" && packageDir !== null) {
      check(existsSync(join(packageDir, patchPath)), `dsh.bundle.patch target is missing: ${patchPath}`);
    }
    check(
      packageJson.dsh?.client !== null && typeof packageJson.dsh?.client === "object" && !Array.isArray(packageJson.dsh?.client),
      "package.json dsh.client must be present for the Client Configure page",
    );
    for (const exportKey of [".", "./client"]) {
      const target = packageJson.exports?.[exportKey];
      check(typeof target === "string" && target.length > 0, `package.json exports["${exportKey}"] must be a file path`);
      if (typeof target === "string" && packageDir !== null) {
        check(existsSync(join(packageDir, target)), `exports["${exportKey}"] target is missing: ${target}`);
      }
    }
  }

  if (errors.length > 0) throw new Error(errors.join("\n"));
  return { meta, packageJson, packageDir };
}

function buildOutputs(meta, mode) {
  return {
    PRODUCT: meta.product,
    PRODUCT_VERSION: meta.version,
    RELEASE_TAG: meta.tag,
    PACKAGE_NAME: meta.package.name,
    PACKAGE_VERSION: meta.version,
    DSH_COMPATIBILITY: meta.dsh.compatibility,
    DSH_VALIDATED: meta.dsh.validated,
    NODE_ENGINE: meta.node,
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
  const { meta } = loadMetadata();

  if (options["check-tag"] !== undefined && options["check-tag"] !== meta.tag) {
    throw new Error(`tag ${options["check-tag"]} does not match ${meta.tag}; client release tags must be client-v<version>`);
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
    `client release metadata: mode=${mode} product=${meta.version} tag=${meta.tag} package=${meta.package.name}@${meta.version} dsh=${meta.dsh.compatibility}`,
  );
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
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

function validateTarball(tarballPath, packageDir) {
  const list = spawnSync("tar", ["-tzf", tarballPath], { encoding: "utf8" });
  if (list.error) throw new Error(`tar is required to inspect the client tarball: ${list.error.message}`);
  if (list.status !== 0) throw new Error(`tar -tzf failed: ${list.stderr}`);
  const entries = list.stdout.split("\n").filter((entry) => entry.length > 0);
  for (const required of REQUIRED_TARBALL_ENTRIES) {
    if (!entries.includes(required)) throw new Error(`client tarball is missing required entry: ${required}`);
  }
  for (const required of REQUIRED_BUNDLED_ENTRIES) {
    if (!entries.includes(required)) {
      throw new Error(`client tarball is missing required bundled dependency entry: ${required}`);
    }
  }
  for (const entry of entries) {
    if (!entry.startsWith("package/node_modules/")) continue;
    if (!ALLOWED_BUNDLED_PREFIXES.some((prefix) => entry.startsWith(prefix))) {
      throw new Error(`client tarball contains an unexpected bundled dependency entry: ${entry}`);
    }
  }
  const forbidden = [
    [/^package\/tests\//, "tests"],
    [/^package\/\.git\//, ".git"],
    [/(^|\/)\.env(?:\.|$)/, "env file"],
    [/(^|\/)\.credentials/, "credentials file"],
    [/\.(?:key|pem)$/i, "key/pem file"],
    [/\.log$/, "log file"],
  ];
  for (const entry of entries) {
    for (const [pattern, label] of forbidden) {
      if (pattern.test(entry)) throw new Error(`client tarball unexpectedly contains a ${label}: ${entry}`);
    }
  }

  const packedJsonResult = spawnSync("tar", ["-xOzf", tarballPath, "package/package.json"], { encoding: "utf8" });
  if (packedJsonResult.error) throw new Error(`tar is required to read the packed package.json: ${packedJsonResult.error.message}`);
  if (packedJsonResult.status !== 0) throw new Error(`tar -xOzf failed: ${packedJsonResult.stderr}`);
  let packed;
  try {
    packed = JSON.parse(packedJsonResult.stdout);
  } catch (error) {
    throw new Error(`packed package.json is not valid JSON: ${error.message}`);
  }

  const source = JSON.parse(readText(join(packageDir, "package.json")));
  if (packed.name !== source.name || packed.version !== source.version) {
    throw new Error(`packed package identity (${packed.name}@${packed.version}) does not match ${source.name}@${source.version}`);
  }
  if (packed.engines?.dsh !== source.engines?.dsh || packed.engines?.node !== source.engines?.node) {
    throw new Error("packed package engines do not match the source package.json");
  }
  const dependencyErrors = [];
  checkDependencySpecifiers(packed, dependencyErrors, "packed package.json");
  if (dependencyErrors.length > 0) throw new Error(dependencyErrors.join("\n"));
  if (
    !Array.isArray(packed.bundledDependencies) ||
    !packed.bundledDependencies.includes(REQUIRED_BUNDLED_DECLARATION)
  ) {
    throw new Error(
      `packed package.json must list ${REQUIRED_BUNDLED_DECLARATION} in bundledDependencies so directory installs are self-contained`,
    );
  }
  for (const name of REQUIRED_BUNDLED_PACKAGES) {
    const bundledManifest = spawnSync(
      "tar",
      ["-xOzf", tarballPath, `package/node_modules/${name}/package.json`],
      { encoding: "utf8" },
    );
    if (bundledManifest.status !== 0) {
      throw new Error(`client tarball is missing the bundled ${name} manifest: ${bundledManifest.stderr}`);
    }
    let bundled;
    try {
      bundled = JSON.parse(bundledManifest.stdout);
    } catch (error) {
      throw new Error(`bundled ${name} manifest is not valid JSON: ${error.message}`);
    }
    if (bundled.name !== name) {
      throw new Error(`bundled ${name} manifest declares the wrong package name: ${bundled.name}`);
    }
  }
  return packed;
}

function runBuild(argv) {
  const options = parseOptions(argv);
  ensureKnownOptions(options, new Set(["mode", "out", "commit", "source-ref", "prebuilt-tarball", "run-id", "generated-at"]));
  const mode = parseMode(options.mode);
  const { meta, packageDir } = loadMetadata();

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
    throw new Error("--source-ref must be a full git ref such as refs/heads/main or refs/tags/client-v...");
  }
  if (mode === "release" && sourceRef !== `refs/tags/${meta.tag}`) {
    throw new Error(`release builds require --source-ref refs/tags/${meta.tag}, got ${sourceRef}`);
  }

  const prebuiltTarball = options["prebuilt-tarball"];
  let prebuiltPath = null;
  if (prebuiltTarball !== undefined) {
    prebuiltPath = resolve(prebuiltTarball);
    if (!existsSync(prebuiltPath) || !statSync(prebuiltPath).isFile()) {
      throw new Error(`--prebuilt-tarball is not a file: ${prebuiltTarball}`);
    }
  }

  const runId = options["run-id"] ?? process.env.GITHUB_RUN_ID ?? "";
  if (runId !== "" && !/^[0-9]+$/.test(runId)) throw new Error("--run-id must be numeric when provided");

  const generatedAt = options["generated-at"] ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(generatedAt) || Number.isNaN(Date.parse(generatedAt))) {
    throw new Error("--generated-at must be a UTC timestamp like 2026-12-19T16:00:00Z");
  }

  const distribution = mode === "release" ? "github-release" : "workflow-artifact-verification";
  const packageStem = mode === "release" ? `astronexus-client-${meta.version}` : `astronexus-client-${meta.version}-verification`;
  const tarballAsset = `${packageStem}.tgz`;
  const manifestAsset = `${packageStem}.manifest.json`;
  const installAsset = mode === "release" ? "INSTALL.md" : null;
  const notesAsset = mode === "release" ? "RELEASE_NOTES.md" : null;
  const installScriptAsset = mode === "release" ? `client-install-${meta.version}.sh` : null;

  const templateSources = ["release/client/INSTALL.md.in", "release/client/install.sh.in", "release/client/release-notes.md.in"];
  for (const source of templateSources) {
    if (!existsSync(join(ROOT, source))) throw new Error(`required template is missing: ${source}`);
  }

  mkdirSync(resolvedOut, { recursive: true });
  const workDir = mkdtempSync(join(tmpdir(), "astronexus-client-release-"));
  try {
    if (prebuiltPath === null) {
      const packDir = join(workDir, "pack");
      mkdirSync(packDir);
      const pack = spawnSync("pnpm", ["pack", "--pack-destination", packDir], {
        cwd: packageDir,
        encoding: "utf8",
      });
      if (pack.error) throw new Error(`pnpm is required to pack ${meta.package.name}: ${pack.error.message}`);
      if (pack.status !== 0) throw new Error(`pnpm pack failed: ${pack.stderr || pack.stdout}`);
      const packed = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
      if (packed.length !== 1) throw new Error(`pnpm pack produced ${packed.length} tarballs; expected exactly one`);
      renameSync(join(packDir, packed[0]), join(resolvedOut, tarballAsset));
    } else {
      copyFileSync(prebuiltPath, join(resolvedOut, tarballAsset));
    }

    const packageJson = validateTarball(join(resolvedOut, tarballAsset), packageDir);
    const tarballSha256 = sha256File(join(resolvedOut, tarballAsset));

    const manifest = {
      schemaVersion: 1,
      line: "client",
      product: meta.product,
      version: meta.version,
      tag: meta.tag,
      channel: meta.channel,
      prerelease: meta.prerelease,
      distribution,
      package: {
        name: packageJson.name,
        version: packageJson.version,
        tarball: tarballAsset,
        sha256: tarballSha256,
        private: packageJson.private === true,
        dependencies: packageJson.dependencies ?? {},
      },
      dsh: {
        compatibility: meta.dsh.compatibility,
        validated: meta.dsh.validated,
        node: meta.node,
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
    writeFileSync(join(resolvedOut, manifestAsset), manifestText);

    if (mode === "release") {
      const variables = {
        PRODUCT: meta.product,
        PRODUCT_VERSION: meta.version,
        RELEASE_TAG: meta.tag,
        PACKAGE_NAME: meta.package.name,
        PACKAGE_VERSION: meta.version,
        DSH_COMPATIBILITY: meta.dsh.compatibility,
        DSH_VALIDATED: meta.dsh.validated,
        NODE_ENGINE: meta.node,
        RELEASE_REPOSITORY: meta.repository,
        CHANNEL: meta.channel,
        RELEASE_CHANNEL_LABEL: meta.prerelease ? `预发布（${meta.channel}）` : `正式版（${meta.channel}）`,
        TARBALL_ASSET: tarballAsset,
        TARBALL_SHA256: tarballSha256,
        MANIFEST_ASSET: manifestAsset,
        INSTALL_ASSET: installAsset,
        NOTES_ASSET: notesAsset,
        INSTALL_SCRIPT_ASSET: installScriptAsset,
        COMMIT: commit,
        SOURCE_REF: sourceRef,
        RUN_ID: runId || "(local)",
        GENERATED_AT: generatedAt,
        DISTRIBUTION: distribution,
        DISTRIBUTION_LABEL: `GitHub Release ${meta.tag} (published)`,
      };
      writeFileSync(
        join(resolvedOut, installAsset),
        renderTemplate(readText(join(ROOT, "release/client/INSTALL.md.in")), variables, "release/client/INSTALL.md.in"),
      );
      writeFileSync(
        join(resolvedOut, notesAsset),
        renderTemplate(readText(join(ROOT, "release/client/release-notes.md.in")), variables, "release/client/release-notes.md.in"),
      );
      writeFileSync(
        join(resolvedOut, installScriptAsset),
        renderTemplate(readText(join(ROOT, "release/client/install.sh.in")), variables, "release/client/install.sh.in"),
      );
      chmodSync(join(resolvedOut, installScriptAsset), 0o755);
    }

    const expectedAssets = [tarballAsset, manifestAsset, installAsset, notesAsset, installScriptAsset]
      .filter(Boolean)
      .sort();
    const stagedAssets = readdirSync(resolvedOut).sort();
    if (JSON.stringify(expectedAssets) !== JSON.stringify(stagedAssets)) {
      throw new Error(`unexpected staged assets: ${stagedAssets.join(", ")}`);
    }

    const checksums = stagedAssets
      .map((file) => `${sha256File(join(resolvedOut, file))}  ${file}`)
      .join("\n");
    writeFileSync(join(resolvedOut, "SHA256SUMS"), `${checksums}\n`);

    console.log(`[client-release] built ${mode} package ${meta.package.name}@${meta.version} from ${commit}`);
    for (const file of [...stagedAssets, "SHA256SUMS"]) console.log(`[client-release] asset: ${file}`);
    console.log(`[client-release] tarball sha256: ${tarballSha256}`);
    console.log(`[client-release] output: ${resolvedOut}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function runPack(argv) {
  const options = parseOptions(argv);
  ensureKnownOptions(options, new Set(["mode", "out"]));
  const mode = parseMode(options.mode);
  const { meta, packageDir } = loadMetadata();

  const outDir = options.out;
  if (!outDir) throw new Error("--out is required");
  const resolvedOut = resolve(outDir);
  if (existsSync(resolvedOut)) {
    if (!statSync(resolvedOut).isDirectory()) throw new Error("--out must be a directory");
    if (readdirSync(resolvedOut).length > 0) throw new Error("--out must be empty");
  }

  const packageStem = mode === "release" ? `astronexus-client-${meta.version}` : `astronexus-client-${meta.version}-verification`;
  const tarballAsset = `${packageStem}.tgz`;
  mkdirSync(resolvedOut, { recursive: true });

  const workDir = mkdtempSync(join(tmpdir(), "astronexus-client-pack-"));
  try {
    const packDir = join(workDir, "pack");
    mkdirSync(packDir);
    const pack = spawnSync("pnpm", ["pack", "--pack-destination", packDir], {
      cwd: packageDir,
      encoding: "utf8",
    });
    if (pack.error) throw new Error(`pnpm is required to pack ${meta.package.name}: ${pack.error.message}`);
    if (pack.status !== 0) throw new Error(`pnpm pack failed: ${pack.stderr || pack.stdout}`);
    const packed = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
    if (packed.length !== 1) throw new Error(`pnpm pack produced ${packed.length} tarballs; expected exactly one`);
    copyFileSync(join(packDir, packed[0]), join(resolvedOut, tarballAsset));
    validateTarball(join(resolvedOut, tarballAsset), packageDir);

    console.log(`[client-release] packed ${mode} tarball ${meta.package.name}@${meta.version}`);
    console.log(`[client-release] tarball: ${tarballAsset}`);
    console.log(`[client-release] output: ${resolvedOut}`);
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
  else if (command === "pack") runPack(rest);
  else if (command === "build") runBuild(rest);
  else throw new Error(`unknown command ${command}\n\n${USAGE}`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
