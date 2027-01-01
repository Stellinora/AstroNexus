# 57 · Client Gateway 推送与后台行为设计（0.3.0-alpha.6）

> 状态：alpha.5 已实现 push 注册表/provider/outbox；alpha.6 已实现 DSH owner 事件 observer（设备权限/任务终态/client 更新）；UI/偏好/WebPush 体验仍后置。依据：[55 · Client Gateway](55-client-gateway.md)、[56 · Android 客户端接入计划](56-Android客户端接入计划.md)、[0.3.0-alpha.4 计划](internal/57-0.3.0-alpha.4-计划.md)、[Gateway CONTRACT](../plugin-cloud/client-gateway/CONTRACT.md)。
>
> 目标：给 Android 与独立 client-ui 一个可实现的推送/后台契约。DSH Web UI 仍直连 DSH，不经过 Gateway，也不改它的通知路径。

## 1. 结论

- **Push 只表示“需要 owner 注意”，不携带内容。** 内容和状态始终通过已鉴权的 Gateway/DSH RPC 拉取。
- 推送注册、owner 归属、订阅生命周期都收口在 Gateway；Android 与 client-ui 不直连 DSH，不接触 DSH owner cookie。
- Android v1 使用 **UnifiedPush**（自托管 ntfy/distributor，WebPush `aes128gcm`，无 VAPID），不要求 Google/FCM 注册；FCM data-only 仅作兼容/后置。client-ui Web 用 **SSE（前台）+ WebPush（后台，后续）**。provider 密钥不进仓库、不进客户端。
- 后台不默认靠常驻长连接：断线或进程被杀后由 push 唤醒，短同步后恢复；但用户显式开启 App 的 Keep connected 后台服务或 App 进程仍存活时，App 可打开 Gateway 的 client-owned push SSE 长连接（`GET /client/push/stream`）。此时 DSH 原生审批/提问/会话完成优先走该长连接，UnifiedPush 作为 App 被终止或没有活动流时的兜底。会话事件用 `seq`/`beforeSeq` 续传，owner SSE 用列表快照重同步；push 流本身不重放。
- alpha.4 交付本文与契约；alpha.5 已实现 Gateway push registry/provider/outbox；alpha.6 已实现 DSH owner 事件 observer；client-owned push stream 的 presence 抑制已实现；Android UnifiedPush 集成已落地。

## 2. 事件分类：push vs pull

原则：**attention → push；content / progress → pull**。只对 owner 当前本来就能读到的事件发 push；设备 agent / executor 事件永不进入 Gateway push。

### 2.1 需要 push

| kind | 触发源 | 说明 |
|---|---|---|
| `approval.requested` | permissions pending / 工具审批 waterfall | 需要 owner 操作，高优先级 |
| `question.requested` | `userQuestions/*` 等待回答 | 需要 owner 输入，高优先级 |
| `job.completed` / `job.failed` | `job/follow`、tasks 流、定时任务运行的终态 | 任务/作业完成或失败，不推进度 |
| `session.completed` / `session.failed` | owner 可见会话的轮次终态 | 后台离开时提示“已结束/失败”；普通流式内容不推 |
| `client.update.completed` / `client.update.failed` | `devices/update-status`、`update-audit` | 客户端升级的终态结果，不推每个进度 |
| `security.alert`（后置） | 新 client 登录、设备撤销等 | 可选安全提醒，需单独开关 |

### 2.2 只拉取（不 push）

消息/回复增量、工具输出、终端输出、job 进度、插件事件、设备/路由列表、权限列表、memory/audit/export、文件变更、会话历史补齐、重连后的状态同步、健康/指标数据。

### 2.3 规则

- 只对 owner 可见（且经 Gateway allowlist）的事件；`/_astronexus/executor/*`、设备 token、client-agent 任务一律排除。
- 一个“注意周期”最多一次：同一审批/问题、同一 job 终态、同一会话轮次只推一次；重试可能重复，客户端按 `id` 去重。
- 同一会话的多个事件可合并；同一 `sessionId` + `kind` 使用 collapse，后到的通知覆盖先到的。
- Push 可能延迟或丢失，打开后以 DSH 状态为准（审批是否仍 pending、job 是否仍运行）。

## 3. 架构

