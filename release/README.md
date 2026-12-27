# 产品发行线与工作流

本目录管理独立发行的 cloud 与 Client Agent 产品线，流程按 **3×3** 矩阵拆分
（工作流文件都在仓库 `.github/workflows/`）：

- **cloud**：`check-cloud` → `build-cloud` → `release-cloud`；元数据 `release/cloud.json`，标签
  `cloud-v*`。
- **client-agent**：`check-client-agent` → `build-client-agent` → `release-client-agent`；元数据
  `release/client.json`，标签 `client-v*`（兼容已发布的 0.1.0-beta.1）。
- **client-ui**：后续目标；`check-client-ui` / `build-client-ui` / `release-client-ui` 当前仅为
  占位 workflow，未来使用独立 `client-ui-v*` 标签线。

build workflow 只构建并上传本次构建物；对应 release workflow 在该 build 成功结束后由
`workflow_run` 触发，消费构建物、打包发布资产并创建 GitHub Release。`client-ui` 三条占位仅支持
`workflow_dispatch`，手工触发会明确报错，提醒该目标尚未实现。旧 `core-tests` / `cloud-image` /
`client-release` 工作流已移除。

两条发行线的 **`0.1.0` 正式版**已于 2026-12-21 发布（`channel: stable`、`prerelease: false`）：
[`cloud-v0.1.0`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.0)、
[`client-v0.1.0`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.0)。
`0.1.0-beta.1` 仍保留（由当时旧 cloud/client 标签工作流产出）：
[`cloud-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.0-beta.1)、
[`client-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.0-beta.1)。
正式版不生成 `latest` 镜像标签、不发布 npm；`0.1.0` 稳定版 GitHub Release 使用 `--latest`，
不再标记 prerelease。两条线各自有产品版本、标签、DSH 基座/兼容范围和发布资产，互不绑定；
正式 Release 的发布不等于生产已 cutover。

两条发行线的 **`0.1.1` 正式版**已于 2026-12-24 发布（`channel: stable`、`prerelease: false`）：
[`cloud-v0.1.1`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.1)、
[`client-v0.1.1`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.1)。
`0.1.0` 与 `0.1.0-beta.1` 的已发布标签/资产保留；发布步骤仍按下文执行。

两条发行线的 **`0.1.2` 正式版**已于 2026-12-24 发布（`channel: stable`、`prerelease: false`）：
[`cloud-v0.1.2`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.2)、
[`client-v0.1.2`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.2)。

两条发行线的 **`0.1.5` 正式版**已于 2026-12-25 发布（`cloud-v0.1.5` / `client-v0.1.5`，
`channel: stable`、`prerelease: false`）：
[`cloud-v0.1.5`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.5)、
[`client-v0.1.5`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.5)。
`0.1.4` 与 `0.1.3` 没有单独发布，改动合并入 `0.1.5`。发布步骤仍按下文执行。

云端发行线的 **`0.2.0` 正式版**已于 2026-12-27 发布（`cloud-v0.2.0`，`channel: stable`、
`prerelease: false`）：
[`cloud-v0.2.0`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.2.0)。
镜像 `ghcr.io/stellinora/astronexus-dsh:cloud-v0.2.0@sha256:e3a6f4737dfd28e85160c5d3e79c5fc424a626297438a92402281ece173c6889`；
本版只发布 cloud 发行线，client-agent 保持 `0.1.5`，无变更。

云端发行线的 **`0.1.6` 正式版**已于 2026-12-25 发布（`cloud-v0.1.6`，`channel: stable`、
`prerelease: false`）：
[`cloud-v0.1.6`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.6)。
本次只发布 cloud 发行线，修复 0.1.5 的会话删除缺陷；client-agent 保持 `0.1.5`，无变更。

`0.1.x` 功能冻结在 `0.1.6`；后续功能进入 `0.2.0`。若 `0.1.6` 出现回归，仍按补丁流程发布
`0.1.7`。

> **0.2.0 已发布（2026-12-27）**：`cloud-v0.2.0`（stable）；本版内容为 Web UI/品牌/插件拆分、
> 身份/模式、provider 丢失修复；**多租户明确不做**；C7/D3/D5/D6、跨 DSH 回滚、真实 release
> `upgrade.sh` 升级等仍为后续项，未随 0.2.0 关闭。

