# 00 · 交接说明（给接手的 AI）

> 写于 2026-12-11，同日更新过一轮（见 §二）。写这份文档是因为前一个会话上下文太长。
> **先读这一份，再读 `docs/24`、`25`、`26`、`28`。**
> 本文只写「现在是什么状态」和「你必须知道的坑」，不重复设计理由。

---

## 一、30 秒速览

AstroNexus = 一个跑在服务器上的 DSH（DeepSeek Harness）实例，加若干自己写的插件。
云端只有对话与编排，代码/文件留在各台设备上，靠反向连接通信。

```
手机 / PC / 服务器  ──反向长轮询──→  云端容器（DSH + 我们的插件）
                                      │
                                      └─ NPM(nginx) → OIDC 登录 → DSH
```

- 代码：`github.com/Stellinora/AstroNexus-core`（代码）与 `AstroNexus`（文档），**两个仓库**
- 云端地址：`https://dsh.rosefinch.duckdns.org:10000/`
- 服务器：`polaris@100.91.44.79`（ssh key `~/.ssh/id_ed25519_tailscale`）

---

## 二、现在的状态（2026-12-11 更新，已全部完成并推送）

上一版这里写着两件「做了一半」的事，现在都收尾了：

### 1. gateway 重构**已提交**（`f5bcbff`）

设备连接层（队列 + 设备注册表 + 入站协议 + 租约回收）从 `orchestrate` 搬进独立包
`@astronexus/dsh-plugin-gateway`，提供 `astronexusGateway` 服务；`orchestrate` 改为注入它，
只负责「派不派、派给谁、要不要审批」。

两个顺带的设计点，别改坏：

- gateway 的 `webServer` 是**可选读取**：headless profile 没有它时队列与注册表照常服务
  别的插件，只是没有入站门。所以入站那一行从 `profile-web` 层移进了 bundle 层，headless
  也不会挂死一行等不到 `webServer` 的插件。
- 队列的**所有权**在 gateway。交接期间 `SqliteTaskStore.close()` 改成了幂等，因为可能有两处
  各关一次。

### 2. 修好的镜像**已部署**（`925f76183375`）

容器 `astronexus-cloud` 已用新镜像重建。启动日志现在只有一行 listening：

```
dsh web: listening on 172.18.0.19 over plain HTTP; restrict this port to a trusted proxy or network
```

没有 `did not activate`，`--dump-config` 里六行插件齐全（theme / memory / reflect /
gateway / orchestrate / workspace）。launch token 变了，`dsh-token-sync.timer` 已跟上
（容器 token 与 `19.conf` 里的 `?token=` 一致）。

### 3. `$DSH_HOME` 卷遮住 profile 的坑**已修**（`51c5468`）

卷是构建时从镜像拷过去的副本，所以镜像里改了 patch（增删插件行）在已有卷上不生效。
`docker-entrypoint.sh` 现在每次启动先把镜像烘焙的 `cordis.yml` / `cordis.patch.yml`
cp 回卷上的 profile，再补挂三个包；用户数据一概不碰。

### 4. 设备侧三个毛病**已修**（`3ce906a`，docs/28 P2/P3/P4）

- 能力回退没了：匹配不上就是 `failed`，不再「挑一个能干的」；
- 只跑 `hello` 授予的 `granted` 子集，没被授予 `shell` 的设备不会执行 shell 任务；
- `capacity` 固定为 1（原来领 N 个却串行跑，制造重复执行）；
- `pull` 失败改为退避重试，不再一抖就退出。

`runner.mjs` 是独立脚本，云端容器不加载它；**设备上跑的是各自那一份，要更新得去设备上换文件**。

### 5. 请求/响应层：云端那一半**已落地**（`91140f3`、`163f1f4`）

- `task` 表有了 `kind` / `payload_json`，老库**就地迁移**（`PRAGMA table_info` + 条件 ALTER）。
  线上卷的 `memory.db` 已在部署时迁移完成，唯一一条老任务读回来还是 `delegation`；
- `RequestBroker` 在 `packages/gateway/requests.js`，通过
  `ctx.astronexusGateway.request({agentId, op, root, args})` 使用；
  reason 分得开：`offline` / `denied` / `unsupported` / `device-error` / `timeout` / `cancelled`；
