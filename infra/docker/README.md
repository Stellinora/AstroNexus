# infra/docker · 云端部署与运维基线（B6/B7；含 B3 会话运维入口与 C1 设备管理 UI）

> 更新：2026-12-20（0.1.0 准备）。适用仓库基线 DSH `0.3.0-rc.4` / Node 24.22.3。生产目标主机是
> 内网主机（Tailscale 地址与主机路径等工作机信息只放在私有环境，本文全部用占位符）。
> **当前状态（2026-12-20）**：0.1.0 正式版发布元数据与 DSH `0.3.0-rc.4` 已合并到 `main`，但**未打 `cloud-v0.1.0` tag、未创建 0.1.0 Release、未部署 0.1.0**。已发布最新为 `0.1.0-beta.1`；官方 beta.1 镜像已推 GHCR，并已在一台私有主机部署（Tailnet 入口保留）；公网 `dsh` 入口已通过现有 SSO 切到该官方实例（旧生产容器/旧卷保留）。公网入口的 NPM dsh host 为手工维护，修改前应确认不会覆盖自定义 auth 配置；旧 DSH 0.2 启动 token 注入和 `dsh-token-sync.timer` 已移除/停用。正式 GHCR 0.1.0 镜像、真实主机 0.1.0 部署/升级/回滚和真实环境验收仍未完成，见 [release/0.1.0-acceptance.md](../../release/0.1.0-acceptance.md)。
>
> 合并后检查：Node 24.22.3 下仓库根 `pnpm run check` = **487 tests: 485 pass / 0 fail / 2 skipped**；两个 opt-in 集成、rc.4 profile dump、client 宿主冒烟、本地 rc.4 镜像构建与容器 401 冒烟已复跑。下方 2026-12-19 历史状态块保留。
> **2026-12-19 10:45 post-push（Windows workflow 移除前，保留历史）**：已推送 `84017e7`→`8b4e522`（当时 HEAD=origin/main=`8b4e522`；推送时工作树干净；docs 同步随后与 workflow 删除一同提交）；当前默认 **373 tests / 371 pass / 0 fail / 2 skipped**。Actions 结果见 docs/00、docs/35：core tests 成功，cloud image dispatch 成功但 build-only、未推 GHCR，Windows portable 首次 dispatch 失败后由 `8b4e522` 修复重跑成功（产物仅 unsigned Actions artifact，无 GitHub Release）。仍无 `v*` tag、正式 GHCR 镜像与 Windows 正式 Release；GitHub 侧 `windows-release`/tag/main 保护与 cloud-image 策略未确认配置。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复），无 cutover。 **2026-12-19 10:55**：Windows portable workflow 已按用户决定撤销；当前 active workflows 仅 core tests 与 cloud image；Windows/client 暂停；本次 docs 与 workflow 删除一同提交推送。

## 一、镜像来源（先看清再部署）

| 来源 | 用途 | 现状（2026-12-18） |
|---|---|---|
| GitHub Actions → GHCR `ghcr.io/stellinora/astronexus-dsh:<cloud-v产品版本>` | **唯一正式镜像来源**；`.github/workflows/cloud-image.yml` 只在推送 `cloud-v*` tag 时构建并推送（`workflow_dispatch` 只构建不推），tag 为不可变的产品版本标签、不生成 `latest`，Release 包再固定到 `tag@digest` | **尚无正式产物**。还没推过 `cloud-v*` tag，因此不能声称已有正式镜像 |
| 本地构建镜像（如 `astronexus/dsh:0.3.0-rc.4`、`astronexus/dsh:beta-local-*`） | 开发、CI/本机冒烟、隔离演练 | 存在，但都是 beta/测试镜像，**不是正式部署物** |

`compose.prod.yml` 不写 `build:`，只接受 `ASTRO_IMAGE` 显式指定的镜像：

```dotenv
# infra/docker/.env（从 .env.example 复制）
ASTRO_IMAGE=ghcr.io/stellinora/astronexus-dsh:<已发布的不可变 tag>
```

在首个 `cloud-v*` tag 正式产物出现前，本地演练只能**显式**把 `ASTRO_IMAGE` 指向本地 beta 镜像，
并在记录里标明“演练、非正式”。不要用 `latest`，不要把本地 tag 当发布号。

