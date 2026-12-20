# AstroNexus

云端记忆与多 Agent 编排：一个记得你的助手，加上散在各台机器上的手。

## 发行

两条发行线独立发布；下列链接直接指向对应 GitHub Release 的标签页：

| 发行线 | 当前仓库目标版本 | Release 标签页 |
|---|---|---|
| AstroNexus Cloud | `0.1.0`（待发布，尚未打 `cloud-v0.1.0` tag） | 最新已发布 [`cloud-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/cloud-v0.1.0-beta.1) |
| AstroNexus Client Agent | `0.1.0`（待发布，尚未打 `client-v0.1.0` tag） | 最新已发布 [`client-v0.1.0-beta.1`](https://github.com/Stellinora/AstroNexus/releases/tag/client-v0.1.0-beta.1) |

> **当前状态（2026-12-20）**：P0 能力分支已合并到 `main`，本地检查通过（详见下方），DSH 冻结基线为 `0.3.0-rc.4`；仓库发布元数据已把两条线准备为 `0.1.0` 正式版（stable、非 prerelease），但**尚未打 tag、创建 Release 或部署 0.1.0**。最新已发布仍是 `cloud-v0.1.0-beta.1` 与 `client-v0.1.0-beta.1` 两个预发布；官方 beta.1 镜像已推 GHCR，并已在一台私有主机上用官方镜像部署（复用既有 DSH 数据卷）：Tailnet 入口保留，公网 `dsh` 入口已通过现有 SSO 切到该官方实例（旧生产容器与旧卷保留；0.1.0 尚未部署），未发布 npm。真实环境验收仍待完成，见 [release/0.1.0-acceptance.md](release/0.1.0-acceptance.md)。两个 Release 由 GitHub Actions 的 `GITHUB_TOKEN` 创建，页面作者为 `github-actions[bot]`；后续待接入个人 GitHub 插件和单独 PAT 后再切换发布身份。
>
> 后续 GitHub Release 资产收敛：cloud 只发布部署包、manifest 与 `cloud-deploy` 脚本；client-agent 只发布插件 tarball 与 manifest。release notes 仍保留在 Release 正文；已发布的 `0.1.0-beta.1` 资产暂不改动。见 [release/README.md](release/README.md)。
>
> 工作流按 **3×3** 拆分：`check/build/release` × `cloud/client-agent/client-ui`。当前实际运行 cloud 与 client-agent；`client-ui` 三条为占位，等 UI 目标开工时替换。build 只构建并上传构建物；release 由 build 成功结束触发（`workflow_run`），消费构建物后打包资产并创建 GitHub Release。cloud 与 client-agent 继续使用 `cloud-v*` / `client-v*` 标签线；client-ui 未来使用独立 `client-ui-v*` 标签线。
>
> 本地全量检查：**487 tests / 485 pass / 0 fail / 2 skipped**（Node 24.22.3）；client-agent 包内测试 **67 pass**，发布脚本测试 **20 / 20 pass**。合并后已用 DSH rc.4 复跑 `subagent-seam` 与 device-approval 两个 opt-in 集成（各 pass 1）、三个 profile 的 `--dump-config`、client 宿主 `enroll → hello → pull` 冒烟和本地镜像构建/容器 401 冒烟；6 个 P0 分支也已各自完成隔离验证，详见 [release/0.1.0-acceptance.md](release/0.1.0-acceptance.md)。**未完成**：真实云端/真实模型 E2E、真实主机上的 0.1.0 部署/升级/回滚、Windows 宿主安装、合并后真实浏览器 Configure 页复验（本次本地 Chromium 缺少 `libnspr4`）、候选镜像 GHCR 隔离 staging，以及真实 GitHub Actions 稳定版 tag 流程。下方旧状态块保留为历史记录，不再是当前状态。

版本、资产与发布检查见 [release/README.md](release/README.md)；实际发布状态以对应 Release 页为准。

> 历史方向与旧状态（2026-12-19 10:45 更新，发布/工作流状态已过时）：云端 DSH 是唯一交互入口和会话 / 记忆权威；云端只调用云端自带工具，设备工具只在设备侧 agent 内调用，跨机工作由云端把整件事委派给设备侧 agent。先做 Web、单租户；人的登录目标仍是 DSH 自带 owner 登录（0.3 登录链接 / QR 配对），启动令牌只做初始引导 / 调试，OIDC 后置；**用户已决定人的登录/认证暂缓到多租户，本机暂不做反向代理/TLS（B4/B5 暂缓）**。仓库云端基线已迁到 DSH `0.3.0-rc.2`（Node `^24.22.3 || >=26.13.1`），**镜像已重建并包含 worker profile；旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。**C4 已完成**（旧直调请求层/communicator/runner 旧模式已删除）。历史推送 `84017e7`（feat(core): finish cloud control plane and release hardening）→ `8b4e522`（ci(windows): forward Release switch as bare flag）；HEAD = `8b4e522` 之后本次提交撤销 Windows workflow 并同步文档（最新提交以 git log 为准）；提交后工作树干净。**用户决定撤销 Windows workflow、搞完云端就停下**：当前 active workflows 仅 **core tests 与 cloud image**；`v*` tag 之后只触发 cloud image，不再触发 Windows workflow/Release；Windows 正式 workflow/Release 暂停，Windows 打包源码保留，手动 headless 构建仍可用 beta 渠道与现有本地脚本。历史事实：Windows portable workflow 曾随 `84017e7` 添加；首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后 run `50429772045` 成功并上传开发/测试 artifact `windows-portable-0.1.0-dev`（约 443,968,170 bytes），unsigned，没有创建 GitHub Release；该 workflow 已于 2026-12-19 按用户决定移除，原 `v*` 双触发/Windows release 保护与审批计划为历史/已撤销。历史 Actions：core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功；cloud image workflow_dispatch run `50429344953`（`84017e7`）成功但仅 build、未推 GHCR。云镜像未打 tag、未推 GHCR、无正式发布，仍待发布决定；用户决定 Windows/client 侧工作暂停。C1/C2/C8 真实部署/真机验收仍未完成；C6/C7/D2 已实现并推送（C6/C7 隔离本地真实演练通过，限定环境；假 Anthropic SSE 模型、同机隔离 runner；C7 stock 停止通道与记忆简报噪声等残余见 docs/35）；C1 设备管理 UI 已实现、隔离本地 headless Chrome 真实 Web 验收已通过；C3 Windows 便携包当前无官方 Release，原 workflow 已撤销；D1b/D1c/D1d 已实现并有测试/真实 E2E，D1e 2026-12-19 补验完成，D1f 仅扩展点，D1 整体仍未完全收口；旧 `agent_*` 已按 D2 退役。当前全量 **373 tests: 371 pass / 0 fail / 2 skipped**、真实 DSH seam **373/372 pass / 1 skip**；D3–D6 工程侧验证完成但产品残余未收口；B3 H2 真实 owner HTTP list/export 通过（未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；B6/B7 仓库侧与隔离本地验证完成，B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合；C1/C8 隔离 staging 已过，真实模型任务/QR owner 登录仍未做。当前内网 beta 仍为旧镜像、无 cutover、私有目标主机未验；其余残余（C7 stock 停止通道、记忆简报噪声、D1f、D3–D6 产品残余、B6 token URL、C1/C8 真实部署等）未关闭。详见 [docs/34](docs/34-云主交互架构与待办.md)、[docs/35](docs/35-完整实施计划.md)、[docs/36](docs/36-设备侧权限申请通道设计.md)、[docs/37](docs/37-D1安全审计记录.md)。
>
> **历史记录（2026-12-19 发布前审查 / post-push；发布/工作流状态已过时）**：H2 B3 真实契约 bug 已修复并通过真实 owner HTTP list/export（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建 Docker 镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略；M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固；H1/H2/M1/M2 与 B3 真实契约修复已提交/推送。M3 Windows workflow 曾加固并随 `84017e7`/`8b4e522` 提交，历史首次 dispatch run `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe），`8b4e522` 修复后重跑 run `50429772045` 成功（HEAD `8b4e522`），产物仅开发/测试 Actions artifact（unsigned，无 GitHub Release）；该 workflow 已于 2026-12-19 按用户决定撤销，当前 active workflows 仅 core tests 与 cloud image，`v*` tag 之后只触发 cloud image，Windows 正式 workflow/Release 暂停；原 Windows release GitHub 保护/审批与 `v*` 双触发计划未配置、随撤销成为历史，不再作为当前发布前置。发布前只读审查未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；M4 C7 停止通道与 L1–L7/B6 token URL 残余见 [docs/37](docs/37-D1安全审计记录.md)；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；云镜像未打 tag、未推 GHCR、无正式发布，仍待发布决定；HEAD = `8b4e522` 之后本次提交撤销 Windows workflow 并同步文档（最新提交以 git log 为准）；提交后工作树干净。

> 注（历史）：上方既有状态、测试计数与验证结果为仓库布局迁移前的记录；布局迁移后已在仓库根运行 `pnpm install --frozen-lockfile` 与 `pnpm run check`：**377 tests / 375 pass / 0 fail / 2 skipped**，workspace 脚本测试全过。上方其余计数仍为迁移前记录，未随本轮更新。

```
你 ──▶ 云端 DSH（Web 入口；会话 / 记忆 / 编排权威）
              └── 整件事委派 ──▶ 设备侧 agent（在设备上调用本地工具）
```

- **记忆只有一份**：写在云端，单写者；设备不写长期记忆。
- **对话在云端，工具跟着机器留**：Web 客户端只订阅云端会话；跨机器工作由云端整件事委派给设备侧 agent。
- **设备只拨出**：不开入站端口，NAT 后面也能接进来。

## 目录

| 目录 | 内容 |
|---|---|
| [`core/`](core/) | 云端 DSH 基座与共享 core 包（`core/packages/domain` / `protocol` / `schema`、profiles、brand、patches、tests）；见 [core/README.md](core/README.md) 与 [core/DSH.md](core/DSH.md) |
| [`plugin-cloud/`](plugin-cloud/) | 云端插件（bundle、memory、reflect、gateway、orchestrate、workspace、permission、session-ops、web-search、device-provider），各自 package（bundle / workspace / web-search 带 README） |
| [`plugin-client/`](plugin-client/) | 客户端插件与设备侧（device-permission、device runner、device/linux、device/windows、profile-worker、tests）；旧本地客户端归档在 [`plugin-client/archive/dsh-client/`](plugin-client/archive/dsh-client/) |
| [`docs/`](docs/) | 设计与交接文档，**接手先读 [`docs/00-交接-HANDOFF.md`](docs/00-交接-HANDOFF.md)**；目录迁移映射见 [docs/38](docs/38-仓库结构.md) |
| [`infra/`](infra/) | Docker（Dockerfile / entrypoint / compose / 备份恢复）、vendor、scripts、tests、mcp；见 [infra/docker/README.md](infra/docker/README.md) |

旧顶层 `plugins/`、`core/plugins/` 的说明已归档到
[`docs/archive/plugins-shared.md`](docs/archive/plugins-shared.md) 与
[`docs/archive/core-plugins-frozen.md`](docs/archive/core-plugins-frozen.md)。

## 快速开始

```bash
pnpm install
pnpm run check        # typecheck + 依赖规则 + 测试 + workspace 脚本测试
```

命令入口是仓库根的 `package.json` / `pnpm-workspace.yaml` / `pnpm-lock.yaml`，不再先 `cd core`。

云端 Web 是当前唯一优先的客户端入口（[docs/23](docs/23-各端安装.md)）；旧 `dsh-client` 只保留在 `plugin-client/archive/dsh-client/`，不参与主验收。

部署与运维基线（B6/B7/B3，仓库侧材料；0.1.0 候选已合并并通过本地检查，尚未打 tag/部署；`cloud-v0.1.0-beta.1` 预发布镜像已推 GHCR，并已部署为当前的官方 beta 实例；公网 `dsh` 入口复用现有 SSO）：[infra/docker/README.md](infra/docker/README.md)。

## 不在这个仓库里的东西

反向代理与登录配置、机器地址与密钥**仍不进本仓库**；旧 0.2 的 `core/ops/` 也仍被
`.gitignore` 忽略。当前 0.3 的部署模板、运维/备份/恢复脚本与说明已收进
[infra/docker/README.md](infra/docker/README.md)（B6/B7）：正式镜像只能来自 GHCR 的 `cloud-v*` tag，
`cloud-v0.1.0-beta.1` 预发布镜像已推 GHCR，真实恢复验收与 0.1.0 生产部署未做；产品发行线分 cloud/client：分别使用 `cloud-v*` / `client-v*`
tag + GitHub Release 版本化资产（产品版本与 DSH 基座分离，见 [release/README.md](release/README.md)）；官方
beta.1 已部署，公网 `dsh` 入口复用现有 SSO；0.1.0 尚未部署、私有目标主机未验。需要机器相关配置时仍从
私有环境获取。
