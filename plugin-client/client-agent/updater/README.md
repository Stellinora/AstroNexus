# AstroNexus client-agent updater helper

独立于 DSH 宿主进程的 Linux headless updater。它通过本地私有请求目录接收
client-agent 的 handoff，自行验证签名 manifest、下载并校验官方 tarball、停止本地
DSH profile、备份 profile、用固定 argv 安装、再启动并上报。**helper 不读取 device
token**；请求文件里只有 job 级 `reportToken`。

Linux headless 有两种本地运行方式：

- `systemd-user` / `command` 常驻 helper：由 systemd user 或本地 supervisor 启动，写
  `health.json`，健康时 client-agent 公告 auto。
- `detached` 按需 helper：不依赖 systemd，不需要常驻 helper，也不需要开机/崩溃自启。
  client-agent 在本地 config 可用且 helper `check` 成功时，收到更新 job 后 detached
  spawn `astronexus-updater once`；helper 用 `host.pid` 停旧宿主、安装、用本地固定
  `startArgv` detached 启动新宿主，上报 `restart_pending` 后退出；新宿主自己写新的
  `host.pid`。

## 适用范围

- **Linux headless**：支持 systemd user 常驻 helper（auto），或 `detached` 按需
  helper（无 systemd；client-agent 在 handoff 时按需 spawn `once`）。
- **DSH Desktop**：仅手动更新。helper 不处理 Desktop，client-agent 会公告 manual +
  `x-astronexus-updater-desktop`；禁止调用 `dsh plugin --profile desktop`。
- **Windows**：本 MVP 仅 scaffold/manual。helper 的 systemd 适配器在非 Linux 上
  不可用，config 校验会拒绝；请手动更新。
- **开机/崩溃自启**：本方案不提供。`detached` 模式只在宿主运行时响应更新 job；
  宿主未运行或被杀死后不会自动拉起。若 helper 停旧宿主后新宿主启动失败且回滚也
  无法启动，宿主会保持停止，需要手动启动。

## 安装与 bootstrap（Linux headless）

helper 是独立进程，不能由 DSH 宿主内的插件自己替换/重启。两种运行方式任选其一。

### 方式 A：systemd user 常驻 helper

1. 准备本地 DSH headless profile（例如 `headless`）和它的 systemd user unit。
   可参考 `service/astronexus-dsh-headless.service.in`，按本机路径修改后启用。
2. 把 `updater/` 复制到持久目录，例如
   `~/.local/share/astronexus-updater/`。它只依赖 Node `>=24` 内置模块，不需要 npm
   安装或联网拉依赖。
3. 创建 `~/.config/astronexus-updater/config.json`（参考 `config.example.json`）。
   所有路径都是本地值：`requestDir`、`resultDir`、`dataDir`、`stateDir`、`dshHome`、
   `profile`、`dshBin`、`restart`、`trustedKeysFile`。云端/请求文件不能提供这些值。
   `requestDir` 默认应与 client-agent 的
   `${DSH_HOME:-~/.dsh}/astronexus-updater/requests` 对齐。
4. 固定发布公钥。`keys/client-release-keys.json` 是仓库固定信任根；部署 helper 时把同一份公钥复制到本地持久目录，并通过 `trustedKeysFile` 指向它。**不要**从云端下载信任根。私钥只放 release environment secret，不进 helper/仓库。
   格式与云端 catalog 验证器共用：
   ```json
   {
     "schemaVersion": 1,
     "keys": [
       {
         "keyId": "client-release-1",
         "algorithm": "ed25519",
         "publicKey": "<base64 raw 32-byte Ed25519 public key>"
       }
     ]
   }
   ```
5. 检查配置与 DSH 版本：
   ```bash
   node ~/.local/share/astronexus-updater/bin/astronexus-updater.mjs check \
     --config ~/.config/astronexus-updater/config.json
   ```