```
DSH owner 可见事件 ──> Gateway Push Observer ──> Classifier/Dedupe ──> Registry ──> Outbox ──┬──> 活动 SSE stream（同 sid）
   ($events / owner streams)                        (kind、owner、去重)     (订阅)            └──> Provider Adapter（无流时兜底）
                                                             └──> Audit                         UnifiedPush / FCM / WebPush(后续)
```

- **Observer**：用 Gateway 私有的 DSH owner 会话订阅上游事件（`$events` 及 `permissions/stream`、`tasks/stream`、`devices/stream`），不依赖任何客户端连接。客户端断开后仍能发现“等待审批/任务完成”；Gateway 不为每个客户端缓存历史，DSH 是唯一权威。
- **Classifier**：按第 2 节 allowlist、owner 可见性、去重键（上游 event id / requestId / job id / session+seq）过滤；上游鉴权丢失或事件源异常时 fail closed，不发送过期通知。
- **Outbox**：at-least-once，带 TTL、指数退避和最大重试；连续失败标记订阅失效。可选持久化；不阻塞 relay 请求路径。
- **Push stream（presence）**：App 存活时打开 `GET /client/push/stream`；outbox 在调用 provider 前先把同一份 content-free payload 写给该订阅 `sessionId` 的活动流。流写入成功则该订阅不再触发 UnifiedPush/FCM；没有活动流或写入失败时回退 provider。流不缓存、不重放。
- **Adapter**：UnifiedPush（Android v1，RFC 8291 `aes128gcm`，无 VAPID）、FCM HTTP v1（兼容）、WebPush（浏览器，VAPID，后续）；后续厂商通道。UnifiedPush endpoint 与 `p256dh`/`auth` 是客户端注册的订阅能力，不是 provider 密钥；Gateway 从 `push.unifiedpush.allowedHosts` / `CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS` 读取精确 host[:port] 白名单（空则发送 fail closed），并在注册/发送时校验 HTTPS、拒绝 localhost/私网/链路本地目标。FCM 凭据来自 `CLIENT_GATEWAY_FCM_CREDENTIALS_FILE`，不进仓库、不进 cordis patch、不进客户端；VAPID 公钥可在 client-ui 构建配置中，私钥只在服务端。
- **默认关闭**：push 配置缺失时 Gateway 照常 relay，只是不注册/不发送。

### 3.1 方案取舍

| 方案 | 适用 | 优点 | 限制 |
|---|---|---|---|
| UnifiedPush（ntfy/自托管） | Android v1（不要求 GMS） | 不依赖 Google/FCM 注册；payload 端到端加密；ntfy 等可自托管 | 需要 distributor 或常驻连接/系统集成；Doze 与省电策略下不可靠；需运维和 host allowlist |
| FCM | 有 GMS 的 Android（兼容/可选） | 免常驻连接，Doze 下可唤醒，成熟 | 依赖 Google Play 服务/账号；国内设备常不可用；Google 可见元数据；需服务账号凭据 |
| WebPush | client-ui 浏览器 | 标准、payload 端到端加密到浏览器、标签页关闭也能收 | 需 HTTPS、用户授权、浏览器厂商推送端点；Safari/iOS 支持有限 |
| APNs | 仅源码构建的 iOS | — | v1 不发官方 iOS 包，后置 |

### 3.2 Payload v1

```json
{
  "v": 1,
  "id": "opaque-uuid",
  "kind": "approval.requested",
  "ts": 1798512088,
  "target": { "sessionId": "session-...", "jobId": "job-..." }
}
```

- 不发送 `title`/`body`/消息文本；客户端按 `kind` 本地化文案并自行创建通知。UnifiedPush 用 `aes128gcm` 加密同一 JSON；FCM 使用 data-only；审批/提问用 high priority，完成类用 normal。
- `id` 由 Gateway 生成的不透明 UUID，不复用可能含内容的原始事件 id；去重映射留在服务端。
- `target` 只放定位 ID，可省略；不放任何 token、cookie、owner secret、launch token、设备 token、provider 凭据。
- UnifiedPush/WebPush 使用同一 JSON：UnifiedPush 由分发器/客户端解密，WebPush 由 service worker 解密后创建通知。

## 4. 注册、归属与生命周期（Gateway 已实现 UnifiedPush/FCM）

