# @astronexus/dsh-client-agent

将本机 DSH 宿主接入 AstroNexus 云端，在隔离的本地 Agent 中执行云端委派的任务。

- 一次配对即可让设备在线并接收云端委派。
- 任务在隔离的本地 Agent/session 中执行并回报结果。
- 需要额外权限的工具调用由云端 owner 审批。
- Linux headless 可配合独立 updater helper 接收签名升级；Desktop/Windows 仅手动更新。

安装：DSH Desktop 在 **Plugins → Add plugin** 选择解压后的 `package/` 目录；或运行 `dsh plugin --profile <profile> add <tarball>`。

## 升级 helper（Linux headless）

`updater/` 是独立于 DSH 宿主进程的 helper，只使用 job 级 token，不读取 device token。
Linux headless 有两种本地模式：

- 常驻 systemd user helper：需要单独安装为 service，写 `health.json`，健康时公告 auto。
- detached 按需 helper：不需要 systemd、常驻进程或开机/崩溃自启。client-agent 在本地
  config 可用、`restart.adapter == "detached"` 且 helper `check` 成功时，收到更新 job
  后 detached spawn `astronexus-updater once --config <config>`；helper 用本地 `host.pid`
  停旧宿主、校验/下载/安装、用本地固定 `startArgv` detached 启动新宿主，上报
  `restart_pending` 后退出；新宿主自己写新的 `host.pid`。

`startArgv`、路径和公钥只来自本地 config，云端不能提供。`requestDir` 必须与
client-agent 的 `${DSH_HOME:-~/.dsh}/astronexus-updater/requests` 对齐，否则保持
manual。已有 systemd/command helper 的新鲜 health auto 仍优先。安装步骤、detached
配置示例、`host.pid`、首次升级限制和回滚流程见
[`updater/README.md`](updater/README.md)。

**首次进入自升级**：当前运行的 0.2.0 没有新的 updater bridge，不能自己完成第一次
升级；必须手动安装一次包含该 bridge 的版本，或由已有 systemd/command helper 完成那
一次升级。之后才能使用 detached 或常驻 helper 自升级。

client-agent 会公告 `x-astronexus-updater-v1` 和 `x-astronexus-updater-auto` 或
`x-astronexus-updater-manual`（Desktop 额外带 `x-astronexus-updater-desktop`）。
没有可用 helper、DSH 版本无法确定、非 Linux 或 Desktop 时 fail closed 为 manual。
云端 0.2.3 没有 `update-wait` 时自动回退为只 pull，不阻塞现有任务执行。
