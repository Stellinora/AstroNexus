# plugin-cloud/ui · 剩余 Web UI

2026-12-27 从 `plugin-cloud/bundle` 拆出，host 入口是空函数，客户端 [`lib/client.js`](lib/client.js)
负责：

- 权限面板（待审批/已授予/请求历史/通知）：`conversation.session.panel.section`，
  id `astronexus-permissions`，order 300，label「权限」；
- 设备管理：`settings.section`，id `astronexus-devices`，order 30；
- 任务面板：`settings.section`，id `astronexus-tasks`，order 31；
- 会话删除菜单：`contextMenus` target `session`，order 700。

权限通知标题会从 `/_astronexus/brand` 读取 `notificationTitle`，其余品牌/主题 UI 在
[`plugin-cloud/theme`](../theme/)。

Web profile 通过 `astronexus-ui` 行挂载；headless 不安装。测试在 `tests/client-*.test.js`。
