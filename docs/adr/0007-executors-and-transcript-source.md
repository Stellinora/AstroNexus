# ADR 0007 · 执行器形态与转录来源

- 状态：已采纳；只保留反向连接。

## 决策

- 连接只有两条：人 → 云端、设备 → 云端；云端从不主动连设备。出站 ACP 与设备侧常驻 ACP 宿主已删除。
- 设备侧 agent（client-agent 或参考 runner）在设备内执行任务；云端通过 `device_delegate` 把整件事委派。
- 云端不直调设备工具；设备工具只在设备侧 agent 内调用。
- 远程转录来自设备主动上报的 `event` / `report`；云端主会话不引用 worker session id。
- 设备执行器使用独立 worker profile，不装云端 bundle，不是第二个 AstroNexus。

## 后果

- 设备只出站，不需要入站端口或反向隧道。
- 远程转录的粒度取决于设备上报；云端只有执行结果与事件。
- 模型凭据、device token 等凭据分层，运维面比原设计宽。
