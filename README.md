# AstroNexus · 云端记忆与多 Agent 编排

> 从 Vesperine 拆出的助手项目。

AstroNexus 的目标是构建一个**绑定冻结版 DSH 的云端记忆与多 Agent 编排系统**：记忆与编排以 DSH 插件形式同进程运行，通过 ACP 把任务委派给本地 Agent，手机 App 与无头 QQ 只做入口。

- 来源仓库：https://github.com/Stellinora/Vesperine
- 兄弟项目：生命项目（Vesperine 的 `docs/life/`）
- 当前架构基线：[14-云端记忆与多Agent编排](14-云端记忆与多Agent编排.md)
- 依赖与耦合边界：[15-DSH依赖策略](15-DSH依赖策略.md)、[ADR 0005](adr/0005-freeze-dsh-and-couple.md)
- 本仓库文档为助手项目私有副本；共享文档修改时需与 Vesperine 同步。

---

## 核心架构

- **Docker 是云端唯一真相源和记忆工厂**：会话同步、记忆整理、知识/经验生产全部在 Docker 内完成。
- **DSH 是 Docker 内的云端编排层**：负责对话入口、决策、记忆检索和 Agent 调度；版本冻结在 `0.2.1-rc.2`。
- **记忆与编排是 DSH 插件**：memory / reflect / orchestrate 同进程、共享 ctx 与一个 SQLite，靠服务与事件连动。
- **OpenCode 等是 ACP 委派目标**：被云端委派任务，不作为记忆来源。
- **手机 App 是云端控制中枢**：共享同一账户和云端对话记录。
- **无头 QQ 等是对话渠道**：只做入口/出口，不做记忆整理。

---

## 文档

### 当前基线

- [00-定位与核心命题](00-定位与核心命题.md)
- [14-云端记忆与多Agent编排](14-云端记忆与多Agent编排.md)
- [15-DSH依赖策略](15-DSH依赖策略.md)
- [16-Web界面](16-Web界面.md)
- [17-品牌与标识符](17-品牌与标识符.md)
- [18-记忆最小闭环](18-记忆最小闭环.md)
- [19-经验层](19-经验层.md)
- [13-双项目拆分](13-双项目拆分.md)
- [11-未决问题与待办](11-未决问题与待办.md)
- [术语表](术语表.md)
- [架构决策记录（ADR）](adr/README.md)

### 历史与背景

以下文档保留为背景参考；与 14 冲突时，以 14 为准。

- [02-记忆架构](02-记忆架构.md)
- [05-Episode与经验](05-Episode与经验.md)
- [07-安全模型](07-安全模型.md)
- [09-人与人的通信](09-人与人的通信.md)
- [10-开源参考与借鉴](10-开源参考与借鉴.md)
- [12-执行体与租约](12-执行体与租约.md)

---

## 跨项目

- [Vesperine 生命项目](https://github.com/Stellinora/Vesperine/blob/main/docs/life/README.md)
