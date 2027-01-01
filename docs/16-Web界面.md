# 16 · Web 界面

Web 是当前唯一客户端；`astronexus-web` profile = `dsh-base` + `dsh-web-app` + `@astronexus/dsh-bundle` + `@astronexus/dsh-web-bundle`。

- 一个 DSH 实例、一个 `DSH_HOME`、一个 SQLite；默认监听 `3080`，只绑回环或受控网络，不绑 `0.0.0.0`。
- 人用 DSH owner 登录；启动令牌只做首次引导/调试。反代/TLS 暂缓；`compose.yml` 的 `proxy` profile 默认不启用。
- 隐私：关闭 `session-log-deepseek`、DeepSeek 账号/反馈/导入/遥测；`DSH_TELEMETRY_MODE=DISABLED`、`DSH_TELEMETRY_DISABLED=1`；搜索走本仓库 `multi` provider。
- 主题/品牌在 `plugin-cloud/theme`，其余 Web UI 在 `plugin-cloud/ui`；Web 专属装配在 `plugin-cloud/web-bundle`，用户层 `core/profiles/astronexus-web/cordis.patch.yml`。
- 侧栏全局面板：AstroNexus 工作区（权限使用 / 记忆片段 / 大工作区 / 身份域 / 设备管理 / Gateway 配对），入口在 New Session 下方，与 Plugins / Automation tasks 同级；DSH Settings 只保留原生设置，权限审批仍在会话右侧面板；服务端强制 owner。
- composer 用 Chat / Plan / Build 模式选择器（复用 DSH 权限选择器的位置和外观）取代权限预设选择器；模式按钮不放下拉箭头/上下符号，点按打开菜单；`/mode` 命令保留。DSH Agent 预设的用户入口（新建会话/设置）已禁用，底层默认 preset 仍供会话使用。
- 侧栏“更多”里的“浏览更多插件 / 创建你的插件”已通过禁用原生 `entry-customization` 移除；副作用是侧栏“更多”、会话视图“更多”和右侧栏引导“更多”及 pin/unpin 入口一起消失；固定的“插件”面板、AstroNexus 工作区和自动化任务面板保留。
- 相关文件：`infra/docker/compose.yml`、`Caddyfile`、`infra/docker/README.md`。

命令：

```bash
dsh --profile astronexus-web --dump-config
dsh --profile astronexus-web --no-open --port 3080
docker compose -f infra/docker/compose.yml config --quiet
```

相关：[17 品牌与标识符](17-品牌与标识符.md)、[23 各端安装](23-各端安装.md)、[33 认证分层](33-认证分层.md)。