## 二、目录与文件

| 文件 | 用途 |
|---|---|
| `compose.prod.yml` | 面向长期主机的生产/运维 compose 模板：GHCR 镜像、tailnet 绑定、命名卷、只读覆盖、日志轮转、健康检查 |
| `.env.example` | 非敏感运行配置样例（复制为 `.env`，替换占位符） |
| `dsh.env.example` | 云端模型 provider key 样例（复制为 `dsh.env`，`chmod 600`；不要提交） |
| `cordis.patch.example.yml` | 部署级覆盖样例（复制为 `cordis.patch.yml`；只放非凭据配置；设备路由默认由镜像内入口维护的托管 overlay 管理，见第四节 C8） |
| `compose.yml`、`Caddyfile` | 本地构建/测试 compose 与可选的 Caddy 反代配置；不是本文件的正式部署入口。`proxy` profile 当前不启用（B4/B5 暂缓） |
| `backup.sh` | 停服后备份 `DSH_HOME` 卷（会话、记忆/设备库与 B3 `session_ops_audit`）；活动容器占用卷时拒绝执行；排除配置与凭据 |
| `restore.sh` | 把上述存档恢复到**空**卷；拒绝非空卷、携带凭据/`.env`/`cordis.patch.yml` 的存档 |

版本化发行物由顶层 `release/` 生成（见 [release/README.md](../../release/README.md)）：`cloud-v*`
tag 的 GitHub Release 提供 `astronexus-cloud-<版本>.tar.gz`（含本目录的 compose/env 示例、备份/
恢复、`deploy.sh`/`upgrade.sh`、部署说明、版本清单与校验和）以及 `cloud-deploy-<版本>.sh`
首次部署下载脚本；升级用新部署包内的 `upgrade.sh`，不再单独发布 `cloud-upgrade-*.sh` 资产。
脚本固定到该 Release 的产品版本与 GHCR 镜像 `tag@digest`；`workflow_dispatch` 的验证包带
`-verification` 后缀，部署脚本会拒绝它。

`core/ops/` 是被 `.gitignore` 忽略的私有目录，里面仍有 0.2 时期的 `cloud-up.sh`、
`executor-install.sh`、OIDC/NPM 例子和 demo；它们不是当前部署入口。需要的环境与配置
请在私有环境维护，不要把真实 token 写进仓库。

## 三、凭据矩阵（B6）

三份凭据互不兼职，另外 DSH 启动令牌只做初始引导：

| 层 | 谁持有 | 来源 / 保存 | 允许出现的地方 | 禁止出现的地方 |
|---|---|---|---|---|
| 人（owner） | 云端 DSH | `0.3` owner 登录（登录链接 / QR 配对）；登录后由 DSH 发长期 cookie；cookie 签名密钥在卷内 `.credentials.yaml` | 受控浏览器/Web 客户端、DSH 自己的登录流程 | 仓库、脚本、nginx/caddy 配置里的定时注入、异步任务/日志、设备环境、日常 URL |
| DSH 启动令牌 | 云端 DSH 进程 | 启动时生成的一次性引导；只用于首次受控引导/调试 | 首次引导时本机/owner 查看 | 日常登录、长期 URL、设备凭据、代理配置里的静态 token、提交到仓库或发到工单 |
| 设备身份 | 设备 runner 与云端设备库 | C1 配对码（一次性、仅存哈希）换设备 token；设备 token 存在 runner 状态文件（0600），云端设备库只存 token 哈希 | 设备 runner → 云端的 `/_astronexus/executor/*` Bearer 请求；owner/CLI 设备列表只显示计数与状态 | 浏览器、worker env、任务载荷、runner 日志、云/设备备份、`cordis.patch.yml`（新部署不要再写静态 token） |
| 模型 provider key | 云端与设备**各自**配置 | 云端从 `dsh.env` 读 `OPENCODE_API_KEY`；设备从自己的 `device.env`/本地 profile 读同一 provider 的 key；都只引用环境变量名（`apiKeyEnv`） | 对应进程环境 | 另一侧机器、设备库存/状态库、任务报告、日志、备份文件 |

细则：

