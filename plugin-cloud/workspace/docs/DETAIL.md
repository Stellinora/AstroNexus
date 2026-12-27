# 工作区：云端信任根 + 多设备可访问目录

工作区是一个身份 + 一张「能访问哪些目录」的清单。清单存在云端；云端目录是信任根，本身不是可访问目录。设计见 [docs/25-工作区落地.md](../../../docs/25-工作区落地.md) 与 [ADR 0008](../../../docs/adr/0008-workspace-root-preset.md)。

## 工具

- `workspace_create { "name": "acme" }`：在 `storeRoot`（默认 `/workspaces`）下建 `ws-xxxx/`，写 `workspace.json`，`roots` 初始为空。
- `workspace_root_add { "workspace", "device", "path", "name", "role"?, "mode"?, "permanent": true }`：挂目录；一个工作区可有多个 `primary`。`path` 必须是绝对路径（POSIX/Windows 均可）；`name` 工作区内唯一；同一 `(device, path)` 幂等；`device` 不能是 `cloud`；`permanent: true` 必须显式提供，否则拒绝且不写 `workspace.json`；一次性任务目录只能用 `workspace_task_grant`。
- `workspace_list {}`：列出工作区、目录数与是否可写；这是发现入口。
- `workspace_roots { "workspace", "name" }`：返回清单及读/写各自选中的目录；多候选同时匹配时返回 `arbitrary: true`。
- `workspace_resolve { "workspace", "name", "intent": "write" }`：AI 的无 UI 入口；唯一命中返回虚拟 `targetRef`，多候选返回 `ok: false, ambiguous: true` 与候选列表，要求调用方询问用户。`targetRef` 可作 `device_delegate` 的 `cwd`，由 `device-provider` 解析为设备侧绝对路径，本身不是云侧目录。
- `workspace_delete { "workspace", "confirm": true }`：只删信任根清单，不动设备目录；必须 `confirm: true`。
- `workspace_task_grant { "device", "path", "userApproved": true }`：仅用于用户明确为本次任务指派的目录；工具调用需 owner 审批；写入进程内 grant 表（绑定会话、30 分钟过期、一次消费），不写 `workspace.json`；`ro` 被拒绝（设备无写保护）。

## 授权与审批

`workspace_root_add` / `workspace_root_remove` / `workspace_delete` 的每次调用都经过 `tools/pre-execute` 的 owner 审批，模型不能自批；拒绝时工具不执行。

设备侧必须校验工作区 target 或临时 grant 的路径、cwd、存在性、目录属性、realpath、过期与 `rw` mode；云端 route 的 allow 列表必须包含对应能力（allow 为空时自动允许全部 declared 能力），未获允许的旧客户端或设备在 preflight 失败关闭。

## 命令

```
/ws-root acme
/ws-root acme add example-pc:/srv/acme-api rw primary api
```

## 边界

- **不接 DSH 会话**：不改变 DSH 工作区 cwd，不按工作区切 preset。
- **不派发任务**：只回答「能去哪」，执行由执行器负责。
- **不探测远程目录是否存在**：只有那台设备自己知道。
- **不同步**：工作区不是同步盘。