- 设备端收到 `kind:"request"` 时**明确回 `unsupported`**，不做任何文件系统访问——
  真正的实现等决策 A（设备侧 root 白名单从哪来）。

镜像已用这批代码重建并再次部署验证：启动日志干净、六行插件齐全、DB 迁移到位。

### 6. 插件之间的服务名**只有一个定义**（`7214293`）

Cordis 靠字符串连插件，名字写在两处（`ctx.provide("x")` / `inject: ["x"]`），
改名或删提供方时**不报错、只是不激活**。已经踩过一次：一个传输入口长期 inject
着搬走后的 `astronexus`，因为没挂载所以谁都没发现（那个入口后来按"只留一条通道"删掉了，
但这个教训仍然适用）。

现在：服务名与接口集中在 `packages/domain/executor/services.ts`（`GATEWAY_SERVICE`、
`MEMORY_SERVICE`、`GatewayService`、`MemoryService`、`readGatewayService()`、
`readMemoryService()`）。并加了装配自检
`services/dsh/tests/plugin-wiring.test.ts`：扫描源码里所有插件入口（**包括没挂载的**）
取 `inject`，断言都能被我们的 `ctx.provide` 或 DSH 内置服务满足。
验证方式：临时把某个插件的 inject 改回旧名字，测试确实报红。

### 7. 拆包收尾：gateway 独占入站与出站，三个插件独立成包（`27dbcca`）

- `executor/acp` 曾搬进 gateway 包（`@astronexus/dsh-plugin-gateway/acp`）；**2026-12-12 整条删除**
  （见第 10 条）；
- `memory` / `reflect` / `orchestrate` 各自独立成包，bundle 只剩界面品牌与设备端脚本；
- 测试也搬回家：`packages/<pkg>/tests/`。bundle/tests 只留跨插件的 `loop.test.js`
  与设备端 `device-runner.test.js`；
- 装配侧同步：patch 行换包名、Dockerfile COPY + symlink + `dsh plugin add`（两个
  profile）、entrypoint 补挂列表、根 package.json workspace 依赖。

已验证：镜像重建部署后启动日志干净、六行插件齐全、`--dump-config` 正常，
镜像内 `/opt/astronexus` 下各包独立。

### 8. hello 的版本字段：云端那一半已接（`0b3c774`）

契约里 `version?` 一直存在但两端没用。现在 gateway 把设备报的版本记进 registry
（**只增不减**：不报版本不等于没版本），`agent_list` 会带出来。
**设备端还没发**——按用户要求设备层先不动，等设备那批一起做。

### 9. 最小化互通模式已开启（2026-12-11 晚）

按用户要求「停用记忆和反思，构造最小化三端互通」，现在的线上状态：

- `~/.config/astronexus-cloud.yml` 里 `astronexus-memory` / `astronexus-reflect` 是
  `disabled: true`。恢复就把这两行改回 false，数据都在卷里；
- **配置行 schema 变了**：`agents` 与 `tokens` 现在都归 `astronexus-gateway` 行
  （重构后从 `orchestrate` / `astronexus-executor-gateway` 搬过来的）。旧写法不会报错，
  只会"一台设备都注册不上"——踩过一次，见 §七；
- 设备通道在 nginx 里**绕过 OIDC**（新增 `location /_astronexus/executor/`），
  设备用自带 bearer token 认证；判据见 `ops/npm/README.md`；
- 当前注册的设备只有 `wsl`（`kind: device`，只 `notify`），用于验通道。

**真机验证过的**（用镜像里的参考 runner 起了一个 `wsl` 设备）：

```
[runner] registered as wsl (mode=capability); granted=[notify] leaseTtlMs=240000
[runner] task seed-… (attempt 1) -> notify
队列：{"state":"done","outcome":{"kind":"done","summary":"notified: 互通自测：提醒我喝水"}}
请求任务：{"state":"failed","error":"unsupported: request op \"probe\"…"}
```

### 10. 出站 ACP 与常驻 ACP 宿主**已删除**（2026-12-12）

