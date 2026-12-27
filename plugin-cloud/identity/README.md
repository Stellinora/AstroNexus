# plugin-cloud/identity · 身份与模式

2026-12-27 新增，AstroNexus 0.2.0 方向 3。

## 身份

- 不可变会话快照：`sessionId`、`ownerId`、`tenantId`、`workspaceId`、`cwd`、`createdAt`、
  `origin`、`parentSession`、`isSeeded`、`delegationDepth`、`agentPreset`。
- 身份字段来自不可变 `SessionHeader` 与部署级配置；服务 `astronexusIdentity.get(session)` 返回冻结对象。
- 模式切换不改变身份、cwd、owner/tenant/workspace、记忆范围或 agent preset。
- `workspaceId` 目前没有 DSH 会话级绑定，配置留空表示未绑定；后续会话创建工作区绑定后再填。

## 模式

- 默认 `build`；`chat` / `build` 由本插件的 `astronexus/mode` 会话事件持久化，投影
  key `astronexusMode`，resume/fork 随日志恢复。
- `plan` 只保留一套状态：使用 DSH `dsh-plan-mode`（`plan/mode` 事件、plan 审查、`exit_plan_mode`）；
  本插件不复制 plan 状态，只把 effective mode 映射为 plan 并加硬门禁。
- `/mode plan|chat|build` 是模式切换入口；`/identity` 只读查看身份快照；不注册模型工具，模型不能自切。
- 模式只做减法：
  - `build`：正常；
  - `chat`：读/搜索/记忆读允许；写文件、shell、工作区变更、记忆写、委派、后台任务等被拒；
  - `plan`：DSH plan mode + 同样的只读硬门禁。
- 工具层用 `ctx.tools.guard` 强制执行（可见性基本不变，保 DSH 缓存）；模式不改变权限 preset、
  approval、grants、模型或 agent preset。
- `chat`/`plan` 期间自动记忆 ingest 与 reflect 默认不暂停（v1 边界）；权限申请仍走 owner。

## 事件与 DSH 补丁

`astronexus/mode` 是下游事件，DSH 持久化读路径要求事件类型在 `KNOWN_SESSION_EVENT_TYPES`
中，否则会拒绝读取会话。因此有 `core/patches/0007-session-mode-event.patch`，把
`astronexus/mode` 加入 `dsh-session` 的已知事件集合（`src/known-event-types.ts`、`lib/types/known-event-types.js`、打包入口 `lib/index.js` 三处）。升级 DSH 时
必须重新生成/复核这个补丁；若上游提供下游事件注册机制，应移除它。

## 接入

- 公共行 `astronexus-identity` 在 `plugin-cloud/bundle/cordis.patch.yml`；host 在 headless/web
  都生效，client 只在 Web 加载。
- 包声明 `dsh.client`；client 在 `conversation.input.plan` seat 以 `priority: -1` 覆盖 DSH
  plan chip，用统一 chip 显示 计划/对话/构建；DSH plan 审查卡和 `exit_plan_mode` 不变。
- Dockerfile/entrypoint 已加入 identity 包；旧 DSH_HOME 卷启动时会补挂。
- 测试：`tests/identity-mode.test.js`（host）、`tests/client-mode.test.js`（client）。