> **资产收敛（2026-12-20 起）**：后续 cloud Release 只发布部署包、manifest 和首次部署脚本；
> client-agent Release 只发布插件 tarball 和 manifest。`0.1.0-beta.1` 仍保留其发布时的旧资产
> 集合。具体见下方“Release 资产”。

> **0.1.0 正式版验收**：本分支的实际验证、待真实环境验收项与合并前置条件见
> [`0.1.0-acceptance.md`](0.1.0-acceptance.md)。该文件中的“已执行”仅指隔离环境，不代表线上/真机已通过。

## 版本口径（不要混在一起）

| 概念 | 唯一来源 | 当前值 | 说明 |
|---|---|---|---|
| 云端产品版本 | `release/cloud.json` 的 `version` | `0.2.0` | 只用于云端发行线、Release 标签、GHCR 标签与部署包 |
| 云端 Release 标签 | `release/cloud.json` 的 `tag` | `cloud-v0.2.0` | 必须等于 `cloud-v<version>`；由工作流校验 |
| 云端 DSH 基座版本 | `infra/docker/Dockerfile` 的 `ARG DSH_VERSION` | `0.3.0-rc.4` | 独立记录、独立升级；不随产品版本改名；升级记录见 docs/15 §十 |
| 云端基座 Node 版本 | `infra/docker/Dockerfile` 的 `ARG NODE_IMAGE` | `24.22.3` | 发布元数据必须与 Dockerfile 一致 |
| 云端镜像 | `release/cloud.json` 的 `image.repository` + Release 标签 | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.2.0`（固定到 manifest digest） | 不生成 `latest`；发布包固定到 `tag@digest` |
| 客户端产品版本 | `release/client.json` 的 `version` | `0.1.5` | 只用于客户端发行线；必须与客户端包版本一致 |
| 客户端 Release 标签 | `release/client.json` 的 `tag` | `client-v0.1.5` | 必须等于 `client-v<version>`；由工作流校验 |
| 客户端 DSH 兼容范围 | `release/client.json` 的 `dsh.compatibility` | `^0.3.0-rc.2` | 必须与客户端包 `engines.dsh` 一致 |
| 客户端已验证 DSH 版本 | `release/client.json` 的 `dsh.validated` | `0.3.0-rc.4` | 记录实际隔离宿主验证版本，不随产品版本改名（`^0.3.0-rc.2` 范围也覆盖 rc.2） |
| 客户端包 | `release/client.json` 的 `package.name` + `package.path` | `@astronexus/dsh-client-agent`（`plugin-client/client-agent`） | 版本与产品版本一致；npm 侧仍为 `private`，通过 GitHub Release tarball 分发 |
| 客户端 Node 要求 | `release/client.json` 的 `node` | `>=24` | 必须与客户端包 `engines.node` 一致 |

为什么**不改**根 `package.json`、`plugin-cloud/bundle/package.json` 或各插件的版本：

- 根 `package.json` 是私有 monorepo 工具入口（`0.0.0`），同时覆盖云端与客户端。把它改成
  `0.1.0` 会把两条产品线和所有内部包绑在同一个版本上，与本目录的独立发行目标冲突。
- `plugin-cloud/bundle` 与各插件是 workspace 内部包。它们的版本变化应按各自包的生命周期管理，
  不等于产品发布版本；本目录没有批量修改它们，以免无说明地制造版本耦合。
- 客户端发行线有自己的 `release/client.json`，其产品版本必须等于客户端包版本；这仍然不把
  客户端版本绑定到云端版本。两条线可以独立进入下一个 beta/稳定版本。

`release/scripts/cloud-release.mjs` 会校验：产品版本、标签、prerelease/channel、仓库/GHCR
仓库形状、`base.dsh` 与 Dockerfile `DSH_VERSION` 及 `plugin-cloud/bundle` 的 `engines.dsh`
一致、`base.node` 与 Dockerfile 的 Node 基础镜像一致；它不会修改这些文件。

`release/scripts/client-release.mjs` 会校验：产品版本、标签、prerelease/channel、仓库、包名与
包路径、`package.json` 的 name/version、`engines.dsh`/`engines.node`、bundle patch 与 Client
入口文件存在；它还会拒绝 `dependencies`/`optionalDependencies`/`peerDependencies` 中的
`workspace:`、`link:`、`file:`、`portal:` 等本地说明符，避免把本地 link 当成发布方案。打包时
它用 `pnpm pack` 生成 tarball，并检查必需文件/禁止项（tests、`.git`、env/凭据/key/log 等）、
只允许 `bundledDependencies` 的运行时依赖子树进入 `package/node_modules/`，以及包内
`package.json` 的身份、engines、依赖说明符和必须自带的 `@deepseek-ai/schemastery` /
`@deepseek-ai/cosmokit` manifest。

## 标签与 Release 约定

### cloud

- 推送 `cloud-v*` 标签（例如 `cloud-v0.1.0`）触发 `build-cloud`：校验标签等于
  `release/cloud.json` 的 `tag` 且标签提交是 `origin/main` 的历史祖先，构建并推送不可变 GHCR
  镜像（`cloud-v<产品版本>`，不生成 `latest`），并上传 `cloud-build` 元数据 artifact。
- `build-cloud` 成功后，`release-cloud` 由 `workflow_run` 触发：下载 `cloud-build` 元数据与构建
  提交，验证标签/版本，打包部署包，上传 `cloud-release-assets`，再用 `gh release create` 创建
  GitHub Release（按元数据决定 prerelease 或 stable）。GitHub Release 只上传部署包、manifest
  与 `cloud-deploy` 脚本；部署包、升级脚本、
  release notes 和校验和保留在内部 `cloud-release-assets` artifact 中。发布前再次用 GitHub API
  复核远端标签仍指向本次构建提交；同名 Release 已存在时拒绝覆盖。dispatch 触发的 build 会被
  release workflow 的 job 条件跳过。
- `build-cloud` 的 `workflow_dispatch` 是 **build-only 验证**：只构建镜像（不登录 GHCR、不推送、
  不生成部署验证包）；打包逻辑仍由 `release/cloud-release.mjs` 的本地测试覆盖。旧
  `workflow_dispatch` 的部署验证包已随 build/release 拆分移除。
- 元数据为 prerelease 时显式 `--prerelease --latest=false`；稳定版元数据使用 `--latest`。不引入
  第三方 release action。

### client-agent

- 推送 `client-v*` 标签（例如 `client-v0.1.0`）触发 `build-client-agent`：校验标签等于
  `release/client.json` 的 `tag` 且标签提交是 `origin/main` 的历史祖先，用 `pnpm pack` 产出并校验
  tarball，上传 `client-agent-build`（tarball + 构建元数据）。当前 tag 线沿用 `client-v*`，以兼容
  已发布的 client-agent 0.1.0-beta.1；工作流与目标名称为 client-agent。
- `build-client-agent` 成功后，`release-client-agent` 由 `workflow_run` 触发：下载构建产物，通过
  `--prebuilt-tarball` 生成 manifest、安装说明、安装脚本、发布说明与 `SHA256SUMS`，上传
  `client-release-assets`，再用 `gh release create` 创建 GitHub Release（按元数据决定 prerelease 或
  stable）。GitHub Release 只上传
  插件 tarball 与 manifest；安装说明、安装脚本、release notes 和校验和保留在内部 artifact 中。
  不会重新 `pnpm pack`。发布前用 GitHub API 复核远端标签仍指向构建提交；dispatch 触发的 build
  会被 release workflow 的 job 条件跳过。
- `build-client-agent` 的 `workflow_dispatch` 只生成验证用 tarball 与 `client-agent-build` artifact；
  不创建 GitHub Release，不发布 npm registry。
- `client-v*` 标签线只服务 client-agent（当前为 DSH 适配器）；未来 client-ui 使用独立
  `client-ui-v*` 标签线和独立 release workflow，不复用 `client-v*` 标签或资产。
- 包在 npm 侧仍是 `private: true`，资产是 GitHub Release 上的 npm 风格 tarball，供目标 DSH profile
  的 pnpm 安装；**不发布 npm**。

### client-ui

- 当前没有实现；`check-client-ui` / `build-client-ui` / `release-client-ui` 只是占位 workflow。
  未来目标开始后替换占位、定义真实检查/构建/打包逻辑，并使用 `client-ui-v*` 标签线。
- 三条占位目前只支持手工 `workflow_dispatch`，手工触发会明确失败；不自动运行，也不发布资产。

### 共同

- 普通 `main` push / `pull_request` 只触发 check workflows；不会自动构建或发布。只有对应
  `cloud-v*` / `client-v*` 标签会触发 build，build 成功后才由 release workflow 消费产物并发布。
- 建议在 GitHub 仓库设置中为 `cloud-release` 与 `client-agent-release` 两个 Environment 分别配置
  required reviewers，并对 `cloud-v*` / `client-v*` 标签配置 ruleset/protection、对 `main` 配置
  分支保护；client-ui 开工时另建 `client-ui-release`。工作流里的 `environment: ...` 只是引用；
  **未配置保护规则时不会产生人工审批**，本仓库不能代替 GitHub 侧设置。2026-12-19 的 0.1.0-beta.1
  发布是在未配置这些 required reviewers 的状态下由 Actions token 直接完成的；后续接入个人 GitHub
  插件/PAT 时再切换发布身份。
- GitHub Actions 的 action 版本沿用在用工作流的官方 action 版本标签（`actions/*`、`docker/*`、
  `pnpm/*`）；没有引入来源不明的第三方 release action。若之后需要固定到完整 commit SHA，可在
  单独变更中统一加固。

## Release 资产

从 `0.1.0` 起的 cloud Release 只发布：

- `astronexus-cloud-<版本>.tar.gz`：版本化部署包（compose、env 示例、backup/restore、
  deploy/upgrade 包内脚本、部署说明、`release.json`、`release.env`、包内 `SHA256SUMS`）。
- `astronexus-cloud-<版本>.manifest.json`：与包内 `release.json` 相同的机器可读清单。
- `cloud-deploy-<版本>.sh`：从该 Release 下载部署包、校验内嵌 SHA-256 后执行 `deploy.sh` 的
  首次部署脚本。

不再把 `cloud-upgrade-<版本>.sh`、`RELEASE_NOTES.md`、`SHA256SUMS` 作为独立 Release 资产上传。
release notes 仍显示在 GitHub Release 页面；升级使用新部署包内的 `upgrade.sh`。部署包内部的
`SHA256SUMS` 保留用于包内文件校验。

从 `0.1.0` 起的 client-agent Release 只发布：

- `astronexus-client-<版本>.tgz`：版本化 DSH NEXT 插件 tarball（由 `pnpm pack` 生成；包含
  Host 入口、Client 配置页、lib、locale、icon、README）。
- `astronexus-client-<版本>.manifest.json`：机器可读清单（产品/包版本、DSH 兼容与已验证版本、
  tarball 文件名与 SHA-256、private 标记、依赖、来源提交）。

不再把 `client-install-<版本>.sh`、`INSTALL.md`、`RELEASE_NOTES.md`、`SHA256SUMS` 作为独立 Release
资产上传；安装使用 DSH 命令，release notes 仍显示在 GitHub Release 页面。`-verification` 构建的
tarball/manifest 保留 `-verification` 后缀；它们不是 Release 资产。客户端 tarball 不发布到 npm
registry，包内 `private` 保持原样。

## 安装/部署入口

**cloud**：GitHub Release 部署包优先；bootstrap 默认安装目录为 `$PWD/astronexus-cloud`
（可用 `--dir` 或 `ASTRO_CLOUD_DIR` 覆盖）。部署主机只需要 bash、Docker/Compose、`sha256sum`、
`tar`、`curl` 或 `gh`；不需要 Node。Node 只在发布构建（打包资产）中用于元数据校验/清单生成。

**client**：在目标 DSH 主机上从 `client-v<版本>` Release 下载
`astronexus-client-<版本>.tgz`（可用 manifest 中的 `package.sha256` 校验），放在持久目录。
安装有两条路径，最终都在 **Plugins** → AstroNexus Client Agent → **Configure** 填写
`cloudBaseUrl`、一次性 `pairingCode`，并至少配置一个本地执行目录：

```bash
# DSH CLI：直接装 tarball（显式指定 profile）
dsh plugin --profile <profile> add <persistent-dir>/astronexus-client-<版本>.tgz
```

DSH Desktop 的 **Plugins → Add plugin** 只能选本地目录：解压 tarball 后选择内层 `package/`
（含 `package.json` 的那一层，不是外层解压目录或 `.tgz`）。目录安装是链接，解压目录和其中
的 `node_modules/` 必须保留在原处。Windows 上可用 `tar -xzf .\astronexus-client-<版本>.tgz -C
<持久目录>`（或 7-Zip），再在 Add plugin 中选择 `<持久目录>\package`。

前提：DSH CLI 0.3 满足 `release/client.json` 的 `dsh.compatibility`（当前 `^0.3.0-rc.2`，在
`0.3.0-rc.4` 上验证；rc.2 也做过隔离兼容冒烟）、Node 满足 `node`（当前 `>=24`）、`pnpm` 在 PATH 上。tarball 通过
`bundledDependencies` 自带 `@deepseek-ai/schemastery`（`~3.20.0`）及其运行时依赖
`@deepseek-ai/cosmokit`，位于包内 `node_modules/`；CLI 安装与解压后从 GUI 选择内层 `package/`
都不再要求目标 profile 从 npm registry 解析它。本流程**不会**自动停止/重启宿主进程；安装后
按 DSH 流程重启/启动目标 profile。**已发布的 `0.1.0-beta.1` tarball 早于自包含打包**，仍按旧
说明需要目标 profile 从 npm registry 解析该依赖；已发布资产不改，需使用后续版本或旧 tarball
走 CLI/手动依赖。

`cloudBaseUrl` 必须是完整设备协议基址，以 `/_astronexus/executor` 结尾，例如
`https://cloud.example/_astronexus/executor`；只填主机地址或根路径会出现 405/404。Configure
页提供完整示例、当前完整地址预览和“复制完整地址”按钮，按钮只复制 `cloudBaseUrl`（非安全
上下文的 HTTP/Tailscale 访问退回选区复制）。配对码是一次性的，默认约 10 分钟有效；过期后
`/enroll` 返回 401，需要云端 owner 重新生成。

配对成功不等于任务可执行：云端 owner 批准的 workspace 目录经本机校验后可直接使用，本机
不需要填写 `allowedRoots` / `workingDirectory`；这两项只是没有云端 target 的任务的可选本地
fallback（两者都为空时这类任务会失败，不会自动创建目录）。按需配置
`declaredCapabilities`/`agentPreset`；本地路径不进入状态接口或日志。云端 owner 还需按 [infra/docker/README.md](../infra/docker/README.md) 的 C8 步骤显式
启用该设备的委派路由（`route <agent-id> --enable`，默认不会因配对自动启用）。当前官方镜像
会自动维护并热加载路由 overlay，不需要手工 `render`；旧镜像/旧手工 overlay 按文档迁移。
未启用时模型侧没有 `device_delegate`。完整说明见 `docs/39-Client-Agent插件.md`。

DSH 的 profile `package.json` 会把本地 tarball 记录为 `file:` 依赖。请把 tarball 保留在持久
目录，**不要在安装后删除或移动**；移动后需要按新路径重新执行
`dsh plugin --profile <profile> add <tarball>`。这是当前不发布 npm registry 时的安装边界。

面向用户的安装说明见 [plugin-client/client-agent/README.md](../plugin-client/client-agent/README.md)
与 [release/client/INSTALL.md.in](client/INSTALL.md.in)（模板；安装说明不作为独立 Release 资产）；
完整技术说明与验证记录见 [docs/39-Client-Agent插件.md](../docs/39-Client-Agent插件.md)。

## 发布步骤（由负责人手工执行，本目录不自动执行）

### cloud

1. 确认 `release/cloud.json` 的产品版本、`prerelease`/`channel`、`tag`、DSH 基座版本与
   Dockerfile/`plugin-cloud/bundle` 一致；跑仓库检查（包含 `infra/tests/cloud-release.test.ts`）。
2. 把需要的改动提交并推送到 `main`；确认 GitHub 侧 `cloud-release` Environment 与标签/分支
   保护（至少考虑 required reviewers 与禁止移动/覆盖 `cloud-v*` 标签）。
3. 可选：在 `main` 上手动 `workflow_dispatch` `build-cloud`，确认 build-only 成功（不登录 GHCR、
   不推送镜像，也不上传部署验证包；打包资产由仓库检查与本地脚本测试覆盖）。
4. 在 `main` 的目标提交上创建并推送 `cloud-v<版本>` 标签（不要移动已发布标签）。
5. `build-cloud` 构建并推送 GHCR 镜像（`cloud-v<版本>`，无 `latest`）并上传 `cloud-build` 元数据；
   成功后 `release-cloud` 消费元数据、打包资产并创建 GitHub Release（元数据为 prerelease 时标预发布，稳定版按 `--latest` 发布）。若镜像 tag 已存在
   或 Release 已存在，工作流会失败而不是覆盖；需要提升产品版本后重新走流程，或由有权限的人在
   确认后清理残留 tag/Release。
6. 发布后用 GitHub Release 资产在隔离环境执行 `cloud-deploy-<版本>.sh`，按包内说明验收；
   真实生产部署/升级仍按仓库 `docs/35` 的残余清单在维护窗口执行。

### client-agent

1. 同时更新 `release/client.json` 与 `plugin-client/client-agent/package.json` 的版本、`tag`、
   `channel`/`prerelease`、`dsh.compatibility`、`engines` 与 Node 要求；跑仓库检查（包含
   `infra/tests/client-release.test.ts` 与客户端包测试）。
2. 把需要的改动提交并推送到 `main`；确认 GitHub 侧 `client-agent-release` Environment 与 `client-v*`
   标签/分支保护（至少考虑 required reviewers 与禁止移动/覆盖已发布标签）。
3. 可选：在 `main` 上手动 `workflow_dispatch`，确认验证 artifact
   `client-agent-build` 只构建、不创建 Release。
4. 在 `main` 的目标提交上创建并推送 `client-v<版本>` 标签（不要移动已发布标签）。
5. `build-client-agent` 打包并校验插件 tarball、上传 `client-agent-build`；成功后
   `release-client-agent` 消费该 tarball，生成并校验 manifest 等内部资产，但只把 tarball 与
   manifest 发布为 GitHub Release 资产。不执行 npm publish。若 Release 已存在，工作流会失败
   而不是覆盖。
6. 发布后手动 `dsh plugin --profile <profile> add <tarball>` 在隔离的 DSH 0.3 profile 中安装并
   验收；不要直接安装到长期使用的 live profile。Configure 页已在隔离 Chromium 中验收，真实云端/模型
   链路仍需按验证计划确认。

如果 tag 已存在但 Release 未创建（例如推送后 Release 步骤失败），已推送的资产不可被同名
静默重建；应先了解失败原因，再由负责人决定是否重跑失败的工作流、补建 Release（tarball 与
manifest 中的 SHA-256 必须匹配）还是提升产品版本重发。不要在未确认的情况下删除或覆盖已发布的
tag/Release。

## 脚本说明

cloud：

- `release/cloud.json`：云端发行线的产品元数据（产品版本、标签、镜像仓库、DSH/Node 基座）。
- `release/scripts/cloud-release.mjs`：校验元数据并对接 Dockerfile/`plugin-cloud/bundle`；
  `meta` 子命令为工作流提供输出，`build` 子命令打包 Release 资产与校验和。
- `release/cloud/deploy.sh`：包内首次部署；只接受已发布包，固定 `release.env` 的镜像。
- `release/cloud/upgrade.sh`：包内升级；停服前校验本包受管文件完整，停服后用**本包**的
  `backup.sh` 备份，再替换受管文件、重固定镜像、预检并启动（不执行目标目录里的旧备份脚本）。
- `release/cloud/bootstrap.sh.in`：GitHub 下载脚本模板（分别生成 deploy/upgrade 资产）。
- `release/cloud/README.md.in`、`release-notes.md.in`：部署说明与发布说明模板。
- `infra/tests/cloud-release.test.ts`：YAML/脚本语法、元数据、资产/校验和、拒绝 verification
  包、build-only 语义与不可变 tag 的静态/行为测试（不执行 Docker 构建）。

client：

- `release/client.json`：客户端发行线的产品元数据（产品版本、标签、包名/包路径、DSH 兼容与
  已验证版本、Node 要求）。
- `release/scripts/client-release.mjs`：校验元数据与客户端包；`pack` 用 `pnpm pack` 产出并校验
  tarball，`build` 子命令可用 `--prebuilt-tarball` 消费 pack 产物，生成 manifest、安装说明、
  安装脚本、发布说明与外部 `SHA256SUMS`；其中只有 tarball 与 manifest 会发布为 GitHub Release
  资产，其余保留在内部 artifact 中。
- `release/client/install.sh.in`：GitHub Release 下载/校验/调用 `dsh plugin ... add` 的安装
  脚本模板；供内部打包和历史版本复用，未来 Release 不再将它作为独立资产上传。
- `release/client/INSTALL.md.in`、`release-notes.md.in`：安装说明与发布说明模板；发布说明会作为
  GitHub Release 正文，INSTALL.md 不作为独立 Release 资产上传。
- `infra/tests/client-release.test.ts`：元数据/包一致性、YAML、tarball 内容、校验和、
  Schemastery 依赖说明、verification 区分的静态/行为测试，以及假 `dsh`/假下载源的安装脚本
  行为测试（不安装到真实 profile，不运行真实 DSH）。

手动隔离验收脚本（不进入 CI；需要外部 DSH CLI，浏览器脚本还需要 Playwright/Chromium）：

- `release/validation/profile-dump-check.mjs <dsh-bin>`：在临时 `HOME`/`DSH_HOME` 中链接仓库
  插件包，检查三个 profile 的 `--dump-config` 是否 exit 0 且无 stderr 警告。
- `release/validation/client-host-smoke.mjs <dsh-bin> <tarball>`：临时 profile 安装 client tarball，
  启动真实 DSH 宿主并对接本机假云端，验证匿名 enroll → Bearer hello/pull。
- `release/validation/client-configure-ui.mjs <dsh-bin> <tarball>`：真实 Chromium 中验证 Configure
  页字段、完整地址预览、保存与“复制完整地址”的剪贴板行为（需要 `PLAYWRIGHT_MODULE` 与
  `CHROME_PATH`）。用法与边界见 [`0.1.0-acceptance.md`](0.1.0-acceptance.md)。

## 本地验证记录（2026-12-19；新拆分 workflow 尚未在 Actions 触发）

- 仓库根 `pnpm run check` 最近一次通过：**436 tests / 434 pass / 0 fail / 2 skipped**（本次
  发行线测试与 3×3 workflow 拆分测试均通过；`typecheck`、依赖守卫与 workspace 脚本测试通过）。
  第一次运行曾出现 `plugin-client/client-agent/tests/runtime.test.js` 中
  “reuses a stored device credential for the same endpoint without enrolling” 的瞬时失败
  （`connecting` vs `connected`）；该文件单独运行与随后全量重跑均通过，本变更未改该实现，需
  单独观察是否为测试竞态。
- 根 `package.json` 的 test 清单现在同时包含 `infra/tests/cloud-release.test.ts` 与
  `infra/tests/client-release.test.ts`；为解析 YAML，根 devDependency `yaml@2.9.1` 是云端
  发行线变更时加入的，本次未再新增依赖或改产品/插件版本。
- 客户端 tarball 验证（隔离本地）：用 `release/scripts/client-release.mjs build --mode release`
  生成的最终 tarball，在独立 `DSH_HOME`/临时 profile 中执行
  `dsh plugin --profile web add <tarball>` 成功（DSH CLI 0.3.0-rc.2），从 npm 解析了
  `@deepseek-ai/schemastery` 3.20.1，`--dump-config` 包含 `astronexus-client-agent` 行。
  验证中发现 profile 的 `package.json` 会把 tarball 记为绝对 `file:` 路径，因此安装脚本
  改为默认把下载文件保留在稳定目录、不再删除下载的 tarball；用生成的安装脚本在另一隔离
  profile 中实跑 `dsh plugin --profile web add` 也成功。**没有**安装到长期使用的 profile；
  未做真实浏览器 Configure 页验收。
- 2026-12-19 晚：0.1.0-beta.1 的 cloud（`cloud-v0.1.0-beta.1`）与 client（`client-v0.1.0-beta.1`）
  已由旧发布工作流在 GitHub Actions 发布；cloud 镜像已推 GHCR，两个 Release 均为 prerelease。
  这些发布发生在 3×3 build/release 拆分之前；新拆分后的 check/build/release workflow 尚未由新
  tag 触发。没有部署主机，也没有 npm publish。
- 拆分后本地未复跑 Docker 构建或真实宿主；客户端真实浏览器视觉、真实云端/模型链路与 Windows
  宿主安装仍未验证。
- 2026-12-20：后续 Release 资产收敛为 cloud（部署包、manifest、`cloud-deploy` 脚本）和
  client-agent（插件 tarball、manifest）；release notes 仍作为 GitHub Release 正文，不再发布为
  独立文件。`pnpm run check` 通过：**436 tests / 434 pass / 0 fail / 2 skipped**。已发布的
  `0.1.0-beta.1` 资产未改动。
- 2026-12-20（本地目录安装修复，尚未 bump 版本）：client-agent tarball 通过
  `bundledDependencies` 在 `package/node_modules/` 自带 `@deepseek-ai/schemastery` 与
  `@deepseek-ai/cosmokit`，CLI 装 tarball 和 DSH Desktop 解压后选内层 `package/` 目录都可加载；
  `client-release.mjs` 校验打包后的依赖清单与 bundle 子树，`infra/tests/client-release.test.ts`
  增加了解压后仅靠包内 `node_modules` 加载入口的测试。Client Configure 页增加
  `cloudBaseUrl` 完整地址预览、`/_astronexus/executor` 明确示例与一键复制（Clipboard API 不可用
  或拒绝时退回选区复制），`client.test.js` 覆盖复制路径。已在隔离临时 DSH_HOME/profile 中用
  DSH CLI 0.3.0-rc.2 验证 tarball 安装与 `link:` 目录安装，`--dump-config-schema` 识别
  `cloudBaseUrl`；真实浏览器仍未验收。已发布 `0.1.0-beta.1` 资产未改，后续发布需要 bump
  版本/标签。
- 已知发布前残余：当前 `INSTALL.md`/release notes 模板已按自包含 tarball 与 GUI/CLI 双路径
  更新；已发布的 `0.1.0-beta.1` 仍保留其旧 `INSTALL.md` 与旧依赖说明（资产不改）；历史状态
  文档中的旧 `v*` 口径与全仓库脱敏不在本目录的自动变更范围。
- 2026-12-20（0.1.0 正式版准备，尚未 push/tag）：两条线发布元数据准备为 `0.1.0`（stable、
  非 prerelease），云与 client 模板/工作流按元数据选择 `--latest` 或 `--prerelease --latest=false`；
  DSH 冻结基线从 `0.3.0-rc.2` 升到 `0.3.0-rc.4`（rc.4 会跳过精确 `engines.dsh` 不匹配的 bundle，
  导致 `device_delegate` 缺失），client 的 `dsh.validated` 更新为 `0.3.0-rc.4`。
  隔离验证已通过：三个 profile 的 rc.4 `--dump-config`（stderr 0 行）、rc.4 真实云端 seam、
  client 0.1.0 tarball 的 rc.4/rc.2 宿主 enroll→hello→pull、真实 Chromium Configure 页与复制按钮、
  本地 rc.4 镜像构建/容器 401 冒烟、真实 Docker 隔离备份/恢复；`upgrade.sh` 仅通过脚本级行为测试。
  真实主机部署/升级、真实云端/模型、Windows 宿主与非 owner 浏览器仍未验收；详见
  [`0.1.0-acceptance.md`](0.1.0-acceptance.md)。已发布 `0.1.0-beta.1` 的 tag/Release/资产未改。
