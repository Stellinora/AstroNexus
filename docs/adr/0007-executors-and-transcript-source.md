# ADR 0007 · 执行器形态与转录来源的调整

- 状态：已采纳（2026-12）
- 修订：[00 §1](../00-定位与核心命题.md) 的「共享一个 SQLite 连接」、[14 §2 / §5.3](../14-云端记忆与多Agent编排.md) 的「委派目标 = OpenCode」与「不自研委派协议」
- 结案：触发 [ADR 0005](0005-freeze-dsh-and-couple.md) 的重审条件 2（「需要接入第二种会话来源」），结论是不改变冻结策略
- 修订（2026-12）：**只保留反向连接**。电脑与手机一样出站拨号；`executor-acp`（ssh + ACP）不再默认挂载，代码保留给低延迟局域网场景。B 模式（云端持有工具循环）搁置，旧选型见 [21](../archive/21-B模式远端工具通道选型.md)；2026-12-16 晚的架构定稿见 [docs/34](../34-云主交互架构与待办.md)、最新决策与顺序见 [docs/35](../35-完整实施计划.md)
- 修订（2026-12-12）：**出站 ACP 与设备侧常驻 ACP 宿主已删除**。没有任何功能依赖"云端主动连进设备"，
  所以连接只剩两条：人 → 云端、设备 → 云端。随之删除：`plugin-cloud/gateway/acp/`、`domain/executor/acp.ts`、
  runner 的 `ASTRO_MODE=acp`、`profile-worker-acp`、`core/ops/providers/opencode-go-acp.yml`。
  **对决策 3 的影响**：远程转录不再有"ACP 帧"这个来源，只能来自设备主动上报的
  `event` 帧与 `report` 摘要；要更细的转录，就得让设备自己写进 `event`。
   > **状态更正（2026-12-16 交接核对）**：决定已生效（不再部署/挂载），但代码清理当时未完成——
   > `core/packages/domain/executor/acp.ts`、`runner.mjs` 的 `ASTRO_MODE=acp` 分支与测试仍在仓库，
   > `profile-worker-acp` 和云端出站入口已不在。按 [docs/35](../35-完整实施计划.md) A3 清理；不要把 `acp` 当受支持模式，见 [docs/00](../00-交接-HANDOFF.md) §六。
   >
   > **2026-12-17 更新**：A3 已清理 `core/packages/domain/executor/acp.ts`、runner 的 `ASTRO_MODE=acp` 分支及对应测试；C4 又删除了 `capability`/`request` 旧模式，当前 runner 只有 `dsh` 模式，ACP 遗留不再存在。以上“仍在仓库”的交接核对应视为 2026-12-16 的历史记录。

- 修订（2026-12-16 晚，用户拍板，[docs/35](../35-完整实施计划.md) §0）：**云端只调用云端自带工具；设备工具只在设备侧 agent 内调用，跨机工作由云端把整件事委派给设备侧 agent；云端不再直调 `device_probe/list/read/exec`**。人的登录先用 DSH 自带 owner 登录（0.3 登录链接 / QR 配对），启动令牌只做初始引导 / 调试，OIDC 后置。本文的 ACP、出站传输、云端直调设备工具与 B 模式 / `RemoteToolChannel` 设计均属历史；当前架构见 [docs/34](../34-云主交互架构与待办.md)、[docs/35](../35-完整实施计划.md)。**2026-12-17 补注**：C4 已完成（communicator、`RequestBroker`/旧请求层、旧 request 任务类型和 runner 旧模式已删除）；C2 仅本机双设备 Docker 模拟验证。**2026-12-18 补注**：镜像已重建并包含 worker profile；本机 `3080` 已切 D1 镜像，两台模拟设备已用新镜像注册；D1b/D1c/D1d 已实现并有测试/真实 E2E，D1f 仅扩展点，D1 整体仍未完全收口；安全审计见 [docs/37](../37-D1安全审计记录.md)。**2026-12-18 晚补注**：已推送 `13267cd`（含 C1/C2/C8 与 D1 云/设备侧、根 CI 工作流）；C6/C7/D2 已实现但代码未提交；D2 后旧 `agent_*` 已从云端工具移除（`orchestrate` 留空兼容壳），跨机只保留 `device_delegate`；D1e 已补真实 Windows Chrome 验收（single/permanent/paragraph/拒绝/仅历史面板，并发/过期/取消未验）；当前全量 373 tests: 371 pass / 0 fail / 2 skipped（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节；359 时相对 353 新增 6 见 23:55 节）。B3 session-ops/唯一会话源已做（代码未提交；H2 真实 owner HTTP list/export 已验证（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），包含新包的镜像、真实卷 export/archive 未验）；B6/B7 仓库侧与隔离本地验证已完成；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产未动、无 cutover；examplePc 未验）、正式 GHCR 镜像未产出、B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实模型任务/QR owner 登录仍未做；C1 设备管理 UI 已实现、隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；D3–D6 工程侧验证完成（未提交；D3 删除/导出/作用域残余与产品决策、D4 清单未接线、D6 原生调度真实运行未验，见 docs/35 §5）；C6/C7 隔离本地真实演练通过（限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker；假 SSE 模型、无真实 provider key/真实 LLM；同机隔离；C7 stock 停止通道与记忆简报噪声待决策）。当前工作树 C6/C7/D2、配对默认修复、B6/B7、B3、C1 设备管理 UI、D3–D6 代码/测试、gateway capabilities race 修复、发布前安全修复（H1/H2/M1/M2/M3）等均未提交。C1/C8 真实部署验收、C1 设备管理 UI 的真机/生产/非 owner 浏览器验证（本地隔离 headless Chrome 验收已通过）、C2 真实 Windows/systemd、C3 官方打包、C5 等仍未完成。 **2026-12-19 补注**：D1e 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消只由设备侧 `permission_cancel` 发起；边界见 docs/35 D1e/F2 与 docs/37）；D1e 勾选完成，D1 整体仍未完全收口；D1e 补验时测试计数为 370/368/0/2、真实 DSH seam 370/369/1。 **2026-12-19 05:45 补注（push 前；保留历史）**：发布前安全审查 H1/H2/M1/M2/M3 修复/加固（GitHub 侧保护/审批未配置、未 tracked/未运行，不能写成已生效；M4/L1–L7 残余见 docs/37）；当前全量 373 tests: 371 pass / 0 fail / 2 skipped，真实 DSH seam 373/372 pass / 1 skip；`deployment-baseline.test.ts` 现 9 tests（M1/M2 新增 3）；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；正式 GHCR 无产物；代码/测试/workflow 未提交。 **2026-12-19 10:45 post-push**：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）；当前 373 tests: 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip；H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已提交；Actions core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功，cloud image dispatch `50429344953` 成功但 build-only、未推 GHCR，windows portable 首次 dispatch `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe）、`8b4e522` 修复后 `50429772045` 成功（产物仅 unsigned Actions artifact，无 GitHub Release）；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 保护/审批与 cloud-image 策略未确认配置。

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
6. **执行器有专属 profile**：`plugin-client/profile-worker/`——不装本 bundle、不声明 AstroNexus 人格、禁用委派与提问工具。执行器不是「另一个 AstroNexus」。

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
