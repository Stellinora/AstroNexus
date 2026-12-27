# ADR 0003 · 知识层与经验层分表、分检索、分注入

- 状态：已采纳

## 决策

- 知识：`memory_event`，kind 为 fact / preference / decision 等，进 boot 主动注入。
- 经验：`experience_event`，包含 situation / action / outcome / lesson / conditions / tags / confidence，不进 boot，按情境检索或当轮注入。
- 经验有独立反馈表与置信度淘汰；知识用生命周期与衰减。
- 两者共享 project / visibility 语义与版本链模式，但不共享表。

## 后果

- 两套存储与测试，代码量增加。
- 反思需要双输出，并分别去重。
- 迁移与导出分别处理。
