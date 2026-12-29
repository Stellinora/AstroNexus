# 发行线与发布

cloud 与 client-agent 两条已发布发行线独立发布，分别使用 `cloud-v*`、`client-v*` 标签；client-ui 尚未实现。手机端 Android 客户端将另开一条发布线（尚未实现）；iOS 不发布官方包，只保留源码与构建说明。当前稳定 cloud 0.2.5，client-agent 为 0.2.0；当前预发布 cloud 0.3.0-alpha.4；多租户明确不做。

## 当前预发布

| 发行线 | 产品版本 | Release | 镜像 | DSH |
|---|---|---|---|---|
| cloud | 0.3.0-alpha.4 | [`cloud-v0.3.0-alpha.4`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.3.0-alpha.4) | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.3.0-alpha.4@sha256:9e482acb61b409e041974397e27e891c7e98723942388827f4fa1ff0d22f4dd3` | 基座 `0.3.0-rc.4` |

预发布不是生产 cutover 声明；当前生产仍以稳定版为准。

## 当前已发布

| 发行线 | 产品版本 | Release | 镜像 / 包 | DSH | Node |
|---|---|---|---|---|---|
| cloud | 0.2.5 | [`cloud-v0.2.5`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.2.5) | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.2.5@sha256:2ed34f4ce7755791f356a61ea2e4e5fdd2f4858b371dda4728587b3f31f032ca` | 基座 `0.3.0-rc.4` | `24.22.3` |
| client-agent | 0.2.0 | [`client-v0.2.0`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.2.0) | `@astronexus/dsh-client-agent`（GitHub Release tarball） | 兼容 `^0.3.0-rc.2`，已验证 `0.3.0-rc.4` | `>=24` |

cloud 不生成 `latest` 镜像标签，发布包固定到 `tag@digest`。

Release 资产：

- cloud：`astronexus-cloud-<版本>.tar.gz`、`astronexus-cloud-<版本>.manifest.json`、`cloud-deploy-<版本>.sh`。
- client-agent：`astronexus-client-<版本>.tgz`、`astronexus-client-<版本>.manifest.json`、`astronexus-client-<版本>.manifest.json.sig`（不发布 npm）。

安装与部署见 [Client Agent 说明](../plugin-client/client-agent/README.md)、[云端部署说明](../infra/docker/README.md)。

## 手机端发布（Android）

Android 客户端当前在 `mobile/`（AstroNexus fork of `sorsama/deepseek-harness-mobile`，尚未并入 AN git）；只保留 `astronexus` flavor，包名 `com.astronexus.mobile`，应用名 `AstroNexus`。当前 release APK 只用临时测试 keystore 验证过签名链路；正式发布仍待项目自己的 keystore 与 CI 接入。

- **Android**：官方发布签名 APK，走 GitHub Releases，标签 `android-v*`。release keystore、密码、alias 只放 GitHub Secrets，不进仓库；`mobile/.github/workflows/release.yml` 构建、签名、校验并上传 `AstroNexus-<版本>.apk` 与 `SHA256SUMS.txt`。不强制上 Google Play；上架 Google Play 另行决策。
- 需要的 secrets：`ANDROID_RELEASE_KEYSTORE_BASE64`、`ANDROID_RELEASE_KEYSTORE_PASSWORD`、`ANDROID_RELEASE_KEY_ALIAS`、`ANDROID_RELEASE_KEY_PASSWORD`。
- 构建命令：`./gradlew :app:assembleAstronexusRelease`（签名环境变量 `DSH_KEYSTORE` / `DSH_KEYSTORE_PASSWORD` / `DSH_KEY_ALIAS` / `DSH_KEY_PASSWORD`）；版本来自 `android-v<版本>` 标签。
- Android push 使用 UnifiedPush（不依赖 GMS/FCM）；用户需安装 ntfy 等 distributor，Gateway 部署需配置 `CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS`（如 `ntfy.sh` 或自托管 host[:port]），否则发送 fail closed。
- App 后台长连接存活时，DSH 原生审批/提问/会话完成优先由长连接通知显示；UnifiedPush 作为 App 被终止时的兜底，以及 AN 设备权限/任务/升级事件的通知通道。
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

### client-agent 签名契约

- 私钥只放 GitHub Environment `client-agent-release` 的 secret `CLIENT_RELEASE_SIGNING_PRIVATE_KEY`（PEM PKCS8 或 base64 的 raw 32 字节 Ed25519 seed）。
- key id 放同一 environment 的 variable `CLIENT_RELEASE_SIGNING_KEY_ID`（也接受同名 secret，例如 `client-release-1`）；manifest 的 `signing.keyId` 必须与固定公钥中的 keyId 一致。
- 本地等价环境变量：`CLIENT_RELEASE_SIGNING_PRIVATE_KEY` 或 `CLIENT_RELEASE_SIGNING_PRIVATE_KEY_FILE`（也可用 `--signing-key-file`）加 `CLIENT_RELEASE_SIGNING_KEY_ID`。release 模式缺任一项失败；verification 模式可无签名。
- 本地复核：`node release/scripts/client-release.mjs verify --manifest <manifest> --signature <manifest>.sig --tarball <tgz> --keys <pinned-keys.json> --version <版本>`。
- 固定公钥位置：仓库内 `plugin-client/client-agent/updater/keys/client-release-keys.json`（release workflow 用它复核签名），云端 gateway 的 `clientReleaseSigningKeys` / `clientReleaseSigningKeysPath` / `ASTRONEXUS_CLIENT_RELEASE_SIGNING_KEYS_PATH` / `ASTRONEXUS_CLIENT_RELEASE_SIGNING_KEYS`，设备 helper 的 `trustedKeysFile`。公钥固定在仓库/云端/helper；私钥值不进仓库、不进聊天，只放 GitHub Environment secret，由 release owner 配置。

### 通用

- 稳定版/预发布由元数据 `prerelease` 决定（稳定版使用 `--latest`）。
- 已发布的 tag 与 Release 不移动、不覆盖；发布由负责人手工打标签触发。
