# 00 · 交接说明（给接手的 AI / 开发者）

> **2026-12-20 0.1.0 正式版准备（本分支，尚未合并/发布）**：仓库两条发行线发布元数据已准备为 `0.1.0`（`channel: stable`、`prerelease: false`、`cloud-v0.1.0` / `client-v0.1.0`），但**未打 tag、未创建 Release、未部署**；已发布最新仍是 `0.1.0-beta.1`。DSH 冻结基线已从 `0.3.0-rc.2` 升到 `0.3.0-rc.4`（rc.4 会拒绝加载精确 `engines.dsh` 不匹配的 bundle；升级原因/产物/验证见 [docs/15 §十](15-DSH依赖策略.md)）；用户计划中的所有 P0 能力分支合并且验收通过后才能进入正式 tag 流程。隔离验证与待真实验收清单见 [release/0.1.0-acceptance.md](../release/0.1.0-acceptance.md)。下方 2026-12-20 发布状态块保留为当前已发布版本的记录。
>
> **2026-12-20 最新状态**：官方 cloud `0.1.0-beta.1` 已在一台仅 Tailscale 可达的私有主机上部署（官方固定镜像、复用既有 DSH 数据卷、仅 Tailscale 端口；旧公网生产未 cutover，旧 intranet 容器已停服、数据卷保留）。仓库全量检查 **436 tests / 434 pass / 0 fail / 2 skipped**。后续 GitHub Release 资产收敛为：cloud 只发布部署包、manifest、`cloud-deploy` 脚本；client-agent 只发布插件 tarball、manifest；release notes 仍保留在 Release 正文；已发布的 `0.1.0-beta.1` 旧资产未改。下方 2026-12-19 状态块保留为历史记录。主机、IP、owner 登录链接与部署凭据不写入本仓库。

> **2026-12-19 晚最新状态**：`cloud-v0.1.0-beta.1` 与 `client-v0.1.0-beta.1` 两个 prerelease 已发布；GHCR 镜像 `ghcr.io/stellinora/astronexus-dsh:cloud-v0.1.0-beta.1` 已推，未部署任何生产主机。工作流已重排为 **3×3**：`check/build/release` × `cloud/client-agent/client-ui`（9 个文件；client-ui 的三条是明确占位）。cloud 与 client-agent 的 build/release 已拆开，release 通过 `workflow_run` 消费 build 产物；旧 `core-tests` / `cloud-image` / `client-release` 已移除。新拆分 workflow 是在已发布 tag 之后落地的，尚未由新 tag 触发；Actions 结果以最新 main 的 check run 为准。仓库根本地全量检查 **436 tests / 434 pass / 0 fail / 2 skipped**；client-agent 包内测试 42 pass。未完成：真实浏览器 Configure 页、真实云端/真实模型 E2E、Windows 宿主安装、两项 opt-in 集成重跑、候选镜像隔离 staging 验收，以及部署。旧状态块中的 workflow、未发布结论与测试计数为历史记录。详见 [README](../README.md) 与 [release/README](../release/README.md)。

> 更新：2026-12-19 10:55。代码基线：`main` 在 `8b4e522` 之后由本次提交撤销 Windows 便携 workflow 并同步文档（`84017e7` feat(core): finish cloud control plane and release hardening → `8b4e522` ci(windows): forward Release switch as bare flag；含 C1/C2/C8、D1、B3、B6/B7、H1/H2/M1/M2、C6/C7/D2、C1 UI、D3–D6 与 docs；当时根 workflows 为 `core-tests`、`cloud-image`、`windows-portable`，其中 Windows workflow 随后于本次提交撤销）；推送时工作树曾干净，本次文档同步与 workflow 删除一同提交，最新提交以 git log 为准。当前 active workflows 仅 `core-tests` 与 `cloud-image`；`v*` tag 之后只触发 cloud-image，Windows workflow/Release 暂停。旧生产未部署、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover。
> **先读本文**，再按 §八的文档地图挑着读。前一份 12-11 交接里的「两个仓库」「决策 A/B」「请求层待做」等内容已过时，本文覆盖它。
>
> **2026-12-16 晚 · 架构定稿更新**：用户已确定「云端是唯一交互入口，设备只做能力端」。本文中关于本地 agent 入口、聊天壳、本地会话同步 / 跨机续聊的旧描述仅作历史；当前架构见 [docs/34](34-云主交互架构与待办.md)，最新用户决策与实施顺序以 [docs/35](35-完整实施计划.md) 为准（DSH 0.3 目标基线；云端只调云端工具、设备工具只在设备侧 agent 内调用、跨机整件事委派；先 Web、单租户；人先用 DSH owner 登录、OIDC 后置；四种授予改为设备侧 agent 申请额外权限）。**2026-12-17：仓库基线已迁到 `0.3.0-rc.2`，0.3 镜像已在本机构建并做容器冒烟；当时生产线上仍为 `0.2.1-rc.2`、尚未部署（后续内网 beta 预部署见下；旧生产未动、无 cutover）。C4 已完成（旧直调请求层/communicator 已删除）；C2 仅本机双设备 Docker 模拟已验证；截至该日 D1 只有云侧部分实现。2026-12-18：镜像已重建并包含 worker profile；本机 `3080` 已切 D1 镜像，两台模拟设备已用新镜像注册；D1b/D1c/D1d 已实现并有测试与真实 E2E，D1e 当时未真浏览器验收、D1f 仅扩展点，D1 整体仍未完全收口；当时全量 228 tests: 227 pass / 0 fail / 1 skipped（opt-in 集成测试单跑 pass 1）。2026-12-18 晚：已推送 `13267cd`；C6/C7/D2 代码已完成但未提交；默认全量当时 **329 tests: 327 pass / 0 fail / 2 skipped**（B6/B7 前）；D1 已补真实 Windows Chrome 浏览器验收（并发/过期/取消等 caveat 见下）。**
>
> **2026-12-18 22:00 较早同步（保留历史；当时 338）**：最后一次推送仍是 `13267cd`；当前工作树相对该提交的 C6/C7/D2、配对默认修复、B6/B7、docs 与 Windows 打包/workflow 全部未提交/未推送。默认测试（Node 24.22.3，`pnpm run check`）= **338 tests: 336 pass / 0 fail / 2 skipped**（B6/B7 的 `deployment-baseline.test.ts` 现 9 tests（M1/M2 新增 3））；两个 skip 是 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI` 开启后全量 338/337 pass/1 skip，单独 pass 1；device-approval 此前用本地 beta 镜像单跑 pass 1）。**B6/B7 仓库侧已完成**：新增 `infra/docker/{compose.prod.yml,.env.example,dsh.env.example,cordis.patch.example.yml,README.md,backup.sh,restore.sh}` 与 `infra/tests/deployment-baseline.test.ts`；隔离本地验证通过（显式 `ASTRO_IMAGE` 才能起、从零 up=healthy、C1 默认配对 kind=dsh 且一次性、备份/恢复边界与 SQLite integrity、C8 route/render、`--dump-config`）。内网 beta 预部署随后已运行（本地 beta 镜像，不含 B3 与 C1 UI 新代码；旧生产未动、无 cutover；真实设备未验）、正式 GHCR 镜像未产出、真实 owner QR 登录/回滚未演练；`core/ops` 本地 B6/B7 修复被 gitignore、无法普通提交，目标主机旧脚本仍需另处理。**B6 残余**：DSH 0.3 启动日志会打印带 token 的 owner 登录引导 URL（上游行为，B4 暂缓相关），“生产日志无凭据”尚未字面闭合，待用户决定。**配对默认修复**：owner API/CLI/store 默认配对 kind 改 `dsh`，显式 device 与 re-pair 继承保留；旧未用 device-kind 码升级后会失败等过期（该默认问题在 C1 staging 中真实复现后已修，证据 `/tmp/astro-pair-kind-check.log`）；Windows beta 不需重打包，云端镜像需重建。**C1/C8 隔离 staging**：本地 beta 镜像验证镜像内 headless/web/worker `--dump-config`（无 `agent_*`，原生 `subagent`/`device_delegate` 存在），隔离 3081 云（独立网络/卷，未动 3080/生产）通过 C1 显式 kind=dsh 的 pair/enroll/hello、health、一次性码、state 持久化、revoke，以及 C8 两设备 routes/render/应用配置/重启后 dump、revoke 后重新 render；临时环境已清理；证据 `/tmp/astronexus-accept-20261218/evidence/`、配对修复 `/tmp/astro-pair-kind-check.log`。未做真实模型任务、QR owner 登录、C1 设备管理 UI；D1/D2 仍未勾完成。
>
> **2026-12-18 23:15 较早同步（保留历史；当时 353）**：最后一次推送仍是 `13267cd`；当前工作树相对该提交的 **C6/C7/D2、配对默认修复、B6/B7、B3（session-ops）、docs 与 Windows 打包/workflow 全部未提交/未推送**。默认测试（Node 24.22.3，`pnpm run check`）= **353 tests: 351 pass / 0 fail / 2 skipped**（相对 338 新增 15：session-ops 9、唯一权威/DB schema 4、reflect 事件链 1、B6/B7 备份边界 1）；两个 skip 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI` 开启后全量 **353/352 pass / 1 skip**，单独 seam pass 1）。**B3（未提交）**：新增 `plugin-cloud/session-ops` owner-only `/_astronexus/sessions`（list/export/archive/unarchive/delete/audit，无模型工具；`post /delete` fail-closed 409 `SESSION_DELETE_UNSUPPORTED`；archive/unarchive 走原生 `workspaceRegistry` 并拒绝活跃会话；export JSON `astronexus-session-export-v1` + SHA-256；审计在 `memory.db` 的 append-only `session_ops_audit`；`inject=[]`）；云端唯一会话源确认为 DSH 0.3 原生 `$DSH_HOME/sessions`（JSONL `.jsonl.zstd` / 可切 SQLite segments），生产代码无旧 `session_head`/`session_turn`/`SqliteSessionStore`/`/_astronexus/sync` 消费者（静态测试 + 真实 DB 测试）；`session/event → episode → reflect` 跨插件链路测试通过；真实隔离 DSH 0.3 headless 验证（临时 DSH_HOME + 假模型，无 UI，已清理）生成 session、episode=1、memory_event=1、reflect 尝试调用；Dockerfile/bundle/entrypoint 已接入新包与 profile 校验。**B3 待决定/未验**：真实删除等 DSH 原生 delete seam 或运维特殊流程（当前 409 拒绝）、archive 是否提供 stopActivity、归档/审计留存期限、生产旧会话表是否在备份后清理、是否加独立 CLI；生产卷旧数据尚未迁移/删除；未做真实 owner 登录后的 HTTP 冒烟；未重建包含新包的 Docker 镜像（当前内网 beta 实例仍为 B3/C1 UI 与 D3–D6 之前镜像）、未在真实卷运行 export/archive、未做真实 Web 归档。**内网 beta 预部署已运行**（新容器、独立网络、新卷、仅 Tailnet 端口 3080；旧生产 `astronexus-cloud` 与旧卷/旧配置/NPM 未动，无 cutover；使用本地 beta 镜像；**不含 B3 与 C1 UI 新代码**）；旧生产线上仍是 DSH `0.2.1-rc.2`；**正式 GHCR 镜像尚未产出、真实设备未验、无公网/cutover**。D1/D2 仍未勾完成。
>
> **2026-12-18 23:55 较早同步（保留历史；当时 359）**：最后一次推送仍是 `13267cd`；当前工作树相对该提交的 **C6/C7/D2、配对默认修复、B6/B7、B3（session-ops）、C1 设备管理 UI、docs 与 Windows 打包/workflow 全部未提交/未推送**。默认测试（Node 24.22.3，`pnpm run check`）= **359 tests: 357 pass / 0 fail / 2 skipped**（相对 353 新增 6：C1 UI 客户端 5、owner list 合约 1；353 时相对 338 的 15 项见 23:15 条）；两个 skip 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI` 开启后全量 **359/358 pass / 1 skip**，单独 seam pass 1）。**C1 设备管理 UI（未提交）**：通过现有 `@astronexus/dsh-bundle` `client.js` 注册 DSH 0.3.0-rc.2 正式 `settings.section`（id `astronexus-devices`，order 30，label「设备管理」），入口 Web Settings →「设备管理」；复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具，不改 C1 store/revoke/rotate 语义；不展示 token 明文/hash/provider key。已知限制：客户端不暴露 owner 角色，导航项静态可见；服务端强制 owner、非 owner 403。**真实 Web 验收已通过**（隔离本地 staging + Windows 专用 headless Chrome 经 CDP；镜像 `astronexus/dsh:beta-c1ui-20261218`，含 B3+C1 UI；证据 `/tmp/astro-c1-ui-browser/20261218-232851/`；边界：真实 owner cookie，非 owner 浏览器/真机/生产入口未验，未跑真实模型/设备任务；当前内网 beta 仍为 C1 UI 与 B3 之前的镜像，未更新、无 cutover；C1 UI 代码未提交/推送）。**不得写成生产或真机已验收。**
>
> **2026-12-19 01:05 较早同步（保留历史；当时 369；D3–D6 工程侧验证）**：最后一次推送仍是 `13267cd`；当前工作树相对该提交的 **C6/C7/D2、配对默认修复、B6/B7、B3（session-ops）、C1 设备管理 UI、D3–D6 代码/测试、docs 与 Windows 打包/workflow 全部未提交/未推送**。默认测试（Node 24.22.3，`pnpm run check`）= **369 tests: 367 pass / 0 fail / 2 skipped**（相对 359 新增 10：D3/D4 5、D5/D6 5；359 时相对 353 新增 6 见 23:55 节）；两个 skip 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI` 开启后全量 **369/368 pass / 1 skip**，单独 seam pass 1）。**D3–D6 工程侧验证完成（未提交；不是生产/真机/真实调度验收）**：D3 来源/删除/导出/作用域残余、D4 本地云端镜像已装但未接线/无生产消费者、D5 审计关联与来源兜底、D6 自研 schedule 退役/原生预设挂载；详细现状与残余见下方 01:05 节。当前内网 beta 仍为 B3/C1 UI 与 D3–D6 之前的本地 beta 镜像，未更新、无 cutover；正式 GHCR 无产物。**不得写成 D3–D6 已生产/真机/真实调度验收。**
>
> **2026-12-19 02:45 较早同步（保留历史；当时 370；C6/C7 隔离本地真实演练与 gateway capabilities race 修复）**：最后一次推送仍是 `13267cd`；当前工作树相对该提交的 **C6/C7/D2、配对默认修复、B6/B7、B3（session-ops）、C1 设备管理 UI、D3–D6 代码/测试、gateway capabilities race 修复、docs 与 Windows 打包/workflow 全部未提交/未推送**。默认测试（Node 24.22.3，`pnpm run check`）= **370 tests: 368 pass / 0 fail / 2 skipped**（相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 01:05 节）；两个 skip 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`（开启真实 DSH seam 全量 **370/369 pass / 1 skip**，单跑 pass 1）。**C6/C7 隔离本地真实演练通过（未提交；隔离本地证据，不提交；不是生产/真实 LLM/独立物理设备验收）**：真实 DSH 0.3 `astronexus-web` 主进程由 owner HTTP RPC 驱动（非 CLI headless、无浏览器）+ 当前 C1 runner/真实 worker headless；主/worker 模型为宿主假 Anthropic SSE、无真实 provider key/真实 LLM；同机隔离 runner、单等待者、未做真实断网；临时资源已清理，本地 beta 镜像保留。C6 waiter 全场景通过；C7 原生 subagent 事件链、外部 catalog/childId=taskId、worker 会话只在设备侧、云端主会话不引用 worker session id、记忆简报有界注入且凭据 `[redacted]`、其他项目排除；gateway `hello()` capabilities race 已修（`setLimits → setDeclared → setAllow → markSeen`）并新增回归测试（定向 gateway+waiter 21 pass）。**残余/待决策**：stock 云端无运行中 device 任务的原生停止通道（C7 取消未验收）；记忆简报噪声未修（`skill-catalog`/`time-context` 占满 300 token，临时 `minMessageChars:1000000`+`event_time` seed 隔离）；真实独立物理机/真实断网/多等待者/真实 LLM 未验。当前内网 beta 仍为 C6/C7/D3–D6 等更新之前的本地 beta 镜像，未更新、无 cutover；正式 GHCR 无产物。详见下方 02:45 节。
>
> **2026-12-19 04:30 较早同步（保留历史；当时 370；D1e 真实浏览器遗留项验收）**：本次无代码改动；默认测试仍为 **370 tests: 368 pass / 0 fail / 2 skipped**、真实 DSH seam **370/369 pass / 1 skip**；历史 23:55/02:45 等快照保留。**D1e 真实浏览器遗留项补验完成（隔离本地环境；未提交；隔离本地证据，不提交）**：真实 DSH 0.3 astronexus-web + 真实 gateway/permission/device-provider；两台同机隔离当前 C1 runner（真实 DSH worker headless）；主/worker 模型为宿主假 Anthropic SSE（无真实 provider key/真实 LLM）；permission requestTtlMs=60000 仅演练；Windows 专用 headless Chrome 经 CDP、真实 owner cookie；用户浏览器未触碰；临时容器/网络/卷/端口/DSH_HOME/Chrome profile 与 owner/设备凭据已清理。two-pending/并发、双击/单次、5 并发 answer、expired、设备侧 cancelled、client2 单独、owner-only 均通过。**当前产品边界**：Web 无 owner/取消入口、owner 无取消 pending request 的 API；取消只由设备侧 `permission_cancel` 发起（不是缺陷、不是已支持）。**边界/未验**：同机 runner、假模型、无真实 LLM/真实断网/真实 bash 副作用（不重复执行仅验到 single 领取层）；owner 会话归档路径取消表现、卡片 sessionId 展示、非 owner 浏览器、可见窗口/移动端/生产入口未验。D1e 勾选完成，D1 整体仍未完成（D1f 仅扩展点、审计残余等保留）；当前内网 beta 仍为 C6/C7、D3–D6 等更新之前旧镜像，无 cutover；正式 GHCR 无产物；代码/测试仍未提交。
>
> **2026-12-19 05:45 较早同步（push 前；保留历史；当时 373；发布前安全审计与修复）**：当前全量 **373 tests: 371 pass / 0 fail / 2 skipped**、真实 DSH seam **373/372 pass / 1 skip**（相对 370 新增 3：M1/M2 的 deployment-baseline 测试；`deployment-baseline.test.ts` 现 9 tests、`bash -n` 通过）；历史 370/369/359/353/338/329/228 与 23:55/01:05/02:45/04:30 快照保留。2026-12-19 发布前只读安全审查未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；H2 B3 真实契约 bug 已修复并通过真实 owner HTTP（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建 Docker 镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409）；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略；M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固；M3 Windows workflow 已加固但 GitHub 侧审批/分支与 tag 保护未配置、未 tracked 未运行，不能写成已生效；M4 C7 停止通道已知、L1–L7 与 B6 启动日志 token URL 仍待决定，详见 [docs/37](37-D1安全审计记录.md) 第六节。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；正式 GHCR 无产物；代码/测试/workflow 均未提交。
> **2026-12-19 10:45 最新同步（post-push）**：已推送 `84017e7`→`8b4e522`（HEAD=origin/main；推送时工作树干净；本轮 docs 同步改动未提交）。默认全量 **373 tests: 371 pass / 0 fail / 2 skipped**、真实 DSH seam **373/372 pass / 1 skip**；历史 370/369/... 与 23:55/01:05/02:45/04:30/05:45 快照保留。Actions：core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功；cloud image workflow_dispatch run `50429344953`（`84017e7`）成功但仅 build、未推 GHCR；windows portable 首次 dispatch run `50429347618` 失败（workflow 将 `-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 改为条件追加裸开关/数组参数后重跑 `50429772045` 成功（HEAD `8b4e522`），产物为 Actions artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes），unsigned，未创建 GitHub Release。仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub `windows-release` required reviewers、`v*` tag ruleset、main protection、cloud-image `v*` tag 双触发策略仍未确认配置。H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已提交/推送；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；C7 stock 停止通道、记忆简报噪声、D1f、D3–D6 产品残余、低优先级审计项与 B6 token URL 仍未关闭。