- **启动令牌不打印进我们的脚本输出。** 本仓库的 `backup.sh`/`restore.sh`、compose 模板与
  README 都不读取或回显 DSH 启动日志里的 token。DSH 0.3 启动时会打印带一次性 `?token=`
  的 owner 登录引导链接；容器 entrypoint 经 `log-redactor.mjs` 预加载，把日志里的 token
  值脱敏为 `token=<redacted>`，完整引导行只保存在容器内 0600 文件
  `/tmp/astronexus-owner-bootstrap-url`（不进入卷/备份），由受控主机上的 owner 用
  `docker exec <容器名> cat /tmp/astronexus-owner-bootstrap-url` 读取。日志仍按敏感数据
  对待，不要转贴到聊天/工单。首次 owner 登录完成后不要再把 `?token=` 当日常入口，也不要
  配置反向代理定时抓取/注入它。
- **B6 日志脱敏范围。** `log-redactor.mjs` 只处理 Node/JS 进程（DSH 及其 Node 子进程）写入
  stdout/stderr 的行：URL `token`/`access_token`/`api_key`/`secret`（含 `#` 片段）、JSON
  `token`/`accessToken`/`api_key`/`secret`/`password` 等字符串键值、`Authorization: Bearer`
  （任意 `Bearer <值>`）、`token=`/`api_key=`/`secret=`/`password=` 等键值对，以及常见密钥
  前缀（`sk-`、`ghp_`、`github_pat_`、`xox[baprs]-`、`AIza`）；值统一替换为 `<redacted>`，
  含凭据的原始行只写入容器内 0600 捕获文件。它**不覆盖**非 Node 子进程（shell/curl/任意
  二进制）直接写 fd、文件或 syslog，也不覆盖绕过 stdout/stderr 的直写、历史已落盘日志或
  自定义编码/加密值；这些路径必须靠容器权限、卷访问控制与日志存储隔离约束。
  `compose.prod.yml` 只覆写 `command`、不覆写 `entrypoint`，日志驱动固定为 `json-file` 并
  按大小/份数轮转，因此镜像 entrypoint 的预加载脱敏器始终生效。
- **直接验收入口**：compose 额外把 `DSH_BIND_ADDR` 作为可信 Host，因此可以在受控网络内
  直接访问 `http://<DSH_BIND_ADDR>:<DSH_PORT>/` 验收业务容器，不需要 HTTPS/反代；它仍是
  明文 HTTP，必须只监听在可信网卡并限制访问。公网/NPM 入口继续由 `DSH_PUBLIC_URL` 与
  `DSH_TRUSTED_HOST` 提供；两条入口都会经过 DSH 自己的 Host 栅栏和 owner/设备鉴权。
- **旧 OIDC / sync 旁路**：`/_astronexus/sync/*` 已随旧会话同步删除；OIDC 不接入当前
  日常登录。历史 OIDC 部署里为设备通道绕过登录、定时把启动 token 写进 nginx 的做法已经
  退役，不是本模板的一部分。`core/ops/oidc/`、`core/ops/npm/dsh-token-sync.sh` 等私有
  残留若还留着，只作旧版本回滚参考，不要挂到 cron/当前配置上。
- **设备配对码默认 `kind=dsh`**（C1，和当前 runner 只公告 `dsh` 一致）。`--kind device`
  只为显式保留的旧设备身份存在；任意省略 `kind` 的入口（CLI、owner API、配对 store）都以
  store 写下的 `dsh` 为准，显式 `device` 的旧记录在重新配对时保持原 kind。配对码只显示
  一次、一次性使用、默认 10 分钟过期（`pairingCodeTtlMs` 可调）；兑换成功即设备 token
  自动轮换/撤销旧 token。
- **模型 key 不下发**：设备侧 agent 使用设备本地 provider key（见
  `plugin-client/device/linux/README.md`、Windows 便携 README 与 docs/23 §模型路由）；
  云端 `dsh.env` 只是云端容器的凭据。`DEEPSEEK_API_KEY` 是旧脚本/旧 DeepSeek 路由的
  名称，当前默认 `opencode-go` 路由使用 `OPENCODE_API_KEY`，不要在云端或设备脚本里混填。
