# plugin-cloud/bundle · 云端装配层

> **2026-12-27 拆分**：用户要求把主题和剩余 UI 拆开，并与装配层分离。现在：
> - 主题/品牌 → [`plugin-cloud/theme`](../theme/)（host 品牌路由 + client 品牌槽位）
> - 权限/设备/任务/会话删除 UI → [`plugin-cloud/ui`](../ui/)
> - temporary-key 决策 + `model_list` / `model_select` → [`plugin-cloud/temporary-key`](../temporary-key/)
> - 本包只保留装配 patch 和去 DeepSeek 配置。
>
> 2026-12-11 的“bundle 不拆”决定已被这次拆分取代；历史记录见 [docs/24](../../docs/24-插件拆分.md)。

## 现在包里有什么

| 文件 | 作用 |
|---|---|
| `cordis.patch.yml` | 云端公共装配：挂载 temporary-key、memory、reflect、web-search、gateway、orchestrate、permission、session-ops、`tool-subagent-device`；关闭 DeepSeek 账号/provider/上传/遥测行；配置默认模型与 provider 白名单 |
| `lib/index.js` | 空 host 入口，只保证本包作为 bundle layer 可被加载；不注册服务或工具 |
| `locale/*.json` | 装配层在插件列表里的显示名/描述 |
| `package.json` | `dsh.bundle.patch` 指向 `cordis.patch.yml`；不再声明 `dsh.client` |
| `README.md` | 本说明 |

Web 专属的 `astronexus-theme` / `astronexus-ui` 行在
[`plugin-cloud/web-bundle/cordis.patch.yml`](../web-bundle/cordis.patch.yml)
插入；headless profile 不安装、也不挂载这两个插件。

## 装配边界

- 本包是公共装配层：**公共插件行改 `cordis.patch.yml`，Web 专属插件行改 `plugin-cloud/web-bundle/cordis.patch.yml`；插件代码不要写回本目录**。
- `astronexus-temporary-key` 行挂载 `@astronexus/dsh-plugin-temporary-key`，并定义
  `opencode-go` 模型白名单锚点；`astronexus-gateway` 和 `llm-pi-ai` 复用同一份锚点。
- Web 专属主题/UI 插件只安装到 `astronexus-web`；headless 不安装，避免 0.3 Loader 的
  “patch: entry ... not found”噪声。
- 运行时品牌配置（`/_astronexus/brand`、`brand.json`、favicon/manifest）在
  [`plugin-cloud/theme`](../theme/)；字段和部署方式见 [docs/17](../../docs/17-品牌与标识符.md)。
- 权限面板、设备管理、任务面板、会话删除菜单在 [`plugin-cloud/ui`](../ui/)；它们仍是
  `settings.section` / `conversation.session.panel.section` / `contextMenus` 的客户端插件。
- temporary-key 的签发/吊销/审计仍由 gateway 拥有；本包的 temporary-key 插件只做决策和
  模型选择工具。

## 历史

- 2026-12-11：用户决定“bundle 不拆”；主题、设备参考 runner、profile 包三项归档。
- 2026-12-18：C1 设备管理 UI 原位加入 bundle client。
- 2026-12-27：用户要求“主题单独一个、剩余 UI 一个、与装配层分离”；本次拆分后
  bundle 只剩装配层。旧的“宿主入口是空函数所以 theme 不拆”的前提也不再成立——brand 现在
  有 host 路由和 client 槽位，已经是独立插件。
- 设备参考 runner 仍在 [`plugin-client/device/runner/runner.mjs`](../../plugin-client/device/runner/runner.mjs)；
  设备侧权限插件仍在 [`plugin-client/device-permission`](../../plugin-client/device-permission/)。
- 其他云端插件：`memory`、`reflect`、`gateway`、`permission`、`device-provider`、`workspace`、
  `session-ops`、`web-search`、`orchestrate`（空兼容壳）。
