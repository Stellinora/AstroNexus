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
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as signBytes,
  verify as verifyBytes,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USAGE = `client release metadata and asset builder

  meta  Validate release/client.json against the client package and print CI outputs.
  pack  Validate metadata and pack the client-agent tarball without staging release assets.
  build Validate metadata, pack (or consume a prebuilt) tarball, and stage release assets.
  verify Verify a signed manifest against pinned public keys and an optional tarball.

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
    --signing-key-file <file>     Ed25519 private key (PEM or base64 raw 32-byte seed)
    --signing-key-id <id>         Signing key id recorded in manifest.signing.keyId

  verify options:
    --manifest <file>             Required; exact manifest bytes
    --signature <file>            Default: <manifest>.sig
    --keys <file>                 Pinned public keys JSON; default:
                                  plugin-client/client-agent/updater/keys/client-release-keys.json
    --tarball <file>              Optional; verify package.sha256 and package.size
    --version <version>           Optional; require the manifest version to match

  Signing:
    Release builds require an Ed25519 private key and key id. Verification builds may omit
    both and remain unsigned.
      CLIENT_RELEASE_SIGNING_PRIVATE_KEY       PEM or base64 raw 32-byte Ed25519 seed
      CLIENT_RELEASE_SIGNING_PRIVATE_KEY_FILE  Path to a key file (lower priority than
                                               --signing-key-file)
      CLIENT_RELEASE_SIGNING_KEY_ID            Key id recorded in signing.keyId

  pack options:
    --mode release|verification   Default: release
    --out <dir>                   Required; must be absent or empty

  Examples:
    node release/scripts/client-release.mjs meta --mode release --check-tag client-v0.2.0 --github-output
    node release/scripts/client-release.mjs pack --mode release --out /tmp/client-pack
    node release/scripts/client-release.mjs build --mode release --out /tmp/client-assets \\
      --commit <40-hex> --source-ref refs/tags/client-v0.2.0 \\
      --prebuilt-tarball /tmp/client-pack/astronexus-client-0.2.0.tgz
    node release/scripts/client-release.mjs verify \\
      --manifest /tmp/client-assets/astronexus-client-0.1.6.manifest.json \\
      --tarball /tmp/client-assets/astronexus-client-0.2.0.tgz \\
      --keys plugin-client/client-agent/updater/keys/client-release-keys.json

  Prerequisites: pnpm (unless build uses --prebuilt-tarball) and GNU tar on PATH.
  The workflow pins pnpm 12.15.0.`
;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*))?$/;
const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SCOPED_PACKAGE_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const REPOSITORY_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SIGNING_KEY_ID = /^\S{1,128}$/;

// 云端 verifier 与 updater helper 都只接受固定官方仓库；本地签名/校验也必须 fail closed。
const OFFICIAL_CLIENT_REPOSITORY = "Stellinora/AstroNexus";
// 发布工作流在 release job 里用仓库内 pinned 公钥复核签名；文件必须包含官方公钥（fail closed）。
const DEFAULT_PUBLIC_KEYS_FILE = "plugin-client/client-agent/updater/keys/client-release-keys.json";
// Ed25519 私钥 seed / 公钥的 DER 前缀；只用于把 raw 32 字节输入转成 KeyObject。
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

