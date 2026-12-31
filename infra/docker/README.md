# infra/docker · 云端部署与运维

生产目标主机在私有内网；主机地址、路径与凭据只放私有环境，本文全部用占位符。

## 镜像与文件

- 正式镜像只来自 GitHub Actions → GHCR `ghcr.io/stellinora/astronexus-dsh:<cloud-v产品版本>`；推送 `cloud-v*` tag 时构建并推送，`workflow_dispatch` 只构建不推送；tag 不可变，不生成 `latest`。
- 本地构建镜像（如 `astronexus/dsh:*`）只用于开发、冒烟与隔离演练，不是部署物。
- `compose.prod.yml` 不含 `build:`，必须显式设置 `ASTRO_IMAGE`：

```dotenv
# infra/docker/.env（从 .env.example 复制）
ASTRO_IMAGE=ghcr.io/stellinora/astronexus-dsh:<已发布的不可变 tag>
```

有 GitHub Release 时优先使用发布包内的 `cloud-deploy-<版本>.sh` / `upgrade.sh`；`workflow_dispatch` 验证包带 `-verification` 后缀，部署脚本会拒绝。

| 文件 | 用途 |
|---|---|
| `compose.prod.yml` | 生产/运维 compose 模板：显式 GHCR 镜像、tailnet 绑定、命名卷、只读覆盖、日志轮转、健康检查 |
| `.env.example` | 非敏感运行配置样例（复制为 `.env`） |
| `dsh.env.example` | 云端模型 provider key 样例（复制为 `dsh.env`，`chmod 600`） |
| `cordis.patch.example.yml` | 部署级非凭据覆盖样例（复制为 `cordis.patch.yml`；设备路由由镜像入口托管的 overlay 管理） |
| `compose.yml`、`Caddyfile` | 本地构建/测试与可选反代配置，不是正式部署入口；`proxy` profile 不启用 |
| `backup.sh` | 停服后备份 `DSH_HOME` 卷（会话、记忆/设备库、会话运维审计）；卷被运行中容器占用时拒绝；排除配置与凭据 |
| `restore.sh` | 把存档恢复到空卷；拒绝非空卷及携带凭据/`.env`/`cordis.patch.yml` 的存档 |

`core/ops/` 是被 gitignore 的私有目录，不是当前部署入口；不要把真实 token 写进仓库。

## 凭据边界

| 层 | 持有 / 保存 | 约束 |
|---|---|---|
| owner | 云端 DSH 0.3 owner 登录（登录链接 / QR）后发长期 cookie；签名密钥在卷内 `.credentials.yaml` | 仅受控浏览器与 DSH 登录流程；不进仓库、脚本、日志、代理静态配置、设备环境 |
| DSH 启动令牌 | 云端进程启动时生成的一次性引导 | 仅首次受控引导/调试；不用于日常 URL、设备凭据或代理注入 |
| 设备身份 | 一次性配对码（仅存哈希）换设备 token；token 在 runner 状态文件（0600），云端设备库只存哈希 | 不进浏览器、worker env、任务载荷、日志、备份或 `cordis.patch.yml` |
| 模型 provider key | 云端 `dsh.env` 的 `OPENCODE_API_KEY`；设备各自本地配置 | 云端不下发；不进另一侧、设备库、日志、备份 |

