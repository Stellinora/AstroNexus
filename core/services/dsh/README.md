# services/dsh · DSH 宿主、profile 与装配

> 更新：2026-12-18。当前代码地图与待办见 [docs/00](../../../docs/00-交接-HANDOFF.md) §四、§三；0.3 迁移与验证边界见 [docs/32](../../../docs/32-0.3会话能力与升级验证.md) §九；D1 安全审计见 [docs/37](../../../docs/37-D1安全审计记录.md)。

云端/执行器只跑一个长期进程（DSH）。插件已经独立成包，bundle 只保留浏览器品牌、设备参考脚本与装配清单。

## 目录

```text
services/dsh/
├─ profile/                 # profile 名 astronexus：base + headless + bundle
│  ├─ package.json
│  └─ cordis.patch.yml      # 用户层覆盖（空层写 []）
├─ profile-web/             # profile 名 astronexus-web：base + web-app + bundle
│  ├─ package.json
│  └─ cordis.patch.yml      # 关闭 session-log-deepseek
├─ profile-worker/          # profile 名 worker：base + headless；设备执行器，不装 bundle
│  ├─ package.json
│  └─ cordis.patch.yml      # worker 人格、去 DeepSeek 化、禁委派/工作流工具
├─ bundle/
│  ├─ lib/ locale/          # 浏览器品牌（client CSS + locale）；宿主入口 lib/index.js 是空函数
│  ├─ src/executor/device-runner/runner.mjs   # 设备侧参考脚本（独立脚本，不是插件）
│  ├─ cordis.patch.yml      # 本部署装配清单：插入 astronexus-* 行、关闭 DeepSeek 集成
│  └─ tests/                # 跨插件/设备脚本测试
├─ brand/                   # favicon / manifest 等
├─ tests/                   # profile / plugin-wiring / 去 DeepSeek 化测试
├─ Dockerfile
└─ docker-entrypoint.sh
```

## 插件

插件已按功能独立成包（见 docs/24），每个包自带 `inject` 与 `tests/`；业务算法在 `core/packages/domain/`。服务名只在 `packages/domain/executor/services.ts` 定义，装配自检 `tests/plugin-wiring.test.ts` 会扫源码与 patch，抓住「inject 了没人提供的服务」或解析不到的模块名。

| 功能 | 入口 | 说明 |
|---|---|---|
| theme | `@astronexus/dsh-bundle`（`.` / `./client`） | 只有客户端 CSS，宿主入口是空函数 |
| memory | `@astronexus/dsh-plugin-memory` | 提供 `astronexusMemory` + 12 个工具 + 2 段提示词 + 事件钩子 |
| reflect | `@astronexus/dsh-plugin-reflect` | 定时/回合结束调 LLM，只有 `inject`，没有工具 |
| gateway | `@astronexus/dsh-plugin-gateway` | `astronexusGateway` + 反向协议、队列/租约/注册表、插件注册的设备方法钩子；旧会话同步路由、出站 `./acp` 入口（A2/A3）与 `RequestBroker`/请求等待方（C4）已清理 |
| orchestrate | `@astronexus/dsh-plugin-orchestrate` | 4 个 `agent_*` 工具 + 花名册 + 审批门 |
| workspace | `@astronexus/dsh-plugin-workspace` | 信任根：6 个 `workspace_*` 工具 + `/ws-new` `/ws-root` + `astronexusWorkspaces` |
| permission | `@astronexus/dsh-plugin-permission` | 设备侧权限申请通道：`permission.authorize/wait/context/end/cancel` 设备方法 + owner API；**云端不注册任何权限模型工具**（旧三工具已删除）；`astronexusPermissions` 服务 |
| device-permission | `@astronexus/dsh-plugin-device-permission` | 设备侧权限桥客户端（worker 挂载）：`permission_ask/wait/cancel/end` 显式工具、`permission.context` 段落义务注入、DSH 0.3 `approval/request` answerer；经 runner 每任务 loopback 桥访问云端 | 
| device-provider | `@astronexus/dsh-plugin-device-provider` | 每设备一个 subagent provider；由部署配置按设备挂载，默认不在 bundle patch |

补充：

