# 工作区：云端信任根 + 多设备可访问目录

工作区不是仓库，也不是目录。它是**一个身份 + 一张「能访问哪些目录」的清单**。
清单存在云端；云端那个目录是**信任根**，本身不是可访问目录之一。

设计依据：[docs/25-工作区落地.md](../../../docs/25-工作区落地.md)、[ADR 0008](../../../docs/adr/0008-workspace-root-preset.md)。

## 建工作区

```
workspace_create { "name": "acme" }
```

在 `storeRoot`（默认 `/workspaces`）下建 `ws-xxxx/`，写入 `workspace.json`，`roots` 初始为空。

## 挂目录

一个工作区可以横跨多个仓库，所以**多个 `primary` 是合法的**：

```
workspace_root_add { "workspace": "acme", "device": "example-pc", "path": "/srv/acme-api", "name": "api", "permanent": true }
workspace_root_add { "workspace": "acme", "device": "example-pc", "path": "/srv/acme-web", "name": "web", "permanent": true }
workspace_root_add { "workspace": "acme", "device": "example-pc", "path": "D:\\code\\acme-web", "name": "web-pc", "role": "mirror", "mode": "ro", "permanent": true }
```

`permanent: true` is required and means the user explicitly asked to allow the directory
permanently. Without it the call is rejected and `workspace.json` is not written. A directory the
user assigned for one task only belongs in `workspace_task_grant`, never here.

- `path` 必须是绝对路径，**POSIX 与 Windows 写法都接受**。
- `name` 是别名，工作区内唯一；同名不同路径会被拒绝。
- 同一个 `(device, path)` 重复挂是幂等的。
- `device` 不能是 `cloud` —— 信任根不承载业务文件。

## 列全部工作区

```
workspace_list {}
```

返回每个工作区的目录数与是否可写。**这是发现入口**——不知道有哪些工作区时先调它。

## 删除工作区

```
workspace_delete { "workspace": "blog", "confirm": true }
```

只删信任根（那份清单），**设备上的目录一个都不动**。必须显式 `confirm: true`。

## 看清单与选目录

```
workspace_roots { "workspace": "acme", "name": "api" }
workspace_resolve { "workspace": "acme", "name": "api", "intent": "write" }
```

`workspace_roots` 返回清单，以及读/写各自会选中哪个。多个候选同时匹配时返回 `arbitrary: true`：
多仓库工作区里，「随便挑一个」和「挑中的就是你要的」必须能区分。

`workspace_resolve` 是给 AI 的无 UI 入口：唯一命中时返回一个虚拟 `targetRef`；多个候选时返回
`ok: false, ambiguous: true` 和候选列表，要求调用方问用户而不是猜。该 `targetRef` 可作为设备
委派工具的 `cwd` 参数，`device-provider` 会把它解析成设备侧绝对路径；`targetRef` 本身不是云侧目录。

## 临时授权（task-scoped grant）

```
workspace_task_grant { "device": "example-pc", "path": "/srv/one-off", "userApproved": true }
```

仅在用户明确为**这一次任务**指派目录时使用。`workspace_task_grant` 的工具调用需要 owner 在
审批框同意；它写入进程内 grant 表（绑定会话、30 分钟过期、一次消费），不写 `workspace.json`。
新版 client-agent 自动声明 `x-astronexus-task-grant` 并校验 grant 的路径、cwd、过期和
`rw` mode，之后以 realpath 使用任务目录，不要求本地 `allowedRoots`。云端 route 的显式 allow
列表必须包含该能力（allow 为空时自动允许全部 declared 能力）；旧客户端或未获允许的设备会在
preflight 失败关闭。`ro` 临时 grant 仍被拒绝，因为设备目前没有写保护。

## Owner 审批与设备目录授权

`workspace_root_add` / `workspace_root_remove` / `workspace_delete` 的每次工具调用都要经过
`tools/pre-execute` 的 owner 审批框，模型不能自批；拒绝时工具不执行。审批通过后永久根写入
`workspace.json`。聊天中用户指定目录后，AI 可用这些工具发起变更，owner 在审批框确认。

新版 client-agent 对带 `workspaceTarget` 的任务使用该 target 作为云端目录授权，校验 target
与任务 `cwd` 的绝对路径、存在性、目录属性和 realpath（以及 `mode: rw`），不再要求本机
`allowedRoots`/`workingDirectory`；没有 target 的任务仍使用本地 fallback。

## 命令

```
/ws-root acme
/ws-root acme add example-pc:/srv/acme-api rw primary api
```

## 边界

- **不接 DSH 会话。** 不改变 DSH 工作区的 cwd，也不按工作区切 preset——那是之后做的适配层。
- **不派发任务。** 只回答「能去哪」，真正送到设备是执行器的事。
- **不探测远程目录是否存在。** 只有那台设备自己知道。
- **不同步。** 工作区不是同步盘。
