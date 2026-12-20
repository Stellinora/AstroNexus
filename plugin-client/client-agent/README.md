# @astronexus/dsh-client-agent

DSH NEXT（DSH 0.3）的 Host 插件 + Client 配置页：把本机 DSH 宿主变成 AstroNexus 云端的一台设备，在本地用隔离 Agent/session 执行云端委派的任务并回报结果。当前版本 `0.1.0-beta.1`（beta 预发布）。

安装与使用入口就是这份 README；完整配置字段、协议、内部实现、测试覆盖与验证记录见仓库文档 [docs/39-Client-Agent插件.md](https://github.com/Stellinora/AstroNexus/blob/main/docs/39-Client-Agent%E6%8F%92%E4%BB%B6.md)。

## 环境要求

- DSH 0.3，满足 `engines.dsh`：`^0.3.0-rc.2`（在 `0.3.0-rc.2` 上验证）。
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

页面会显示完整地址示例和当前完整地址，并提供“复制完整地址”按钮；按钮只复制 `cloudBaseUrl`（HTTP/Tailscale 等非安全上下文中 Clipboard API 不可用时退回选区复制）。

配对成功只表示设备在线；要让云端任务真正在本机执行，还需要：

- 在本机 profile 的 Cordis 配置中至少设置 `allowedRoots` 或 `workingDirectory`（绝对路径），否则任务执行会失败；按需设置 `declaredCapabilities`、`agentPreset`、`approvalPolicy`（默认 `ask`）与 `approvalWaitMs`（默认 60000）。这些字段目前不在最小 Configure 页中，也可用 settings/configEditor 通用 API 修改。
- 在云端按 [infra/docker/README.md 的 C8 步骤](https://github.com/Stellinora/AstroNexus/blob/main/infra/docker/README.md)为这台设备启用委派路由/provider（`route <agent-id> --enable`、`render` 并重载）；否则模型侧没有 `device_delegate` 工具。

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

## 相关文档

- 技术说明、完整字段、协议、测试与验证记录：[docs/39-Client-Agent插件.md](https://github.com/Stellinora/AstroNexus/blob/main/docs/39-Client-Agent%E6%8F%92%E4%BB%B6.md)
- 发行线与版本口径：[release/README.md](https://github.com/Stellinora/AstroNexus/blob/main/release/README.md)

> Beta 阶段：真实浏览器中的 Configure 页尚未验收（包括复制按钮的浏览器剪贴板行为），已知边界见技术文档。