- 启动日志由镜像入口 `log-supervisor.mjs` 脱敏为 `token=<redacted>`（覆盖所有继承 stdout/stderr 的 Node 与非 Node 子进程），`log-redactor.mjs` 预加载作为 Node 进程内纵深防御；完整 owner 引导链接只存在容器内 `/tmp/astronexus-owner-bootstrap-url`（0600，不进卷/备份），用 `docker exec <容器名> cat /tmp/astronexus-owner-bootstrap-url` 受控读取。仍不覆盖子进程绕过 stdout/stderr 直写文件/syslog/`/proc/1/fd/1`、历史日志以及非 UTF-8/加密编码，这些路径靠容器权限、卷访问控制与日志存储隔离。
- 设备配对默认 `kind=dsh`；配对码一次性、默认 10 分钟过期，兑换成功即轮换/撤销旧 token。`--kind device` 只保留给显式旧设备身份。
- 备份排除任意层级 `cordis.patch.yml`、卷根 `.env`/`.env.*`、`.credentials*`、`*.key`、`*.pem`；恢复后需从独立渠道放回部署配置与 provider key，owner 需重新登录。
- `DSH_BIND_ADDR` 的直接 HTTP 入口只监听可信网卡；公网/NPM 入口由 `DSH_PUBLIC_URL` 与 `DSH_TRUSTED_HOST` 提供，两条入口都经过 DSH Host 栅栏与 owner/设备鉴权。

## 部署

```bash
cd infra/docker
cp .env.example .env
cp dsh.env.example dsh.env && chmod 600 dsh.env
cp cordis.patch.example.yml cordis.patch.yml
# 编辑 .env：ASTRO_IMAGE、DSH_BIND_ADDR、卷名、路径等
# 编辑 dsh.env：只填云端自己的 OPENCODE_API_KEY
```

`cordis.patch.yml` 需容器内 uid 10001 可读（默认 0644）；`dsh.env` 保持 0600。workspace 是临时/缓存目录，不是凭据位置；DSH 凭据在数据卷，provider key 在 `dsh.env`。工作区目录由 `deploy.sh` / `upgrade.sh` 以固定镜像检查并修正属主。

```bash
docker pull "$ASTRO_IMAGE"
docker compose -f compose.prod.yml config --quiet
docker run --rm --entrypoint dsh "$ASTRO_IMAGE" \
  --profile astronexus-web --dump-config >/dev/null
docker run --rm --entrypoint dsh "$ASTRO_IMAGE" \
  --profile worker --dump-config >/dev/null
docker compose -f compose.prod.yml up -d
docker compose -f compose.prod.yml ps
curl -s -o /dev/null -w '%{http_code}\n' "http://${DSH_BIND_ADDR}:${DSH_PORT}/"   # 期望 401
```

首次 owner 登录使用 DSH 0.3 登录链接 / QR；之后由 owner cookie 承载日常访问。`compose.prod.yml` 只覆写 `command`、不覆写 `entrypoint`，日志固定 `json-file` 并按大小/份数轮转。

### 设备与委派路由

```bash
# 生成一次性配对码；code 只显示一次，重定向到私有文件
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs pair --label "<device-label>" --agent "<agent-id>" --json \
  > <private-path>/pairing-code.json

docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs list
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs rotate <agent-id>
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs revoke <agent-id> "reason"
```

把配对码作为设备的 `ASTRO_PAIR_CODE` 使用一次后删除；runner 将 `agentId`/token 写入 0600 状态文件。`rotate`/`revoke`/`list` 不打印 token。

**C8 委派路由**：每设备路由默认未配置、不会广告，需 owner 显式 `route <agent-id> --enable`（必要时 `--primary`）；配对成功不会自动启用。官方镜像非 worker 入口维护 `$DSH_HOME/device-routes.patch.yml` 并作为 `--patch` 传给 DSH；gateway/CLI 在显式启用、停用、吊销或主设备变化后原子更新该文件，DSH 热加载。新部署只需配对 + 启用路由，不需要手工改 `cordis.patch.yml`、运行 `render` 或重启容器。旧版手工 `render` 行（`tool-subagent-device` / `astronexus-device-provider-*`）保持优先，删除这些行并重启后由托管 overlay 接管。

```bash
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs route <agent-id> --enable
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs doctor
```

`doctor` 比较设备路由表与托管 overlay，列出未启用的活跃设备、缺失/过期/冲突，冲突或过期时非 0 退出；`deploy.sh`/`upgrade.sh` 启动后自动运行。`sync` 重写托管 overlay；`render` 只供旧手工/独立宿主使用。

