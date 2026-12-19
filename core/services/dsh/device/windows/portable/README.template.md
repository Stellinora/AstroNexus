{{#BETA}}
# AstroNexus Windows 设备便携包（Beta / 测试包）
{{/BETA}}
{{#OFFICIAL}}
# AstroNexus Windows 设备便携包（Official CI build）
{{/OFFICIAL}}

{{#BETA}}
> **Beta / 测试包（非正式版）**：这是本地构建，用于测试，不是正式发行版。正式产物由 GitHub Actions 在 `windows-latest` 上从仓库源码构建。产物未签名（unsigned）。
{{/BETA}}
{{#OFFICIAL}}
> **官方 CI 构建（unsigned）**：由 GitHub Actions 在 `windows-latest` 上从仓库源码构建；未签名。
{{/OFFICIAL}}

这是 **Windows 便携包（portable）**，不是安装器：不写注册表、不改系统 PATH、不安装服务或计划任务、不需要管理员。整个目录可以复制/移动；运行所需的 Node.js、DSH、runner、worker profile 和 device-permission 插件都在包内。

| 项目 | 值 |
| --- | --- |
| 包版本 | {{PACKAGE_VERSION}} |
| 渠道 | {{CHANNEL}} |
| 官方 CI 产物 | {{OFFICIAL_FLAG}} |
| 测试包 | {{TEST_FLAG}} |
| tag 发布 | {{RELEASE_FLAG}} |
| 签名 | unsigned（未签名） |
| 构建时间（UTC） | {{BUILD_TIME_UTC}} |
| Build ID | {{BUILD_ID}} |
| 构建来源 | {{BUILD_PROVENANCE}} |
| 源代码修订 | {{SOURCE_REVISION}} |

## 1. 目录结构

```
AstroNexusDevicePortable/
  bin\AstroNexusDevice.exe          双击启动的后台入口（无窗口）
  bin\start-portable.ps1            启动/监督脚本（由 exe 隐藏调用）
  node\                             随包 Node.js {{NODE_VERSION}}
  runtime\                          随包 DSH {{DSH_VERSION}} + pnpm {{PNPM_VERSION}}
  app\runner.mjs                    当前 C1+C2 device runner（sha256 {{RUNNER_SHA256}}）
  app\profile-worker\               worker profile 种子
  app\device-permission\            device-permission 插件种子
  data\config\device.env            配置（首次由示例生成；也可直接编辑）
  data\config\device.env.example    配置示例
  data\state\device.json            设备凭据状态（配对/rotation 后生成，包内私有）
  data\dsh-home\                    DSH_HOME（profile、会话）
  data\logs\                        启动器与 runner 日志
  data\work\                        默认工作目录
  scripts\diagnose.ps1              只读诊断
  scripts\stop.ps1                  停止后台启动器
  scripts\enable-login-start.ps1    可选：用户主动运行才创建登录启动快捷方式
  scripts\disable-login-start.ps1   撤销上面的快捷方式
  README.md
  manifest.json
```

`data\state`、`data\logs`、`data\work` 等可变目录在首次运行时由启动器创建；本包不包含真实 token、配对码或 provider key。

## 2. 快速开始

1. 把 ZIP 解压到一个 **可写** 的目录（建议使用 7-Zip；深层路径解压时 Windows 自带解压器可能受 260 字符限制）。解压后应得到顶层 `AstroNexusDevicePortable\`。
2. 用文本编辑器打开 `data\config\device.env`，填写必填项（见下一节）。不要把它放到会被其他人读取的共享位置。
3. 双击 `bin\AstroNexusDevice.exe`。它会在后台无窗口启动，不弹控制台。确认启动成功后，`data\logs\launcher.log` 会记录 `runner started pid=...`，`data\logs\runner.log` 会记录 runner 注册/health 等信息。
4. 需要停止时，在 PowerShell 中运行：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\stop.ps1
   ```

   等价于把控制权交给包内启动器的 stop 逻辑；它会停止 runner 进程树并退出后台启动器。
5. 可选：只在该设备上确认要让它在登录时自动启动，才运行 `scripts\enable-login-start.ps1`。它只创建一个当前用户的 Startup 快捷方式，不创建计划任务或服务。随时可用 `scripts\disable-login-start.ps1` 撤销。

如果双击后没有看到任何窗口，这是预期行为。请先查看 `data\logs\launcher.log`；最常见的原因是 `device.env` 中的 URL 仍是示例、没有填写任一凭据方式，或包目录不可写。

## 3. 配置 `data\config\device.env`

必填：

- `ASTRO_EXECUTOR_URL`：执行器网关基础地址，例如 `https://你的网关/_astronexus/executor`。不能保留 `cloud.example`。

凭据（三种来源任选一种；C1 runner 优先级为 state 文件 > 配对码 > 静态 token）：

1. **配对（推荐）**：填写 `ASTRO_PAIR_CODE`。配对成功后，状态会写入 `data\state\device.json`；随后请把 `ASTRO_PAIR_CODE` 这一行从 `device.env` 删除，避免长期保留一次性代码。
2. **已有状态文件**：如果 `data\state\device.json` 已存在且有效，不需要再填凭据变量。不要手工编辑该文件。
3. **兼容旧部署的静态 token**：同时填写 `ASTRO_TOKEN` 和 `ASTRO_AGENT_ID`。

其他可选键：

- `OPENCODE_API_KEY`：随包 worker profile 使用的模型 provider 凭据；不是设备 token。需要时填写。
- `ASTRO_RUNNER_VERSION`：hello.version，默认 `0.1.0`。
- `ASTRO_HEALTH_INTERVAL_MS`：独立设备 health 间隔（毫秒，最小 100，默认 30000）。
- `ASTRO_CWD`、`ASTRO_ROOTS`：默认都是包内 `data\work`。显式设置外部目录表示设备愿意在该目录工作；这不改变应用状态仍保存在包内这一事实。相对路径按包根解析。
- `ASTRO_CAPS`：hello 时声明的能力列表，逗号分隔；默认 `notify`。
- `DEVICE_MODEL_PATCH`：可选的 `dsh --patch` 文件。路径含空格也可以，因为启动器把 DSH CLI 入口和该路径以 JSON argv 数组传给 runner。

启动器强制管理的路径（**不要**在 `device.env` 中设置；设置了也会被覆盖）：

| 变量 | 强制值 |
| --- | --- |
| `DSH_HOME` | `data\dsh-home` |
| `ASTRO_STATE_FILE` | `data\state\device.json` |
| `ASTRO_LOG_FILE` | `data\logs\runner.log` |
| `ASTRO_DSH_COMMAND` | `node\node.exe` |
| `ASTRO_DSH_ARGS` | JSON 数组：`lib\bin.js`，可选 `--patch <path>` |
| `ASTRO_DSH_PROFILE` | `worker` |

因此配对、rotation、revoke 的状态文件以及 DSH 会话不会落到 `%LOCALAPPDATA%`；包可以整体移动（先停止，再复制整个目录）。`worker profile` 由包管理，每次启动会从 `app\` 刷新，请不要手工修改 `data\dsh-home\profiles\worker` 中的种子文件。

配置文件解析规则：`KEY=VALUE`，每行一个；空行和以 `#` 开头的注释忽略；不要把注释写在值的后面；路径使用绝对路径或相对于包根的相对路径（不展开 `%VARS%`）。

## 4. 启动、停止与后台行为

- `bin\AstroNexusDevice.exe` 是 Windows GUI 子系统的无窗口入口，使用系统自带的 Windows PowerShell 5.1 运行 `bin\start-portable.ps1`。它按自身目录定位包根，所以整个目录可以放在含空格或中文的路径下。
- 启动器在后台以隐藏方式启动 `node\node.exe app\runner.mjs`，并把输出重定向到 `data\logs\runner.stdout.log` / `runner.stderr.log`。runner 自己通过 `ASTRO_LOG_FILE` 写 `data\logs\runner.log` 并可按大小轮转。
- 默认行为是监督：runner 意外退出后等待 10 秒重启。停止由 `scripts\stop.ps1` 通过命名事件通知监督进程，再用 `taskkill /T /F` 清理 runner 进程树。
- 同一包目录只允许一个启动器实例。再次双击不会启动第二个 runner。
- `bin\AstroNexusDevice.exe --check` / `--run-once` / `--stop` 是无窗口参数入口；其中 `--check` 和 `--run-once` 主要用于无头验证。日常停止请用 `scripts\stop.ps1`，因为它会在当前控制台显示结果。
- `bin\start-portable.ps1 -Check` 可以直接在 PowerShell 中运行，检查布局/配置并显示输出；它不会启动 runner，也不会联系云端。如果还没有填好凭据，它会返回非零状态并列出缺失项。

## 5. 运行时能力（随包的当前 C1+C2 runner）

本包使用的是仓库当前的 C1+C2 device runner，不修改其源码。它包含：设备凭据 state 文件/配对/rotation/revoke；独立设备 health 上报；`ASTRO_DSH_ARGS` JSON 数组（旧空白形式仍兼容）；Windows `.cmd`/`.bat` 快速失败；`execFile` 的 `windowsHide`；Windows 下 `taskkill /T/F` 进程树清理；可选文件日志轮转。本包把状态、DSH_HOME、日志都固定到包内，并把 DSH 入口通过 JSON argv 传给随包 `node.exe`，不再依赖 8.3 短路径、`.cmd` 或宿主 `dsh`。

## 6. 诊断与可搬运性

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\diagnose.ps1
```

该脚本只读取布局、版本、配置状态和近期日志，不打印 token/配对码/provider key。它不会启动新进程树或修改系统设置。

- 搬移目录：先停止；然后复制整个 `AstroNexusDevicePortable\` 目录。配置、状态、DSH_HOME 和日志都在 `data\` 内。如果启用了登录启动，请在新位置重新运行 `scripts\enable-login-start.ps1`。
- 如果包被放在不可写目录（例如受保护的系统目录）：启动器无法写 `data\logs`，会以失败退出；此时错误会尽量记录到 `%TEMP%\AstroNexusDevicePortable-launcher-error.log`。请把整个目录移动到当前用户可写的目录后再启动。这不是安装或提权场景。

## 7. 产物校验

请以发行目录的 `SHA256SUMS` 为准。ZIP 的 SHA256 记录在 `SHA256SUMS` 中；包内 `manifest.json` 和 `README.md` 的 SHA256 同样在 `SHA256SUMS` 中。下载后先校验 ZIP，再解压。

## 8. 未在本地验证的事项（请在目标机检验）

- 本包尚未在目标 Windows/examplePc 真机上验证首次启动、无窗口后台常驻、登录启动快捷方式和真实云端任务。
- 本轮只做了 headless 构建、布局/配置检查、Node/DSH CLI 检查和静态脚本检查；没有在活动桌面执行启动器或任何 UI 自动化。启动器的无窗口实际表现由用户在目标机验证。
- 真实云端 + 真实模型 provider 的完整 DSH worker 任务 E2E 尚未在本轮打包中验证。
- 未做代码签名。Windows SmartScreen 可能对 exe 给出警告。设备 token 存在 `data\state\device.json` 中，请保护整个目录，不要分享给他人。
- ZIP 内的 Node/DSH 目录路径较深；如 Windows 自带解压器因长路径失败，请用 7-Zip 解压。启动器不需要管理员权限。

{{#BETA}}
- 本次本地 beta 构建时，官方 Windows 便携 GitHub Actions workflow 尚未实际运行；正式产物由该 workflow 生成。
{{/BETA}}

## 9. 单文件自解压 exe

本次构建先交付 ZIP + 启动 exe；单文件自解压 exe 是可选附加项，未包含在本包中。