---

## 一、30 秒速览

AstroNexus = 一个跑在服务器上的 DSH（DeepSeek Harness）实例，加自己写的插件。云端负责对话、记忆、编排和会话记录；代码/文件留在各台设备上，设备只主动向云端拨反向长轮询。

```text
人（浏览器/Web） ──DSH owner 登录──▶ 云端（DSH + 我们的插件）
设备（PC/服务器等） ──出站长轮询──▶ 云端
```

- 仓库已经合并为**单一仓库**；顶层是 `core/`（云端 DSH 宿主、共享 domain、profiles 与测试）、`plugin-cloud/`（云端插件与 bundle）、`plugin-client/`（设备侧实现、worker profile 与归档旧客户端）、`infra/`（Docker/vendor/MCP/guard 与部署基线测试）、`docs/`；旧 `archive/dsh-client/` 与 `plugins/README.md` 分别迁到 `plugin-client/archive/dsh-client/` 与 `docs/archive/plugins-shared.md`。
- 连接只支持两条：**人 → 云端**、**设备 → 云端**。云端不主动连设备；旧的出站 SSH/ACP 路线不再部署（ACP 遗留已按 [docs/35](35-完整实施计划.md) A3 清理，见 §六）。
- 部署脚本、反向代理/登录配置、机器地址与密钥在本地 `core/ops/`，被 `.gitignore` 忽略，**不在仓库里**；本仓库只放代码与脱敏文档。
- 本仓库不记录 12-14/15 新功能的线上部署结果；下文把「有代码与单测」和「已部署/真机验收」分开写。
- 版本口径：仓库云端基线已迁到 `0.3.0-rc.2`（Node `^24.22.3 || >=26.13.1`）；镜像已重建并包含 worker profile（主云端旧卷不装/不需要），**旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover**。C4 已完成旧直调请求层清理；C1/C2/C8 与 D1 云/设备侧代码已在 `13267cd`，C6/C7/D2、B3、C1 设备管理 UI、D3–D6、发布前安全修复（H1/H2/M1/M2/M3）、docs 与 Windows 便携工作流/打包源码已随 `84017e7` 提交并推送（随后 `8b4e522` 修正 Windows Release 参数）；HEAD = origin/main = `8b4e522`，推送时工作树干净（本轮 docs 同步改动未提交）。C6/C7 隔离本地真实演练已通过（限定环境；C7 stock 停止通道、记忆简报噪声等残余及当前 373 tests 见文首）；B3 H2 已通过真实 owner HTTP list/export（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建包含新包的镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed、真实卷 export/archive 未验）；C1 设备管理 UI 的隔离本地 headless Chrome 真实 Web 验收已通过（真机/生产/非 owner 浏览器未验）；C3 Windows 便携 workflow 首次 dispatch run `50429347618` 失败、`8b4e522` 修复后 run `50429772045` 成功，产物仅 Actions artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes，unsigned），无 GitHub Release；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 侧保护/审批设置待配置；真实部署与真机验收仍未做。`core/ops/executor-install.sh` 仍是旧 0.2 约定。

---

## 二、现在做到哪里

### 已经可用的基础（早于本批改动）

- DSH 代码基线已迁到 `0.3.0-rc.2`（ADR 0005、docs/15 的 2026-12-17 更新）；0.3 镜像已在本机构建并做容器冒烟，**旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。Node 要求 `^24.22.3 || >=26.13.1`（CI/镜像固定 24.22.3）。插件代码不 import `@deepseek-ai/*`，共享逻辑在纯 TS 的 `core/packages/domain`。
- 云端 profile：`astronexus`（headless）和 `astronexus-web`；设备侧执行器 profile：`worker`。
- 插件已拆成独立包：memory / reflect / orchestrate / gateway / workspace / permission / device-provider / device-permission（最后一个为设备侧 worker 插件）；gateway 独占反向连接、队列、注册表（旧会话同步路由、出站 ACP、`RequestBroker`/请求等待方已按 A2/A3/C4 清理；云端模型工具面没有设备直调工具，也没有 `permission_*` 工具，保留 `device_delegate`）。`orchestrate` 在 D2 后只保留空兼容壳，旧 `agent_*` 工具已退役（已随 `84017e7` 提交并推送）。
- 已有并带测试的能力：记忆与经验检索/反思、工作区信任根、任务状态机与租约、设备反向长轮询、设备身份/配对/吊销/轮换（C1）、健康端点与日志轮转（C2）、设备权限申请（D1b/D1c/D1d 含真实 E2E；D1e Web 审批 UI 真浏览器验收已补 2026-12-19 并发/过期/取消/client2 等，边界见 docs/37）、多设备路由（C8，已提交）与离线 waiter（C6，已随 `84017e7` 提交并推送，隔离本地真实演练通过）、有界记忆简报与整件事委派（C7，已随 `84017e7` 提交并推送，隔离本地真实演练通过）、工作区与插件装配测试、依赖守卫、去 DeepSeek 化配置；C4 后不再有云端直调设备的请求/响应等待方。
- 旧的设计与落地细节见 docs/14、18、19、20、24、25、26、28；其中**文件路径、包名、测试数等部分内容已经过时**，当前代码地图以本文 §四为准。

### 12-14 ~ 12-15 新完成

> 下面第 1、2 项属于已归档的本地会话同步 / 聊天壳路线；第 3、4 项中的云端直调设备工具与旧执行检查也已被最新拍板取代（docs/35 §0）。这些只保留作历史记录；当前架构见 [docs/34](34-云主交互架构与待办.md) 与 [docs/35](35-完整实施计划.md)。

1. **会话同步（docs/30）**：云端 `session_head` / `session_turn` 只追加、幂等、按游标拉取；`/_astronexus/sync/{append,pull,list}`；`dsh-client/plugin` 订阅本地 `session/event` 经 outbox 上行，并做增量下行与 `sync_sessions` 工具。
   - 真机验证确认的限制：插件把云端轮次导入**另建的本地会话**，不是正在运行的 agent 会话；插件建的会话不经过 agent loop 发布点，**进程退出后不持久化**；`surfaceOp: replace` 不上行。
   - **路线转折**：docs/31 已决定不再去写 DSH 会话、也不把「在 0.2 上做跨机续聊」当主线。不要再从改造 DSH 会话持久化开始。
2. **聊天壳与无状态后端 agent（docs/31）**：聊天记录 → 文本上下文 → 命令式后端 agent（stdin/stdout）→ 回答；含 `history`/`send` 路由和最小聊天页，已用本机 `dsh --profile headless` 当真机后端跑通。
   - 尚未完成：聊天记录仍在本地 JSONL（`$DSH_HOME/astronexus/chats`），**没有接云端 `session_*` 表**；fork 的界面未做；Codex / Claude Code 适配未接。
3. **设备即工具（docs/27）**：参考 runner 的 `kind: "request"` 实现 `probe` / `list` / `read` / `exec`；每个 op 按所需能力路由（默认 `fs.read`，`exec` 需要 `shell`），路径先 `realpath` 再检查 `ASTRO_ROOTS`，响应上限 256 KiB。云端 communicator 提供 `device_probe` / `device_list` / `device_read` / `device_exec` 四个工具；`RequestBroker` 接受 `capability` 参数；另有 `device-provider` 把 DSH 原生 subagent 委派映射为设备任务。**后续拍板（docs/35 §0.2 / C4）：这条云端直调设备工具的路径不再作为主线，设备工具只在设备侧 agent 内调用，云端只把整件事委派。`communicator`、`RequestBroker`/旧请求层、旧 request 任务类型和 runner 的 capability/request 旧模式已于 2026-12-17 随 C4 删除。**
   - **上线待办**（docs/27 末尾仍列着）：镜像重建；云端配置给设备 `allow` 加 `fs.read` / `shell`；工作区清单建出至少一个根目录；设备上的 runner 更新为新版本。本次交接没有做这些部署动作。
4. **会话级权限（docs/30）**：`core/packages/domain/permission` 的 SQLite 存储实现永久 / 单次 / 段落 / 不予四种授予；`plugin-cloud/permission` 当时提供 `permission_request` / `permission_answer` / `permission_list` 三个工具与 `astronexusPermissions` 服务（**这三个云端工具已于 2026-12-17 删除**）；单次授予成功执行后 consume，并在下一条真实用户消息到达时失效；`device_exec` 执行前检查 `shell` 授予；权限插件 `inject` 只声明 `tools`（headless profile 没有 `sessions` 服务，多声明会导致插件不激活）。**按 docs/35 §0.6 / D1，四种授予保留，语义改为设备侧 agent 向云端用户申请额外权限，云端委派审批暂不做但留扩展点。**
    - 当时的缺口：段落的 `stopWhen` 义务注入与工具过滤；真正的权限申请通道（设备 → 云端 → 用户 → 设备）及审批 UI 卡片（当时由模型在对话里代问并调用 `permission_answer` 记录）；工具三层解析器与「缺哪一层」诊断；waiter。2026-12-17 更新：旧模型代问/自批路径已随云端权限工具删除而移除；D1 云侧 store/设备方法/owner API/Web 面板代码已落地。2026-12-18 更新：设备侧 runner loopback 桥/`device-permission` 插件/义务注入与真实 E2E 已完成；D1e 晚间已补真实浏览器验收（并发/过期/取消等未验）；C6 waiter 已实现但代码未提交、无真实设备演练（见下文 12-18 晚节）。
