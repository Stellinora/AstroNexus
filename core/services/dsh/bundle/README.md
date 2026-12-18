# services/dsh/bundle/ · 界面品牌 + 设备参考脚本

**状态：不拆分（2026-12-11 决定）；设备 runner 原位维护。** 2026-12-15 曾在 runner 原位加入请求层，2026-12-17 随 C4 删除旧请求层/capability 模式（当前只有 `dsh` 模式）；2026-12-18 又在 runner 原位加入 D1 每任务 loopback 权限桥（worker env 去掉所有 `ASTRO_*` 含设备 token、secret redact）。设备侧权限插件在 `packages/device-permission`，由 `profile-worker` 挂载，不在 bundle 里；品牌没有新改动。

这个包曾经是「所有插件挤在一起」的那一个。插件已经按功能搬进 `packages/*`
（见 [docs/24](../../../../docs/24-插件拆分.md)），现在只剩两样东西——品牌不再单独成包、设备脚本不搬进 `packages/*`；这是「不拆分」，不是禁止原位修改：

| 内容 | 位置 | 为什么留着 | 不做什么 |
|---|---|---|---|
| 界面品牌 | `lib/`（`client.js` 注入 CSS 变量）、`locale/`、`services/dsh/brand/` | 云端镜像要它来改标题与配色；宿主入口 `lib/index.js` 是空函数 | **不单独拆成主题插件包**。只有客户端资源，拆出去只是把一份 CSS 换个 package.json |
| 设备端参考脚本 | `src/executor/device-runner/runner.mjs` | 它是一份能跑通的设备侧实现，也是 `device-runner.test.js` 的被测对象 | **不打包、不搬进 `packages/*`**。设备端由用户自己写，这份只作参考 |

## 装配仍然在这里

`cordis.patch.yml` 仍是本部署的装配清单：它插入我们自己的插件行
（现在指向 `packages/*` 里的独立包），也负责关掉上游那些会登录/上报 DeepSeek 的行。
**新增插件行请改这里**，但插件代码不要写回这个目录。

## 明确的边界

- 不要往 `src/` 里加插件。插件是 `packages/*` 里独立成包、自带 `tests/` 的东西。
- 不要把 `lib/` 或 `src/executor/` 拆成新包。用户在 2026-12-11 明确说过这两项不做。
- 打包成 `@astronexus/dsh-profile` 那种「只提供 profile 与 patch 的包」也不做，
  profile 仍是 `services/dsh/profile*/` 三个目录（astronexus / astronexus-web / worker）+ 这个 patch。

## 相关

- 拆包进度与已完成清单：[docs/24](../../../../docs/24-插件拆分.md)
- 为什么插件必须零 DSH 依赖：[docs/15](../../../../docs/15-DSH依赖策略.md)
