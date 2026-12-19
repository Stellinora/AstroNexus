# AstroNexus

云端记忆与多 Agent 编排：一个记得你的助手，加上散在各台机器上的手。

> 当前方向（2026-12-19 05:45 更新）：云端 DSH 是唯一交互入口和会话 / 记忆权威；云端只调用云端自带工具，设备工具只在设备侧 agent 内调用，跨机工作由云端把整件事委派给设备侧 agent。先做 Web、单租户；人的登录目标仍是 DSH 自带 owner 登录（0.3 登录链接 / QR 配对），启动令牌只做初始引导 / 调试，OIDC 后置；**用户已决定人的登录/认证暂缓到多租户，本机暂不做反向代理/TLS（B4/B5 暂缓）**。仓库云端基线已迁到 DSH `0.3.0-rc.2`（Node `^24.22.3 || >=26.13.1`），**镜像已重建并包含 worker profile；旧生产线上仍是 `0.2.1-rc.2`、无 cutover；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）**。**C4 已完成**（旧直调请求层/communicator/runner 旧模式已删除）；已推送 `13267cd`（含 C1/C2/C8、D1 云/设备侧与根 `.github/workflows/{core-tests,cloud-image}.yml`；core tests run `50281210139` 成功，cloud image 手动 dispatch run `50281366596` 成功、只构建不推 GHCR）。**C1/C2/C8 真实部署/真机验收仍未完成；C1 设备管理 UI 已实现、隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；C6/C7/D2 已实现但代码未提交（C6/C7 隔离本地真实演练通过，限定环境；假 Anthropic SSE 模型、同机隔离 runner，无真实 provider key/真实 LLM/独立物理机；C7 stock 停止通道与记忆简报噪声等残余见 docs/35）**；C3 Windows 便携 workflow 已做 M3 加固但未 tracked、未运行，GitHub 侧保护/审批设置待配置；本地 beta ZIP 未签名（manifest 标 beta/test/unsigned），不是正式版。**D1b/D1c/D1d 已实现并有测试与真实 E2E；D1e 2026-12-19 在隔离本地环境（假 Anthropic SSE 模型、同机 runner、无真实 LLM/真实断网）补齐真实浏览器并发/过期/取消/两个 pending/client2/owner-only（当前产品边界 Web 无 owner/取消入口、owner 无取消 pending API，取消只由设备侧 `permission_cancel` 发起；同机 runner/假模型等边界见 docs/35 D1e/F2 与 docs/37）；D1e 完成；D1f 仅扩展点，D1 整体仍未完全收口**；旧 `agent_*` 已按 D2 退役（`orchestrate` 留空兼容壳）。当前全量 **373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节；359 时相对 353 新增 6 见 23:55 节）。D3–D6 工程侧验证完成（未提交；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验，见 docs/35 §5）；B3 仓库侧已实现（未提交）：owner-only `/_astronexus/sessions`、唯一会话源 DSH 0.3 原生存储、审计/导出/归档与 `delete` fail-closed；H2 真实 owner HTTP list/export 已验证（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），包含新包的镜像、真实卷 export/archive、真实 Web 归档未做。B6/B7 仓库侧与隔离本地验证已完成；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产未动、无 cutover；examplePc 未验）、正式 GHCR 镜像尚未产出、B6 启动日志带 token 的 owner 引导 URL 尚未字面闭合（待用户决定）；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境），真实模型任务/QR owner 登录仍未做；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；当前工作树相对 `13267cd` 的 C6/C7/D2、配对默认修复、B3、B6/B7、C1 设备管理 UI、D3–D6 代码/测试、gateway capabilities race 修复、发布前安全修复（H1/H2/M1/M2/M3）、docs 与 Windows 打包/workflow 改动均未提交。详见 [docs/34](docs/34-云主交互架构与待办.md)、[docs/35](docs/35-完整实施计划.md)、[docs/36](docs/36-设备侧权限申请通道设计.md)、[docs/37](docs/37-D1安全审计记录.md)。
>
> **2026-12-19 发布前审查**：H2 B3 真实契约 bug 已修复并通过真实 owner HTTP list/export（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建 Docker 镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed）；H1 本地恢复目录已加入根 `.gitignore` 并验证忽略；M1/M2 B6/B7 备份凭据边界与活动卷 fail-closed 已加固；M3 Windows workflow 已加固但 GitHub required reviewers/ruleset/main 保护未配置、未 tracked/未运行，不能写成已生效。发布前只读审查未发现新的可远程利用鉴权绕过、DOM XSS 或设备 token 越权；M4 C7 停止通道与 L1–L7/B6 token URL 残余见 [docs/37](docs/37-D1安全审计记录.md)；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover；正式 GHCR 无产物；代码/测试/workflow 未提交。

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
| [`core/`](core/) | 云端：DSH 镜像、插件包、测试（`pnpm run check`） |
| [`archive/dsh-client/`](archive/dsh-client/) | 已归档的旧本地客户端（会话同步 / 聊天壳）；不再是入口 |
| [`plugins/`](plugins/) | 各端共用的插件（暂空） |
| [`docs/`](docs/) | 设计与交接文档，**接手先读 [`docs/00-交接-HANDOFF.md`](docs/00-交接-HANDOFF.md)** |

## 快速开始

```bash
cd core
pnpm install
pnpm run check        # typecheck + 依赖规则 + 测试 + workspace 脚本测试
```

云端 Web 是当前唯一优先的客户端入口（[docs/23](docs/23-各端安装.md)）；旧 `dsh-client` 只保留在 `archive/dsh-client/`，不参与主验收。

部署与运维基线（B6/B7/B3，仓库侧材料；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），旧生产未动、无 cutover，正式 GHCR 镜像未产出）：[core/docker/README.md](core/docker/README.md)。

## 不在这个仓库里的东西

反向代理与登录配置、机器地址与密钥**仍不进本仓库**；旧 0.2 的 `core/ops/` 也仍被
`.gitignore` 忽略。当前 0.3 的部署模板、运维/备份/恢复脚本与说明已收进
[core/docker/README.md](core/docker/README.md)（B6/B7）：正式镜像只能来自 GHCR 的 `v*` tag，
目前尚无正式产物，真实恢复验收未做；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；
旧生产未动、无 cutover；examplePc 未验）；需要机器相关配置时仍从
私有环境获取。
