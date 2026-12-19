# @astronexus/dsh-client-agent

DSH NEXT（DSH 0.3.0 系列）的 Host 插件 + 最小 Client 配置页，目标产品版本 `0.1.0-beta.1`。

它把本机 DSH 宿主作为 AstroNexus 云端的一台设备：用一次性配对码匿名 `enroll` 换取 device token，长轮询拉取任务，在本地 DSH 宿主内为每个任务创建隔离的 Agent/session 执行，然后把结果 `report` 回云端。

本里程碑只实现：配对与身份、出站连接、拉任务、在本地宿主内执行、结果回传，以及一个只做 `cloudBaseUrl` / `pairingCode` / 状态展示的 Client 配置页。D1 审批桥、独立 runner 产品化、Windows 打包、云端发布工作流都不在这个包里。

> 当前验证状态：Node 单测、真实 DSH 0.3.0-rc.2 隔离宿主加载、以及假云端/假模型下的真实 Host 端到端已通过；尚未在真实 Web GUI 里进行浏览器验收。详见文末“验证与限制”。

## 安装与依赖

- 这个包已加入仓库根 `pnpm-workspace.yaml` 的 workspace，依赖由根 `pnpm install` 解析；隔离临时 profile 的安装验证已通过并清理，当前没有安装到长期使用的 profile。安装、启用与重启由部署方按仓库流程做。
- Host 侧唯一的外部依赖是 `@deepseek-ai/schemastery`。DSH 的 `Config` 必须是原生 Schemastery schema，`Config.listConfigs` 和 settings 表单才认识这些字段。
- Client 侧没有构建步骤：`client.js` 直接使用 `window.__ModuleLoader__.load` 的浏览器模块格式，由宿主从包的 `./client` 导出提供。
- 本地目录安装时，链接目录自身必须能解析 `@deepseek-ai/schemastery`。仓库已把它纳入 workspace 并在 lockfile 中解析该依赖；把插件安装到目标 profile 时仍需通过该 profile 的包安装 / plugin manager 流程。
- 安装后，bundle patch 插入的 Loader 行 id 是 `astronexus-client-agent`；Client 配置页用 `@astronexus/dsh-client-agent#astronexus-client-agent` 作为 `plugins.row.config` 的 key。
- 包保持 `private: true`，由 client 发行线的 GitHub Release tarball 分发，不发布到 npm registry；版本目标为 `0.1.0-beta.1`。

## 配置

Host `Config` 在 `lib/config-schema.js` 声明，字段全部是 `.volatile()`，所以 Client 配置页通过 settings 表单修改时不会重启插件。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `cloudBaseUrl` | `""` | 设备协议基址，例如 `https://cloud.example/_astronexus/executor`。运行时校验必须是 http(s) URL，且不带凭据、查询串或片段；末尾斜杠会被去掉。 |
| `pairingCode` | `""` | 云端 owner 生成的一次性配对码，schema 标成 `role("secret")`。只用于匿名 enroll；成功后由 Host 尝试用 `configEditor` 删除，Client 页也有“清除配对码”按钮。 |
| `allowedRoots` | `[]` | 本机允许执行任务的绝对目录列表。任务给出的 `cwd` 必须落在其中；为空且设置了 `workingDirectory` 时，只把该目录当作 root；两者都为空时任务直接失败。它只校验任务 cwd 的选择，不是 DSH 的工具沙箱策略。 |
| `workingDirectory` | `""` | 任务的默认工作目录，必须是绝对路径，且（设置了 `allowedRoots` 时）位于某个 root 内。任务没有给出 `cwd` 时目录必须已经存在。 |
| `agentPreset` | `""` | 云端任务使用的 Agent preset id。为空时使用部署默认 preset；部署有 preset 花名册但没有默认 preset 时，任务失败，而不是悄悄运行一个没有工具/persona 的裸 Agent。 |
| `declaredCapabilities` | `[]` | enroll/hello 时向云端公告的能力名数组。 |
| `approvalPolicy` | `"never"` | `ask` 或 `never`。默认 `never`：D1 审批桥落地前让需要审批的工具调用确定地失败关闭，避免云端任务等一个不存在的本地审批者。 |