5. **认证分层文档（docs/33）**：人用 DSH 自带 owner 登录（0.3 登录链接 / QR 配对；启动令牌只做初始引导 / 调试；OIDC 后置）、设备用每机一个的 device token、模型用 provider key。
6. **2026-12-16 交接修正**：修复 `plugin-cloud/workspace/test/all.mjs` 的 `tenant` 夹具断言，使全量 `pnpm run check` 变绿；把请求契约/协议白名单的 `RequestOp` 补上已落地的 `exec`，并在 `GatewayRequest` 类型补上 `capability`；对齐若干 README 与文档里的过时路径/说法。

### 2026-12-17 · DSH 0.3 基线迁移与历史路线清理

- **仓库基线**：云端代码/镜像定义已迁到 DSH `0.3.0-rc.2`，Node 要求 `^24.22.3 || >=26.13.1`；**0.3 镜像已在本机构建并做容器冒烟，旧生产线上仍是 `0.2.1-rc.2`、无 cutover；内网 beta 预部署已运行（本地 beta 镜像，不含 B3 与 C1 UI 新代码）**。三条 0.3 验收见 [docs/32](32-0.3会话能力与升级验证.md) §八，迁移与验证边界见 docs/32 §九。
- **冻结产物与镜像**：`infra/vendor/dsh/` 保留旧 `0.2.1-rc.2` tarball 并新增 0.3 tarball，SHA 校验通过；`resolved-tree.txt` 已用 0.3 干净安装重生成（661 行）；Dockerfile `DSH_VERSION`、显式 tarball、Node 基础镜像 `node:24.22.3-bookworm-slim`（默认钉 digest，支持 `NODE_IMAGE` 覆盖；来源见 Dockerfile 注释）、bundle engines、CI/compose/patches 示例均已更新。`core/patches/` 没有 `.patch`。digest 的验证边界与回滚说明见 [docs/15](15-DSH依赖策略.md) §九、[ADR 0005](adr/0005-freeze-dsh-and-couple.md)。
- **Docker 镜像验证（2026-12-17）**：本机 Docker 守护进程直连 `registry-1.docker.io` 超时；改从可达镜像源 `docker.m.daocloud.io` 拉取与默认 digest 一致的 `node:24.22.3-bookworm-slim`，用 `NODE_IMAGE` 覆盖 `FROM` 构建成功。产物 `astronexus/dsh:0.3.0-rc.2` 内含 Node v24.22.3 / DSH 0.3.0-rc.2；镜像内 `astronexus` 与 `astronexus-web` 的 `--dump-config` 均 exit 0、0 条 not found；`DSH_PROFILE=astronexus-web` 启动容器映射临时端口，5 秒内启动完成，根路径返回 HTTP 401（owner 登录门），日志显示 listening 并打印 owner 登录 URL，未检测到启动错误。**2026-12-17 当时 worker profile 没有安装进镜像的 `$DSH_HOME/profiles`**（镜像里只有 `/opt/astronexus/profile-worker` 源文件；入口没有为 worker 安装/选择它；C2 本机模拟设备在自己的 `DSH_HOME` 复制这份 `profile-worker` 源），worker 的 0.3 dump 与测试只在本地临时 `DSH_HOME` 验证；**2026-12-18 镜像已重建并包含 worker profile**，见下节。未做真浏览器/owner 登录完整闭环；未部署生产。Docker Hub 直连不可用，镜像源 digest 与默认值一致，但未做官方端二次交叉验证。
- **0.3 API 修复**：memory 经验注入改用 `session.id`（不再用 `Context.agent`）；gateway 设备路由显式 `auth: 'anonymous'`（handler 仍验 bearer token）；device-provider 不再转发云端 `cwd`。
- **配置迁移**：bundle 的 Web 专属行与五个 preset（standard/chat/ptc/minimal/cordis）移入 `profile-web`；移除 `account-controller`、worker 的 `tool-subagent-list-agents`；worker 禁用 `agent-team` / `tool-agent-team`；禁用 `deepseek-auth` 等 0.3 新增 DeepSeek 行；标准/ptc preset 的 `tool-plugin-manager` 保持 `disabled: true`。三个 profile 在本地临时 `DSH_HOME` 用真实 0.3 `--dump-config` 均为 exit 0、0 条 not found 警告（镜像内另验证 `astronexus` / `astronexus-web`，见上条）。
- **验证**：Node 24.22.3 下 `pnpm run check` = **200 pass / 0 fail**（迁移验收时；后续 202 pass；2026-12-18 早间为 **227 pass / 1 skip**，总计 228；晚间较早为 **329/327/2**（B6/B7 前）；22:00 为 **338/336/2**；23:15 为 **353/351/2**；23:55 为 **359/357/2**；2026-12-19 01:05 为 **369/367/2**；04:30 为 **370/368/2**，2026-12-19 05:45 当前为 **373/371/2**，见 12-19 最新节）；临时 `DSH_HOME` 下真实启动 `astronexus-web` 成功打印 URL（无 stderr），但未做浏览器交互/owner 登录全流程；4 个 install-script 包未在终端/沙箱路径验证；`core/ops/executor-install.sh` 仍是旧 0.2 约定（不在仓库、未改）。
- **历史清理与边界**：A1/A2/A3 已完成；**C4 已于 2026-12-17 完成**——删除 `packages/communicator`、gateway 的 `RequestBroker`/请求层、旧 request 任务类型、runner 的 capability/request 旧模式；云端模型工具面无设备直调工具，保留 `device_delegate`/device-provider；当时旧 `agent_*` 仍在（D2 已后续退役，见 12-18 晚节）。设备侧 agent 仅在本机双设备 Docker 模拟中跑通（C2 模拟；正式服务化当时未完成）；2026-12-18 权限通道设备侧/真实 E2E 与安全审计修复见下节，**D1 整体仍未完全收口**。
- **模型 key**：按 [docs/33](33-认证分层.md) 已定，云端与设备各自一份，云端不下发 key。

### 2026-12-17 · C4 完成、C2 本机双设备模拟、D1 云侧实现（当时状态；12-18 见下节）

- **C4 完成**：已删除 `packages/communicator`、gateway 的 `RequestBroker`/请求层、旧 request 任务类型、runner 的 capability/request 旧模式；云端模型工具面不再有 `device_probe/list/read/exec`，保留 gateway 队列/租约/注册表与 `device_delegate`/device-provider。云端模型也不再注册 `permission_request/answer/list` 工具。当时旧 `agent_*`（如 `agent_delegate`）仍在（D2 已后续退役，见 12-18 晚节）。
- **C2 本机双设备 Docker 模拟已验证（非产品化）**：本机 WSL `3080` 端口云端预览当时运行 C4 镜像（**截至 2026-12-17 尚未部署 D1 新代码；12-18 已切 D1 镜像，见下节**），接两台本地 Docker 模拟设备 `astronexus-client-1`/`astronexus-client-2`，经 `astronexus_default` 网络；工具名 `device_delegate`→client1、`device_delegate_client2`→client2。设备侧 agent 通过静态本地 token/config 接入，配置在 `~/.config/astronexus/wsl/`（不在仓库）；当时没有配对/吊销/轮换。**当时 C2 正式服务化/打包/Windows 支持未完成；C1 只有静态 token 映射、C3 未开始**；不要把本机模拟写成产品化完成（12-18 晚 C1/C2/C8 已提交，见下节）。
- **D1 云侧部分实现（截至 2026-12-17）**：设计稿 [docs/36](36-设备侧权限申请通道设计.md)（D1a）已完成；store v2（scope 精确匹配、原子 single 领取、显式幂等列迁移、审计字段、并发测试）已完成；任务 `originSessionId`、device-provider 从 parent 传入、D1f 默认关闭扩展点、gateway 设备方法钩子、云端 permission 插件（设备方法 `permission.authorize/wait/context/end/cancel`、owner API、无任何权限模型工具）、Web composer dock 审批面板代码已完成；当时全量测试 **202 pass / 0 fail**。设备侧 runner loopback 桥/worker 插件/义务注入当时尚在进行中；D1f 只有扩展点；D1e 浏览器真实视觉未验证。12-18 的设备侧、真实 E2E 与安全审计修复见下节。**D1 整体仍未完全收口**。
- **用户决定**：人的登录/认证暂缓到多租户；本机暂不做反向代理/TLS；client-agent 本机联调暂用 Docker 网络。

### 2026-12-18 · D1 设备侧/真实 E2E、镜像切新与安全审计

> 以下为当日早间状态；晚间及之后进展（C1/C2/C6/C7/C8/D2、D1 真浏览器验收、CI、B6/B7、B3、C1 设备管理 UI、D3–D6 工程侧验证、C6/C7 隔离本地真实演练与当前 373 测试）见下节。