鉴权沿用 `/client/auth/*`：Android 用 bearer，client-ui 用 cookie + CSRF。全部 owner-only。当前只有单 owner，但记录 `ownerId`，为后续多 owner 留字段。

**绑定前提**：订阅必须绑定到 Gateway 的 client/refresh session，而不是只绑定 access token。alpha.4 的 client management 需要提供稳定 client id，并让 access token 带 `sid`（或可解析出会话）；注册时从令牌取会话，**不接受请求体里的 `clientId`**，避免跨 client 注册。

| 方法 | 路径 | 请求 | 响应 / 说明 |
|---|---|---|---|
| POST | `/client/push/register` | UnifiedPush：`{provider:"unifiedpush", platform:"android", token:"<endpoint URL>", keys:{p256dh, auth}, appVersion}`；FCM 兼容：`{provider:"fcm", platform:"android", token, appVersion}`；Web（后续）：`{provider:"webpush", platform:"web", subscription:{endpoint, expirationTime, keys}}` | `{ok, subscriptionId, expiresAt}`；按 (owner, client, provider, token hash) 幂等 |
| POST | `/client/push/unregister` | `{subscriptionId}` 或 `{all:true}` | 只能操作自己的订阅；同时清掉本地状态 |
| GET | `/client/push/subscriptions` | — | 仅元数据：id/provider/platform/createdAt/lastSeen/status；**不返回 endpoint/token/keys** |
| GET | `/client/push/stream` | 无请求体；session 取自 access token 的 `sid` | `text/event-stream`；初始 `: connected`，之后 `event: push` + payload v1；每 15s keepalive comment；每个 session 有并发流上限（超限返回 409 JSON）；不重放 |
| POST | `/client/push/test` | `{subscriptionId}` | 可选自测，限流；后置 |

存储字段：`ownerId`、`clientId`、`provider`、`platform`、token hash、token/endpoint（受保护存储）、`keys`（UnifiedPush `p256dh`/`auth`，受保护存储）、`appVersion`、`createdAt`、`lastSeen`、`expiresAt`、`status`。FCM token 或 UnifiedPush endpoint 需要用于发送，不能只存 hash：按 hash 查、以 0600 状态文件或加密形式保存，日志与审计永不出现。UnifiedPush endpoint 与 WebPush keys 同样视为能力，受保护存储；列表/注册响应只返回元数据。

生命周期：

- **UnifiedPush 订阅轮换**：endpoint 或 `p256dh`/`auth` 变化时重新注册（同一 endpoint 按幂等刷新）；旧 endpoint 收到 404/410 时删除；重装产生新 endpoint 按新订阅处理。FCM token 轮换仍走 `onNewToken`，旧 token 收到 FCM `UNREGISTERED`/404 时删除。WebPush 订阅变化同理重新注册。
- **Access/refresh 轮换**：订阅跟随 client 会话存活，不因 access token 刷新而失效；refresh token 轮换本身不重建订阅。
- **撤销**：当前 client logout → 删当前 client 的订阅；`logout {all:true}`、client management 撤销 client、签名密钥轮换/epoch 递增 → 删全部或对应 client 的订阅。已发出的通知无法撤回，因此 payload 必须无内容；app 打开后重新拉取状态。
- **TTL/上限**：无心跳的订阅过期（建议 30 天）；每 client 订阅数有上限（建议 8）；provider 连续失败则停用。注册、列表、撤销都写审计。

Owner scoping：查询全部按 `ownerId` 过滤；client 只能看到/撤销自己的订阅。设备 token（client-agent）不能用于 Gateway，也不接收 Gateway push；executor 事件不进入 push。client scopes 已退役，所有已认证 Gateway 会话都是用户/owner token；`/client/push/*` 保持按当前 `sid` 的自助端点，不额外要求权限；client 只能管理自己的订阅，owner 通过撤销 session 或关闭 push 配置来控制。

### 4.1 Client-owned push stream 与 presence

