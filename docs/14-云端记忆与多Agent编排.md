# 14 · 云端记忆与多 Agent 编排

```text
Web / 客户端
    │
    ▼
云端 DSH（0.3.0-rc.4，唯一交互入口）
  ├─ memory      知识 / 经验 / episode、注入与工具
  ├─ reflect     异步反思
  ├─ gateway     设备注册、任务队列、租约、owner 设备/任务 API
  ├─ device-provider  每设备一个 subagent provider → device_delegate
  ├─ permission / session-ops / identity / temporary-key / web-search
  └─ SQLite $DSH_HOME/memory/memory.db
    ▲
    │ 反向长轮询（设备主动外连）
    └─ 设备侧 agent（worker profile）
```

- 云端 DSH 负责对话、决策、记忆检索与委派；会话来源是 DSH 原生 `session/event`。
- 云端本地委派用 DSH 原生 subagent / subagent_fork / workflow / goal / schedule / jobs。
- 跨机只委派整件事：每台设备注册为一个 subagent provider，模型侧工具为 `device_delegate`（主设备）或 `device_delegate_<设备>`。
- `orchestrate` 只保留空兼容壳，不注册工具或服务。
- 设备工具只在设备侧 agent 内调用；云端不直调设备工具，不维护远端工具通道。
- 工作区是云端信任根，只记录设备上的目录清单；代码真相只在设备，不在云端复制。
- 单租户，owner 登录；设备 token 与模型 provider key 分层，见 [07 安全模型](07-安全模型.md)。

相关：[15 DSH 依赖策略](15-DSH依赖策略.md)、[20 执行器与任务编排](20-执行器与任务编排框架.md)、[25 工作区落地](25-工作区落地.md)、[ADR 0005](adr/0005-freeze-dsh-and-couple.md)。
