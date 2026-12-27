import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

/**
 * Wiring check: every `inject` name in the composed profiles must be provided by one of our
 * plugins, or come from DSH itself.
 *
 * This exists because of a real bug: `executor/acp` injected `astronexus` long after that service
 * had moved, and nothing failed — a plugin whose `inject` cannot be satisfied simply never
 * activates, silently. A string in two places needs a check, or it drifts.
 */

const ROOT = new URL("../../", import.meta.url).pathname;

/**
 * Services provided by DSH's own plugins, not by us, so they cannot be discovered from our source.
 * Extend this list when a plugin starts depending on another DSH service — the check is only as
 * good as this table.
 */
const DSH_SERVICES = [
  "agentDefaultModel", // 默认模型解析
  "agents", // 会话 Agent 生命周期/步骤边界（identity/mode 使用）
  "sessionProjections", // 会话投影注册（identity/mode 使用）
  "approval", // 人工审批
  "commands", // 斜杠命令
  "sessions", // 会话（权限插件用它监听用户消息、让单次授予失效）
  "llm", // 模型调用
  "subagents", // 委派接缝（dsh-subagent）：注册 provider、启动子代理
  "systemPrompt", // 提示词上下文
  "tools", // 工具注册
  "web", // 联网搜索/抓取（dsh-web）；本仓库只注册 search provider，模型工具仍由 dsh-tool-web 拥有
  "webServer", // HTTP 路由（只有 Web profile 有）
];

/** The patch files that make up our profiles, most specific first. */
const PATCH_FILES = [
  "plugin-cloud/bundle/cordis.patch.yml",
  "plugin-cloud/web-bundle/cordis.patch.yml",
  "core/profiles/astronexus/cordis.patch.yml",
  "core/profiles/astronexus-web/cordis.patch.yml",
  "plugin-client/worker-bundle/cordis.patch.yml",
  "plugin-client/profile-worker/cordis.patch.yml",
];

/** Profile layers that make up the cloud (the worker is an executor, not the cloud). */
const CLOUD_PATCH_FILES = [
  "plugin-cloud/bundle/cordis.patch.yml",
  "plugin-cloud/web-bundle/cordis.patch.yml",
  "core/profiles/astronexus/cordis.patch.yml",
  "core/profiles/astronexus-web/cordis.patch.yml",
];

/**
 * Direct device tools belong to the device-side agent. The cloud model only uses the cloud's
 * own tools and delegates cross-machine work whole; mounting any of these again is the bug.
 */
const DIRECT_DEVICE_TOOLS = ["device_exec", "device_list", "device_probe", "device_read"];

/**
 * The old orchestration tools are retired (D2). Cloud-local work uses DSH's native
 * subagent/subagent_fork/workflow/goal/schedule/jobs tools, and cross-machine work uses
 * `device_delegate`/device-provider only. If any of these reappears in a mounted cloud plugin,
 * the model sees two delegation entry points again and can pick the stale one (the D1 bug).
 */
const LEGACY_ORCHESTRATION_TOOLS = [
  "agent_cancel",
  "agent_delegate",
  "agent_list",
  "agent_status",
];

/**
 * Permission requests come from a device and are answered by the logged-in owner. The cloud
 * model has no way to record either side, so no active cloud plugin may mount these old tools
 * again: `permission_answer` in particular was a self-approval surface.
 */
const CLOUD_PERMISSION_TOOLS = ["permission_request", "permission_answer", "permission_list"];

interface Row {
  readonly id: string;
  readonly name: string | undefined;
  readonly disabled: boolean;
  readonly file: string;
}

interface PackageInfo {
  readonly dir: string;
  readonly exports: Readonly<Record<string, string>>;
}

/**
 * Read `- id:` / `name:` / `disabled:` rows out of a Cordis patch, ignoring commented-out ones.
 * @param patch - the YAML text.
 * @param file - path, for error messages.
 * @returns the rows in file order.
 */
