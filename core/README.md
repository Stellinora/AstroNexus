# AstroNexus Core · 云端 Docker 实现

> 状态（2026-12-18）：云端 DSH 宿主、插件包、设备连接/设备方法钩子、权限代码与设备侧权限插件在仓库；**交接先读 [docs/00](../docs/00-交接-HANDOFF.md)**。当前架构见 [docs/34](../docs/34-云主交互架构与待办.md)，最新决策与实施顺序见 [docs/35](../docs/35-完整实施计划.md)：仓库云端基线已迁到 DSH `0.3.0-rc.2`，镜像已重建并包含 worker profile；**生产线上尚未升级，仍是 `0.2.1-rc.2`，尚未部署**。C4 已完成旧直调请求层清理；C2 本机双设备 Docker 模拟已验证（`3080` 已切 D1 镜像）；D1b/D1c/D1d 已实现并有测试/真实 E2E，D1e 未真浏览器验收、D1f 仅扩展点，D1 整体仍未完全收口。
> 技术栈：TypeScript + Node（ESM / NodeNext）+ pnpm；镜像固定 `node:24.22.3-bookworm-slim`（linux/amd64）与 `@deepseek-ai/dsh@0.3.0-rc.2`；Node 要求 `^24.22.3 || >=26.13.1`。
> 架构依据 docs/14、docs/15；当前包/服务地图、进度与待办以 docs/00 与 docs/35 为准。

## 工程形态

云端只跑一个长期进程：**DSH**。记忆、反思、编排、设备连接与权限是同一进程内独立成包的插件，共享 `ctx` 与一个 SQLite 连接。

```text
DSH 进程（profile: astronexus / astronexus-web）
├─ bundle        主题/品牌客户端（宿主入口是空函数）
├─ memory        记忆/经验/episode 工具、注入、事件钩子 → astronexusMemory
├─ reflect       异步反思 Worker：episode → 知识 + 经验
├─ gateway       反向连接、队列/租约、设备注册表、设备方法钩子 → astronexusGateway
├─ orchestrate   agent_* 4 个工具、花名册、审批门
├─ workspace     工作区信任根（6 个工具 + 2 个命令）→ astronexusWorkspaces
├─ permission    设备权限申请设备方法 + owner API（无模型工具）→ astronexusPermissions
└─ domain        纯 TS 内核：存储、schema、检索、流水线算法（禁止 DSH 依赖）
```

- `device-provider` 是独立的可选包：每台设备一个 subagent provider，把 DSH 原生 subagent 委派变成设备任务，由部署配置按设备挂载。
- 旧本地客户端已归档到 [`archive/dsh-client/`](../archive/dsh-client/)（会话同步 / 聊天壳），不再是入口。设备参考 runner 在 `services/dsh/bundle/src/executor/device-runner/runner.mjs`，它是**独立脚本**，改仓库不会自动更新设备上的文件；C4 后只有 `dsh` 模式（旧请求层/capability 模式已删除），并带 D1 的每任务 loopback 权限桥。设备侧权限插件是 `packages/device-permission/`（`@astronexus/dsh-plugin-device-permission`，profile-worker 挂载）。设备侧 agent 仅在本机双设备 Docker 模拟中跑通（C2 模拟；2026-12-18 两台模拟设备已用新镜像注册；正式服务化/打包/Windows 未完成，C1/C3 未完成），按 [docs/35](../docs/35-完整实施计划.md) C2/C7 迁移。
- **分层规则**：`domain/` 不接触 DSH ctx/HTTP；插件入口只做注册与适配，不写业务算法；插件**不 import `@deepseek-ai/*`**（独立包在镜像里解析不到 DSH 包，启动会 `failed to import`）。跨插件服务名集中在 `packages/domain/executor/services.ts`，`services/dsh/tests/plugin-wiring.test.ts` 做装配自检。

## 组件与职责

