# ADR 0005 · 冻结 DSH 版本并改为深度连动插件

- 状态：已采纳（2026-11）；冻结版本于 2026-12-17 更新为 `0.3.0-rc.2`，2026-12-20 更新为 `0.3.0-rc.4`（见文末更新）
- 修订：ADR 0001 的 fork 立场、[15-DSH依赖策略](../15-DSH依赖策略.md) §2 原「不 fork、不 vendor」

## 背景

AstroNexus 已落地的 memory / reflect 插件直接使用 DSH 的 `ctx` 服务、`session/event`、`runtime-context`、client bundle 与 preset patch；
而「跨 harness 薄插件」路线（`core/packages/schema` 框架无关会话 schema + `plugins/` Agent 侧适配器）至今零代码。

维持「运行时无关」的抽象，换来的只是理论上的可替换性，代价却是拿不到 DSH 的时序与客户端能力——
当轮注入、跨轮重注、反思不抢热路径、Web 面板、工具卡片，这些恰好只有深度耦合才能实现。

## 决策

1. **冻结** `@deepseek-ai/dsh@0.2.1-rc.2`：产物进 `infra/vendor/dsh/`（tarball + `SHA256SUMS` + 依赖快照），镜像只从 tarball 安装并断言版本。
2. **深度连动**：插件可直接使用 DSH 的 `ctx` 服务、生命周期事件、client 槽位、preset patch、subagent / ACP 能力。
3. **`domain/` 保持 DSH-free**：存储、检索、反思算法仍是纯 TS，可单测、可换运行时。
4. **跨 harness 归一化移出范围**：会话唯一来源是 DSH 原生事件；本地 Agent（OpenCode / Claude Code）只作为 ACP 委派目标，不再作为记忆来源。
5. 内核语义无法用 patch 表达时，走 fork（门槛见 [15 §6](../15-DSH依赖策略.md)），且业务逻辑仍留在 `core`。

## 放弃的方案

- **跨 harness 薄插件 + 框架无关 schema**：覆盖面最广，但每个 harness 只能做到半功能；且「当轮注入 / 反思不抢热路径」这类时序在其他 harness 里没有统一表达，归一化会把这些信息抹平。
- **完全自研 harness**：要重建 loop、工具管线、会话格式、ACP/MCP、沙箱，成本远高于差异化收益（同 ADR 0001）。

## 后果

- 升级 DSH 不再是「换个版本号」，而是「重放 patch + 迁移内部用法」的批量工作，必须按 15 §4 的 checklist 走。
- 冻结期拿不到上游修复与安全补丁，需要自建冻结版本台账（15 §4）。
- 长期收益：DSH 的完整能力（Web 面板、工具卡片、preset、subagent/ACP 委派）都可用，这是跨 harness 方案拿不到的。

## 重审条件

- 上游出现无法用 patch 表达、且必须修改的内核语义；
- 需要接入第二种会话来源，而 DSH 事件模型无法承载；
- 多租户 / 横向扩展要求脱离单进程 DSH。

## 2026-12-17 更新：冻结基线迁到 `0.3.0-rc.2`

