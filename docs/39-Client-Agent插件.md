# 39 · Client Agent 插件

`@astronexus/dsh-client-agent`：把本机 DSH 宿主接入云端成为设备，长轮询领取任务并在本地隔离 Agent/session 中执行、回报结果。当前版本 `0.2.0`（`client-v0.2.0`），`private: true`，由 GitHub Release tarball 分发；DSH `^0.3.0-rc.2`（验证 `0.3.0-rc.4`），Node `>=24`。

## 安装

- **DSH Desktop**：下载并解压 tarball 到持久目录，**Plugins → Add plugin** 选择内层 `package/`（不是 `.tgz`）。不要删除或移动该目录及其 `node_modules/`。
- **DSH CLI**：

```bash
dsh plugin --profile <profile> add <persistent-dir>/astronexus-client-<version>.tgz
```

tarball 通过 `bundledDependencies` 自带 `@deepseek-ai/schemastery` 与 `@deepseek-ai/cosmokit`；安装后按 DSH 流程重启目标 profile。用户说明见 [plugin-client/client-agent/README.md](../plugin-client/client-agent/README.md)，发行与资产见 [release/README.md](../release/README.md)。

## 配置

Host `Config` 字段均为 volatile，可由配置页或 profile 配置修改：

| 字段 | 默认 | 说明 |
|---|---|---|
| `cloudBaseUrl` | `""` | 完整设备协议基址，必须包含 `/_astronexus/executor` |
| `pairingCode` | `""` | owner 生成的一次性配对码；配对成功后尝试清除 |
| `allowedRoots` | `[]` | 无云端 `workspaceTarget` 时的本地 fallback 目录 |
| `workingDirectory` | `""` | 无云端 target 时的默认目录 |
| `permissionPreset` | `"workspace-write"` | 云端任务本地 Agent 的 DSH 权限预设；工作区外的写经 sandbox 升级走 owner 审批 |
| `agentPreset` | `""` | 任务 Agent preset；空则用部署默认 |
| `declaredCapabilities` | `[]` | enroll / hello 时公告的额外能力 |
| `approvalPolicy` | `"ask"` | `ask` 走云端 owner 审批；`never` 直接拒绝 |
| `approvalWaitMs` | `60000` | 等待 owner 回答的最长时间 |

Configure 页呈现 `cloudBaseUrl`、`pairingCode`、`allowedRoots`、`workingDirectory`、`declaredCapabilities`、`agentPreset`；`approvalPolicy`、`approvalWaitMs`、`permissionPreset` 经 profile 配置修改。

- `cloudBaseUrl` 示例：`https://cloud.example/_astronexus/executor`。只填主机或根路径会在 `/enroll` 得到 405 / 404。
- 配对：`/enroll` 匿名 POST（`code`、`kind: "dsh"`、`declared`、`maxConcurrency: 1`、`version`）；成功后 token 写入 DSH credentials（键 `astronexus-client-agent/device`）。
- 执行目录：owner 批准的 `workspaceTarget` 优先；无 target 时使用 `allowedRoots` / `workingDirectory` fallback；两者皆空时无 target 任务失败关闭，不自动创建目录。
- 云端 owner 需显式启用委派路由（`route <agent-id> --enable`，必要时 `--primary`），否则模型侧没有 `device_delegate`。

## 升级下发（0.2.0）

- 0.2.0 是首个带 updater 的 client-agent；`0.1.5`/`0.1.6` 没有 updater，不能远程升级，首次升级需手动安装一次。当前运行的 0.2.0 也没有新的 detached bridge；首次进入自升级仍需手动安装一次包含该 bridge 的版本（或由已有 systemd/command helper 完成那一次）。
- 更新协议：`update-wait`（空闲时设备 token 长轮询）、`update-report`/`update-status`（job token），有运行中任务时 drain，不并发更新。
- 发布 manifest v2 使用 Ed25519 分离签名；云端和 helper 都校验精确字节、官方 URL、tarball SHA-256/size、DSH 兼容和最低版本。
- Linux headless 支持两种本地 helper：systemd user 常驻（health auto）或 detached 按需（无 systemd/常驻/开机自启；bridge 在 handoff 后 spawn `once`，用 `host.pid` 停旧宿主、固定 `startArgv` detached 启动新宿主，上报 `restart_pending`）。DSH Desktop 与 Windows 当前 manual-only。
- detached 不依赖 health 新鲜度，依赖 helper `check` 成功（`dshVersion` + pinned key 数量 + `restartAdapter`）；`requestDir` 必须与 client-agent 的 updater dir 对齐。`startArgv`、路径和公钥只来自本地 config，云端不能提供；helper 不读 device token。已有 systemd/command helper 的新鲜 health auto 仍优先。
- 云端 owner API：`/_astronexus/devices/client-releases`、`client-releases-refresh`、`update`、`update-cancel`、`update-status`、`update-audit`；本版没有 owner 升级 UI/CLI。
- 设备列表/SSE 返回安全的 `update` 摘要；不暴露 report token、URL 或命令。
- 0.2.5 增加模型工具 `client_release_list` / `client_update_status` / `client_update_audit` / `client_update` / `client_update_cancel`；写操作需 owner approval，`client_update` 仅 root session。

