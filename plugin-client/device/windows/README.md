# AstroNexus Windows 设备端打包（C3 原型；已有 portable beta 路径）

> 2026-12-18 后：当前 beta 交付走 [`portable/`](portable/README.md)（其 README 是 beta 交付说明）；
> 本目录的 installer 原型及下文的 C1/C2/runner 缺口记录是原型时期历史，不代表当前 runner 能力。
> C1 配对/吊销/轮换、C2 设备健康/日志等已由当前 runner 承载，见 `portable/README.md` 与
> [docs/35](../../../docs/35-完整实施计划.md)；本目录的旧 installer 脚本未据此更新。

本目录只做 **Windows 设备端打包脚本与产物组装**，不改 runner / gateway / domain /
permission / 客户端 / 现有文档，也不接云端 bundle 或 Web UI。产物是**未签名原型**，
用于先打通“自带 Windows Node + DSH 0.3 + worker profile → 用户级安装 → 登录时启动”的
交付路径；C1 配对/吊销/轮换、C2 设备健康与正式服务化**当时**仍由后续运行时改造完成。

当时 runner 原样打包。Windows 上它已知的启动问题及本轮的绕行方式见下文
“当时 runner 的 Windows 缺口”；没有修改 `runner.mjs`。

## 文件

| 文件 | 作用 |
|---|---|
| `build.ps1` | 可重复构建：下载/校验便携 Node、用 Windows npm 安装 vendored DSH、组装 payload、写出 7z SFX 安装器、`SHA256SUMS`、README |
| `install.ps1` | 安装/升级：复制到 `%LOCALAPPDATA%\AstroNexus`、播种 worker profile、链接 device-permission、跑 `--dump-config`、写占位配置、注册登录计划任务 |
| `start-runner.ps1` | 登录时启动入口；从 `config\device.env` 读配置，设置 DSH_HOME 与自带 runtime 的启动参数，写并轮转 `logs\runner.log` |
| `stop-runner.ps1` | 停止 runner 及本安装启动的 worker 进程（Windows 上不误杀无关 node） |
| `diagnose.ps1` | 只读诊断：manifest 哈希、Node/DSH 版本、worker 组合、插件链接、native 模块、配置是否仍是占位、登录入口 |
| `uninstall.ps1` | 停止并移除任务/快捷方式；默认删除整个安装目录，`-KeepDshHome` 可保留会话/凭据 |
| `bootstrap.cjs` | SFX 解包后的入口：用 `SystemRoot` 推导绝对路径启动 Windows PowerShell 5.1，再执行 `install.ps1` |
| `device.env.example` | 配置示例；只有占位符，没有真实 token/provider key |

构建产物（`payload`、`.7z`、`AstroNexusDeviceSetup-*.exe`）不写入仓库，默认落在
`%TEMP%\astronexus-win-artifacts`，构建缓存默认 `%TEMP%\astronexus-winbuild`。

## 构建