| 组件 | 位置 | 负责 | 不负责 |
|---|---|---|---|
| **memory 插件** | `packages/memory/` | `session/event` 入库、episode、知识/经验工具与注入、boot 快照 | 反思、委派 |
| **reflect 插件** | `packages/reflect/` | 定时/回合结束的异步反思、去重、失败重试、经验反馈 | 在线请求、改 schema |
| **orchestrate 插件** | `packages/orchestrate/` | `agent_delegate/status/cancel/list`、按能力路由、花名册、审批闸门 | 队列与传输、执行 |
| **gateway 插件** | `packages/gateway/` | 反向协议、队列/租约/注册表、插件注册的设备方法钩子；`RequestBroker`/旧请求层已按 C4 删除 | 派不派/派给谁、记忆 |
| **workspace 插件** | `packages/workspace/` | 信任根（`workspace.json`）、确定性选根、工具与 `/ws-new` `/ws-root`、只读服务 | 任务派发、目录同步 |
| **permission 插件** | `packages/permission/` | 权限 store（D1c，store v2）、`permission.authorize/wait/context/end/cancel` 设备方法、owner API；**云端不注册任何权限模型工具**（旧三工具已删除） | D1e 真浏览器验收、请求终态历史可见性、自动审批范围等残余（见 [docs/37](../docs/37-D1安全审计记录.md)） |
| **device-permission 插件** | `packages/device-permission/` | 设备侧权限桥客户端：`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer；由 `profile-worker` 挂载 | 云端权限记录、owner API（由 permission 插件提供） |
| **device-provider 插件** | `packages/device-provider/` | subagent provider 到设备任务的适配（每设备一实例） | 任务队列本身 |
| **domain 内核** | `packages/domain/` | 共享纯逻辑、契约、SQLite 存储、检索、权限/会话/执行器算法 | DSH 上下文、HTTP 传输 |
| **bundle** | `services/dsh/bundle/` | 浏览器品牌、设备参考 runner、`cordis.patch.yml` 装配清单 | 插件业务逻辑 |
| **旧本地客户端（已归档）** | [`archive/dsh-client/`](../archive/dsh-client/) | 旧会话同步与聊天壳，仅作历史 | 当前路线 |
| **协议占位** | `packages/{protocol,schema}/` | 占位（`schema` 冻结不做，见其 README） | 运行时代码 |

## 目录

```text
core/
├─ packages/
│  ├─ domain/                  # @astronexus/dsh-domain，纯 TS，无 DSH 依赖
│  ├─ gateway/                 # 入站协议 + 队列/注册表 + 设备方法钩子
│  ├─ memory/ reflect/ orchestrate/ workspace/ permission/ device-provider/ device-permission/
│  └─ protocol/ schema/        # 占位
├─ services/dsh/
│  ├─ bundle/                  # 品牌客户端 + device-runner 参考脚本 + cordis.patch.yml
│  ├─ profile/                 # profile 名 astronexus（headless）
│  ├─ profile-web/             # profile 名 astronexus-web（Web）
│  ├─ profile-worker/          # profile 名 worker（设备执行器；不装 bundle）
│  ├─ brand/                   # favicon/manifest 等品牌资源
│  ├─ Dockerfile / docker-entrypoint.sh
│  └─ tests/                   # 装配、profile、去 DeepSeek 化测试
├─ docker/                     # compose、Caddyfile
├─ patches/ vendor/dsh/ mcp/   # 补丁、冻结 DSH 产物、MCP 说明
└─ ops/                        # 本地忽略目录（不入仓库）：部署脚本、OIDC/NPM 配置、demo
```

顶层 `docs/`、`plugins/` 与 `archive/` 不在 `core/` 内；旧 `dsh-client` 已归档到 [`archive/dsh-client/`](../archive/dsh-client/)。

## DSH 与 profile

- 版本：仓库代码与镜像定义固定 `@deepseek-ai/dsh@0.3.0-rc.2`；`Dockerfile` 的 `ARG DSH_VERSION` 与 `bundle/package.json` 的 `engines.dsh` 是同一个精确版本。**0.3 镜像已在本机构建并做容器冒烟；生产线上仍是 `0.2.1-rc.2`，尚未部署。** Node 要求 `^24.22.3 || >=26.13.1`（0.3 的 engines）；基础镜像按 digest 固定为 `node:24.22.3-bookworm-slim@sha256:873f586f…`（linux/amd64），Dockerfile 支持 `NODE_IMAGE` 可选覆盖、默认仍钉官方 digest，digest 来源与验证边界见 `Dockerfile` 注释。升级必须先过 docs/15 §4 checklist 与 [docs/32](../docs/32-0.3会话能力与升级验证.md) 的验证记录，不要未经说明升级；`core/patches/` 当前没有 `.patch`。
- profile：
  - `astronexus`（`services/dsh/profile`）= base + headless + bundle；
  - `astronexus-web`（`profile-web`）= base + web-app + bundle；
  - `worker`（`profile-worker`）= base + headless，设备执行器专用，不装 bundle、无品牌人格、无记忆/反思、禁委派与提问工具；挂载 `@astronexus/dsh-plugin-device-permission`。
- 组合顺序：bundle 列表的 patch → profile 自己的 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml` → `--patch`。插件行在 `bundle/cordis.patch.yml`，部署级配置（`agents`/`tokens`、provider 等）通常在 `$DSH_HOME/cordis.patch.yml`，两者不要混。
- 插件零 DSH 依赖：工具用 JSON Schema 直写、配置自己校验，服务通过 `inject` 注入；`domain` 只 import Node 内置模块。
- 去 DeepSeek 化：profile/bundle patch 里关掉账号登录、会话上传、插件清单上报、OTLP 遥测、搜索网关、官方 provider 等行，默认模型改指部署自己的 provider（见 docs/23 与 `profile-worker/cordis.patch.yml`）。

