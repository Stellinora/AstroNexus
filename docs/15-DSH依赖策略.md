# 15 · DSH 依赖策略

> 状态：**已定；2026-12-20 冻结版本更新为 `0.3.0-rc.4`**。适用于 `core`（独立仓库 `AstroNexus-core`）。§一至 §八 保留 2026-11 原文作为冻结记录；§九 保留 2026-12-17 的 `0.3.0-rc.2` 迁移记录，当前冻结版本、Node、镜像验证边界与回滚说明见 §十。
> 相关：[ADR 0005](adr/0005-freeze-dsh-and-couple.md)、[14 §4.4 / §5.3](14-云端记忆与多Agent编排.md)、[11 #24](11-未决问题与待办.md)、[13 §2.3](13-双项目拆分.md)。

## 一、事实基线（2026-11 原文，冻结记录）

> 以下 §一至 §八 是 2026-11 的原始冻结决策与流程，冻结版本相关行保留历史值；当前版本见 §九。

| 项 | 值 |
|---|---|
| 全称 | DeepSeek Harness（`dsh`） |
| 来源 | https://github.com/deepseek-ai/deepseek-harness |
| 许可 | MIT |
| 技术栈 | TypeScript + Cordis 微内核，「一切皆插件」 |
| 成熟度 | **developer preview，官方声明会有破坏性变更** |
| 本仓库锁定 | `@deepseek-ai/dsh@0.2.1-rc.2`（冻结，产物在 `infra/vendor/dsh/`） |
| 组成方式 | profile（`$DSH_HOME/profiles/<name>`）+ bundle（`package.json` 的 `dsh.bundle.patch`）+ 分层 `cordis.patch.yml` |

DSH 的官方应用面是 `web / headless / sdk / sdk-minimal / acp`。AstroNexus 不新增应用面，只在既有 profile 上叠加自己的 bundle。

## 二、决策：冻结平台 + 深度连动

1. **DSH 是冻结的平台，不是可替换的运行时。** 版本固定为 `0.2.1-rc.2`，不追上游节奏。
2. **产物冻结**：`infra/vendor/dsh/` 保存 tarball、`SHA256SUMS`、`resolved-tree.txt`；镜像只从 tarball 安装，校验 sha256 后断言 `dsh --version` 与 `ARG DSH_VERSION` 一致。
3. **耦合优先于兼容**：插件可直接使用 DSH 的 `ctx` 服务、生命周期事件、client 槽位、preset patch、subagent / ACP。
4. **`domain/` 保持 DSH-free**：纯 TS 内核（存储、检索、反思算法），可单测、可换运行时。
5. **跨 harness 归一化移出范围**：会话唯一来源是 DSH 原生事件（见 §7）。
6. 内核对上游的小改动：先 `patch`，内核语义表达不了再 `fork`（门槛 §6）。

## 三、依赖边界

| 目录 | 可否引用 `@deepseek-ai/*` | 说明 |
|---|---|---|
| `core/`（云端 DSH 宿主、profiles 与共享适配层） | 允许 | 组装、注册与 DSH 适配，**连动发生在这里** |
| `core/packages/domain` | **禁止** | 存储、检索、反思算法的纯 TS 内核 |
| `core/packages/protocol` | **禁止** | 纯类型契约，不感知运行时 |
| `core/packages/schema` | **禁止** | 已 out of scope（冻结策略下不做框架无关会话 schema） |
| `plugin-cloud/`、`plugin-client/`（除下一行外的插件与设备侧 bundle） | **禁止** | 插件通过 `ctx` 服务接入，不 import DSH 包 |
| `plugin-client/client-agent/` | **允许（DSH NEXT host-only 插件例外）** | 该包是直接运行在 DSH NEXT 宿主内的 host-only 插件，原生 Config/Client slot 需要 `@deepseek-ai/*`；仅这个包可宿主绑定，并须声明 `engines.dsh`，不得被其他插件当作通用依赖 |
| `docs/archive/plugins-shared.md`（旧 `plugins/`，已冻结） | **禁止** | 已冻结：不做 Agent 侧薄适配器 |
| `infra/mcp/` | **禁止** | MCP 能力层按配置挂载，与 DSH 解耦 |

守卫方式：`.dependency-cruiser.cjs` 的 `no-dsh-outside-dsh-host` 规则，CI 中 `pnpm run guard` 失败即红；规则仅对 `plugin-client/client-agent/` 做明确豁免，其余插件仍必须保持运行时无关。

## 四、冻结机制与升级

- 冻结清单（六处必须一致）：
  1. `infra/vendor/dsh/deepseek-ai-dsh-0.2.1-rc.2.tgz`
  2. `infra/vendor/dsh/SHA256SUMS`
  3. `infra/vendor/dsh/resolved-tree.txt`（传递依赖解析快照，重建后 diff 用）
  4. `infra/docker/Dockerfile` 的 `ARG DSH_VERSION`
  5. `plugin-cloud/bundle/package.json` 的 `engines.dsh`
  6. `pnpm-lock.yaml`
- 容器基础镜像按 digest 固定（`node:24-bookworm-slim@sha256:c86ecead…`，linux/amd64）。
- **冻结版本台账**：已知 CVE、上游修复、我们自己 backport 的补丁都要记在 `core/patches/README.md` 的表里，并注明冻结版本。
- 升级 checklist：
  1. 读上游 release notes，标记破坏性变更；
  2. `npm pack` 新版本进 `infra/vendor/dsh/`，更新 `SHA256SUMS` 与 `resolved-tree.txt`，diff 依赖快照；
  3. 更新 Dockerfile `ARG` 与 `engines.dsh`；
  4. 逐条重放 `core/patches/`，能删就删；
  5. 跑 `pnpm run check` 与两个 profile 的 `--dump-config`；
  6. `docker compose build` + 容器 3080 冒烟；
  7. 记录版本、变更点、回滚方式，保留上一个 tarball。

## 五、patch 流程

- patch 用 `pnpm patch @deepseek-ai/dsh@<frozen-version>` 生成，`.patch` 文件放 `core/patches/`。
- 镜像里的 DSH 由 `npm -g` 安装，因此 patch 由 `infra/docker/Dockerfile` 在安装后统一应用（`patch -p1`），不走 `pnpm.patchedDependencies`。
- 每个 patch 必须在 `core/patches/README.md` 登记：**目标冻结版本 / 原因 / 影响面 / 移除条件 / 验证方式**。
- patch 只对登记的冻结版本有效；升级时必须重放或删除。
- 顺序：先提上游 PR；上游不接或等不及，才落 patch。

## 六、fork 门槛

以下四条**全部满足**才 fork：

1. 必须修改 DSH 内核语义（agent loop、session 持久化、插件加载顺序等）；
2. 现有 plugin seam / bundle 层无法表达该需求；
3. 上游明确拒绝或长期不合并；
4. patch 冲突已连续跨两个版本，或与冻结版本不可分离。

fork 的硬性约束：

- 独立仓库（如 `AstroNexus-dsh`），`upstream` remote 指向官方，`infra/vendor/dsh` 记录分叉基线 commit；
- 业务逻辑仍然放在 `plugin-cloud/` 与 `plugin-client/` 的 bundle / 插件里，**不进 fork**，保证可随时切回官方产物；
- patch 以序列维护，每个冻结版本可重放。

## 七、与 13 / 14 的关系

[13 §2.3](13-双项目拆分.md) 原本要求「不让插件承担反思、总结、归一化、同步」。冻结策略下这条被收敛为：

- **记忆与编排就是 DSH 插件**：memory / reflect / orchestrate 同进程运行，共享 `ctx` 与一个 SQLite 连接，通过服务与事件互相咬合（连动）。
- **内核**是 `core/packages/domain` 与 `core/packages/protocol`：不依赖 DSH，可单独测试。
- **跨 harness 归一化移出范围**：不再有 `framework_tag` 与解析适配器；会话只来自 DSH 事件。若未来要接第二种来源，按 ADR 0005 的重审条件处理。
- 连动只发生在四个 seam：**ctx 服务总线 / 生命周期事件 / 客户端槽位 / preset 与委派**。

## 八、待办

- [ ] 第三方传递依赖 vendor 化（把 `resolved-tree.txt` 里的 tarball 也归档，实现完全离线构建）
- [ ] `resolved-tree.txt` diff 脚本（重建后自动比对漂移）
- [ ] 冻结版本安全台账（CVE / 上游修复 / backport 记录）
- [ ] Docker 打通后首次从 vendor 安装的镜像验证
- [ ] 上游 rc 升级的定期检查（手动，季度一次；不再是 CI 任务）

## 九、2026-12-17 更新：冻结基线迁到 `0.3.0-rc.2`

0.3 的三条验收已于 2026-12-17 通过（[docs/32](32-0.3会话能力与升级验证.md) §八），仓库已按 §四 checklist 把云端基线从 `0.2.1-rc.2` 迁到 `0.3.0-rc.2`。**0.3 镜像已在本机构建并做容器冒烟；2026-12-18 重建的镜像包含 worker profile；生产线上尚未部署，仍是 `0.2.1-rc.2`。**

- **冻结产物**：`infra/vendor/dsh/` 新增 `0.3.0-rc.2` tarball，同时保留 `0.2.1-rc.2` tarball 供回滚（默认安装与构建不引用旧版）；`SHA256SUMS` 覆盖两份且校验通过；`resolved-tree.txt` 已用 0.3 干净安装重生成（2026-12-17，node v24.22.3 / npm 11.19.1 / registry `https://registry.npmjs.org/`，661 行）。
- **镜像定义**：`infra/docker/Dockerfile` 的 `ARG DSH_VERSION=0.3.0-rc.2`、安装用显式 tarball 文件名（不能再用 `*.tgz` 通配，否则会匹配两份）、`plugin-cloud/bundle/package.json` 的 `engines.dsh=0.3.0-rc.2` 已一致；CI、compose、`core/patches/README.md` 的版本示例也已更新。Dockerfile 新增可选构建参数 `NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:…` 并 `FROM ${NODE_IMAGE}`，默认仍钉官方 digest；compose 的 `build.args` 支持 `NODE_IMAGE` 覆盖。`core/patches/` 当前没有 `.patch`，Dockerfile 的补丁步骤是 no-op。
- **Node**：0.3 的 engines 为 `^24.22.3 || >=26.13.1`；CI 与本地验证使用 Node 24.22.3。基础镜像按 digest 固定为 `node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530`（linux/amd64）。Dockerfile 注释记录的边界是：Docker Hub 直连不可达，digest 取自镜像仓库并校验过镜像 config 的 `NODE_VERSION=24.22.3`（旧 digest 是 24.22.2，不满足 engines）。已构建的 `astronexus/dsh:0.3.0-rc.2` 镜像内含 Node v24.22.3 / DSH 0.3.0-rc.2。
- **Docker 镜像验证（2026-12-17）**：本机 Docker 可用，但守护进程直连 `registry-1.docker.io` 超时；改从可达镜像源 `docker.m.daocloud.io` 拉取 `node:24.22.3-bookworm-slim`，其 manifest digest 与默认 `sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530` 一致（已核验），在仓库根以 `NODE_IMAGE=docker.m.daocloud.io/library/node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 docker compose -f infra/docker/compose.yml build dsh` 构建成功。镜像内 `dsh --profile astronexus --dump-config` 与 `--profile astronexus-web --dump-config` 均 exit 0、0 条 not found 警告；以 `DSH_PROFILE=astronexus-web` 启动容器并映射临时端口，5 秒内启动完成，根路径返回 HTTP 401（owner 登录门），日志显示 listening 并打印 owner 登录 URL，未检测到启动错误。**2026-12-17 当时 worker profile 没有安装进镜像的 `$DSH_HOME/profiles`**（镜像里只有 `/opt/astronexus/profile-worker` 源文件；入口没有为 worker 安装/选择它；C2 本机模拟设备在自己的 `DSH_HOME` 复制这份 `profile-worker` 源），worker 的 0.3 dump 与测试只在本地临时 `DSH_HOME` 验证；**2026-12-18 镜像已重建并包含 worker profile**（`/home/dsh/.dsh/profiles/worker` 与源 + device plugin），主云端旧数据卷不装/不需要。**生产 owner 登录完整闭环仍未做；未部署生产**；D1 审批面板的真浏览器验收另见 [docs/37](37-D1安全审计记录.md)。Docker Hub 直连不可用，镜像源 digest 虽与默认值一致，但未做官方端二次交叉验证。
- **仓库侧验证**：Node 24.22.3 下 `pnpm run check` = 200 pass / 0 fail（迁移验收时；后续 202 pass；2026-12-18 早间为 **227 pass / 1 skip**，总计 228；晚间较早为 **329/327/2**（B6/B7 前）；22:00 为 **338/336/2**；23:15 为 **353/351/2**；23:55 为 **359/357/2**；当前为 **373 tests: 371 pass / 0 fail / 2 skipped**（相对 370 新增 3：M1/M2 deployment-baseline））；三个 profile（`astronexus` / `astronexus-web` / `worker`）在本地临时 `DSH_HOME` 用真实 0.3 `--dump-config` 均为 exit 0、0 条 not found 警告；临时 `DSH_HOME` 下真实启动 `astronexus-web` 能打印 URL（无 stderr），但未做浏览器交互与 owner 登录全流程；4 个 install-script 包（`dsh-subprocess-local` / `koffi` / `node-pty` / `protobufjs`）未在终端/沙箱路径触发验证。`core/ops/executor-install.sh` 仍是旧 0.2 约定（不在仓库、未随 0.3 修改）。2026-12-18 晚：根 CI 工作流已随 `13267cd` 推送（core tests run `50281210139` 成功；cloud image 手动 dispatch run `50281366596` 成功，只构建不推 GHCR）；C6/C7/D2 代码与测试已完成但未提交。2026-12-18 22:00：B6/B7 仓库侧与隔离本地验证已完成（内网 beta 预部署随后已运行，本地 beta 镜像，不含 B3 与 C1 UI 新代码；旧生产未动、无 cutover；真实设备未验）；正式 GHCR 镜像未产出、B6 启动日志 token 引导 URL 未字面闭合；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境，临时环境已清理）；当前工作树 C6/C7/D2、配对默认修复、B6/B7 等均未提交。2026-12-18 23:15：B3 session-ops/唯一会话源已完成（代码未提交；真实 owner HTTP 冒烟、包含新包的镜像、真实卷 export/archive 未验）；当时测试为 353/351/0/2（22:00 时 338）；C6/C7/D2、配对默认修复、B6/B7、B3 等均未提交。2026-12-18 23:55：C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；23:55 时测试为 359/357/0/2；当时内网 beta 仍为 C1 UI 与 B3 之前镜像；C1 UI 代码未提交。2026-12-19 01:05：D3–D6 工程侧验证完成（D3/D4 5、D5/D6 5 tests；当时测试 369/367/0/2，未提交）；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验见 docs/35 §5；当时内网 beta 仍为 B3/C1 UI 与 D3–D6 之前镜像，未更新、无 cutover；不得写成生产/真机/真实调度验收。2026-12-19 02:45：C6/C7 隔离本地真实演练通过（限定环境；真实 DSH 0.3 astronexus-web 主进程由 owner HTTP RPC 驱动 + C1 runner/真实 worker；假 SSE 模型、无真实 provider key/真实 LLM；同机隔离、单等待者、未做真实断网；C6 waiter 全场景通过；gateway hello() capabilities race 已修并新增回归，gateway+waiter 定向 21 pass；C7 stock 停止通道与记忆简报噪声待决策）；当时测试 370/368/0/2，未提交；当时内网 beta 仍为 C6/C7 与 D3–D6 等更新之前旧镜像，未更新、无 cutover；详见 docs/35 C6/C7/F2。 **2026-12-19 10:45 post-push**：已推送 `84017e7`→`8b4e522`（HEAD=origin/main=`8b4e522`；推送时工作树干净；本轮 docs 同步改动未提交）；当前 373 tests: 371 pass / 0 fail / 2 skipped、真实 DSH seam 373/372 pass / 1 skip；H1/H2/M1/M2/M3 与 B3 真实 DSH 契约修复已提交；Actions core tests run `50429345751`（`84017e7`）与 `50429752817`（`8b4e522`）成功，cloud image dispatch `50429344953` 成功但 build-only、未推 GHCR，windows portable 首次 dispatch `50429347618` 失败（`-Release:$bool` 作为字符串传给外部 powershell.exe）、`8b4e522` 修复后 `50429772045` 成功（产物仅 unsigned Actions artifact，无 GitHub Release）；仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 保护/审批与 cloud-image 策略未确认配置。
- **回滚**：旧 `0.2.1-rc.2` tarball 保留在 `infra/vendor`，compose 注释记录了把 `DSH_VERSION` 与 image tag 改回 `0.2.1-rc.2` 的做法；**回滚本身未演练**，生产回滚前需确认 profile/会话卷与配置的兼容性。
- §八 原先未勾选的「Docker 打通后首次从 vendor 安装的镜像验证」已于 2026-12-17 在本机完成（经镜像源）；第三方传递依赖仍需 registry 解析，完全离线构建仍未做，生产部署仍未进行。
- 0.3 的 API 适配与配置迁移范围见 [docs/32](32-0.3会话能力与升级验证.md) §九；历史清理与剩余 C4 边界见 [docs/00](00-交接-HANDOFF.md)。冻结平台、深度连动、`domain/` DSH-free、跨 harness 归一化移出范围这几条决策不变。

## 十、2026-12-20 更新：0.1.0 正式版前冻结基线迁到 `0.3.0-rc.4`

0.1.0 正式版准备期间，用 DSH CLI `0.3.0-rc.4` 重跑真实云端 seam 测试时发现：DSH 会拒绝加载
`engines.dsh` 与本机版本不一致的 bundle。`@astronexus/dsh-bundle@0.0.0` 当时声明精确
`0.3.0-rc.2`，在 rc.4 上被跳过（日志为 incompatible bundle），因此 `device_provider` 行没有加载、
模型工具面缺少 `device_delegate`。这不是测试脚本问题，而是真实兼容性回归，故按 §四 checklist
把云端基线迁到 `0.3.0-rc.4`，同时完成 0.1.0 发布元数据准备。

- **冻结产物**：`infra/vendor/dsh/` 新增 `deepseek-ai-dsh-0.3.0-rc.4.tgz`（SHA-256
  `b4fb1d441a2249ad0fbfdadbe43962dc9361ec90186921b9c8e93d615ace8382`），保留 `0.3.0-rc.2` 与
  `0.2.1-rc.2` tarball 供回滚；`SHA256SUMS` 覆盖三份并校验通过。`resolved-tree.txt` 以 rc.4 干净
  安装重生成（2026-12-20，node v24.22.3 / npm 11.19.1 / registry `https://registry.npmjs.org/`，
  661 行）。
- **版本定义**：`infra/docker/Dockerfile` 的 `ARG DSH_VERSION=0.3.0-rc.4`、`infra/docker/compose.yml`、
  `plugin-cloud/bundle/package.json` 的 `engines.dsh=0.3.0-rc.4`、`release/cloud.json` 的
  `base.dsh=0.3.0-rc.4` 已一致；Node 仍为 24.22.3。客户端插件保持
  `engines.dsh=^0.3.0-rc.2`（兼容范围覆盖 rc.2 与 rc.4），`release/client.json` 的
  `dsh.validated` 更新为 `0.3.0-rc.4`。`core/patches/` 仍没有 `.patch`。
- **隔离验证（2026-12-20）**：仓库根 `pnpm run check` = 441 tests / 439 pass / 0 fail / 2 skipped；
  `ASTRO_DSH03_CLI=<rc.4>/bin/dsh` 的真实云端 seam 集成单测 pass 1；
  `astronexus` / `astronexus-web` / `worker` 三个 profile 在隔离 `DSH_HOME` 下 `--dump-config`
  均 exit 0、stderr 0 行；client-agent 0.1.0 验证 tarball 在隔离 rc.4 profile 中完成
  `dsh plugin add`、Host 激活并走通假云端 enroll → hello → pull。rc.2 也做过 client 兼容冒烟。
- **未验证与边界**：真实主机部署/升级、真实 Windows 宿主安装、真实云端与真实模型链路、真实浏览器
  Configure 页仍未验收；本机隔离证据不能写成生产或真机通过。rc.4 镜像构建与容器冒烟结果见
  `release/0.1.0-acceptance.md`（若该文件记录为未完成，则以未完成为准）。
- **回滚**：rc.2 tarball 仍保留；回滚需要同时把 Dockerfile/compose、bundle `engines.dsh`、
  `release/cloud.json` 与 `resolved-tree.txt` 改回 `0.3.0-rc.2`，并重新跑 profile dump、seam 与
  发布元数据测试。**回滚未演练**，不要只改镜像 tag。
