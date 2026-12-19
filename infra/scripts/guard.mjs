#!/usr/bin/env node
// 运行核心依赖规则检查。脚本位于 infra/scripts，仓库根是它的上两级目录。
// 目标固定为四个自有源码顶层（core、plugin-cloud、plugin-client、infra）。
// core/ops 是 .gitignore 忽略的私有部署目录，包含在 core 目标里；干净 checkout
// 缺失时无需额外处理（depcruise 对不存在的入参路径会报错）。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const requiredTargets = ["core", "plugin-cloud", "plugin-client", "infra"];
const missing = requiredTargets.filter((dir) => !existsSync(resolve(root, dir)));
if (missing.length > 0) {
  console.error(`guard: 缺少顶层目录: ${missing.join(", ")}`);
  process.exit(1);
}

const targets = [...requiredTargets];

const pkgPath = resolve(root, "node_modules/dependency-cruiser/package.json");
if (!existsSync(pkgPath)) {
  console.error("guard: 未找到 dependency-cruiser，请先在仓库根运行 pnpm install");
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.depcruise;
if (!bin) {
  console.error("guard: dependency-cruiser package.json 中没有 depcruise bin");
  process.exit(1);
}
const depcruise = resolve(root, "node_modules/dependency-cruiser", bin);
if (!existsSync(depcruise)) {
  console.error(`guard: 未找到 dependency-cruiser 可执行文件: ${depcruise}`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [depcruise, ...targets, "--config", ".dependency-cruiser.cjs", "--no-progress"],
  { cwd: root, stdio: "inherit" },
);
if (result.error) {
  console.error(`guard: 无法启动 dependency-cruiser: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