- **备份不含凭据**：`backup.sh` 排除任意层级的 `cordis.patch.yml`、DSH_HOME 根目录的
  `.env` 与 `.env.*`、`.credentials*`、`*.key`、`*.pem`。根 `cordis.patch.yml` 通过只读 bind
  挂载，本来就不在卷里；DSH 自己也可能把 API key/proxy 配置写进 `$DSH_HOME/.env`，所以根
  `.env*` 一律不打包（只匹配卷根，不影响 profile 子目录里的普通配置，也不影响宿主 compose
  的 `.env`/`dsh.env` 或仓库示例——那些不在 DSH_HOME 卷里）。设备库在 `memory/memory.db`，
  其中只有设备 token/配对码的哈希，没有原始值。恢复后需要从独立渠道放回部署配置与 provider key。

## 四、从零部署（演练/正式共用，正式镜像未产出前只能在隔离环境演练）

有 GitHub Release 时，优先使用该版本的 `cloud-deploy-<版本>.sh` 从 Release 下载部署包并
执行（见 [release/README.md](../../release/README.md)）；它的固定镜像、预检与配置骨架行为与
包内 `deploy.sh` 等价。以下命令在部署主机的仓库 `infra/docker/` 目录执行，适用于从源码/隔离
演练；生产目标主机的工作路径用私有值替换。不要把占位符或真实值写进仓库。

1. **准备三个私有文件**（都已被 `.gitignore` 排除）：

   ```bash
   cp .env.example .env
   cp dsh.env.example dsh.env && chmod 600 dsh.env
   cp cordis.patch.example.yml cordis.patch.yml
   # 之后要在本 shell 里用 $ASTRO_IMAGE 等变量时：set -a; . ./.env; set +a
   # 编辑 .env：填 ASTRO_IMAGE、DSH_BIND_ADDR（生产填 tailnet 地址）、卷名、路径等。
   # 编辑 dsh.env：只填云端自己的 OPENCODE_API_KEY；不要填设备 token。
   ```

   `cordis.patch.yml` 会被只读挂进容器，需对容器内 uid 10001 可读（默认 0644 即可）；
   `dsh.env` 只在宿主机上被 compose 读取，保持 0600、仅运行 compose 的账号可读。工作区
   目录会在部署/升级时自动创建和检查：`deploy.sh` / `upgrade.sh` 用固定镜像以 uid 10001
   做写探测，根目录不可写时通过一次性 root 容器把该目录本身交给 `10001:10001`（不递归
   修改已有内容；rootless Docker 无法 chown 时会失败并给出人工处理提示）。**workspace 是
   临时/缓存目录，不是凭据位置**；DSH 凭据在独立数据卷，provider key 在 `dsh.env`，不要
   把它们放进 workspace。如果复用已有目录且其中旧文件也需要设备写入，请在宿主机按需
   `chown -R 10001:10001 <WORKSPACE_DIR>`。

2. **确认正式镜像**：首个 `cloud-v*` tag 发布前没有正式镜像。发布后把 `ASTRO_IMAGE` 指向该
   不可变 `tag@digest`（以对应 Release 的 `release.json` / `release.env` 为准），
   `docker pull "$ASTRO_IMAGE"`；本地 beta 演练必须显式使用本地镜像并在记录中标注。

3. **启动前检查**（不启动、不调模型）：

   ```bash
   docker compose -f compose.prod.yml config --quiet                 # 只做校验；不要贴出完整 config 输出
   docker run --rm --entrypoint dsh "$ASTRO_IMAGE" \
     --profile astronexus-web --dump-config >/dev/null               # exit 0，stderr 无 not found
   docker run --rm --entrypoint dsh "$ASTRO_IMAGE" \
     --profile worker --dump-config >/dev/null
   ```

   `--dump-config` 只检查组合，不启动服务；输出不包含 provider key 的值。`compose config`
   的完整输出可能带出环境值，调试时用 `--quiet` 或只看自己确认的片段，不要粘贴到工单。

