# AstroNexus 文档

> **2026-12-20 0.1.0 准备（P0 已合并到 main，未发布）**：仓库 DSH 冻结基线已升级到 `0.3.0-rc.4`，cloud/client 发布元数据准备为 `0.1.0` stable 但尚未打 tag/发布；已发布最新仍是 `0.1.0-beta.1`。P0 分支已全部合并，合并后 `pnpm run check` 为 487 / 485 / 0 / 2；真实环境验收见 [release/0.1.0-acceptance.md](../release/0.1.0-acceptance.md)，当前基线与验证边界见 [docs/15 §十](15-DSH依赖策略.md)。下方各自带日期的状态块保留为历史。

**接手先读：[00 · 交接说明](00-交接-HANDOFF.md)、[34 · 架构定稿与待办](34-云主交互架构与待办.md)、[35 · 完整实施计划](35-完整实施计划.md)**

AstroNexus · 云端记忆与多 Agent 编排

> 从 Vesperine 拆出的助手项目。
>
> **2026-12-19 10:55 更新**：Windows 便携 workflow 已按用户决定撤销；当前 active workflows 仅 core tests 与 cloud image；本次 docs 与 workflow 删除一同提交推送；Windows/client 暂停。下方 10:45 段为移除前记录。

AstroNexus 是一个**绑定 DSH 的云端记忆与多 Agent 编排系统**：云端 DSH 是唯一交互入口和会话 / 记忆权威；设备只作为出站的能力端。

- 当前架构定稿与待办：[34-云主交互架构与待办](34-云主交互架构与待办.md)
- 最新用户决策与完整实施顺序：[35-完整实施计划](35-完整实施计划.md)
- 代码地图、接手说明与已知坑：[00-交接说明](00-交接-HANDOFF.md)
- 依赖与耦合边界：[15-DSH依赖策略](15-DSH依赖策略.md)、[ADR 0005](adr/0005-freeze-dsh-and-couple.md)
- 已归档的路线：[docs/archive/README.md](archive/README.md)
- 来源仓库：https://github.com/Stellinora/Vesperine
- 兄弟项目：生命项目（Vesperine 的 `docs/life/`）
- 本仓库文档为助手项目私有副本；共享文档修改时需与 Vesperine 同步。

---

## 核心架构

