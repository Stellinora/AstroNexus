# ADR 0007 · 执行器形态与转录来源的调整

- 状态：已采纳（2026-12）
- 修订：[00 §1](../00-定位与核心命题.md) 的「共享一个 SQLite 连接」、[14 §2 / §5.3](../14-云端记忆与多Agent编排.md) 的「委派目标 = OpenCode」与「不自研委派协议」
- 结案：触发 [ADR 0005](0005-freeze-dsh-and-couple.md) 的重审条件 2（「需要接入第二种会话来源」），结论是不改变冻结策略
- 修订（2026-12）：**只保留反向连接**。电脑与手机一样出站拨号；`executor-acp`（ssh + ACP）不再默认挂载，代码保留给低延迟局域网场景。B 模式（云端持有工具循环）搁置，选型见 [21](../21-B模式远端工具通道选型.md)
- 修订（2026-12-12）：**出站 ACP 与设备侧常驻 ACP 宿主已删除**。没有任何功能依赖"云端主动连进设备"，
  所以连接只剩两条：人 → 云端、设备 → 云端。随之删除：`packages/gateway/acp/`、`domain/executor/acp.ts`、
  runner 的 `ASTRO_MODE=acp`、`profile-worker-acp`、`ops/providers/opencode-go-acp.yml`。
  **对决策 3 的影响**：远程转录不再有"ACP 帧"这个来源，只能来自设备主动上报的
  `event` 帧与 `report` 摘要；要更细的转录，就得让设备自己写进 `event`。

## 背景

原定设计把**本地 Agent（OpenCode / Claude Code）**当作唯一的委派目标，会话来源只有 DSH 原生事件。
实现过程中撞到三个事实：

1. **冻结版 DSH 只发 ACP server，不发 client**。`dsh --profile acp` 是「被驱动」，没有可供插件调用的 ACP 客户端包（`@agentclientprotocol/sdk` 也不在 bundle 的解析路径上）。要委派，客户端得自己写。
2. **`ctx.subagents` 只有进程内 provider**（`spawn` / `fork`）。接缝为 external provider 留了 `start()`，但冻结版没有实现，等于要自己写 provider，且仍解决不了「目标机器没有 DSH」的情况。
3. **手机不可能跑 DSH**（无 Android 运行时，`node-pty` / `koffi` 无 Android 预编译产物）。而手机确实需要被执行（通知、Intent、截图、无障碍）。

## 决策

1. **执行器不再是「某个 ACP Agent」，而是两类节点**：能跑 `dsh --profile acp` 的机器（`kind=dsh`），和跑能力受限 runner 的设备（`kind=device`）。OpenCode 仍可接入——只要它实现 ACP agent 接口，`command` 配上去即可。
2. **自研最小任务协议**：`hello / pull / heartbeat / report / event`，加租约与状态机，落插件自己的 SQLite 表（14 §5.3 的四种接口语义不变：`delegate / status / output / kill`）。理由见背景 1、2、3。
3. **转录来源扩为两种**：云端会话仍来自 `session/event`；**远程执行的转录来自 ACP 协议帧**（`session/update`），合成 episode 后进入既有反思流水线。
   这**不是**跨 harness 归一化：不定义统一 schema，只为远端这次执行留一份素材。
4. **同进程插件 3 → 6**：memory / reflect / orchestrate + 两个传输（`executor-acp` 出站、`executor-gateway` 入站）+ theme。仍是同一进程、同一 `ctx` 服务总线、同一个 SQLite **库**；「一个连接」不成立（7 条连接，WAL，写事务 `BEGIN IMMEDIATE`）。
5. **不变量不变**：云端是唯一对话入口与记忆真相源；执行器不写记忆、不接受人类对话；反思仍在云端异步完成。
6. **执行器有专属 profile**：`services/dsh/profile-worker/`——不装本 bundle、不声明 AstroNexus 人格、禁用委派与提问工具。执行器不是「另一个 AstroNexus」。

## 放弃的方案

- **只接 OpenCode，等上游给 ACP client**：等于把「能不能编排」押在上游节奏上，与冻结策略矛盾。
- **让远端跑完整 bundle（记忆分片）**：两份真相、双写冲突，直接违反 ADR 0002 / 0005。
- **反向隧道（frp / ngrok）让云端连手机**：引入第二条入站面，破坏「设备只出站」的边界。
- **把传输塞进 orchestrate 一个插件**：`inject` 不同（gateway 要 `webServer`，headless 没有），拆开才能让两个 profile 各自组合。

## 后果

- 多维护一套协议与两个传输；兑换来的是「任意机器可作执行器」，且执行器不随 DSH 升级而变。
- 远程转录走 ACP 而非事件日志：远端会话在它自己的 `$DSH_HOME/sessions/` 里，云端只有副本，**不能**用它做续聊（续聊要 ACP `resumeSession` 且 cwd 一致）。
- 执行器的模型凭据、ssh key、device token 是三套独立凭据，运维面比原设计宽。

## 重审条件

- 上游发布 ACP subagent provider（或 external provider），自研协议可以退休；
- 需要多租户或横向扩展，单进程 DSH 不再成立；
- 设备侧出现官方运行时（那时 `kind=device` 可退化为 `kind=dsh`）。