按用户"只留一种连接/模式"的要求收的：**端云只保留两条连接**——人→云端、设备→云端。
没有任何功能依赖"云端主动连进设备"，所以删掉：

| 删除 | 行数 |
|---|---|
| `packages/gateway/acp/` + `domain/executor/acp.ts` | 541 |
| runner 的 `ASTRO_MODE=acp` 分支（`ensureAcpHost` / `startAcpHost` / `runAcpTask`） | 约 200 |
| `services/dsh/profile-worker-acp/`（镜像里也移除了） | 89 |
| `ops/providers/opencode-go-acp.yml` | 24 |

保留 `ASTRO_MODE=capability|dsh` 两种执行体（这是 ADR 0007 决策 1，用户没让动），
任务仍是 delegation/request 两种。`ops/executor-install.sh` 的默认模式改成 `dsh`。
**对转录的影响**：远程转录不再有 ACP 帧来源，只能靠设备上报的 `event` 帧与 `report` 摘要。

### 11. 入站路由曾经静默没注册（`4c07028`）

联调时设备 hello 拿到 **405**。根因：上一轮把 `inject: ["webServer"]` 改成"可选读取"，
没有声明依赖时 gateway 可能比 web 服务器先激活，`apply` 里读到 `undefined`，路由永远
不注册；队列照常工作，所以日志一句话不说。现在用 `ctx.inject(["webServer"], …)`，
并加了一条专门复现这个模式的回归测试。

---

## 三、仓库与布局

```
core/
├── services/dsh/
│   ├── Dockerfile              # 云端镜像（DSH + 我们的包）
│   ├── docker-entrypoint.sh    # 启动时同步 profile 配置 + 补挂插件
│   ├── profile*/               # 4 个 profile 定义（patch 在这里）
│   ├── bundle/                 # @astronexus/dsh-bundle：只剩界面品牌 + 设备端脚本
│   │   └── src/executor/device-runner/   # 设备侧参考实现（不是插件）
│   └── tests/                  # 跨插件的 profile / 装配测试
├── packages/                   # 一个功能一个包，各自有 tests/
│   ├── domain/                 # @astronexus/dsh-domain（共享纯逻辑，不是插件）
│   ├── gateway/                # 入站协议 + 队列 + 注册表 + 请求等待方 + ./acp 出站
│   ├── memory/                 # 12 工具 + 2 提示词 + 3 钩子
│   ├── reflect/                # 反思 Worker
│   ├── orchestrate/            # 4 个 agent_* 工具 + 花名册 + 审批门
│   ├── workspace/              # 信任根：6 工具 + 2 命令
│   └── protocol/ schema/       # 空占位，别管
├── ops/                        # 部署脚本：cloud-up.sh、oidc/、npm/、dev/
docs/                           # 文档仓库（ADR、设计、交接）
```

pnpm workspace 已启用：`packages/*`，互相用 `workspace:*` 引用。
`tsconfig.json` 里有 `paths` 映射（`@astronexus/dsh-domain/*`）。

---

## 四、插件清单（现状）

| 包/入口 | 功能 | 状态 |
|---|---|---|
| `@astronexus/dsh-bundle` `.` / `./client` | 界面品牌（只有 CSS；宿主入口是空函数） | 云端在跑，**已归档不拆** |
| `@astronexus/dsh-plugin-memory` | 记忆：12 个工具 + 2 段提示词 + 3 个钩子 | 云端在跑 |
| `@astronexus/dsh-plugin-reflect` | 反思：定时/回合结束调 LLM，episode → 知识 + 经验 | 云端在跑 |
| `@astronexus/dsh-plugin-orchestrate` | 编排：4 个工具 + 花名册 + 审批门 | 云端在跑 |
| `@astronexus/dsh-plugin-gateway` | 入站（队列 + 注册表 + 协议 + 租约）+ 请求等待方 | 云端在跑 |
| `@astronexus/dsh-plugin-communicator` | 两个工具：`device_probe` / `device_list`（问设备目录还在吗） | 云端在跑 |
| `@astronexus/dsh-plugin-workspace` | 工作区信任根：哪些目录可访问 + 只读服务 `astronexusWorkspaces` | 云端在跑 |
| `@astronexus/dsh-domain` | 共享纯逻辑（不是插件） | 已提交 |