- **用途**：Android app 进程存活、用户开启 Keep connected 时，打开 `GET /client/push/stream`，通过 Gateway 直接接收 attention 事件；进程被杀或没有活动流时仍由 UnifiedPush（兼容 FCM）唤醒。UnifiedPush 行为不变，不引入 VAPID。
- **鉴权与绑定**：沿用 `/client/auth/*` 的 owner 鉴权（Android bearer；支持的场景用 cookie）。流绑定到 access token 的 `sid`；不接受 query 里的 `sessionId`，也不接受 `clientId`。session 撤销、logout、logout-all、session revoke-all 会结束对应流。
- **事件格式**：`event: push`，`data` 是第 3.2 节同一个 content-free payload v1 JSON（`{v,id,kind,ts,target}`）；不包含 token、endpoint、keys、消息或正文。流上只发送 attention 事件和 SSE 注释（`: connected`、`: keepalive`），不发送其他状态或历史。
- **Presence 语义**：outbox 在 flush 时，对每个订阅目标的 `sessionId` 先尝试写活动流；成功则把该目标视为已送达并审计 `push.dispatch`（`provider:"stream"`），不再调用 UnifiedPush/FCM；该 session 的其他订阅也不重复写流。没有活动流或写入失败则回退 provider。entry 只要至少一个目标/流送达就标记 `sent`，其余重试语义不变。
- **无订阅目标时**：只要存在活动流，outbox 也会把事件直接写给流（流本身是消费者）；App 仍建议保留 UnifiedPush 订阅作为进程被终止时的兜底。
- **不重放**：流只在 app 连接期间存活；断线期间的事件不会补发。重连后客户端按第 6 节从 DSH 状态/快照重同步，不能假设流上有 cursor。
- **审计**：流打开记录 `push.stream`；流送达记录 `push.dispatch`（`provider:"stream"`）。审计不记录 payload 内容、token 或响应数据。

## 5. Deep link

v1 使用 app 自有 scheme，`astronexus://`：

| 链接 | 目标 |
|---|---|
| `astronexus://session/<sessionId>?focus=approval` | 会话内的待审批/待回答位置 |
| `astronexus://session/<sessionId>?focus=latest` | 会话最新位置 |
| `astronexus://job/<jobId>` | job 详情 |
| `astronexus://devices/updates` | 客户端升级结果 |

- 链接里不放 token/secret；链接只是导航提示，不是授权。app 校验 scheme/路径和 ID，先确认登录态，再路由。
- 目标不存在、已处理或过期时回退到 pending 列表/首页；通知 ID 用 push `id`，打开后清除对应通知。
- 通知点击只打开 app，不提供“直接批准/回答”按钮；如以后增加 action，也必须解锁并经鉴权 API 完成。
- 后续有稳定 HTTPS 域名时再考虑 Android App Links（需 `.well-known/assetlinks.json`）；自定义 scheme 在 v1 可接受，因为不承担鉴权。
- Android 当前实现接受 `astronexus://session/<sessionId>`、旧通知里的 `dshmobile://host/current/session/<sessionId>`、`astronexus://devices/updates`（连接后打开只读设备更新结果屏；`client.update.*` 推送指向它）与 `astronexus://job/<jobId>`（连接后通过 owner-only `GET /_astronexus/tasks/get?taskId=` 打开只读任务详情；带 jobId 的 `job.completed`/`job.failed` 推送指向它）。权限管理归 Web UI，Android 不再提供权限面板。

## 6. 后台与重连

**前台**：mux/SSE 保持实时；Android 进程存活时可同时打开 `/client/push/stream` 接收 attention 事件（UnifiedPush/FCM 仅在无流时兜底）；access 15 分钟，到期前刷新。refresh 是轮换的，必须单飞（single-flight）串行刷新，避免并发用掉同一个 refresh；收到 401 只刷新一次再重连，不用已消费的 token 重试。`logout all` 后清空本地会话、订阅和 cursor。

**后台**：不维持长连接。UnifiedPush/FCM/WebPush 唤醒后做短同步：刷新鉴权、拉 pending/列表和会话增量，再决定是否显示本地通知；不在推送回调里做长任务或流式渲染。短同步用 WorkManager（有最小间隔限制，不能当通知定时器），避免 ANR/后台限制。

**续传**：

- 会话事件：客户端按会话保存 `seq`/`beforeSeq`，重连时从 cursor 继续，按事件 id 去重；cursor 过期或出现缺口时用 `session/events`/`session/state` 全量重同步。
- Owner SSE（`permissions/stream`、`tasks/stream`、`devices/stream`）：当前契约未声明 seq/重放保证，重连后先拉 `GET /pending`、`GET /list` 做快照重同步，再重新订阅，不能假设断线期间的事件会补发。
- mux 的流是连接级的；重开后重新 `open` 并重新订阅。Gateway 不保存 per-client 历史，DSH 是权威。

