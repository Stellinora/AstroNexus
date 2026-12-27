# ADR 0004 · 反思异步、episode 驱动、失败不推进游标

- 状态：已采纳

## 决策

- 会话按 turn 落 `episode`，只保存 user / assistant 文本。
- 反思 Worker 读取未反射 episode，调用 `ctx.llm.stream`，一次输出 knowledge + experience。
- 成功后写 `reflected_at`；模型不可用或失败时不推进，下次重试。
- 知识按 kind + 归一化文本去重；经验按 situation + lesson 去重。
- 用户消息仍即时写入知识层。

## 后果

- 经验存在反思完成前不可用的窗口；知识不受影响。
- 反思失败会重试；没有死信队列，长期失败会持续占用模型调用。
- episode 表会增长，后续需要归档策略。