**依赖方向**：一切依赖 gateway；gateway 不依赖任何插件。服务名只在
`packages/domain/executor/services.ts` 定义一次（`GATEWAY_SERVICE` / `MEMORY_SERVICE`），
装配自检 `services/dsh/tests/plugin-wiring.test.ts` 会抓「inject 了没人提供的服务」。

`services/dsh/bundle/src/executor/device-runner/` 是设备侧参考实现，不是插件。
**和界面品牌一起归档冻结**，见 `services/dsh/bundle/README.md` 与
[docs/24 的「已归档」一节](24-插件拆分.md)。

---

## 五、运行中的部署

### 云端容器

```
镜像 astronexus/dsh:dev
网络 nginx-proxy-manager_default（不发布端口）
卷   astronexus-home → /home/dsh/.dsh
挂载 /home/polaris/.config/astronexus-cloud.yml → /home/dsh/.dsh/cordis.patch.yml:ro
环境 OPENCODE_API_KEY / DSH_PUBLIC_URL / DSH_TRUSTED_HOST=dsh.rosefinch.duckdns.org
```

### 反向代理（NPM）

- 容器 `nginx-proxy-manager-app-1`，站点配置 `/data/nginx/proxy_host/19.conf`
- 端口 10000 是 **stream 代理**（`/data/nginx/stream/10000.conf` → `127.0.0.1:443`），
  用来绕过运营商封端口；所有 OIDC 回调都在 `:10000`
- 证书：通配 `*.rosefinch.duckdns.org`（不用新建）

**19.conf 里三条不能改坏的约定**（细节见 `core/ops/npm/README.md`）：

1. `location = /` 不 `include proxy.conf`，头全部显式写 —— 否则 `Host` 丢端口，
   DSH 的会话 cookie 名字是按 `host:port` 派生的，**表现为围栏通过但所有 `/api` 401**
2. `auth_request` 指向 `/oauth2/auth403`（把未登录的 401 转成 403），
   这样 `error_page 401` 才只捕获上游的 401，用于补 token
3. `return 302 $scheme://$http_host/?token=...` —— 必须绝对地址且带端口，
   相对地址会被补成 443，cookie 端口对不上就死循环

token 会随容器重建变化，`~/.bin/dsh-token-sync.sh` + systemd user timer 每 5 分钟跟随。

### 网络现实（会让命令莫名失败）

- 从国内直连，`duckdns.org` 的 SNI 被重置。**必须走 tailnet**：
  `curl --resolve dsh.rosefinch.duckdns.org:10000:100.91.44.79 …`
  Docker 里用 `--add-host dsh.rosefinch.duckdns.org:100.91.44.79`
- tailnet 是 DERP 中继（RTT 约 470ms），别写对延迟敏感的测试
- 服务器同时是**业务机**：27 个业务容器，**只许跑我们的 cloud 容器，不许装系统包**

---

## 六、三个核心设计（读代码前先看这个）

### 1. 工作区三元模型（`docs/adr/0008`、`docs/25`）

- **工作区 ≠ 仓库 ≠ 目录**：一个工作区可以横跨多个仓库
- 云端目录是**信任根**，只存「这个工作区能访问哪些目录」，自己不是可访问目录
- 清单 `<storeRoot>/<workspaceId>/workspace.json`（**JSON，不是 ADR 写的 .yml**，有意偏离）
- 多设备目录：`{device, path, name, role, mode}`；multi-primary 合法
- 选目录确定性：`mode` 过滤 → `name` → `device` → 声明顺序，多候选要标 `ambiguous`

### 2. 记忆三层（`docs/18`、`docs/19`）

```
episode（原始对话）→ reflect（调 LLM）→ memory_event（知识）+ experience_event（经验）
```

- 只追加 + `supersedes_id` 版本链；查询只读 head
- 检索：FTS5 **trigram** 分词 + bm25（中文能搜；不用向量是刻意的）
- 注入：启动快照（order 1200，800 token 预算，访问分 90 天半衰期）
  + 情境经验（order 1210）
- 生命周期：active/decayed/archived/soft_deleted，`maintenance()` 归档与衰减

