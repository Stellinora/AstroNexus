# core/packages/schema/ · 框架无关会话 schema（冻结，out of scope）

**状态：不做。** 见 [ADR 0005](../../../docs/adr/0005-freeze-dsh-and-couple.md)。

原计划在这里定义「消息、工具调用、文件变更、任务事件」的跨框架统一表达，并在 Docker 内做归一化。
冻结策略下取消，理由：

- 会话唯一来源是 **DSH 原生事件**（`session/event`），不需要第二套 schema。
- 一旦引入统一 schema，DSH 特有的时序（turn、pre-step、runtime-context）会被抹平，反而做不了当轮注入。
- 旧的本地会话上行路线（`dsh-client/plugin`）已归档到 [`plugin-client/archive/dsh-client/`](../../../plugin-client/archive/dsh-client/)；当前会话唯一来源是云端 DSH 的原生事件。

领域模型（记忆、经验、episode）在 `core/packages/domain/`，且是 DSH-free 的纯 TS。