// 这些文件是 client-agent host 插件在当前发布形态下的最小发布集合。新增/改名发布文件时
// 应同步更新本列表与 infra/tests/client-release.test.ts。
const REQUIRED_TARBALL_ENTRIES = [
  "package/package.json",
  "package/index.js",
  "package/client.js",
  "package/cordis.patch.yml",
  "package/icon.svg",
  "package/README.md",
  "package/lib/approval-bridge.js",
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
  "package/lib/updater.js",
  "package/locale/en.json",
  "package/locale/zh.json",
  "package/updater/README.md",
  "package/updater/config.example.json",
  "package/updater/package.json",
  "package/updater/bin/astronexus-updater.mjs",
  "package/updater/lib/config.js",
  "package/updater/lib/constants.js",
  "package/updater/lib/download.js",
  "package/updater/lib/errors.js",
  "package/updater/lib/health.js",
  "package/updater/lib/manifest.js",
  "package/updater/lib/process.js",
  "package/updater/lib/profile.js",
  "package/updater/lib/report.js",
  "package/updater/lib/request.js",
  "package/updater/lib/restart.js",
  "package/updater/lib/runner.js",
  "package/updater/lib/semver.js",
  "package/updater/lib/service.js",
  "package/updater/keys/README.md",
  "package/updater/keys/client-release-keys.json",
  "package/updater/service/astronexus-dsh-headless.service.in",
  "package/updater/service/astronexus-updater.service.in",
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
    meta.repository === OFFICIAL_CLIENT_REPOSITORY,
    `repository must be the official client release repository ${OFFICIAL_CLIENT_REPOSITORY}`,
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
  check(
    meta.update !== null && typeof meta.update === "object" && !Array.isArray(meta.update),
    "update must be an object",
  );
  if (meta.update !== null && typeof meta.update === "object" && !Array.isArray(meta.update)) {
    check(
      typeof meta.update.protocol === "string" && /^[a-z][a-z0-9-]*$/.test(meta.update.protocol),
      "update.protocol must be lowercase [a-z0-9-]",
    );
    check(
      isStableSemver(meta.update.minimumClientVersion),
      "update.minimumClientVersion must be a stable SemVer",
    );
    check(
      typeof meta.update.requiresUpdater === "boolean",
      "update.requiresUpdater must be true or false",
    );
    if (
      isStableSemver(meta.update.minimumClientVersion) &&
      isStableSemver(meta.version) &&
      compareStableVersions(meta.update.minimumClientVersion, meta.version) > 0
    ) {
      errors.push("update.minimumClientVersion must not exceed version");
    }
  }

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

function isStableSemver(value) {
  return typeof value === "string" && STABLE_SEMVER.test(value);
}

function compareStableVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

function parseSigningPrivateKey(text) {
  const trimmed = String(text).trim();
  if (trimmed === "") throw new Error("signing private key is empty");
  if (trimmed.startsWith("-----BEGIN")) {
    let key;
    try {
      key = createPrivateKey(trimmed);
    } catch {
      throw new Error("signing private key PEM is not valid");
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("signing private key must be Ed25519");
    }
    return key;
  }
  const compact = trimmed.replace(/\s+/g, "");
  let raw;
  if (/^[0-9a-fA-F]{64}$/.test(compact)) {
    raw = Buffer.from(compact, "hex");
  } else {
    const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      throw new Error("signing private key is not PEM, hex, or base64");
    }
    let padded = base64;
    while (padded.length % 4 !== 0) padded += "=";
    raw = Buffer.from(padded, "base64");
  }
  if (raw.length !== 32) {
    throw new Error("signing private key must be a raw 32-byte Ed25519 seed");
  }
  let key;
  try {
    key = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]),
      format: "der",
      type: "pkcs8",
    });
  } catch {
    throw new Error("signing private key is not a valid Ed25519 seed");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("signing private key must be Ed25519");
  }
  return key;
}

function resolveSigningConfig(options, mode) {
  const keyId = firstNonEmpty(options["signing-key-id"], process.env.CLIENT_RELEASE_SIGNING_KEY_ID);
  const keyFile = firstNonEmpty(
    options["signing-key-file"],
    process.env.CLIENT_RELEASE_SIGNING_PRIVATE_KEY_FILE,
  );
  const keyValue = firstNonEmpty(process.env.CLIENT_RELEASE_SIGNING_PRIVATE_KEY);
  const provided = keyId !== undefined || keyFile !== undefined || keyValue !== undefined;
  if (!provided) {
    if (mode === "release") {
      throw new Error(
        "release builds require CLIENT_RELEASE_SIGNING_PRIVATE_KEY or CLIENT_RELEASE_SIGNING_PRIVATE_KEY_FILE and CLIENT_RELEASE_SIGNING_KEY_ID",
      );
    }
    return null;
  }
  if (keyId === undefined) {
    throw new Error("CLIENT_RELEASE_SIGNING_KEY_ID is required when signing");
  }
  if (!SIGNING_KEY_ID.test(keyId)) {
    throw new Error("signing key id must be 1-128 non-whitespace characters");
  }
  let keyText;
  if (keyFile !== undefined) {
    const resolved = resolve(keyFile);
    if (!existsSync(resolved) || !statSync(resolved).isFile()) {
      throw new Error(`signing key file is not a file: ${keyFile}`);
    }
    keyText = readFileSync(resolved, "utf8");
  } else if (keyValue !== undefined) {
    keyText = keyValue;
  } else {
    throw new Error(
      "signing private key is missing; set CLIENT_RELEASE_SIGNING_PRIVATE_KEY or CLIENT_RELEASE_SIGNING_PRIVATE_KEY_FILE",
    );
  }
  return { keyId, privateKey: parseSigningPrivateKey(keyText) };
}

