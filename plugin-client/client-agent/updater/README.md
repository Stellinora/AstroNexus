# AstroNexus client-agent updater helper

独立于 DSH 宿主进程的 Linux headless updater。它通过本地私有请求目录接收
client-agent 的 handoff，自行验证签名 manifest、下载并校验官方 tarball、停止本地
DSH profile、备份 profile、用固定 argv 安装、再启动并上报。**helper 不读取 device
token**；请求文件里只有 job 级 `reportToken`。

## 适用范围

- **Linux headless + systemd user**：支持自动更新（`x-astronexus-updater-auto`）。
- **DSH Desktop**：仅手动更新。helper 不处理 Desktop，client-agent 会公告 manual +
  `x-astronexus-updater-desktop`；禁止调用 `dsh plugin --profile desktop`。
- **Windows**：本 MVP 仅 scaffold/manual。helper 的 systemd 适配器在非 Linux 上
  不可用，config 校验会拒绝；请手动更新。

## 安装与 bootstrap（Linux headless）

helper 需要独立安装并常驻；它不能由 DSH 宿主内的插件自己替换/重启。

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
4. 固定发布公钥。`keys/client-release-keys.json` 是本地信任根，当前故意为空
   （fail closed）。发布负责人必须把官方 Ed25519 公钥（base64 的 32 字节 raw key）
   写入本地副本，并通过 `trustedKeysFile` 指向它。**不要**从云端下载信任根。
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
4. 验证通过后才 `stop` 本地 host（systemd user 或固定 argv 的本地 command 适配器），
   备份 profile 的 `package.json` 与 lockfile 到 `stateDir/backups/`，然后执行固定
   argv：
   ```
   <dshBin> plugin --profile <localProfile> add <persistentTarball>
   ```
   全程 `shell: false`；拒绝 `.cmd`/`.bat`/`.ps1`；拒绝 `--profile desktop`。
5. 安装/启动失败时恢复备份的 profile、重装旧 tarball、重启旧 host，并上报
   `rolled_back`。成功只上报 `restart_pending`；最终成功由新版本设备 hello 在云端
   对账，helper 不发送 `succeeded`。
6. 上报只用 `reportToken`（`Authorization: Bearer <reportToken>`）；device token
   不在 helper 配置、请求、日志、结果或命令行中。

## 本地文件

- `requests/<jobId>.json`：client-agent 写入的私有请求（0600，目录 0700）。
- `results/<jobId>.json`：helper 写入的终态结果（`failed` / `rolled_back` /
  `restart_pending`），供 client-agent 在 drain 时判断是否可恢复 pull。
- `health.json`：给 client-agent 的能力/DSH 版本公告。
- `data/releases/<version>/*.tgz`：持久 tarball；安装后不要删除/移动。
- `state/backups/<jobId>-<timestamp>/`：profile 元数据备份（不含凭据/会话）。

## 测试

```bash
node --test plugin-client/client-agent/tests/updater-helper-*.test.js
```

测试使用临时 Ed25519 密钥、假 DSH/重启命令和假 fetch；不需要真实 GitHub、systemd
或云端。