## Web

- `astronexus-web` 用于云端界面，默认监听 3080；`astronexus` 用于 headless/CLI。
- 隐私：`profile-web/cordis.patch.yml` 关闭 `session-log-deepseek`；compose 设置 `DSH_TELEMETRY_MODE=DISABLED`、`DSH_TELEMETRY_DISABLED=1`。
- 对外由 Caddy 终结 TLS（`docker/Caddyfile`）；**先做单租户**。人的登录目标是 DSH 自带 owner 登录（0.3 登录链接 / QR 配对；OIDC 后置），生产线上仍在跑旧的登录部署（`0.2.1-rc.2`），0.3 的 owner 登录尚未验收/部署（按 [docs/35](../docs/35-完整实施计划.md) B4 收敛）；设备用自己的 bearer token，二者不能互相兼职，见 [docs/33](../docs/33-认证分层.md) 与 docs/35 B4。
- 先做 Web、单租户；多用户、桌面 / 手机壳后置，见 [docs/35](../docs/35-完整实施计划.md) E 与 docs/16。

## 当前状态（2026-12-18）

- 仓库云端基线已迁到 `0.3.0-rc.2`。Node 24.22.3 下 `cd core && pnpm run check` = **228 tests: 227 pass / 0 fail / 1 skipped**；typecheck / guard / workspace 全过；唯一 skipped 是默认 opt-in 的 `services/dsh/tests/device-approval.integration.test.js`，`ASTRO_DSH03_INTEGRATION=1` 单跑 pass 1。三个 profile 在本地临时 `DSH_HOME` 的真实 0.3 `--dump-config` 均为 exit 0、0 条 not found 警告。旧 `dsh-client` 测试已归档，不属于主验收。
- 0.3 验证见 [docs/32](../docs/32-0.3会话能力与升级验证.md)：三条验收通过，仓库已做 API/配置迁移，详见 docs/32 §九。临时 `DSH_HOME` 下真实启动 `astronexus-web` 能打印 URL（无 stderr），但**未做浏览器交互与 owner 登录全流程**；4 个 install-script 包未在终端/沙箱路径验证。
- **0.3 镜像已重建并包含 worker profile**（Docker 守护进程直连 `registry-1.docker.io` 超时，经可达镜像源 `docker.m.daocloud.io` 拉取与默认 digest 一致的基础镜像、用 `NODE_IMAGE` 覆盖 `FROM`）：产物 `astronexus/dsh:0.3.0-rc.2` 内含 Node v24.22.3 / DSH 0.3.0-rc.2，镜像内 `astronexus` / `astronexus-web` 的 `--dump-config` 均 0 条 not found，`DSH_PROFILE=astronexus-web` 容器 5 秒内启动、根路径返回 HTTP 401（owner 登录门）、日志有 listening 与 owner 登录 URL。镜像包含 `/home/dsh/.dsh/profiles/worker` 与 `/opt/astronexus/profile-worker` 源 + device plugin；**主云端旧数据卷没有 `profiles/worker` 且不需要**，C2 本机模拟设备在自己的 `DSH_HOME` 复制这份源。未做真浏览器/owner 登录闭环；镜像源 digest 与默认值一致但未做 Docker Hub 官方端二次交叉验证。
- **生产线上尚未升级，仍是 `0.2.1-rc.2`**；生产部署尚未进行。本仓库不记录部署与真机验收；`core/ops/` 不在仓库里，其中 `executor-install.sh` 仍是旧 0.2 约定且未随 0.3 修改。
- 已有并带测试的能力：记忆/经验/反思、工作区信任根、反向长轮询与租约、四种授予的权限存储（D1c store v2）、设备权限申请云侧 API/面板代码与设备侧 loopback 桥/`device-permission` 插件。
- **C4 已完成**：`packages/communicator`、gateway 的 `RequestBroker`/请求层、旧 request 任务类型、runner 旧模式已删除；云端模型工具面没有 `device_probe/list/read/exec`，保留 `device_delegate`/device-provider。**C2 仅本机双设备 Docker 模拟已验证**（`3080` 已切 D1 镜像；两台模拟设备已用新镜像注册；正式服务化/打包/Windows 未完成，C1/C3 未完成）。
- 权限：四种授予存储与设备权限申请云侧/设备侧代码已完成（设计见 docs/36），**云端不注册任何权限模型工具**；D1b/D1c/D1d 有测试与真实 E2E，D1e 未真浏览器验收、请求终态历史可见性、来源会话存在性检查、事务竞态、自动审批范围、D1f 仅扩展点等残余见 [docs/37](../docs/37-D1安全审计记录.md)；waiter 仍未完成，**D1 整体未完全收口**。
- 完整清单与文档地图以 [docs/00](../docs/00-交接-HANDOFF.md) 为准，本 README 不重复维护待办勾选。

