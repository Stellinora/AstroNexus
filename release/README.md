# 产品发行线（cloud / client）

本目录管理两条**独立**的产品发行线：

- **cloud**：AstroNexus Cloud 镜像、部署包与 GitHub Release（元数据 `release/cloud.json`，标签
  `cloud-v*`，工作流 `.github/workflows/cloud-image.yml`）。
- **client**：AstroNexus Client Agent for DSH NEXT 插件 tarball 与 GitHub Release（元数据
  `release/client.json`，标签 `client-v*`，工作流 `.github/workflows/client-release.yml`）。

两条线各自有产品版本、标签、DSH 基座/兼容范围和发布资产，互不绑定。当前两线产品版本均为
`0.1.0-beta.1`（beta 预发布）。**是否实际打 tag、发布或部署由负责人在维护窗口执行；本目录的
提交不代表已经发布。**

当前目标版本的 GitHub Release 标签页：
[`cloud-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.0-beta.1)、
[`client-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.0-beta.1)。

## 版本口径（不要混在一起）

| 概念 | 唯一来源 | 当前值 | 说明 |
|---|---|---|---|
| 云端产品版本 | `release/cloud.json` 的 `version` | `0.1.0-beta.1` | 只用于云端发行线、Release 标签、GHCR 标签与部署包 |
| 云端 Release 标签 | `release/cloud.json` 的 `tag` | `cloud-v0.1.0-beta.1` | 必须等于 `cloud-v<version>`；由工作流校验 |
| 云端 DSH 基座版本 | `infra/docker/Dockerfile` 的 `ARG DSH_VERSION` | `0.3.0-rc.2` | 独立记录、独立升级；不随产品版本改名 |
| 云端基座 Node 版本 | `infra/docker/Dockerfile` 的 `ARG NODE_IMAGE` | `24.22.3` | 发布元数据必须与 Dockerfile 一致 |
| 云端镜像 | `release/cloud.json` 的 `image.repository` + Release 标签 | `ghcr.io/stellinora/astronexus-dsh:cloud-v0.1.0-beta.1` | 不生成 `latest`；发布包固定到 `tag@digest` |
| 客户端产品版本 | `release/client.json` 的 `version` | `0.1.0-beta.1` | 只用于客户端发行线；必须与客户端包版本一致 |
| 客户端 Release 标签 | `release/client.json` 的 `tag` | `client-v0.1.0-beta.1` | 必须等于 `client-v<version>`；由工作流校验 |
| 客户端 DSH 兼容范围 | `release/client.json` 的 `dsh.compatibility` | `^0.3.0-rc.2` | 必须与客户端包 `engines.dsh` 一致 |
| 客户端已验证 DSH 版本 | `release/client.json` 的 `dsh.validated` | `0.3.0-rc.2` | 记录实际隔离宿主验证版本，不随产品版本改名 |
| 客户端包 | `release/client.json` 的 `package.name` + `package.path` | `@astronexus/dsh-client-agent`（`plugin-client/client-agent`） | 版本与产品版本一致；npm 侧仍为 `private`，通过 GitHub Release tarball 分发 |
| 客户端 Node 要求 | `release/client.json` 的 `node` | `>=24` | 必须与客户端包 `engines.node` 一致 |

为什么**不改**根 `package.json`、`plugin-cloud/bundle/package.json` 或各插件的版本：

- 根 `package.json` 是私有 monorepo 工具入口（`0.0.0`），同时覆盖云端与客户端。把它改成
  `0.1.0-beta.1` 会把两条产品线和所有内部包绑在同一个版本上，与本目录的独立发行目标冲突。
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
它用 `pnpm pack` 生成 tarball，并检查必需文件/禁止项（tests、node_modules、env/凭据/key 等）
以及包内 `package.json` 的身份、engines 与依赖说明符。

## 标签与 Release 约定

### cloud

- 只有推送 `cloud-v*` 标签（例如 `cloud-v0.1.0-beta.1`）才进入云端发布路径。旧的泛化
  `v*` 标签不再触发云端发布。
- `workflow_dispatch` 是 **build-only 验证**：只构建镜像并生成验证用部署包，不登录 GHCR、
  不推送镜像、不创建 GitHub Release。验证产物带 `-verification` 后缀，artifact 名为
  `cloud-deploy-verification-<产品版本>`；包内 `release.json` 标记
  `distribution: workflow-artifact-verification`、`image.published: false`，且没有 deploy/upgrade
  bootstrap 资产；`deploy.sh`/`upgrade.sh` 会拒绝它。
