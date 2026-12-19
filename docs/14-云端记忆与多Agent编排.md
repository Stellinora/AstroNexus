# 14 · 云端记忆与多 Agent 编排系统设计总结

> 状态：**架构基线（叙事层）**。依赖与耦合边界以 [15-DSH依赖策略](15-DSH依赖策略.md) 与 [ADR 0005](adr/0005-freeze-dsh-and-couple.md) 为准。
>
> 核心目标：构建一个**绑定冻结版 DSH 的云端记忆与编排系统**。记忆与编排以 DSH 插件形式同进程运行，通过 ACP 把任务委派给本地 Agent，手机 App / 无头 QQ / Web 只做入口。
>
> 2026-11 修订：放弃跨 harness 薄插件路线（ADR 0005），改为冻结 DSH 版本 + 插件深度连动；「薄插件」「跨框架归一化」相关段落已同步修订。
>
> 交接注（2026-12-16 晚）：本文「通过 ACP 把任务委派给本地 Agent」、本地 Agent 作为委派目标等是当时设计；当前主线是云端唯一交互入口、设备侧 agent 只做能力端，跨机工作由云端整件事委派（[docs/34](34-云主交互架构与待办.md)、[docs/35](35-完整实施计划.md)）。人的登录先用 DSH owner 登录（OIDC 后置）。
>
> 2026-12-18 现状：旧 `agent_delegate/status/cancel/list` 已按 D2 从云端工具移除，`orchestrate` 只留空兼容壳；跨机委派只经 `device_delegate`/device-provider，云端本地使用 DSH 原生 subagent/subagent_fork/workflow/goal/jobs，设备目录/花名册在 gateway。本文关于 `orchestrate` 四工具、`agent_id` 编排与 ACP 委派的描述均为历史设计，当前状态见 [docs/00](00-交接-HANDOFF.md) 与 [docs/35](35-完整实施计划.md)。
> **2026-12-19 02:45 较早现状（保留历史；当时 370）**：C6 waiter 与 C7 整件事委派通过隔离本地真实演练（真实 DSH 0.3 `astronexus-web` 主进程由 owner HTTP RPC `session/create`+`session/prompt` 驱动，非 CLI headless、无浏览器；设备为当前 C1 runner 真实进程/真实 worker headless；主/worker 模型为宿主假 Anthropic SSE，无真实 provider key/真实 LLM；同机隔离 runner、单等待者、未做真实断网；临时资源已清理）。C6 离线 task=0、模型只调用一次 `device_delegate`，上线只提交一次并完成；abort/timeout/route disable/能力变化/revoke 无入队/迟到 task。C7 原生 subagent 事件链、外部 catalog/childId=taskId、worker 会话只在设备侧、云端主会话不引用 worker session id、记忆简报在 objective 后 `---` 有界注入且凭据 `[redacted]`、其他项目排除；gateway `hello()` capabilities race 已修（`setLimits → setDeclared → setAllow → markSeen`，新增回归，gateway+waiter 定向 21 pass）。**残余/待决策**：C7 stock 云端无运行中 device 任务的原生停止通道；记忆简报噪声未修；真实独立物理机/真实断网/多等待者/真实 LLM 未验；当时全量 370 tests: 368 pass / 0 fail / 2 skipped（未提交）。证据为隔离本地证据（不提交）。详情见 docs/35 C6/C7/F2。
> **2026-12-19 05:45 较早现状（push 前；保留历史；当时 373；发布前安全审查）**：当前全量 373 tests: 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip（相对 370 新增 3：M1/M2 deployment-baseline）；发布前安全审查的 H1/H2/M1/M2/M3 修复/加固与 M4/L1–L7 残余见 docs/35 与 docs/37；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；正式 GHCR 无产物；代码/测试/workflow 未提交。
> **2026-12-19 10:45 现状（Windows workflow 撤销后）**：历史推送 `84017e7`→`8b4e522`；HEAD = `8b4e522` 之后本次提交撤销 Windows workflow 并同步文档（最新提交以 git log 为准）；提交后工作树干净。当前保留的 active workflows 仅 core tests 与 cloud image；Windows workflow 已于 2026-12-19 按用户决定移除，Windows 正式 workflow/Release 暂停，Windows 打包源码保留，手动 headless 构建仍可用 beta 渠道与现有本地脚本；`v*` tag 之后只触发 cloud image，原 `v*` 双触发/Windows release 保护计划为历史/已撤销。当前 373 tests: 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip；H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已提交/推送。历史 Actions：core tests `50429345751`/`50429752817` 成功，cloud image `50429344953` 成功但仅 build、未推 GHCR，Windows portable 首次 `50429347618` 失败、`8b4e522` 修复后 `50429772045` 成功并产出开发/测试 artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes，unsigned，无 GitHub Release）；云镜像未打 tag、未推 GHCR、无正式发布，仍待发布决定。用户决定先完成云端后停止，Windows/client 侧工作暂停。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；C1/C8 真实部署验收仍待；M4/L1–L7、B6 token URL、C7 stock 停止通道、记忆简报噪声、D1f、D3–D6 产品残余等仍未关闭。