前置：Windows 10/11、Windows PowerShell 5.1、7-Zip（`7z.exe`）、网络（nodejs.org、
registry.npmjs.org、7-zip.org）。不需要本机 Node、NSIS、signtool 或管理员权限。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File plugin-client\device\windows\build.ps1
```

可选参数：`-PackageVersion 0.1.0`（默认）、`-WorkDir`、`-OutDir`、`-SevenZip <7z.exe>`、
`-SfxModule <7zSD.sfx>`、`-ForceRuntime`、`-ShowExtractionProgress`。

构建步骤：

1. 从 nodejs.org 下载 `node-v24.22.3-win-x64.zip`（或复用缓存），用随包 `SHASUMS256.txt`
   校验 SHA256 后解压到构建目录。**不修改系统 PATH，不全局安装，不依赖本机 Node**。
2. 校验 `infra/vendor/dsh/deepseek-ai-dsh-0.3.0-rc.2.tgz` 对 `infra/vendor/dsh/SHA256SUMS`，然后用
   Windows 的便携 node/npm 在**构建目录内的 npm prefix**执行：
   ```
   npm install -g --prefix <work>\runtime --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs <tgz> pnpm@12.15.0
   ```
   allow-scripts 与 `infra/docker/Dockerfile` 一致；随后断言 `dsh --version` 为
   `0.3.0-rc.2`，并从 DSH 包上下文 `require` 一次 `node-pty` / `koffi`，确认 win32-x64
   native 依赖可加载。默认复用缓存 runtime，`-ForceRuntime` 强制干净重装。
3. 组装 payload：`node/`（便携 Node）、`runtime/`（DSH 运行时）、`device/runner.mjs`、
   `device/profile-worker` 种子、`device/device-permission` 插件、`scripts/*.ps1`、
   `install.ps1`、`bootstrap.cjs`、`config/device.env.example`、`README.md`。
   **不包含** `@astronexus/dsh-bundle`、`profile-web`、Web 前端或额外 profile；构建会断言
   runtime 下没有 `@astronexus` 包、worker 种子不引用云端 bundle、payload 中不存在名为
   `device.env` 的文件。
4. 生成 `manifest.json`：package/Node/DSH/pnpm 版本、payload 文件 SHA256 列表、Node zip 与
   DSH tarball 的 SHA256、SFX stub 标识、`cloudBundle:false` / `webUi:false` / `signed:false`。
5. 用 7-Zip 压缩 payload，再把 **LZMA SDK 的 `7zSD.sfx`（Setup SFX，23.01）** + SFX 配置 +
   `payload.7z` 拼成安装器。当前机器上的 `7z.sfx` 是普通自解压模块，不解析 `RunProgram`
   配置，只解包、不执行安装脚本，不能直接当安装器用；`7zSD.sfx` 缺失时构建会从固定 URL
   下载 `lzma2301.7z` 并校验 SHA256。
6. 输出 `AstroNexusDeviceSetup-<version>-win-x64.exe`、同名 `.manifest.json`、`SHA256SUMS`、
   `README.md`，并在构建日志打印大小与 SHA256。

SFX 配置使用
`RunProgram="node\node.exe bootstrap.cjs"`，即解包后由自带的 node 执行 bootstrap，再由
bootstrap 用绝对路径调用 Windows PowerShell 5.1；不依赖目标机 PATH 里存在 Node、
PowerShell 位置也不假设系统盘一定是 `C:`。默认不显示解压进度窗口（`Progress="no"`），
但双击时仍会显示一个确认框；`-y` 可跳过确认，适合自动化安装。`-ShowExtractionProgress`
可恢复 7zSD 的解压进度窗口。

## 安装

双击 `AstroNexusDeviceSetup-<version>-win-x64.exe`，或：

```powershell
# 跳过确认；其余参数会转发给 install.ps1
.\AstroNexusDeviceSetup-0.1.0-win-x64.exe -y -NoTask
```

默认安装到 `%LOCALAPPDATA%\AstroNexus`（用户级、无需管理员）。安装器会：

- 校验 payload 文件哈希，复制 runtime、runner、profile 种子、插件和脚本；升级时保留
  `dsh-home`、`logs` 与已有的 `config\device.env`，并重建 `node/runtime/device/scripts`；
- 复制 worker profile 种子，并执行
  `dsh plugin --profile worker add <install>\device\device-permission`（用自带 Node 与 pnpm）；
- 运行 `dsh --profile worker --dump-config`，要求 exit 0、stderr 无警告，且组合结果含
  `headless-runner` 与 `astronexus-device-permission`；
- 写入 `config\device.env.example`；若 `config\device.env` 不存在，则从示例复制一份**占位**
  配置。安装器不生成、不写入、不打印任何真实 token 或 provider key；
- 为当前用户注册登录时的计划任务 `AstroNexusDeviceRunner`（`Register-ScheduledTask`，
  Interactive/Limited，无需密码）；失败时退回启动文件夹快捷方式；`-NoTask` 跳过注册。

测试用开关：`-NoTask`、`-InstallDir <path>`、`-Force`（允许覆盖非 AstroNexus 的非空目录），
以及环境变量 `ASTRO_DEVICE_INSTALL_DIR` / `ASTRO_DEVICE_NO_TASK=1`。令牌不得通过命令行或
环境变量传入。
`Progress="no"` 时安装过程在解包完成后才出现控制台输出；失败详情看
`<install>\logs\install.log`（7zSD stub 不传递子进程退出码）。

## 安装后

1. 编辑 `%LOCALAPPDATA%\AstroNexus\config\device.env`：填 `ASTRO_EXECUTOR_URL`、
   `ASTRO_AGENT_ID`、`ASTRO_TOKEN`；需要时填 `OPENCODE_API_KEY`。这些值只属于当前用户，
   `.env` 属于敏感文件，不要放进仓库、命令行或日志。
2. 启动（或注销后重新登录，让计划任务拉起）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\AstroNexus\scripts\start-runner.ps1"
```

3. 诊断 / 卸载：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\AstroNexus\scripts\diagnose.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\AstroNexus\scripts\uninstall.ps1"
```

`start-runner.ps1` 不认识 `ASTRO_DSH_COMMAND` / `ASTRO_DSH_ARGS`（这两个由启动器强制从自带
runtime 推导）；`DEVICE_MODEL_PATCH` 可指定一个 `dsh --patch` 覆盖文件。未填必填项、URL
仍是示例、token 仍是占位符时，启动器只写日志并退出，不会把占位符发给云端。日志为
`logs\runner.log`，超过 5 MB 轮转，保留 3 份；启动器不会打印 token。

### 安装后目录

```
%LOCALAPPDATA%\AstroNexus\
  node\                     便携 Node 24.22.3（win-x64）
  runtime\                  DSH 0.3.0-rc.2（npm prefix）+ 自带 pnpm 12.15.0
  device\runner.mjs         当前参考 runner（未改）
  device\profile-worker\    worker profile 种子
  device\device-permission\ 设备侧权限插件
  scripts\                  start/stop/diagnose/uninstall
  config\device.env         用户配置（占位后由用户填；安装器不写真实秘密）
  dsh-home\profiles\worker\ 已链接插件的 worker profile
  dsh-home\composed-worker.yml  安装时校验用的组合结果
  logs\install.log / runner.log / plugin-add.*.log / diagnose-*
  manifest.json             版本、哈希、来源
  README.md
```

计划任务执行 `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy
Bypass -File "<install>\scripts\start-runner.ps1"`，不含 token。计划任务只做“当前用户登录后
启动 + 启动器在异常退出后重启”这一层，不注册 Windows Service，不需要密码；用户注销时
随会话结束。`stop-runner.ps1` 会先写 `logs\stop.flag`，再结束命令行引用本安装目录的
node 进程和 start-runner 包装进程，避免当前 runner 的 `child.kill("SIGTERM")` 在 Windows
只杀掉直接子进程而留下 worker 孤儿。

## 当时 runner 的 Windows 缺口（历史记录；当前 runner 已处理，见 portable/README）

打包验证确认：

- **`dsh.cmd` 不能直接 `execFile`**：npm 的 `.cmd` shim 被 runner 以
  `execFile("dsh", …)` / `.cmd` 直接启动时会在 Windows 报 `EINVAL`。本安装器改为
  `ASTRO_DSH_COMMAND=<install>\node\node.exe`、`ASTRO_DSH_ARGS` 首项为
  `<install>\runtime\node_modules\@deepseek-ai\dsh\lib\bin.js`。这把“启动 dsh”变成了命令行
  参数拼装，属于绕行。
- **`ASTRO_DSH_ARGS` 按空白分割**：当前 runner 用 `.split(/\s+/)` 解析该变量，安装路径
  含空格时 CLI 入口会被切碎。`start-runner.ps1` 在需要时通过 `cmd /c for %I ... %~sI` 取
  8.3 短路径传入。若卷禁用了 8.3 名称，启动器会明确报错。建议后续 runner 直接接受
  “可执行文件 + 参数数组”或从配置文件读 argv，不要按空白切路径。
- **进程树终止**：`currentChild.kill("SIGTERM")` 在 Windows 只终止直接子进程，worker 可能
  留下；本轮用 `stop-runner.ps1` 按安装路径匹配清理，属于外部补丁。建议 runner 用 Windows
  Job Object（或 `taskkill /T` 风格的进程树终止）并在停止时先结束 worker 再退出。
- `SIGINT`/`SIGTERM` 语义与 POSIX 不同：由计划任务结束 PowerShell 时 runner 未必收到可处理
  的停止信号，当前以“停止脚本 + 停止标记”为准。
- C1（原型当时）：没有配对/改名/吊销/轮换。`ASTRO_AGENT_ID` 与 token 由云端管理员配置后写入
  `config\device.env`，runner 不发起注册/配对流程；`install.ps1` 不生成 token。当前 runner 已支持
  C1 配对/rotation/revoke，beta 交付走 `portable/README.md`。
- C2（原型当时）：没有设备健康心跳、版本上报、正式服务化/日志轮转之外的守护；`manifest.json` 里的
  DSH/Node/版本当时只是本地可查，runner 不会发给云端。当前 runner 已支持 C2 健康端点/定时上报，
  登录时的计划任务不是 Windows Service。
- 未验证：经真实云端把任务委派给本机 Windows 设备并完成模型调用/权限桥端到端（本轮环境
  无法连接目标设备，也没有真实 provider key）；真实 examplePc 真机安装、企业策略/杀软/
  SmartScreen 行为、非 `C:` 系统盘、无网络环境下的安装器运行。**不能把本机打包验证当作
  examplePc 真机验收**。
- 未签名：环境无 signtool/证书；安装器是可复现原型，不具备升级通道、回滚事务和签名校验。
  `7zSD.sfx` 的 stub 无论 `install.ps1` 成功失败都返回 0，请以 `logs\install.log` 为准。
- 升级：重复运行安装器会覆盖种子与 `device/profile-worker`、`device/device-permission`，
  保留 `dsh-home`、日志和已有 `config\device.env`；没有增量更新或版本回滚。
- 卸载不会删除云端该设备记录；它只移除本机安装、登录入口；保留的 `dsh-home` 可用
  `-KeepDshHome` 显式要求。

## 本轮未做的事

- 未改 `runner.mjs`、gateway、domain、permission、客户端或现有文档；未挂云端 bundle /
  Web UI；未触碰生产、容器、卷；未连接 examplePc 或 example-cloud-host。
- （原型当时）未生成签名、未实现自动更新、未实现 C1 配对界面、未实现 C2 健康心跳/正式 Windows Service。当前 beta 交付说明见 `portable/README.md`。