function parseRows(patch: string, file: string): Row[] {
  const rows: Row[] = [];
  let current: { id: string; name?: string; disabled: boolean } | undefined;
  const flush = () => {
    if (current) rows.push({ id: current.id, name: current.name, disabled: current.disabled, file });
    current = undefined;
  };
  for (const raw of patch.split("\n")) {
    const line = raw.trimEnd();
    if (line.trim().startsWith("#")) continue; // a commented row is not composed
    const id = /^\s*-\s+id:\s*(\S+)\s*$/.exec(line);
    if (id) {
      flush();
      current = { id: id[1] ?? "", disabled: false };
      continue;
    }
    if (!current) continue;
    const name = /^\s+name:\s*'?([^'\s]+)'?\s*$/.exec(line);
    if (name !== null && name[1] !== undefined) {
      current.name = name[1];
      continue;
    }
    if (/^\s+disabled:\s*true\s*$/.test(line)) current.disabled = true;
  }
  flush();
  return rows;
}

/**
 * Every local workspace package, keyed by package name: the cloud plugins (the bundle is one of
 * them), the device-side packages mounted by the worker, and the shared core packages.
 */
function readPackages(): Map<string, PackageInfo> {
  const packages = new Map<string, PackageInfo>();
  const add = (dir: string) => {
    const manifest = join(ROOT, dir, "package.json");
    if (!existsSync(manifest)) return;
    const parsed = JSON.parse(readFileSync(manifest, "utf8")) as {
      name?: string;
      exports?: Record<string, string> | string;
    };
    if (parsed.name === undefined) return;
    const exportsMap =
      typeof parsed.exports === "string"
        ? { ".": parsed.exports }
        : (parsed.exports ?? { ".": "./index.js" });
    packages.set(parsed.name, { dir: join(ROOT, dir), exports: exportsMap });
  };
  const addPackagesUnder = (workspaceDir: string) => {
    const dir = join(ROOT, workspaceDir);
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) add(`${workspaceDir}/${entry.name}`);
    }
  };
  addPackagesUnder("plugin-cloud");
  addPackagesUnder("plugin-client");
  addPackagesUnder("core/packages");
  return packages;
}

/**
 * The file a patch row's `name` points at, via the package's own `exports`.
 * @param name - module specifier from the patch.
 * @param packages - package registry.
 * @returns an absolute path, or undefined when the package or subpath is unknown.
 */
function resolveEntry(name: string, packages: Map<string, PackageInfo>): string | undefined {
  const parts = name.split("/");
  const packageName = name.startsWith("@") ? `${parts[0]}/${parts[1]}` : (parts[0] ?? "");
  const subpath = name.slice(packageName.length);
  const info = packages.get(packageName);
  if (!info) return undefined;
  const key = subpath === "" ? "." : `.${subpath}`;
  const target = info.exports[key];
  return target === undefined ? undefined : join(info.dir, target);
}

/** The service names a plugin provides, read from its source (there is no static declaration). */
function providesOf(source: string, constants: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/ctx\.provide\(\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))/g)) {
    const literal = match[1] ?? match[2];
    if (literal !== undefined) {
      names.push(literal);
      continue;
    }
    // Provided through one of the shared constants: resolve it rather than guess.
    const constant = match[3] === undefined ? undefined : constants.get(match[3]);
    if (constant !== undefined) names.push(constant);
  }
  return names;
}

/** `export const NAME = "value";` pairs from the shared service module. */
function readServiceConstants(): Map<string, string> {
  const source = readFileSync(join(ROOT, "core/packages/domain/executor/services.ts"), "utf8");
  const constants = new Map<string, string>();
  for (const match of source.matchAll(/export const ([A-Z_]+) = "([^"]+)";/g)) {
    if (match[1] !== undefined && match[2] !== undefined) constants.set(match[1], match[2]);
  }
  return constants;
}

/**
 * Every plugin entry in the tree, mounted or not.
 *
 * Scanning the source rather than the patch is what makes this cover a plugin that is written
 * but not composed yet: `executor/acp` was mounted nowhere, so a composed-rows-only check would
 * never look at it — and it was exactly the plugin whose inject had gone stale.
 * @returns absolute paths of files that declare an `astronexus-` plugin name.
 */