当前最小 Client 配置页只呈现 `cloudBaseUrl` 和 `pairingCode`。其余字段目前需要通过 profile 的 Cordis 配置（或 settings/configEditor 的通用 API）修改；把它们搬进 UI 是后续工作，不应在本次最小范围里扩大成完整设置页。

## Client 配置页

Client 半只做这一件事：注册 `plugins.row.config`，让用户在 **Plugins** → 本 bundle → 该行的 **Configure** 页面填写云端地址和配对码。它不注册侧栏、不注册独立页面、不 import 任何第三方 UI 依赖，也不 import `@deepseek-ai/dsh-client-ui-primitives`。

- 位置：`client.js` 在 `plugins.row.config` 上注册 key `@astronexus/dsh-client-agent#astronexus-client-agent`，locale 命名空间是 `astronexusClientAgent`。
- 字段：`cloudBaseUrl`（普通文本输入）和 `pairingCode`（密码输入，永远不回显已保存的值）。保存通过页面 owner 传入的 settings `form.mutate` 提交 `set` 操作。
- 清除：`pairingCode` 输入留空不会覆盖已有值；单独提供“清除配对码”按钮，通过 `unset` 操作移除该字段。Host 在配对成功后也会主动尝试清除。
- 状态：页面以 5 秒间隔读取 `/api/astronexus-client-agent/status`，显示连接状态、配对码是否已填写、设备身份（云端的 label / agentId）和最近错误；还有一个手动“刷新状态”按钮。状态里不包含 token 或配对码。
- 文案：所有可见文字都走 Client locale 服务，内置 `zh` 和 `en` 两份字典。
- 样式：只用 `--dsw-alias-*` 主题 token 和原生控件，组件内联 `<style>`，卸载时随组件移除。

状态接口是 Host 通过 `ctx.connection.fetch.register` 注册的精确 `GET` 路由。`dsh-client-connection` 的精确 Fetch 路由只允许 owner Peer 访问；Host 返回 JSON 并带 `Cache-Control: no-store`。Client 用 `new URL("api/astronexus-client-agent/status", document.baseURI)` 和同源凭据读取。真实浏览器里的 cookie 鉴权与 owner 限制尚未验证。

## 凭据与配对

- device token 只存在 DSH credentials 里：记录 key 是 `astronexus-client-agent/device`，`kind` 为 `grant`，payload 包含 `schemaVersion`、`agentId`、`token`、`tokenExpiresAt`、`cloudBaseUrl`、`deviceLabel` 和 `updatedAt`。写入只走 `credentials.modifyRecord()`（新记录用 `modifyRecord` 返回替换记录），读取走 `credentials.readRecord()`。
- 普通配置、日志和状态接口都不包含 device token，也不包含配对码。Host 日志用 `%s` 传文本以避免 Cordis 的 printf `%` 占位符误解析，并用 redactor 擦除运行中见过的配对码和新旧 token。
- 配对流程：从 volatile `Config.pairingCode` 读到非空值时，先向 `cloudBaseUrl + /enroll` 匿名 POST（`kind: "dsh"`、`declared`、`maxConcurrency: 1`、`version`）。成功后先把 token 写入 credentials，再尝试用 `configEditor.edit` 从当前行配置中删除 `pairingCode`；没有 configEditor 或 entry 时记录警告并交给 Client 页的清除按钮。
- 已有可用凭据且没有新配对码时直接复用；已有凭据但 `cloudBaseUrl` 不匹配时绝不把旧 token 发给新地址，会要求重新配对；token 过期时要求重新配对。若填了新配对码但 enroll 返回不可重试错误，且当前地址有可用旧凭据，会警告后继续用旧凭据，并把该配对码在内存里标记为已忽略，避免反复请求；用户仍可从配置页清除它。
- 远端响应顶层出现 `rotationToken` / `rotationGraceUntil` 时，Host 会串行地用 `credentials.modifyRecord` 持久化新 token，再切换内存凭据；旧 generation 的迟到响应被忽略。带旧 token 的请求如果在新 token 已生效后收到 401，会重试一次。
- 记录形状校验失败时按不可用处理并提示重新配对；不会把畸形记录里的内容写进日志或状态。

