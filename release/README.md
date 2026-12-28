# 发行线与发布

cloud 与 client-agent 两条已发布发行线独立发布，分别使用 `cloud-v*`、`client-v*` 标签；client-ui 尚未实现。手机端 Android 客户端将另开一条发布线（尚未实现）；iOS 不发布官方包，只保留源码与构建说明。当前已发布 cloud 0.2.2，client-agent 为 0.1.5；仓库目标 client-agent 0.1.6（未发布）；多租户明确不做。

## 当前已发布

| 发行线 | 产品版本 | Release | 镜像 / 包 | DSH | Node |
|---|---|---|---|---|---|
| cloud | 0.2.2 | [`cloud-v0.2.2`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.2.2) | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.2.2@sha256:086094a91839cd11b4d21e68f54472e7970f58f587f415490eee316a6c761260` | 基座 `0.3.0-rc.4` | `24.22.3` |
| client-agent | 0.1.5 | [`client-v0.1.5`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.5) | `@astronexus/dsh-client-agent`（GitHub Release tarball） | 兼容 `^0.3.0-rc.2`，已验证 `0.3.0-rc.4` | `>=24` |

`release/client.json` 已切到 `0.1.6` / `client-v0.1.6`（未发布）；本表仍是当前已发布版本。cloud 不生成 `latest` 镜像标签，发布包固定到 `tag@digest`。

Release 资产：

- cloud：`astronexus-cloud-<版本>.tar.gz`、`astronexus-cloud-<版本>.manifest.json`、`cloud-deploy-<版本>.sh`。
- client-agent：`astronexus-client-<版本>.tgz`、`astronexus-client-<版本>.manifest.json`（不发布 npm）。

安装与部署见 [Client Agent 说明](../plugin-client/client-agent/README.md)、[云端部署说明](../infra/docker/README.md)。

## 手机端发布策略（2026-12-28）

手机端尚未实现；以下只记录发布策略，不代表已有产物。

- **Android**：官方发布签名 APK，走 GitHub Releases。发布线标签待定（建议 `android-v*`）。release keystore、密码、alias 只放 GitHub Secrets，不进仓库；CI 构建、签名、校验并上传 APK 与 SHA-256。不强制上 Google Play；上架 Google Play 另行决策。
- **iOS**：不发布官方 ipa、TestFlight 或 App Store 包；只保留 iOS 源码和 Xcode 构建说明，由部署者自行签名 / 构建。AN 不承担 Apple Developer Program、证书、描述文件、App Store Connect 与审核。
- 官方只承诺 Android APK；自部署者可以自行构建 Android / iOS。以后若要官方 iOS 包，单独立项。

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
