# AstroNexus

## 快速开始

需要 Node `>=24.22.3` 与 `pnpm@12.15.0`。

```bash
pnpm install
pnpm run check        # typecheck + 依赖规则 + 测试 + workspace 脚本测试
```

命令入口是仓库根的 `package.json` / `pnpm-workspace.yaml` / `pnpm-lock.yaml`，不再先 `cd core`。

## 目录设计

| 目录 | 内容 |
|---|---|
| [`core/`](core/) | 云端 DSH 基座与共享 core 包（`domain` / `protocol` / `schema`、profiles、brand、patches、tests）；见 [core/README.md](core/README.md) 与 [core/DSH.md](core/DSH.md) |
| [`plugin-cloud/`](plugin-cloud/) | 云端插件（bundle、memory、reflect、gateway、orchestrate、workspace、permission、session-ops、web-search、device-provider） |
| [`plugin-client/`](plugin-client/) | 客户端插件与设备侧（device-permission、device runner、device/linux、device/windows、profile-worker、tests）；旧本地客户端归档在 [`plugin-client/archive/dsh-client/`](plugin-client/archive/dsh-client/) |
| [`docs/`](docs/) | 设计与贡献者文档，见 [`docs/README.md`](docs/README.md) |
| [`infra/`](infra/) | Docker（Dockerfile / entrypoint / compose / 备份恢复）、vendor、scripts、tests、mcp；见 [infra/docker/README.md](infra/docker/README.md) |

## 下载

| 发行线 | Release |
|---|---|
| AstroNexus Cloud | [`cloud-v0.1.1`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.1) |
| AstroNexus Client Agent | [`client-v0.1.1`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.1) |
