# plugin-cloud/temporary-key · 临时 key 决策与模型选择

2026-12-27 从 `plugin-cloud/bundle` 拆出的 host 插件：

- 监听会话第一条 `request/header`，用 `src/temporary-key/decision.ts` 判断是否发出
  `temporary-api-key/issue-request`；
- 注册 `model_list` / `model_select`，与 gateway 共用同一份 provider/model 白名单；
- **不签发、不吊销**临时 key；签发/吊销/审计仍在 `@astronexus/dsh-plugin-gateway`。

公共装配行 `astronexus-temporary-key` 在 `plugin-cloud/bundle/cordis.patch.yml`；
headless 和 Web 都安装。测试：`tests/model-tools.test.js`、`tests/temporary-key.test.ts`。
