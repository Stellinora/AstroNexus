# plugin-cloud/theme · 主题与运行时品牌

2026-12-27 从 `plugin-cloud/bundle` 拆出，host + client 一体：

- host [`lib/index.js`](lib/index.js)：匿名 `/_astronexus/brand` 配置/资源路由，以及
  `/favicon.svg`、`/favicon-dark.svg`、`/manifest.webmanifest` 的标准路径重定向。
- client [`lib/client.js`](lib/client.js)：主题 token、`BrandMark`/`BrandName`、标题、
  favicon、apple-touch-icon、manifest；注册 `sidebar.brand.mark` / `sidebar.brand.name`。
- 品牌目录按 `ASTRONEXUS_BRAND_DIR` → `$DSH_HOME/brand`（有 `brand.json`）→
  `/opt/astronexus/brand` 解析；默认资源在 `core/brand/`。
- 字段、部署示例与安全边界见 [docs/17](../../docs/17-品牌与标识符.md)。
- 测试：`tests/brand-config.test.js`、`tests/client-brand-display.test.js`。

Web profile 通过 `astronexus-theme` 行挂载；headless 不安装。
