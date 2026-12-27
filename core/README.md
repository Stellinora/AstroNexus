# AstroNexus Core · 云端 Docker 实现

> **2026-12-20 0.1.0 准备（P0 已合并到 main，未发布）**：云端 DSH 冻结基线已升级到 `0.3.0-rc.4`（`infra/docker/Dockerfile`、compose、bundle `engines.dsh`、`release/cloud.json` 与 vendor 一致），产品发布元数据准备为 `0.1.0` stable 但尚未打 tag/发布；已发布最新仍是 `0.1.0-beta.1`。P0 分支已全部合并，合并后 `pnpm run check` 为 487 / 485 / 0 / 2，两个 opt-in 集成与 rc.4 profile dump 已复跑；真实环境验收见 [release/0.1.0-acceptance.md](../release/0.1.0-acceptance.md)。下方带 2026-12-19 日期的状态块保留为历史。

> 状态（2026-12-19 10:45）：云端 DSH 宿主、插件包、设备连接/设备方法钩子、权限代码与设备侧权限插件在仓库；**交接先读 docs/00**。当前架构见 docs/34，最新决策与实施顺序见 docs/35：仓库云端基线已迁到 DSH `0.3.0-rc.2`，镜像已重建并包含 worker profile；**旧生产线上尚未升级，仍是 `0.2.1-rc.2`，无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。C4 已完成旧直调请求层清理；历史推送 `84017e7`→`8b4e522`；HEAD = `8b4e522` 之后本次提交撤销 Windows workflow 并同步文档（最新提交以 git log 为准）；提交后工作树干净。**用户决定撤销 Windows workflow、搞完云端就停下**：当前 active workflows 仅 **core tests 与 cloud image**；`v*` tag 之后只触发 cloud image，Windows 正式 workflow/Release 暂停；Windows 打包源码保留，手动 headless 构建仍可用 beta 渠道与现有本地脚本。历史事实：Windows portable workflow 曾随 `84017e7` 添加；首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后 run `50429772045` 成功并上传开发/测试 artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes），unsigned，无 GitHub Release；该 workflow 已于 2026-12-19 按用户决定移除，原 `v*` 双触发/Windows release 保护与审批计划为历史/已撤销。历史 Actions：core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功；cloud image workflow_dispatch run `50429344953`（`84017e7`）成功但仅 build、未推 GHCR。云镜像未打 tag、未推 GHCR、无正式发布，仍待发布决定；用户决定 Windows/client 侧工作暂停。C6/C7/D2（C6/C7 隔离本地真实演练通过，限定环境；假模型、同机隔离 runner）、配对默认修复、B6/B7、B3（session-ops）、C1 设备管理 UI、D3–D6 代码/测试、gateway capabilities race 修复、发布前安全修复（H1/H2/M1/M2/M3）、docs 与 Windows 打包/workflow 均已提交/推送。B6/B7 仓库侧与隔离本地验证已完成；正式 GHCR 镜像未产出、真实设备未验、B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实部署验收、C2 真实 Windows/systemd 与真机未完成；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；D3–D6 工程侧验证完成（已随 `84017e7` 提交/推送；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验，C7 stock 停止通道与记忆简报噪声待决策，见 docs/35 §5）；B3 `session-ops`/唯一会话源已做（代码已随 `84017e7` 提交/推送；H2 真实 owner HTTP list/export 已验证（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），包含新包的镜像、真实卷 export/archive 未验）；C3 原 Windows 便携 workflow 已撤销，本地 beta ZIP 不是正式版，当前无 Windows 官方 Release。D1b/D1c/D1d 已实现并有测试/真实 E2E，D1e 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消只由设备侧 `permission_cancel` 发起；边界见 docs/35 D1e/F2 与 docs/37）；D1e 完成；D1f 仅扩展点，D1 整体仍未完全收口。
> **2026-12-19 发布前审查 / post-push**：H2 B3 真实契约 bug 已修复并通过真实 owner HTTP list/export（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略；M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固；H1/H2/M1/M2 与 B3 真实契约修复已提交/推送。M3 Windows workflow 曾加固并随 `84017e7`/`8b4e522` 提交，历史首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后重跑 run `50429772045` 成功（HEAD `8b4e522`），产物仅开发/测试 Actions artifact（unsigned，无 GitHub Release）；该 workflow 已于 2026-12-19 按用户决定撤销，当前 active workflows 仅 core tests 与 cloud image，`v*` tag 之后只触发 cloud image，Windows 正式 workflow/Release 暂停；原 Windows release GitHub 保护/审批与 `v*` 双触发计划未配置、随撤销成为历史，不再作为当前发布前置。发布前只读审查未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；M4 C7 停止通道与 L1–L7/B6 token URL 残余见 docs/37。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；云镜像未打 tag、未推 GHCR、无正式发布，仍待发布决定；HEAD = `8b4e522` 之后本次提交撤销 Windows workflow 并同步文档（最新提交以 git log 为准）；提交后工作树干净。
> 技术栈：TypeScript + Node（ESM / NodeNext）+ pnpm；镜像固定 `node:24.22.3-bookworm-slim`（linux/amd64）与 `@deepseek-ai/dsh@0.3.0-rc.4`；Node 要求 `^24.22.3 || >=26.13.1`。
> 架构依据 docs/14、docs/15；当前包/服务地图、进度与待办以 docs/00 与 docs/35 为准。

