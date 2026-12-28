# 16 · Web 界面

Web 是当前唯一客户端；`astronexus-web` profile = `dsh-base` + `dsh-web-app` + `@astronexus/dsh-bundle` + `@astronexus/dsh-web-bundle`。

- 一个 DSH 实例、一个 `DSH_HOME`、一个 SQLite；默认监听 `3080`，只绑回环或受控网络，不绑 `0.0.0.0`。
- 人用 DSH owner 登录；启动令牌只做首次引导/调试。反代/TLS 暂缓；`compose.yml` 的 `proxy` profile 默认不启用。
- 隐私：关闭 `session-log-deepseek`、DeepSeek 账号/反馈/导入/遥测；`DSH_TELEMETRY_MODE=DISABLED`、`DSH_TELEMETRY_DISABLED=1`；搜索走本仓库 `multi` provider。
- 主题/品牌在 `plugin-cloud/theme`，其余 Web UI 在 `plugin-cloud/ui`；Web 专属装配在 `plugin-cloud/web-bundle`，用户层 `core/profiles/astronexus-web/cordis.patch.yml`。
- owner 面板：AstroNexus 工作区（权限使用 / 记忆片段）、设备管理、权限审批、任务看板、会话删除；服务端强制 owner。
- 相关文件：`infra/docker/compose.yml`、`Caddyfile`、`infra/docker/README.md`。

命令：

```bash
dsh --profile astronexus-web --dump-config
dsh --profile astronexus-web --no-open --port 3080
docker compose -f infra/docker/compose.yml config --quiet
```

相关：[17 品牌与标识符](17-品牌与标识符.md)、[23 各端安装](23-各端安装.md)、[33 认证分层](33-认证分层.md)。