---

## 1. 最终目标架构

```text
┌──────────────────────────── Docker 云端 ────────────────────────────┐
│                                                                     │
│  ┌──────────────────────┐      ┌──────────────────────────────┐    │
│  │ 记忆整理 Worker       │      │ DSH 云端编排服务              │    │
│  │（DSH Headless）       │      │ - 对话入口                    │    │
│  │ - 反思/总结/经验提取   │      │ - 决策与任务拆解              │    │
│  │ - 去重/矛盾检测/摘要   │      │ - 检索知识库/经验库            │    │
│  │ - 知识库/经验库生产    │      │ - 通过 ACP 插件调用本地 Agent  │    │
│  └──────────┬───────────┘      └──────────────┬───────────────┘    │
│             │                                 │                    │
│             ▼                                 ▼                    │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │ 统一存储与接口层                                              │  │
│  │ - 原始会话记录（DSH 原生事件）                                  │  │
│  │ - 知识库（事实、项目背景、偏好）                               │  │
│  │ - 经验库（流程、教训、阻塞模式、有效策略）                     │  │
│  │ - 统一 API / MCP Server                                       │  │
│  └──────────────────────────────────────────────────────────────┘  │
│                                                                     │
│  ┌──────────────────────────────────────────────────────────────┐  │
│  │ MCP 能力层（挂在云端编排层）                                   │  │
│  │ - 文档搜索：gitea-search / deepddw 等                         │  │
│  │ - Word 处理：office-toolkit / wordcraft / office-com 等       │  │
│  └──────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
              ▲                    ▲                    ▲
              │ 薄插件             │ HTTP/MCP           │ HTTP/MCP
      ┌───────┴───────┐    ┌───────┴───────┐    ┌───────┴───────┐
      │ OpenCode      │    │ 自有手机 App   │    │ 无头 QQ 等     │
      │（本地执行）    │    │（控制中枢）    │    │（对话渠道）    │
      └───────────────┘    └───────────────┘    └───────────────┘
```

### 一句话定位

- **Docker 是云端唯一真相源和记忆工厂**：会话同步、记忆整理、知识/经验生产全部在 Docker 内完成；会话来源是同进程的 DSH 事件。
- **DSH 是 Docker 内的云端编排层**：负责对话入口、决策、记忆检索和 Agent 调度；版本冻结。
- **OpenCode 等是本地执行 Agent**：通过 ACP 被委派任务，不作为记忆来源。
- **记忆与编排是 DSH 插件**：memory / reflect / orchestrate 同进程运行，共享 `ctx` 与 SQLite，靠服务与事件连动。
- **手机 App 是云端控制中枢**：类似 DS 官方 App，共享同一账户和云端对话记录。

---

## 2. 已确认的核心决策

| 决策 | 结论 |
|---|---|
| 记忆系统主体 | DSH 插件（memory / reflect）+ 纯 TS domain 内核 |
| DSH 的角色 | Docker 内部云端编排层 + Headless 记忆整理运行时 |
| 本地执行 Agent | 当前 OpenCode，未来可加入 Claude Code 等 ACP Agent；实现上先支持「另一台 `dsh --profile acp`」与设备 runner（见 [ADR 0007](adr/0007-executors-and-transcript-source.md)） |
| 插件职责 | DSH 内连动：ctx 服务、生命周期事件、client 槽位、preset |
| 反思与总结 | 在 Docker 内异步运行，独立于对话路径 |
| 跨框架归一化 | 移出范围；会话只来自 DSH 原生事件（ADR 0005）。远程执行的转录经 ACP 帧进入 episode，不做 schema 归一化（ADR 0007） |
| 对话入口 | 用户直接与云端模型对话，云端模型编排本地 Agent |
| 端云对话记录 | 云端在记忆 Docker 内一起做，独立于任何 Agent |
| 手机端优先级 | 先做控制中枢，再做 root/非 root 系统接口 |
| 知识/经验建模 | 知识库与经验库分开建模，消费方式不同 |
| MCP 能力 | 挂在云端 DSH 编排层，不分散到本地 Agent 插件 |