> 布局说明：本文件位于 `core/`；未特别标注的仓库路径均相对仓库根。云端插件在 `plugin-cloud/*`，设备侧插件与 `profile-worker` 在 `plugin-client/*`，Docker / vendor / scripts / tests / mcp 在 `infra/`；完整映射见 [docs/38](../docs/38-仓库结构.md)。迁移后已在仓库根运行 `pnpm install --frozen-lockfile` 与 `pnpm run check`（487 tests / 485 pass / 0 fail / 2 skipped）；文中既有测试计数与验证结果为迁移前记录。

## 工程形态

云端只跑一个长期进程：**DSH**。记忆、反思、编排、设备连接与权限是同一进程内独立成包的插件，共享 `ctx` 与一个 SQLite 连接。

```text
DSH 进程（profile: astronexus / astronexus-web）
├─ bundle        装配层：cordis.patch.yml + 空 host 入口（2026-12-27 拆分后只保留装配）
├─ theme         主题/品牌 host 路由 + client 槽位（Web only）
├─ ui            权限面板/设备管理/任务面板/会话删除 client UI（Web only）
├─ temporary-key temporary-key 决策 + model_list/model_select（common）
├─ identity      不可变身份快照 + 可变模式 plan/chat/build（common host + web client）
├─ memory        记忆/经验/episode 工具、注入、事件钩子 → astronexusMemory
├─ reflect       异步反思 Worker：episode → 知识 + 经验
├─ gateway       反向连接、队列/租约、设备注册表、设备方法钩子 → astronexusGateway
├─ orchestrate   空兼容壳（D2 后旧 agent_* 工具、花名册、审批门已退役）
├─ workspace     工作区信任根（8 个工具 + 2 个命令）→ astronexusWorkspaces
├─ permission    设备权限申请设备方法 + owner API（无模型工具）→ astronexusPermissions
├─ session-ops   owner-only 会话运维 API（无模型工具；B3，代码已提交/推送）
└─ domain        纯 TS 内核：存储、schema、检索、流水线算法（禁止 DSH 依赖）
```

