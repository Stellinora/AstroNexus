# ADR 0008 · 工作区 / 根 / 预设 三元模型

- 状态：已采纳（2026-12）
- 修订：[18 §记忆最小闭环](../18-记忆最小闭环.md) 与 [14](../14-云端记忆与多Agent编排.md) 里「一个会话对应一个 cwd」的隐含假设
- 取代：`project_id` 作为跨层主键的用法（列名保留，语义改由 `workspace_id` 承担，见 §八）
- 关联：[ADR 0007](0007-executors-and-transcript-source.md)（执行器与设备身份）

## 背景

DSH 的 workspace 是**会话级单一路径**：`session.cwd` → `working-directory` → 工具都在这一个目录下。
工具层没有「多根」概念，`/api/workspace-files` 也只服务一个根。

但真实使用里有四条要求，这条假设同时被打破：

1. **工作区不再代表一个目录**。一个工作区可能横跨几个仓库。
2. **一个目录可能属于多个工作区**。同一个 monorepo 可能既是 `ws-acme` 的根，也是 `ws-shared-lib` 的根。
3. **工作区可能跨设备**。云端、PC、手机各自有目录，都属于同一个工作区。
4. **云端不存业务文件**，只存工作区的定义；读写发生在设备上。

第 4 条是延续既定原则（[20 §一](../20-执行器与任务编排框架.md)：云端是唯一对话入口，但代码真相在设备仓库里）。

## 决策

引入三个实体，一一解耦：

```
Workspace ──┬─ Root × N ──→ Device
            └─ Preset ─────→ 工具集
```

### 一、Workspace = 逻辑身份

只有身份与策略，**没有路径**。

| 字段 | 说明 |
|---|---|
| `id` | 稳定标识，记忆与任务都挂它 |
| `name` | 人类可读 |
| `tenant` | 归属，见 [23](../23-各端安装.md) 的单用户/多租户取舍 |
| `preset` | 工具集，见 §三 |
| `roots` | 见 §二 |

云端容器里**每个工作区只有一个定义文件**：`/workspaces/<id>.yml`，不含任何业务数据。

### 二、Root = 物理位置

| 字段 | 说明 |
|---|---|
| `device` | `cloud` 或执行器的 `agentId` |
| `path` | 该设备上的绝对路径 |
| `role` | `primary`（真相）/ `mirror`（副本）/ `archive`（只读归档） |
| `mode` | `ro` / `rw` |

**不变量：**

- 一个工作区至少有一个 `role=primary` 的 root；没有就是配置错误（启动时校验）。
- `mode=ro` 的 root 不允许被选作写类任务的执行位置。
- 同一设备上的同一路径可以同时是多个工作区的 root —— 因此**禁止用路径反查工作区**。

### 三、Preset = 工具集

DSH 的工具按 plugin 行注册、全局唯一，所以「工作区级工具集」落在 **agent preset** 上：

| 概念 | 实现 |
|---|---|
| 公共工具 | 每个 preset 都包含的行（`read` / `grep` / `glob` / `web_fetch` …） |
| 单工作区工具 | 只在该工作区 preset 里出现的行（`bash` / `write` / `edit` / `git` …） |
| 工作区 → 工具集 | 工作区定义里的 `preset:` |

会话按工作区打开时带对应 preset，模型只看得到那套工具。**这是强制**（工具根本没注册），不是提示词约束。

### 四、三类限制正交

| 想限制 | 落在哪 |
|---|---|
| 能不能写这个目录 | `root.mode` |
| 能不能用 bash / git / web | `preset` 的工具行 |
| 能不能访问这台设备 | 该 root 是否出现在 `roots` 里 |

三者互不替代。特别地：**不要用 preset 去表达目录权限**（preset 是工具维度的，与路径无关），也不要用 `mode` 去表达工具权限。

## 任务派发：怎么选根