---

## 3. 分层职责

### 3.1 Docker 记忆核心

负责：

- 接收 DSH 原生会话事件（`session/event`）作为唯一来源。
- 按 `session_id` / `turn` 组织 episode，不再做跨框架归一化。
- 存储原始记忆、知识库、经验库。
- 运行异步反思流水线：
  - 评分
  - 去重
  - 矛盾检测
  - 摘要
  - 偏好提取
  - 高价值记忆晋升
  - 陈旧记忆衰减
- 暴露统一检索 API / MCP Server。
- 维护端云同步状态、设备映射、权限隔离。

### 3.2 DSH 云端编排服务

负责：

- 作为用户对话入口。
- 检索知识库/经验库，把相关记忆注入决策上下文。
- 拆解任务，决定委派给哪个本地 Agent。
- 通过 ACP 插件调用本地 Agent。
- 维护任务状态：`pending / running / done / failed`。
- 汇总结果并返回给用户。
- 可选：把委派运行元数据回写为原始信号，供反思 Worker 消费。

> **边界**：DSH 版本冻结，插件可以直接使用其 `ctx` 服务与事件（ADR 0005）。记忆与反思算法放在与 DSH 无关的 `domain` 核心里，由插件挂载；连动发生在插件入口与 `ctx` 服务层。升级与 patch 策略见 [15-DSH依赖策略](15-DSH依赖策略.md)。

### 3.3 本地 Agent（ACP 委派目标）

负责：

- 作为 ACP agent 被云端委派任务并执行。
- 回传执行结果、工具调用与运行元数据。

不负责：

- 会话上报（会话唯一来源是 DSH 原生事件）。
- 反思、总结、归一化。
- 记忆存储策略。

> 2026-11 修订：原「Agent 薄插件」路线冻结，见 [ADR 0005](adr/0005-freeze-dsh-and-couple.md)。

### 3.4 手机 App

负责：

- 作为云端控制中枢，体验对标 DeepSeek 官方 App。
- 同一账户下查看跨设备、跨 Agent 的会话列表。
- 实时查看消息流、任务状态、审批请求。
- 远程发消息、接管审批、继续会话。
- 后续叠加 root / 非 root 系统自动化能力。

---

## 4. 关键推理过程

### 4.1 为什么不要为每个 Agent 写完整插件？

不同 Agent 插件机制差异大：OpenCode、Claude Code、Codex、手机端、QQ 机器人各不相同。如果每个都写完整记忆插件，反思、检索、去重、同步、权限逻辑会重复多份。

**结论：记忆只做一份，放在云端 DSH 插件里；本地 Agent 只被委派，不做记忆。**（原「统一核心 + 薄适配器」路线已由 ADR 0005 取代。）

### 4.2 为什么反思必须独立于对话路径？

反思是离线的、重量的，需要专门“复习时间”；对话是在线的、低延迟的。业界成熟方案都把记录和整理分开：

- Claude Code 的睡眠整合在后台子 Agent 异步执行。
- claw-reflect 是独立记忆蒸馏引擎。
- neobrain 有独立 daemon 生命周期。
- agent-dreams 的认知睡眠周期跑在服务端。

**结论：反思 Worker 放在 Docker 内异步运行，不阻塞 Agent 对话。**

### 4.3 为什么 DSH 适合做 Docker 内的编排/整理层？

- DSH 有 Headless 模式，适合容器内无界面运行。
- 有插件生态可复用记忆整理能力。
- 有 ACP 相关插件可调用本地 Agent。
- 插件化设计适合把“记忆整理”和“编排调度”做成独立服务。

**边界：DSH 是 Docker 内部运行时与编排层；记忆算法在 DSH-free 的 `domain` 核心里，本地 Agent 不是记忆主体。**

### 4.4 为什么不做跨框架归一化？

早期方案是让每个 Agent 上报原始会话 + `framework_tag`，Docker 内定义框架无关 schema 再归一化。冻结策略下取消（ADR 0005）：

- 归一化会把 DSH 特有的时序（turn 边界、pre-step、runtime-context）压平成普通消息，恰好丢掉当轮注入所依赖的信息。
- 每接一个 harness 都要重写解析器，而每个 harness 只能做到半功能。
- 本地 Agent 不再作为记忆来源，就没有第二份会话需要对齐。

**结论：会话唯一来源是 DSH 原生事件；跨框架归一化移出范围。** 若未来确需第二种来源，按 ADR 0005 的重审条件处理。