## 任务执行

执行器在 `lib/local-agent-executor.js`，接口是：

```js
const executor = createLocalAgentExecutor(ctx, {
  hooks: {
    // 预留给 D1 审批桥：在 agent 的 setup 阶段注册 per-agent 行为。
    // prepareAgent({ agentCtx, agent, task, context }) {}
  },
  logger,
});
const outcome = await executor.execute(taskEnvelope, { signal, lease, settings });
// outcome: { kind: "done", summary } | { kind: "failed", error, retryable } | { kind: "cancelled", reason }
```

本里程碑的默认实现：

- 每个任务调用 `ctx.agents.create({ sessionId, meta: { cwd, agentPreset? }, agentOptions, setup })` 创建一个新的 Agent/session；`setup` 里先调用 `agentPresets.mount(agentCtx, presetId)`（有 preset 服务时），再调用保留的 `hooks.prepareAgent`。不走外部 runner 进程。
- `agentOptions` 是读取 `ctx.agentDefaultModel.currentSelection()` 的 live accessor，和 DSH Web 的 session controller 一致，未记录模型选择的会话会继续跟随默认模型。
- 目标文本作为一条 user message 通过 `agent.followup` 提交；然后等待 `agent.whenIdle()`，并在 `ctx.subagents.waitForTreeWork(agent)` 仍有子代理树工作时继续等待。最后一条 `assistant/message` 中的文本块作为 `done.summary`，`turn/end` 的 reason 映射成 `done` / `failed` / `cancelled`。
- 设置审批策略：有 `approval` 服务时调用 `approval.setPolicy(agent, approvalPolicy)`；默认 `never`。本里程碑不安装 `dsh-agent` 的可选模型切换提示监听器（`installModelSelection`），模型选择本身仍生效。
- `cwd` 用本机 Node fs 的 `realpathSync` / `statSync` 校验：任务 cwd 必须存在、是目录、是绝对路径，并落在 `allowedRoots`（或唯一 `workingDirectory`）里；符号链接解析后判断。任务没有给出 `cwd` 时，如果默认目录不存在、没有配置 root 或路径越界，会返回失败的 outcome，不创建目录。错误文本不回显本机 root 路径。
- 任务开始后，Host 按 `leaseTtlMs` 发送 `heartbeat`（至少 1000ms，取 TTL/3）；heartbeat 被拒或失败会中止本地 Agent。任务结束后清掉 timer，尝试 `sessions.flush(agent.session)`，最后在 `finally` 中 dispose 该任务的 Agent handle。
- 会话关闭或配置变化导致当前 session 被中止时，正在执行的任务收到 abort，Agent 以 `{ kind: "hook" }` 取消；这类被中止的任务不再发 report，交给云端租约回收。云端的 `deadlineAt` 字段目前没有在本地转成定时器。
- `hooks.prepareAgent` 是 D1 审批桥的接缝：它拿到未发布的 `agentCtx`、`agent`、任务 envelope 和本次执行上下文，可以在 agent 作用域里注册未来的审批回答者或每任务桥接；本次不传任何审批实现，默认 `approvalPolicy: "never"` 保持失败关闭。
- 没有单独的 `health` 帧：空闲时靠 pull 长轮询刷新在线状态，执行中靠 lease heartbeat 刷新。
- 插件不监听 `credentials/record-updated`；外部改写设备凭据后，需要一次配置变更或插件重启，运行时才会重新读取。

## 设备协议

`cloudBaseUrl` 是设备协议基址，下面的路径都拼在它后面：

| 帧 | 方法 | 鉴权 | 关键 body |
|---|---|---|---|
| `/enroll` | POST | 无（配对码是凭据） | `code`, `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/hello` | POST | Bearer device token | `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/pull` | POST | Bearer | `capacity: 1`（长轮询，超时 60 秒） |
| `/heartbeat` | POST | Bearer | `leaseId` |
| `/report` | POST | Bearer | `taskId`, `leaseId`, `outcome` |

