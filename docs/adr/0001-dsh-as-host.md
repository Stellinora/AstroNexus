# ADR 0001 · DSH 作为云端宿主，domain 内核保持 DSH-free

- 状态：已采纳（fork 立场与「不 vendor」由 [ADR 0005](0005-freeze-dsh-and-couple.md) 修订）

## 决策

- 云端只跑 DSH 进程；memory / reflect / orchestrate 以插件形式挂载。
- 业务算法、存储、schema 放在 `core/packages/domain/`，不 import `@deepseek-ai/*`。
- 插件入口只做 `apply(ctx)` 注册与适配，不写算法。

## 后果

- DSH 升级的爆炸半径限制在入口适配层。
- 插件入口是运行时适配层，必须靠测试覆盖，不能靠类型检查兜底。
- DSH 无法表达需求时先走 patch；连续两个 rc 都冲突才考虑 fork。
