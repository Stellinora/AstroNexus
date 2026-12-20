# @astronexus/dsh-plugin-web-search

为 DSH 内置 `web_search` 工具提供不限量（无 API key、无计费、无每日配额）的搜索后端。
这是一个 **Host-only 搜索 provider**：只在 `ctx.web` 上注册一个 `id: multi` 的搜索
provider，不注册模型工具。`web_search` / `web_fetch` 的模型契约、schema、提示词引导、
结果格式化和展示仍全部由 DSH 的 `@deepseek-ai/dsh-tool-web` 拥有。

## 来源与许可

- 代码来自本机自用的 `@local/dsh-web-search-multi` **0.2.0**（Host-only bundle，原样保留
  多引擎解析、结果过滤、同站限制、缓存、失败熔断与无 API key 的策略）。
- 纳入本仓库时只做了适配：包名改为 `@astronexus/dsh-plugin-web-search`、导出
  `astronexus-web-search` 作为 Loader 身份、补充来源/许可说明，并把原先 bundle 自带的
  `cordis.patch.yml` 合并进云端装配层 `plugin-cloud/bundle/cordis.patch.yml`。
- 不保留本机绝对路径、私有配置或任何凭据；运行时不依赖 `@deepseek-ai/*` 包，也不依赖
  任何第三方 npm 包。
- 许可：MIT（见仓库根目录的 [docs/LICENSE](../../docs/LICENSE)）。
- 这些代码是仓库内自写实现，没有复制第三方搜索 SDK；但搜索本身请求的是各搜索引擎的
  公开 HTML/RSS 结果页，使用前请自行评估各引擎的服务条款。引擎名称与商标归各自所有者，
  本项目与它们没有关联。

## 引擎

默认只启用境外索引覆盖的引擎。国内引擎可用但需显式开启，因为它们的结果里门户链接、
下载站和内容农场页面明显更多。

| id | 引擎 | 默认 | 说明 |
|---|---|---|---|
| `bing` | Bing（`cn.bing.com`） | 是 | 先 RSS、失败再 HTML；速度与稳定性最好 |
| `ddg` | DuckDuckGo（`html.duckduckgo.com`） | 是 | HTML 结果；覆盖 Bing 索引的境外结果；几次调用后常返回 `202` |
| `so` | 360 搜索 | 否 | 需显式加入；门户链接会被过滤 |
| `baidu` | 百度 | 否 | 需显式加入；经常重定向到验证码 |
| `sogou` | 搜狗 | 否 | 需显式加入；经常重定向到验证码 |

不包含 Google：其结果页依赖 JavaScript，纯 HTTP 抓取拿不到结果。需要 Google 覆盖时应改用
浏览器型搜索或元搜索实例。

## 结果过滤

每个候选来源在交给模型前都经过同一组过滤：

- **阻止的主机**（`blockHosts`）：文库/下载站、门户页和引擎自身主机
  （`360doc.com`、`docin.com`、`doc88.com`、`book118.com`、`360kan.com`、`360.cn`、
  `wenku.baidu.com`、`doc.baidu.com`、`so.com`、`sogou.com`、`bing.com`）。
- **阻止的 URL 模式**（`blockUrlPatterns`）：引擎跳转链接
  （`/link?url=…`、`/link?m=…`）、360 内部搜索页和引擎搜索端点。
- **同站限制**（`perDomainLimit`，默认 2）：一个站点不能刷屏；这也是内容农场难以
  占满整组结果的原因。
- **降权主机**（`penalizedHosts`）：CSDN、51CTO 等内容农场会被排到后面，只有其他结果
  不够时才出现。

这些默认值都可配置；行配置省略时使用模块自身默认值。

## 配置与云端挂载

云端装配在 [plugin-cloud/bundle/cordis.patch.yml](../bundle/cordis.patch.yml)：

- 把 `web` 行的配置整段重述为 `searchProvider: multi`、`fetchProvider: http`
  （patch 的 `config` 是整体替换，所以 `fetchProvider` 必须一起写回；抓取仍走 DSH 自带的
  匿名 HTTP provider）。
