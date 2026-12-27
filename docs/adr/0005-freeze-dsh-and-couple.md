# ADR 0005 · 冻结 DSH 版本并改为深度连动插件

- 状态：已采纳；冻结基线为 `@deepseek-ai/dsh@0.3.0-rc.4`（Node 24.22.3）；取代 ADR 0001 的 fork 立场与「不 vendor」。

## 决策

- 冻结 `0.3.0-rc.4`：产物进 `infra/vendor/dsh/`（tarball + `SHA256SUMS` + 依赖快照），镜像只从 tarball 安装并断言版本。
- 深度连动：插件可直接使用 DSH 的 `ctx` 服务、生命周期事件、client 槽位、preset patch 与 subagent 能力。
- `domain/` 保持 DSH-free；会话唯一来源是 DSH 原生事件，跨 harness 归一化移出范围。
- 内核语义无法用 patch 表达时走 fork；业务逻辑仍留在 `core`。

## 后果

- 升级 DSH 需要重放 patch 并迁移内部用法，按 [docs/15](../15-DSH依赖策略.md) §4 的 checklist 执行。
- 冻结期拿不到上游修复与安全补丁，需要自建冻结版本台账。
- 获得 DSH 的完整能力（Web 面板、工具卡片、preset、subagent 委派）。
