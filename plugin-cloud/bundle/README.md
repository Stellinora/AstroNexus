# plugin-cloud/bundle · 界面品牌 + 装配清单

> **2026-12-19 10:55 更新**：Windows 便携 workflow 已按用户决定撤销；当前 active workflows 仅 core tests 与 cloud image；本次 docs 与 workflow 删除一同提交推送；Windows/client 暂停。下方 10:45 段为移除前记录。

> **布局迁移**：本文件现在 `plugin-cloud/bundle/README.md`。设备参考 runner 已移到 `plugin-client/device/runner/runner.mjs`，不再位于 bundle；设备侧权限插件在 `plugin-client/device-permission/`，profile 在 `core/profiles/` 与 `plugin-client/profile-worker/`。迁移后已在仓库根运行 `pnpm install --frozen-lockfile` 与 `pnpm run check`（377 tests / 375 pass / 0 fail / 2 skipped）；文中既有测试计数与验证结果为迁移前记录。

**状态：不拆分（2026-12-11 决定）；设备参考脚本现由 `plugin-client/device/runner/runner.mjs` 维护（不再在 bundle）。** 2026-12-15 曾在 runner 原位加入请求层，2026-12-17 随 C4 删除旧请求层/capability 模式（当前只有 `dsh` 模式）；2026-12-18 又在 runner 原位加入 D1 每任务 loopback 权限桥（worker env 去掉所有 `ASTRO_*` 含设备 token、secret redact），以及 C1 配对/rotation/revoke、C2 健康定时、`ASTRO_DSH_ARGS` JSON 数组（node/node.exe 入口在 `--profile` 前）、Windows `.cmd` 拒绝/`windowsHide`/taskkill 进程树、可选文件日志轮转（C1/C2 代码已提交 `13267cd`）。设备侧权限插件在 `plugin-client/device-permission/`，由 `plugin-client/profile-worker` 挂载，不在 bundle 里；品牌视觉无大改；**2026-12-18 晚在 `lib/client.js` 原位加入 C1 设备管理 UI（已随 `84017e7` 提交并推送）**，客户端说明见下。C3 Windows 便携 workflow 与打包源码已随 `84017e7` 提交/推送，`8b4e522` 修复后 dispatch run `50429772045` 成功（产物仅 Actions artifact `windows-portable-0.1.0-dev`，unsigned，无 GitHub Release）；本地 beta ZIP 未签名（manifest beta/test/unsigned），不是正式产物；GitHub 侧保护/审批设置待配置；D2 后旧 `agent_*` 工具已从云端工具面退役（`orchestrate` 留空兼容壳，代码已提交/推送）。**2026-12-19 D3–D6 状态**：D3–D6 工程侧验证完成（D3/D4 5、D5/D6 5；当前全量 373 tests: 371 pass / 0 fail / 2 skipped（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归），已随 `84017e7` 提交/推送）；D4 workspace 插件在云端镜像已装但尚无生产消费者/未接入会话与委派；D6 自研 schedule origin 退役、原生 jobs/schedule/goal 在 Web 预设（非 bundle 基座）且真实运行未验；runner 的 `ASTRO_ROOTS`+`realpath` 拒绝仅在收到带 `cwd` 的 envelope 生效，日常模型委派固定设备 `ASTRO_CWD`。**2026-12-19 02:45 C6/C7 状态**：C6 waiter 与 C7 整件事委派在隔离本地真实演练通过（真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + 当前 C1 runner/真实 worker headless；假 Anthropic SSE 模型、无真实 provider key/真实 LLM；同机隔离 runner、单等待者、未做真实断网）；C7 stock 云端无运行中 device 任务原生停止通道、记忆简报噪声未修；gateway hello() capabilities race 已修（已随 `84017e7` 提交/推送，gateway+waiter 定向 21 pass）。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），未更新、无 cutover。 **2026-12-19 10:45 post-push**：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）；core tests 成功、cloud image dispatch 成功但 build-only、Windows portable 首次 dispatch 失败后由 `8b4e522` 修复重跑成功（产物仅 unsigned Actions artifact，无 GitHub Release）；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 侧保护/审批设置未确认配置。

这个包曾经是「所有插件挤在一起」的那一个。插件已经按功能搬进 `plugin-cloud/*`
（见 [docs/24](../../docs/24-插件拆分.md)），设备参考脚本也已移到 `plugin-client/device/runner/runner.mjs`；现在只剩两样东西——品牌不再单独成包、装配清单不拆成插件包；这是「不拆分」，不是禁止原位修改：