实现按仓库当前 `plugin-cloud/gateway` 与 `core/packages/domain/executor/protocol.ts` 的协议形状编写；本轮只用假云端 HTTP 服务验证过，没有连接过真实云端。

## 文件

- `index.js`：Host 插件出口，导出 `name`、`inject`、原生 Schemastery `Config` 和 `apply`。
- `client.js`：Client 模块格式的 `plugins.row.config` 配置页。
- `cordis.patch.yml`：插入 Host 插件行的 bundle patch。
- `locale/en.json`、`locale/zh.json`：插件标题、描述等显示元数据。
- `icon.svg`：插件图标；原始几何图形。
- `lib/config-schema.js`：Config 字段与默认值。
- `lib/plugin.js`：Host 接线（运行时启动、volatile 配置监听、owner-only 状态路由、settings 页声明）。
- `lib/runtime.js`：配对、凭据解析、hello、pull、任务串行、heartbeat、report、rotation 与重连。
- `lib/local-agent-executor.js`：在本地 Agent/session 中执行任务与 cwd 校验。
- `lib/device-protocol.js`：enroll/已认证调用的最小 HTTP 客户端。
- `lib/device-credentials.js`：DSH credentials 记录存取。
- `lib/config-values.js`、`lib/errors.js`、`lib/redact.js`、`lib/constants.js`：配置归一化、错误分类、秘密擦除和常量。
- `tests/`：Node 单测与假云端/假 DSH 服务。

## 测试

从仓库根目录用 Node 24 运行（测试文件不 import 真实 Schemastery，不依赖宿主包已安装）：

```sh
node --test plugin-client/client-agent/tests/*.test.js
```

测试覆盖：配置字段元数据；协议客户端的 enroll/已认证调用/错误分类/rotation 响应；运行时对假云端完整走一遍 enroll → hello → pull → 执行 → report、配对码清除与凭据落库、enroll 失败不泄漏配对码、token rotation、配置未变时不重复 enroll；状态路由的路径、方法和响应形状（owner-only 访问控制由 DSH connection 服务保证）；执行器的 cwd 白名单、preset mount、最终文本提取、失败与 dispose；Client 模块在 VM 里的加载、locale 注册、slot key、字段渲染和不回显配对码。它们使用假 DSH 宿主；真实宿主验证见下一节。

## 验证与限制

- **真实宿主验证（2026-12-19，隔离临时 DSH_HOME/profile）**：使用 DSH CLI 0.3.0-rc.2，官方 `dsh plugin add` 安装；Host 激活（`fiberPhase: active`），bundle patch、engines、locale/icon，Config schema 的 7 个字段/volatile/secret/枚举，settings 读写与非法值拒绝，credentials 写入/轮换，configEditor 清除配对码，owner-only 状态路由（无 cookie 401、owner cookie 200）均通过；在本地假云端 HTTP 与假 OpenAI-compatible 模型下，真实 Host 完成 enroll → hello → pull → 隔离 Agent 执行 → heartbeat → report，重启后复用凭据。临时环境已清理，未触碰当前使用的 profile。
- **未验证**：真实浏览器中的 Plugins → Configure 页面渲染/点击/主题/布局；非 owner peer 的路由拒绝（仅有接口核对和 401 实测）；真实云端、真实模型和工具调用/审批路径；D1 审批桥。本包仍未安装到长期使用的 profile。
- 已知限制：D1 审批桥未实现，默认 `approvalPolicy: "never"`；执行器不设置会话的 permission mode，云端任务使用宿主默认的权限预设与沙箱策略，`allowedRoots` 只校验任务 cwd；Client 页只覆盖两个字段；云端任务 `deadlineAt` 未转成本地定时器；没有独立 health 帧；没有 Windows 打包或 Windows 宿主安装验证；当前版本为 `0.1.0-beta.1`，保持 `private: true`。
- 依赖的是 DSH 0.3.0-rc.2 的若干内部/半公开接口，DSH 预发布版本升级时可能需要复核；`engines.dsh` 声明为 `^0.3.0-rc.2`。
