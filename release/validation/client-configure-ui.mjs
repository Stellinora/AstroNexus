#!/usr/bin/env node
// 真实浏览器 Configure 页验收（隔离 DSH 宿主 + 假/仅本机配置）。
// 在临时 HOME/DSH_HOME 中安装 client-agent tarball，启动真实 DSH Web 宿主，用 Playwright
// 打开真实页面，进入 Plugins → AstroNexus 云端代理 → 配置，验证字段、完整地址预览、
// 保存与“复制完整地址”按钮的剪贴板行为。不会连接真实云端，也不会触碰长期 profile。
//
// 用法：
//   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
//   CHROME_PATH=/path/to/chrome \
//   node release/validation/client-configure-ui.mjs <dsh-bin> <client-tarball>
//
// Playwright 与 Chromium 不是仓库依赖；此脚本只在具备它们的隔离验证机上手动运行。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [dshBin, tarball] = process.argv.slice(2);
if (!dshBin || !tarball) {
  console.error("usage: node release/validation/client-configure-ui.mjs <dsh-bin> <client-tarball>");
  process.exit(2);
}
const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? "playwright";
const chromePath = process.env.CHROME_PATH;
const artifactDir = process.env.RV_UI_ARTIFACT_DIR;
const redact = (text) =>
  String(text)
    .replace(/token=[^&\s"'<>]+/gi, "token=<redacted>")
    .replace(/\b(?:cookie|set-cookie|authorization)\s*[:=]\s*[^\r\n]*/gi, "<credential-redacted>");
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");
const originOf = (value) => {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`;
  } catch {
    return "<invalid>";
  }
};

const { chromium } = await import(playwrightModule);
const root = mkdtempSync(join(tmpdir(), "astronexus-client-configure-ui-"));
const home = join(root, "home");
const dshHome = join(root, "dsh-home");
mkdirSync(home, { recursive: true });
mkdirSync(dshHome, { recursive: true });
const env = { ...process.env, HOME: home, DSH_HOME: dshHome };
delete env.DSH_PROFILE;

let child;
let browser;
let log = "";
try {
  const install = spawnSync(dshBin, ["plugin", "--profile", "web", "add", tarball], {
    encoding: "utf8",
    env,
    timeout: 180_000,
  });
  if (install.status !== 0) throw new Error(`plugin add failed: ${redact(install.stderr || install.stdout)}`);

  child = spawn(
    dshBin,
    ["--profile", "web", "--no-open", "--host", "127.0.0.1", "--port", "0"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      log += chunk.toString();
    });
  }
  let ownerUrl;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const match = stripAnsi(log).match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9._~-]+/);
    if (match) {
      ownerUrl = match[0];
      break;
    }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!ownerUrl) throw new Error(`DSH Web did not print an owner login URL: ${redact(stripAnsi(log)).slice(0, 400)}`);

  browser = await chromium.launch({
    ...(chromePath ? { executablePath: chromePath } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const origin = originOf(ownerUrl);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(redact(message.text()).slice(0, 300));
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${redact(error.message).slice(0, 300)}`));

  await page.goto(ownerUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForSelector('[role="tree"]', { timeout: 30_000 });
  // 首次使用会依次出现“预览版说明”（继续）和“开始使用 / 登录 DeepSeek 账号或添加 API Key”
  // （关闭）对话框；逐层关闭只影响本次临时会话。
  await page.waitForTimeout(800);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const modal = page.locator('[role="presentation"]');
    if ((await modal.count()) === 0) break;
    const continueButton = modal.getByRole("button", { name: "继续", exact: true });
    const closeButton = modal.locator('button[aria-label="关闭"]');
    if (await continueButton.count()) {
      await continueButton.first().click({ force: true }).catch(() => {});
    } else if (await closeButton.count()) {
      await closeButton.first().click({ force: true }).catch(() => {});
    } else {
      await page.keyboard.press("Escape");
    }
    await modal.first().waitFor({ state: "detached", timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(400);
  }
  if ((await page.locator('[role="presentation"]').count()) > 0) {
    throw new Error("first-run dialogs did not close in the isolated DSH profile");
  }

  await page.getByRole("button", { name: "插件", exact: true }).click();
  const pluginCard = page.getByRole("button", { name: "查看 AstroNexus 云端代理", exact: true });
  await pluginCard.first().waitFor({ state: "visible", timeout: 15_000 });
  await pluginCard.first().click();
  const configureButton = page.getByRole("button", { name: "配置 AstroNexus 云端代理", exact: true });
  await configureButton.first().waitFor({ state: "visible", timeout: 15_000 });
  await configureButton.first().click();
  await page.waitForTimeout(500);

  const urlInput = page.locator('input.astnx-ca-input[type="text"]');
  const pairingInput = page.locator('input.astnx-ca-input[type="password"]');
  const copyButton = page.getByRole("button", { name: "复制完整地址", exact: true });
  const saveButton = page.getByRole("button", { name: "保存", exact: true });
  const labels = await page.locator("label.astnx-ca-label").allInnerTexts();
  const initial = {
    urlInputVisible: await urlInput.isVisible(),
    pairingInputVisible: await pairingInput.isVisible(),
    copyButtonVisible: await copyButton.isVisible(),
    saveButtonVisible: await saveButton.isVisible(),
    labels: labels.map((text) => text.trim()),
    preview: (await page.locator("code.astnx-ca-code").allInnerTexts()).map((text) => text.trim()),
    body: redact(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 1200),
  };

  const testUrl = "https://cloud.example:8443/_astronexus/executor";
  await urlInput.fill(testUrl);
  await page.waitForTimeout(300);
  const previewAfterFill = (await page.locator("code.astnx-ca-code").allInnerTexts()).map((text) => text.trim());
  await saveButton.click();
  await page.waitForTimeout(1200);
  const savedValue = await urlInput.inputValue();
  const previewAfterSave = (await page.locator("code.astnx-ca-code").allInnerTexts()).map((text) => text.trim());
  const savedMessageSeen = (await page.locator("body").innerText()).includes("已保存");

  let clipboard = null;
  let clipboardError = null;
  try {
    await copyButton.click();
    await page.waitForTimeout(300);
    clipboard = await page.evaluate(() => navigator.clipboard.readText());
  } catch (error) {
    clipboardError = redact(error instanceof Error ? error.message : String(error)).slice(0, 300);
  }
  const statusBody = redact(await page.locator("body").innerText()).replace(/\s+/g, " ");
  const summary = {
    origin,
    initial,
    typedUrl: testUrl,
    previewAfterFill,
    previewAfterSave,
    savedValue,
    clipboard,
    clipboardError,
    savedMessageSeen,
    copiedMessageSeen: statusBody.includes("已复制完整地址"),
    statusShowsUnconfigured: statusBody.includes("未配置"),
    consoleErrors: errors.slice(0, 20),
    artifactDir: artifactDir ?? null,
  };
  if (artifactDir) {
    mkdirSync(artifactDir, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: join(artifactDir, "configure.png"), fullPage: true });
    writeFileSync(join(artifactDir, "configure-summary.json"), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  }
  console.log(JSON.stringify(summary, null, 2));

  const ok =
    summary.initial.urlInputVisible
    && summary.initial.pairingInputVisible
    && summary.initial.copyButtonVisible
    && summary.initial.saveButtonVisible
    && summary.initial.labels.includes("云端设备协议地址")
    && summary.initial.labels.includes("一次性配对码")
    && summary.previewAfterFill.includes(testUrl)
    && summary.previewAfterSave.includes(testUrl)
    && summary.savedValue === testUrl
    && summary.savedMessageSeen
    && summary.clipboard === testUrl
    && summary.copiedMessageSeen
    && summary.consoleErrors.length === 0;
  if (!ok) process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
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
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}