- 每个入口只做 `apply(ctx)` 注册；算法与存储在 `packages/domain`，插件**不 import `@deepseek-ai/*`**（依赖守卫 `no-dsh-outside-dsh-host` 与镜像路径共同约束，见 docs/15）。
- 设备 runner 是独立脚本，**不随仓库更新自动更新到设备**；它仍在本点维护（C4 后只有 `dsh` 模式，旧请求层/capability 模式已删除；D1 增加每任务 loopback 权限桥、worker env 去掉所有 `ASTRO_*` 含 token、secret redact），不拆进 `packages/*`。
- 出站 ACP 已废弃；遗留的 `runner.mjs` `ASTRO_MODE=acp` 分支、`domain/executor/acp.ts` 及测试已于 2026-12-17 按 [docs/35](../../../docs/35-完整实施计划.md) A3 清理（见 docs/00 §六）。C4 之后 runner 只有 `dsh` 模式。

## 组装顺序

1. `dsh.profile.bundles` 的 bundle patch（按列表顺序）
2. profile 自己的 `cordis.patch.yml`
3. `$DSH_HOME/cordis.patch.yml`
4. `--patch <path>`

`bundle/cordis.patch.yml` 是插件行装配处（当前有 theme/memory/reflect/gateway/orchestrate/permission 等行，外加使用 `provider: device` 的 `tool-subagent-device`；**communicator 包及其 `device_probe/list/read/exec` 行已随 C4 删除**）；部署级配置（`gateway` 行的 `agents`/`tokens`、`device-provider` 实例、provider 密钥环境等）通常在 `$DSH_HOME/cordis.patch.yml`。改插件归属时，配置行 schema 也要跟着改。`$DSH_HOME` 是卷，entrypoint 每次启动会把镜像烘焙的 profile 配置拷回并补挂包。

0.3 起，Web 专属的关闭项和五个 `preset-*`（standard/chat/ptc/minimal/cordis）从 bundle 移到 `profile-web/cordis.patch.yml`；bundle 仍挂在 headless，避免 0.3 Loader 对未命中的 patch 目标报 not found。worker 额外禁用 `agent-team` / `tool-agent-team`，并移除 `tool-subagent-list-agents`；标准/ptc preset 的 `tool-plugin-manager` 按原有安全策略保持 `disabled: true`。worker 挂载 `@astronexus/dsh-plugin-device-permission`（`profile-worker/cordis.patch.yml`）。

## 命令

```bash
dsh --profile astronexus --dump-config
dsh --profile astronexus-web --dump-config
dsh plugin --profile astronexus-web add ./bundle
dsh --profile astronexus-web --no-open --port 3080
```

（`dsh` 与 profile 需要按 docs/23 安装；不要在仓库里凭记忆直接启动。）

## 约束

- 版本由 `Dockerfile` 的 `ARG DSH_VERSION` 与 `bundle/package.json` 的 `engines.dsh` 锁定为同一精确版本：**仓库/镜像定义已是 `0.3.0-rc.2`，0.3 镜像已在本机构建并做容器冒烟；生产线上仍是 `0.2.1-rc.2`，尚未部署**。Node 要求 `^24.22.3 || >=26.13.1`；基础镜像固定为 `node:24.22.3-bookworm-slim@sha256:873f586f…`（linux/amd64，Dockerfile 支持 `NODE_IMAGE` 可选覆盖），digest 来源与验证边界见 Dockerfile 注释。`core/patches/` 当前没有 `.patch`。
- 镜像内已验证 `astronexus` / `astronexus-web` 的 0.3 `--dump-config`（均 exit 0、0 条 not found）与 `astronexus-web` 容器启动（5 秒内启动、根路径 401 owner 登录门、日志有 owner 登录 URL）；**2026-12-18 重建的镜像包含 worker profile**（`/home/dsh/.dsh/profiles/worker` 与 `/opt/astronexus/profile-worker` 源 + device plugin），主云端旧数据卷没有 `profiles/worker` 且不需要；C2 模拟设备在自己的 `DSH_HOME` 复制这份源。未做真浏览器/owner 登录闭环；未部署生产。
- 升级或 patch 前先读 `docs/15-DSH依赖策略.md`；0.3 验证见 docs/32，升级顺序见 [docs/35](../../../docs/35-完整实施计划.md) §3。当前 `core/ops/executor-install.sh` 仍是旧 0.2 约定（不在仓库、未随 0.3 修改）。
- 插件入口不写反思、归一化、存储算法。
- profile 现在是三个目录：`profile/`、`profile-web/`、`profile-worker/`。