6. 渲染并启用 helper 的 systemd user service：
   ```bash
   node ~/.local/share/astronexus-updater/bin/astronexus-updater.mjs install-service \
     --config ~/.config/astronexus-updater/config.json
   systemctl --user daemon-reload
   systemctl --user enable --now astronexus-updater.service
   ```
   `install-service` 只写 unit 文件，不调用 `systemctl`。
7. helper 启动后会写 `${requestDir 的父目录}/health.json`。client-agent 只有在该文件
   新鲜、模式为 auto 且带可靠 DSH 版本时才公告 auto；否则回退 manual。没有 helper、
   helper 不健康、DSH 版本无法确定、非 Linux 或 Desktop 都 fail closed 到 manual。

### 方式 B：detached 按需 helper（无 systemd）

不需要 systemd unit、常驻进程或开机/崩溃自启。默认 helper 入口是 client-agent 包内的
`updater/bin/astronexus-updater.mjs`；默认 config 是
`~/.config/astronexus-updater/config.json`。可用 `ASTRONEXUS_UPDATER_HELPER` /
`ASTRONEXUS_UPDATER_CONFIG` 覆盖为绝对路径。

1. 准备本地 DSH headless profile 和 DSH CLI（`dshBin`）。`restart.startArgv` 必须是
   本机启动新宿主的固定 argv，例如：
   ```json
   ["/usr/local/bin/dsh", "--profile", "headless"]
   ```
   新宿主继承 client-agent/helper 的环境（包括 `DSH_HOME`）；`config.dshHome` 应与该
   环境一致。
2. 创建 config。detached 示例（其余字段与方式 A 相同；`hostPidFile` 可选，默认
   `<requestDir>/../host.pid`）：
   ```json
   {
     "schemaVersion": 1,
     "requestDir": "/home/example/.dsh/astronexus-updater/requests",
     "resultDir": "/home/example/.dsh/astronexus-updater/results",
     "dataDir": "/home/example/.dsh/astronexus-updater/data",
     "stateDir": "/home/example/.dsh/astronexus-updater/state",
     "dshHome": "/home/example/.dsh",
     "profile": "headless",
     "dshBin": "/usr/local/bin/dsh",
     "restart": {
       "adapter": "detached",
       "startArgv": ["/usr/local/bin/dsh", "--profile", "headless"]
     },
     "trustedKeysFile": "/home/example/.config/astronexus-updater/client-release-keys.json",
     "allowInsecureHttp": false
   }
   ```
   `requestDir` 必须与 client-agent 的
   `${DSH_HOME:-~/.dsh}/astronexus-updater/requests` 对齐；不对齐时 client-agent 保持
   manual，不会 spawn helper。`startArgv`、路径和公钥只来自本地 config，云端不能提供。
3. 使用同一份本地固定公钥文件（`trustedKeysFile`），不要从云端下载信任根。
4. 检查配置与 DSH 版本。若使用包内默认 helper：
   ```bash
   node <client-agent 包目录>/updater/bin/astronexus-updater.mjs check \
     --config ~/.config/astronexus-updater/config.json
   ```
5. client-agent 启动时读取本地 config、运行 helper `check`，确认 `restartAdapter ===
   "detached"`、`dshVersion` 非空且 `pinnedKeyCount > 0` 后，写 `host.pid`（0600），
   并在能力公告中视为 auto（`reason: detached-helper`）。helper 写的 `health.json`
   仍是 manual / `detached-on-demand`；detached 不依赖 health 新鲜度。已有 systemd /
   command helper 的新鲜 health auto 仍优先，此时不会 spawn detached helper。
6. 收到更新 job 后，client-agent 写请求文件并 detached spawn
   `astronexus-updater once --config <config>`。helper 用 `host.pid` SIGTERM 停旧宿主
   （超时后 SIGKILL），校验/下载/安装，再用固定的 `startArgv` detached 启动新宿主，
   上报 `restart_pending` 后退出；新宿主启动时自己写新的 `host.pid`。