4. **启动并检查健康/日志**：

   ```bash
   docker compose -f compose.prod.yml up -d
   docker compose -f compose.prod.yml ps
   docker compose -f compose.prod.yml logs --tail=100 dsh
   curl -s -o /dev/null -w '%{http_code}\n' "http://${DSH_BIND_ADDR}:${DSH_PORT}/"   # 期望 401（owner 登录门）
   ```

   compose 自带 HTTP 健康检查（容器内访问自己的监听地址，根路径返回 <500 即健康）；
   `ps` 里应为 `healthy`。`curl` 会跟随私有 `.env` 里的绑定地址：默认回环时用
   `127.0.0.1`，生产绑 tailnet 地址时用该地址。启动时的 owner 登录引导 token 已从日志
   脱敏，完整引导链接只保存在容器内 `/tmp/astronexus-owner-bootstrap-url`（0600）；日志
   仍按敏感信息处理，不要复制到聊天/工单；日志已按 `DSH_LOG_MAX_SIZE`/`DSH_LOG_MAX_FILE`
   做 json-file 轮转。

5. **首次 owner 登录**：用 0.3 的登录链接 / QR 配对完成首次引导，之后由浏览器里的 owner
   cookie 承载日常访问。启动令牌只用于这一受控引导/调试，不进入日常 URL，也不写进任何
   代理注入配置；完整引导链接从容器内 `/tmp/astronexus-owner-bootstrap-url` 读取（日志里
   已脱敏），日常登录不需要重读它。

6. **（C1/C8）设备配对与委派路由**（`kind` 默认 `dsh`）：

   ```bash
   # 在云端生成一次性配对码。原始 code 只显示一次；重定向到私有文件/安全终端，别 cat 到日志。
   docker compose -f compose.prod.yml exec -T dsh \
     node /opt/astronexus/gateway/cli.mjs pair --label "<device-label>" --agent "<agent-id>" --json \
     > <private-path>/pairing-code.json
   ```

   把 `code` 作为设备的 `ASTRO_PAIR_CODE`（Linux systemd 用 `/etc/astronexus/device.env`，
   root-only 0600；Windows 便携用私有 `config/device.env`），设备启动一次后从设备配置里
   删除该行——runner 会把 `agentId`/token 写入 0600 状态文件，之后优先使用状态文件。
   新配对默认 `kind=dsh`；不要为了让 runner 通过而手改成 `device`。其他设备管理：

   ```bash
   docker compose -f compose.prod.yml exec -T dsh \
     node /opt/astronexus/gateway/cli.mjs list
   docker compose -f compose.prod.yml exec -T dsh \
     node /opt/astronexus/gateway/cli.mjs rotate <agent-id>     # 下次认证下发新 token
   docker compose -f compose.prod.yml exec -T dsh \
     node /opt/astronexus/gateway/cli.mjs revoke <agent-id> "reason"
   ```

   `rotate`/`revoke`/`list` 不打印 token；`pair` 的 code 显示一次，保存到私有文件后即可从
   输出中丢弃。

   **C8 委派路由（官方镜像默认托管）**：每设备路由仍默认未配置、不会广告，需 owner 显式
   `route <agent-id> --enable`（必要时 `--primary`）——这一步是授权，不会因配对成功自动发生。
   新官方镜像的非 worker 入口会为每个 profile 维护
   `/home/dsh/.dsh/device-routes.patch.yml`（`$DSH_HOME/device-routes.patch.yml`）：启动时
   按设备路由表生成，并作为 `--patch` overlay 传给 DSH；运行中的 gateway/CLI 在显式启用、
   停用、吊销或调整主设备后原子更新该文件，DSH 的 overlay watcher 会热加载。因此新部署只需
   配对 + `route ... --enable`，不需要手工改 `cordis.patch.yml`、运行 `render` 或重启容器。
   overlay 只含 provider/tool 行，不含 token、hash 或配对码；默认未配置的授权语义不变。
   如果宿主机 `cordis.patch.yml` 仍含旧版手工 `render` 行（`tool-subagent-device` /
   `astronexus-device-provider-*`），入口会保持旧 overlay、不生成第二份（避免重复 provider/
   tool 行），`doctor` 会提示迁移；迁移时删除这些路由行（保留其他非凭据配置，无其他配置可写
   `[]`）并重启，之后由托管 overlay 接管。升级前运行的旧镜像没有托管机制，仍按旧办法
   `route --enable`、`render` 写入 `cordis.patch.yml` 并重载。

   部署后/运维自检（不读取或输出 token、配对码）：

   ```bash
   docker compose -f compose.prod.yml exec -T dsh \
     node /opt/astronexus/gateway/cli.mjs doctor
   ```

   `doctor` 比较设备路由表与即将挂载的 overlay，列出模型可见的 device 工具、已配对但仍为
   `unconfigured` 的活跃设备（需要 owner 显式启用）、缺失/过期/与旧手工 overlay 冲突的配置；
   出现冲突或过期时以非 0 退出。`deploy.sh`/`upgrade.sh` 在启动后会自动运行一次。需要显式
   重写托管 overlay 时用 `sync`；`render` 只输出 provider/tool 行，保留给旧手工/独立宿主用法。

   C2/C6/C7 不增加云端端口或环境变量：设备侧 runner 只出站访问
   `https://<cloud>/_astronexus/executor`（health、hello/pull、enroll 等同一前缀）；C6 的
   `offlineWaitMs` 默认 300000，C7 走 DSH 原生 subagent 完成任务、worker 会话保持在设备
   分支。设备凭据与 provider key 的放置见 docs/23 与 `plugin-client/device/*/README.md`。