- **镜像与运行态**：`astronexus/dsh:0.3.0-rc.2` 已重建并包含 worker profile（`/home/dsh/.dsh/profiles/worker` 与 `/opt/astronexus/profile-worker` 源 + device plugin）；主云端 `3080` 已切新镜像、数据卷保留；两台模拟设备 `astronexus-client-1`/`astronexus-client-2` 也已用新镜像重建并注册（worker `--dump-config` 加载插件 exit 0）。主云端旧数据卷没有 `profiles/worker` 且不需要。**当时 C2 正式服务化/打包/Windows 仍待做，C1/C3 未完成**（晚间 C1/C2/C8 已提交，见下节）。
- **D1**：D1b/D1c/D1d 已实现并有测试/真实 E2E —— 设备侧 runner 每任务 loopback 桥（仅 `127.0.0.1`、随机 secret、5 个受限动作、`taskId`/`leaseId` 由桥注入、worker env 去掉所有 `ASTRO_*` 含 token、任务结束关闭桥、secret 从输出 redact 并从 report 前剥离）、`@astronexus/dsh-plugin-device-permission`（`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer）、profile-worker 挂载与镜像/entrypoint 支持。**D1e 面板代码/API 与真实浏览器验收已补（2026-12-19 补验并发/过期/取消/两个 pending/client2/owner-only；当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消仅设备侧 `permission_cancel`；边界见 docs/37）；D1f 仅扩展点；D1 整体仍未完全收口**。审计与残余见 [docs/37](37-D1安全审计记录.md)。
- **测试（早间）**：Node 24.22.3 下 `pnpm run check` = **228 tests: 227 pass / 0 fail / 1 skipped**；typecheck / guard / workspace 全过。唯一 skipped 是默认 opt-in 的 `plugin-client/tests/device-approval.integration.test.js`；用 `ASTRO_DSH03_INTEGRATION=1` 单跑 **pass 1**（真实 DSH 0.3 worker + 假模型/假桥，验证内置 bash 沙箱升级允许/拒绝、`permission_ask/end`、段落义务注入、桥收到 `permission.authorize(capability=bash, requested=single)` 与 `wait`）。`client-permissions-display.test.js` 已加入测试脚本；`plugin-wiring` 静态断言云端组合不注册 direct device 或 permission 模型工具。
- **真实端到端验收（通过）**：主云端 + client1 新镜像，使用本机真实 provider key 与真实 owner cookie；owner 审批走 HTTP API，不是浏览器点击。主模型 `device_delegate` 委派给 client1 → client1 worker 调 `permission_ask` → owner `pending` 返回 request（deviceId=client1，capability=`dsh.tool.bash`，requested=single，intent=what/why/fallback，status=pending）→ owner `POST /answer` 200 `{"ok":true}` → `grants` 显示该 single `state=consumed`（usedAt 有值）→ client1 工作区 `d1-e2e-ok.txt` 内容 `d1-ok`，client2 没有；云端子代理返回 `d1-e2e-done`。证据保存在 `/tmp/astro-d1-e2e`（不提交仓库）。另有真实 owner API 冒烟：临时新镜像云端与当前主云端均 owner cookie 后 `GET /_astronexus/permissions/pending?sessionId=...` = 200 `{ok:true,requests:[]}`，匿名 = 401；临时容器/卷已清。
- **安全审计（云侧，独立只读）**：核心安全边界成立；报告 1 high / 2 medium / 若干 low。已修 high（UI `permissionText` 丢 scope/intent.how → 安全序列化 + 单测）、2 medium（intent 字段严格校验与长度上限；scope canonical JSON 非单射 → entries/受控序列化、拒绝非有限值 + 回归测试）、1 low（移除对外 `PermissionService.answer`，owner API 唯一回答入口）。尚未完成/残余风险（D1e 当前边界：Web 无 owner/取消入口、owner 无取消 pending API、设备侧取消字段 null、owner 会话归档路径取消未验、卡片 sessionId 展示、非 owner 浏览器/可见窗口/移动端/生产入口未做；任务/租约校验与 store 写入不同事务、D1f、自动审批范围与 capability 命名、精确 scope、loopback secret 等）见 [docs/37](37-D1安全审计记录.md)；其中请求终态历史 `/_astronexus/permissions/requests` 与来源会话存在/未归档及启动清扫已由 2026-12-19 代码/测试确认实现。

### 2026-12-18 晚 · C1/C2/C6/C7/C8/D2、CI 与 D1 浏览器验收

- **提交与 CI**：已推送 commit `13267cd` 到 `origin/main`，根 `.github/workflows/core-tests.yml` 与 `.github/workflows/cloud-image.yml` 在该提交内。core tests run `50281210139` 成功；cloud image 手动 dispatch run `50281366596` 成功（只构建，不推 GHCR）。C1/C2/C8 与 D1 云/设备侧代码在 `13267cd`，但真实部署/真机验收未做。
- **测试（2026-12-18 22:00 时）**：Node 24.22.3 下 `pnpm run check` = **338 tests: 336 pass / 0 fail / 2 skipped**（B6/B7 的 `deployment-baseline.test.ts` 现 9 tests（M1/M2 新增 3））；typecheck / guard / workspace 全过。两个 skipped 都是默认 opt-in 的集成测试：`plugin-client/tests/device-approval.integration.test.js`（`ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1）与 `plugin-cloud/tests/subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh` 开启后全量 = 338/337 pass/1 skip，单独 seam 测试 pass 1）。当前工作树含未提交的 C6/C7/D2、配对默认修复、B6/B7、docs 与 Windows 打包/workflow 改动。
- **C1（代码已提交，验收未做）**：设备身份 store（配对码/哈希、rotation、revoke、静态导入）、gateway 设备目录/owner API/CLI、runner 配对/rotation/revoke、D1 吊销联动与 CLI 对账已完成并有测试。**真实部署验收未做；当时 C1 设备管理 UI 仍未实现**（后续 23:55 已实现，隔离本地 headless Chrome 真实 Web 验收已通过；真机/生产/非 owner 浏览器未验）。验收仍为未达成。
- **C2（代码已提交，真机/真实服务未验）**：独立 health 端点 `/_astronexus/executor/health`、runner 健康定时、rotation 并发安全、`ASTRO_DSH_ARGS` JSON 数组（node/node.exe 入口在 `--profile` 前）、Windows `.cmd` 拒绝 / `windowsHide` / taskkill 进程树、可选文件日志轮转、Linux systemd/env 示例已完成并测试。**真实 Windows/systemd 运行与真机仍未验证**；不要把测试当部署。
- **C6（代码未提交）**：离线 waiter 已实现——`devices.watch`、`offlineWaitMs` 默认 300000ms（设为 0 恢复 C8 的立即拒绝）、等待期间的 abort/timeout/revoke/disable/重配对等能力变化会清理订阅、不入队、不轮询、模型只调用一次；测试见 device-provider/gateway/registry。**未完成**：尚未用真实 DSH 0.3 模型工具 + 真实设备做离线→上线演练；真实设备断网、多等待者、重启等残余。
- **C7（代码未提交）**：共享有界记忆简报 helper（设备 provider 与旧 orchestrate 共用，旧 orchestrate 已按 D2 退役）；完成由 DSH 原生 subagent seam 返回；worker 会话不并入云端主会话；abort/dispose/取消收口；迟到 report 被拒绝；保留默认关闭的 `authorizeDelegation` 扩展点。**残余**：真实 DSH 0.3 原生完成通知/中断传播、设备下行“立即停止”通道、任意格式凭据脱敏边界仍未验证。
- **C8（代码已提交，部署验收未做）**：每设备路由/工具生成、默认未配置设备不广告、渲染/CLI/owner API、gateway 花名册、provider 预检（unknown/revoked/disabled/unconfigured/缺能力立即失败、不自动重放）已完成并测试。**真实 DSH 0.3 下 `tool-subagent` 默认行 disable 与部署工具面仍需在重建镜像后验证；C8 真实部署验收未做**。
- **D2（代码未提交）**：旧 `agent_delegate/status/cancel/list` 已从云端工具移除，`orchestrate` 留空兼容壳；本机真实 DSH 0.3 `--dump-config`（headless/web 默认 standard preset/worker）已验证原生 `tool-subagent`、`subagent_fork`、workflow/goal/jobs/schedule 可用性与云端工具面；真实 DSH seam 的 opt-in 测试通过。**残余**：正式 GHCR 镜像尚未产出、3080 旧栈未重建（本地 beta 镜像 staging 已验证镜像内 headless/web/worker `--dump-config` 无 `agent_*`、原生 `subagent`/`device_delegate` 存在）、Web 运行期工具清单未抓取、`core/ops` 旧脚本/文档引用待清理；headless 默认工具清单没有 `schedule`、Web preset 有。历史请求/兼容行里的旧 `agent_*` 不再现役。
- **D1 真浏览器验收（2026-12-18，Windows Chrome headless CDP）**：single、permanent（授予→自动允许→Web 撤销→再询问→拒绝）、paragraph、仅历史面板、拒绝路径通过；owner 操作均为 Windows Chrome Web 真实点击，最终面板 consoleErrors=0。证据根目录 `/tmp/astro-d1-browser/windows-cdp-2026-12-18/`（`SUMMARY.md`、`results.json`）。**caveat**：paragraph 成功复用了 permanent 的 origin session 而非新会话；某次新会话模型错误调用旧 `agent_delegate` 走云端审批（D2 前旧镜像仍含旧工具）；同会话并发/并发点击/两个 pending、expired/cancelled、client2 Web 面板未验证；两个旧 `agent_delegate` 待审批测试会话未清理（`session-1380aba2-ccc7-4e02-9ab5-811e2d2ce9f1`、`session-b6eac92c-b38c-4775-9133-a7c360d155ea`）；D1f 仍仅默认关闭的扩展点。**D1 整体仍未完全收口**（D1e 并发验收与 D1f 未完成）。
- **Windows 便携（C3 非正式）**：`.github/workflows/windows-portable.yml` 与打包源码仍未 commit/push、未运行、无 official 产物；本地 Windows 便携 beta ZIP 已交用户检验（目录 `C:\Users\<user>\AppData\Local\Temp\astronexus-portable-beta\`，manifest 标 beta/test/unsigned），**不要写成正式版**。
- **仍待办**：C1/C8 真实部署验收（隔离 staging 已过；内网 beta 预部署已运行但不含 B3、C1 UI 与 D3–D6）、C1 设备管理 UI 的真机/生产/非 owner 浏览器验证（本地隔离 headless Chrome 验收已通过）、C3 正式打包与用户 beta 检验结果、C5、C6/C7 真实 DSH/真实设备演练、B3 真实镜像/真实 owner HTTP/真实卷运行与待决定事项（见 23:15 节）、B6/B7 真实环境验收（仓库侧材料与隔离演练已完成；B6 启动日志 token 引导 URL 未字面闭合，待用户决定）、D3–D6 残余（D3 删除/导出/作用域产品决策、D4 清单接线、D5 worker 本地 session/按次流水、D6 原生调度真实运行）、生产部署与真实 owner 登录闭环；当前工作树相对 `13267cd` 的改动均未提交；旧文档中残留的旧测试数/旧工具名/旧“未实现”描述继续清理。

### 2026-12-18 22:00 · B6/B7、配对默认修复与 C1/C8 隔离 staging

- **测试（2026-12-18 22:00 时）**：Node 24.22.3 下 `pnpm run check` = **338 tests: 336 pass / 0 fail / 2 skipped**（B6/B7 的 `deployment-baseline.test.ts` 新增 5 tests）；两个 skipped 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；开启真实 DSH seam（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh`）全量 = **338/337 pass / 1 skip**，单独 seam pass 1；`device-approval` 此前用本地 beta 镜像 `ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1。
- **B6/B7 仓库侧**：新增 `infra/docker/compose.prod.yml`、`.env.example`、`dsh.env.example`、`cordis.patch.example.yml`、`backup.sh`、`restore.sh`、`infra/docker/README.md`，以及 `infra/tests/deployment-baseline.test.ts`（5 tests）；`infra/docker/compose.yml` 为本地 beta 测试 compose（回环默认、日志轮转）。隔离本地验证通过：显式 `ASTRO_IMAGE` 才能起、从零 `up` = healthy、C1 默认配对 kind=dsh 且一次性、备份/恢复（空卷/非空卷/坏存档边界、SQLite integrity）、C8 route/render、`--dump-config`。
- **尚未验证/残余**：内网 beta 预部署已运行（本地 beta 镜像，不含 B3 与 C1 UI 新代码；旧生产未动、无 cutover；真实设备未验）；正式 GHCR 镜像尚未产出（`v*` tag 未推过）；真实 owner QR 登录/回滚未演练。`core/ops` 的本地 B6/B7 修复被 `.gitignore` 忽略、无法随普通提交，目标主机旧脚本仍需另处理。**B6 关键残余**：DSH 0.3 启动时会在容器日志打印带 token 的 owner 登录引导 URL（上游行为，B4 暂缓相关），“生产日志无凭据”尚未字面闭合，待用户决定改引导/脱敏还是按受控运维残余接受。
- **配对默认修复**：owner API/CLI/store 默认配对 kind 改 `dsh`，显式 device 与 re-pair 继承保留；旧未用 device-kind 码升级后会失败等过期。Windows beta 不需重打包；云端镜像需重建。
- **C1/C8 隔离 staging**：用当前工作树构建的本地 beta 镜像验证镜像内 headless/web/worker `--dump-config`（无 `agent_*`，原生 `subagent`/`device_delegate` 存在）；隔离 3081 云（独立网络/卷，未动 3080/生产）完成 C1 显式 kind=dsh 的 pair/enroll/hello、health、一次性码重放拒绝、state 持久化、revoke，以及 C8 两设备 routes/render/应用配置/重启后 dump、revoke 后重新 render；临时环境已清理。证据 `/tmp/astronexus-accept-20261218/evidence/`，配对修复 `/tmp/astro-pair-kind-check.log`。**当时未做**：真实模型任务、QR owner 登录、C1 设备管理 UI（后续 23:55 C1 UI 已实现，隔离本地 headless Chrome 真实 Web 验收已通过（真机/生产/非 owner 浏览器未验））；真实部署与真机验收仍未达成。
- **未提交边界**：最后一次推送为 `13267cd`；此后 C6/C7/D2、配对默认修复、B6/B7、docs 与 Windows 打包/workflow 均为本地未提交改动。Windows 便携工作流与打包源码仍未 commit/push/运行，本地 beta 仅测试包（manifest 标 `beta/test/unsigned`）；C3 未完成。

### 2026-12-18 23:15 · B3 会话权威与数据运维、内网 beta 预部署

- **测试（2026-12-18 23:15 时）**：Node 24.22.3 下 `pnpm run check` = **353 tests: 351 pass / 0 fail / 2 skipped**（相对 338 新增 15：session-ops 9、唯一权威/DB schema 4、reflect 事件链 1、B6/B7 备份边界 1）；两个 skipped 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；开启真实 DSH seam（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh`）全量 = **353/352 pass / 1 skip**，单独 seam pass 1。
- **B3 仓库侧（未提交）**：新增 `plugin-cloud/session-ops`，owner-only `/_astronexus/sessions`（list/export/archive/unarchive/delete/audit），无模型工具；`post /delete` 当前 fail-closed 409 `SESSION_DELETE_UNSUPPORTED`（DSH 0.3 无删除 API，不绕过）；archive/unarchive 走原生 `workspaceRegistry`，活跃会话按原生规则拒绝（DSH 原生 Web 导出/归档保留）；导出 JSON `astronexus-session-export-v1` + SHA-256；审计写入 `memory.db` 的 append-only `session_ops_audit`；插件 `inject=[]`，owner 校验复用 `peer.principal` owner 模式。云端唯一会话源确认为 DSH 0.3 原生 `$DSH_HOME/sessions`（JSONL `.jsonl.zstd` / 可切 SQLite segments），生产代码无旧 `session_head`/`session_turn`/`SqliteSessionStore`/`/_astronexus/sync` 消费者（新静态测试扫描生产代码，真实 DB 测试确认无旧会话表）；`session/event → episode → reflect` 跨插件链路测试通过；真实隔离 DSH 0.3 headless 验证（临时 DSH_HOME + 假模型，无 UI，已清理）生成 session、episode=1、memory_event=1、reflect 尝试调用；B6/B7 备份边界测试覆盖 `sessions` + `memory.db`（含 `session_ops_audit`）并排除凭据；Dockerfile/bundle/entrypoint 已接入新包与 profile 校验。**生产卷旧数据尚未迁移/删除**，留在备份后决策。
- **B3 待决定/残余**：真实删除等 DSH 原生 delete seam 或运维特殊流程（当前明确 409 拒绝）、archive 是否提供 stopActivity、归档/审计留存期限、生产旧会话表是否清理、是否加独立 CLI；未做真实 owner 登录后的 HTTP 冒烟；未重建包含新包的 Docker 镜像（当前内网 beta 实例仍为 B3/C1 UI 与 D3–D6 之前镜像）、未在真实卷运行 export/archive、未做真实 Web 归档；真实删除不可用是设计性残余。
- **内网 beta 预部署状态**：内网 beta 预部署已运行（新容器、独立网络、新卷、仅 Tailnet 端口 3080；旧生产 `astronexus-cloud` 与旧卷/旧配置/NPM 未动，无 cutover；使用本地 beta 镜像；**不含 B3 与 C1 UI 新代码**）；旧生产线上仍是 DSH `0.2.1-rc.2`；**正式 GHCR 镜像尚未产出、真实设备未验、无公网/cutover**。
- **未提交边界**：最后一次推送为 `13267cd`；此后 C6/C7/D2、配对默认修复、B6/B7、B3（session-ops）、docs 与 Windows 打包/workflow 均为本地未提交改动。Windows 便携工作流与打包源码仍未 commit/push/运行，本地 beta 仅测试包（manifest 标 `beta/test/unsigned`）；C3 未完成。

### 2026-12-18 23:55 · C1 设备管理 UI 已实现，隔离本地真实 Web 验收通过