### 4.5 为什么实时对话同步不经过记忆整理链路？

实时消息需要低延迟、流式、原生支持；记忆整理是异步、重量、可失败重试的。如果让记忆整理同时承担实时同步，会出现双重写入、延迟叠加、冲突复杂度上升。

**结论：实时对话走云端会话服务/SSE；记忆整理异步消费，不参与实时同步。**

### 4.6 为什么知识库和经验库要分开？

- 知识库：事实性、相对稳定，例如项目技术栈、用户偏好，适合会话开始时主动注入。
- 经验库：过程性、情境相关，例如某类迁移的阻塞模式、API 限流退避策略，适合遇到相似情境时按需检索。

**结论：两个库分开建模，插件侧对应两个检索入口和不同注入策略。**

### 4.7 为什么手机端先做控制中枢，再做系统接口？

手机端首先是“远程续聊、随时决策”的控制中枢，类似 DS 官方 App。root / 非 root 系统接口是能力扩展层，不应拖累核心体验。

系统接口建议按能力层级设计，而不是按用户类型分叉：

- Accessibility：零门槛保底。
- Shizuku：非 root 用户的准系统权限。
- ROOT：最高优先级，自动启用。

统一控制器对外暴露相同工具接口，内部按当前设备能力路由。

---

## 5. 接口设计建议

### 5.1 统一数据模型

建议至少包含：

```text
user_id
device_id
agent_id
framework_tag
project_id
conversation_id
memory_type: preference | decision | blocker | workflow | reflection | fact
content
source_message_ids
confidence
visibility: private | project | global
created_at / updated_at / expires_at
embedding（可选）
sync_version
```

### 5.2 核心 API / MCP 工具

```text
knowledge.search(query, project_id, type)
experience.search(query, context)
memory.remember(content, type)
session.ingest(session_id, messages)
memory.forget(id)
memory.reflect()        # 可选，手动触发
sync.status()
delegate(agent_id, task, mode="async" | "sync")
task.status(task_id)
```

### 5.3 编排委派接口

```text
delegate(agent_id, task, mode)
  -> task_id

task.status(task_id)
  -> pending | running | done | failed

task.output(task_id)
task.kill(task_id)
```

**实现方式（2026-11 修订）**：不自研委派协议，`orchestrate` 插件直接复用 DSH 的 subagent 与 ACP 能力；
任务状态机落在插件自己的 SQLite 表里；对上层仍只暴露统一 `agent_id` 与上述四个方法。

---

## 6. 可参考的插件与实现

> 以下为讨论中提到的参考实现，不作为硬依赖，需按实际成熟度和版本验证。

### 6.1 DSH 调用本地 Agent

- `dsh-subagent-opencode`：本机/SSH 远端，异步 job id，完成通知。
- `dsh-opencode-acp`：OpenCode 作为 ACP 子代理，记录 session id、模型、耗时、token。
- `dsh-subagent-acp-ui`：多 ACP Agent 配置页、握手测试、路由 skill。
- `@acpus/dsh`：DSH 作为 Supervisor，编排 Codex、Claude、OpenCode 等。
- `dsh-agent-bridge`：桥接已有 coding-agent CLI。

### 6.2 记忆整理与反思

- `meow-memory`：dream 机制、空闲触发、分层记忆、SQLite 零原生依赖。
- `dsh-mneme`：自动巩固、去重、合并、冲突裁决、Markdown 镜像。
- `claw-reflect`：独立记忆蒸馏引擎，多阶段流水线。
- `opencode-memory-dream`：会话空闲提取、系统提示注入、显式记忆工具。
- `opencode-semantic-memory`：全文 + 向量混合检索。
- `opencode-mcp-memory`：多种记忆类型。

### 6.3 对话树与归档

- `@mtayfur/opencode-chat-tree`：轻量树形导航和分支。
- `opencode-context-tree`：Git 式分支、合并、时间线。
- `hivemind-session-archive`：整棵会话树持久化为 JSONL + SQLite，供反思消费。

### 6.4 端云同步与手机控制

- `@opencode-sync`：私有 Git 仓库同步会话/配置，向量时钟冲突解决，离线友好。
- `@pugi/plugin-cloud-sync`：基于 Yjs CRDT 的实时跨端接续。
- `opencode-sync-plugin`：云端存档与仪表盘。
- `opencode-webui`：可深度扩展的 Web 前端。
- `Pixcode`：多 CLI 统一控制室，文件/终端/Git/编排集成。
- `Portal` / `OpenChamber`：移动优先/美观的远程访问。
- `Otto` / `Armada` / `opencode-pilot` / `entangle` / `pocketpilot`：手机控制参考。

