# 00 · 交接说明（给接手的 AI）

> 写于 2026-12-11。写这份文档是因为前一个会话上下文太长。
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

## 二、现在就有的未完成状态（最重要，先处理）

### 1. gateway 重构**没有提交**

`core` 仓库有一堆未提交改动（15 个文件 + 新目录 `packages/gateway/`）：
把设备连接层（队列 + 设备注册表 + 入站协议）从 `orchestrate` 搬进独立的
`@astronexus/dsh-plugin-gateway`，`orchestrate` 改为注入它。

**`pnpm run check` 全绿（151 测试通过，0 依赖违规），但没 commit。**

### 2. 修好的镜像**已构建，没部署**

运行中的容器（`astronexus-cloud`，Up 10 分钟）跑的是**有 bug 的镜像**：启动日志有

```
dsh: warning: 1 entry did not activate
astronexus-orchestrate: Error: prompt context "astronexus-agents" is already registered
```

原因：之前一次脚本编辑（`s[:start] + s[end:]`）把 orchestrate 的注册块**复制了一份**。
已修（删掉 18 行重复），`/tmp/ctx9.tgz` 已构建成 `astronexus/dsh:dev`（ID `925f76183375`），
**但容器还没用新镜像重启**。

**接手第一件事**：

```bash
# 用新镜像重启（命令见 §九），确认启动日志只剩 listening 一行、没有 did not activate
# 然后提交 gateway 重构
```

---

## 三、仓库与布局

```
core/
├── services/dsh/
│   ├── Dockerfile              # 云端镜像（DSH + 我们的包）
│   ├── docker-entrypoint.sh    # 启动时同步 profile 配置 + 补挂插件
│   ├── profile/ profile-web/   # profile 定义（patch 在这里）
│   ├── bundle/                 # @astronexus/dsh-bundle：多个插件入口挤在一个包
│   │   └── src/{memory,reflect,orchestrate,executor}
│   └── tests/
├── packages/
│   ├── domain/                 # @astronexus/dsh-domain（共享纯逻辑，已提交）
│   ├── gateway/                # @astronexus/dsh-plugin-gateway（未提交）
│   ├── workspace/              # @astronexus/dsh-plugin-workspace（已提交，已进镜像）
│   ├── protocol/ schema/       # 空占位，别管
├── ops/                        # 部署脚本：cloud-up.sh、oidc/、npm/、dev/
docs/                           # 文档仓库（ADR、设计、交接）
```

pnpm workspace 已启用：`packages/*`，互相用 `workspace:*` 引用。
`tsconfig.json` 里有 `paths` 映射（`@astronexus/dsh-domain/*`）。

---

## 四、插件清单（现状）

| 包/入口 | 功能 | 状态 |
|---|---|---|
| `@astronexus/dsh-bundle` `.` | 界面品牌（只有 CSS；宿主入口是空函数） | 云端在跑 |
| `…/memory` | 记忆：12 个工具 + 2 段提示词注入 + 3 个事件钩子 | 云端在跑 |
| `…/reflect` | 反思：定时/回合结束调 LLM，episode → 知识 + 经验 | 云端在跑 |
| `…/orchestrate` | 编排：4 个工具 + 花名册 + 审批门 | 云端在跑（当前镜像有 bug） |
| `…/executor/gateway` | 入站协议 | **已删除**，搬到 `packages/gateway`（未提交） |
| `…/executor/acp` | 出站 ssh+ACP | 代码在，**未挂载**（只走反向） |
| `@astronexus/dsh-plugin-gateway` | 队列 + 设备注册表 + 入站协议 | 新包，未提交 |
| `@astronexus/dsh-plugin-workspace` | 工作区信任根：哪些目录可访问 | 云端在跑 |
| `@astronexus/dsh-domain` | 共享纯逻辑（不是插件） | 已提交 |

**依赖方向（目标）**：一切依赖 gateway；gateway 不依赖任何插件。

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

---

## 八、未完成的工作（按优先级）

1. **部署修好的镜像 + 提交 gateway 重构**（见 §二）
2. **请求/响应层**（`docs/27`）：`probe`/`list` 两种 op + 云端等待方 `communicator`
   插件 + 设备端处理器。需要先定两个决策（设备白名单从哪来、communicator 怎么拿清单）
3. **设备端安全**（`docs/28`）：`shell` 原语只靠云端审批（`trusted: true` 直接绕过），
   设备侧没有第二道门；`pickHandler` 的能力回退语义是错的；`capacity > 1` 但串行执行
   会造成重复执行
4. **继续拆包**（`docs/24`）：`memory` 最胖（12 工具），可再拆出 `experience`
5. **工作区 ↔ DSH 会话适配**（用户明确说「之后再说」，别擅自做）
6. **oidc 插件**：用户说「挂着」。**注意：按原设计做不出来**——工具层拿不到 HTTP
   请求头，DSH 是单 owner 模型。可行形态只有「注册 `/astronexus/whoami` 路由读网关注入的头」

---

## 九、常用命令

```bash
# 全量检查（typecheck + 依赖规则 + 151 测试）
cd core && pnpm run check

# 构建镜像（在服务器上）
tar czf /tmp/ctx.tgz services/dsh packages/domain packages/gateway packages/workspace vendor patches
scp -i ~/.ssh/id_ed25519_tailscale /tmp/ctx.tgz polaris@100.91.44.79:/tmp/
ssh -i ~/.ssh/id_ed25519_tailscale polaris@100.91.44.79 '
  rm -rf /tmp/ab && mkdir -p /tmp/ab && tar xzf /tmp/ctx.tgz -C /tmp/ab &&
  cd /tmp/ab && docker build -f services/dsh/Dockerfile -t astronexus/dsh:dev .'

# 重启云端
ssh … 'docker rm -f astronexus-cloud;
  docker run -d --name astronexus-cloud --network nginx-proxy-manager_default \
    -v astronexus-home:/home/dsh/.dsh \
    -v /home/polaris/.config/astronexus-cloud.yml:/home/dsh/.dsh/cordis.patch.yml:ro \
    -e OPENCODE_API_KEY=… -e DSH_PUBLIC_URL=https://dsh.rosefinch.duckdns.org:10000/ \
    -e DSH_TRUSTED_HOST=dsh.rosefinch.duckdns.org \
    --restart unless-stopped astronexus/dsh:dev'

# 看启动是否干净
docker logs astronexus-cloud 2>&1 | grep -iE 'did not activate|failed'

# 组合里有哪些我们的行
docker exec astronexus-cloud sh -c 'DSH_HOME=/home/dsh/.dsh dsh --profile astronexus-web --dump-config' \
  | grep -E '^- id: astronexus'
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

> 云端能跑，工作区与记忆有真实实现；**gateway 重构已完成但未提交，修复版镜像已构建但未部署**。
> 接手后先做这两件事，再谈请求/响应层。
