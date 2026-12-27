# core/DSH · DSH 宿主、profile 与装配

> **2026-12-19 10:55 更新**：Windows 便携 workflow 已按用户决定撤销；当前 active workflows 仅 core tests 与 cloud image；本次 docs 与 workflow 删除一同提交推送；Windows/client 暂停。下方 10:45 段为移除前记录。
>
> 更新：2026-12-19 10:45。当前代码地图与待办见 docs/00 §四、§三；0.3 迁移与验证边界见 docs/32 §九；D1 安全审计见 docs/37。当前状态：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）。Actions：core tests run `50429345751`/`50429752817` 成功；cloud image workflow_dispatch 成功但仅 build、未推 GHCR；windows portable 首次 dispatch 失败、`8b4e522` 修复后重跑成功（产物仅 Actions artifact `windows-portable-0.1.0-dev`，unsigned，无 GitHub Release）；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 侧保护/审批设置未确认配置。B6/B7 仓库侧与隔离本地验证已完成；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产未动、无 cutover）；正式 GHCR 镜像未产出、真实设备未验、B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实部署/真实模型任务/QR owner 登录仍未做；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）。**D3–D6 工程侧验证完成（已随 `84017e7` 提交/推送；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验，见 docs/35 §5）**。**C6/C7 隔离本地真实演练通过（push 前工作树；代码已随 `84017e7` 提交/推送；限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker；假 SSE 模型、无真实 provider key/真实 LLM；同机隔离；C7 stock 停止通道与记忆简报噪声待决策；gateway hello() capabilities race 已修并新增回归）**。B3 `session-ops`/唯一会话源已做（代码已随 `84017e7` 提交/推送；H2 真实 owner HTTP list/export 已通过（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；包含新包的镜像、真实卷 export/archive 未验）。D2 后旧 `agent_*` 工具已退役、`orchestrate` 只留空兼容壳；D1e 2026-12-19 已补真实 Windows Chrome 遗留项验收（two-pending/并发、双击/单次、5 并发 answer、expired、设备侧 cancelled、client2、owner-only；产品边界 Web 无 owner/取消入口、owner 无取消 pending API）；D1f 仅扩展点，D1 整体未完全收口。

> **布局迁移**：本文件现为 `core/DSH.md`，由原 DSH 服务目录移入。云端插件包在 `plugin-cloud/*`，`profile-worker` 与设备侧在 `plugin-client/*`，Docker / vendor / scripts / tests / mcp 在 `infra/*`；完整旧→新映射见 [docs/38](../docs/38-仓库结构.md)。迁移后已在仓库根运行 `pnpm install --frozen-lockfile` 与 `pnpm run check`（377 tests / 375 pass / 0 fail / 2 skipped）；文中既有测试计数与验证结果为迁移前记录。

云端/执行器只跑一个长期进程（DSH）。插件已经独立成包，bundle 只保留浏览器品牌与装配清单（`plugin-cloud/bundle/`）；设备参考脚本已移到 `plugin-client/device/runner/runner.mjs`。

## 目录

```text
core/
├─ README.md
├─ DSH.md                   # 本文件
├─ profiles/
│  ├─ astronexus/           # profile 名 astronexus：base + headless + bundle
│  │  ├─ package.json
│  │  └─ cordis.patch.yml   # 用户层覆盖（空层写 []）
│  └─ astronexus-web/       # profile 名 astronexus-web：base + web-app + bundle
│     ├─ package.json
│     └─ cordis.patch.yml   # 关闭 session-log-deepseek
├─ brand/                   # favicon / manifest 等
├─ packages/                # domain / protocol / schema（共享 core 包）
├─ patches/
├─ tests/                   # profile 等 core 级测试
└─ .github/                 # 保留的 core workflow
```

不在 `core/` 内的相关目录：

