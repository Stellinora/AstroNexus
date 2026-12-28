# 05 · Episode 与经验

Episode 是反思的最小单位：一条 DSH 会话的一个 turn 的原始转写。

- 来源：memory 插件监听 `turn/start` / `user/message` / `assistant/message` / `turn/end`，只收文本块；`tool/call`、`tool/result` 不进转写。
- 记录：`session_id`、`turn`、`transcript`、来源、`endReason`、机械 `toolOutcomes`、`reflected_at`；`session_id + turn` 幂等。
- 反思：reflect 消费未反思 episode，一次 LLM 调用产出知识与经验；失败不推进游标，重试到上限后保留转写。
- 经验：由多条 episode 归纳，带反馈闭环；检索按情境，不进 boot。见 [19 经验层](19-经验层.md)。
- 数据运维：owner 可导出/遗忘 episode；见 [18 记忆最小闭环](18-记忆最小闭环.md)。

相关：[02 记忆架构](02-记忆架构.md)。

- 身份域：episode/experience 带 `domain_id`；reflect/backfill 按域处理，禁止混域。