function discoverPluginEntries(): string[] {
  const entries: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "tests" || entry.name === "test") continue;
        walk(path);
        continue;
      }
      if (entry.name !== "index.js") continue;
      const source = readFileSync(path, "utf8");
      // Both forms exist in this tree: `export const name = ...` and `const name = ...` plus a
      // trailing `export { ... name }`.
      if (/^(?:export )?const name = "astronexus[-.]/m.test(source)) entries.push(path);
    }
  };
  walk(join(ROOT, "plugin-cloud"));
  // The device-side permission plugin is still one of our plugins even though it is mounted by
  // the worker profile rather than the cloud bundle.
  walk(join(ROOT, "plugin-client/device-permission"));
  walk(join(ROOT, "plugin-client/worker-bundle"));
  return entries.sort();
}

/** A failing `inject` name, with the row that declares it. */
interface Violation {
  readonly row: string;
  readonly service: string;
  readonly file: string;
}

/**
 * The check itself, extracted so it can be tested against a synthetic failure.
 * @param rows - composed rows that belong to us, with the services each one injects.
 * @param provided - every service name some composed plugin provides, plus DSH's own.
 * @returns the injects nobody satisfies.
 */
function findDanglingInjects(
  rows: readonly { id: string; file: string; injects: readonly string[] }[],
  provided: ReadonlySet<string>,
): Violation[] {
  const violations: Violation[] = [];
  for (const row of rows) {
    for (const service of row.injects) {
      if (!provided.has(service)) violations.push({ row: row.id, service, file: row.file });
    }
  }
  return violations;
}

test("every plugin in the tree has satisfiable injects", async () => {
  const constants = readServiceConstants();
  const entries = discoverPluginEntries();
  assert.ok(entries.length >= 6, `只找到 ${entries.length} 个插件入口，扫描规则坏了`);

  const plugins: { id: string; file: string; injects: readonly string[]; provides: readonly string[] }[] = [];
  const provided = new Set<string>(DSH_SERVICES);
  for (const entry of entries) {
    const module = (await import(pathToFileURL(entry).href)) as {
      inject?: readonly string[];
      name?: string;
    };
    // Our provide calls go through the shared constants, so resolve identifiers instead of
    // looking only for string literals.
    const provides = providesOf(readFileSync(entry, "utf8"), constants);
    for (const name of provides) provided.add(name);
    plugins.push({
      id: module.name ?? entry.replace(ROOT, ""),
      file: entry.replace(ROOT, ""),
      injects: module.inject ?? [],
      provides,
    });
  }

  const violations = findDanglingInjects(plugins, provided);
  assert.deepEqual(
    violations.map((violation) => `${violation.file}: ${violation.row} injects "${violation.service}"`),
    [],
    "有插件 inject 了没人提供的服务——它不会激活，也不会报错",
  );
});

test("every composed row names a module that actually exists", () => {
  const packages = readPackages();
  const unresolved: string[] = [];
  let composed = 0;
  for (const file of PATCH_FILES) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    for (const row of parseRows(readFileSync(path, "utf8"), file)) {
      if (row.name === undefined || !row.name.startsWith("@astronexus/")) continue;
      composed += 1;
      if (resolveEntry(row.name, packages) === undefined) {
        unresolved.push(`${file}: ${row.id} → ${row.name}`);
      }
    }
  }
  assert.ok(composed > 0, "一个我们自己的插件行都没读到，测试本身失效了");
  assert.deepEqual(unresolved, [], `组合里的行解析不到模块（拼写错了就永远不激活）：\n${unresolved.join("\n")}`);
});

