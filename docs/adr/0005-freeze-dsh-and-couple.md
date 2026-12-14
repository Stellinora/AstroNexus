# ADR 0005 · 冻结 DSH 版本并改为深度连动插件

- 状态：已采纳（2026-11）
- 修订：ADR 0001 的 fork 立场、[15-DSH依赖策略](../15-DSH依赖策略.md) §2 原「不 fork、不 vendor」

## 背景

AstroNexus 已落地的 memory / reflect 插件直接使用 DSH 的 `ctx` 服务、`session/event`、`runtime-context`、client bundle 与 preset patch；
而「跨 harness 薄插件」路线（`packages/schema` 框架无关会话 schema + `plugins/` Agent 侧适配器）至今零代码。

维持「运行时无关」的抽象，换来的只是理论上的可替换性，代价却是拿不到 DSH 的时序与客户端能力——
当轮注入、跨轮重注、反思不抢热路径、Web 面板、工具卡片，这些恰好只有深度耦合才能实现。

## 决策

1. **冻结** `@deepseek-ai/dsh@0.2.1-rc.2`：产物进 `core/vendor/dsh/`（tarball + `SHA256SUMS` + 依赖快照），镜像只从 tarball 安装并断言版本。
2. **深度连动**：插件可直接使用 DSH 的 `ctx` 服务、生命周期事件、client 槽位、preset patch、subagent / ACP 能力。
3. **`domain/` 保持 DSH-free**：存储、检索、反思算法仍是纯 TS，可单测、可换运行时。
4. **跨 harness 归一化移出范围**：会话唯一来源是 DSH 原生事件；本地 Agent（OpenCode / Claude Code）只作为 ACP 委派目标，不再作为记忆来源。
5. 内核语义无法用 patch 表达时，走 fork（门槛见 [15 §6](../15-DSH依赖策略.md)），且业务逻辑仍留在 `core`。

## 放弃的方案

- **跨 harness 薄插件 + 框架无关 schema**：覆盖面最广，但每个 harness 只能做到半功能；且「当轮注入 / 反思不抢热路径」这类时序在其他 harness 里没有统一表达，归一化会把这些信息抹平。
- **完全自研 harness**：要重建 loop、工具管线、会话格式、ACP/MCP、沙箱，成本远高于差异化收益（同 ADR 0001）。

## 后果

- 升级 DSH 不再是「换个版本号」，而是「重放 patch + 迁移内部用法」的批量工作，必须按 15 §4 的 checklist 走。
- 冻结期拿不到上游修复与安全补丁，需要自建冻结版本台账（15 §4）。
- 长期收益：DSH 的完整能力（Web 面板、工具卡片、preset、subagent/ACP 委派）都可用，这是跨 harness 方案拿不到的。

## 重审条件

- 上游出现无法用 patch 表达、且必须修改的内核语义；
- 需要接入第二种会话来源，而 DSH 事件模型无法承载；
- 多租户 / 横向扩展要求脱离单进程 DSH。