**（C1 UI）设备管理 Web 入口（已实现；已随 `84017e7` 提交并推送）**：owner 登录后，Web **Settings →「设备管理」** 复用现有
`/_astronexus/devices`（auth required + handler owner 校验）读取/操作设备：安全摘要、一次性配对码
（默认省略 `kind`、store 默认 `dsh`）、重命名、吊销/轮换二次确认；无新增 HTTP 端点或模型工具，
不展示 token 明文/hash/provider key。已知限制：导航项对能进入该 Web 会话的人静态可见，数据与写
操作服务端强制 owner，非 owner 403；若要隐藏导航项需上游 host 角色信号。**隔离本地 staging +
Windows 专用 headless Chrome 经 CDP 真实 Web 验收已通过**（证据 `/tmp/astro-c1-ui-browser/20261218-232851/`；
当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）；正式 GHCR 镜像未产出）。

**（B3）会话运维 API（owner-only；当前内网 beta 仍为旧镜像，未包含）**：owner 登录后可用
`GET` `/_astronexus/sessions/{list,export,audit}` 与 `POST` `/_astronexus/sessions/{archive,unarchive,delete}`；
不注册模型工具，设备 bearer token 不能访问。`list` 只读清点 DSH 原生会话；`export` 输出
`astronexus-session-export-v1` JSON + SHA-256（live 会话先经 DSH 自己的 flush）；`archive`/`unarchive`
走 DSH 原生 `workspaceRegistry`，活跃会话按原生规则拒绝；`delete` 当前 fail-closed 409
`SESSION_DELETE_UNSUPPORTED`（DSH 0.3 无删除 API，不绕过）；`audit` 读 `memory.db` 中
append-only `session_ops_audit`。数据保留默认保留全部、不自动清理；归档/审计留存期限、
生产旧会话表清理、真实删除、是否加独立 CLI 仍待决定。当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复）；H2 真实 owner HTTP list/export 已验证（list 标题正确、export 200 `astronexus-session-export-v1` 21 events；未重建镜像、未做真实 archive/unarchive/delete 冒烟，delete 仍 409 fail-closed），真实卷 export/archive、真实 Web 归档未做；正式 GHCR 镜像未产出。要启用 B3 需重建包含新包的镜像并在维护窗口验证。

## 五、备份与恢复

备份只针对 `DSH_HOME` 命名卷（会话、`memory/memory.db` 中的记忆/任务/设备库哈希，以及
B3 的 append-only 会话运维审计表 `session_ops_audit`）；`WORKSPACE_DIR` 是独立 bind，如有需要另按工作区数据备份策略处理。

**一致性要求（M2）**：`memory.db` 由 SQLite backup API 生成自身快照，但 `sessions/` 是活动中的
DSH 原生文件，不能靠 tar 得到同一时点的恢复级快照。因此 `backup.sh` 默认要求该卷**没有被任何
运行中的容器使用**：它用 `docker ps --filter volume=<volume>` 检测，一旦发现就拒绝执行，并
提示先停掉使用该卷的服务（例如 `docker compose -f compose.prod.yml stop dsh`）。脚本**不会
替你停止或重启任何容器**，备份期间云端不可用；恢复运行前请自行 `start`。停服后源卷以
**只读**方式挂载进临时容器，`sessions/`、profiles 与 `memory.db` 没有活动 writer，才是按本文
承诺恢复的一致快照。直接写卷挂载点的宿主机进程不在检测范围内，需操作者自行避免。

