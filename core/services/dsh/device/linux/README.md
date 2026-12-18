# Linux 设备 runner 服务示例（systemd）

本目录是设备侧 runner 的 **Linux 无头常驻示例**，不是安装器。它用 systemd 拉起并监督
`runner.mjs`；每一台设备仍按自己的 Node/DSH 安装环境调整路径。Windows 登录计划任务和安装器
在 `../windows/`，二者互不依赖。

## 文件

| 文件 | 用途 |
|---|---|
| `astronexus-device-runner.service` | systemd unit：专用用户、重启策略、状态/日志目录、基础沙箱 |
| `device.env.example` | `/etc/astronexus/device.env` 示例，只有占位符，没有真实 token/provider key |

## 路径约定

| 路径 | 内容 | 所有者/权限 |
|---|---|---|
| `/opt/astronexus/device/runner.mjs` | 部署的 runner（仓库里的 `bundle/src/executor/device-runner/runner.mjs`） | root:root，只读 |
| `/etc/astronexus/device.env` | 环境配置（URL、身份、根目录、日志等） | root:root 0600 |
| `/var/lib/astronexus/device.json` | 配对/轮换后的设备身份；由 runner 原子写入，含 token，0600 | `astronexus` 用户 |
| `/var/lib/astronexus/dsh-home/` | `DSH_HOME`，worker profile 与设备权限插件所在处 | `astronexus` 用户 |
| `/var/lib/astronexus/work/` | 默认工作区；`ASTRO_CWD` / `ASTRO_ROOTS` 应指向这里或另一个可写目录 | `astronexus` 用户 |
| `/var/log/astronexus/` | `LogsDirectory`，仅在启用 `ASTRO_LOG_FILE` 时写 runner 日志 | `astronexus` 用户 |
| journal | 默认日志出口（`StandardOutput`/`StandardError` 未被改写） | systemd |

`ASTRO_STATE_FILE` 默认是 `$XDG_CONFIG_HOME/astronexus/device.json`（通常是 `~/.config/...`）；
服务部署建议像示例一样显式写 `/var/lib/astronexus/device.json`，避免把凭据写进系统用户主目录
之外的模糊位置。状态文件存在时优先级最高：配对码、`ASTRO_TOKEN`/`ASTRO_AGENT_ID` 都不会覆盖它。

## 安装步骤（示例）

1. 建专用用户和目录（不要给写权限给其他用户）：

   ```bash
   sudo useradd --system --home-dir /var/lib/astronexus --create-home --shell /usr/sbin/nologin astronexus
   sudo install -d -o astronexus -g astronexus -m 0700 /var/lib/astronexus/work /var/lib/astronexus/dsh-home
   sudo install -d -m 0755 /opt/astronexus/device
   sudo install -m 0644 core/services/dsh/bundle/src/executor/device-runner/runner.mjs /opt/astronexus/device/runner.mjs
   ```

2. 安装 **Node 24.22.3** 与 DSH 0.3（及 `profile-worker`）。unit 的 `ExecStart` 默认写
   `/usr/bin/node`；若 Node 在别处，改成绝对路径，不要让 systemd 依赖登录 shell 的 PATH。
   worker profile 需要按 DSH 的安装方式放进 `DSH_HOME/profiles/worker`，并挂好
   `@astronexus/dsh-plugin-device-permission`（仓库 `core/services/dsh/profile-worker` 与
   `core/packages/device-permission` 是源；安装/升级属于打包项，不在本目录脚本里）。

3. 复制环境示例并填写；文件只对 root 可读。首次可用一次性配对码，启动后从文件删除配对码：

   ```bash
   sudo install -d -m 0755 /etc/astronexus
   sudo install -m 0600 core/services/dsh/device/linux/device.env.example /etc/astronexus/device.env
   sudoedit /etc/astronexus/device.env
   ```

4. 安装并启动 unit：

   ```bash
   sudo install -m 0644 core/services/dsh/device/linux/astronexus-device-runner.service \
     /etc/systemd/system/astronexus-device-runner.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now astronexus-device-runner
   sudo journalctl -u astronexus-device-runner -f
   ```

5. 验证：日志出现 `registered as <agentId> ...`，云端 owner/CLI 设备列表里该设备在线且版本
   为 runner 上报值；委派一个任务后 `journalctl` 能看到任务日志。设备健康每
   `ASTRO_HEALTH_INTERVAL_MS` 上报一次，空闲和长任务期间都在线，不依赖任务租约心跳。

## 行为与限制

- **监督范围**：systemd 负责进程存活与重启。runner 自身仍是任务串行执行、逐任务拉起
  `dsh --profile <ASTRO_DSH_PROFILE>`（或 `node <ASTRO_DSH_ARGS 首项> --profile <ASTRO_DSH_PROFILE> ...`）
  的模型；unit 不实现多任务并发或设备目录管理。
- **退出码 2 不重启**：环境/JSON 参数错误、无效 token、被吊销设备会以 2 退出
  （`RestartPreventExitStatus=2`），避免把坏配置或已吊销设备打成重启风暴。503/超时等
  运行期错误由 runner 内部重试，进程异常退出则由 `Restart=on-failure` 拉起。
- **停止**：`systemctl stop` 给 runner SIGTERM；runner 停止健康定时器并终止当前 worker，
  `KillMode=mixed` 在超时后清理剩余 cgroup。租约到期由云端回收，不靠本机保存。
- **日志**：默认只写 stderr/journal。设置 `ASTRO_LOG_FILE` 后额外写本地文件：按
  `ASTRO_LOG_MAX_BYTES`（默认 5 MiB）在写前轮转，保留 `ASTRO_LOG_KEEP`（默认 3）份
  （`runner.log.1` ...），POSIX 下文件 0600；日志经过设备 token、配对码、bridge secret 和
  常见 provider key 环境值的 redact。轮转不写 token/provider key，也不会把 worker 环境打印
  出来。文件路径不可写时只关闭文件镜像，runner 继续走 stderr/journal。
- **健康**：`POST /_astronexus/executor/health`，与 `pull`/`heartbeat` 使用同一个设备 bearer
  鉴权；请求体只有 `version`/`status`/`taskId`/`taskStartedAt`/`uptimeMs`，不携带 token、
  不建立租约。gateway 记录 `lastSeenAt`、版本和当前任务摘要，是否在线仍由 stale 窗口判定。
- **凭据轮换**：token 轮换由 runner 顶层统一处理并以原子方式写入状态文件再切换；worker 与
  权限桥只拿到 task-scoped bridge secret，设备 token 不进入 worker env/请求体/回包。
- **工作区权限**：unit 以 `astronexus` 用户运行，`ASTRO_ROOTS` 内的目录需要该用户可写；
  `ProtectSystem=full` 只读挂载 `/usr`、`/boot`、`/etc`，若工作区不在 `/var` 下且工具需要写
  其他路径，用 `ReadWritePaths=` 显式放行。需要 root 的本地工具不应由这个服务直接跑。
- **本目录不做**：自动安装/升级、签名校验、配对 UI、反向代理/TLS、Windows 计划任务。
  这些属于 C3 打包与部署配置；不要把示例里的占位符当真值提交。
