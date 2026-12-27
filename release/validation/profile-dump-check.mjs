#!/usr/bin/env node
// 隔离环境真实 DSH profile 组合检查：复现 bundle engines.dsh 与宿主版本不匹配、
// profile patch 行找不到等风险。只写临时 HOME/DSH_HOME，不触碰任何长期 profile。
//
// 用法：
//   node release/validation/profile-dump-check.mjs <dsh-bin>
// 例：
//   node release/validation/profile-dump-check.mjs /path/to/dsh-0.3.0-rc.4/bin/dsh
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dsh = process.argv[2];
if (!dsh) {
  console.error("usage: node release/validation/profile-dump-check.mjs <dsh-bin>");
  process.exit(2);
}
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const profileSources = [
  ["astronexus", "core/profiles/astronexus"],
  ["astronexus-web", "core/profiles/astronexus-web"],
  ["worker", "plugin-client/profile-worker"],
];
// 与 Docker 镜像构建时的 symlink farm 对齐：profile 通过 node_modules 解析仓库内插件包。
const packages = [
  ["@astronexus/dsh-bundle", "plugin-cloud/bundle"],
  ["@astronexus/dsh-web-bundle", "plugin-cloud/web-bundle"],
  ["@astronexus/dsh-plugin-theme", "plugin-cloud/theme"],
  ["@astronexus/dsh-plugin-ui", "plugin-cloud/ui"],
  ["@astronexus/dsh-plugin-identity", "plugin-cloud/identity"],
  ["@astronexus/dsh-plugin-temporary-key", "plugin-cloud/temporary-key"],
  ["@astronexus/dsh-worker-bundle", "plugin-client/worker-bundle"],
  ["@astronexus/dsh-domain", "core/packages/domain"],
  ["@astronexus/dsh-plugin-device-provider", "plugin-cloud/device-provider"],
  ["@astronexus/dsh-plugin-gateway", "plugin-cloud/gateway"],
  ["@astronexus/dsh-plugin-memory", "plugin-cloud/memory"],
  ["@astronexus/dsh-plugin-orchestrate", "plugin-cloud/orchestrate"],
  ["@astronexus/dsh-plugin-permission", "plugin-cloud/permission"],
  ["@astronexus/dsh-plugin-reflect", "plugin-cloud/reflect"],
  ["@astronexus/dsh-plugin-session-ops", "plugin-cloud/session-ops"],
  ["@astronexus/dsh-plugin-web-search", "plugin-cloud/web-search"],
  ["@astronexus/dsh-plugin-workspace", "plugin-cloud/workspace"],
  ["@astronexus/dsh-plugin-device-permission", "plugin-client/device-permission"],
];
const redact = (text) => String(text).replace(/token=[A-Za-z0-9._~-]+/gi, "token=<redacted>");

const root = mkdtempSync(join(tmpdir(), "astronexus-profile-dumps-"));
const home = join(root, "home");
const dshHome = join(home, ".dsh");
const work = join(root, "work");
let failed = false;
try {
  mkdirSync(work, { recursive: true });
  for (const [name, source] of profileSources) {
    const profile = join(dshHome, "profiles", name);
    cpSync(join(repoRoot, source), profile, { recursive: true });
    for (const [packageName, relative] of packages) {
      const target = join(profile, "node_modules", packageName);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(join(repoRoot, relative), target, process.platform === "win32" ? "junction" : "dir");
    }
  }
  for (const [name] of profileSources) {
    const result = spawnSync(dsh, ["--profile", name, "--dump-config"], {
      cwd: work,
      env: { ...process.env, HOME: home, DSH_HOME: dshHome },
      encoding: "utf8",
      timeout: 90_000,
    });
    const stderrLines = redact(result.stderr ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const summary = {
      profile: name,
      status: result.status,
      stdoutLines: (result.stdout ?? "").split("\n").filter(Boolean).length,
      stderrLines: stderrLines.length,
      stderr: stderrLines.slice(0, 20),
    };
    console.log(JSON.stringify(summary));
    if (result.status !== 0 || stderrLines.length > 0) failed = true;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
if (failed) {
  console.error("profile dump check failed: a profile exited non-zero or emitted stderr warnings");
  process.exit(1);
}