7. 同一 `requestDir` / `host.pid` 只能对应一个宿主；多个宿主共享 updater dir 会互相
   覆盖 `host.pid`，不要这样部署。创建或修改 config 后需要重启宿主，client-agent
   才会重新执行 `check`。没有开机/崩溃自启；宿主未运行时不会处理更新。

## 首次进入自升级

当前运行的 0.2.0 没有新的 updater bridge，不能自己完成第一次升级。首次进入自升级必须：

- 手动安装一次包含该 bridge 的 client-agent；或
- 由已经存在的 systemd/command helper 完成那一次升级。

完成第一次升级后，后续更新可由 detached 或常驻 helper 处理。本方案不提供 supervisor、
开机自启或崩溃自启。

## 流程与安全边界

1. 只接受 `requests/` 下的私有普通文件（目录/文件不能对 group/other 开放，不能是
   symlink）。请求含 `jobId`、`targetVersion`、`reportToken`、`cloudBaseUrl` 等；含
   `profile`、`dshHome`、`dshBin`、`restart`、`command`、`argv`、任意 URL 的请求会被
   拒绝。
2. 只用固定官方源：`Stellinora/AstroNexus`、`client-v<version>`、
   `astronexus-client-<version>.manifest.json`、`.sig`、`.tgz`。签名先于解析、按
   **exact manifest bytes** 验证；只接受 pinned key 中匹配的 keyId。stable channel、
   无 prerelease、无 downgrade、满足 `minimumClientVersion` 与 `dsh.compatibility`。
3. tarball 下载到 `dataDir/releases/<version>/` 的持久目录，临时文件校验 SHA-256 +
   大小后才原子 rename。
4. 验证通过后才 `stop` 本地 host（systemd user、固定 argv 的 command，或按
   `host.pid` 的 detached 适配器），备份 profile 的 `package.json` 与 lockfile 到
   `stateDir/backups/`，然后执行固定 argv：
   ```
   <dshBin> plugin --profile <localProfile> add <persistentTarball>
   ```
   全程 `shell: false`；拒绝 `.cmd`/`.bat`/`.ps1`；拒绝 `--profile desktop`。
5. 安装/启动失败时恢复备份的 profile、重装旧 tarball、重启旧 host，并上报
   `rolled_back`。成功只上报 `restart_pending`；最终成功由新版本设备 hello 在云端
   对账，helper 不发送 `succeeded`。
6. 上报只用 `reportToken`（`Authorization: Bearer <reportToken>`）；device token
   不在 helper 配置、请求、日志、结果或命令行中。
7. 云端不能提供 `startArgv`、`hostPidFile`、`dshBin`、`profile`、公钥或任何路径；
   这些只来自本地 config。所有 spawn 都是固定 argv、`shell: false`。detached 模式
   还会校验 `host.pid` 是私有普通文件、PID 不是 helper 自己。

## 本地文件

- `requests/<jobId>.json`：client-agent 写入的私有请求（0600，目录 0700）。
- `results/<jobId>.json`：helper 写入的终态结果（`failed` / `rolled_back` /
  `restart_pending`），供 client-agent 在 drain 时判断是否可恢复 pull。
- `health.json`：给 client-agent 的能力/DSH 版本公告。systemd/command helper 健康时为
  auto；detached helper 为 manual / `detached-on-demand`。
- `host.pid`：detached 模式下 client-agent 启动时写入当前宿主 PID（0600，默认
  `<requestDir>/../host.pid`）；helper 用它停旧宿主。新宿主启动后重写。
- `data/releases/<version>/*.tgz`：持久 tarball；安装后不要删除/移动。
- `state/backups/<jobId>-<timestamp>/`：profile 元数据备份（不含凭据/会话）。

## 测试

```bash
node --test plugin-client/client-agent/tests/updater-*.test.js
```

测试使用临时 Ed25519 密钥、假 DSH/重启命令和假 fetch；不需要真实 GitHub、systemd
或云端。