function normalizePinnedPublicKey(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("pinned public key is missing");
  }
  const text = value.trim();
  if (text.startsWith("-----BEGIN")) {
    let key;
    try {
      key = createPublicKey(text);
    } catch {
      throw new Error("pinned public key PEM is not valid");
    }
    if (key.asymmetricKeyType !== "ed25519") {
      throw new Error("pinned public key must be Ed25519");
    }
    return key;
  }
  const compact = text.replace(/\s+/g, "");
  let raw;
  if (/^[0-9a-fA-F]{64}$/.test(compact)) {
    raw = Buffer.from(compact, "hex");
  } else {
    const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      throw new Error("pinned public key is not PEM, hex, or base64");
    }
    let padded = base64;
    while (padded.length % 4 !== 0) padded += "=";
    const decoded = Buffer.from(padded, "base64");
    if (decoded.length === 32) {
      raw = decoded;
    } else if (decoded.length === 44 && decoded.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
      let key;
      try {
        key = createPublicKey({ key: decoded, format: "der", type: "spki" });
      } catch {
        throw new Error("pinned public key SPKI is not valid");
      }
      if (key.asymmetricKeyType !== "ed25519") {
        throw new Error("pinned public key must be Ed25519");
      }
      return key;
    } else {
      throw new Error("pinned public key must be a raw 32-byte Ed25519 key");
    }
  }
  let key;
  try {
    key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
  } catch {
    throw new Error("pinned public key is not a valid Ed25519 key");
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("pinned public key must be Ed25519");
  }
  return key;
}

