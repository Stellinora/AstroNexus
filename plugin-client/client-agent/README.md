# @astronexus/dsh-client-agent

将本机 DSH 宿主接入 AstroNexus 云端，在隔离的本地 Agent 中执行云端委派的任务。

- 一次配对即可让设备在线并接收云端委派。
- 任务在隔离的本地 Agent/session 中执行并回报结果。
- 需要额外权限的工具调用由云端 owner 审批。
- Linux headless 可配合独立 updater helper 接收签名升级；Desktop/Windows 仅手动更新。

安装：DSH Desktop 在 **Plugins → Add plugin** 选择解压后的 `package/` 目录；或运行 `dsh plugin --profile <profile> add <tarball>`。

## 升级 helper（Linux headless）

`updater/` 是独立于 DSH 宿主进程的 helper，需要单独安装为 systemd user service；不能
由插件自己替换/重启宿主。它只使用 job 级 token，不读取 device token。安装步骤、本地
配置字段、固定公钥文件、systemd unit 模板和回滚流程见
[`updater/README.md`](updater/README.md)。发布 tarball 内包含 `package/updater/`，可
复制到持久目录后按该说明 bootstrap。

client-agent 会公告 `x-astronexus-updater-v1` 和 `x-astronexus-updater-auto` 或
`x-astronexus-updater-manual`（Desktop 额外带 `x-astronexus-updater-desktop`）。
没有新鲜/健康的 helper、DSH 版本无法确定、非 Linux 或 Desktop 时 fail closed 为
manual。云端 0.2.3 没有 `update-wait` 时自动回退为只 pull，不阻塞现有任务执行。