- **Docker 是云端唯一真相源和记忆工厂**：会话、记忆整理、知识 / 经验生产和编排都在云端完成。
- **DSH 是 Docker 内的云端交互与编排层**：对话入口、决策、记忆检索和 Agent 调度。仓库云端基线已迁到 `0.3.0-rc.2`（Node `^24.22.3 || >=26.13.1`），镜像已重建并包含 worker profile；**旧生产线上尚未升级，仍是 `0.2.1-rc.2`；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产 `astronexus-cloud` 与旧卷/旧配置/NPM 未动，无 cutover）**。2026-12-19 10:45：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；含 C1/C2/C8、D1、B3、B6/B7、H1/H2/M1/M2/M3、C6/C7/D2、C1 UI、D3–D6、docs 与 Windows workflow），推送时工作树干净（本轮 docs 同步改动未提交）（C6/C7 隔离本地真实演练通过，限定环境；假 SSE 模型、同机隔离 runner；C7 stock 停止通道与记忆简报噪声待决策，见 docs/35）；D1b/D1c/D1d 已实现并有测试/真实 E2E，D1e 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消只由设备侧 `permission_cancel` 发起；边界见 docs/35 D1e/F2 与 docs/37）；D1e 完成；D1f 仅扩展点，D1 整体仍未完全收口；当前全量 373 tests: 371 pass / 0 fail / 2 skipped（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节）；B6/B7 仓库侧与隔离本地验证已完成但正式 GHCR 镜像未产出、私有目标主机未验、B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实部署/真实模型任务/QR owner 登录仍未做；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验，证据与边界见 docs/00 23:55 节）；D3–D6 工程侧验证完成（已随 `84017e7` 提交/推送；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验，见 docs/35 §5）；B3 `session-ops`/唯一会话源已做（代码已随 `84017e7` 提交/推送；H2 真实 owner HTTP list/export 已验证（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），包含新包的镜像、真实卷 export/archive 未验）；当前 HEAD=origin/main=`8b4e522`；`84017e7`→`8b4e522` 已推送，推送时工作树干净（本轮 docs 同步改动未提交）。Actions：core tests run `50429752817` 成功（`84017e7` 的 `50429345751` 也成功）；cloud image workflow_dispatch run `50429344953` 成功但仅 build、未推 GHCR；windows portable 首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后重跑 `50429772045` 成功（HEAD `8b4e522`），产物为 Actions artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes），unsigned，无 GitHub Release。仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub `windows-release` required reviewers、`v*` tag ruleset、main protection、cloud-image `v*` tag 双触发策略仍未确认配置。0.3 的验收与迁移边界见 [docs/32](32-0.3会话能力与升级验证.md)，冻结与回滚边界见 [docs/15](15-DSH依赖策略.md) §九。
- **2026-12-19 发布前审查 / post-push**：当前全量 373 tests / 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip（相对 370 新增 3：M1/M2 deployment-baseline；`deployment-baseline.test.ts` 现 9 tests、`bash -n` 通过）；H2 B3 真实 owner HTTP list/export 已验证（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略；M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固；H1/H2/M1/M2/M3 与 B3 真实契约修复已随 `84017e7`/`8b4e522` 提交/推送；M3 Windows workflow 首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后重跑 run `50429772045` 成功（HEAD `8b4e522`），产物仅 Actions artifact、unsigned、无 GitHub Release；GitHub 侧 required reviewers/ruleset/main 保护与 cloud-image `v*` tag 双触发策略仍未确认配置，不能写成已生效；发布前只读审查未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；M4 C7 停止通道与 L1–L7/B6 token URL 残余见 [docs/37](37-D1安全审计记录.md)；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；代码/测试/workflow 已提交/推送（HEAD `8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）。
- **记忆与编排是 DSH 插件**：memory / reflect / orchestrate 同进程、共享 ctx 与一个 SQLite，靠服务与事件连动。
- **设备只做能力端**：PC / 手机 / 服务器上的 runner 或设备服务主动向云端拨出，注册目录与能力；设备不写长期记忆、不面向用户、不持有主会话。云端不主动连接设备。
- **用户客户端只连云端**：Web、手机和桌面壳都是同一云端会话的客户端。个人 PC 的桌面安装包可以附带可选的本地能力桥，和 UI 同目录但独立进程、独立身份；服务器和无头设备另发只含设备端的包。
- 出站 ACP、本地 agent 主入口、聊天壳和本地会话同步已归档，见 [docs/archive](archive/README.md)。

---

## 文档

### 当前入口与待办

- [34-云主交互架构与待办](34-云主交互架构与待办.md)
- [35-完整实施计划](35-完整实施计划.md)
- [00-交接说明](00-交接-HANDOFF.md)
- [32-0.3 会话能力与升级验证](32-0.3会话能力与升级验证.md)
- [33-认证分层](33-认证分层.md)
- [27-端云通信实施方案](27-端云通信实施方案.md)（旧设备请求层；已按 docs/35 C4 删除，只作历史）
- [30-会话与权限模型](30-会话与权限模型.md)（入口与旧同步已归档；授予语义按 docs/35 D1 改为设备侧 agent 申请额外权限；当前通道见 docs/36）
- [36-设备侧权限申请通道设计](36-设备侧权限申请通道设计.md)（D1a 设计定稿；D1b/D1c/D1d 已实现并有测试/真实 E2E，D1e 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器遗留项（当前边界 Web 无 owner/取消入口、owner 无取消 pending API；证据为隔离本地证据（不提交）；详见 docs/35 D1e/F2 与 docs/37）；D1e 完成；D1f 仅扩展点，D1 整体未完全收口）
- [37-D1 安全审计记录](37-D1安全审计记录.md)（2026-12-18；云侧独立只读审计，已修高/中/低危项与残余风险）
- [38-仓库结构](38-仓库结构.md)（2026-12-19 顶层目录迁移：目标树、旧→新映射与迁移后验证；仓库根 `pnpm run check` = 377 tests / 375 pass / 0 fail / 2 skipped）
- [23-各端安装](23-各端安装.md)
- [39-Client-Agent 插件](39-Client-Agent插件.md)（DSH 客户端插件：安装/依赖、配置与配对、协议、测试与验证记录；用户入口见 [plugin-client/client-agent/README.md](../plugin-client/client-agent/README.md)）
- [infra/docker/README.md](../infra/docker/README.md)（B6/B7 部署/运维/备份恢复基线，含 B3 会话运维 API 与 C1 设备管理 UI 入口；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），正式镜像尚无产物、旧生产未动无 cutover）
- [release/README.md](../release/README.md)（产品发行线：cloud/client 独立版本与标签，GitHub Release 版本化部署包与 client 插件 tarball；仓库目标版本已准备为 `0.1.0`，尚未发布，最新已发布为 `cloud-v0.1.0-beta.1` / `client-v0.1.0-beta.1`）

### 设计依据与背景

以下文档保留设计理由与当时的取舍；与 [34](34-云主交互架构与待办.md)、[35](35-完整实施计划.md) 冲突时以后者为准（最新用户决策以 35 为准）。部分文件里的路径、包名和命令是当时版本。

- [00-定位与核心命题](00-定位与核心命题.md)
- [14-云端记忆与多Agent编排](14-云端记忆与多Agent编排.md)
- [15-DSH依赖策略](15-DSH依赖策略.md)
- [16-Web界面](16-Web界面.md)
- [17-品牌与标识符](17-品牌与标识符.md)
- [18-记忆最小闭环](18-记忆最小闭环.md)
- [19-经验层](19-经验层.md)
- [20-执行器与任务编排框架](20-执行器与任务编排框架.md)
- [22-两机联调](22-两机联调.md)
- [24-插件拆分](24-插件拆分.md)
- [25-工作区落地](25-工作区落地.md)
- [26-端云通信](26-端云通信.md)
- [28-端云通信体检](28-端云通信体检.md)
- [术语表](术语表.md)
- [架构决策记录（ADR）](adr/README.md)

### 历史与归档

- [归档说明](archive/README.md)：已取代的路线（本地聊天壳、旧 B 模式选型等）
- [02-记忆架构](02-记忆架构.md)
- [05-Episode与经验](05-Episode与经验.md)
- [07-安全模型](07-安全模型.md)
- [09-人与人的通信](09-人与人的通信.md)
- [10-开源参考与借鉴](10-开源参考与借鉴.md)
- [11-未决问题与待办](11-未决问题与待办.md)
- [12-执行体与租约](12-执行体与租约.md)
- [13-双项目拆分](13-双项目拆分.md)

---

## 跨项目

- [Vesperine 生命项目](https://github.com/Stellinora/Vesperine/blob/main/docs/life/README.md)