### 6.5 无头 QQ

- NapCat：无头 QQ 协议端。
- AstrBot / NoneBot2 / ncatbot：机器人框架。
- `qqcat`：支持 MCP Server 接入。
- `dsh-channel-qq`：QQ 深度接入 DSH 的参考。

### 6.6 MCP 文档与 Word

- `dsh-mcp-oauth-client`：图形化管理 MCP，Streamable HTTP / stdio。
- `dsh-plugin-kit` MCP 卡片：保存即热加载。
- `dsh-workspace-mcp`：项目级 MCP 配置，随项目隔离。
- `dsh-gitea-search`：SQLite FTS5 + Jieba，代码/文档全文检索。
- `deepddw`：知识库 + 文档检索 MCP。
- `dsh-office-toolkit`：纯 JS 读写 docx/xlsx/csv，零 Office 依赖。
- `dsh-wordcraft`：侧边栏真实 Word 实时编辑。
- `@eqman00003/dsh-office-com`：Windows COM 驱动真实 Office，支持 VBA/宏/公式。

---

## 7. 手机端设计要点

### 7.1 第一层：控制中枢

- 设备配对与访问控制。
- 跨机器会话列表。
- 会话切入与继续。
- 远程审批与提问接管。
- 状态可见性：进度、工具结果、长任务通知。
- 同一账户下共享云端对话记录。

### 7.2 第二层：系统接口

按能力层级统一控制器：

```text
ROOT > Shizuku > Accessibility
```

- Accessibility：零门槛保底。
- Shizuku：非 root 用户通过 ADB 授权获得 shell 级权限。
- ROOT：自动检测，最高优先级。
- 对外暴露统一工具：`tap`、`input`、`open_app`、`screenshot` 等。

### 7.3 与云端关系

- 手机 App 是 Docker 云端的直接客户端。
- 对话记录以云端为唯一真相源。
- 手机不需要知道本地 OpenCode 的存在。
- 系统自动化工具是手机本地执行器，由云端下发的指令驱动。

---

## 8. 推荐落地顺序

1. **冻结产物落地**：`infra/vendor/dsh/` + sha256 + 依赖快照，镜像从 tarball 安装。
2. **DSH Headless 记忆闭环**：memory 插件（ingest / 检索 / boot 注入 / 纠正 / 导出）与 reflect 插件（异步反思、经验生产）。
3. **连动服务总线**：`ctx.astronexus.*` 服务与事件，三个插件共享。
4. **orchestrate 插件**：任务状态 + DSH subagent / ACP 委派。
5. **Web 面板**：记忆浏览、经验卡片、任务看板（client 槽位）。
6. **手机 App v1**：同一账户、会话列表、消息流、审批接管。
7. **无头 QQ 渠道**：NapCat + 框架 + MCP 接入。
8. **MCP 能力层**：文档搜索、Word 处理按需挂载。
9. **历史会话回填 + 对话树归档**，供反思消费。

---

## 9. 风险与边界

| 风险 | 应对 |
|---|---|
| DSH 插件 API 变更（preview 破坏性升级） | 版本冻结 + vendor tarball；内核逻辑留在 DSH-free 的 `domain`；升级按 [15](15-DSH依赖策略.md) §4 checklist |
| 插件重复建设 | 记忆与编排只做一份，放在 DSH 插件里；本地 Agent 只被委派 |
| 反思阻塞对话 | 反思异步 Worker，独立队列和限流 |
| 实时同步与记忆整理冲突 | 实时对话走会话服务/SSE；记忆整理异步消费 |
| 手机端权限复杂 | 先控制中枢，后按能力层级叠加系统接口 |
| MCP 工具过多干扰编排 | 项目级 MCP 隔离，按需挂载 |
| 多框架会话结构差异 | 移出范围；会话唯一来源是 DSH 原生事件（ADR 0005） |
| 编排与反思抢 LLM 预算 | 分开部署、分开限流、可降级模型 |

---

## 10. 一句话总结

**Docker 是云端唯一真相源、记忆工厂和编排中枢；冻结版 DSH 在 Docker 内负责记忆整理与云端编排，memory / reflect / orchestrate 三个插件同进程、共享 `ctx` 与一个 SQLite，靠服务与事件连动；OpenCode 等本地 Agent 只作为 ACP 委派目标；手机 App、无头 QQ 等只是云端的控制/对话客户端。**