test("the cloud composition mounts no plugin that exposes direct device, permission or legacy agent tools", () => {
  const packages = readPackages();
  const active: Row[] = [];
  for (const file of CLOUD_PATCH_FILES) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    for (const row of parseRows(readFileSync(path, "utf8"), file)) {
      if (!row.disabled) active.push(row);
    }
  }
  const mounted = active.filter(
    (row): row is Row & { name: string } =>
      row.name !== undefined && row.name.startsWith("@astronexus/"),
  );
  assert.ok(mounted.length > 0, "云端一个我们自己的插件行都没读到，测试本身失效了");

  for (const row of mounted) {
    assert.notEqual(
      row.name,
      "@astronexus/dsh-plugin-communicator",
      `云端不再挂载 communicator 的设备直调工具：${row.file}: ${row.id}`,
    );
    const entry = resolveEntry(row.name, packages);
    assert.notEqual(entry, undefined, `${row.file}: ${row.id} 解析不到模块 ${row.name}`);
    if (entry === undefined) continue;
    const source = readFileSync(entry, "utf8");
    for (const tool of DIRECT_DEVICE_TOOLS) {
      assert.equal(
        new RegExp(`name:\\s*["']${tool}["']`).test(source),
        false,
        `${row.file}: ${row.id}（${row.name}）仍在云端注册 ${tool}；设备直调工具只在设备侧 agent 内调用`,
      );
    }
    for (const tool of CLOUD_PERMISSION_TOOLS) {
      assert.equal(
        new RegExp(`name:\\s*["']${tool}["']`).test(source),
        false,
        `${row.file}: ${row.id}（${row.name}）仍在云端注册 ${tool}；权限申请只由设备发起、由 owner 经 Web 审批`,
      );
    }
    for (const tool of LEGACY_ORCHESTRATION_TOOLS) {
      assert.equal(
        new RegExp(`name:\\s*["']${tool}["']`).test(source),
        false,
        `${row.file}: ${row.id}（${row.name}）仍在云端注册旧编排工具 ${tool}；本地委派走 DSH 原生 subagent`,
      );
    }
    // Catch a new legacy-style entry or a new cloud-side direct device tool under any name.
    assert.equal(
      /name:\s*["']agent_/.test(source),
      false,
      `${row.file}: ${row.id}（${row.name}）又注册了 agent_* 模型工具；D2 已退役整套旧编排入口`,
    );
    assert.equal(
      /name:\s*["']device_/.test(source),
      false,
      `${row.file}: ${row.id}（${row.name}）注册了云端直调 device_* 工具；跨机只有 device_delegate/device-provider`,
    );
  }

  const ids = new Set(active.map((row) => row.id));
  for (const id of ["astronexus-gateway", "astronexus-permission", "tool-subagent-device"]) {
    assert.ok(ids.has(id), `移除 communicator 不能顺手拆掉云端仍需要的 ${id} 行`);
  }
  const bundlePatch = readFileSync(join(ROOT, "plugin-cloud/bundle/cordis.patch.yml"), "utf8");
  assert.match(
    bundlePatch,
    /- id: tool-subagent-device\n[\s\S]*?provider:\s*device\n[\s\S]*?toolName:\s*device_delegate\n/,
    "跨机器委派仍应保留 device_delegate（provider: device）",
  );
});

test("web bundle keeps native local subagents and scheduling tools in the default preset", () => {
  // The Web profile disables the base delegation rows at top level because presets own tool
  // visibility; the standard preset must still enable the native spawn/fork tools. This is the
  // local half of D2: a local delegation entry remains, while the legacy agent_* row is gone.
  const web = readFileSync(join(ROOT, "plugin-cloud/web-bundle/cordis.patch.yml"), "utf8");
  const standard = web.slice(
    web.indexOf("- id: preset-standard"),
    web.indexOf("- id: preset-chat"),
  );
  assert.ok(standard.length > 0, "preset-standard block was not found");
  assert.match(
    standard,
    /- id: tool-subagent\n\s+name: '@deepseek-ai\/dsh-tool-subagent'\n\s+config:\n\s+provider: spawn\n\s+toolName: subagent\n/,
    "the standard preset must enable the native subagent tool with the spawn provider",
  );
  assert.match(
    standard,
    /- id: tool-subagent-fork\n\s+name: '@deepseek-ai\/dsh-tool-subagent'\n\s+config:\n\s+provider: fork\n\s+toolName: subagent_fork\n/,
    "the standard preset must enable subagent_fork with the fork provider",
  );
  for (const row of ["tool-jobs", "tool-schedule", "tool-goal", "command-goal"]) {
    assert.match(standard, new RegExp(`- id: ${row}\\n`), `standard preset must keep ${row}`);
  }
  const delegation = standard.slice(
    standard.indexOf("- id: delegation"),
    standard.indexOf("- id: tool-ask-user"),
  );
  assert.equal(delegation.length > 0, true, "the standard preset delegation group was not found");
  for (const row of [
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
    "workflow-ptc",
    "tool-workflow",
  ]) {
    assert.match(delegation, new RegExp(`- id: ${row}\\n`), `delegation group must keep ${row}`);
  }
  assert.equal(
    /disabled: true/.test(delegation),
    false,
    "the standard preset must not disable its native delegation group",
  );
});

test("scheduling stays on DSH native tools and the retired queue schedule origin stays gone", () => {
  // D6: recurring/long-running work is owned by DSH's native schedule/jobs/goal tools in the
  // Web presets. The cloud's own task queue (device delegation) has no self-built scheduler; its
  // `schedule` origin was never produced by a caller and is retired in the domain contract.
  const web = readFileSync(join(ROOT, "plugin-cloud/web-bundle/cordis.patch.yml"), "utf8");
  const blocks = [
    ["preset-standard", "preset-chat"],
    ["preset-ptc", "preset-minimal"],
    ["preset-cordis", undefined],
  ] as const;
  for (const [preset, next] of blocks) {
    const start = web.indexOf(`- id: ${preset}`);
    const end = next === undefined ? web.length : web.indexOf(`- id: ${next}`);
    assert.ok(start >= 0 && end > start, `${preset} block was not found`);
    const block = web.slice(start, end);
    for (const [row, name] of [
      ["tool-jobs", "@deepseek-ai/dsh-tool-jobs"],
      ["tool-schedule", "@deepseek-ai/dsh-tool-schedule"],
      ["command-goal", "@deepseek-ai/dsh-command-goal"],
      ["tool-goal", "@deepseek-ai/dsh-tool-goal"],
    ] as const) {
      assert.match(
        block,
        new RegExp(`- id: ${row}\\n\\s+name: '${name.replace("/", "\\/")}'`),
        `${preset} must keep the native ${row} tool`,
      );
      assert.equal(
        new RegExp(`- id: ${row}\\n(?:\\s+name:.*\\n)?\\s+disabled: true`).test(block),
        false,
        `${preset} must not disable its native ${row} row`,
      );
    }
  }
  const contracts = readFileSync(join(ROOT, "core/packages/domain/executor/contracts.ts"), "utf8");
  assert.equal(
    /export type TaskOrigin\s*=[^;]*"schedule"/.test(contracts),
    false,
    "the self-built task schedule origin must stay retired; native tool-schedule owns it",
  );
});

test("the check actually fails on a dangling inject", () => {
  // A self-test: without this, a check that can never fail would look green forever.
  const violations = findDanglingInjects(
    [{ id: "astronexus-orphan", file: "synthetic.yml", injects: ["astronexusNobodyProvides"] }],
    new Set(["tools"]),
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.service, "astronexusNobodyProvides");
});

test("provide/consume share one name definition", () => {
  // The names live in domain, so the two sides cannot drift apart silently.
  const constants = readServiceConstants();
  assert.equal(constants.get("GATEWAY_SERVICE"), "astronexusGateway");
  assert.equal(constants.get("MEMORY_SERVICE"), "astronexusMemory");
  const gateway = readFileSync(join(ROOT, "plugin-cloud/gateway/index.js"), "utf8");
  assert.match(gateway, /ctx\.provide\(GATEWAY_SERVICE, service\)/);
  const provider = readFileSync(join(ROOT, "plugin-cloud/device-provider/index.js"), "utf8");
  assert.match(provider, /readGatewayService\(ctx\)/);
  assert.match(provider, /const inject = \["subagents", GATEWAY_SERVICE\]/);
  const memory = readFileSync(join(ROOT, "plugin-cloud/memory/index.js"), "utf8");
  assert.match(memory, /ctx\.provide\(MEMORY_SERVICE, memoryService\)/);
});
