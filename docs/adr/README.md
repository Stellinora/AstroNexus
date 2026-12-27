# 架构决策记录（ADR）

本目录记录当前工程决策：选了什么、放弃了什么、需要时如何重审。

| 编号 | 决策 |
|---|---|
| [0001](0001-dsh-as-host.md) | DSH 作为云端宿主，domain 内核保持 DSH-free |
| [0002](0002-sqlite-single-writer.md) | 单用户阶段用 SQLite 单写者，接口隔离存储 |
| [0003](0003-knowledge-vs-experience.md) | 知识层与经验层分表、分检索、分注入 |
| [0004](0004-async-reflection.md) | 反思异步、episode 驱动、失败不推进游标 |
| [0005](0005-freeze-dsh-and-couple.md) | 冻结 DSH 版本，改为深度连动插件 |
| [0007](0007-executors-and-transcript-source.md) | 执行器为设备侧 agent，只保留反向连接 |
| [0008](0008-workspace-root-preset.md) | 工作区 / 根 / 预设三元模型 |
