# Windows 便携包打包（开发说明）

本目录产出 **Windows 便携包（portable）**，不是安装器：ZIP 解压后目录可整体搬移，不写注册表、系统 PATH、服务或计划任务，不需要管理员。旧 `core/services/dsh/device/windows/` 下的 installer 原型及本地 installer 产物只保留为历史测试物，不是正式交付，也不再作为 beta 交付。

## 产物形状

```
AstroNexusDevicePortable/
  bin/AstroNexusDevice.exe          双击的后台入口（Windows GUI 子系统，无窗口）
  bin/start-portable.ps1            配置/环境/监督/日志/停止逻辑
  node/                             Node.js 24.22.3 win-x64
  runtime/                          DSH 0.3.0-rc.2 + pnpm 12.15.0（来自构建缓存或 vendor tarball）
  app/runner.mjs                    当前 C1+C2 device runner（构建时从仓库取最新）
  app/profile-worker/               worker profile 种子
  app/device-permission/            device-permission 插件种子
  data/config/device.env(.example)  占位配置（无真实 token/provider key）
  data/state/                       C1 设备凭据状态（首次配对/rotation 后生成）
  data/dsh-home/                    DSH_HOME（worker profile、会话）
  data/logs/                        launcher.log、runner.log 等
  data/work/                        默认 ASTRO_CWD
  scripts/                          diagnose/stop/opt-in login-start
  README.md                        用户说明（含 beta/official 渠道标记）
  manifest.json                    版本、channel/official/test/release/signed 标志、组件哈希
```

`AstroNexusDevice.exe` 只负责定位自身 `bin\` 并隐藏启动 Windows PowerShell 5.1 的 `start-portable.ps1`；它不含 UI，也没有 MessageBox。`start-portable.ps1` 强制以下包内状态闭环：

- `DSH_HOME=data\dsh-home`
- `ASTRO_STATE_FILE=data\state\device.json`
- `ASTRO_LOG_FILE=data\logs\runner.log`
- `ASTRO_DSH_COMMAND=node\node.exe`
- `ASTRO_DSH_ARGS` 为 JSON 数组（首项 `lib\bin.js`，可选 `--patch <path>`）
- `ASTRO_DSH_PROFILE=worker`
- `ASTRO_CWD`/`ASTRO_ROOTS` 默认 `data\work`；用户显式配置外部目录时作为设备侧工作区授权，但应用状态仍留在包内。

启动器不使用 `.cmd`，不使用 8.3 短路径；DSH CLI 入口通过 JSON argv 传给随包 `node.exe`。这依赖当前 runner 对 node/node.exe 的参数顺序修复（`node <entry> --profile worker <rest> <objective>`）。随包 runner 从仓库当前源码复制，不在打包目录内修改。

## 构建

在 Windows PowerShell 5.1 下运行，默认渠道是 `beta`；本地构建不允许 `official`（官方构建保留给 GitHub Actions）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File `
  core\services\dsh\device\windows\portable\build-portable.ps1 `
  -Channel beta `
  -OutDir "$env:TEMP\astronexus-portable-beta" `
  -BuildId local-beta
```

需要：PowerShell 5.1、7-Zip（`7z.exe`）、.NET Framework 4.x 的 `csc.exe`，首次干净构建还需要访问 nodejs.org 和 registry.npmjs.org。默认工作缓存为 `%TEMP%\astronexus-winbuild`，存在同版本缓存时复用；`-ForceRuntime` 才重装 DSH/pnpm。构建缓存和未提交的本地源码不进入包内。

固定输入（同时写在脚本默认值和 `windows-portable.yml`）：

- Node.js `24.22.3`，zip SHA256 `e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f`
- DSH `0.3.0-rc.2`，vendor tarball SHA256 `ea7632ce50de572d55abd24ca347287a04d11c8b3025140a3e65281ed2bcf439`
- pnpm `12.15.0`

产物命名：

- 本地 beta：`AstroNexusDevicePortable-<version>-beta-win-x64-unsigned.zip` + `...manifest.json` + `README.md` + `SHA256SUMS`
- 官方 CI（仅 Actions）：`AstroNexusDevicePortable-<version>-win-x64-unsigned.zip`，无 `-beta` 渠道后缀

构建脚本在本地拒绝 `-Channel official`（要求 `GITHUB_ACTIONS=true`）。本地 beta 的 manifest 含 `channel=beta, official=false, test=true, release=false, signed=false`；官方 CI 为 `channel=official, official=true, test=false`，tag 触发的 `release=true`。两者都不签名。

## 无头验证

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File `
  core\services\dsh\device\windows\portable\verify-portable.ps1 `
  -ZipPath "$env:TEMP\astronexus-portable-beta\AstroNexusDevicePortable-0.1.0-beta-win-x64-unsigned.zip" `
  -ExpectedChannel beta
```

`verify-portable.ps1` 会校验外部 `SHA256SUMS`、用 7z 解压到临时目录、检查 manifest/关键文件、运行随包 node 与 dsh `--version`、运行 worker `--dump-config` 组合检查，并用测试配置调用 `bin/start-portable.ps1 -Check`。它不会启动 GUI 入口、不会进入正常 supervisor、不会连接云端；临时目录结束后删除。

## 官方 GitHub Actions

`.github/workflows/windows-portable.yml`：

- `push` `v*` tag：官方构建、校验、上传 artifact，并创建 GitHub Release；
- `workflow_dispatch`：输入 version 后只构建/校验/上传 artifact，不发布 Release；
- 运行在 `windows-latest`，全部步骤 headless，固定 Node/DSH/pnpm/校验和；
- 无签名证书，产物名和 manifest 标 `unsigned`；
- 只负责 Windows 便携包，不重复通用 core tests 或 cloud image 工作流。

本工作流由本目录的 `build-portable.ps1` 与 `verify-portable.ps1` 共同使用。当前本地交付的 beta 由本地脚本构建；Actions 尚未推送/运行，不能把本地 beta 当作 Actions 结果。

## 未做/未验证

- 单文件自解压便携 exe：可选附加项，本轮未包含，也不阻塞 ZIP + 启动 exe 交付。
- 代码签名：没有证书，未签名。
- 目标 Windows/examplePc 真机、真实云端配对/health/rotation/revoke 与真实模型 provider 的完整 DSH E2E：由 beta 使用者在目标机验证。
- 启动器的无窗口实际表现、登录启动快捷方式、双击体验：本轮只做 headless 构建/检查，未做活动桌面 UI 自测。
- 启动器依赖 Windows 10/11 自带的 PowerShell 5.1 与 .NET Framework 4.x；Node/DSH 本身随包提供，不依赖宿主 Node/DSH。