**WAL 安全**：停服卷里的 `memory.db` 常处于 SQLite WAL 模式。源卷只读挂载时，即使只读打开
数据库，SQLite 也需要可写的 `-shm`/`-wal` 目录，否则会以 `unable to open database file`
（errcode 14）失败。`backup.sh` 因此在临时容器内把 `memory.db` 连同 `-wal`/`-shm`/`-journal`
复制到可写临时目录，再用 SQLite backup API 生成单文件一致快照并做 `integrity_check`；源卷
始终保持只读、不被修改。`restore.sh` 也在可写临时副本上校验恢复出的库，不会在目标卷留下
root 属主的 `-wal`/`-shm` 文件（否则容器内 uid 10001 随后打开库会失败）。

存档默认 0600；它不备份任意层级的 `cordis.patch.yml`、DSH_HOME 根的 `.env`/`.env.*`、
`.credentials*`、`*.key`、`*.pem`。profile 级 `cordis.patch.yml` 是用户/Web UI 层，不在备份里；
入口脚本只在缺失时播种空用户层，不会覆盖或恢复用户 provider。恢复后需通过 Web UI 重新配置，
或从独立的配置备份放回。根 `.env.*` 规则只匹配卷根，因此根目录下若有人放 `.env.example`
也会被跳过（示例非运行文件，不影响恢复；正常部署卷根没有它），而 profile 子目录里的 `.env`、
`notes.env`、`dsh.env` 等普通文件名以及 `profiles/*/cordis.yml` 都不受影响。

```bash
cd infra/docker
# 1) 先停云端服务（用实际 compose 项目名/服务名；不要把旧生产栈当成本项目）
docker compose -f compose.prod.yml stop dsh
# 2) 备份（此时卷上没有活动 writer）
ASTRO_IMAGE="$ASTRO_IMAGE" DSH_HOME_VOLUME="<DSH_HOME 卷名>" \
  bash backup.sh <私有备份目录>
# 3) 确认备份文件可读后，再启动
docker compose -f compose.prod.yml start dsh
```

恢复前把目标容器停下（或使用另一个空卷），`restore.sh` 只接受空卷：

```bash
ASTRO_IMAGE="$ASTRO_IMAGE" DSH_HOME_VOLUME="<新的空卷名>" \
  bash restore.sh <私有备份目录>/dsh-home-<时间戳>.tar.gz
```

恢复只在目标卷为空时执行；已存在且非空的卷会被拒绝，脚本不会删卷。存档成员若包含根
`.env`/`.env.*`、任意层级 `cordis.patch.yml`、`.credentials*`、`*.key` 或 `*.pem`，`restore.sh`
也会拒绝，而不是把旧凭据悄悄带回来。验收顺序：

1. 把部署配置 `cordis.patch.yml`、`dsh.env` 和 owner/模型凭据从独立渠道放回；
2. `docker compose -f compose.prod.yml config --quiet` 与 `--dump-config` 检查；
3. 在**新卷**上 `up -d`，检查健康、根路径 401、`cli.mjs list` 设备存在；
4. 通过 owner 登录确认会话可见后，再显式把 `.env` 的 `DSH_HOME_VOLUME` 切到新卷并重启，
   旧卷先保留不删。

`.credentials.yaml`、DSH_HOME 的 `.env*` 与 `cordis.patch.yml` 都不在备份里；恢复后 owner
cookie 的旧签名密钥不会回来，用户需要重新登录一次，provider key/proxy 环境、部署覆盖与
profile 用户层的 provider/默认模型配置要从独立渠道放回或重新配置；这是有意的凭据边界。备份含全部会话/记忆，异地保存前请加密，并只放到与生产
同级的访问控制渠道。

## 六、升级与回滚

