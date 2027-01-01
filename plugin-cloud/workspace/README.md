# 大工作区

- 大工作区是场地、设备和文件柜：云端目录 + 设备目录 + 本地工具 + 权限上限/审批策略
- 会话和调度创建时不可变绑定一个大工作区；普通新会话绑定默认工作区，cwd 必须在 `cloudRoots` 内
- 目录留在设备上，清单保存在云端；DSH 原生按 cwd 分组的“工作区/目录”不是它
- owner API：`/_astronexus/workspaces`（列表/创建/编辑/roots/归档/resolve）
- 首次部署可用 `bootstrapDefaultWorkspace: true` 自动建最小默认工作区
- 详见 [docs/25](../../docs/25-工作区落地.md)、[docs/62](../../docs/62-大工作区与身份域.md)