- **测试（2026-12-18 23:55 时）**：Node 24.22.3 下 `pnpm run check` = **359 tests: 357 pass / 0 fail / 2 skipped**（相对 353 新增 6：C1 UI 客户端 5、owner list 合约 1；353 时相对 338 的 15 项见 23:15 节）；两个 skipped 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；开启真实 DSH seam（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh`）全量 = **359/358 pass / 1 skip**，单独 seam pass 1。
- **C1 设备管理 UI（未提交）**：通过现有 `@astronexus/dsh-bundle` `client.js` 注册 DSH 0.3.0-rc.2 正式 `settings.section`（id `astronexus-devices`，order 30，label「设备管理」），入口 Web **Settings →「设备管理」**；设备列表显示 label/kind/status/online/health/version/source/allow/declared/token 计数/lastSeen/rotation 等安全摘要，有加载/空态/错误重试/403 无权/手动刷新。
- **配对**：输入设备名生成一次性配对码；默认省略 `kind`（store 默认 `dsh`）；高级选项才显式旧 `device` 身份并标注非默认/当前 runner 不可配；代码只存在组件 state，不写 localStorage/日志/URL，错误信息不含代码；显示过期时间、一次性/不可恢复提示和清除按钮；**未实现二维码/复制按钮**（最小闭环）。
- **操作**：重命名行内编辑、吊销二次确认（说明拒绝旧凭据、影响待审批、不可撤销）、轮换二次确认（新 token 下次认证领取、旧 token 在新 token 生效后失效）；成功后刷新。
- **安全/接口**：复用现有 `/_astronexus/devices`（auth required + handler owner 校验），**无新增 HTTP 端点或模型工具**，不改 C1 store/revoke/rotate 语义；浏览器同源 fetch credentials same-origin；不展示 token 明文/hash/provider key。已知限制：DSH 客户端不向浏览器暴露 owner 角色，`settings.section` 导航项对能进入该 Web 会话的人静态可见；数据与写操作服务端强制 owner，非 owner 403；未硬改 DSH 核心；若要求隐藏导航项需上游 host 侧角色信号。
- **真实 Web 验收（已通过）**：隔离本地 staging + Windows 专用 headless Chrome 经 CDP；镜像 `astronexus/dsh:beta-c1ui-20261218`（当前工作树，含 B3+C1 UI）；全新隔离容器/网络/卷/端口 3082；容器与临时资源已删除，专用 Chrome 已停止、专用 profile 已删除；现有 3080 栈与用户 Chrome 9222 未触碰；证据 `/tmp/astro-c1-ui-browser/20261218-232851/`（不提交；未写入 owner token/配对码，配对码截图已 mask）。实际验证：Settings 导航出现「通用设置 / 模型 / Agent 预设 / 远程连接 / 设备管理」；点击「设备管理」后 section 可见、空态正常；生成一次性配对码时默认未选旧 device，真实 `kind=dsh` runner 用该码 enroll 成功；设备列表出现真实设备卡（生效/在线/DSH/配对来源/版本/健康空闲/凭据计数）；真实 UI 行内重命名成功；轮换二次确认后显示已请求轮换，重启 runner 后状态恢复未请求、在线；吊销二次确认文案完整，确认后卡片已吊销/离线、显示时间原因，按钮消失，旧 runner 随后 401 退出；加载/刷新/模拟 503 错误态正确（503 的 console error 是预期网络错误）；正常路径 console errors = 0。未发现需改代码的 UI 缺陷，代码未改、测试计数不变。**边界**：真实 owner cookie；未验证非 owner 浏览器路径（服务端 401/403 有既有测试）；未跑真实模型/设备任务（runner 用 `/bin/true` 只做 enroll/hello/health/poll）；未做可见窗口/移动端/生产入口；当前内网 beta 仍为 C1 UI 与 B3 之前的镜像，未更新、无 cutover；C1 UI 代码未提交/推送。**不得写成生产或真机已验收。**
- **未提交边界**：最后一次推送为 `13267cd`；C1 UI 的 `client.js`、bundle `package.json`、`client-devices-display.test.js`、gateway `device-auth.test.js` 与 `package.json` 测试清单均为本地未提交改动。

### 2026-12-19 01:05 · D3–D6 工程侧验证（较早同步；保留历史；当时 369；未提交，非生产/真机/真实调度验收）

- **测试（当时）**：Node 24.22.3 下 `pnpm run check` = **369 tests: 367 pass / 0 fail / 2 skipped**（相对 359 新增 10：D3/D4 5、D5/D6 5；359 时相对 353 新增 6 见 23:55 节）；两个 skipped 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；开启真实 DSH seam（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh`）全量 = **369/368 pass / 1 skip**，单独 seam pass 1。Node 24.22.3 下复核。
- **D3 记忆/经验（只补测试、未改生产代码）**：自动记忆来源 `sessionId:seq`、反思来源 `episode:<ids>`；memory 事件链及设备不写长期记忆边界仍通过；新增测试覆盖来源/runtime-context 过滤、软删除/导出、reflect 来源/作用域、0.3 `tool/call`/`tool/result` 与 aborted/error turn 事件等。**现状/残余**：知识只有软删除 `memory_forget`，经验无删除/遗忘；`experience_remember` 无 `sourceRefs` 参数，仅 `experience_feedback` 可选 `sourceRef`；memory/experience 导出仅云端模型工具，默认 50/上限 500、不按 project 过滤、不含 episode，无 owner HTTP/CLI 删除/导出；episode 无 projectId/visibility，多项目共享库有跨项目蒸馏风险；`private` 在 projectId=null 不实现用户级隔离；合成 user 来源只过滤 runtime-context，goal/schedule 等是否入记忆待产品决策；episode 不保存 turn/end reason，工具结果是否参与反思待决策。
- **D4 工作区**：本地云端镜像/插件已装（Dockerfile 为 `astronexus`/`astronexus-web` profile 加入 workspace 插件，`composed-web.yml` 含 `astronexus-workspace`）；`astronexusWorkspaces` 现由 `device-provider` 可选读取解析永久根/任务级目标的虚拟 `targetRef`（`workspace_resolve`/`workspace_task_grant`）；云端 `device-provider` 不转发普通云侧 `cwd`，只把解析后的设备根路径随任务下发，设备仍以 `allowedRoots`/realpath 校验；设备侧 task-scoped grant 执行协议与 D1 审批桥仍未实现（见 docs/25「永久授权与任务级授权」）；云端清单不校验设备目录存在，清单不是设备安全边界已有测试；DSH 原生 Web 工作区与 AstroNexus 清单两套入口、一致性未做；清单接入委派 cwd/DSH 会话的时机待决策。
- **D5 审计**：任务行有 source session/agent/task/lease，permission request/grant 有 task/lease/session 等；测试覆盖 task→session→request→grant；显式 memory/experience 工具未给来源时以 DSH ToolExecution 的 `agent.id` + `callId` 兜底为 `sourceRef=<sessionId>:tool:<callId>`（无 callId 为 `<sessionId>:tool`），显式来源保留、无执行上下文不编造、不新增 schema；`sourceRef` 只是追溯线索、不是权限/防篡改边界。worker 本地 DSH session id 未回传/未持久化到云端，云端按 `taskId+leaseId/attempt` 关联；session-ops 审计仍 B3 append-only；permanent/paragraph 按次使用流水仍延后、未落库。
- **D6 后台任务/定时**：`TaskOrigin` 已收紧为 `human | agent`；`submit` 拒绝 `schedule`（`unknown task origin: schedule`）；旧库 schedule 行不迁移/不碰用户卷；自研 schedule 起点退役。原生 `tool-jobs`/`tool-schedule`/`tool-goal`/`command-goal` 仍保留，挂载在 `core/profiles/astronexus-web/cordis.patch.yml` 的 `preset-standard`/`preset-ptc`/`preset-cordis`（不是 bundle 基座；chat/minimal 未挂）；测试断言三个预设原生行未禁用且 `TaskOrigin` 无 schedule。取消/超时/失败恢复测试覆盖持久化/重启后 pending/running/lease/originSessionId 保留、lease 过期重试、旧 origin 拒绝、pending/running 取消、迟到 report、deadline/lease 过期、abort/dispose、waiter 取消等回归。**未验证**：原生 schedule/jobs 的真实 DSH 运行（领取/取消/跨重启持久化）尚未真实运行验证，只有配置挂载/类型/队列恢复测试。
- **复核旧审计残余**：经代码/测试确认，owner `GET /_astronexus/permissions/requests` 已列 pending 与 answered/denied/expired/cancelled 等终态历史（owner-only、newest-first、limit；旧 `/pending` 保持只列未答；Web 面板已调用 `/requests`），且来源会话存在/未归档检查与启动清扫已实现（依赖 DSH 0.3 可选服务，缺服务保留非空回退）。这两项不再列为 D1 当前缺失。
- **未提交边界**：最后一次推送为 `13267cd`；D3/D4/D5/D6 测试与相应代码改动、此前 C1 UI/C1/C2/C6/C7/C8/D2/B3/B6/B7 等均未提交/未推送；当前内网 beta 仍为 B3/C1 UI 与 D3–D6 之前镜像，未更新、无 cutover；正式 GHCR 无产物；本轮无 UI/浏览器/生产验证。

### 2026-12-19 02:45 · C6/C7 隔离本地真实演练与 gateway capabilities race 修复（未提交；隔离本地证据，不提交；不是生产/真实 LLM/独立物理设备验收）

- **测试**：Node 24.22.3 下 `pnpm run check` = **370 tests: 368 pass / 0 fail / 2 skipped**（相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 01:05 节；359 时相对 353 新增 6 见 23:55 节）。两个 skipped 为 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；开启真实 DSH seam 后全量 **370/369 pass / 1 skip**，单独 seam pass 1。
- **演练成分/边界**：云端主 agent 为真实 DSH 0.3 `astronexus-web` profile 进程（真实 gateway/memory/device-provider），由 owner HTTP RPC `session/create`+`session/prompt` 驱动；不是 CLI headless 主 agent，无浏览器。设备为当前 C1 runner 真实进程 + 真实 DSH 0.3 worker `dsh --profile worker` headless；主/worker 模型均为宿主假 Anthropic SSE server，无真实 provider key、非真实 LLM；设备为同机隔离 runner，非独立物理机；未做真实断网、单等待者。演练结束已清理临时容器/网络/卷/DSH_HOME/secret；本地 beta 镜像保留。证据/总报告为隔离本地证据（不提交）。
- **C6 waiter**：全部通过——设备离线时 task 数 0、模型只调用一次 `device_delegate`；上线后只提交一次并完成（一处耗时 online→task 116ms、prompt→task 2170ms，结果 `DEVICE-TASK-OK-20261219`）；abort/timeout(`offlineWaitMs=20000`)/route disable/能力变化（设备 hello 只有 notify、需要 shell）/revoke 均无 task 入队，上线后无迟到 task；timeout 约 20326ms；等待期间 task 表 0、未轮询。
- **gateway capabilities race 修复（未提交）**：`plugin-cloud/gateway/index.js` 的 `hello()` 原先先 `markSeen` 再 `setDeclared/setAllow`，watcher 在 online 事件同步读 routes 会看到旧能力；修复前能力场景设备已声明 notify（需要 shell）仍被提交并完成 task。最小修复把顺序改为 `setLimits → setDeclared → setAllow → markSeen`，新增 gateway 测试 “a hello that changes capabilities becomes online only after the new set is visible”；定向 gateway+waiter 21 pass。
- **C7 原生事件链与简报**：主会话先 tool/result `started subagent agent-1`，原生 `subagent-settled` 带 worker 结果，再到主 agent 结果；`subagent/catalog` 为 external、`childId=taskId`；worker 真实 headless 会话在设备侧，云端主会话不引用 worker session id，无 worker brief 分隔符或 worker system prompt。记忆简报在 objective 之后、`---` 后有界注入，含全局/项目事实与经验，带 `API_KEY`/`Authorization`/`token` 的合成内容均 `[redacted]`，其他项目事实/经验被排除；worker 假模型请求含简报且无原始合成凭据。
- **重要残余/待决策（C7 停止通道）**：stock 云 profile 为 `interrupt:false`，主工具面无 `interrupt_agent`；`workspace/archiveSession(stopActivity:true)` 被接受但未取消外部 device 子代理，task 最终仍 done；`session/cancel` 也不取消后台 device 子代理（DSH 0.3 stop 只遍历本地 `ctx.agents` 后代，外部 provider activation 不在其中）。harness-only 变体（临时 3 处 `interrupt:true`）中，原生 `interrupt_agent` 能取消 device 子代理，task 变 cancelled，迟到 report 被拒（`lease is not live`），主会话无完成结果；但 stock 云端表面当前没有运行中 device 任务的原生停止通道，设备 worker 本地进程是否被终止也未验证。是否启用原生 interrupt 或新增设备下行停止通道待负责人/用户决定；当前 C7 取消仍未验收。
- **记忆简报噪声**：首次成功场景因 memory 插件自动捕获 `skill-catalog`/`time-context` 等消息为 fact，占满 300 token 简报预算，预置 C6/C7 事实未进简报；本次为验证简报临时用 `minMessageChars:1000000` + 提前 seed `event_time` 隔离，问题未修，需产品决策（与 D3 合成 user 来源过滤相关）。
- **未验/未提交边界**：未使用真实 LLM、未用真实独立物理设备、未真实断网；主 agent 非 CLI headless、无浏览器；单等待者；未做生产/GHCR/升级回滚；代码/测试未提交/推送。当前内网 beta 仍为 C6/C7/D3–D6 等更新之前的旧镜像，无 cutover；正式 GHCR 无产物。

### 2026-12-19 04:30 · D1e 真实浏览器遗留项验收（无代码改动；隔离本地证据，不提交）

- **测试/代码**：本次无代码改动，默认测试仍为 **370 tests: 368 pass / 0 fail / 2 skipped**、真实 DSH seam **370/369 pass / 1 skip**；2 个 opt-in skip 仍为 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；未新增 tests。历史 369/359/353/338/329/228 与 23:55/01:05/02:45 快照保留。
- **演练环境/清理**：当前工作树本地 beta 镜像；真实 DSH 0.3 `astronexus-web` + 真实 gateway/permission/device-provider；两台同机隔离当前 C1 runner（真实 DSH worker headless）；主/worker 模型为宿主假 Anthropic SSE（无真实 provider key/真实 LLM）；`permission requestTtlMs=60000` 仅演练；Windows 专用 headless Chrome 经 CDP、真实 owner cookie；用户浏览器未触碰；临时容器/网络/卷/端口/DSH_HOME/Chrome profile 与 owner/设备凭据已清理；证据为隔离本地证据（不提交）。
- **通过项**：1) two-pending/并发：同会话 client1/client2 各一 single，Web 面板显示两条且设备/任务归属正确；批准 client1 后其 grant consumed、client2 仍 pending；拒绝 client2 后 0 pending、历史 2 条，任务 done；console 0。2) 双击/单次：Web 双击只产生 1 个 answer POST（200），single 只 consumed 一次、历史 1 条；worker 第二次 wait 得到 consumed，任务标记 `D1E-WORKER-SINGLE-CONSUMED-ONCE`。3) 并发 answer：5 个并发 owner answer 均 200；仍只有 1 条 single consumed、0 pending、1 条历史；任务同标记；Web 正确。4) expired：60s TTL 后 pending 消失，历史“已过期”，任务 `D1E-WORKER-EXPIRED`；浏览器再 answer 409 `permission request already expired`（预期资源 console error）。5) cancelled：Web 无 owner/取消入口，通过真实设备侧 `permission_cancel` 取消；pending 移除、历史“已取消”、任务 `D1E-WORKER-CANCELLED-REQUEST`；浏览器再 answer 409；设备侧 `cancelledAt/cancelledBy/cancelReason` 为 null、UI 不展示，不影响终态。6) client2 单独：浏览器批准，设备归属 client2，grant/history 无 client1 串台。7) owner-only：匿名与真实设备 token 访问 devices/pending/answer 均 401；证据无原始 token。
- **当前产品边界**：Web 当前没有 owner/取消入口，owner 侧没有取消 pending request 的 API；取消只由真实设备侧 `permission_cancel` 发起。这是当前产品边界，不写成缺陷，也不写成已支持。
- **边界/未验**：同机 runner、假模型、无真实 LLM/真实断网/真实 bash 副作用（“不重复执行”验证到 single 领取层）；owner 会话归档路径的取消表现未验；卡片不显式展示 sessionId（归属由当前会话面板）；非 owner 浏览器路径未做（匿名/设备 token 401 已有测试）；未做可见窗口/移动端/生产入口。
- **状态结论**：D1e 的目标验收项（四种授予、拒绝/撤销、并发、expired/cancelled 终态、client2 归属；另含 owner-only）现已补齐，D1e 勾选完成并保留上述边界；D1 整体与 D1f 不自动勾完成（D1f 仅扩展点、安全审计残余等保留）。当前内网 beta 仍为 C6/C7、D3–D6 等更新之前旧镜像，无 cutover；正式 GHCR 无产物；代码/测试仍未提交。

