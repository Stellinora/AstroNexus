# @astronexus/dsh-plugin-device-permission

设备侧权限桥插件，把设备上需要额外权限的工具调用交给云端 owner 审批。

- 工具需要审批时向云端发起权限申请。
- 未获批准、等待超时或云端不可达时拒绝执行。