- 标签推送时工作流校验：标签必须等于 `release/cloud.json` 的 `tag`；标签提交必须是
  `origin/main` 的历史祖先；GHCR 上同名镜像 tag 已存在时拒绝覆盖；Release 前再用 GitHub API
  复核远端标签仍指向本次构建提交。
- GitHub Release 使用 `gh release create`（官方 CLI），当前元数据为 prerelease，因此创建
  prerelease 并显式不设为 latest；不引入第三方 release action。

### client

- 只有推送 `client-v*` 标签（例如 `client-v0.1.0-beta.1`）才进入客户端发布路径；普通
  `main` push / `pull_request` 不发布。
- `workflow_dispatch` 是 **验证构建**：用同样的 `pnpm pack` 与内容检查生成
  `astronexus-client-<版本>-verification.tgz` / `.manifest.json`，只上传 Actions artifact
  `client-package-verification-<产品版本>`，不创建 GitHub Release，不发布 npm registry。验证包
  没有安装脚本/发行说明资产，manifest 标记 `distribution: workflow-artifact-verification`。
- 标签推送时工作流校验：标签必须等于 `release/client.json` 的 `tag`；标签提交必须是
  `origin/main` 的历史祖先；Release 前再用 GitHub API 复核远端标签仍指向本次构建提交。
  重复创建同名 Release 会被拒绝，不会覆盖既有资产。
- GitHub Release 使用 `gh release create`；当前元数据为 prerelease，创建 prerelease 并显式
  不设为 latest。**不发布 npm**：包在 npm 侧仍是 `private: true`，资产是 GitHub Release 上的
  npm 风格 tarball，供目标 DSH profile 的 pnpm 安装。

### 共同

- 普通 `main` push 不发布；`pull_request` 不发布。
- 建议在 GitHub 仓库设置中为 `cloud-release` / `client-release` 两个 Environment 分别配置
  required reviewers，并对 `cloud-v*` / `client-v*` 标签配置 ruleset/protection、对 `main` 配置
  分支保护。工作流里的 `environment: ...` 只是引用；**未配置保护规则时不会产生人工审批**，
  本仓库不能代替 GitHub 侧设置。
- GitHub Actions 的 action 版本沿用在用工作流的官方 action 版本标签（`actions/*`、`docker/*`、
  `pnpm/*`）；没有引入来源不明的第三方 release action。若之后需要固定到完整 commit SHA，可在
  单独变更中统一加固。

## Release 资产

从 `cloud-v<版本>` 构建并在 GitHub Release 中提供：

- `astronexus-cloud-<版本>.tar.gz`：版本化部署包（compose、env 示例、backup/restore、
  deploy/upgrade 包内脚本、部署说明、`release.json`、`release.env`、包内 `SHA256SUMS`）。
- `astronexus-cloud-<版本>.manifest.json`：与包内 `release.json` 相同的机器可读清单。
- `cloud-deploy-<版本>.sh`：从该 Release 下载部署包、校验内嵌 SHA-256 后执行 `deploy.sh` 的
  首次部署脚本。
- `cloud-upgrade-<版本>.sh`：从该 Release 下载新包，对已有部署目录执行 `upgrade.sh` 的升级
  脚本（先停服、备份，再换文件并固定新镜像）。
- `RELEASE_NOTES.md`：发布说明（同时作为 GitHub Release notes）。
- `SHA256SUMS`：以上所有资产的 SHA-256 校验和。

从 `client-v<版本>` 构建并在 GitHub Release 中提供：

- `astronexus-client-<版本>.tgz`：版本化 DSH NEXT 插件 tarball（由 `pnpm pack` 生成；包含
  Host 入口、Client 配置页、lib、locale、icon、README）。
- `astronexus-client-<版本>.manifest.json`：机器可读清单（产品/包版本、DSH 兼容与已验证版本、
  tarball 文件名与 SHA-256、private 标记、依赖、来源提交）。
- `client-install-<版本>.sh`：从该 Release 下载 tarball、校验内嵌 SHA-256 后执行官方
  `dsh plugin --profile <profile> add <tarball>` 的安装脚本；不会自动猜目标 profile。
- `INSTALL.md`：安装前提、安装步骤、Schemastery 依赖说明与已知边界。
- `RELEASE_NOTES.md`：发布说明（同时作为 GitHub Release notes）。
- `SHA256SUMS`：以上所有资产的 SHA-256 校验和。

