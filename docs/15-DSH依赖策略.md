# 15 · DSH 依赖策略

> 状态：**已定，2026-11 修订（冻结版）**。适用于 `core`（独立仓库 `AstroNexus-core`）。
> 相关：[ADR 0005](adr/0005-freeze-dsh-and-couple.md)、[14 §4.4 / §5.3](14-云端记忆与多Agent编排.md)、[11 #24](11-未决问题与待办.md)、[13 §2.3](13-双项目拆分.md)。

## 一、事实基线

| 项 | 值 |
|---|---|
| 全称 | DeepSeek Harness（`dsh`） |
| 来源 | https://github.com/deepseek-ai/deepseek-harness |
| 许可 | MIT |
| 技术栈 | TypeScript + Cordis 微内核，「一切皆插件」 |
| 成熟度 | **developer preview，官方声明会有破坏性变更** |
| 本仓库锁定 | `@deepseek-ai/dsh@0.2.1-rc.2`（冻结，产物在 `core/vendor/dsh/`） |
| 组成方式 | profile（`$DSH_HOME/profiles/<name>`）+ bundle（`package.json` 的 `dsh.bundle.patch`）+ 分层 `cordis.patch.yml` |

DSH 的官方应用面是 `web / headless / sdk / sdk-minimal / acp`。AstroNexus 不新增应用面，只在既有 profile 上叠加自己的 bundle。

## 二、决策：冻结平台 + 深度连动

1. **DSH 是冻结的平台，不是可替换的运行时。** 版本固定为 `0.2.1-rc.2`，不追上游节奏。
2. **产物冻结**：`core/vendor/dsh/` 保存 tarball、`SHA256SUMS`、`resolved-tree.txt`；镜像只从 tarball 安装，校验 sha256 后断言 `dsh --version` 与 `ARG DSH_VERSION` 一致。
3. **耦合优先于兼容**：插件可直接使用 DSH 的 `ctx` 服务、生命周期事件、client 槽位、preset patch、subagent / ACP。
4. **`domain/` 保持 DSH-free**：纯 TS 内核（存储、检索、反思算法），可单测、可换运行时。
5. **跨 harness 归一化移出范围**：会话唯一来源是 DSH 原生事件（见 §7）。
6. 内核对上游的小改动：先 `patch`，内核语义表达不了再 `fork`（门槛 §6）。

## 三、依赖边界

| 目录 | 可否引用 `@deepseek-ai/*` | 说明 |
|---|---|---|
| `services/dsh/**`（profile / bundle / 插件入口） | 允许 | 组装、注册与 DSH 适配，**连动发生在这里** |
| `services/dsh/bundle/src/domain` | **禁止** | 存储、检索、反思算法的纯 TS 内核 |
| `packages/protocol` | **禁止** | 纯类型契约，不感知运行时 |
| `packages/schema` | **禁止** | 已 out of scope（冻结策略下不做框架无关会话 schema） |
| `plugins/` | **禁止** | 已冻结：不做 Agent 侧薄适配器 |
| `mcp/` | **禁止** | MCP 能力层按配置挂载，与 DSH 解耦 |

守卫方式：`core/.dependency-cruiser.cjs` 的 `no-dsh-outside-dsh-host` 规则，CI 中 `pnpm run guard` 失败即红。

## 四、冻结机制与升级

- 冻结清单（六处必须一致）：
  1. `core/vendor/dsh/deepseek-ai-dsh-0.2.1-rc.2.tgz`
  2. `core/vendor/dsh/SHA256SUMS`
  3. `core/vendor/dsh/resolved-tree.txt`（传递依赖解析快照，重建后 diff 用）
  4. `services/dsh/Dockerfile` 的 `ARG DSH_VERSION`
  5. `services/dsh/bundle/package.json` 的 `engines.dsh`
  6. `pnpm-lock.yaml`
- 容器基础镜像按 digest 固定（`node:24-bookworm-slim@sha256:c86ecead…`，linux/amd64）。
- **冻结版本台账**：已知 CVE、上游修复、我们自己 backport 的补丁都要记在 `patches/README.md` 的表里，并注明冻结版本。
- 升级 checklist：
  1. 读上游 release notes，标记破坏性变更；
  2. `npm pack` 新版本进 `vendor/dsh/`，更新 `SHA256SUMS` 与 `resolved-tree.txt`，diff 依赖快照；
  3. 更新 Dockerfile `ARG` 与 `engines.dsh`；
  4. 逐条重放 `patches/`，能删就删；
  5. 跑 `pnpm run check` 与两个 profile 的 `--dump-config`；
  6. `docker compose build` + 容器 3080 冒烟；
  7. 记录版本、变更点、回滚方式，保留上一个 tarball。

## 五、patch 流程

- patch 用 `pnpm patch @deepseek-ai/dsh@<frozen-version>` 生成，`.patch` 文件放 `core/patches/`。
- 镜像里的 DSH 由 `npm -g` 安装，因此 patch 由 `services/dsh/Dockerfile` 在安装后统一应用（`patch -p1`），不走 `pnpm.patchedDependencies`。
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

- 独立仓库（如 `AstroNexus-dsh`），`upstream` remote 指向官方，`vendor/dsh` 记录分叉基线 commit；
- 业务逻辑仍然放在 `core/services/dsh` 的 bundle / 插件里，**不进 fork**，保证可随时切回官方产物；
- patch 以序列维护，每个冻结版本可重放。

## 七、与 13 / 14 的关系

[13 §2.3](13-双项目拆分.md) 原本要求「不让插件承担反思、总结、归一化、同步」。冻结策略下这条被收敛为：

- **记忆与编排就是 DSH 插件**：memory / reflect / orchestrate 同进程运行，共享 `ctx` 与一个 SQLite 连接，通过服务与事件互相咬合（连动）。
- **内核**是 `services/dsh/bundle/src/domain` 与 `packages/protocol`：不依赖 DSH，可单独测试。
- **跨 harness 归一化移出范围**：不再有 `framework_tag` 与解析适配器；会话只来自 DSH 事件。若未来要接第二种来源，按 ADR 0005 的重审条件处理。
- 连动只发生在四个 seam：**ctx 服务总线 / 生命周期事件 / 客户端槽位 / preset 与委派**。

## 八、待办

- [ ] 第三方传递依赖 vendor 化（把 `resolved-tree.txt` 里的 tarball 也归档，实现完全离线构建）
- [ ] `resolved-tree.txt` diff 脚本（重建后自动比对漂移）
- [ ] 冻结版本安全台账（CVE / 上游修复 / backport 记录）
- [ ] Docker 打通后首次从 vendor 安装的镜像验证
- [ ] 上游 rc 升级的定期检查（手动，季度一次；不再是 CI 任务）
