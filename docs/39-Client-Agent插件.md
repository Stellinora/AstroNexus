# 39 · Client Agent 插件（DSH 客户端）

> 状态：实现与验证记录更新至 2026-12-20，0.1.5 发行记录更新至 2026-12-25。当前包版本 `0.1.5`（已于 2026-12-25 通过 `client-v0.1.5` 发布；`0.1.4` 与 `0.1.3` 未单独发布，合并入 `0.1.5`；`0.1.2` 已于 2026-12-24 通过 `client-v0.1.2` 发布，`0.1.1` 于 2026-12-24 发布，`0.1.0` 于 2026-12-21 发布）；后续版本需由负责人 bump 版本/标签。
> 范围：`plugin-client/client-agent`（`@astronexus/dsh-client-agent`）的安装、依赖、配置、配对、任务执行与验证边界。
> 用户入口：[plugin-client/client-agent/README.md](../plugin-client/client-agent/README.md)
> 关联：[docs/23 各端安装](23-各端安装.md)、[docs/15 DSH 依赖策略](15-DSH依赖策略.md)、[release/README.md](../release/README.md)

## 定位与范围

DSH NEXT（DSH 0.3 系列）的 Host 插件 + 最小 Client 配置页，把本机 DSH 宿主变成 AstroNexus 云端的一台设备：用一次性配对码匿名 `enroll` 换取 device token，长轮询拉取任务，在本地 DSH 宿主内为每个任务创建隔离的 Agent/session 执行，然后把结果 `report` 回云端。

当前版本实现：配对与身份、出站连接、拉任务、在本地宿主内执行、结果回传、把内置工具审批转成云端 owner 权限申请，以及可配置 `cloudBaseUrl` / `pairingCode` / `allowedRoots` / `workingDirectory` / `declaredCapabilities` / `agentPreset`、展示状态和本地执行诊断的 Client 配置页。独立 runner 产品化、Windows 打包、云端发布工作流不在这个包里。

## 版本与兼容性

- 当前版本 `0.1.5`，包保持 `private: true`；由客户端发行线（`release/client.json`、`client-v*` 标签、GitHub Release tarball）分发，不发布到 npm。
- `engines.dsh` 为 `^0.3.0-rc.2`，实际隔离验证宿主为 DSH CLI `0.3.0-rc.4`（`0.3.0-rc.2` 也做过隔离兼容冒烟）；`engines.node` 为 `>=24`。
- 依赖 DSH 0.3.0-rc.4 的若干 Host/Client 内部或半公开接口；DSH 预发布版本升级时可能需要复核。

## 安装

### 两条路径

1. **DSH Desktop GUI**：**Plugins → Add plugin** 只接受本地目录。下载并解压 tarball 后，选择内层 `package/` 目录。
2. **DSH CLI**：直接 `dsh plugin --profile <profile> add <tarball>`，或 `add` 解压后的内层 `package/` 目录。

安装后按 DSH 流程重启/启动目标 profile。

### DSH Desktop GUI（目录链接）

- **Plugins → Add plugin** 只接受本地目录，不能直接选择 `.tgz`。解压 tarball 后 tar 根只有一个 `package/`；要选的是含 `package.json` 的内层 `package/`，不是外层解压目录，也不是 `.tgz`。
- 该方式把所选目录链接进 profile，不会安装被链接目录的依赖。因此**不要删除或移动解压后的目录，也不要删掉其中 `node_modules/`**。
- 新版本 tarball 已通过 `bundledDependencies` 在 `package/node_modules/` 自带 `@deepseek-ai/schemastery` 与 `@deepseek-ai/cosmokit`，解压后即可加载。旧 `0.1.0-beta.1` 资产例外，见下文“已发布的 `0.1.0-beta.1` 资产”。
- Windows 上把 tarball 解压到持久目录。Windows 10 1803+ 自带 `tar`；没有时用 7-Zip 先解开 `.tgz` 再解开里面的 `.tar`。

  ```powershell
  New-Item -ItemType Directory -Force "$env:USERPROFILE\astronexus-client" | Out-Null
  tar -xzf .\astronexus-client-<version>.tgz -C "$env:USERPROFILE\astronexus-client"
  Test-Path "$env:USERPROFILE\astronexus-client\package\package.json"   # 应为 True
  # 然后在 Plugins → Add plugin 选择 C:\Users\<user>\astronexus-client\package
  ```

### DSH CLI（tarball 或内层目录）

```bash
# Linux/macOS
dsh plugin --profile <profile> add <persistent-dir>/astronexus-client-<version>.tgz
```

```powershell
# Windows PowerShell
dsh plugin --profile <profile> add "$env:USERPROFILE\astronexus-client\astronexus-client-<version>.tgz"
```

