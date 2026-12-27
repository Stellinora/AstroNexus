# plugin-cloud/web-bundle · Web 专属装配层

2026-12-27 新增，修复“部署更新/重启吞掉 Web UI provider”的根因。

## 为什么单独一层

- 镜像管理的 Web 专属行（preset-*、Web 账号/反馈/遥测关闭项、theme/ui 插入）原来放在
  `core/profiles/astronexus-web/cordis.patch.yml`。
- 该文件同时是 DSH 的**用户 profile patch**：Web UI 的模型 provider、默认模型等设置由
  `configEditor` 写到这里。入口脚本每次启动整份覆盖，用户配置就丢失。
- 现在把镜像管理的 Web 行移到本 bundle；profile 的 `cordis.patch.yml` 只保留用户/Web UI
  覆盖。bundle 层在 profile 用户层之前应用，所以用户设置始终覆盖镜像默认值。

## 迁移

入口脚本对旧卷执行 `profile-migrate.mjs`：把用户 profile patch 中与托管 Web bundle 行
（或上一版托管基线）完全相同的行移除，保留用户修改过的行和 provider 行；并保存托管基线。
之后升级镜像时，未修改的托管行会随 bundle 更新，用户修改/新增的行继续保留。

## 文件

- `cordis.patch.yml`：Web 专属 preset 覆盖、关闭项、theme/ui 插入。
- `lib/index.js`：空 host 入口；本包只作为 bundle layer 加载。
- `package.json`：`dsh.bundle.patch` 指向 `cordis.patch.yml`。

用户层见 `core/profiles/astronexus-web/cordis.patch.yml`（`[]`）。