```
task(workspaceId, objective, intent: read|write, requires: [...])
  1. 取 workspace.roots
  2. intent=write → 只保留 mode=rw
  3. 按 requires 过滤：设备能力必须满足（见 ADR 0007 的能力交集）
  4. 只看在线设备；一个都不剩 → 明确失败「ws 没有可用根」
  5. 排序：role=primary 优先 → 同一 role 内按 lastSeenAt 降序
  6. 取第一个，把 (device, path) 写进任务信封
```

选择必须**确定性**，不能随机：否则同一个任务在两台机器上跑出两份结果。

同一工作区存在多个 `primary`（比如两只手都改）是配置错误，启动时拒绝。

## 迁移：`project_id` → `workspace_id`

| 层 | 现状 | 目标 |
|---|---|---|
| `task.project_id` | 可空 | 改为非空，语义 = workspace id |
| `memory_event.project_id` | 可空 | 不变，值改成 workspace id |
| `agents[].projectId` | 配在 agent 上 | 删除，改由 `roots` 派生 |
| orchestrate 的 `buildDelegationBrief` | 按 projectId 取记忆 | 按 workspaceId 取 |

平滑做法：保留列名 `project_id`，先按新语义写入，读路径做一次兼容（空值视为默认工作区），
等没有旧数据后再改列名。**列名与语义不一致是临时的，不要长期保留**。

## 与现有实现的映射

| 现有 | 新位置 |
|---|---|
| `agents[].agentId` + `ASTRO_CWD` | `root(device, path)` |
| `task.project_id` | `task.workspace_id` + `task.root_id` |
| `memory.project_id` | 不变，值 = workspace id |
| agent preset | 工作区的工具集 |
| `astronexus-orchestrate` 的花名册 | 补上「每个设备当前承载哪些 root」 |

## 后果

**好的**

- 工作区与目录解耦，一个仓库可以服务多个工作区，不用复制。
- 跨设备成为一等公民：手机、PC、云端都是 device，规则一致。
- 工具授权是强制的（preset 级），不是提示词自觉。
- 云端不再有「幽灵副本」：没设备就没文件操作，语义干净。

**坏的**

- 工作区没有任何在线设备时，任务会明确失败。这是设计，但会让用户觉得「服务不可用」，
  需要在 UI 上说清是「没有可用设备」而不是「服务挂了」。
- 同一个工作区多个 root 时，agent 在 A 设备上改的东西在 B 设备上看不到（没有同步）。
  必须让用户理解「工作区 ≠ 同步盘」。
- 多一个配置面（roots 表 + preset 绑定），出错点比单 cwd 多。

## 放弃的方案

- **云端镜像一份文件**：会让「代码真相在哪」变模糊，且与 ADR 0007 的「云端不留副本」冲突。
- **跨 root 自动同步（rsync / CRDT）**：同步是独立难题，会把工作区模型和同步语义绑死。
  要做也应该是一个独立能力，按 root 显式开启。
- **用路径反查工作区**：一个目录属于多个工作区时结果不确定，且路径在不同设备上会重名。
- **让 DSH 原生支持多根**：需要 fork，收益不足以抵消维护成本（见 §未决）。

## 未决

1. **root 的 `lastSeenAt` 用什么来源？** 现在执行器有 hello/heartbeat，但那是「设备在线」，
   不是「这个路径此刻可读」。目录是否存在、是否有权限，需要在派发前探测，还是执行时才发现？
2. **同设备不同 root 的隔离。** 若一个 preset 授予 bash，agent 可以 `cd` 到该设备上任何
   有权限的路径，绕过 `root.mode`。要不要给每个 root 起一个挂载命名空间（容器/bind mount）？
   这是「声明式权限」与「实际可执行」之间最大的缺口。
3. **工作区删除时，记忆怎么办？** 级联删除、归档、还是转交给默认工作区？
4. **preset 数量膨胀。** 每个工作区一个 preset 意味着 N 份几乎相同的插件清单，
   上游改一行就要改 N 处。是否要支持「preset 继承 + 差异」？
