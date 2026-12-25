#!/usr/bin/env node
// 真实 DSH 宿主 + 假云端的 client-agent 安装/配对冒烟。
// 在临时 HOME/DSH_HOME 里执行官方 `dsh plugin add`，启动真实 DSH Web 宿主，并用
// --patch 给插件配置一个假云端地址和一次性配对码；假云端只记录请求，不连接任何真实主机。
// 断言真实 Host 发出匿名 enroll（kind=dsh、version=当前包版本）后使用 Bearer token 走 hello/pull。
//
// 用法：
//   node release/validation/client-host-smoke.mjs <dsh-bin> <client-tarball> [label]
// 例：
//   node release/validation/client-host-smoke.mjs /path/to/dsh/bin/dsh \\
//     /path/to/astronexus-client-0.1.5.tgz
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [dshBin, tarball, label = "dsh"] = process.argv.slice(2);
if (!dshBin || !tarball) {
  console.error("usage: node release/validation/client-host-smoke.mjs <dsh-bin> <client-tarball> [label]");
  process.exit(2);
}
const redact = (text) => String(text).replace(/token=[A-Za-z0-9._~-]+/gi, "token=<redacted>");
const root = mkdtempSync(join(tmpdir(), `astronexus-client-host-${label}-`));
const home = join(root, "home");
const dshHome = join(root, "dsh-home");
mkdirSync(home, { recursive: true });
mkdirSync(dshHome, { recursive: true });
const env = { ...process.env, HOME: home, DSH_HOME: dshHome };
delete env.DSH_PROFILE;

function run(bin, args, timeoutSeconds = 180) {
  return spawnSync(bin, args, { encoding: "utf8", env, timeout: timeoutSeconds * 1000 });
}

let child;
let server;
try {
  const version = run(dshBin, ["--version"]);
  if (version.status !== 0) throw new Error(`dsh --version failed: ${redact(version.stderr)}`);
  const install = run(dshBin, ["plugin", "--profile", "web", "add", tarball]);
  if (install.status !== 0) throw new Error(`plugin add failed: ${redact(install.stderr || install.stdout)}`);
  const dump = run(dshBin, ["--profile", "web", "--dump-config"]);
  const dumpConfigHasPlugin = dump.status === 0 && dump.stdout.includes("astronexus-client-agent");

  const requests = [];
  const pairingCode = "rv-test-pair-code";
  server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = undefined;
      }
      const url = req.url ?? "";
      requests.push({
        url,
        auth: typeof req.headers.authorization === "string",
        body,
      });
      let result = {};
      if (url.endsWith("/enroll")) {
        result = { agentId: "rv-agent", token: "rv-token", tokenExpiresAt: null, label: "RV smoke device" };
      } else if (url.endsWith("/hello")) {
        result = { accepted: true, leaseTtlMs: 30000 };
      } else if (url.endsWith("/pull")) {
        result = { tasks: [] };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  // --patch 必须放在 profile 的 app 参数之前，否则 DSH 会把它当成 web app 的未知选项。
  const patch = join(root, "patch.yml");
  writeFileSync(
    patch,
    [
      "- id: astronexus-client-agent",
      "  config:",
      `    cloudBaseUrl: http://127.0.0.1:${port}/_astronexus/executor`,
      `    pairingCode: ${pairingCode}`,
      "    allowedRoots: []",
      '    workingDirectory: ""',
      '    agentPreset: ""',
      "    declaredCapabilities: []",
      '    approvalPolicy: "never"',
      "",
    ].join("\n"),
  );
  const logPath = join(root, "web.log");
  writeFileSync(logPath, "");
  child = spawn(
    dshBin,
    ["--profile", "web", "--patch", patch, "--no-open", "--host", "127.0.0.1", "--port", "0"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const append = (chunk) => writeFileSync(logPath, readFileSync(logPath, "utf8") + chunk.toString());
  child.stdout.on("data", append);
  child.stderr.on("data", append);

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (
      requests.some((request) => request.url.endsWith("/enroll"))
      && requests.some((request) => request.url.endsWith("/hello"))
      && requests.some((request) => request.url.endsWith("/pull"))
    ) {
      break;
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const log = readFileSync(logPath, "utf8");
  const summary = {
    label,
    dshVersion: version.stdout.trim(),
    installStatus: install.status,
    dumpConfigHasPlugin,
    requests: requests.map((request) => ({
      url: request.url,
      auth: request.auth,
      ...(request.url.endsWith("/enroll")
        ? {
            kind: request.body?.kind,
            version: request.body?.version,
            codeMatches: request.body?.code === pairingCode,
            declaredIsArray: Array.isArray(request.body?.declared),
          }
        : {}),
    })),
    errors: redact(log)
      .split("\n")
      .filter((line) => / error[: ]|Error:|failed/i.test(line))
      .slice(0, 5)
      .map((line) => line.slice(0, 200)),
  };
  console.log(JSON.stringify(summary, null, 2));
  const ok =
    summary.dumpConfigHasPlugin
    && requests.some(
      (request) =>
        request.url.endsWith("/enroll")
        && request.auth === false
        && request.body?.kind === "dsh"
        && request.body?.code === pairingCode
        && typeof request.body?.version === "string"
        && request.body.version !== "",
    )
    && requests.some((request) => request.url.endsWith("/hello") && request.auth)
    && requests.some((request) => request.url.endsWith("/pull") && request.auth);
  if (!ok) process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (server) await new Promise((resolve) => server.close(() => resolve()));
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}