- `dsh` 需要是兼容 `engines.dsh` 的 DSH 0.3 CLI，且 `pnpm` 在 PATH 上；CLI 不会猜测目标 profile。
- profile 的 `package.json` 会把本地 tarball 记录为 `file:` 依赖（写在 `$DSH_HOME/profiles/<profile>/package.json`）。tarball 必须放在持久目录，**安装后不要删除或移动**；移动后要用新路径重新执行 `dsh plugin --profile <profile> add <tarball>`。
- 也可以 `dsh plugin --profile <profile> add <解压后的内层 package/>`；该方式记录为 `link:` 依赖，同样需要保留目录及其 `node_modules/`。
- 不要用临时目录安装，也不要在安装后删除 tarball。

### 自带运行时依赖（`bundledDependencies`）

- Host 侧唯一的外部运行时依赖是 `@deepseek-ai/schemastery`（`package.json` 声明 `~3.20.0`）。DSH 的 `Config` 必须是原生 Schemastery schema，`Config.listConfigs` 和 settings 表单才认识这些字段。
- 新版本 tarball 通过 `bundledDependencies` 在 `package/node_modules/` 自带 `@deepseek-ai/schemastery` 及其运行时依赖 `@deepseek-ai/cosmokit`。因此 CLI 安装 tarball，以及解压后从 GUI 选择内层 `package/`，都不再要求目标 profile 从 npm registry 解析该依赖。
- 发布打包会检查 `package/node_modules/` 中仅包含该运行时依赖闭包，并检查 `@deepseek-ai/schemastery` / `@deepseek-ai/cosmokit` 的 manifest 存在。
- 从本仓库源码直接做本地目录安装时，先执行仓库根目录 `pnpm install`，链接目录才能从 workspace 解析依赖；分发用 tarball 则依靠包内自带的 `node_modules`。
- Client 侧没有构建步骤：`client.js` 直接使用 `window.__ModuleLoader__.load` 的浏览器模块格式，由宿主从包的 `./client` 导出提供。

### 已发布的 `0.1.0-beta.1` 资产

- 已发布的 `client-v0.1.0-beta.1` tarball 早于自带依赖打包，不含 `package/node_modules/`，仍要求目标 profile 能从 npm registry 解析 `@deepseek-ai/schemastery`。**不要修改已发布资产，也不要把旧资产当作自带依赖修复的产物。**
- 使用旧资产时需要：升级到后续包含自带依赖的版本；或旧 tarball 走 DSH CLI 安装（由 profile 的 pnpm 解析依赖）/手动提供依赖。旧 tarball 走 GUI 目录链接不会安装依赖，常见报错是 `ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`。
- 当前包版本 `0.1.5` 已于 2026-12-25 发布（`client-v0.1.5`；`0.1.4` 与 `0.1.3` 未单独发布，合并入 `0.1.5`）；`0.1.2` 已发布（`client-v0.1.2`，2026-12-24）；`0.1.1` 已发布（`client-v0.1.1`，2026-12-24；`0.1.0` 已于 2026-12-21 发布）；后续发布需由负责人 bump `release/client.json` 与 `plugin-client/client-agent/package.json` 的版本、标签等。已发布 tag/Release/资产不改。

### 加载后的标识

- bundle patch 插入的 Loader 行 id 是 `astronexus-client-agent`。
- Client 配置页注册在 `plugins.row.config`，key 为 `@astronexus/dsh-client-agent#astronexus-client-agent`，locale 命名空间是 `astronexusClientAgent`。

## 配置字段

