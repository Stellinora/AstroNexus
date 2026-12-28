# 发行线与发布

cloud 与 client-agent 两条发行线独立发布，分别使用 `cloud-v*`、`client-v*` 标签；client-ui 尚未实现。当前已发布 cloud 0.2.0，client-agent 为 0.1.5；仓库目标 cloud 0.2.1（未发布）；多租户明确不做。

## 当前已发布

| 发行线 | 产品版本 | Release | 镜像 / 包 | DSH | Node |
|---|---|---|---|---|---|
| cloud | 0.2.0 | [`cloud-v0.2.0`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.2.0) | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.2.0@sha256:e3a6f4737dfd28e85160c5d3e79c5fc424a626297438a92402281ece173c6889` | 基座 `0.3.0-rc.4` | `24.22.3` |
| client-agent | 0.1.5 | [`client-v0.1.5`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.5) | `@astronexus/dsh-client-agent`（GitHub Release tarball） | 兼容 `^0.3.0-rc.2`，已验证 `0.3.0-rc.4` | `>=24` |

`release/cloud.json` 已切到 `0.2.1` / `cloud-v0.2.1`（未发布）；本表仍是当前已发布版本。cloud 不生成 `latest` 镜像标签，发布包固定到 `tag@digest`。

Release 资产：

- cloud：`astronexus-cloud-<版本>.tar.gz`、`astronexus-cloud-<版本>.manifest.json`、`cloud-deploy-<版本>.sh`。
- client-agent：`astronexus-client-<版本>.tgz`、`astronexus-client-<版本>.manifest.json`（不发布 npm）。

安装与部署见 [Client Agent 说明](../plugin-client/client-agent/README.md)、[云端部署说明](../infra/docker/README.md)。

## 发布步骤

### cloud

1. 更新 `release/cloud.json` 的版本、`tag`、`channel`/`prerelease`，保持 DSH 基座与 Dockerfile 一致；跑仓库检查。
2. 提交并推送到 `main`；确认 `cloud-release` Environment 与 `cloud-v*` 标签保护。
3. 在目标提交创建并推送 `cloud-v<版本>` 标签。
4. 构建并推送镜像后自动创建 GitHub Release；同名镜像或 Release 已存在时失败，不覆盖。

### client-agent

1. 同步更新 `release/client.json` 与 `plugin-client/client-agent/package.json` 的版本、`tag`、`dsh.compatibility` 和 Node 要求；跑仓库检查。
2. 提交并推送到 `main`；确认 `client-agent-release` Environment 与 `client-v*` 标签保护。
3. 在目标提交创建并推送 `client-v<版本>` 标签。
4. 构建插件 tarball 后自动创建 GitHub Release；不执行 npm publish。

### 通用

- 稳定版/预发布由元数据 `prerelease` 决定（稳定版使用 `--latest`）。
- 已发布的 tag 与 Release 不移动、不覆盖；发布由负责人手工打标签触发。