```text
plugin-cloud/bundle/        # 浏览器品牌 + C1 设备管理 settings.section + cordis.patch.yml 装配清单
plugin-cloud/               # memory / reflect / gateway / orchestrate / workspace / permission / session-ops / web-search / device-provider
plugin-cloud/tests/         # plugin-wiring / subagent seam 测试
plugin-client/profile-worker/  # profile 名 worker：base + headless；设备执行器，不装 bundle；含 package.json 与 cordis.patch.yml
plugin-client/device/runner/runner.mjs  # 设备侧参考脚本（独立脚本，不是插件）
plugin-client/device/{linux,windows}/   # 设备侧 systemd 示例与 Windows 安装/便携打包
plugin-client/tests/        # profile-worker / device-approval / device-runner 测试
infra/docker/               # Dockerfile / docker-entrypoint.sh / compose / 备份恢复
infra/{vendor,scripts,tests,mcp}/       # 冻结 DSH 产物 / guard / deployment-baseline 测试 / MCP 说明
```

## 插件

插件已按功能独立成包（见 docs/24）：云端插件包在 `plugin-cloud/<功能>/`，设备侧的 `device-permission` 在 `plugin-client/device-permission/`；每个包自带 `inject` 与 `tests/`，业务算法在 `core/packages/domain/`。服务名只在 `core/packages/domain/executor/services.ts` 定义，装配自检 `plugin-cloud/tests/plugin-wiring.test.ts` 会扫源码与 patch，抓住「inject 了没人提供的服务」或解析不到的模块名。