- 插入本插件行 `astronexus-web-search`，并按需配置引擎与过滤项。当前默认：

```yaml
- id: astronexus-web-search
  name: '@astronexus/dsh-plugin-web-search'
  config:
    engines: [bing, ddg]        # 顺序即合并优先级；未知 id 被忽略
    perDomainLimit: 2
    blockHosts: [360doc.com, docin.com, doc88.com, book118.com, 360kan.com, 360.cn, wenku.baidu.com, doc.baidu.com, so.com, sogou.com, bing.com]
    blockUrlPatterns: ['/link\?(?:url|m)=', '360kan\.com/s\?']
    penalizedHosts: [csdn.net, 51cto.com, jianshu.com, runoob.com, baijiahao.baidu.com]
    cacheTtlMs: 60000          # 相同 query+maxResults 复用；0 关闭
```

`web-search-deepseek` 与 `web-deepseek-api` 仍由同一份 bundle patch 关闭（不向 DeepSeek
发送查询词或 URL）。本插件由 `infra/docker/Dockerfile` 同时装进 `astronexus` 与
`astronexus-web` profile，并在 `infra/docker/docker-entrypoint.sh` 的启动补挂列表里；
设备执行器 `worker` profile 不挂载（执行器不使用云端 bundle）。headless 的 `astronexus`
组合也启用 DSH 基础 `tool-web`，因此两套云端 profile 都需要这个 provider。

每个引擎的超时、失败熔断（连续 3 次失败 → 10 分钟）、响应体上限和缓存上限都固定在
`index.js` 里，故意不开放为配置。

## 行为

- 多个引擎并发查询；单个引擎失败不会让整次调用失败。
- 结果按轮询合并并保留各引擎内部排名，按规范化 URL 去重，再应用阻止列表与同站限制，
  最后截断到请求的 `maxResults`。
- 开启百度、搜狗时，会把它们的 `/link?...` 跳转解析到真实目的地。
- 缓存窗口内相同的搜索复用同一组结果。
- 所有引擎都失败时，返回结构化错误并列出每个引擎的失败原因。

## 网络与部署注意事项

- **无 API key、无外部依赖**，但需要云端容器有到引擎主机的直连 HTTPS 出站（默认
  `cn.bing.com:443` 与 `html.duckduckgo.com:443`；开启 `so` / `baidu` / `sogou` 时还要
  加上 `www.so.com`、`www.baidu.com`、`www.sogou.com`）。部署前请从目标网络实测 DNS、
  出站防火墙和 TLS 是否放行。
- 本插件用 Node 内置 `node:https` 发请求，**不会自动使用 `HTTPS_PROXY`**：DSH 启动时
  安装的代理策略是给 undici `fetch` 的全局 dispatcher，只覆盖内置 fetch 链路。需要代理
  才能出网的部署应使用网络层透明代理/出口网关，或另开受控出站；不要依赖在容器里只设置
  环境变量就能生效。
- 引擎可用性取决于云端所在网络与反爬状态：默认的 `cn.bing.com` 通常最稳定；DuckDuckGo
  在大陆网络常不可达或被挑战，在境外网络也会周期性返回 `202`；百度/搜狗/360 在境外或
  数据中心 IP 上更常遇到验证码或重定向。结果为空、被挑战或解析不到时，该引擎记一次失败
  并在熔断期内跳过，其他引擎仍会返回结果。
- 这是对公开结果页的抓取，不是官方搜索 API：引擎改版可能破坏解析，反爬会限速。吞吐上限
  由反爬行为决定而不是配额；请保持低量使用。面向共享部署时，更稳妥的做法是改用官方搜索
  API 或获得授权的元搜索服务——公开页面抓取在各引擎条款下属于灰色地带。
- 国内引擎即使经过过滤仍会有广告、聚合改写和 SEO 页面漏过，只是不能占据整组结果。
- 测试不访问网络：`node --test plugin-cloud/web-search/tests/plugin.test.js` 用 `https.get`
  桩和本地 fixture 覆盖注册、合并/过滤、缓存、失败隔离、Bing HTML 回退以及云端装配。
