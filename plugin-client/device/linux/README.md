# Linux 设备 runner 服务示例（systemd）

用于在 Linux 上以 systemd 服务常驻运行 AstroNexus 设备 runner。

- 以专用用户运行，异常退出自动重启。
- 通过 `/etc/astronexus/device.env` 配置，示例见 `device.env.example`。
- 日志默认写入 systemd journal。
