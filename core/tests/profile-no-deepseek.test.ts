import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = new URL("../../", import.meta.url).pathname;

/**
 * The composed layers this deployment reads: the shared cloud bundle (mounted by the astronexus
 * profiles), the device-side worker profile, and the web profile overlay.
 */
const PROFILE_PATCHES = {
  bundle: "plugin-cloud/bundle/cordis.patch.yml",
  "profile-worker": "plugin-client/profile-worker/cordis.patch.yml",
  "profile-web": "core/profiles/astronexus-web/cordis.patch.yml",
} as const;

const profiles = ["bundle", "profile-worker"] as const;

/**
 * This deployment does not use DeepSeek's hosted service. Every row that logs into DeepSeek,
 * sends data to DeepSeek, or provides the `deepseek-official` route must stay disabled — an
 * upstream bundle update that re-adds one of them should fail here, not silently phone home.
 */
const FORBIDDEN_ROWS = [
  "deepseek-account", // 账号登录
  "llm-deepseek-account", // 登录态 provider
  "deepseek-auth", // 0.3 新增：DeepSeek API 凭据解析
  "llm-deepseek", // deepseek-official 路由本身
  "deepseek-llm-api-extensions", // DeepSeek 私有请求字段
  "session-log-deepseek", // 会话内容上传
  "plugin-package-inventory-deepseek", // 插件清单上报
  "web-search-deepseek", // 搜索词发往 DeepSeek
  "web-deepseek-api", // 抓取经 DeepSeek 网关
  "session-telemetry-otel", // OTLP 到 dsh-otel-collector.deepseeksvc.com
];

/**
 * 这些行只存在于 0.3 的 Web 组合；bundle/headless/worker 里没有它们，因此由 profile-web 关闭。
 * 其中 deepseek-chat-import 与 ui-account-notifications 是 0.3 新增的行。
 */
const WEB_ONLY_FORBIDDEN_ROWS = [
  "deepseek-chat-import", // 从 DeepSeek 账号导出/导入聊天
  "ui-account-notifications", // DeepSeek 账号通知
  "ui-settings-account", // 账号设置界面
  "message-feedback", // 消息反馈
  "ui-message-feedback", // 消息反馈界面
  "desktop-product-telemetry", // 桌面端遥测
  "product-analytics", // 产品分析
];

for (const profile of profiles) {
  test(`${profile}: 所有 DeepSeek 集成行都被禁用`, () => {
    const patch = readFileSync(join(ROOT, PROFILE_PATCHES[profile]), "utf8");
    for (const row of FORBIDDEN_ROWS) {
      const pattern = new RegExp(`- id: ${row}\\n\\s+disabled: true`);
      assert.match(patch, pattern, `${profile} 的 ${row} 必须 disabled: true`);
    }
  });

  test(`${profile}: 默认模型不指向 DeepSeek 官方路由`, () => {
    const patch = readFileSync(join(ROOT, PROFILE_PATCHES[profile]), "utf8");
    const block = patch.slice(patch.indexOf("- id: agent-default-model"));
    assert.equal(
      /provider: deepseek-official/.test(block.slice(0, 200)),
      false,
      "deepseek-official 已经没有适配器了",
    );
  });
}

test("profile-web: web 专属的 DeepSeek/账号/反馈/遥测行都被禁用", () => {
  const patch = readFileSync(join(ROOT, PROFILE_PATCHES["profile-web"]), "utf8");
  for (const row of WEB_ONLY_FORBIDDEN_ROWS) {
    const pattern = new RegExp(`- id: ${row}\\n\\s+disabled: true`);
    assert.match(patch, pattern, `profile-web 的 ${row} 必须 disabled: true`);
  }
});

/**
 * The cloud astronexus profile overlay is currently empty (`[]`): the DeepSeek rows from DSH's
 * base are closed in the shared bundle layer. As a later override it must never re-enable one of
 * them, so any forbidden row it does declare has to stay disabled.
 */
test("astronexus profile 覆盖层不重新启用任何 DeepSeek 集成行", () => {
  const patch = readFileSync(join(ROOT, "core/profiles/astronexus/cordis.patch.yml"), "utf8");
  const disabled = new Map<string, boolean>();
  let current: string | undefined;
  for (const line of patch.split("\n")) {
    const id = /^\s*-\s+id:\s*(\S+)\s*$/.exec(line);
    if (id !== null && id[1] !== undefined) {
      current = id[1];
      disabled.set(current, false);
      continue;
    }
    if (current !== undefined && /^\s+disabled:\s*true\s*$/.test(line)) {
      disabled.set(current, true);
    }
  }
  for (const row of [...FORBIDDEN_ROWS, ...WEB_ONLY_FORBIDDEN_ROWS]) {
    if (disabled.has(row)) {
      assert.equal(disabled.get(row), true, `astronexus profile 的 ${row} 不能被重新启用`);
    }
  }
});