### 2026-12-19 05:45 · 发布前安全审计与修复（push 前；当时未提交；保留历史；隔离本地证据，不提交）

- **测试/交付**：当前全量 **373 tests: 371 pass / 0 fail / 2 skipped**、真实 DSH seam **373/372 pass / 1 skip**；相对 370 新增 3（M1/M2 的 deployment-baseline 测试）；`deployment-baseline.test.ts` 现 9 tests（M1/M2 新增 3），`bash -n` 通过；历史 370/369/359/353/338/329/228 与 23:55/01:05/02:45/04:30 快照保留。代码/测试/workflow 全未提交。
- **H2 B3 真实契约 bug（确认成立，已修复；真实 owner HTTP 已验证）**：DSH 0.3 `SessionLogSnapshot` 为 `{session, inheritedEventCount, events}`，标题是 `SessionTitleSnapshot` 对象。修复前真实 owner HTTP：list 200 但 title=null；export 500 `SESSION_EXPORT_FAILED`（invalid snapshot）。修复后真实 owner HTTP：list 标题正确；export 200，格式 `astronexus-session-export-v1`、21 events。代码改用 `snapshot.session`、`result.value.title.title`；导出内部字段从 header 改为 session；测试假服务改为真实契约。真实 owner HTTP 验证未重建 Docker 镜像、未做真实 archive/unarchive/delete 冒烟（delete 仍 409 fail-closed）；修复在未提交工作树。
- **H1 本地恢复目录**：已加入根 `.gitignore` 并验证被忽略；本地文件未删除、未读取内容、未提交；不在 public docs 展开目录细节。
- **M1 B6/B7 备份凭据边界**：`backup.sh` 排除卷根 `./.env`、`./.env.*` 以及任意层级 `cordis.patch.yml`（保留 `.credentials*`、`*.key`、`*.pem`）；`restore.sh` 拒绝卷根 `.env`/`.env.*`、任意层级 `cordis.patch.yml` 及原有凭据/密钥。嵌套 `.env`、`notes.env`、`dsh.env`、profile `cordis.yml`、sessions/memory.db 等允许（测试覆盖）。`$DSH_HOME/.env.example` 也会被 `.env.*` 排除；`compose` 宿主 env_file 未 bind 到卷，无需改。
- **M2 B7 活动卷一致性**：`backup.sh` 现在 fail-closed：只要 Docker 容器仍占用 `$DSH_HOME` volume 就 exit 1 并提示先停止 dsh；脚本不替用户停/重启容器，无 `--allow-live` 绕过。备份文档为“停 dsh → 备份 → 确认可读 → 启动 dsh”；只有停止后的卷才称为恢复级一致备份，`memory.db` 仍用 SQLite backup API。残余：未实现 live 文件系统快照；只检测 Docker 容器，不检测宿主直接 writer/竞态；旧存档含 profile 级 `cordis.patch.yml` 会被新 restore 拒绝；Linux bash/tar 行为测试在 Windows skip。
- **M3 Windows 官方 workflow 加固**：`.github/workflows/windows-portable.yml` 拆 build job `portable`（contents: read）与独立 release job（仅 release 有 contents: write，且只在 push `refs/tags/v*` + portable success 时运行；`workflow_dispatch` 只上传 artifact 不发布 Release）；checkout `persist-credentials:false`、`fetch-depth:0`；tag push 校验 `GITHUB_SHA` 是 `origin/main` 祖先（不通过 fail-closed），release 再用 GitHub API 复核远端 tag 仍指向本次 SHA；release job 加 `environment: windows-release`（只是引用，必须在 GitHub 设置 required reviewers，否则不会审批）；第三方 actions 固定完整 commit SHA。未改 cloud-image.yml/core-tests.yml、打包脚本/签名/频道；未运行 Actions/Windows；当前文件未 tracked。**GitHub 侧设置待办**：首个 tag 前配置 `windows-release` Environment 审批、`v*` tag ruleset/protection、main 分支保护（禁止强推/限制创建 tag）；stock Windows Actions 仍可能被未合并 tag 下自带 workflow 绕过检查；cloud-image 仍会被任意 `v*` tag 触发，是否加审批/人工 dispatch 需用户授权。建议发布顺序：先 commit+push main（必须包含加固 workflow）→ 可选 main 手动 workflow_dispatch 预验证（只 artifact）→ 完成 GitHub 保护/审批配置后再打 `v*` tag。**未配置/未运行前不能写成已生效。**
- **发布前只读审查结论**：未发现新的可远程利用的鉴权绕过、DOM XSS 或设备 token 越权；B3 owner 边界、C1 UI 数据/接口边界、gateway capabilities race、D5/D6 来源与任务关联、Windows 下载校验总体成立。M4 C7 停止通道已知（stock 云端不取消设备 worker，建议保留残余/等成熟 agent）；L1 审计写失败仍放行且非防篡改，L2 session list/export 无大小边界，L3 restore 不做成员类型/存档认证（GNU tar 实验未发现直接路径穿越），L4 official 标志只是自报，L5 旧 installer 依赖在线 SHASUMS，L6 `read_only` 断言只证明 bind mount，L7 文档本地路径/公开仓库脱敏与历史清理待用户决定；B6 启动日志带 token 的 owner 登录引导 URL 仍待用户决定。详见 [docs/37](37-D1安全审计记录.md) 第六节；不写成新发现高危或已修。
- **当前边界**：当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；正式 GHCR 无产物；H2 未重建镜像/未做真实 archive-unarchive-delete 冒烟，M3 未运行 Actions/Windows，GitHub 侧保护/审批设置未配置；所有代码/测试/workflow 未提交。验证证据为隔离本地证据（不提交）。

### 2026-12-19 10:45 · post-push 文档同步（HEAD 8b4e522；工作树干净；Actions/Windows portable 成功；仍无 tag/GHCR）

- **提交与工作树**：`84017e7`（feat(core): finish cloud control plane and release hardening）→ `8b4e522`（ci(windows): forward Release switch as bare flag）已推送到 `origin/main`；HEAD = `origin/main` = `8b4e522`。**推送时工作树干净**；本轮 docs 同步改动尚未提交。本轮仅改 docs/README 文本，不改代码/测试/配置/workflow/UI，不提交/推送。
- **测试**：口径不变，默认全量 **373 tests: 371 pass / 0 fail / 2 skipped**、真实 DSH seam **373/372 pass / 1 skip**；相对 370 新增 3 仍为 M1/M2 deployment-baseline；2 skip 仍为 opt-in `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`；历史 370/369/359/353/338/329/228 与 23:55/01:05/02:45/04:30/05:45 快照保留。
- **Actions 实际结果**：core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功；cloud image workflow_dispatch run `50429344953`（`84017e7`）成功但只是 **build-only，没有推 GHCR**；windows portable 首次 dispatch run `50429347618` 失败（workflow 将 `-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复为条件追加裸开关/数组参数后重跑 run `50429772045` 成功（HEAD `8b4e522`）。Windows dispatch 产物为 Actions artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes），unsigned，**没有创建 GitHub Release**。
- **发布/配置状态**：仍无 `v*` tag、正式 GHCR 镜像、Windows 正式 Release；GitHub 侧 `windows-release` required reviewers、`v*` tag ruleset/protection、main 分支保护与 cloud-image 的 `v*` tag 双触发策略仍未确认配置（发布前置，非本轮 docs 可完成）；stock Windows Actions 仍可能被未合并 tag 自带 workflow 绕过检查，cloud-image 是否加审批/人工 dispatch 需用户授权。
- **安全与残余**：H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已随提交推送；M3 的 GitHub 设置待办不变，不能写成已生效。M4 C7 停止通道、L1–L7、B6 启动日志 token URL、C7 stock 停止通道、记忆简报噪声、D1f、D3–D6 产品残余等仍未关闭；不写成已解决。
- **部署/环境状态**：当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；C1/C8 真实部署验收仍待 owner 登录/维护窗口；旧生产仍是 `0.2.1-rc.2`；真实设备未验；公开仓库脱敏与历史处理、`.dsh-recovered` 最终处置、归档补注等仍留给用户决定。验证证据为隔离本地证据（不提交）。

### 线上状态（不要混淆）

- 本仓库**没有** 12-14/15 这批（设备工具、权限插件等；旧同步/聊天壳已归档）的部署与真机验收记录。按「代码与单测完成，线上未确认」处理。
- **0.3 迁移已有内网 beta 预部署，但没有生产 cutover**：仓库已是 `0.3.0-rc.2`，当前内网 beta 仍为旧镜像（新容器、独立网络、新卷、仅 Tailnet 端口 3080；旧生产 `astronexus-cloud` 与旧卷/旧配置/NPM 未动，无 cutover；使用本地 beta 镜像；不含 B3、C1 UI、D3–D6 及本轮安全修复）；旧生产线上仍是 `0.2.1-rc.2`；正式 GHCR 镜像尚未产出、真实设备未验。不能把预部署写成正式上线或生产 cutover。
- **本机 WSL `3080` 的云端预览不是生产部署**：2026-12-18 已切到 D1 新镜像（数据卷保留），两台模拟设备也已用新镜像注册；它们仍只接本机 Docker 网络，不能写成产品化、真机验收或生产部署。真实 E2E 仍不是云端浏览器全流程/真机验收。
- 旧交接记录过 12-11 前后的云端/执行器部署经验（卷同步 profile、OIDC 旁路、token 跟随等）；按 [docs/35](35-完整实施计划.md) B4/B6，OIDC 不再是当前日常登录路径，部署时仍要遵守的是卷/端口/密钥等操作经验，见 §六；不要据此认为最新代码已经上线或重新启用 OIDC 旁路。
- `core/ops/` 不在仓库里；没有它仍可跑测试和 `--dump-config`，但无法在本仓库复现线上构建/部署。其中 `executor-install.sh` 仍是旧 0.2 约定，未随 0.3 修改。

---

## 三、下一步优先级

最新用户决策（2026-12-16）与完整实施顺序以 [docs/35](35-完整实施计划.md) §0、§2–§6 为准，架构定稿见 [docs/34](34-云主交互架构与待办.md)。当前优先级：

1. **A · 清掉旧路线**（A1–A4）：旧客户端引用、云侧旧会话同步、ACP 遗留、当前文档事实修正。旧 `dsh-client` 已归档到 `plugin-client/archive/dsh-client/`；A1/A2/A3/A4 已于 2026-12-17 完成，2026-12-18 继续同步 D1 设备侧/真实 E2E/审计事实。
2. **B · 云端主入口**：0.3 三条验收已通过，代码迁移已在仓库落地，镜像已在本机构建并做容器冒烟；**旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）；剩余生产 cutover 和运行时验收**。用 DSH 原生会话和 Web UI 作为唯一主入口；人的登录改用 DSH owner 登录（方案 A，OIDC 后置）；先做单租户。**2026-12-17 用户决定人的登录/认证暂缓到多租户，本机暂不做反向代理/TLS（B4/B5 暂缓）。**
3. **C · 设备侧 agent**：**C4 已完成**（communicator、gateway RequestBroker/旧请求层、旧 request 任务类型、runner 旧模式已删除；保留 gateway 队列/租约/注册表与 `device_delegate`/device-provider；旧 `agent_*` 当时仍在，D2 已后续退役）。**C1/C2/C8 已实现并提交 `13267cd` 但有真实部署/真机验收缺口**（C1 设备管理 UI 已实现、隔离本地 headless Chrome 真实 Web 验收已通过（真机/生产/非 owner 浏览器未验）；C2 真实 Windows/systemd 未验；C8 部署工具面待重建镜像后验证）；**C6/C7 已实现并随 `84017e7` 提交/推送（HEAD `8b4e522`）**；C6/C7 隔离本地真实演练已通过（限定环境），但真实独立物理机、真实断网、多等待者、真实 LLM、C7 stock 停止通道与记忆简报噪声等残余仍在；C3 的 Windows 便携工作流与打包源码已随 `84017e7` 提交/推送，`8b4e522` 修复 Release 参数后 dispatch run `50429772045` 成功（产物仅 Actions artifact，unsigned，无 GitHub Release）；C5 未做。按 C5/C6/C7 与 docs/35 推进。
4. **D1 · 权限申请**：四类授予存储保留，语义改为设备侧 agent 向云端用户申请额外权限；设计稿见 docs/36（D1a）；D1b/D1c/D1d 已实现并有测试/真实 E2E；**2026-12-18 初验 single/permanent/paragraph/拒绝/仅历史面板；2026-12-19 已用真实 Windows headless Chrome 补验 D1e 遗留项（two-pending/并发、双击/单次、5 并发 answer、expired、设备侧 cancelled、client2、owner-only 均通过；当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API；环境/边界见 [docs/35](35-完整实施计划.md) D1e/F2 与 [docs/37](37-D1安全审计记录.md)）**，D1f 仅扩展点，**D1 整体仍未完全收口**；云端委派审批先不做，只留 `device-provider` 默认关闭的扩展点。当前全量 373 tests: 371 pass / 0 fail / 2 skipped。
5. **E · 客户端**：先 Web；桌面 / 手机壳后置。

当前验收（2026-12-19 10:45 post-push；HEAD=origin/main=8b4e522；推送时工作树干净；本轮 docs 同步改动未提交；Actions core tests run 50429752817 成功（84017e7 的 50429345751 也成功）；本次相对 370 新增 3：M1/M2 deployment-baseline 测试）：Node 24.22.3 下核心 `pnpm run check` = **373 tests: 371 pass / 0 fail / 2 skipped**（两个 skipped 均为默认 opt-in 集成：`device-approval.integration.test.js` 用 `ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1；`subagent-seam.integration.test.js` 用 `ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh` 开启后全量 373/372 pass/1 skip，单跑 pass 1；旧 `dsh-client` 不参与；相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 01:05 节；359 时相对 353 新增 6 见 23:55 节；353 时相对 338 的 15 项见 23:15 节）；本机真实 E2E 已通过（主云端+client1，owner 审批走 HTTP API，非浏览器点击），并已补 Windows Chrome 真浏览器验收（2026-12-18 初验 single/permanent/paragraph/拒绝/仅历史面板；2026-12-19 补验 two-pending/并发、双击/单次、5 并发 answer、expired、设备侧 cancelled、client2、owner-only；证据为隔离本地证据，不提交；边界见 [docs/35](35-完整实施计划.md) D1e/F2 与 [docs/37](37-D1安全审计记录.md)）；B3 仓库侧测试/隔离验证已完成（session-ops owner-only API、唯一会话源、审计/导出/归档与 delete fail-closed、`session/event → episode → reflect` 链路），H2 已通过真实 owner HTTP list/export（list 标题正确、export 200 `astronexus-session-export-v1` 21 events）；未重建包含新包的镜像、未做真实 archive/unarchive/delete 冒烟（delete 仍 409 fail-closed）、真实卷 export/archive、真实 Web 归档未做；C1 设备管理 UI 已实现（Settings → 设备管理，无新增 HTTP 端点或模型工具；隔离本地 headless Chrome 真实 Web 验收已通过（真机/生产/非 owner 浏览器未验））；C6/C7 隔离本地真实演练通过（限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker；假 SSE 模型、无真实 LLM/独立物理机；残余见 docs/35 C6/C7/F2）；内网 beta 预部署仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产未动、无 cutover；真实设备未验）。D1e 剩余边界（owner 会话归档路径取消、卡片 sessionId 展示、非 owner 浏览器、可见窗口/移动端/生产入口、Web 无 owner/取消入口）、设备真机委派、C1/C8 真实部署（隔离 staging 已过）、C1 设备管理 UI 的真机/生产/非 owner 浏览器验证（本地隔离 headless Chrome 验收已通过）、C6/C7 独立物理机/真实断网/多等待者、C7 运行中 device 任务原生停止通道、记忆简报噪声、D3–D6 残余（D3 删除/导出/作用域与产品决策、D4 清单接线、D5 worker 本地 session/按次流水、D6 原生调度真实运行）、B6/B7 真实环境验收（仓库侧材料与隔离演练已完成，B6 启动日志 token 引导 URL 未字面闭合）等仍按 [docs/35](35-完整实施计划.md) §7 执行。