| 功能 | 入口 | 说明 |
|---|---|---|
| theme | `@astronexus/dsh-bundle`（`.` / `./client`） | 只有客户端 CSS，宿主入口是空函数 |
| memory | `@astronexus/dsh-plugin-memory` | 提供 `astronexusMemory` + 12 个工具 + 2 段提示词 + 事件钩子 |
| reflect | `@astronexus/dsh-plugin-reflect` | 定时/回合结束调 LLM，只有 `inject`，没有工具 |
| gateway | `@astronexus/dsh-plugin-gateway` | `astronexusGateway` + 反向协议、队列/租约/注册表、插件注册的设备方法钩子；旧会话同步路由、出站 `./acp` 入口（A2/A3）与 `RequestBroker`/请求等待方（C4）已清理 |
| orchestrate | `@astronexus/dsh-plugin-orchestrate` | D2 后为空兼容壳（保留 `astronexus-orchestrate` 行避免旧 profile/patch not found）；旧 4 个 `agent_*` 工具/花名册/审批门已退役，不注册工具或服务 |
| workspace | `@astronexus/dsh-plugin-workspace` | 信任根：8 个 `workspace_*` 工具 + `/ws-new` `/ws-root` + `astronexusWorkspaces` |
| permission | `@astronexus/dsh-plugin-permission` | 设备侧权限申请通道：`permission.authorize/wait/context/end/cancel` 设备方法 + owner API；**云端不注册任何权限模型工具**（旧三工具已删除）；`astronexusPermissions` 服务 |
| session-ops | `@astronexus/dsh-plugin-session-ops` | B3 owner-only `/_astronexus/sessions`（list/export/archive/unarchive/delete/audit，无模型工具）；`delete` fail-closed 409；archive/unarchive 走原生 workspaceRegistry；export SHA-256；审计 append-only `session_ops_audit`；代码已提交/推送，真实镜像未验；H2 真实 owner HTTP list/export 已通过（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409） |
| web-search | `@astronexus/dsh-plugin-web-search` | 无 API key、无外部依赖的多引擎 `ctx.web` 搜索 provider（id `multi`，默认 bing + ddg）；云端 bundle patch 把 `web.searchProvider` 指到 `multi`，`fetchProvider: http` 保持不变；模型工具契约仍由 DSH `dsh-tool-web` 拥有 |
| device-permission | `@astronexus/dsh-plugin-device-permission` | 设备侧权限桥客户端（worker 挂载）：`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer；经 runner 每任务 loopback 桥访问云端 |
| device-provider | `@astronexus/dsh-plugin-device-provider` | 每设备一个 subagent provider；由部署配置按设备挂载，默认不在 bundle patch。含来源会话、有界记忆简报、设备目录预检/多设备路由、离线 waiter（C6，代码已提交/推送）与默认关闭的 `authorizeDelegation` 扩展点 |

补充：

- 每个入口只做 `apply(ctx)` 注册；算法与存储在 `core/packages/domain`，插件**不 import `@deepseek-ai/*`**；唯一例外是直接运行在 DSH NEXT 宿主内的 `plugin-client/client-agent/` host-only 插件（原生 Config/Client slot，须声明 `engines.dsh`），见 docs/15 与依赖守卫 `no-dsh-outside-dsh-host`。
- 设备 runner 是独立脚本，现位于 `plugin-client/device/runner/runner.mjs`，**不随仓库更新自动更新到设备**（C4 后只有 `dsh` 模式，旧请求层/capability 模式已删除；D1 增加每任务 loopback 权限桥、worker env 去掉所有 `ASTRO_*` 含 token、secret redact；C1 增加配对/rotation/revoke，C2 增加健康定时、`ASTRO_DSH_ARGS` JSON 数组（node/node.exe 入口在 `--profile` 前）、Windows `.cmd` 拒绝/`windowsHide`/taskkill 进程树、可选文件日志轮转），仍作为独立脚本维护，不拆进插件包目录。
- 出站 ACP 已废弃；遗留的 `runner.mjs` `ASTRO_MODE=acp` 分支、`core/packages/domain/executor/acp.ts` 及测试已于 2026-12-17 按 docs/35 A3 清理（见 docs/00 §六）。C4 之后 runner 只有 `dsh` 模式。

## 组装顺序

1. `dsh.profile.bundles` 的 bundle patch（按列表顺序）
2. profile 自己的 `cordis.patch.yml`
3. `$DSH_HOME/cordis.patch.yml`
4. `--patch <path>`

`plugin-cloud/bundle/cordis.patch.yml` 是插件行装配处（当前有 theme/memory/reflect/gateway/orchestrate/permission/session-ops/web-search 等行，外加使用 `provider: device` 的 `tool-subagent-device`；**旧 communicator 包及其 `device_probe/list/read/exec` 行已随 C4 删除**；`orchestrate` 行在 D2 后只是兼容壳，不注册工具）；其中 `web` 行把搜索 provider 设为 `multi`（`@astronexus/dsh-plugin-web-search` 注册）并保留 `fetchProvider: http`，`web-search-deepseek`/`web-deepseek-api` 仍在同一层关闭。部署级配置（`gateway` 行的 `agents`/`tokens`、`device-provider` 实例、provider 密钥环境等）通常在 `$DSH_HOME/cordis.patch.yml`。改插件归属时，配置行 schema 也要跟着改。`$DSH_HOME` 是卷，`infra/docker/docker-entrypoint.sh` 每次启动只补齐 profile 包与缺失的配置文件，不再整份覆盖 profile 的 `cordis.patch.yml`（用户/Web UI 层）；镜像管理的 Web 专属行在 `@astronexus/dsh-web-bundle`。

0.3 起，Web 专属的关闭项和五个 `preset-*`（standard/chat/ptc/minimal/cordis）从公共 bundle 移到 `plugin-cloud/web-bundle/cordis.patch.yml`（`@astronexus/dsh-web-bundle`）；公共 bundle 仍挂在 headless，避免 0.3 Loader 对未命中的 patch 目标报 not found。worker 额外禁用 `agent-team` / `tool-agent-team`，并移除 `tool-subagent-list-agents`；标准/ptc preset 的 `tool-plugin-manager` 按原有安全策略保持 `disabled: true`。worker 挂载 `@astronexus/dsh-plugin-device-permission`（`plugin-client/profile-worker/cordis.patch.yml`）。**C1 设备管理 UI（2026-12-18，未提交）**：`plugin-cloud/ui/lib/client.js` 通过 DSH 0.3 原生 `settings.section`（id `astronexus-devices`、order 30、label「设备管理」）注册 Web Settings →「设备管理」，复用现有 owner-only `/_astronexus/devices`，无新增 HTTP 端点或模型工具；不展示 token 明文/hash/provider key；已知限制为导航项静态可见、服务端强制 owner（非 owner 403）。隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；当前内网 beta 镜像不含 C1 UI 与 B3。

## 命令

```bash
dsh --profile astronexus --dump-config
dsh --profile astronexus-web --dump-config
dsh --profile astronexus-web --dump-config | grep astronexus-session-ops
dsh plugin --profile astronexus-web add ./plugin-cloud/bundle
dsh --profile astronexus-web --no-open --port 3080
```

（`dsh` 与 profile 需要按 docs/23 安装；不要在仓库里凭记忆直接启动。`infra/docker/Dockerfile` 会把 `session-ops` 加入 `astronexus` 与 `astronexus-web` 两个 profile，并在 `composed-web.yml` 中校验 `astronexus-session-ops` 行；`infra/docker/docker-entrypoint.sh` 的补挂包列表也包含它。）

## 约束

- 版本由 `infra/docker/Dockerfile` 的 `ARG DSH_VERSION` 与 `plugin-cloud/bundle/package.json` 的 `engines.dsh` 锁定为同一精确版本：**仓库/镜像定义已是 `0.3.0-rc.4`（2026-12-20 从 `0.3.0-rc.2` 升级，见 docs/15 §十；旧 `0.3.0-rc.2` / `0.2.1-rc.2` tarball 保留作回滚），0.3 镜像已在本机构建并做容器冒烟；旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。Node 要求 `^24.22.3 || >=26.13.1`；基础镜像固定为 `node:24.22.3-bookworm-slim@sha256:873f586f…`（linux/amd64，`infra/docker/Dockerfile` 支持 `NODE_IMAGE` 可选覆盖），digest 来源与验证边界见其注释。`core/patches/` 现有 7 个补丁（0001–0007），台账见 `core/patches/README.md`；Dockerfile 构建时按目录内 `.patch` 循环应用（非 no-op）。
- 当前测试（Node 24.22.3；以下为迁移前旧布局记录，迁移后已在仓库根复跑）：**373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节）；两个 skipped 是 opt-in 的 `plugin-client/tests/device-approval.integration.test.js`（`ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1）与 `plugin-cloud/tests/subagent-seam.integration.test.js`（`ASTRO_DSH03_CLI=/tmp/dsh-0.3-install/bin/dsh` 开启后全量 373/372 pass/1 skip，单跑 pass 1）。该计数对应 2026-12-19 05:45 本地运行；这些改动已随 `84017e7` 提交并推送（HEAD `8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）。
- 镜像内已验证 `astronexus` / `astronexus-web` 的 0.3 `--dump-config`（均 exit 0、0 条 not found）与 `astronexus-web` 容器启动（5 秒内启动、根路径 401 owner 登录门、日志有 owner 登录 URL）；**2026-12-18 重建的镜像包含 worker profile**（`/home/dsh/.dsh/profiles/worker` 与 `/opt/astronexus/profile-worker` 源 + device plugin），主云端旧数据卷没有 `profiles/worker` 且不需要；C2 模拟设备在自己的 `DSH_HOME` 复制这份源。未做真浏览器/owner 登录闭环；未部署生产。
- 升级或 patch 前先读 `docs/15-DSH依赖策略.md`；0.3 验证见 docs/32，升级顺序见 docs/35 §3。当前 `core/ops/executor-install.sh` 仍是旧 0.2 约定（不在仓库、未随 0.3 修改）。
- 插件入口不写反思、归一化、存储算法。
- profile 现在是：`core/profiles/astronexus/`、`core/profiles/astronexus-web/`，以及设备执行器的 `plugin-client/profile-worker/`。
