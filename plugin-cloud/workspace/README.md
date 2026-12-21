# @astronexus/dsh-plugin-workspace

工作区 = 身份 + 多个根。云端自动建目录承载，设备目录按需挂载，派发时确定性选根。

- 工具：`workspace_create` / `workspace_root_add` / `workspace_roots` / `workspace_resolve` / `workspace_task_grant` / `workspace_root_remove` / `workspace_list` / `workspace_delete`
- 命令：`/ws-new`（建工作区）、`/ws-root`（查看/添加根目录）
- 永久根通过 `workspace_root_add { permanent: true }` 写入；root add/remove/delete 工具调用都要经过 owner 审批框，模型不能自批；task-scoped grant 只在内存中，不写 `workspace.json`
- 新版 client-agent 会把已批准的 `workspaceTarget` 当作云端目录授权（仍做本机存在性/目录/realpath 校验），因此本机不必填写 `allowedRoots`/`workingDirectory`；不带 target 的任务才使用本地 fallback
- 临时 `workspace_task_grant` 也走 owner 审批；新版 client-agent 自动声明 `x-astronexus-task-grant` 并校验 grant 路径/cwd/过期/`rw`。云端显式 allow 列表须包含该能力；`mode=ro` 仍失败关闭
- 配置：`storeRoot`（代码默认 `/workspaces`；云端镜像的插件装配统一设为 `/home/dsh/.dsh/workspaces`，位于可写持久卷内）、`tenant`、`preset`（后两者默认空）

详见 [docs/DETAIL.md](docs/DETAIL.md) 与 [docs/25-工作区落地.md](../../docs/25-工作区落地.md)。

## 安装

DSH 里 **Plugins → Add plugin** 选择本目录；或 `plugin_manager` 的 `install_bundle`。