两条线都使用 `SHA256SUMS` 的相对文件名清单；`-verification` 构建的 tarball/manifest 带
`-verification` 后缀并缺少仅发布资产。客户端 tarball 不发布到 npm registry，包内 `private`
保持原样。

## 安装/部署入口

**cloud**：GitHub Release 部署包优先；bootstrap 默认安装目录为 `$PWD/astronexus-cloud`
（可用 `--dir` 或 `ASTRO_CLOUD_DIR` 覆盖）。部署主机只需要 bash、Docker/Compose、`sha256sum`、
`tar`、`curl` 或 `gh`；不需要 Node。Node 只在发布构建（打包资产）中用于元数据校验/清单生成。

**client**：在目标 DSH 主机上从 `client-v<版本>` Release 下载 `client-install-<版本>.sh` 与
`SHA256SUMS`，显式指定 profile，例如：

```bash
grep ' client-install-<版本>.sh$' SHA256SUMS | sha256sum -c -
bash client-install-<版本>.sh --profile <profile>
```

或手动把 tarball 放到持久目录后执行 `dsh plugin --profile <profile> add <persistent-dir>/astronexus-client-<版本>.tgz`。前提：DSH CLI
0.3 满足 `release/client.json` 的 `dsh.compatibility`（当前 `^0.3.0-rc.2`，在 `0.3.0-rc.2` 上
验证）、Node 满足 `node`（当前 `>=24`）、`pnpm` 在 PATH 上；目标 profile 的包管理器必须能从
npm registry/缓存解析 tarball 声明的 `@deepseek-ai/schemastery`（`~3.20.0`）。该依赖不在
tarball 文件清单内，不能用解压复制文件替代 profile 安装。安装脚本**不会**自动停止/重启宿主
进程，也不会在未显式提供 `--profile` 时修改任何 profile；安装后按 DSH 流程重启/启动目标
profile，并在 **Plugins** → AstroNexus Client Agent → **Configure** 填写 `cloudBaseUrl` 与
一次性 `pairingCode`。

DSH 的 profile `package.json` 会把本地 tarball 记录为 `file:` 依赖。安装脚本因此默认把
tarball 保留在 `${DSH_HOME:-$HOME/.dsh}/astronexus-client-agent/releases/<版本>/`（可用
`--download-dir` 指定其它持久目录），**不要在安装后删除或移动**；手动安装也应使用持久目录。
移动后需要按新路径重新执行 `dsh plugin --profile <profile> add <tarball>`。这是当前不发布
npm registry 时的安装边界。

## 发布步骤（由负责人手工执行，本目录不自动执行）

### cloud

1. 确认 `release/cloud.json` 的产品版本、`prerelease`/`channel`、`tag`、DSH 基座版本与
   Dockerfile/`plugin-cloud/bundle` 一致；跑仓库检查（包含 `infra/tests/cloud-release.test.ts`）。
2. 把需要的改动提交并推送到 `main`；确认 GitHub 侧 `cloud-release` Environment 与标签/分支
   保护（至少考虑 required reviewers 与禁止移动/覆盖 `cloud-v*` 标签）。
3. 可选：在 `main` 上手动 `workflow_dispatch`，确认 build-only 成功并检查 artifact
   `cloud-deploy-verification-<版本>`（不登录 GHCR、不推送、不创建 Release）。
4. 在 `main` 的目标提交上创建并推送 `cloud-v<版本>` 标签（不要移动已发布标签）。
5. 工作流构建并推送 GHCR 镜像（`cloud-v<版本>`，无 `latest`），打包资产，创建 prerelease
   GitHub Release。若镜像 tag 已存在或 Release 已存在，工作流会失败而不是覆盖；需要提升产品
   版本后重新走流程，或由有权限的人在确认后清理残留 tag/Release。
6. 发布后用 GitHub Release 资产在隔离环境执行 `cloud-deploy-<版本>.sh`，按包内说明验收；
   真实生产部署/升级仍按仓库 `docs/35` 的残余清单在维护窗口执行。

### client

1. 同时更新 `release/client.json` 与 `plugin-client/client-agent/package.json` 的版本、`tag`、
   `channel`/`prerelease`、`dsh.compatibility`、`engines` 与 Node 要求；跑仓库检查（包含
   `infra/tests/client-release.test.ts` 与客户端包测试）。