Host `Config` 在 `lib/config-schema.js` 声明，字段全部是 `.volatile()`，所以 Client 配置页通过 settings 表单修改时不会重启插件。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `cloudBaseUrl` | `""` | 完整的设备协议基址，例如 `https://cloud.example/_astronexus/executor`；必须包含 `/_astronexus/executor` 路径。只填主机地址或根路径会在 `/enroll` 得到 405/404。运行时校验必须是 http(s) URL，且不带凭据、查询串或片段；末尾斜杠会被去掉。 |
| `pairingCode` | `""` | 云端 owner 生成的一次性配对码，schema 标成 `role("secret")`。只用于匿名 enroll；成功后由 Host 尝试用 `configEditor` 删除，Client 页也有“清除配对码”按钮。 |
| `allowedRoots` | `[]` | 可选 fallback：没有云端 `workspaceTarget` 的任务的本地允许目录。任务 `cwd` 经 realpath 后必须落在其中；为空且设置了 `workingDirectory` 时只把该目录当作 root。带 owner 批准的云端 `workspaceTarget` 的任务不以它为前提。它不是 DSH 的工具沙箱策略。 |
| `workingDirectory` | `""` | 可选 fallback：没有云端 `workspaceTarget` 的任务的默认工作目录，必须是绝对路径；设置了 `allowedRoots` 时必须位于某个 root 内。带云端 target 的任务直接使用 target 路径。 |
| `permissionPreset` | `"danger-full-access"` | 云端任务本地 Agent 使用的 DSH 权限预设，默认按本地用户权限执行；空字符串表示不覆盖、沿用部署默认预设。切换预设只写 `sandbox/mode` 与 `permission/preset`，不连带改 `approvalPolicy`（依赖 DSH 补丁 `0005-decouple-approval-from-preset.patch`）。 |
| `agentPreset` | `""` | 云端任务使用的 Agent preset id。为空时使用部署默认 preset；部署有 preset 花名册但没有默认 preset 时，任务失败，而不是悄悄运行一个没有工具/persona 的裸 Agent。 |
| `declaredCapabilities` | `[]` | enroll/hello 时向云端公告的能力名数组。 |
| `approvalPolicy` | `"ask"` | `ask` 或 `never`。默认 `ask`：需要审批的云端任务工具调用通过 client-agent 审批桥向云端 owner 申请，云端没有批准时失败关闭；`never` 让需要审批的工具调用确定地拒绝，不询问云端。 |
| `approvalWaitMs` | `60000` | 等待云端 owner 回答一条工具审批请求的最长时间（毫秒）。超时后本次工具调用失败关闭；等待上限不是云端取消，pending 由云端 TTL 收尾。 |

当前 Client 配置页呈现 `cloudBaseUrl`、`pairingCode`、`allowedRoots`、`workingDirectory`、`declaredCapabilities` 与 `agentPreset`；`approvalPolicy` 仍通过 profile 的 Cordis 配置（或 settings/configEditor 的通用 API）修改。云端目录由云端 workspace 工具维护，不在本页输入；工作区/目录选择器 UI 后置，页面只提供本地 fallback 路径文本入口、空 fallback 诊断与明显的相对路径拦截。

`cloudBaseUrl` 的完整示例是 `https://cloud.example/_astronexus/executor`（示例只用保留域名）；实际部署时换成自己的云端主机，但路径要到 `/_astronexus/executor` 为止。只填到主机或根路径是 405/404 的常见原因；设备协议层对 405/404 的错误文本会补充该路径提示。

### 安装后使能（配对成功不等于可执行任务）

只填 `cloudBaseUrl` 和 `pairingCode` 完成的是配对与在线；要让云端任务真正在本机执行，还需要：

- 执行目录来源二选一：让任务带云端 owner 批准的 `workspaceTarget`（推荐；用户可在聊天里让云端 agent 用 `workspace_root_add` 添加目录，工具调用需要 owner 在审批框同意），本机不需要填写 `allowedRoots` / `workingDirectory`；或者在 **Configure** 页（或 profile 的 Cordis 配置 / settings/configEditor 通用 API）设置本地 fallback，供没有云端 target 的任务使用。两者都没有时，无 target 的任务会以 `no allowedRoots or workingDirectory is configured` 失败，且不会创建目录；这是失败关闭的默认值，不是安装损坏。
- 按需设置 `declaredCapabilities` 与 `agentPreset`（Configure 页可选字段，或 profile 配置）：云端按 declared ∩ allow 广告设备能力，空列表不会广告能力；`agentPreset` 为空时使用部署默认 preset，部署只有 preset 花名册而没有默认 preset 时任务失败。
- 云端 owner 在设备配对后仍要**显式**启用该设备的委派路由：按 [infra/docker/README.md 的 C8 步骤](../infra/docker/README.md) 执行 `route <agent-id> --enable`（必要时 `--primary`）。默认路由是 `unconfigured`，不会因配对/在线自动放开。当前官方镜像的入口会按路由表维护并热加载 `device-routes.patch.yml`，因此不需要手工执行 `render`、编辑部署 overlay 或重启；旧镜像和仍含旧手工路由行的 `cordis.patch.yml` 按 C8 文档迁移。否则设备可以已配对、在线，但模型侧没有 `device_delegate` 工具，云端无法派发任务；这是云端部署配置，不是客户端安装步骤。

完整安装步骤和最小配置见用户入口 [README](../plugin-client/client-agent/README.md)。

## Client 配置页

Client 半只做这一件事：注册 `plugins.row.config`，让用户在 **Plugins** → 本 bundle → 该行的 **Configure** 页面填写云端地址、配对码和本地执行目录。它不注册侧栏、不注册独立页面、不 import 任何第三方 UI 依赖，也不 import `@deepseek-ai/dsh-client-ui-primitives`。

