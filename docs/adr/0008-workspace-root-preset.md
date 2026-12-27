# ADR 0008 · 工作区 / 根 / 预设 三元模型

- 状态：已采纳；当前实现以 [docs/25](../25-工作区落地.md) 为准。

## 决策

- Workspace 是逻辑身份（id / name / tenant / preset），不含路径；云端每个工作区一个定义文件（当前为 `workspace.json`）。
- Root 是物理位置（device / path / role / mode）；业务文件在设备上，云端不存业务文件。
- Preset 是工具集，绑定到工作区；工具在 agent preset 级注册，是强制边界。
- 三类限制正交：目录写权限看 `root.mode`，工具权限看 `preset`，设备可达性看 `roots`。
- 同一路径可属于多个工作区；禁止用路径反查工作区。多仓库可有多个 `primary`。

## 后果

- 工作区与目录解耦，跨设备规则一致；无在线设备时任务明确失败。
- 工作区不是同步盘；跨 root 不自动同步。
- 多一个 roots / preset 配置面。
