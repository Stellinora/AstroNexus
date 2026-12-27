# AstroNexus

云端 DSH 基座与插件仓库：云端只运行一个 DSH 进程，记忆、反思、编排、设备连接与权限以独立插件包共享 `ctx` 与一个 SQLite 连接。

## 快速开始

需要 Node `>=24.22.3` 与 `pnpm@12.15.0`。

```bash
pnpm install
pnpm run check        # typecheck + 依赖规则 + 测试 + workspace 脚本测试
```

## 文档

- [core/README.md](core/README.md) — 云端 DSH 基座、固定版本与安全边界
- [core/DSH.md](core/DSH.md) — DSH 宿主、profile 与装配
- [docs/README.md](docs/README.md) — 设计、安全与部署文档
- [infra/docker/README.md](infra/docker/README.md) — 部署、备份与恢复

## 发行

- [AstroNexus Cloud 0.2.0](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.2.0)
- [AstroNexus Client Agent 0.1.5](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.5)