- `device-provider` 是独立的可选包：每台设备一个 subagent provider，把 DSH 原生 subagent 委派变成设备任务，由部署配置按设备挂载；已含来源会话、有界记忆简报、设备目录预检/多设备路由、离线 waiter（C6，代码已提交/推送）与默认关闭的 `authorizeDelegation` 扩展点。
- 旧本地客户端已归档到 [`plugin-client/archive/dsh-client/`](../plugin-client/archive/dsh-client)（会话同步 / 聊天壳），不再是入口。设备参考 runner 在 `plugin-client/device/runner/runner.mjs`（已移出 bundle），它是**独立脚本**，改仓库不会自动更新设备上的文件；C4 后只有 `dsh` 模式（旧请求层/capability 模式已删除），并带 D1 的每任务 loopback 权限桥。设备侧权限插件是 `plugin-client/device-permission/`（`@astronexus/dsh-plugin-device-permission`，`plugin-client/profile-worker` 挂载）。C1/C2/C8 的配对/吊销/轮换、健康端点/日志轮转、多设备路由代码已在 `13267cd`，但真实部署/真机验收仍未做；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；C3 Windows 便携 workflow 已做 M3 加固但未 tracked、未运行，GitHub 侧保护/审批设置待配置；C6/C7 代码未提交；B3 session-ops/唯一会话源已做（代码未提交；真实 owner HTTP 冒烟、包含新包的镜像、真实卷 export/archive 未验）。按 docs/35 推进。
- **分层规则**：`domain/` 不接触 DSH ctx/HTTP；插件入口只做注册与适配，不写业务算法；插件**不 import `@deepseek-ai/*`**（独立包在镜像里解析不到 DSH 包，启动会 `failed to import`）。跨插件服务名集中在 `core/packages/domain/executor/services.ts`，`plugin-cloud/tests/plugin-wiring.test.ts` 做装配自检。

## 组件与职责