## 硬约束

- DSH 版本冻结：仓库基线为 `0.3.0-rc.2`，升级必须走 docs/15 §4 的 checklist，不允许顺手 `pnpm update`；生产线上仍是 `0.2.1-rc.2`。
- 反思异步执行，**不进对话热路径**；写入路径不做 LLM、不做 embedding。
- 知识库（事实类、主动注入）与经验库（过程类、按需检索）分开建模。
- 连接只保留两条：人 → 云端（DSH owner 登录，OIDC 后置）、设备 → 云端（反向长轮询）。云端不连设备，不重新启用出站 SSH/ACP；旧 `acp` 代码已按 docs/35 A3 清理（见交接）。
- 委派只面对统一 `agent_id`；连接差异由 gateway 适配层封装。
- 任务状态统一为 `pending / running / done / failed / cancelled`（后三者为终态）；同一任务同时只有一个有效租约。
- 权限按 `(session, device, capability)` 作用域授予，四类授予与单次失效语义见 docs/30；不是布尔开关。
- 工作区是信任根 + 多设备目录清单（`workspace.json`，JSON 非 YAML）；设备端 `ASTRO_ROOTS` / `realpath` 再检查。
- 插件不 import `@deepseek-ai/*`；`domain/` 不依赖 DSH；插件入口不写业务算法。

## 校验

```bash
cd core
pnpm install --frozen-lockfile
pnpm run check                                   # typecheck + 依赖守卫 + node tests + workspace 脚本测试
docker compose -f docker/compose.yml config

# DSH 组合（在镜像/已安装 profile 的环境里；不启动、不调模型）
node --version                                   # 24.22.3（0.3 的 engines 为 ^24.22.3 || >=26.13.1）
dsh --version                                    # 0.3.0-rc.2
DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config
DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --no-open --port 3080
```

`core/ops/` 被 `.gitignore` 忽略，部署脚本与机器配置不在仓库里。具体部署/运维命令见 docs/23 与本地私有环境。