2. 把需要的改动提交并推送到 `main`；确认 GitHub 侧 `client-release` Environment 与 `client-v*`
   标签/分支保护（至少考虑 required reviewers 与禁止移动/覆盖已发布标签）。
3. 可选：在 `main` 上手动 `workflow_dispatch`，确认验证 artifact
   `client-package-verification-<版本>` 只构建、不创建 Release。
4. 在 `main` 的目标提交上创建并推送 `client-v<版本>` 标签（不要移动已发布标签）。
5. 工作流打包并校验插件 tarball、生成安装说明/清单/校验和，创建 prerelease GitHub Release。
   不执行 npm publish。若 Release 已存在，工作流会失败而不是覆盖。
6. 发布后用 `client-install-<版本>.sh` 或手动 `dsh plugin --profile <profile> add <tarball>` 在
   隔离的 DSH 0.3 profile 中安装并验收；不要直接安装到长期使用的 live profile。真实浏览器
   Configure 页与真实云端/模型链路仍需按验证计划确认。

如果 tag 已存在但 Release 未创建（例如推送后 Release 步骤失败），已推送的资产不可被同名
静默重建；应先了解失败原因，再由负责人决定是补建 Release（资产与校验和必须匹配）还是提升
产品版本重发。不要在未确认的情况下删除或覆盖已发布的 tag/Release。

## 脚本说明

cloud：

- `release/cloud.json`：云端发行线的产品元数据（产品版本、标签、镜像仓库、DSH/Node 基座）。
- `release/scripts/cloud-release.mjs`：校验元数据并对接 Dockerfile/`plugin-cloud/bundle`；
  `meta` 子命令为工作流提供输出，`build` 子命令打包 Release 资产与校验和。
- `release/cloud/deploy.sh`：包内首次部署；只接受已发布包，固定 `release.env` 的镜像。
- `release/cloud/upgrade.sh`：包内升级；停服备份后替换受管文件、重固定镜像、预检并启动。
- `release/cloud/bootstrap.sh.in`：GitHub 下载脚本模板（分别生成 deploy/upgrade 资产）。
- `release/cloud/README.md.in`、`release-notes.md.in`：部署说明与发布说明模板。
- `infra/tests/cloud-release.test.ts`：YAML/脚本语法、元数据、资产/校验和、拒绝 verification
  包、build-only 语义与不可变 tag 的静态/行为测试（不执行 Docker 构建）。

client：

- `release/client.json`：客户端发行线的产品元数据（产品版本、标签、包名/包路径、DSH 兼容与
  已验证版本、Node 要求）。
- `release/scripts/client-release.mjs`：校验元数据与客户端包；用 `pnpm pack` 产出 tarball，
  `build` 子命令生成 manifest、安装说明、安装脚本、发布说明与外部 `SHA256SUMS`。
- `release/client/install.sh.in`：GitHub Release 下载/校验/调用 `dsh plugin ... add` 的安装
  脚本模板。
- `release/client/INSTALL.md.in`、`release-notes.md.in`：安装说明与发布说明模板。
- `infra/tests/client-release.test.ts`：元数据/包一致性、YAML、tarball 内容、校验和、
  Schemastery 依赖说明、verification 区分的静态/行为测试，以及假 `dsh`/假下载源的安装脚本
  行为测试（不安装到真实 profile，不运行真实 DSH）。

## 本地验证记录（2026-12-19；尚未在 GitHub Actions 运行）

- 仓库根 `pnpm run check` 最近一次通过：**434 tests / 432 pass / 0 fail / 2 skipped**（本次
  client 发行线新增 `infra/tests/client-release.test.ts` 6 tests；cloud 发行线
  `infra/tests/cloud-release.test.ts` 9 tests 保留并继续通过；`typecheck`、依赖守卫与 workspace
  脚本测试通过）。第一次运行曾出现 `plugin-client/client-agent/tests/runtime.test.js` 中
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
- 未执行：Docker 构建、任何 GitHub Actions workflow、打 tag/推送/创建 Release、npm publish。
  云端镜像由 lead 另行验证；客户端真实浏览器视觉、真实云端/模型链路与 Windows 宿主安装未验。
- 已知发布前残余：`plugin-client/client-agent/README.md` 仍按 workspace/private/临时状态描述，
  未在本次发布工程中改动（Release 的 `INSTALL.md` 是安装依据）；历史状态文档中的旧 `v*`
  口径与全仓库脱敏不在本目录的自动变更范围。