| 内容 | 位置 | 为什么留着 | 不做什么 |
|---|---|---|---|
| 界面品牌 + 客户端 UI | `lib/`（`client.js` 注入 CSS 变量并注册权限 dock / 设备管理）、`locale/`、`core/brand/` | 云端镜像要它来改标题与配色；`client.js` 通过 DSH 0.3 原生 `settings.section` 提供「设备管理」，宿主入口 `lib/index.js` 仍是空函数 | **不单独拆成主题/UI 插件包**；不新增 HTTP 端点或模型工具，不展示 token 明文/hash/provider key，不硬改 DSH 核心 |
| 设备端参考脚本 | `plugin-client/device/runner/runner.mjs`（已移出 bundle） | 它是一份能跑通的设备侧实现，也是 `plugin-client/tests/device-runner.test.js` 的被测对象 | **不打包、不搬进插件包**。设备端由用户自己写，这份只作参考 |

## 装配仍然在这里

`cordis.patch.yml` 仍是本部署的装配清单：它插入我们自己的插件行
（现在指向 `plugin-cloud/*` 里的独立包），也负责关掉上游那些会登录/上报 DeepSeek 的行。
其中 `web` 行把 `searchProvider` 设为 `multi`、保留 `fetchProvider: http`，搜索 provider
由同一层的 `astronexus-web-search` 行挂载（包在 `plugin-cloud/web-search/`）；模型侧的
`web_search`/`web_fetch` 契约仍归 DSH 内置 `dsh-tool-web`。
**新增插件行请改这里**，但插件代码不要写回这个目录。

## C1 设备管理 UI（2026-12-18 实现；已随 84017e7 提交并推送）

2026-12-18 晚在已有 `lib/client.js` 原位注册 C1 设备管理 UI，没有新增包：

- 注册 DSH 0.3.0-rc.4 正式 `settings.section`（id `astronexus-devices`，order 30，label「设备管理」），入口 Web **Settings →「设备管理」**；`package.json` 的 `dsh.client.inject` 增加 settings 相关 client-ui 包。
- 设备列表显示 label/kind/status/online/health/version/source/allow/declared/token 计数/lastSeen/rotation 等安全摘要，含加载/空态/错误重试/403 无权/手动刷新。配对输入设备名生成一次性码，默认省略 `kind`（store 默认 `dsh`）；高级选项才显式旧 `device` 身份并标注非默认/当前 runner 不可配；代码只存在组件 state，不写 localStorage/日志/URL，错误信息不含代码；显示过期时间、一次性/不可恢复提示和清除按钮；**未实现二维码/复制按钮**（最小闭环）。重命名行内编辑、吊销/轮换二次确认并成功后刷新。
- 复用现有 `/_astronexus/devices`（auth required + handler owner 校验），**无新增 HTTP 端点或模型工具**，不改 C1 store/revoke/rotate 语义；浏览器同源 fetch credentials same-origin；不展示 token 明文/hash/provider key。已知限制：DSH 客户端不向浏览器暴露 owner 角色，`settings.section` 导航项对能进入该 Web 会话的人静态可见；数据与写操作服务端强制 owner，非 owner 403；未硬改 DSH 核心；若要求隐藏导航项需上游 host 侧角色信号。
- 测试：新增 `tests/client-devices-display.test.js`（5 tests）与 gateway owner list 安全摘要合约（1 test），测试清单已加入。**真实 Web 验收已通过**：隔离本地 staging + Windows 专用 headless Chrome 经 CDP；镜像 `astronexus/dsh:beta-c1ui-20261218`（push 前工作树，含 B3+C1 UI）；证据 `/tmp/astro-c1-ui-browser/20261218-232851/`（不提交；未写入 owner token/配对码，配对码截图已 mask）；专用容器/网络/卷/端口 3082 与 Chrome/profile 已清理，未触碰 3080 与用户 Chrome 9222；正常路径 console errors = 0，未发现 UI 缺陷、代码未改、测试计数不变。**边界**：真实 owner cookie；非 owner 浏览器路径未验（服务端 401/403 有既有测试）；未跑真实模型/设备任务（runner 用 `/bin/true` 只做 enroll/hello/health/poll）；未做可见窗口/移动端/生产入口；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），未更新、无 cutover；C1 UI 代码已随 `84017e7` 提交并推送。

## 明确的边界

- 不要往本目录加插件。插件是 `plugin-cloud/*` 里独立成包、自带 `tests/` 的东西。
- 不要把 `lib/` 拆成新包；设备参考脚本（现位于 `plugin-client/device/runner/runner.mjs`）也不拆成插件包。用户在 2026-12-11 明确说过这两项不做。
- 打包成 `@astronexus/dsh-profile` 那种「只提供 profile 与 patch 的包」也不做，
  profile 仍是 `core/profiles/astronexus/`、`core/profiles/astronexus-web/` 与 `plugin-client/profile-worker/` 三处 + 这个 patch。

## 相关

- 拆包进度与已完成清单：[docs/24](../../docs/24-插件拆分.md)
- 为什么插件必须零 DSH 依赖：[docs/15](../../docs/15-DSH依赖策略.md)