### 3. 端云通信（`docs/26` 设计、`docs/28` 体检、`docs/27` 实施方案）

- 已存在：`hello / pull（长轮询 15s）/ heartbeat / report / event / log`，lease + 回收
- 缺：**请求/响应层**（probe / list / read），让「目录还在吗」能问出来
- 设备端 `device-runner/runner.mjs`（536 行，独立脚本，不是插件）
  三种模式：`capability` / `dsh` / `acp`

---

## 七、踩过的坑（每条都花过时间）

| 坑 | 真相 |
|---|---|
| 插件 `import` DSH 自己的包 | 独立包在镜像里从自己路径向上找 `node_modules`，**找不到** `@deepseek-ai/*`，启动直接 `failed to import`。**插件必须零 DSH 依赖**（JSON Schema 直写工具、自己校验配置） |
| `$DSH_HOME` 是卷 | 卷会遮住镜像里构建期写好的 profile：新插件不出现、旧 patch 改动不生效。entrypoint 现在每次启动同步 profile 配置 + 补挂包 |
| `dsh plugin add` 后仍不生效 | 卷里的 profile 要重新 `add`；`remove_bundle` 会留空 symlink |
| 目录选择器空白 | `dsh-host-directory-picker-browse` 写死从 `os.homedir()` 起步，容器的 home 是空的。镜像里放了 `/home/dsh/workspaces -> /workspace` 软链 |
| 页面首屏很慢 | 插件清单 URL 有几千字符，要 **30–45 秒**；只等 15 秒会看到 “Loading plugins…” 而误判故障 |
| `/api` 全 401 但页面能开 | `Host` 丢端口 → cookie 名对不上。见 §五 的 nginx 三条 |
| `workspace/list` 404 | 那是**我自己的探测**，浏览器根本不会调；别据此推断 UI 坏 |
| 目录必须已存在 | `WorkspaceRegistry.create()` 要 realpath，目录不在就 `ENOENT` |
| 脚本编辑把代码复制一遍 | 用 `s[:start] + s[end:]` 时 start/end 算错会**静默复制块**。改完必须 `node --check` + 跑测试 + 看启动日志 |
| Playwright 下载卡 40% | 用国内镜像 `PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright` |
| 插件搬家后配置行 schema 也搬了 | `agents`/`tokens` 从 `orchestrate`/`executor-gateway` 行搬到 `gateway` 行。旧写法**不报错**，只是设备全注册不上：`tokens` 为空 → hello 全 401；`agents` 为空 → accepted:false。改插件归属时，配置文件也算重构面 |
| "可选依赖"不能用 apply 时读一次 | 没有声明 `inject` 时，服务可能还没就绪。结果不是报错，而是路由/监听永远不注册（设备 hello 405）。用 `ctx.inject(["x"], cb)` 表达可选依赖 |
| 设备通道 405 / 403 / 302 要分清 | 405=DSH 没这条路由（插件没注册）；403/302=nginx 的 OIDC 围栏（设备通道 location 没加）；401=应用层拒绝 token（正常） |

---

## 八、未完成的工作（按优先级）

1. **请求/响应层的设备端**（`docs/27`）：云端三件套已经齐了——存储
   （`kind`/`payload_json`）、等待方（`astronexusGateway.request()`）、工具面
   （`device_probe` / `device_list`）。**只剩设备端 `probe`/`list` 处理器**，
   卡决策 A：设备上的 root 白名单从哪来。决策 B 已按 B1 落地（服务注入）。
   
   设备端现在对任何 `kind:"request"` 都回 `unsupported`，也就是零文件访问；
   云端会把这条原样透出成 `{ok:false, reason:"unsupported"}`。
2. **设备端安全**（`docs/28`）：P2/P3/P4 已修（§二.4）。剩下的 P1（`shell` 本地白名单，
   卡决策 A）、P5（信封加 `cwd`）、P6（结果幂等）、P7（结果结构化）与上面同一批改动。
3. ~~`theme` 独立成包~~、~~`profile` 收成一个包~~、~~设备参考脚本打包~~：
   **已归档，不做**（2026-12-11 用户决定）。理由与边界见 `docs/24` 与
   `services/dsh/bundle/README.md`。**不要再从这里开始拆。**