下面 1–6 条是架构定稿与最新拍板之前的旧建议，保留仅作历史，不要据此排任务（其中第 4 条的 0.3 验证已于 2026-12-17 通过，见 [docs/32](32-0.3会话能力与升级验证.md) §八/九）。

1. **权限收口**：段落授予的义务上下文注入（每轮注入「你持有段落权限 X，目的 Y，应在 Z 时结束」）、权限对工具暴露的过滤、权限申请通道/审批 UI 卡片、工具三层解析与缺层诊断。当前权限是模型代问 + 静态 allow 兜底。
2. **设备工具上线验收（旧云端直调路径，已按 docs/35 C4 废弃）**：按 docs/27 末尾更新镜像、云端配置与设备 runner；真实跑通 `device_probe / device_list / device_read / device_exec`，明确 `fs.read` / `shell` 的授予与拒绝路径。
3. **waiter**：设备离线时注册上线订阅，设备回来后自动继续并通知会话；模型只调用一次、不轮询（docs/30 §五）。历史建议；C6 已于 2026-12-18 实现并随后提交/推送，隔离本地真实演练已通过；真实环境仍待验，见前文。
4. **DSH 0.3 验证未收口（2026-12-16 历史观察；2026-12-17 已通过，见 [docs/32](32-0.3会话能力与升级验证.md) §八/九）**：docs/32 当时仍是「待验证」。本机 `.test/v03` 留有 12-15 的 `probe03` 探针残留（`.test/probe03/plugin.js`、会话日志等，不在仓库里），最后一次观察是插件创建了会话并写入一条 system + 一条 user 消息，但三条验收结论没有落入文档，不能算通过。`fnm` 里有 Node 24.22.3，默认仍是 24.22.2（2026-12-16 观察）。
5. **聊天记录上云与界面（已归档）**：docs/31 的旧聊天壳当时用本地 JSONL；把聊天轮次接到云端 `session_*` 表、跨机续聊与 fork 界面这条路线已随 docs/34/35 停止推进。
6. **搁置/明确不做**：工作区 ↔ DSH 会话适配（用户说「之后再说」）；oidc 插件（挂起，且原设计拿不到 HTTP 头）；`theme`/`profile`/设备参考脚本的进一步拆包（已归档，见 docs/24 与 `plugin-cloud/bundle/README.md`）。

---

## 四、当前代码地图

```text
AstroNexus/
├─ core/
│  ├─ packages/
│  │  ├─ domain/                 # @astronexus/dsh-domain：纯 TS，无 DSH 依赖
│  │  │  ├─ memory/ experience/ episode/ executor/ permission/ search/
│  │  │  └─ scope.ts
│  │  ├─ protocol/ schema/       # 占位（schema 冻结不做，见 README）
│  ├─ profiles/
│  │  ├─ astronexus/             # profile 名 astronexus（headless）
│  │  └─ astronexus-web/         # profile 名 astronexus-web（Web）
│  ├─ brand/                     # 图标/manifest 等品牌静态资源
│  ├─ patches/                   # DSH 补丁与冻结版本台账（当前无 .patch）
│  ├─ tests/                     # profile 去 DeepSeek 化等测试
│  └─ ops/                       # 被 gitignore 忽略：本机部署脚本、OIDC/NPM 配置、demo
├─ plugin-cloud/
│  ├─ bundle/                    # 品牌客户端 + cordis.patch.yml 装配清单
│  ├─ gateway/ memory/ reflect/ orchestrate/ workspace/ permission/ session-ops/ device-provider/
│  └─ tests/                     # 跨插件装配 / subagent seam 集成测试
├─ plugin-client/
│  ├─ device/                    # linux / windows 设备脚本与 runner/
│  ├─ device-permission/         # 设备侧权限桥客户端插件
│  ├─ profile-worker/            # profile 名 worker（设备执行器；不装 bundle）
│  ├─ tests/                     # 设备侧权限与 runner 测试
│  └─ archive/dsh-client/        # 已归档的旧本地客户端（会话同步 / 聊天壳）
├─ infra/
│  ├─ docker/                    # Dockerfile / entrypoint / compose / 备份恢复脚本
│  ├─ vendor/dsh/                # 冻结 DSH tarball / SHA256SUMS / 依赖快照
│  ├─ mcp/                       # MCP 能力层说明
│  ├─ scripts/                   # guard 等仓库校验脚本
│  └─ tests/                     # deployment-baseline 等部署基线测试
├─ .github/workflows/            # core tests / cloud image
├─ package.json / pnpm-workspace.yaml / pnpm-lock.yaml   # pnpm workspace 根
├─ tsconfig.json / .dependency-cruiser.cjs               # 类型检查与依赖守卫
├─ .dockerignore / .gitattributes
└─ docs/                         # 文档（含 adr/、archive/、assets/）
```

### 包与职责

