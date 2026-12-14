# AstroNexus

云端记忆与多 Agent 编排：一个记得你的助手，加上散在各台机器上的手。

```
你 ──▶ 本地 agent（入口）──▶ 云端（记忆 / 编排 / 会话记录权威）──▶ 各台机器（执行）
```

- **记忆只有一份**：写在云端，单写者；设备只读缓存，断网也能用。
- **对话跟着人走，工具跟着机器留**：换台机器继续聊，干活的那台尽量不换。
- **设备只拨出**：不开入站端口，NAT 后面也能接进来。

## 目录

| 目录 | 内容 |
|---|---|
| [`core/`](core/) | 云端：DSH 镜像、插件包、测试（`pnpm run check`） |
| [`dsh-client/`](dsh-client/) | 本地 agent 侧：会话上行、离线 outbox、工具代理（在建） |
| [`plugins/`](plugins/) | 各端共用的插件（暂空） |
| [`docs/`](docs/) | 设计与交接文档，**接手先读 [`docs/00-交接-HANDOFF.md`](docs/00-交接-HANDOFF.md)** |

## 快速开始

```bash
cd core
pnpm install
pnpm run check        # typecheck + 依赖规则 + 191 测试 + workspace 脚本测试
```

本地 agent 侧：

```bash
cd dsh-client
node --test tests/client.test.js tests/outbox.test.js
```

## 不在这个仓库里的东西

部署脚本、反向代理与登录配置、机器地址与密钥**都不进本仓库**（`.gitignore` 里的 `core/ops/`）。
需要时请从私有环境获取；本仓库只保证**代码本身**可以读、可以跑测试。