function loadPinnedPublicKeys(path) {
  const resolved = resolve(path);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new Error(`pinned public key file is not a file: ${path}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolved, "utf8"));
  } catch {
    throw new Error("pinned public key file is not valid JSON");
  }
  let entries;
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.keys)) {
    entries = parsed.keys;
  } else if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    entries = Object.entries(parsed).map(([keyId, publicKey]) => ({ keyId, publicKey }));
  } else {
    throw new Error("pinned public key file must be an array, map, or {keys: [...]} object");
  }
  const keys = new Map();
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("pinned public key entry must be an object");
    }
    const keyId = entry.keyId;
    if (typeof keyId !== "string" || !SIGNING_KEY_ID.test(keyId)) {
      throw new Error("pinned public key needs a valid keyId");
    }
    if (entry.algorithm !== undefined && entry.algorithm !== "ed25519") {
      throw new Error("pinned public key algorithm must be ed25519");
    }
    if (keys.has(keyId)) throw new Error(`duplicate pinned signing keyId: ${keyId}`);
    keys.set(keyId, normalizePinnedPublicKey(entry.publicKey ?? entry.key ?? entry.publicKeyPem));
  }
  if (keys.size === 0) throw new Error("no pinned client release signing keys are configured");
  return keys;
}

function decodeManifestSignature(bytes) {
  const buffer = Buffer.from(bytes);
  if (buffer.length === 64) return buffer;
  const text = buffer.toString("utf8").trim();
  if (/^[0-9a-fA-F]{128}$/.test(text)) return Buffer.from(text, "hex");
  const compact = text.replace(/\s+/g, "");
  const base64 = compact.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error("manifest signature is not base64, hex, or raw bytes");
  }
  let padded = base64;
  while (padded.length % 4 !== 0) padded += "=";
  const decoded = Buffer.from(padded, "base64");
  if (decoded.length !== 64) throw new Error("manifest signature must be 64 bytes");
  return decoded;
}

function runVerify(argv) {
  const options = parseOptions(argv);
  ensureKnownOptions(options, new Set(["manifest", "signature", "keys", "tarball", "version"]));
  if (!options.manifest) throw new Error("--manifest is required");

  const manifestPath = resolve(options.manifest);
  const signaturePath = resolve(options.signature ?? `${manifestPath}.sig`);
  const keysPath = resolve(options.keys ?? join(ROOT, DEFAULT_PUBLIC_KEYS_FILE));
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    throw new Error(`manifest is not a file: ${options.manifest}`);
  }
  if (!existsSync(signaturePath) || !statSync(signaturePath).isFile()) {
    throw new Error(`signature is not a file: ${options.signature ?? `${manifestPath}.sig`}`);
  }

  const manifestBytes = readFileSync(manifestPath);
  let parsed;
  try {
    parsed = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw new Error("manifest is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("manifest must be a JSON object");
  }

  const signing = parsed.signing;
  if (signing === null || typeof signing !== "object" || Array.isArray(signing)) {
    throw new Error("manifest signing metadata is missing");
  }
  if (signing.algorithm !== "ed25519") {
    throw new Error("manifest signing.algorithm must be ed25519");
  }
  if (typeof signing.keyId !== "string" || !SIGNING_KEY_ID.test(signing.keyId)) {
    throw new Error("manifest signing.keyId is invalid");
  }
  const keys = loadPinnedPublicKeys(keysPath);
  const key = keys.get(signing.keyId);
  if (key === undefined) {
    throw new Error(`manifest signing.keyId is not pinned: ${signing.keyId}`);
  }
  if (!verifyBytes(null, manifestBytes, key, decodeManifestSignature(readFileSync(signaturePath)))) {
    throw new Error("manifest signature does not match the pinned key");
  }

  if (parsed.schemaVersion !== 2) throw new Error("manifest schemaVersion must be 2");
  if (parsed.line !== "client") throw new Error("manifest line must be client");
  if (typeof parsed.version !== "string" || !EXACT_SEMVER.test(parsed.version)) {
    throw new Error("manifest version must be an exact SemVer");
  }
  if (options.version !== undefined && parsed.version !== options.version) {
    throw new Error(`manifest version ${parsed.version} does not match --version ${options.version}`);
  }
  if (parsed.tag !== `client-v${parsed.version}`) {
    throw new Error("manifest tag must be client-v<version>");
  }

  const pkg = parsed.package;
  if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) {
    throw new Error("manifest package is missing");
  }
  if (typeof pkg.name !== "string" || pkg.name.trim() === "") {
    throw new Error("manifest package.name is missing");
  }
  if (pkg.version !== undefined && pkg.version !== parsed.version) {
    throw new Error("manifest package.version must equal version");
  }
  if (pkg.tarball !== `astronexus-client-${parsed.version}.tgz`) {
    throw new Error("manifest package.tarball is not the canonical asset name");
  }
  if (
    pkg.url !==
    `https://github.com/${OFFICIAL_CLIENT_REPOSITORY}/releases/download/${parsed.tag}/${pkg.tarball}`
  ) {
    throw new Error("manifest package.url is not the official release URL");
  }
  if (typeof pkg.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(pkg.sha256)) {
    throw new Error("manifest package.sha256 must be 64 hex characters");
  }
  if (!Number.isSafeInteger(pkg.size) || pkg.size <= 0) {
    throw new Error("manifest package.size must be a positive integer");
  }

  const dsh = parsed.dsh;
  if (dsh === null || typeof dsh !== "object" || Array.isArray(dsh)) {
    throw new Error("manifest dsh is missing");
  }
  if (typeof dsh.compatibility !== "string" || dsh.compatibility.trim() === "") {
    throw new Error("manifest dsh.compatibility is missing");
  }

  const update = parsed.update;
  if (update === null || typeof update !== "object" || Array.isArray(update)) {
    throw new Error("manifest update is missing");
  }
  if (typeof update.protocol !== "string" || update.protocol.trim() === "") {
    throw new Error("manifest update.protocol is missing");
  }
  if (!isStableSemver(update.minimumClientVersion)) {
    throw new Error("manifest update.minimumClientVersion must be a stable SemVer");
  }
  if (typeof update.requiresUpdater !== "boolean") {
    throw new Error("manifest update.requiresUpdater must be a boolean");
  }
  if (parsed.minimumClientVersion !== update.minimumClientVersion) {
    throw new Error("manifest minimumClientVersion must equal update.minimumClientVersion");
  }
  if (parsed.requiresUpdater !== update.requiresUpdater) {
    throw new Error("manifest requiresUpdater must equal update.requiresUpdater");
  }

  const source = parsed.source;
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    throw new Error("manifest source is missing");
  }
  if (source.repository !== OFFICIAL_CLIENT_REPOSITORY) {
    throw new Error("manifest source.repository is not official");
  }
  if (source.ref !== `refs/tags/${parsed.tag}`) {
    throw new Error("manifest source.ref must be refs/tags/<tag>");
  }
  if (typeof source.commit !== "string" || !/^[0-9a-f]{40}$/.test(source.commit)) {
    throw new Error("manifest source.commit must be a 40-hex commit");
  }

  if (options.tarball !== undefined) {
    const tarballPath = resolve(options.tarball);
    if (!existsSync(tarballPath) || !statSync(tarballPath).isFile()) {
      throw new Error(`tarball is not a file: ${options.tarball}`);
    }
    const digest = sha256File(tarballPath);
    if (digest.toLowerCase() !== pkg.sha256.toLowerCase()) {
      throw new Error("tarball SHA-256 does not match manifest");
    }
    if (statSync(tarballPath).size !== pkg.size) {
      throw new Error("tarball size does not match manifest");
    }
  }

  console.log(
    `[client-release] verified manifest ${parsed.version} signed by ${signing.keyId} (${keys.size} pinned key(s))`,
  );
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
  ensureKnownOptions(
    options,
    new Set([
      "mode",
      "out",
      "commit",
      "source-ref",
      "prebuilt-tarball",
      "run-id",
      "generated-at",
      "signing-key-file",
      "signing-key-id",
    ]),
  );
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
  const signing = resolveSigningConfig(options, mode);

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
  const signatureAsset = signing === null ? null : `${manifestAsset}.sig`;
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
    const tarballSize = statSync(join(resolvedOut, tarballAsset)).size;
    const tarballUrl = `https://github.com/${meta.repository}/releases/download/${meta.tag}/${tarballAsset}`;

    const manifest = {
      schemaVersion: 2,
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
        url: tarballUrl,
        sha256: tarballSha256,
        size: tarballSize,
        private: packageJson.private === true,
        dependencies: packageJson.dependencies ?? {},
      },
      dsh: {
        compatibility: meta.dsh.compatibility,
        validated: meta.dsh.validated,
        node: meta.node,
      },
      update: {
        protocol: meta.update.protocol,
        minimumClientVersion: meta.update.minimumClientVersion,
        requiresUpdater: meta.update.requiresUpdater,
      },
      // The cloud verifier and the updater helper read these top-level aliases. Keep them in
      // sync with update.* so a v2 manifest is accepted by both consumers.
      minimumClientVersion: meta.update.minimumClientVersion,
      requiresUpdater: meta.update.requiresUpdater,
      source: {
        repository: meta.repository,
        commit,
        ref: sourceRef,
        ...(runId ? { workflowRun: runId } : {}),
      },
      ...(signing === null
        ? {}
        : { signing: { algorithm: "ed25519", keyId: signing.keyId } }),
      generatedAt,
    };
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    const manifestBytes = Buffer.from(manifestText, "utf8");
    writeFileSync(join(resolvedOut, manifestAsset), manifestBytes);
    if (signing !== null) {
      const signature = signBytes(null, manifestBytes, signing.privateKey);
      writeFileSync(join(resolvedOut, signatureAsset), `${signature.toString("base64")}\n`);
    }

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
        SIGNATURE_ASSET: signatureAsset ?? "",
        SIGNING_KEY_ID: signing?.keyId ?? "",
        SIGNING_ALGORITHM: "ed25519",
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

    const expectedAssets = [
      tarballAsset,
      manifestAsset,
      signatureAsset,
      installAsset,
      notesAsset,
      installScriptAsset,
    ]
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
    if (signing !== null) {
      console.log(`[client-release] manifest signed with key id: ${signing.keyId}`);
    } else {
      console.log("[client-release] manifest is unsigned (verification build)");
    }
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
  else if (command === "verify") runVerify(rest);
  else throw new Error(`unknown command ${command}\n\n${USAGE}`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