- 位置：`client.js` 在 `plugins.row.config` 上注册 key `@astronexus/dsh-client-agent#astronexus-client-agent`，locale 命名空间是 `astronexusClientAgent`。
- 字段：`cloudBaseUrl`（普通文本输入）和 `pairingCode`（密码输入，永远不回显已保存的值）；`allowedRoots`、`declaredCapabilities` 是每行一项的 textarea，`workingDirectory`、`agentPreset` 是文本输入。保存通过页面 owner 传入的 settings `form.mutate` 提交 `set` 操作；数组按行拆分、去空白并去重。
- 本地 fallback 诊断与校验：保存的配置里 `allowedRoots` 与 `workingDirectory` 都为空时，页面显示 `role="alert"` 的明确提示，说明带云端 `workspaceTarget` 的任务仍可执行，但不带 target 的任务会因 `no allowedRoots or workingDirectory is configured` 失败且不会创建目录。保存时页面会拦下明显不是绝对路径的条目（只接受以 `/`、`\` 或盘符加分隔符开头的写法），避免把相对路径写进配置；是否存在、是否为目录、符号链接是否越界仍由设备端执行器的 `realpath` 校验决定并保持失败关闭。页面不读取宿主文件系统，也不创建目录；当前 Client 模块没有宿主目录选择器接口，浏览器侧的目录选择器无法取得宿主绝对路径，所以采用文本输入/列表；云端目录授权不在这里维护。
- 地址显示与复制：`cloudBaseUrl` 输入框旁有“复制完整地址”按钮，字段下方以等宽文本显示完整示例和当前值（换行显示，能直接看到尾部的 `/_astronexus/executor`）。按钮只复制 `cloudBaseUrl`，不读取配对码或设备令牌。复制优先用 `navigator.clipboard.writeText`；在通过 HTTP/Tailscale 访问等非安全上下文里 Clipboard API 不可用或拒绝时，降级为临时 textarea + `document.execCommand("copy")`；两者都失败时提示用户手动选择输入框文本，并聚焦/选中输入框。
- 清除：`pairingCode` 输入留空不会覆盖已有值；单独提供“清除配对码”按钮，通过 `unset` 操作移除该字段。Host 在配对成功后也会主动尝试清除。
- 状态：页面以 5 秒间隔读取 `/api/astronexus-client-agent/status`，显示连接状态、配对码是否已填写、设备身份（云端的 label / agentId）和最近错误；还有一个手动“刷新状态”按钮。状态里不包含 token、配对码或 `allowedRoots` / `workingDirectory` 等本地路径。
- 文案：所有可见文字都走 Client locale 服务，内置 `zh` 和 `en` 两份字典。
- 样式：只用 `--dsw-alias-*` 主题 token 和原生控件，组件内联 `<style>`，卸载时随组件移除。

状态接口是 Host 通过 `ctx.connection.fetch.register` 注册的精确 `GET` 路由。`dsh-client-connection` 的精确 Fetch 路由只允许 owner Peer 访问；Host 返回 JSON 并带 `Cache-Control: no-store`。Client 用 `new URL("api/astronexus-client-agent/status", document.baseURI)` 和同源凭据读取。真实浏览器中经 owner 登录后读取状态路由已验证（2026-12-20，隔离 Chromium）；非 owner peer 拒绝仍未在真实浏览器验证（接口有 401 实测，服务层由 DSH connection 保证）。

## 凭据与配对

- device token 只存在 DSH credentials 里：记录 key 是 `astronexus-client-agent/device`，`kind` 为 `grant`，payload 包含 `schemaVersion`、`agentId`、`token`、`tokenExpiresAt`、`cloudBaseUrl`、`deviceLabel` 和 `updatedAt`。写入只走 `credentials.modifyRecord()`（新记录用 `modifyRecord` 返回替换记录），读取走 `credentials.readRecord()`。
- 普通配置、日志和状态接口都不包含 device token，也不包含配对码。Host 日志用 `%s` 传文本以避免 Cordis 的 printf `%` 占位符误解析，并用 redactor 擦除运行中见过的配对码和新旧 token。
- 配对流程：从 volatile `Config.pairingCode` 读到非空值时，先向 `cloudBaseUrl + /enroll` 匿名 POST（`kind: "dsh"`、`declared`、`maxConcurrency: 1`、`version`）。成功后先把 token 写入 credentials，再尝试用 `configEditor.edit` 从当前行配置中删除 `pairingCode`；没有 configEditor 或 entry 时记录警告并交给 Client 页的清除按钮。
- 配对码是一次性的，且云端可能让它过期（gateway 默认 TTL 为 10 分钟，可由部署配置调整）。保存后如果 `/enroll` 返回 HTTP 401（配对码无效或已过期），请让云端 owner 重新生成一个一次性码并保存；本插件不会修改过期时间或复用旧码。`cloudBaseUrl` 只填到主机/根路径时 `/enroll` 会出现 405/404，错误文本会提示检查 `/_astronexus/executor` 路径。
- 已有可用凭据且没有新配对码时直接复用；已有凭据但 `cloudBaseUrl` 不匹配时绝不把旧 token 发给新地址，会要求重新配对；token 过期时要求重新配对。若填了新配对码但 enroll 返回不可重试错误，且当前地址有可用旧凭据，会警告后继续用旧凭据，并把该配对码在内存里标记为已忽略，避免反复请求；用户仍可从配置页清除它。
- 远端响应顶层出现 `rotationToken` / `rotationGraceUntil` 时，Host 会串行地用 `credentials.modifyRecord` 持久化新 token，再切换内存凭据；旧 generation 的迟到响应被忽略。带旧 token 的请求如果在新 token 已生效后收到 401，会重试一次。
- 记录形状校验失败时按不可用处理并提示重新配对；不会把畸形记录里的内容写进日志或状态。

## 任务执行

执行器在 `lib/local-agent-executor.js`，接口是：

```js
const executor = createLocalAgentExecutor(ctx, {
  hooks: {
    // 可选的 per-agent setup 额外行为；云端审批答案者由执行器在 ask 策略下自行注册。
    // prepareAgent({ agentCtx, agent, task, context }) {}
  },
  logger,
});
const outcome = await executor.execute(taskEnvelope, { signal, lease, settings });
// outcome: { kind: "done", summary } | { kind: "failed", error, retryable } | { kind: "cancelled", reason }
```

当前版本的默认实现：

- 每个任务调用 `ctx.agents.create({ sessionId, meta: { cwd, agentPreset? }, agentOptions, setup })` 创建一个新的 Agent/session；`setup` 里先调用 `agentPresets.mount(agentCtx, presetId)`（有 preset 服务时），再调用保留的 `hooks.prepareAgent`。不走外部 runner 进程。
- `agentOptions` 是读取 `ctx.agentDefaultModel.currentSelection()` 的 live accessor，和 DSH Web 的 session controller 一致，未记录模型选择的会话会继续跟随默认模型。
- 目标文本作为一条 user message 通过 `agent.followup` 提交；然后等待 `agent.whenIdle()`，并在 `ctx.subagents.waitForTreeWork(agent)` 仍有子代理树工作时继续等待。最后一条 `assistant/message` 中的文本块作为 `done.summary`，`turn/end` 的 reason 映射成 `done` / `failed` / `cancelled`。
- 设置审批策略：有 `approval` 服务时调用 `approval.setPolicy(agent, approvalPolicy)`；默认 `ask`。当前版本不安装 `dsh-agent` 的可选模型切换提示监听器（`installModelSelection`），模型选择本身仍生效。
- `cwd` 用本机 Node fs 的 `realpathSync` / `statSync` 校验。任务带有 owner 批准的 `workspaceTarget` 时，以 target 为云端目录授权：target 和任务 `cwd` 都必须是绝对路径、存在且为目录，realpath 后必须相等，target 的 `mode` 必须是 `rw`；这条路径不使用本机 `allowedRoots`/`workingDirectory` 作为前置。没有 target 的任务仍要求 `cwd` 落在本地 fallback 的 `allowedRoots`（或唯一 `workingDirectory`）内；没有 `cwd` 时 fallback 默认目录必须存在。`taskGrant` 目前**不参与**本机校验，设备侧临时授权协议尚未实现。错误文本不回显本机 root 路径。
- 任务开始后，Host 按 `leaseTtlMs` 发送 `heartbeat`（至少 1000ms，取 TTL/3）；heartbeat 被拒或失败会中止本地 Agent。同时 Host 发起 `/cancel-wait` 长轮询（服务端上限 10 秒，客户端超时大于该窗口），owner 取消时立即收到 `cancel` 并中止本地 Agent，不必等到下一次 heartbeat；旧云端返回 404/错误时 watcher 停止并回退到 heartbeat 路径。任务结束后清掉 timer 并中止 watcher，尝试 `sessions.flush(agent.session)`，最后在 `finally` 中 dispose 该任务的 Agent handle。
- 会话关闭或配置变化导致当前 session 被中止时，正在执行的任务收到 abort，Agent 以 `{ kind: "hook" }` 取消；这类被中止的任务不再发 report，交给云端租约回收。云端的 `deadlineAt` 字段目前没有在本地转成定时器。
- `hooks.prepareAgent` 仍保留：它拿到未发布的 `agentCtx`、`agent`、任务 envelope 和本次执行上下文，可做额外的 per-agent setup。`ask` 策略下执行器会在它之后，在 agent 作用域注册一个 `{ prepend: true }` 的终端 `approval/request` 答案者：有 `context.approvalBridge` 时转发给云端审批桥，没有时直接返回 `unavailable`；两者都不调用 `next()`，因此任务 Agent 及其子代理的审批不会被本地 Web/桌面 answerer 抢先回答。`never` 策略下不注册答案者（DSH 在分发前直接 `rejected`）。
- 没有单独的 `health` 帧：空闲时靠 pull 长轮询刷新在线状态，执行中靠 lease heartbeat 刷新。
- 插件不监听 `credentials/record-updated`；外部改写设备凭据后，需要一次配置变更或插件重启，运行时才会重新读取。

## 云端审批桥

`lib/approval-bridge.js` 把一条 DSH 0.3 `approval/request` 转成云端权限申请，不保存本地授予、不自行批准：

1. 执行器在一个任务开始时拿到 runtime 准备的 `approvalBridge`。runtime 用当前设备 token 提供窄的 `call(method, body, { signal, timeoutMs })` 闭包，并注入当前 `taskId` / `leaseId`；执行器只拿到 `approvalBridge`，本地 Agent 不通过这个接口接触 token 或云端 URL（同进程工具的隔离边界见 docs/37）。
2. 审批请求到达时，桥调用云端 `permission.authorize`：`capability` 取 DSH 工具名（例如 `bash`），`scope` 为 `{ cwd: 已校验的本机任务目录 }`，`intent` 取工具名与 DSH 给出的 reason（无 reason 时用固定说明），`requested` 固定为 `single`，带 `callId`（没有时随机生成 `clientRequestId` 后缀）。云端从任务行解析来源会话与设备身份。
3. 云端返回 `granted`（已有永久授予或幂等重试）可直接放行一次；返回 `pending` 时桥按块调用 `permission.wait`，直到拿到决定、本地等待上限或任务取消。单次授予由云端在 `wait` 领取时原子消费；`permission.wait` 不本地缓存决定。
4. 只有 `status: "granted"` 且 `kind` 为 `single`/`permanent` 才返回 DSH `allowed-once`。`denied` 映射为 `rejected`；`cancelled`/`expired`/`consumed`/`revoked` 映射为 `cancelled`；`pending`、未知响应、网络/鉴权错误和等待超时映射为 `unavailable`。执行器的 answerer 再兜底捕获异常，任何失败都不会变成放行。
5. 段落授予当前不可实现（没有设备侧义务注入与 `permission_end` 工具）：若 owner 仍选了段落，桥尽力调用 `permission.end` 撤销该授予并返回 `unavailable`。任务取消时桥尽力 `permission.cancel` pending 请求；等待上限不是取消，pending 留给云端 TTL。

前置条件：云端需挂载包含 `permission.authorize/wait` 设备方法与 owner 权限面板的 permission 插件，且任务的来源云端会话存在；缺任一项时云端会拒绝设备方法，桥映射为 `unavailable` 并失败关闭。来源会话与设备身份只由云端从任务行和 token 解析，设备请求体不能指定。

`approvalPolicy` 从旧默认 `never` 改为 `ask` 的影响：升级后，云端委派任务中需要审批的工具调用会真实向云端 owner 发起申请，可能让任务等待最多 `approvalWaitMs`；未配对、云端不可达、permission 插件未挂载或 owner 不回答时，这些调用都会失败关闭（不再确定地直接拒绝，但同样不允许执行）。需要恢复完全不询问的行为时显式设置 `approvalPolicy: "never"`。`ask` 只改变是否向云端询问，不改变宿主权限预设、工具沙箱或 `allowedRoots`。

## 设备协议

`cloudBaseUrl` 是设备协议基址，下面的路径都拼在它后面：

| 帧 | 方法 | 鉴权 | 关键 body |
|---|---|---|---|
| `/enroll` | POST | 无（配对码是凭据） | `code`, `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/hello` | POST | Bearer device token | `kind: "dsh"`, `declared`, `maxConcurrency: 1`, `version` |
| `/pull` | POST | Bearer | `capacity: 1`（长轮询，超时 60 秒） |
| `/heartbeat` | POST | Bearer | `leaseId` |
| `/cancel-wait` | POST | Bearer | `leaseId`, `taskId`（长轮询，服务端上限 10 秒；返回 `cancel` 或 `{cancel:null, terminal?}`） |
| `/report` | POST | Bearer | `taskId`, `leaseId`, `outcome` |

实现按仓库当前 `plugin-cloud/gateway` 与 `core/packages/domain/executor/protocol.ts` 的协议形状编写；截至 2026-12-20 只用假云端 HTTP 服务验证过，没有连接过真实云端。

## 文件

- `index.js`：Host 插件出口，导出 `name`、`inject`、原生 Schemastery `Config` 和 `apply`。
- `client.js`：Client 模块格式的 `plugins.row.config` 配置页。
- `cordis.patch.yml`：插入 Host 插件行的 bundle patch。
- `locale/en.json`、`locale/zh.json`：插件标题、描述等显示元数据。
- `icon.svg`：插件图标；原始几何图形。
- `lib/config-schema.js`：Config 字段与默认值。
- `lib/approval-bridge.js`：DSH `approval/request` → 云端 `permission.authorize/wait` 的失败关闭桥接。
- `lib/plugin.js`：Host 接线（运行时启动、volatile 配置监听、owner-only 状态路由、settings 页声明）。
- `lib/runtime.js`：配对、凭据解析、hello、pull、任务串行、heartbeat、cancel-wait、report、rotation 与重连。
- `lib/local-agent-executor.js`：在本地 Agent/session 中执行任务与 cwd 校验。
- `lib/device-protocol.js`：enroll/已认证调用的最小 HTTP 客户端。
- `lib/device-credentials.js`：DSH credentials 记录存取。
- `lib/config-values.js`、`lib/errors.js`、`lib/redact.js`、`lib/constants.js`：配置归一化、错误分类、秘密擦除和常量。
- `tests/`：Node 单测与假云端/假 DSH 服务；其中 `client.test.js` 覆盖本地目录字段渲染/保存/相对路径拦截/空目录警告、地址复制按钮、Clipboard API 降级与不回显配对码。

## 测试

从仓库根目录用 Node 24 运行（测试文件不 import 真实 Schemastery，不依赖宿主包已安装）：

```sh
node --test plugin-client/client-agent/tests/*.test.js
```

测试覆盖：配置字段元数据；协议客户端的 enroll/已认证调用/错误分类/405/404 路径提示/rotation 响应；运行时对假云端完整走一遍 enroll → hello → pull → 执行 → report、配对码清除与凭据落库、enroll 失败不泄漏配对码、本地路径不进入状态/日志、token rotation、配置未变时不重复 enroll、把每任务审批桥传给执行器并按 `taskId`/`leaseId` 调用 `permission.authorize/wait`；状态路由的路径、方法和响应形状（owner-only 访问控制由 DSH connection 服务保证）；执行器的 cwd 白名单、realpath 符号链接校验、两者皆空/相对路径失败关闭、preset mount、最终文本提取、失败与 dispose、`ask` 下云端答案者优先于本地答案者且无桥时失败关闭；审批桥的单次/永久的放行、拒绝、expired/consumed/revoked/cancelled、等待超时、取消、网络失败、段落授予撤销与无 callId 的幂等键；Client 模块在 VM 里的加载、locale 注册、slot key、字段渲染与保存、本地目录诊断与相对路径拦截、完整地址显示、一键复制与 Clipboard API 不可用时的降级、不回显配对码。它们使用假 DSH 宿主；真实宿主验证见下一节。

## 验证与限制

- **真实宿主验证（2026-12-19，隔离临时 DSH_HOME/profile）**：使用 DSH CLI 0.3.0-rc.2，官方 `dsh plugin add` 安装；Host 激活（`fiberPhase: active`），bundle patch、engines、locale/icon，Config schema 的 7 个字段/volatile/secret/枚举，settings 读写与非法值拒绝，credentials 写入/轮换，configEditor 清除配对码，owner-only 状态路由（无 cookie 401、owner cookie 200）均通过；在本地假云端 HTTP 与假 OpenAI-compatible 模型下，真实 Host 完成 enroll → hello → pull → 隔离 Agent 执行 → heartbeat → report，重启后复用凭据。临时环境已清理，未触碰当前使用的 profile。
- **旧打包方式验证（2026-12-19，隔离临时 profile，`0.1.0-beta.1` 版本）**：用 `release/scripts/client-release.mjs build --mode release` 生成的 tarball 执行 `dsh plugin --profile web add <tarball>` 安装成功，依赖从 npm 解析为 `@deepseek-ai/schemastery` 3.20.1，`--dump-config` 可见 `astronexus-client-agent` 行。该版本 tarball 早于自带依赖打包，不包含上述包内 `node_modules/`；本记录保留作历史基线。
- **自包含打包与目录安装验证（2026-12-20，隔离临时 DSH_HOME/profile）**：用 `release/scripts/client-release.mjs pack --mode verification` 生成的 tarball，在 DSH CLI 0.3.0-rc.2 的两个隔离 profile 中验证：(1) `dsh plugin --profile <profile> add <tgz>` 安装成功，profile 把 tarball 记为 `file:` 依赖，安装后的包内自带 `node_modules/@deepseek-ai/schemastery` 与 `node_modules/@deepseek-ai/cosmokit`；(2) 把 tarball 解压到临时目录后，`dsh plugin --profile <profile> add <解压后的内层 package/>` 安装为 `link:` 依赖，`--profile <profile> --dump-config-schema` 能识别 `cloudBaseUrl` 字段，说明原生 Schemastery schema 生效。临时环境已清理，未安装到长期使用的 profile。
- **0.1.0 与 DSH 0.3.0-rc.4 兼容验证（2026-12-20，隔离临时 DSH_HOME/profile）**：用 `client-release.mjs pack --mode verification` 生成的 0.1.0 tarball，在 DSH CLI 0.3.0-rc.4 中完成 `dsh plugin --profile web add`、`--dump-config`（可见 `astronexus-client-agent` 行）与隔离 `DSH_HOME` 下真实 Host 启动；以假云端 HTTP 观察真实 Host 发出 `enroll`（匿名、`kind: dsh`、`version: 0.1.0`、声明能力为数组）→ `hello`（Bearer token）→ `pull`（Bearer token）。同一 tarball 在 rc.2 上做了相同冒烟并均通过。临时环境已清理；**没有**触碰长期使用的 profile、真实云端或真实模型。可复现脚本见 `release/validation/client-host-smoke.mjs`。
- **真实浏览器 Configure 页验证（2026-12-20，隔离临时 DSH_HOME/profile + 隔离 Chromium）**：在真实 DSH `0.3.0-rc.4` Web 页面中进入 Plugins → AstroNexus 云端代理 → 配置，验证字段标签、完整地址预览随输入更新、保存后值保持并显示“已保存”、点击“复制完整地址”后系统剪贴板内容等于 `cloudBaseUrl`（Clipboard API），正常路径 console errors=0；未连接真实云端。可复现脚本见 `release/validation/client-configure-ui.mjs`。
- **仍未验证**：非 owner peer 的路由拒绝（仅有接口核对和 401 实测）；复制按钮在非安全上下文中的选区降级仅有单元测试；真实云端、真实模型和完整工具审批路径（本次审批桥只有假云端/假宿主单测，没有连接过真实云端或真实 DSH 工具审批）；Windows 上 DSH Desktop 图形界面的 Add plugin 点击与 Windows 宿主安装。本包仍未安装到长期使用的 profile。
- 已知限制：审批桥当前只支持单次与永久授予，owner 选段落会撤销并失败关闭；等待上限不是云端取消，超时后 pending 留到云端 TTL；DSH 0.3 的 `approval/request` 不携带工具参数，申请 subject 只能取工具名与任务 `cwd`，申请意图 `why` 取 DSH 提供的 reason，精确到某条命令/路径需要设备侧包装工具或显式申请（未实现）；执行器默认应用 `permissionPreset: "danger-full-access"`，使云端任务按本地用户权限执行（可覆盖预设或留空沿用部署默认），`allowedRoots` 只校验任务 cwd（不限制工具在该设备其他可读路径上的操作）。临时目录授权要求 owner 审批，客户端自动声明 `x-astronexus-task-grant` 并校验 grant 路径/cwd/过期/`rw`；云端 route 的显式 allow 列表也须包含该能力。`workspace.json` 的云端清单不是设备级路径校验器，设备仍做 realpath。Client 页覆盖云端地址、配对码、本地 fallback 目录、`declaredCapabilities` 与 `agentPreset`，`approvalPolicy`、`permissionPreset` 与工作区/目录选择器仍不在 UI 中；云端任务 `deadlineAt` 未转成本地定时器；没有独立 health 帧；没有 Windows 打包；当前版本为 `0.1.5`，保持 `private: true`。
- 依赖的是 DSH 0.3.0-rc.4 的若干内部/半公开接口，DSH 预发布版本升级时可能需要复核；`engines.dsh` 声明为 `^0.3.0-rc.2`。

## 相关记录

- 发行线、资产与发布步骤：[release/README.md](../release/README.md)
- 安装说明与发布说明模板：[release/client/INSTALL.md.in](../release/client/INSTALL.md.in)、[release/client/release-notes.md.in](../release/client/release-notes.md.in)
- 发布行为测试：[infra/tests/client-release.test.ts](../infra/tests/client-release.test.ts)
- 仓库结构与迁移：[docs/38 仓库结构](38-仓库结构.md)