4. **设备端发 `version`**（云端已能收，`agent_list` 已能显示），以及设备上换
   `runner.mjs`——都归「设备层」那批，用户明确说先做云端。
5. **工作区 ↔ DSH 会话适配**（用户明确说「之后再说」，别擅自做）
6. **oidc 插件**：用户说「挂着」。**注意：按原设计做不出来**——工具层拿不到 HTTP
   请求头，DSH 是单 owner 模型。可行形态只有「注册 `/astronexus/whoami` 路由读网关注入的头」

---

## 九、常用命令

```bash
# 全量检查（typecheck + 依赖规则 + 172 测试 + workspace 脚本测试）
cd core && pnpm run check

# 构建镜像（在服务器上）
tar czf /tmp/ctx.tgz services/dsh packages/domain packages/gateway packages/workspace vendor patches
scp -i ~/.ssh/id_ed25519_tailscale /tmp/ctx.tgz polaris@100.91.44.79:/tmp/
ssh -i ~/.ssh/id_ed25519_tailscale polaris@100.91.44.79 '
  rm -rf /tmp/ab && mkdir -p /tmp/ab && tar xzf /tmp/ctx.tgz -C /tmp/ab &&
  cd /tmp/ab && docker build -f services/dsh/Dockerfile -t astronexus/dsh:dev .'

# 重建云端容器：照抄现有容器的配置，别凭记忆写（端口、卷、网络错一样就起不来）
docker inspect astronexus-cloud --format '{{json .Config.Env}}'
docker inspect astronexus-cloud --format '{{json .Mounts}}'

# 看启动是否干净（应该是空的）
docker logs astronexus-cloud 2>&1 | grep -iE 'did not activate|failed|error'

# 组合里有哪些我们的行（应该是六行）
docker exec astronexus-cloud sh -c 'DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config' \
  | grep -E '^- id: astronexus'

# token 跟上了吗（两处必须一致）
docker logs astronexus-cloud 2>&1 | grep -o 'token=[A-Za-z0-9_-]*' | tail -1
docker exec nginx-proxy-manager-app-1 grep -o 'token=[A-Za-z0-9_-]*' /data/nginx/proxy_host/19.conf | sort -u
# 没跟上就手动触发：systemctl --user start dsh-token-sync.service（在服务器上）
```

---

## 十、工作方式（用户明确要求过，违反会被批评）

1. **自己验证，不要让用户去点**。要复现 UI 就自己开浏览器（`core/ops/dev/` 有工具）。
2. **Windows 上用最低权限**：不杀用户的进程、不改用户配置、只用自己启动的实例。
   WSL 里是完整权限，Windows 里等于访客。
3. **不要擅自改业务服务器**：那台机器上有 27 个业务容器。
4. **文档是指导不是法律**：偏离要在文档里写清楚（例：定义文件用 JSON 而非 `.yml`）。
5. **commit message 和文档只写实现了且验证过的**；没验证的写「未验证」。
6. **推送前脱敏**：两个仓库都是公开的，不能出现内网 IP、token、真实域名以外的敏感信息
   （域名本身可保留）。
7. **不要为了让测试过而改测试的语义**；改实现或加接缝，并在提交信息里说明。
8. 用户偏好中文回复；技术术语保留英文。

---

## 十一、一句话总结当前状态

> 云端跑在**最小化互通模式**（5 行插件：theme/gateway/orchestrate/communicator/workspace；
> 记忆与反思已停用），云↔设备这条链已用真 runner 跑通（delegation 执行回传 + request 回
> unsupported），nginx 给设备通道开了 OIDC 旁路。**连接只有两条**：人→云、设备→云；
> 出站 ACP 与常驻 ACP 宿主已于 2026-12-12 删除。拆包基本完成
> （六个插件各自成包，bundle 只剩界面品牌与设备端脚本；gateway 独占入站与出站），
> 设备侧三个「自己给自己加活儿」的毛病已修，请求/响应的云端等待方与存储已能跑通。
> **下一步只差两个决策**：设备侧 root 白名单从哪来（A）、communicator 怎么拿工作区清单（B）。
> 定下来就能一次做完「云问 → 设备答 → 工具返回」。
