# core/DSH · DSH 宿主、profile 与装配

云端与设备执行器各只运行一个 DSH 进程；插件独立成包，`plugin-cloud/bundle/` 负责公共装配，Web 专属行在 `plugin-cloud/web-bundle/`。

## profile

- `astronexus`（`core/profiles/astronexus/`）：base + headless + bundle。
- `astronexus-web`（`core/profiles/astronexus-web/`）：base + web-app + bundle + web-bundle；默认端口 3080。
- `worker`（`plugin-client/profile-worker/`）：base + headless；设备执行器，不装 bundle，挂载 `@astronexus/dsh-plugin-device-permission`。

装配顺序：bundle patch（`dsh.profile.bundles` 顺序）→ profile 的 `cordis.patch.yml` → `$DSH_HOME/cordis.patch.yml` → `--patch <path>`。

插件行在 `plugin-cloud/bundle/cordis.patch.yml`；部署级配置（`gateway` 的 `agents`/`tokens`、`device-provider` 实例、provider key）在 `$DSH_HOME/cordis.patch.yml`。`$DSH_HOME` 是卷，entrypoint 只补齐缺失的 profile 包与配置，不覆盖已有 `cordis.patch.yml`。

## 命令

```bash
dsh --profile astronexus --dump-config
dsh --profile astronexus-web --dump-config
dsh --profile astronexus-web --no-open --port 3080
```

`dsh` 与 profile 的安装见 [docs/23-各端安装.md](../docs/23-各端安装.md)。

## 约束

- 插件入口只做注册与适配，业务算法在 `core/packages/domain/`；插件不 import `@deepseek-ai/*`（唯一例外：DSH NEXT host-only 的 `plugin-client/client-agent/`）。
- 设备 runner 是独立脚本 `plugin-client/device/runner/runner.mjs`，不随仓库更新自动同步到设备。
- 版本、Node 要求与升级路径见 [README.md](README.md) 与 [docs/15-DSH依赖策略.md](../docs/15-DSH依赖策略.md)。
- 插件拆分见 [docs/24-插件拆分.md](../docs/24-插件拆分.md)；仓库结构见 [docs/38-仓库结构.md](../docs/38-仓库结构.md)。