| 组件 | 位置 | 负责 | 不负责 |
|---|---|---|---|
| **memory 插件** | `plugin-cloud/memory/` | `session/event` 入库、episode、知识/经验工具与注入、boot 快照 | 反思、委派 |
| **reflect 插件** | `plugin-cloud/reflect/` | 定时/回合结束的异步反思、去重、失败重试、经验反馈 | 在线请求、改 schema |
| **orchestrate 插件** | `plugin-cloud/orchestrate/` | D2 后为**空兼容壳**（保留 `astronexus-orchestrate` 行避免旧 profile/patch not found）；旧 `agent_*` 工具/花名册/审批闸门已退役 | 不注册任何工具或服务 |
| **gateway 插件** | `plugin-cloud/gateway/` | 反向协议、队列/租约/注册表、插件注册的设备方法钩子；`RequestBroker`/旧请求层已按 C4 删除 | 派不派/派给谁、记忆 |
| **workspace 插件** | `plugin-cloud/workspace/` | 信任根（`workspace.json`）、确定性选根、工具与 `/ws-new` `/ws-root`、只读服务 | 任务派发、目录同步 |
| **permission 插件** | `plugin-cloud/permission/` | 权限 store（D1c，store v2）、`permission.authorize/wait/context/end/cancel` 设备方法、owner API；**云端不注册任何权限模型工具**（旧三工具已删除） | D1e 真实浏览器并发/过期/取消/两个 pending/client2 已于 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补验（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API；owner 会话归档路径取消等边界见 docs/37）、自动审批范围等残余；owner `/requests` 终态历史与来源会话存在/未归档检查已实现（见 docs/37） |
| **session-ops 插件** | `plugin-cloud/session-ops/` | B3 owner-only `/_astronexus/sessions`（list/export/archive/unarchive/delete/audit，无模型工具）、会话唯一源核对、导出/归档审计；`delete` fail-closed 409，审计 append-only `session_ops_audit`；代码已提交/推送 | 模型工具、真实生产会话删除（DSH 0.3 无删除 API）；真实镜像/owner HTTP 待验 |
| **web-search 插件** | `plugin-cloud/web-search/` | 无 API key、无外部依赖的多引擎 `ctx.web` 搜索 provider（id `multi`，默认 bing + ddg），供内置 `web_search` 使用；云端由 `plugin-cloud/bundle/cordis.patch.yml` 设置 `web.searchProvider: multi`，`web_fetch` 仍走本地 http provider | 注册模型工具（`web_search`/`web_fetch` 契约仍归 DSH `dsh-tool-web`）、DeepSeek 网关、API key |
| **device-permission 插件** | `plugin-client/device-permission/` | 设备侧权限桥客户端：`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer；由 `plugin-client/profile-worker` 挂载 | 云端权限记录、owner API（由 permission 插件提供） |
| **device-provider 插件** | `plugin-cloud/device-provider/` | subagent provider 到设备任务的适配（每设备一实例）：来源会话、有界记忆简报、设备目录预检/多设备路由、离线 waiter（C6，代码已提交/推送）、默认关闭的委派审批扩展点 | 任务队列本身 |
| **domain 内核** | `core/packages/domain/` | 共享纯逻辑、契约、SQLite 存储、检索、权限/会话/执行器算法 | DSH 上下文、HTTP 传输 |
| **bundle** | `plugin-cloud/bundle/` | 云端公共装配 patch、去 DeepSeek 配置；2026-12-27 后只保留装配层 | 主题/UI/temporary-key 代码；设备参考 runner 不在 bundle 内 |
| **web-bundle** | `plugin-cloud/web-bundle/` | Web 专属 preset/关闭项/theme-ui 插入的 bundle 层；用户设置留在 profile patch | 公共插件行；用户 provider/默认模型（在 profile 用户层） |
| **theme** | `plugin-cloud/theme/` | 主题 token、运行时品牌配置/图标、侧栏 `BrandMark`/`BrandName`、标题/favicon/manifest；host 品牌路由 | 权限/设备/任务 UI；非品牌主题的通用 UI |
| **ui** | `plugin-cloud/ui/` | 权限面板、设备管理、任务面板、会话删除菜单（均为 DSH 客户端 slot/contextMenus） | 品牌/主题；设备端 UI |
| **temporary-key** | `plugin-cloud/temporary-key/` | 临时 API key 决策、`model_list`/`model_select` | 签发/吊销/审计（在 gateway） |
| **identity** | `plugin-cloud/identity/` | 不可变会话身份快照、可变模式 `plan`/`chat`/`build`、`/mode` 命令、工具 guard；plan 复用 DSH plan mode | 多租户身份表、权限/审批/模型切换；自动记忆 ingest/reflect 暂停 |
| **设备参考 runner** | `plugin-client/device/runner/runner.mjs` | 设备侧参考实现（独立脚本，不随仓库更新自动同步到设备）；Linux/Windows 部署示例在 `plugin-client/device/{linux,windows}/` | 插件业务逻辑、云端运行时 |
| **旧本地客户端（已归档）** | [`plugin-client/archive/dsh-client/`](../plugin-client/archive/dsh-client) | 旧会话同步与聊天壳，仅作历史 | 当前路线 |
| **协议占位** | `core/packages/{protocol,schema}/` | 占位（`schema` 冻结不做，见其 README） | 运行时代码 |

## 目录

```text
core/                          # 云端 DSH 基座与共享 core 包
├─ packages/
│  ├─ domain/                  # @astronexus/dsh-domain，纯 TS，无 DSH 依赖
│  └─ protocol/ schema/        # 占位（schema 冻结不做）
├─ profiles/
│  ├─ astronexus/              # profile 名 astronexus（headless）
│  └─ astronexus-web/          # profile 名 astronexus-web（Web）
├─ brand/                      # favicon/manifest 等品牌资源
├─ patches/                    # 补丁目录（现有 7 个：0001–0007，台账见 core/patches/README.md）
├─ tests/                      # profile 等 core 级测试
├─ .github/                    # 保留的 core workflow
├─ README.md
├─ DSH.md                      # DSH 宿主、profile 与装配说明
└─ ops/                        # 本地忽略目录（不入仓库）：部署脚本、OIDC/NPM 配置、demo
```

关联目录（不在 `core/` 内，完整映射见 [docs/38](../docs/38-仓库结构.md)）：

```text
plugin-cloud/                  # 云端插件：bundle / web-bundle / theme / ui / temporary-key / identity / memory / reflect / gateway / orchestrate / workspace / permission / session-ops / web-search / device-provider
plugin-client/profile-worker/  # profile 名 worker（设备执行器；不装 bundle）
plugin-client/device/          # Linux/Windows 设备侧示例与打包；runner.mjs
infra/docker/                  # Dockerfile / docker-entrypoint.sh / compose / 备份恢复
infra/vendor/dsh/              # 冻结的 DSH 产物与校验
infra/{scripts,tests,mcp}/     # guard / deployment-baseline 测试 / MCP 说明
```

顶层 `docs/`、`plugin-cloud/`、`plugin-client/` 与 `infra/` 不在 `core/` 内；旧 `dsh-client` 已归档到 [`plugin-client/archive/dsh-client/`](../plugin-client/archive/dsh-client)，旧 `plugins/` 与 `core/plugins/` 的说明已归档到 `docs/archive/`。

## DSH 与 profile

- 版本：仓库代码与镜像定义固定 `@deepseek-ai/dsh@0.3.0-rc.4`；`infra/docker/Dockerfile` 的 `ARG DSH_VERSION` 与 `plugin-cloud/bundle/package.json` 的 `engines.dsh` 是同一个精确版本。**0.3 镜像已在本机构建并做容器冒烟；旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）。** Node 要求 `^24.22.3 || >=26.13.1`（0.3 的 engines）；基础镜像按 digest 固定为 `node:24.22.3-bookworm-slim@sha256:873f586f…`（linux/amd64），`infra/docker/Dockerfile` 支持 `NODE_IMAGE` 可选覆盖、默认仍钉官方 digest，digest 来源与验证边界见其注释。升级必须先过 docs/15 §4 checklist 与 docs/32 的验证记录，不要未经说明升级；`core/patches/` 现有 7 个补丁（0001–0007），台账见 `core/patches/README.md`，Dockerfile 构建时按目录内 `.patch` 循环应用（非 no-op）。
- profile：
  - `astronexus`（`core/profiles/astronexus`）= base + headless + bundle；
  - `astronexus-web`（`core/profiles/astronexus-web`）= base + web-app + bundle + web-bundle；
  - `worker`（`plugin-client/profile-worker`）= base + headless，设备执行器专用，不装 bundle、无品牌人格、无记忆/反思、禁委派与提问工具；挂载 `@astronexus/dsh-plugin-device-permission`。
- 组合顺序：bundle 列表的 patch → profile 自己的 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml` → `--patch`。插件行在 `plugin-cloud/bundle/cordis.patch.yml`，部署级配置（`agents`/`tokens`、provider 等）通常在 `$DSH_HOME/cordis.patch.yml`，两者不要混。
- 插件零 DSH 依赖：工具用 JSON Schema 直写、配置自己校验，服务通过 `inject` 注入；`domain` 只 import Node 内置模块。
- 去 DeepSeek 化：profile/bundle patch 里关掉账号登录、会话上传、插件清单上报、OTLP 遥测、搜索网关、官方 provider 等行，默认模型改指部署自己的 provider（见 docs/23 与 `plugin-client/profile-worker/cordis.patch.yml`）。