owner 登录后，Web **Settings →「设备管理」** 提供设备列表、一次性配对、重命名、吊销/轮换（owner-only，非 owner 403；无新增 HTTP 端点或模型工具）。会话运维 API 为 owner-only 的 `/_astronexus/sessions/{list,export,audit,archive,unarchive,delete}`，设备 token 不能访问；`delete` 需要 `confirm === sessionId`，活跃会话返回 409 `SESSION_LIVE`，未知会话 404，删除经补丁 0003 的 Session Controller。

## 备份与恢复

备份只覆盖 `DSH_HOME` 卷（会话、`memory/memory.db`、`session_ops_audit`）；`WORKSPACE_DIR` 是独立 bind，另按工作区策略备份。

`memory.db` 由 SQLite backup API 生成快照，但 `sessions/` 是活动中的 DSH 原生文件，不能靠 tar 得到同一时点的恢复级快照。因此 `backup.sh` 检测到卷被运行中容器使用时拒绝执行，并提示先停服务；脚本**不会替你停止或重启任何容器**，备份期间云端不可用，恢复运行前自行 `start`。停服后源卷以只读方式挂载，备份时才有一致快照。

```bash
cd infra/docker
docker compose -f compose.prod.yml stop dsh
ASTRO_IMAGE="$ASTRO_IMAGE" DSH_HOME_VOLUME="<DSH_HOME 卷名>" \
  bash backup.sh <私有备份目录>
docker compose -f compose.prod.yml start dsh
```

存档默认 0600。恢复只接受空卷，非空卷及携带凭据/配置的存档会被拒绝，脚本不会删卷：

```bash
ASTRO_IMAGE="$ASTRO_IMAGE" DSH_HOME_VOLUME="<新的空卷名>" \
  bash restore.sh <私有备份目录>/dsh-home-<时间戳>.tar.gz
```

恢复后先检查 `config --quiet` 与 `--dump-config`，在新卷 `up -d`，确认健康、根路径 401、设备与会话，再把 `.env` 的 `DSH_HOME_VOLUME` 切到新卷并重启；旧卷先保留。备份含全部会话/记忆，异地保存前加密。

## 升级与回滚

优先用新版发布包内 `upgrade.sh --target <部署目录>`：停服 → 用新包 `backup.sh` 备份 → 替换受管文件 → 把 `ASTRO_IMAGE` 固定到新版本 `tag@digest` → 预检并启动；不覆盖 `.env`/`dsh.env`/`cordis.patch.yml`，不自动回滚。

手工升级：

1. 记录当前 `ASTRO_IMAGE`、卷名与镜像 digest。
2. 按上一节备份并确认可读。
3. 更新 `.env` 的 `ASTRO_IMAGE`，`docker pull`，通过 web/worker `--dump-config`。
4. `docker compose -f compose.prod.yml up -d`（卷保留）。
5. 检查健康、日志、根路径 401、owner 会话、设备在线与 `cli.mjs doctor`。

回滚：把 `ASTRO_IMAGE` 改回上一枚已记录 digest 的不可变 tag，`up -d`，数据卷不动。跨 DSH 大版本回滚需先验证 profile/数据库兼容与备份恢复。不要从可变 main 升级，不要使用本地漂移 tag。

## 排障

- 起不来：`docker compose -f compose.prod.yml ps` + `logs dsh`；确认 `ASTRO_IMAGE` 可拉取、`DSH_CONFIG_FILE` 存在、workspace 对 uid 10001 可写、端口未占用。
- 根路径连接拒绝：检查 `DSH_BIND_ADDR` 与健康状态；不要临时改为 `0.0.0.0`。
- 配对失败：检查配对码过期/已用/kind（默认 `dsh`）；轮换或吊销后旧 token 会被拒绝。
- 缺模型 key：云端检查 `dsh.env` 的 `OPENCODE_API_KEY`；设备检查本地 provider key。
- 日志与工单：只截取相关行，不输出 `Authorization`、`token`、`api_key` 等真实值；不打印 `dsh.env`、`device.env`、状态文件、配对码、owner 登录 URL。