有 GitHub Release 时，优先下载并解压**新版本**的部署包，运行包内
`upgrade.sh --target <部署目录>`（见 [release/README.md](../../release/README.md)）：它先停服，
用**新包内**的 `backup.sh`（配合目标当前的旧镜像 `ASTRO_IMAGE`）做一致性备份，再替换包管理的
文件、把 `.env` 的 `ASTRO_IMAGE` 重新固定到新版本 `tag@digest`、预检并启动；不会覆盖
`.env`/`dsh.env`/`cordis.patch.yml`，也不会自动回滚。升级前备份不执行目标目录里可能仍带旧
WAL 只读打开问题的 `backup.sh`；停服前还会先确认本包受管文件齐全，缺文件时拒绝且不改动目标。
下面的手工步骤适用于
源码部署或没有发布包时的演练，两种路径都不要从可变 main 直接升级。

升级（镜像更新）：

1. 记录当前 `.env` 的 `ASTRO_IMAGE`、卷名，以及 `docker inspect` 的镜像 digest；
2. 先备份（上一节）并确认备份可读取；把新镜像引用写进 `.env`；
3. `docker pull "$ASTRO_IMAGE"`，运行 `--dump-config`（web/worker）通过后再切换；
4. `docker compose -f compose.prod.yml up -d` 只重建容器，卷保留；entrypoint 会把镜像里
   烘焙的 profile 配置同步回卷（用户会话/凭据/记忆库不动）；
5. 检查健康、日志、根路径 401、owner 会话与设备在线/能力。

回滚：

1. 把 `.env` 的 `ASTRO_IMAGE` 改回上一枚**已记录 digest 的不可变 tag**（不要用本地漂移 tag）；
2. `docker compose -f compose.prod.yml up -d`；数据卷保持不动；
3. 如果回滚跨过 DSH 大版本（例如 0.3 → 0.2），先确认 profile/数据库兼容与 docs/15 的回滚
   约束，不能只在 compose 里改 tag；旧卷的 profile 同步由 entrypoint 覆盖，回滚前仍需按
   `--dump-config` 和备份恢复演练验证。旧生产容器仍为 `0.2.1-rc.2`；公网 `dsh` 已切到官方 beta.1（旧容器/旧卷保留），但 0.1.0 生产 cutover 尚未进行，因此
   生产 rollback 还没有真实演练记录。

## 七、排障与验证

- **起不来**：`docker compose -f compose.prod.yml ps` + `logs dsh`；确认 `ASTRO_IMAGE` 是
  存在且可拉取的不可变 tag、`DSH_CONFIG_FILE` 存在、工作区对 uid 10001 可写、端口未被
  占用。不要改动本机旧 3080 栈来腾端口。
- **根路径不是 401 而是连接拒绝**：检查 `DSH_BIND_ADDR` 是否绑在可达地址、容器健康是否
  healthy；不要改成 `0.0.0.0` 临时绕过。
- **配对失败**：检查配对码是否过期/已用/kind 不匹配（默认 `dsh`）；旧静态 token 只作兼容
  导入，不能替代当前 C1 配对。轮换后设备若仍用旧 token 会被拒绝；必要时查看 runner 本地
  状态文件和 systemd 日志。
- **模型报缺 key**：云端检查 `dsh.env` 的 `OPENCODE_API_KEY` 是否进入容器；设备侧检查
  设备本地 provider key；两边的 key 不互通，云端不会下发 key。
- **日志/工单检查**：不要打印 `dsh.env`、`device.env`、状态文件、配对码、owner 登录 URL
  （entrypoint 会把日志里的启动 token 脱敏，但容器内 0600 文件仍需受控读取）；使用
  `docker compose ... logs` 时只截取与问题相关的行。任何输出都不得包含
  `Authorization`、`token`、`api_key` 等真实值。

本仓库不包含真实机器地址、私钥、token 或生产部署记录。部署/升级/回滚/恢复在真实
内网主机上的执行与验收仍需由有权限的人在维护窗口完成；在此之前，B6/B7 的真实环境
验收保持未完成，隔离演练结论见 docs/35 的 B6/B7 条目。公网 `dsh` 已切到官方 beta.1，旧生产容器/旧卷保留；0.1.0 正式版部署/升级/回滚仍未验收。
