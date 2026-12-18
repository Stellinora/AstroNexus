import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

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
    const patch = readFileSync(new URL(`../${profile}/cordis.patch.yml`, import.meta.url), "utf8");
    for (const row of FORBIDDEN_ROWS) {
      const pattern = new RegExp(`- id: ${row}\\n\\s+disabled: true`);
      assert.match(patch, pattern, `${profile} 的 ${row} 必须 disabled: true`);
    }
  });

  test(`${profile}: 默认模型不指向 DeepSeek 官方路由`, () => {
    const patch = readFileSync(new URL(`../${profile}/cordis.patch.yml`, import.meta.url), "utf8");
    const block = patch.slice(patch.indexOf("- id: agent-default-model"));
    assert.equal(
      /provider: deepseek-official/.test(block.slice(0, 200)),
      false,
      "deepseek-official 已经没有适配器了",
    );
  });
}

test("profile-web: web 专属的 DeepSeek/账号/反馈/遥测行都被禁用", () => {
  const patch = readFileSync(new URL("../profile-web/cordis.patch.yml", import.meta.url), "utf8");
  for (const row of WEB_ONLY_FORBIDDEN_ROWS) {
    const pattern = new RegExp(`- id: ${row}\\n\\s+disabled: true`);
    assert.match(patch, pattern, `profile-web 的 ${row} 必须 disabled: true`);
  }
});
