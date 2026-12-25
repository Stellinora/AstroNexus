# @astronexus/dsh-client-agent

DSH NEXT（DSH 0.3）的 Host 插件 + Client 配置页：把本机 DSH 宿主变成 AstroNexus 云端的一台设备，在本地用隔离 Agent/session 执行云端委派的任务并回报结果。当前包版本 `0.1.5`（发布元数据已准备，尚未打 `client-v0.1.5` tag/发布；`0.1.4` 与 `0.1.3` 未单独发布，合并入 `0.1.5`；`0.1.2` 已发布）。

安装与使用入口就是这份 README；完整配置字段、协议、内部实现、测试覆盖与验证记录见仓库文档 [docs/39-Client-Agent插件.md](https://github.com/Stellinora/AstroNexus/blob/main/docs/39-Client-Agent%E6%8F%92%E4%BB%B6.md)。

## 环境要求

- DSH 0.3，满足 `engines.dsh`：`^0.3.0-rc.2`（在 `0.3.0-rc.4` 上验证；`0.3.0-rc.2` 也做过隔离兼容冒烟）。
- Node `>=24`。
- `pnpm` 在 PATH 上（DSH 通过它管理 profile 的依赖）。

## 安装

两条路径任选其一；安装后按 DSH 流程重启/启动目标 profile。包由客户端发行线以 GitHub Release tarball 分发，保持 `private: true`，不发布到 npm。

### DSH Desktop（GUI，本地目录）

**Plugins → Add plugin** 只能选本地目录。下载并解压 tarball 到持久目录，选择内层 **`package/`** 目录（含 `package.json` 的那一层）——不是外层解压目录，也不是 `.tgz`。

- 目录安装是把目录链接进 profile，不会安装目录里的依赖；**不要删除或移动解压目录，也不要删掉其中的 `node_modules/`**。
- 新版本 tarball 已通过 `bundledDependencies` 在 `package/node_modules/` 自带 `@deepseek-ai/schemastery` 与 `@deepseek-ai/cosmokit`，解压后即可加载。

Windows PowerShell 示例：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\astronexus-client" | Out-Null
tar -xzf .\astronexus-client-<version>.tgz -C "$env:USERPROFILE\astronexus-client"
Test-Path "$env:USERPROFILE\astronexus-client\package\package.json"   # 应为 True
# 然后在 Plugins → Add plugin 选择 C:\Users\<user>\astronexus-client\package
```

### DSH CLI

```powershell
# Windows PowerShell 示例；Linux/macOS 换成对应路径
dsh plugin --profile <profile> add "$env:USERPROFILE\astronexus-client\astronexus-client-<version>.tgz"
```

先把 tarball 放到持久目录。profile 会把本地 tarball 记录为 `file:` 依赖，安装后不要删除或移动；CLI 也可以直接 `add` 解压后的内层 `package/` 目录。

### 已发布的 `0.1.0-beta.1` tarball

已发布的 `client-v0.1.0-beta.1` 资产早于自带依赖打包，不含上述 `node_modules/`，仍要求目标 profile 能从 npm registry 解析 `@deepseek-ai/schemastery`。该资产不可修改；请使用后续版本，或旧 tarball 走 CLI/手动依赖安装。旧 tarball 用 GUI 目录链接若报 `ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`，即属此情况。

## 配置

在插件行的 **Configure** 填写：

- `cloudBaseUrl`：完整设备协议基址，必须以 `/_astronexus/executor` 结尾，例如 `https://cloud.example/_astronexus/executor`。只填主机或根路径会在 `/enroll` 得到 405/404。
- `pairingCode`：云端 owner 生成的一次性配对码，默认约 10 分钟有效；配对成功后 Host 会尝试清除，页面也可手动清除。
- `allowedRoots`（可选 fallback）：没有云端 workspace target 的任务可用的本机绝对目录列表，每行一个。带 owner 批准的云端 workspace target 的任务直接使用该 target（仍做本机存在性、目录、realpath 校验），不以这里为前提。
- `workingDirectory`（可选 fallback）：没有云端 workspace target 的任务的默认目录，必须是已存在的绝对路径；设置了 `allowedRoots` 时它必须位于其中一个目录内。带云端 target 的任务使用 target 路径。
- `permissionPreset`（云端任务权限预设，默认 `danger-full-access`）：云端任务本地 Agent 默认按本地用户权限执行；留空则沿用部署默认预设。切换预设不改 `approvalPolicy`（需 DSH 补丁 0005）。
- 可选的 `declaredCapabilities`（每行一个额外能力名，enroll/hello 时公告给云端）与 `agentPreset`（云端任务使用的 Agent preset id，留空使用部署默认 preset）。
- 内置的 `x-astronexus-task-grant` 支持标记始终自动公告，用于 owner 审批的临时目录授权（`workspace_task_grant`）。如果云端 route 使用显式 allow 列表，需要把这项目加入 allow；allow 为空时会自动允许全部 declared 能力。

### 本机模型 provider（任务的另一个前置条件）

配对成功只让设备在线，不会配置设备本地执行任务所用的模型。client-agent 在设备本地运行
任务时会使用当前 DSH profile 的默认模型路由；若 profile 仍指向 `deepseek-official`
且没有 `DEEPSEEK_API_KEY`，任务会报
`MISSING_CREDENTIAL: llm-deepseek: no API key for provider route "deepseek-official"`。

请在设备本地 profile 配置一个可用 provider 和它自己的凭据，例如云端当前使用的
`opencode-go / deepseek-v4.1-flash`：设置 `agent-default-model`、注册 `llm-pi-ai`
（`apiKeyEnv: OPENCODE_API_KEY`），并在启动环境中提供 `OPENCODE_API_KEY`。也可以使用
设备本机已配置的其它 provider。长期模型凭据仍只属于设备本地；云端下发任务时已经
定好模型，并把该任务的**临时模型 API key** 随 `TaskEnvelope.temporaryKey` 一起下发
（`claim` 响应组装，明文不落库/不写日志）。设备直接用这个 key 执行本次任务，不再向
云端调用 `temporary-key` 查询接口，也不需要设备侧 DSH 的
`0002-temporary-key-per-session` 补丁（该补丁仍用于云端会话，设备侧不再依赖）：

- 插件内执行器把临时 key 写入该 provider 的 `apiKeyEnv` 凭据引用（经 DSH 的
  `credentials` 服务，按每次请求重新解析），本次 Agent 运行期间生效；任务结束
  （成功/失败/取消）恢复原值或 `unset`。DSH 内置的 `credentials-local` 是文件实现，
  因此临时 key 会在任务运行期间短暂写入 0600 的凭据文件，结束后立即清理。
- 参考 runner（`plugin-client/device/runner/runner.mjs`）把临时 key 注入本次 worker
  子进程的 `ASTRO_TASK_API_KEY` 与 `ASTRO_TASK_API_KEY_ENV` 指定的变量，不落盘。
- 旧云端不带 `temporaryKey` 时，设备回退使用本地 env/credentials 中的 key。

页面会显示完整地址示例和当前完整地址，并提供“复制完整地址”按钮；按钮只复制 `cloudBaseUrl`（HTTP/Tailscale 等非安全上下文中 Clipboard API 不可用时退回选区复制）。

配对成功只表示设备在线；要让云端任务真正在本机执行，还需要执行目录来源：

- 推荐让云端任务带一个 owner 已批准的 workspace target：用户在聊天里指定目录后，云端通过 `workspace_root_add` 写入授权表（该工具调用需要 owner 在审批框同意；模型不能自批），之后委派工具的 `cwd` 使用 `workspace_resolve` 返回的 `targetRef`。这种情况本机**不需要**填写 `allowedRoots` / `workingDirectory`，设备只做存在性、目录和 realpath 校验。
- 或者在没有云端 target 的任务上使用本地 fallback：在 **Configure** 页（或 profile 的 Cordis 配置 / settings/configEditor 通用 API）设置 `allowedRoots` / `workingDirectory`。两者都为空时，只有带云端 target 的任务能执行；没有 target 的任务仍会失败关闭，且插件不会自动创建目录。`approvalPolicy`（默认 `ask`）与 `approvalWaitMs`（默认 60000）仍不在 Configure 页中，需要时通过 profile 配置修改。
- 云端 owner 仍需按 [infra/docker/README.md 的 C8 步骤](https://github.com/Stellinora/AstroNexus/blob/main/infra/docker/README.md)为这台设备显式启用委派路由（`route <agent-id> --enable`，必要时 `--primary`；默认未配置、不会因配对自动启用）。当前官方镜像会自动维护并热加载设备路由 overlay，不需要手工 `render` 或改配置；旧镜像/旧手工 overlay 按文档迁移。未启用时模型侧没有 `device_delegate` 工具。

Configure 页只提供本地文本入口，不提供云端工作区选择器，也不会在浏览器端选择或创建宿主目录（当前 Client 模块没有宿主目录选择器接口，浏览器目录选择器也拿不到宿主绝对路径）。`allowedRoots`、`workingDirectory` 等本地值只保存在当前 profile 的插件配置中，不上传云端，也不出现在状态接口或日志中；Host 执行器对云端 target 和本地 fallback 都做存在性、目录和 `realpath` 校验并保持失败关闭。保存时页面会拦下不是以 `/`、`\` 或盘符加分隔符开头的明显相对路径；真正是否存在、是否为目录、符号链接是否越界仍由宿主校验。

## 权限与审批

默认 `approvalPolicy: "ask"`：云端委派任务中的内置工具需要额外权限时，本插件把这次工具审批作为一次云端权限申请发给云端 owner（云端 owner 在权限面板里选择单次、永久、段落或不予）。申请固定按单次（single）提出，不会由设备默认申请永久放行；owner 仍可选择永久授予，之后的同类申请由云端直接核对已有授予。设备侧不保存授予的本地缓存，每次审批都向云端核对。

- 单次授予在设备取回决定时由云端原子消费；响应丢失后重试只能得到已消费，不会再次放行。
- 永久授予绑定云端来源会话、本设备、工具名与任务 `cwd`；更换云端会话、设备或目录后不会沿用。
- 等待超过 `approvalWaitMs`、任务取消、云端不可达或返回非 `granted` 的决定时，工具调用失败关闭。等待上限本身不是云端取消，pending 请求由云端 TTL 收尾。
- 本插件目前不支持段落授予的义务注入与 `permission_end`：若 owner 选择段落，设备会尽力撤销该授予并让本次工具调用失败，而不是假装段落语义已生效。
- 设为 `approvalPolicy: "never"` 时，需要审批的工具调用会被 DSH 直接拒绝，不向云端发起申请。本地 Web/桌面审批者不会代替云端 owner 回答由本插件创建的任务（每个任务注册的云端 answerer 是终端答案者并优先于普通监听器）。

审批面板由云端部署的 permission 插件提供；设备 token 只用于设备协议请求，不会写进申请、日志或状态页。

## 故障排查

- **依赖缺失**：`ERR_MODULE_NOT_FOUND: Cannot find package '@deepseek-ai/schemastery'`。旧 `0.1.0-beta.1` tarball 的 GUI 目录安装不会安装依赖；改用 CLI 安装/手动依赖，或升级到包含自带依赖的新版本。
- **405/404**：`cloudBaseUrl` 未填到 `/_astronexus/executor`。补全路径后重试。
- **401**：配对码无效或已过期（默认约 10 分钟有效）。配对码是一次性的，请让云端 owner 重新生成并保存；不是插件代码问题。
- **配对成功但任务失败：`no allowedRoots or workingDirectory is configured`**：给这个任务传云端 workspace target（在聊天里授权目录后由云端解析成 `targetRef`），或在 Configure 页设置一个已存在的本地 fallback 目录。没有云端 target 且没有本地 fallback 时仍会失败关闭；相对路径或越界目录由设备端执行器拒绝，错误信息不会回显本机根目录。

## 相关文档

- 技术说明、完整字段、协议、测试与验证记录：[docs/39-Client-Agent插件.md](https://github.com/Stellinora/AstroNexus/blob/main/docs/39-Client-Agent%E6%8F%92%E4%BB%B6.md)
- 发行线与版本口径：[release/README.md](https://github.com/Stellinora/AstroNexus/blob/main/release/README.md)

> 验证状态（2026-12-20）：真实 Chromium 中已验收 Configure 页渲染、保存与“复制完整地址”的 Clipboard API 行为（隔离 DSH `0.3.0-rc.4` profile）；Windows 宿主安装、真实云端与真实模型链路仍未验收，已知边界见技术文档。
