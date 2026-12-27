# AstroNexus Core · 云端 DSH 基座

云端只运行一个 DSH 进程；记忆、反思、编排、设备连接与权限是共享 `ctx` 与一个 SQLite 连接的独立插件包。

## 固定版本

- DSH `0.3.0-rc.4`：`infra/docker/Dockerfile` 的 `ARG DSH_VERSION` 与 `plugin-cloud/bundle/package.json` 的 `engines.dsh` 必须一致。
- Node `^24.22.3 || >=26.13.1`；基础镜像 `node:24.22.3-bookworm-slim@sha256:873f586f…`（linux/amd64，`NODE_IMAGE` 可覆盖）。
- 升级前先读 [docs/15-DSH依赖策略.md](../docs/15-DSH依赖策略.md)。

## 组成

- 插件：`plugin-cloud/`（云端）与 `plugin-client/`（设备侧、`profile-worker`）。
- 部署与运维：`infra/docker/`（Dockerfile、entrypoint、compose、备份恢复），见 [infra/docker/README.md](../infra/docker/README.md)。
- 共享内核：`core/packages/domain/`（纯 TS，无 DSH 依赖）；`protocol/`、`schema/` 为占位。
- profile、装配与命令：见 [DSH.md](DSH.md)。
- 上游补丁：`core/patches/`（0001–0007），见 [patches/README.md](patches/README.md)。

## 校验

```bash
pnpm install --frozen-lockfile
pnpm run check
docker compose -f infra/docker/compose.yml config

DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config
DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --no-open --port 3080
```

## 安全边界

- 连接只有两条：人 → 云端（DSH owner 登录）、设备 → 云端（反向长轮询）。设备 bearer token 与 owner 登录不互用，云端不主动连设备。
- 插件不 import `@deepseek-ai/*`（唯一例外：DSH NEXT host-only 的 `plugin-client/client-agent/`）；`domain/` 不依赖 DSH。
- 权限按 `(session, device, capability)` 作用域授予；云端不注册权限模型工具。
- 反思异步执行，不在对话热路径；写入路径不做 LLM、不做 embedding；知识库与经验库分开建模。
- 工作区是信任根 + 多设备目录清单（`workspace.json`）；任务状态为 `pending / running / done / failed / cancelled`，同一任务同时只有一个有效租约。
- 凭据矩阵与部署边界见 [infra/docker/README.md](../infra/docker/README.md) 与 [docs/33-认证分层.md](../docs/33-认证分层.md)。

更多见 [core/DSH.md](DSH.md) 与 [docs/README.md](../docs/README.md)。