**退避**：指数退避 + jitter，封顶（如 1s→60s），成功后重置；网络切换立即重连；后台暂停重连；遵守 429 `Retry-After` 和 `wsMaxConnections`。不要在所有设备上同时风暴式重连。

**Doze / 电量**：

- high priority 只用于需要立即操作的审批/提问；任务完成等用 normal。高频事件合并（如 30s 窗口），同一会话 collapse。
- 不做周期轮询拿通知；WorkManager 最小 15 分钟，不适合做提醒。Doze 可能延迟 high priority 消息，因此 push 是提示，审批超时和状态以服务端为准。
- Android 13+ 需 `POST_NOTIFICATIONS` 授权；使用通知渠道，审批渠道可高重要性；锁屏不显示内容（通知本身无内容）。
- 默认不申请忽略电池优化、不用精确闹钟；只允许用户显式为“实时会话”打开。

**前台服务边界**：

- UI app 不为推送常驻前台服务；仅在用户主动保持实时会话且界面可见时，可选短时 FGS（带常驻通知），空闲/退到后台即停止，遵守 Android 12+/14 的 FGS 类型与启动限制。
- 手机 agent（按 56）只在 FGS/任务运行时工作，不做常驻后台；v1 不包含手机 agent。
- 推送唤醒不等同于后台常驻；设备 agent 的 push/background 后续与本文对齐，但不得复用 UI 的 push 注册或 token。

## 7. 安全

- **Payload 禁入**：DSH owner cookie、Gateway access/refresh/CSRF token、owner secret、launch token、设备 token、provider 凭据、消息/提示词/工具参数/结果/文件名、带 token 的 URL。只允许第 3.2 节的 schema。
- **内容最小化**：UnifiedPush/FCM/浏览器推送服务能看到 endpoint/token、时间和元数据；payload 不含正文。锁屏通知不展示内容；处理完成后由 app 清掉旧通知。
- **仅 Gateway 用户 token**：所有 push 接口要求 Gateway 用户 token 鉴权；不向设备 token、executor 或非用户事件发送；client 只能管理自己的订阅。
- **限流**：注册/刷新按 owner/client/IP；发送按 owner、kind、session 合并；provider 重试有上限；超限返回 429/`Retry-After`，连续失败停用订阅。阈值部署配置。
- **重放/幂等**：推送是 at-least-once；事件 `id` 不透明且唯一；审批按 requestId、job 按 jobId、会话轮次按 session+seq 只推一次。审批/回答只能走已鉴权 API，push 不改变安全决策；失败或重复通知不影响状态。
- **审计**：`push.register`、`push.unregister`、`push.list`、`push.stream`、`push.revoke`、`push.dispatch`、`push.denied`、`push.fail`、`push.error`；记录 owner/client/subscription id、kind、provider、结果码和限流，不记录 token、payload 或正文。流送达的 `push.dispatch` 使用 `provider:"stream"`。
- **凭据与传输**：provider 密钥只在服务端，文件权限 0600；Gateway 必须经 TLS 反代；上游鉴权失效或 push 配置缺失时 fail closed；UnifiedPush/FCM/WebPush 出站访问需部署放行；UnifiedPush 还必须配置 host allowlist，空 allowlist 时发送 fail closed。
- **通知内容不可信**：app 校验 payload schema；deep link 不授权；不把通知里的 ID 当作已验证状态。

## 8. client-ui Web 通知

- 前台用 SSE（复用现有 Gateway SSE 透传和会话 `seq` 续传）；标签页可见时不需要 WebPush，也不弹系统通知。
- 后台/关闭标签页用 WebPush：service worker 接收同一 payload，按 `kind` 生成通知；点击打开 client-ui 路由（URL 不带 token）。
- 注册走 `/client/push/register`，cookie + CSRF，`Origin` 必须在 `allowedOrigins`；`logout`/`all` 时注销；WebPush endpoint 与密钥受保护存储。
- 需要 HTTPS、用户手势授权、VAPID 公钥（可公开）和 service worker；浏览器厂商推送服务仍会看到 endpoint 和元数据，因此同样不发正文。
- DSH Web UI 的通知是 DSH 自己的职责，不在本文范围。

