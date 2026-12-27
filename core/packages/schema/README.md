# core/packages/schema/ · 框架无关会话 schema（冻结）

**不做。** 会话唯一来源是 DSH 原生事件（`session/event`），不再维护第二套 schema；冻结原因见 [ADR 0005](../../../docs/adr/0005-freeze-dsh-and-couple.md)。领域模型（记忆、经验、episode）在 `core/packages/domain/`，是 DSH-free 的纯 TS。