- **决策 1 的版本更新**：冻结对象从 `@deepseek-ai/dsh@0.2.1-rc.2` 改为 `@deepseek-ai/dsh@0.3.0-rc.2`；`infra/vendor/dsh/` 保留旧 `0.2.1-rc.2` tarball 供回滚，默认构建只安装 0.3；`SHA256SUMS` 校验通过，`resolved-tree.txt` 以 0.3 干净安装重生成（661 行）。原 2026-11 的决策正文保留作历史。
- **Node**：0.3 engines 为 `^24.22.3 || >=26.13.1`；CI 使用 Node 24.22.3。镜像基础按 digest 固定为 `node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530`（linux/amd64）；Dockerfile 支持 `NODE_IMAGE` 可选覆盖（默认仍钉官方 digest），compose 的 build args 同样支持。Dockerfile 注释记录的验证边界：Docker Hub 直连不可达，digest 取自镜像仓库并校验过镜像 config 的 `NODE_VERSION=24.22.3`。**0.3 镜像已在本机构建并完成容器冒烟，产物内含 Node v24.22.3 / DSH 0.3.0-rc.2；生产尚未部署，线上仍是 `0.2.1-rc.2`。**
- **Docker 验证（2026-12-17）**：本机 Docker 守护进程直连 `registry-1.docker.io` 超时，改从可达镜像源 `docker.m.daocloud.io` 拉取与默认 digest 一致的 `node:24.22.3-bookworm-slim` 并完成构建；镜像内 `astronexus` / `astronexus-web` 的 `--dump-config` 均 exit 0、0 条 not found，`DSH_PROFILE=astronexus-web` 容器 5 秒内启动、根路径 HTTP 401（owner 登录门）、日志有 listening 与 owner 登录 URL。**2026-12-17 当时 worker profile 未安装进镜像的 `$DSH_HOME/profiles`**（只有 `/opt/astronexus/profile-worker` 源文件；C2 本机模拟设备在自己的 `DSH_HOME` 复制这份源），worker 的 0.3 dump/测试只在本地临时 `DSH_HOME` 验证；**2026-12-18 镜像已重建并包含 worker profile**。未做真浏览器/owner 登录闭环。Docker 镜像源 digest 与默认值一致，但 Docker Hub 直连不可用，未做官方端二次交叉验证。
- **有 patches**：`core/patches/` 现有 7 个补丁（`0001-tool-subagent-cwd`、`0002-temporary-key-per-session`、`0003-session-delete`、`0004-remove-archive-hover-button`、`0005-decouple-approval-from-preset`、`0006-webui-advanced-title`、`0007-session-mode-event`），台账见 `core/patches/README.md`；Dockerfile 的补丁步骤按目录内 `.patch` 循环应用（非 no-op）。以后若加 patch，按 docs/15 §5 登记并按 `core/patches/README.md` 的冻结版本台账维护。
- **验证**：Node 24.22.3 下 `pnpm run check` = 200 pass / 0 fail（迁移验收时；后续 202 pass；2026-12-18 早间为 **227 pass / 1 skip**，总计 228；晚间较早为 **329/327/2**（B6/B7 前）；22:00 为 **338/336/2**；23:15 为 **353/351/2**；23:55 为 **359/357/2**；当前为 **373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 deployment-baseline））；三个 profile 在本地临时 `DSH_HOME` 的真实 0.3 `--dump-config` 均 exit 0、0 条 not found（镜像内只验证了 `astronexus` / `astronexus-web`）；临时 `DSH_HOME` 下真实启动 `astronexus-web` 打印 URL（无 stderr），未做浏览器交互/owner 登录全流程；4 个 install-script 包未在终端/沙箱路径验证；`core/ops/executor-install.sh` 仍为旧 0.2 约定。2026-12-18 晚：根 CI 工作流已随 `13267cd` 推送（core tests run `50281210139` 成功；cloud image 手动 dispatch run `50281366596` 成功，只构建不推 GHCR）；C6/C7/D2 代码与测试完成但未提交。2026-12-18 22:00：B6/B7 仓库侧与隔离本地验证已完成（内网 beta 预部署随后已运行，本地 beta 镜像，不含 B3 与 C1 UI 新代码；旧生产未动、无 cutover；真实设备未验）；正式 GHCR 镜像未产出、B6 启动日志 token 引导 URL 未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境）；当前工作树 C6/C7/D2、配对默认修复、B6/B7 等均未提交。2026-12-18 23:15：B3 session-ops/唯一会话源已完成（代码未提交；真实 owner HTTP 冒烟、包含新包的镜像、真实卷 export/archive 未验）；当时测试为 353/351/0/2（22:00 时 338）；C6/C7/D2、配对默认修复、B6/B7、B3 等均未提交。2026-12-18 23:55：C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；23:55 时测试为 359/357/0/2；当时内网 beta 仍为 C1 UI 与 B3 之前镜像；C1 UI 代码未提交。2026-12-19 01:05：D3–D6 工程侧验证完成（D3/D4 5、D5/D6 5 tests；当时测试 369/367/0/2，未提交）；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验见 docs/35 §5；当时内网 beta 仍为 B3/C1 UI 与 D3–D6 之前镜像，未更新、无 cutover；不得写成生产/真机/真实调度验收。2026-12-19 02:45：C6/C7 隔离本地真实演练通过（限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker；假 SSE 模型、无真实 provider key/真实 LLM；同机隔离、单等待者、未做真实断网；C6 waiter 全场景通过；gateway hello() capabilities race 已修并新增回归，gateway+waiter 定向 21 pass；C7 stock 停止通道与记忆简报噪声待决策）；当时测试 370/368/0/2，未提交；当时内网 beta 仍为 C6/C7 与 D3–D6 等更新之前旧镜像，未更新、无 cutover；详见 docs/35 C6/C7/F2。 **2026-12-19 10:45 post-push**：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）；当前 373 tests: 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip；H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已提交；Actions core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功，cloud image dispatch `50429344953` 成功但 build-only、未推 GHCR，windows portable 首次 dispatch `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe）、`8b4e522` 修复后 `50429772045` 成功（产物仅 unsigned Actions artifact，无 GitHub Release）；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 保护/审批与 cloud-image 策略未确认配置。
- **回滚**：旧 tarball 保留，但回滚未演练；生产切换前需确认会话卷/配置兼容性。生产线上尚未部署 0.3，不能把仓库迁移写成已上线。
- 深耦合、`domain/` DSH-free、跨 harness 归一化移出范围与 fork 门槛不变（见上文决策、[docs/15](../15-DSH依赖策略.md) §6）。

## 2026-12-20 更新：冻结基线迁到 `0.3.0-rc.4`

- 0.1.0 正式版准备期间，真实云端 seam 在 DSH `0.3.0-rc.4` 上发现 bundle 的精确 `engines.dsh`
  不匹配会被跳过，导致 `device_delegate` 未进入模型工具面；因此冻结对象更新为
  `@deepseek-ai/dsh@0.3.0-rc.4`，并同步 Dockerfile/compose、bundle `engines.dsh`、
  `release/cloud.json`、vendor tarball 与 `resolved-tree.txt`（2026-12-20，661 行）。
- 客户端插件保持 `engines.dsh=^0.3.0-rc.2`（兼容范围涵盖 rc.2 与 rc.4），
  `release/client.json` 的 `dsh.validated` 记录为 `0.3.0-rc.4`。
- 验证：`pnpm run check` 441 tests / 439 pass / 0 fail / 2 skipped；rc.4 真实云端 seam pass 1；
  三个 profile 隔离 `--dump-config` 均 exit 0、stderr 0 行；client 隔离宿主冒烟完成
  enroll → hello → pull。真实主机部署、Windows 宿主、真实模型/云端与真实浏览器仍未验收。
- 回滚需同时改回 Dockerfile/compose、bundle `engines.dsh`、`release/cloud.json`、
  `resolved-tree.txt` 与 `release/client.json` 的 `dsh.validated`；rc.2 tarball 仍保留，但回滚未演练。