## Web

- `astronexus-web` 用于云端界面，默认监听 3080；`astronexus` 用于 headless/CLI。
- 隐私：`plugin-cloud/web-bundle/cordis.patch.yml` 关闭 `session-log-deepseek`；compose 设置 `DSH_TELEMETRY_MODE=DISABLED`、`DSH_TELEMETRY_DISABLED=1`。
- 对外由 Caddy 终结 TLS（`infra/docker/Caddyfile`）；**先做单租户**。人的登录目标是 DSH 自带 owner 登录（0.3 登录链接 / QR 配对；OIDC 后置），生产线上仍在跑旧的登录部署（`0.2.1-rc.2`），0.3 的 owner 登录尚未验收/部署（按 docs/35 B4 收敛）；设备用自己的 bearer token，二者不能互相兼职，见 [docs/33](../docs/33-认证分层.md) 与 docs/35 B4。
- 先做 Web、单租户；多用户、桌面 / 手机壳后置，见 docs/35 E 与 docs/16。

## 当前状态（2026-12-18）

- 仓库云端基线已迁到 `0.3.0-rc.2`。Node 24.22.3 下（以下为迁移前旧布局记录；迁移后复跑见顶部布局说明）`pnpm run check` = **373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节）；typecheck / guard / workspace 全过；两个 skipped 都是默认 opt-in 集成：`plugin-client/tests/device-approval.integration.test.js`（`ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1）与 `plugin-cloud/tests/subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh` 开启后全量 370/369 pass/1 skip，单跑 pass 1）。三个 profile 在本地临时 `DSH_HOME` 的真实 0.3 `--dump-config` 均为 exit 0、0 条 not found 警告。旧 `dsh-client` 测试已归档，不属于主验收。该计数对应 2026-12-19 05:45 本地运行；这些改动已随 `84017e7` 提交并推送（HEAD `8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）。
- 0.3 验证见 docs/32：三条验收通过，仓库已做 API/配置迁移，详见 docs/32 §九。临时 `DSH_HOME` 下真实启动 `astronexus-web` 能打印 URL（无 stderr），但**未做浏览器交互与 owner 登录全流程**；4 个 install-script 包未在终端/沙箱路径验证。
- **0.3 镜像已重建并包含 worker profile**（Docker 守护进程直连 `registry-1.docker.io` 超时，经可达镜像源 `docker.m.daocloud.io` 拉取与默认 digest 一致的基础镜像、用 `NODE_IMAGE` 覆盖 `FROM`）：产物 `astronexus/dsh:0.3.0-rc.2` 内含 Node v24.22.3 / DSH 0.3.0-rc.2，镜像内 `astronexus` / `astronexus-web` 的 `--dump-config` 均 0 条 not found，`DSH_PROFILE=astronexus-web` 容器 5 秒内启动、根路径返回 HTTP 401（owner 登录门）、日志有 listening 与 owner 登录 URL。镜像包含 `/home/dsh/.dsh/profiles/worker` 与 `/opt/astronexus/profile-worker` 源 + device plugin；**主云端旧数据卷没有 `profiles/worker` 且不需要**，C2 本机模拟设备在自己的 `DSH_HOME` 复制这份源。未做真浏览器/owner 登录闭环；镜像源 digest 与默认值一致但未做 Docker Hub 官方端二次交叉验证。
- **旧生产线上尚未升级，仍是 `0.2.1-rc.2`**；没有生产 cutover。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产 `astronexus-cloud` 与旧卷/旧配置/NPM 未动，无 cutover；真实设备未验）。本仓库不记录生产部署与真机验收；`core/ops/` 仍被忽略，其中 `executor-install.sh` 是旧 0.2 约定且未随 0.3 修改。0.3 的部署模板、env 示例、备份/恢复脚本与运行手册在 [infra/docker/README.md](../infra/docker/README.md)（B6/B7 仓库侧与隔离本地验证已完成，正式 GHCR 镜像尚无产物；B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合，待用户决定；`core/ops` 的本地 B6/B7 修复被 gitignore 无法随普通提交）。
- 已有并带测试的能力：记忆/经验/反思、工作区信任根、反向长轮询与租约、四种授予的权限存储（D1c store v2）、设备权限申请云侧 API/面板代码与设备侧 loopback 桥/`device-permission` 插件。
- **C4 已完成**：旧 `communicator` 包、gateway 的 `RequestBroker`/请求层、旧 request 任务类型、runner 旧模式已删除；云端模型工具面没有 `device_probe/list/read/exec`，保留 `device_delegate`/device-provider。**C1/C2/C8 代码已在 `13267cd`**：设备身份/配对/吊销/轮换、健康端点/日志轮转、多设备路由与预检；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实部署/真机验收仍未做；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）。**C6/C7 已实现并已提交/推送**；**D2 已把旧 `agent_*` 从云端工具面移除**（代码已提交/推送；本地 beta 镜像 staging 已验证镜像内 headless/web/worker `--dump-config` 无 `agent_*`、原生 `subagent`/`device_delegate` 存在，正式 GHCR 镜像未产出、3080 旧栈未重建、Web 运行期工具清单未抓取）。
- 权限：四种授予存储与设备权限申请云侧/设备侧代码已完成（设计见 docs/36），**云端不注册任何权限模型工具**；D1b/D1c/D1d 有测试与真实 E2E，**D1e 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API；边界见 docs/35 D1e/F2 与 docs/37）**，事务竞态、自动审批范围、D1f 仅扩展点等残余；owner `/requests` 终态历史与来源会话存在/未归档检查已实现，见 docs/37；C6/C7 隔离本地真实演练通过（限定环境；代码已提交/推送；假模型、同机隔离 runner），**D1 整体未完全收口**。
- 完整清单与文档地图以 docs/00 为准，本 README 不重复维护待办勾选。