## 设备协议

`cloudBaseUrl` 下：

| 路径 | 方法 | 鉴权 | 关键 body |
|---|---|---|---|
| `/enroll` | POST | 无（配对码即凭据） | `code`, `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/hello` | POST | Bearer | `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/pull` | POST | Bearer | `capacity: 1`（长轮询，60 秒） |
| `/heartbeat` | POST | Bearer | `leaseId` |
| `/cancel-wait` | POST | Bearer | `leaseId`, `taskId`（服务端上限 10 秒） |
| `/report` | POST | Bearer | `taskId`, `leaseId`, `outcome` |

## 任务执行与审批

- 每个任务创建独立 Agent/session；任务目标作为 user message 提交，等待 `agent.whenIdle()` 与子代理树结束，最后一条 assistant 文本作为结果。
- 任务 `cwd` 经 `realpath` / `stat` 校验：带 `workspaceTarget` 或 `taskGrant` 时以云端授权为准，否则必须落在本地 fallback 内；失败关闭。
- 任务期间发送 heartbeat，并用 `/cancel-wait` 长轮询即时接收 owner 取消；该路由不可用时回退 heartbeat。任务结束清理 Agent 与 watcher。
- 模型凭据：任务带 `provider`/`model` 时，设备本地该 provider 已有可用凭据（`credentials.describe().configured`）就优先使用本地 key，不覆盖；`describe` 失败时按状态未知处理，同样不写临时 key，避免覆盖本地凭据；本地明确没有可用 key 时才临时应用任务 envelope 带来的 `temporaryKey`，任务结束 `unset`。任务内子代理沿用任务凭据，不单独向云端申请 provider/key/model。更新后的临时 key 优先策略在任务执行前检查一次，本地已有 key 时不会写入凭据文件。独立 `device/runner` 路径按 `ASTRO_TASK_API_KEY_ENV` 指向的环境变量判断本地 key；它不读取 DSH 凭据文件，worker profile 的本地凭据是否被覆盖仍取决于 worker 的加载方式。
- 工作区外文件访问：agent 的 `tools/pre-execute` 检查内置文件/文件搜索工具（`read` / `read_image` / `glob` / `grep` / `write` / `edit` / `apply_patch`）。任务 cwd、`allowedRoots` 和平台临时区之外的读取返回 `ask`，经下面的云桥请求 owner；写入仍由 DSH `workspace-write` 沙箱升级触发审批。请求使用 `capability: fs.read|fs.write`、`scope: { paths: [解析后的绝对路径] }`（存在时取 `realpath`），`apply_patch` 汇总全部目标；`glob` / `grep` 省略 `path` 时不触发，显式目标为已存在目录时另带 `scope.pathKinds: { [目录]: "directory" }`，owner 可据此把目录本身加入工作区。任务带 `ro` 的 `workspaceTarget` / `taskGrant` 时，根内 `write` / `edit` / `apply_patch` 也返回 `ask`（`fs.write`），由 owner 决定是否放行；根外写入仍走 DSH 沙箱升级。此守卫只覆盖内置文件/文件搜索工具；`bash` / `run_code` / 插件工具不在内，未在任务中下发的其他设备 workspace roots 也会被视为工作区外。
- 默认 `approvalPolicy: "ask"`：需要审批的工具调用经 `permission.authorize` / `permission.wait` 向云端 owner 申请；只放行 `granted` 且 `kind` 为 `single` / `permanent` / `task`。
- `denied` 映射为 `rejected`；取消、过期、已消费、撤销映射为 `cancelled`；超时、网络失败、未知响应映射为 `unavailable`，均失败关闭。
- 段落授予不在本桥支持范围内：owner 若选段落，设备尽力撤销该授予并失败关闭。`task` 授予由云端按 `taskId` 限制在当前任务，下一次同任务 `authorize` 才会匹配。
- 设备 token 只存在 DSH credentials；普通配置、日志、状态接口都不包含 token 或配对码。状态接口为 owner-only。
- 新版自动声明 `x-astronexus-task-grant`；云端 route 的显式 allow 列表须包含该能力（allow 为空时自动允许全部 declared）。

## 命令

```bash
# 测试
node --test plugin-client/client-agent/tests/*.test.js

# 打包验证产物
node release/scripts/client-release.mjs pack --mode release --out /tmp/client-pack
```