| 位置 | 职责 | 对外入口 / 服务 |
|---|---|---|
| `core/packages/domain` | 共享纯逻辑与 SQLite 存储；**不 import `@deepseek-ai/*`** | 被各插件按子路径 import |
| `plugin-cloud/gateway` | 反向连接协议、任务队列/租约、设备注册表、插件注册的设备方法钩子；`RequestBroker`/旧请求层已按 C4 删除 | `astronexusGateway` |
| `plugin-cloud/memory` | 记忆/经验/episode 工具、注入与事件钩子 | `astronexusMemory` + 工具 |
| `plugin-cloud/reflect` | 异步反思 Worker（调 LLM 蒸馏知识/经验） | 无工具，定时/回合结束触发 |
| `plugin-cloud/orchestrate` | D2 后为**空兼容壳**（保留 `astronexus-orchestrate` 行避免旧 profile/patch not found）；旧 `agent_delegate/status/cancel/list`、花名册、审批门已退役 | 不注册任何工具或服务 |
| `plugin-cloud/workspace` | 工作区信任根：目录清单、确定性选根、目标解析与临时授权 | 8 个 `workspace_*` 工具 + `/ws-new` `/ws-root` + `astronexusWorkspaces` |
| `plugin-cloud/permission` | 设备侧权限申请通道：`permission.authorize/wait/context/end/cancel` 设备方法 + owner API；**云端不注册任何权限模型工具**（旧三工具已删除） | `astronexusPermissions` 服务 + 设备方法/owner 路由 |
| `plugin-client/device-permission` | 设备侧权限桥客户端（worker 挂载）：`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer；经 runner 每任务 loopback 桥访问云端 | `@astronexus/dsh-plugin-device-permission`，由 `profile-worker` 挂载 |
| `plugin-cloud/device-provider` | 每台设备一个 subagent provider，把原生 subagent 委派变成设备任务；传来源会话 `originSessionId`，有界记忆简报、设备目录预检/多设备路由、离线 waiter（C6）与默认关闭的 `authorizeDelegation` 扩展点 | 由部署配置按设备挂载，默认不在 bundle patch |
| `plugin-cloud/bundle` | 浏览器品牌/主题、`cordis.patch.yml` 装配清单；设备参考 `runner.mjs` 在 `plugin-client/device/runner/runner.mjs` | bundle 与 `./client` |
| `plugin-client/archive/dsh-client` | 已归档的旧本地客户端（会话同步 + 聊天壳）；只作历史，不参与主验收 | 不适用 |

- 服务名（`astronexusGateway` / `astronexusMemory` / `astronexusWorkspaces` / `astronexusPermissions` 等）集中定义在 `core/packages/domain/executor/services.ts`；提供方与消费方都引用同一常量，新增 DSH 内置服务依赖要补 `plugin-cloud/tests/plugin-wiring.test.ts` 的已知服务表。
- `bundle` 的**品牌代码与设备 runner 归档冻结**；但 `plugin-cloud/bundle/cordis.patch.yml` 仍是插件装配入口，新增插件行改这里。不要把插件代码搬回 bundle。
- 设备 runner 是独立脚本：仓库更新不会自动更新设备上的那一份；D1 后带每任务 loopback 权限桥（worker env 去掉所有 `ASTRO_*` 含设备 token）。

### profile

| 目录 | profile 名 | bundles | 用途 |
|---|---|---|---|
| `core/profiles/astronexus` | `astronexus` | base + headless + bundle | headless 云端/CLI |
| `core/profiles/astronexus-web` | `astronexus-web` | base + web-app + bundle | Web 云端 |
| `plugin-client/profile-worker` | `worker` | base + headless | 设备执行器；无品牌人格、无记忆/反思、禁委派/提问工具 |

---

## 五、必须遵守的设计路线

1. **只保留反向连接**：设备主动拨出；云端不监听设备端口、不主动连设备。出站 ACP 路线已废弃，不要重新启用。
2. **用户客户端只连云端**：本地 agent 作为主入口、聊天壳和无状态后端 agent 的路线已归档。Web、手机、桌面壳都是云端会话的客户端；个人 PC 的桌面安装包可附带可选的本地能力桥，和 UI 同目录但独立进程、独立身份。
3. **云端是唯一交互入口和会话 / 记忆权威**：一个身份、一份历史；设备只做能力端。设备侧的执行会话是分支，不并入云端主会话，也不承载长期记忆。
4. **DSH 仓库基线 0.3、生产 0.2**：仓库代码与镜像定义已迁到 `0.3.0-rc.2`（无 `.patch`），0.3 镜像已在本机构建并做容器冒烟；**旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。升级按 docs/15 §4 checklist，验收/迁移边界见 [docs/32](32-0.3会话能力与升级验证.md)。不要未经说明改动冻结版本，也不要把仓库迁移当成已上线。
5. **插件边界**：插件不 import DSH 包；唯一例外是直接运行在 DSH NEXT 宿主内的 host-only 插件 `plugin-client/client-agent/`（见 docs/15 §3）。`domain/` 不接触 DSH ctx/HTTP；插件入口只做注册与适配，业务算法在 domain。反思异步、不进对话热路径。
6. **记忆/经验分离，工作区是信任根**：知识主动注入、经验按情境检索；工作区清单（`workspace.json`，JSON 非 YAML）只声明可达目录，设备端会再做 `realpath` 与 `ASTRO_ROOTS` 白名单检查；云端清单不是设备上的安全边界。
7. **权限按会话/设备/能力三元组授予**：四种授予与单次失效语义见 docs/30；按 docs/35 §0.6 / D1 与 [docs/36](36-设备侧权限申请通道设计.md)，用途改为设备侧 agent 向云端用户申请额外权限，设备侧执行检查随设备侧 agent 落地；云端委派审批暂不做，只留 `device-provider` 的 `authorizeDelegation` 扩展点（默认关闭）。**C4 已删除** `communicator`、旧云端直调 `device_exec`、`RequestBroker`/请求层与 runner 旧模式；**云端模型不注册任何权限工具**（旧 `permission_request/answer/list` 已删除），不能把模型回答当真人审批。**D1b/D1c/D1d 已实现并有测试/真实 E2E；D1e 2026-12-19 已补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（完成；当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消只由设备侧 `permission_cancel` 发起；边界见 [docs/37](37-D1安全审计记录.md)），D1f 仅扩展点，D1 整体仍未完全收口**；审计与残余见 [docs/37](37-D1安全审计记录.md)。

---

## 六、踩过的坑 / 已知不一致（接手必看）

| 坑 | 真相 |
|---|---|
| ACP 遗留（已清理） | docs/adr/0007 与 docs/23 的决策是「停止部署常驻 ACP 宿主」。2026-12-17 的 A3 已清理 `core/packages/domain/executor/acp.ts`、`runner.mjs` 的 `ASTRO_MODE=acp` 分支及对应测试；C4 又删掉 `capability`/`request` 旧模式，当前 runner 只有 `dsh` 模式，出站 ACP 不是受支持路径。 |
| 插件 import DSH 自己的包 | 独立插件在镜像 `/opt/astronexus/<pkg>` 下从自己路径向上找 `node_modules`，找不到 `@deepseek-ai/*`，启动直接 `failed to import`。插件必须零 DSH 依赖（工具用 JSON Schema 直写、配置自己校验）。 |
| `$DSH_HOME` 是卷 | 卷会遮住镜像里构建期写好的 profile：新插件不出现、旧 patch 改动不生效。entrypoint 每次启动会把镜像烘焙的 profile 配置同步回卷并补挂包；请读 `infra/docker/docker-entrypoint.sh`，别只改镜像假设它会生效。`dsh plugin add` 后卷里的 profile 要重新 add；`remove_bundle` 可能留空 symlink。 |
| 插件搬家后配置行 schema 也搬了 | `agents` / `tokens` 从旧 orchestrator/executor 行归到 `gateway` 行。旧写法不报错，只会「一台设备都注册不上」（tokens 为空 → hello 401；agents 为空 → accepted:false）。改插件归属时配置文件也算重构面。 |
| 可选依赖不能在 apply 时读一次 | 没声明 `inject` 时服务可能还没就绪，结果不是报错而是路由/监听永远不注册（曾出现设备 hello 405）。用 `ctx.inject(["x"], cb)` 表达可选依赖。 |
| Host 丢端口 | 反代（含旧 OIDC 部署）若把 `Host` 改成不带端口，DSH 按 `host:port` 派生的 cookie 名对不上，表现为围栏通过但所有 `/api` 401。反代要显式写 `Host $http_host`。 |
| OIDC 旁路（旧部署经验） | 旧 OIDC 部署里 `/_astronexus/executor/*` 与 `/_astronexus/sync/*` 要各自绕过 OIDC；按 docs/35 B4/B6，OIDC 从当前日常登录路径移除，人的登录改用 DSH owner 登录，sync 路由随 A2 删除。设备通道仍用 bearer device token，不走浏览器 cookie。 |
| 设备通道 405 / 403 / 302 / 401 | 405 = DSH 没这条路由（插件没注册/没激活）；403/302 = 反代 / 旧 OIDC 围栏；401 = 应用层 token 拒绝（正常）。先分清再排错。 |
| 镜像/卷里首屏慢 | 插件清单 URL 可能很长，首屏要 30–45 秒；短时间看到 Loading plugins 不一定是故障。 |
| 目录选择器空白 | `dsh-host-directory-picker-browse` 写死从 `os.homedir()` 起步，容器 `/home/dsh` 为空；镜像里放了 `/home/dsh/workspaces -> /workspace` 软链。 |
| UI 问题不能只看 API | 曾出现 API 全 200 但界面空白；先在真浏览器里复现，开发工具在本地 `core/ops/dev/`（不在仓库）。 |
| 设备 runner 与仓库分离 | `runner.mjs` 是独立脚本；改代码后要手动换设备上的文件。C4 后 runner 只有 `dsh` 模式（`dsh --profile worker`），不再有 `capability` 匹配/请求 `exec`；2026-12-18 又加入 D1 每任务 loopback 权限桥（worker env 去掉所有 `ASTRO_*` 含设备 token、secret redact），以及 C1 配对/rotation/revoke、C2 健康定时、`ASTRO_DSH_ARGS` JSON 数组（node/node.exe 入口在 `--profile` 前）、Windows `.cmd` 拒绝/`windowsHide`/taskkill 进程树、可选文件日志轮转。设备侧 agent 的真实 Windows/systemd 运行仍待验证；C3 Windows 便携 workflow 与打包源码已随 `84017e7` 提交/推送、`8b4e522` 修复后 dispatch run `50429772045` 成功（产物仅 unsigned Actions artifact，无 GitHub Release）；本地 beta ZIP 仍非正式版。 |
| 云端直调设备工具 | **C4 已完成**：`communicator`、gateway 的 `RequestBroker`/请求层、旧 request 任务类型、runner 旧模式已删除；云端模型工具面没有 `device_probe/list/read/exec`，保留 `device_delegate` / device-provider；云端模型也不注册 `permission_*` 工具。设备工具只在设备侧 agent 内调用，云端只把整件事委派；不要基于旧路径继续扩展。 |
| 仓库版本与线上版本不同 | 仓库/镜像定义已是 DSH `0.3.0-rc.2`，**2026-12-18 重建的镜像包含 worker profile**（`/home/dsh/.dsh/profiles/worker` 与源 + device plugin）；旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）。本机 `3080` 预览已于 2026-12-18 切 D1 新镜像、数据卷保留；主云端旧数据卷没有 `profiles/worker` 且不需要。真浏览器 owner 登录、生产部署仍未做。不能把仓库迁移或本机 E2E 当成已上线。 |
| 文档/测试数会漂移 | 旧文档里的「140/154/166/191/197/214/228 测试」「四个 profile」「两个仓库」等是当时状态；以当前命令输出和本文为准（2026-12-18 22:00 为 **338 tests: 336 pass / 0 fail / 2 skipped**，23:15 为 **353 tests: 351 pass / 0 fail / 2 skipped**，23:55 为 **359 tests: 357 pass / 0 fail / 2 skipped**，01:05 为 **369 tests: 367 pass / 0 fail / 2 skipped**，02:45 为 **370 tests: 368 pass / 0 fail / 2 skipped**，04:30 为 **370 tests: 368 pass / 0 fail / 2 skipped**，10:20 当前为 **373 tests: 371 pass / 0 fail / 2 skipped**，Node 24.22.3；两个 skipped 是 opt-in 的 `device-approval.integration.test.js` 与 `subagent-seam.integration.test.js`，B6/B7 的 `deployment-baseline.test.ts` 新增 5 tests，B3 新增 15 tests，C1 UI 客户端 5 + owner list 合约 1）。测试命令：core `pnpm run check`（含 workspace 脚本）；旧 `dsh-client` 测试已归档，不属于主验收。 |
| 工作区测试曾失败 | 2026-12-16 已修：`plugin-cloud/workspace/test/all.mjs` 的夹具传了一个租户名，断言却写成了另一个值。现在应全绿；若再红，先看是不是环境或新改动。 |

部署相关的更多细节（镜像校验 vendor、卷/端口、网络、token 同步等）见 docs/23、docs/33 与本地 `core/ops/`（后者不入仓库）。部署时请照抄现有容器配置，不要凭记忆写端口/卷/网络；不要在业务服务器上装系统包，只重建自己的容器。

---

## 七、常用命令

```bash
# 云端核心全量检查：typecheck + 依赖守卫 + node tests + workspace 脚本测试
pnpm install --frozen-lockfile
pnpm run check

# 旧 dsh-client（会话同步 + 聊天壳）已归档到 plugin-client/archive/dsh-client/，不再作为主验收

# 看 DSH 组合（需要可用的 dsh 0.3.0-rc.2 profile；profile 不在仓库里直接生效）
DSH_HOME=<临时目录> dsh --profile astronexus --dump-config
DSH_HOME=<临时目录> dsh --profile astronexus-web --dump-config
DSH_HOME=<临时目录> dsh --profile worker --dump-config

# 容器部署后（路径/容器名以实际环境为准）
docker logs <container> 2>&1 | grep -iE 'did not activate|failed|error'
docker exec <container> sh -c 'DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config' | grep -E '^- id: astronexus'
```

- 三个 profile 的 `--dump-config` 可在本地临时 `DSH_HOME` 验证；2026-12-18 重建的镜像包含 `astronexus` / `astronexus-web` / `worker` profile（worker 源 + device plugin），主云端旧数据卷不装/不需要 worker（C2 本机模拟设备会复制这份 `profile-worker` 源）。
- `pnpm-lock.yaml` 与 workspace 依赖已经提交；不要未经说明升级 DSH 或其锁定版本。
- 代码修改后除了跑测试，还要看看 `--dump-config` 的组合/插件行是否还在（尤其改了 profile 或 patch 时）。
- `core/ops/demo/up.sh` 等演示脚本在本地忽略目录里；核心测试不依赖它们。

---

## 八、文档地图

| 类别 | 文档 | 说明 |
|---|---|---|
| **当前事实** | **docs/00（本文）** | 接手入口、代码地图、进度与坑 |
| 当前进度与计划 | **docs/34**、**docs/35**、docs/32 | 架构定稿与待办；最新用户决策与完整实施顺序；0.3 验收 |
| 当前设计 | **docs/36**、**docs/37**、docs/30 当前语义、docs/32、docs/33 | 设备侧权限申请（D1b/D1c/D1d 已实现并有测试/真实 E2E；D1e 2026-12-19 已补齐真实浏览器并发/过期/取消/两个 pending/client2 等，D1e 完成；当前边界 Web 无 owner/取消入口、D1f 仅扩展点，D1 未完全收口）；D1 安全审计与残余风险；授予语义；0.3 验收与迁移边界；认证分层（B4/B5 暂缓到多租户） |
| 安装/运维 | docs/23、[infra/docker/README.md](../infra/docker/README.md) | 安装与故障速查；B6/B7 生产 compose、env 示例、备份/恢复、升级/回滚与 C1/C8 配置核对（仓库侧与隔离验证完成；M1/M2 后 deployment-baseline 9 tests；内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）；真实设备未验收、正式 GHCR 镜像尚无产物） |
| 设计依据 | docs/14、15、18、19、20、24、25、26、28、17、16、22、ADR 0001–0008 | 读理由和否决项；部分文件中的路径/包名/命令是当时版本，代码以 §四为准 |
| 历史/已过时 | docs/11（停在 12-05）、docs/13（双仓库拆分）、旧版交接（已被本文覆盖）、docs/28（12-11 体检） | 只当历史参考，不要据此排当前任务 |

读代码前建议先看：本文 §四/§五 → [docs/34](34-云主交互架构与待办.md) → [docs/35](35-完整实施计划.md) → [docs/36](36-设备侧权限申请通道设计.md) → [docs/37](37-D1安全审计记录.md) → `core/packages/domain/executor/services.ts`（服务契约）→ `plugin-cloud/gateway/index.js`（设备方法钩子/队列/租约）→ `runner.mjs`（`dsh` 模式 + 每任务 loopback 权限桥）→ `plugin-client/device-permission/index.js` → `plugin-cloud/permission/index.js` 与 `core/packages/domain/permission/store.ts`。旧 `gateway/requests.js`、communicator 包与 runner 的 request/capability 段已按 C4 删除。

---

## 九、协作约定（沿用之前的用户要求）

1. 自己验证，不要让用户去点；复现 UI 就自己开浏览器。
2. Windows 上用最低权限：不杀用户进程、不改用户配置、只动自己启动的实例；WSL 内可用完整权限。
3. 不要擅自改业务服务器：上面还有别的业务容器，只动自己的云端容器。
4. 文档是指导不是法律；偏离要在文档里写清楚。
5. commit message 与文档只写实现了且验证过的；没验证的写「未验证」。
6. 仓库与部署文档都可能公开，提交前脱敏：不写内网 IP、token、密钥等。
7. 不要为了测试过而改测试语义；改实现或加接缝，并说明原因。
8. 用户偏好中文回复；技术术语保留英文。

---

## 十、一句话当前状态

> 架构已定稿：**云端 DSH 是唯一交互入口、会话与记忆权威；设备只做出站的能力端**（桌面安装包可附带可选的本地能力桥，同目录但分进程、分身份）。仓库云端基线已迁到 `0.3.0-rc.2`（Node `^24.22.3 || >=26.13.1`），镜像已重建并包含 worker profile；**旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover**。**C4 已完成**：`communicator`、gateway 的 `RequestBroker`/旧请求层、旧 request 任务类型、runner 旧模式已删除，云端模型工具面没有设备直调工具，保留 `device_delegate`/device-provider；旧 `agent_*` 已在 D2 退役（`orchestrate` 只留兼容壳）。**提交与 CI**：已推送 `84017e7`（feat(core): finish cloud control plane and release hardening）→ `8b4e522`（ci(windows): forward Release switch as bare flag），HEAD=origin/main=`8b4e522`，推送时工作树干净（本轮 docs 同步改动未提交）；core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功；cloud image workflow_dispatch run `50429344953`（`84017e7`）成功但仅 build、未推 GHCR；windows portable 首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后 run `50429772045` 成功（HEAD `8b4e522`），产物仅 Actions artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes，unsigned），没有创建 GitHub Release。仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub `windows-release` required reviewers、`v*` tag ruleset/protection、main protection、cloud-image `v*` tag 双触发策略仍未确认配置。**C1/C2/C8 已实现并推送但真实部署/真机验收未做**（C1 设备管理 UI 已实现、隔离本地 headless Chrome 真实 Web 验收已通过（真机/生产/非 owner 浏览器未验）；C2 真实 Windows/systemd 未验；C8 部署工具面待重建镜像后验证）；**C6/C7 已实现并推送**、隔离本地真实演练已通过（限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker，假 SSE 模型、无真实 LLM/独立物理设备；C7 stock 停止通道与记忆简报噪声待决策）；M3 的 GitHub 侧设置/审批未配置、不能写成已生效；C3 Windows 便携 workflow dispatch 已运行并产出 unsigned artifact，仍无正式 Release；C5 未做。**D1b/D1c/D1d 已实现并有测试/真实 E2E**；D1e 2026-12-19 真实浏览器遗留项补验完成（two-pending/并发、双击/单次、5 并发 answer、expired、设备侧 cancelled、client2、owner-only；Web 无 owner/取消入口、owner 无取消 pending API 为当前产品边界；D1f 仅扩展点，**D1 整体仍未完全收口**）；当前全量 **373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 的 deployment-baseline 测试；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 01:05 节；359 时相对 353 新增 6 见 23:55 节），真实 DSH seam **373/372 pass / 1 skip**。B3 仓库侧测试/隔离验证完成；H2 真实 owner HTTP list/export 已验证（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），包含新包的镜像重建、真实卷 export/archive、真实 Web 归档、生产旧会话表清理决策仍未做。**2026-12-19 发布前只读安全审查**：未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略，M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固，H1/H2/M1/M2/M3 与 B3 修复已提交/推送；M3 GitHub 侧 required reviewers/ruleset/main 保护与 cloud-image tag 策略未配置，仍不能写成已生效；M4 C7 停止通道、L1–L7、B6 启动日志 token URL 仍未关闭，详见 [docs/37](37-D1安全审计记录.md)。用户决定人的登录/认证暂缓到多租户，本机暂不做反向代理/TLS；云端只调用云端自带工具，设备工具只在设备侧 agent 内调用，跨机工作由云端整件事委派；先做 Web、单租户；本地 agent 主入口、聊天壳、本地会话同步、出站 ACP 和 API 拦截均已归档；公开仓库脱敏与历史处理、`.dsh-recovered` 最终处置、归档补注等仍留给用户决定。最新决策与待办见 [docs/35](35-完整实施计划.md)、[docs/34](34-云主交互架构与待办.md)。
