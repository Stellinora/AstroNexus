# @astronexus/dsh-client-agent

将本机 DSH 宿主接入 AstroNexus 云端，在隔离的本地 Agent 中执行云端委派的任务。

- 一次配对即可让设备在线并接收云端委派。
- 任务在隔离的本地 Agent/session 中执行并回报结果。
- 需要额外权限的工具调用由云端 owner 审批。

安装：DSH Desktop 在 **Plugins → Add plugin** 选择解压后的 `package/` 目录；或运行 `dsh plugin --profile <profile> add <tarball>`。