## 9. 分阶段

| 阶段 | 范围 | 交付 |
|---|---|---|
| alpha.4（Phase 0） | 契约冻结，无服务端 push | 本文；事件 kind、payload v1、注册/注销 API 契约（不实现）、deep link、manifest 字段；client management 提供稳定 client id/`sid` |
| alpha.5（Phase 1） | push registry + 发送 | 订阅 API、绑定 client、撤销钩子、审计、开关；UnifiedPush adapter（Android v1，RFC 8291 `aes128gcm`，无 VAPID）；FCM adapter 可选/兼容；Observer 覆盖审批/提问/job/升级；Android 注册、endpoint/key 轮换、deep link、前台续传 |
| alpha.6（Phase 2） | 体验与 Web | client-ui WebPush；偏好、合并、presence 抑制；outbox 重试；更多事件 kind；隐私友好的指标 |
| 后续 | 扩展 | 厂商通道、多设备/多 owner、App Links、通知 action（仍须鉴权） |

前置依赖：稳定且带 ID 的 owner 可见服务端事件源（`$events`/owner streams 的语义需验证；必要时改为 DSH 插件 hook）；access token 带 `sid` 且 client 撤销能清理订阅；UnifiedPush 分发器/ntfy 与 `CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS` 的部署流程；FCM 项目/凭据（可选）与 VAPID 的部署流程；sorsama 的通知权限、渠道和 deep link 改造。

## 10. 待确认

1. 已决定：Android v1 使用 UnifiedPush，不做 Google/FCM 注册；FCM 仅作兼容/后置。国内厂商通道是否另行立项待定。
2. Gateway 作为 owner 客户端订阅 `$events`/owner streams 是否稳定、能否在没有任何客户端连接时持续工作？审批、job 终态、升级结果的可靠事件 id 是什么？是否需要 DSH 插件发出事件？
3. Payload 是否接受 `sessionId`/`jobId`（非秘密标识）暴露给推送服务？是否改用不透明 target ref 并多一次解析调用？
4. Presence 抑制（2026-12-29 决定，Gateway 侧已实现）：App 打开 `/client/push/stream` 且进程存活时，push attention 事件优先走该流；UnifiedPush 作为 App 被终止或流不可用时的兜底。抑制按 session 生效，覆盖 observer 产生的全部 attention 事件（包括 permissions/tasks/devices 源），不依赖 App 是否另行订阅 owner SSE streams。
5. 订阅绑定 refresh session 还是独立 client id？refresh 轮换、重装、多设备时如何稳定？access token 是否加 `sid`？
6. Gateway 是否多实例/HA？push registry、outbox、去重窗口放哪里（当前 state 文件与内存限流是单实例假设）？
7. 通知偏好粒度：按 kind、会话静音、免打扰时段、按设备；默认值是什么？
8. 安全提醒（新 client 登录/设备撤销）是否作为 push？开关与隐私影响。
9. 通知内直接批准/回答是否永远禁止，还是以后用解锁 + 鉴权 API 支持？
10. 保留期：订阅、推送事件、去重记录、审计各留多久？iOS 源码构建的 APNs 和 Safari WebPush 是否另立项。

## 11. 非目标

- alpha.4 不实现服务端 push、UnifiedPush/FCM/WebPush/APNs 发送或 push 管理 UI（alpha.5 已实现 Gateway 侧 UnifiedPush/FCM）。
- 不在仓库、客户端或 cordis patch 中保存 provider 密钥；不在 payload/deep link 中放任何凭据或消息内容。
- 不为设备 agent/executor 推送，不接受设备 token；不把 Gateway 变成设备协议入口。
- push 设计不要求常驻后台 socket、常驻 FGS、精确闹钟或轮询推送；App 现有的 opt-in Keep connected 长连接不属于 push 默认路径，但会优先于重复的 DSH 原生 push。推送不替代 DSH 状态。
- 不做通知内直接审批/回答、推送分析/已读回执、通用事件总线或第三方 webhook。
- 不发官方 iOS 推送包，不在 v1 自建推送服务，不改 DSH Web UI 的通知行为。