## 硬约束

- DSH 版本冻结：仓库基线为 `0.3.0-rc.4`，升级必须走 docs/15 §4 的 checklist，不允许顺手 `pnpm update`；生产线上仍是 `0.2.1-rc.2`。
- 反思异步执行，**不进对话热路径**；写入路径不做 LLM、不做 embedding。
- 知识库（事实类、主动注入）与经验库（过程类、按需检索）分开建模。
- 连接只保留两条：人 → 云端（DSH owner 登录，OIDC 后置）、设备 → 云端（反向长轮询）。云端不连设备，不重新启用出站 SSH/ACP；旧 `acp` 代码已按 docs/35 A3 清理（见交接）。
- 委派只面对统一 `agent_id`；连接差异由 gateway 适配层封装。
- 任务状态统一为 `pending / running / done / failed / cancelled`（后三者为终态）；同一任务同时只有一个有效租约。
- 权限按 `(session, device, capability)` 作用域授予，四类授予与单次失效语义见 docs/30；不是布尔开关。
- 工作区是信任根 + 多设备目录清单（`workspace.json`，JSON 非 YAML）；设备端 `ASTRO_ROOTS` / `realpath` 再检查。
- 插件不 import `@deepseek-ai/*`；唯一例外是 DSH NEXT host-only 插件 `plugin-client/client-agent/`。`domain/` 不依赖 DSH；插件入口不写业务算法。

## 校验

```bash
pnpm install --frozen-lockfile
pnpm run check                                   # typecheck + 依赖守卫 + node tests + workspace 脚本测试
docker compose -f infra/docker/compose.yml config

# DSH 组合（在镜像/已安装 profile 的环境里；不启动、不调模型）
node --version                                   # 24.22.3（0.3 的 engines 为 ^24.22.3 || >=26.13.1）
dsh --version                                    # 0.3.0-rc.4
DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config
DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --no-open --port 3080
```

`core/ops/` 仍被 `.gitignore` 忽略（旧 0.2 脚本、OIDC/NPM 配置与机器配置不在仓库里）；当前 0.3
部署/备份/恢复/升级回滚材料见 [infra/docker/README.md](../infra/docker/README.md) 与 docs/23。正式镜像尚未由
GHCR 产出，生产部署和真实环境验收未做。
