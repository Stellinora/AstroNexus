# Client Gateway（Cloud 0.3.1）

> 状态：0.3.1 稳定版（2026-12-29）；**2027-01-01 起采用单租户两 token 模型**：Gateway 只签发用户/owner token，client scopes 与 elevation 已退役；设备 agent token 直连 DSH，权限由用户治理。Web UI 配对/客户端管理页已实现；网关核心已在 lenovocentre 的 alpha.6 上完成真实 owner 登录、DSH RPC、owner-route 转发、配对码登录、会话撤销与 push 订阅验证；DSH owner 事件 observer 已启用（未配置推送 provider）。Web 镜像已装配（默认 disabled，需设置 gateway secrets 后启用）。版本：**0.3.1**；DSH 基座固定 `0.3.0-rc.4`。  
> 目标：独立 client-ui 与 Android 的唯一客户端入口；DSH Web UI 仍直连 DSH。

## 1. 流量边界

| 调用方 | 入口 | 凭据 |
|---|---|---|
| 独立 client-ui | Client Gateway host，`/api/*`、`/_astronexus/*` | Gateway cookie 或 bearer token |
| Android | Client Gateway host，同路径 | Gateway bearer token |
| DSH Web UI | DSH Web host，直连 `/api/*` 与 owner routes | DSH owner cookie |
| client-agent（设备） | DSH Web host，直连 `/_astronexus/executor/*` | Device token |
| Gateway → DSH | 内部 HTTP/WS | Gateway 持有的 DSH owner cookie |

Gateway 必须拒绝 `/_astronexus/executor/*` 和设备 token；client-agent 设备协议不经过 Gateway。Gateway 不是开放代理。

## 2. 基础地址与鉴权

Gateway 独立监听地址/端口（部署配置决定）。客户端只配置一个 base URL：

```text
https://<gateway-host>:<gateway-port>
```

### 2.1 Gateway 自有鉴权端点（草案）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/client/auth/login` | 用 `{launchToken}`、`{ownerSecret}` 或 `{pairingCode}` 换取 Gateway 会话；返回 access/refresh token，并设置 HttpOnly cookie |
| POST | `/client/auth/refresh` | 用 refresh token 或 cookie 刷新 access token；refresh token 轮换 |
| POST | `/client/auth/logout` | 撤销当前 Gateway 会话；`{all:true}` 撤销全部 |
| GET | `/client/auth/me` | 返回 owner 摘要；`scopes` 兼容字段固定为 `["owner"]`，`elevations` 恒为 `[]` |
| POST | `/client/auth/pairing` | owner 创建短时、一次性配对码；返回 code 与 QR payload（仅此一次） |
| GET | `/client/auth/pairing` | owner 列出配对码元数据（不返回 code/QR/hash） |
| POST | `/client/auth/pairing/revoke` | owner 撤销配对码；也支持 `DELETE /client/auth/pairing/<id>` |
| GET | `/client/auth/sessions` | owner 列出 Gateway 客户端会话元数据 |
| POST | `/client/auth/sessions/scopes` | 已停用；固定返回 `403 gateway/scope-management-disabled` |
| POST | `/client/auth/elevation/request` | 已停用；固定返回 `403 gateway/elevation-disabled` |
| GET | `/client/auth/elevation` | 已停用；固定返回 `403 gateway/elevation-disabled` |
| POST | `/client/auth/elevation/approve` | 已停用；固定返回 `403 gateway/elevation-disabled` |
| POST | `/client/auth/elevation/deny` | 已停用；固定返回 `403 gateway/elevation-disabled` |
| POST | `/client/auth/elevation/revoke` | 已停用；固定返回 `403 gateway/elevation-disabled` |
| POST | `/client/auth/sessions/revoke` | owner 撤销单个/全部会话；也支持 `DELETE /client/auth/sessions/<id>` |

> 登录请求字段为 `launchToken`、`ownerSecret` 或 `pairingCode` 三选一；alpha.4 已提供配对码 API。配对/客户端管理 UI 见 [59 · 配对与客户端管理 UI](59-client-gateway-pairing-ui.md)：Web UI 永久页已在 0.3.1 实现，client-ui 后续，Android 只输入配对码；不要求部署方 owner secret/launch token。
>
> 登录成功返回 `accessToken`、`refreshToken`、`expiresIn`、`refreshExpiresIn`、`csrfToken`、`owner`；cookie 名为 `astronexus_gw_access` / `astronexus_gw_refresh` / `astronexus_gw_csrf`。默认 access 15 分钟、refresh 30 天。
>
> 单租户两 token 模型（2027-01-01）：Gateway 只签发用户/owner token；所有已认证 Gateway 会话拥有系统内最高权限，不再有 client scopes、`admin` 区分或 elevation。Web UI 同源配对与 `/client/auth/pairing` 都始终签发用户/owner token，只接受 `label`，不接受 `scopes`。旧 session/配对码缺少 scopes 时按 `owner` 兼容；带显式非 owner scopes 的旧 session/配对码在启动时撤销（不自动提升）。`scopes`/`elevations` 字段保留为兼容展示；`docs/58-client-gateway-scopes.md` 仅作历史记录，`rpc-manifest.json` 的 scope 映射不再参与授权。
>
> 配对码默认 300 秒有效、单次使用；`qrPayload` 形如 `astronexus://pair?code=...&gateway=...`。会话撤销会持久化并立即拒绝 access/refresh/relay；不返回任何 token 或 hash。

- Android：`Authorization: Bearer <accessToken>`。
- Gateway 内部通过 DSH Web `webserver/entry-url` 捕获 launch token，并用它换取 DSH owner cookie；也可配置 `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN` / `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN_FILE` 或 `CLIENT_GATEWAY_DSH_OWNER_COOKIE` 作为 bootstrap。云镜像默认读取 `/tmp/astronexus-owner-bootstrap-url` 作为 event 竞态回退。
- Web：Gateway 自有 cookie，或 bearer；cookie 写操作带 `X-CSRF-Token`。
- Gateway 内部持有 DSH owner cookie；客户端永远拿不到它。
- 独立 Web 的 cookie 写操作需要 allowed Origin + `x-astronexus-csrf`；Android bearer 不依赖 cookie/CSRF。
- Gateway token 只代表 owner 会话；设备 token 不可用于 Gateway。

### 2.2 Web UI 同源配对管理接口（0.3.1）

DSH Web UI 已持有 owner 登录态，配对/客户端管理走 DSH Web 同源接口（不是 Gateway 监听端口），因此不需要部署方 owner secret/launch token：

| 方法 | 路径（DSH Web） | 说明 |
|---|---|---|
| GET | `/_astronexus/client-gateway/status` | 配对码有效期、兼容默认 scopes 字段（固定 `["owner"]`）、Gateway 地址（只读） |
| GET | `/_astronexus/client-gateway/pairing` | 列出配对码元数据（不返回 code/QR/hash） |
| POST | `/_astronexus/client-gateway/pairing` | 创建配对码；只接受可选 `label`，不接受 scopes |
| POST | `/_astronexus/client-gateway/pairing/revoke` | 撤销配对码（`{id}`） |
| GET | `/_astronexus/client-gateway/sessions` | 列出已配对客户端会话元数据 |
| POST | `/_astronexus/client-gateway/sessions/revoke` | 撤销单个会话（`{id}`）或全部（`{all:true}`） |

- 路由注册为 `auth: required`，处理函数再要求 owner principal；非 owner / 匿名拒绝。
- 创建始终签发用户/owner token，不接受 `scopes`；变更请求必须是 `application/json`；创建/撤销写 `audit.jsonl`，`auth` 记为 `dsh-owner-session`。
- 配对码仍 300 秒、一次性；列表/审计不返回 code/QR/hash。
- `qrPayload` 的 `gateway` 取 `pairing.gatewayUrl`；未配置时取 Gateway 监听地址（bind host + port）；bind 为通配地址时优先取第一个 `allowedHosts`，再退回 DSH Web 请求主机名。反向代理/端口映射场景设置 `CLIENT_GATEWAY_PAIRING_GATEWAY_URL`。
- 同源接口位于 `/_astronexus/*`，Gateway 用户 token 也可经 owner-route allowlist 转发；client-ui 后续复用。

## 3. DSH Web RPC 转发

Gateway 镜像 DSH 路径，客户端不直接访问 DSH：

```text
POST /api/<method>
Content-Type: application/json
```

DSH RPC envelope：

```json
{
  "type": "client-request",
  "rpcId": "uuid",
  "method": "session/create",
  "payload": { "args": { "request": { "cwd": "/workspace" } } }
}
```

响应：

```json
{
  "rpcId": "uuid",
  "result": { "ok": true, "value": { } }
}
```

失败时 `result.ok=false`，带 `error.code` / `error.message`。

### 3.1 聊天/会话核心（代表方法）

| 功能 | DSH RPC 方法 |
|---|---|
| 会话列表/搜索/分页 | `session/list`、`session/page`、`session/search` |
| 新建会话 | `session/create` |
| 发送消息 | `session/prompt` |
| 停止生成 | `session/cancel` |
| 会话状态/事件/历史 | `session/state`、`session/events`、`session/page`、`session/projections`、`session/follow`、`session/observeState`、`session/observeEvent`、`session/observeProjections`、`session/wait` |
| 会话操作 | `session/rename`、`session/fork`、`session/control`、`session/updateQueue`、`session/selectModel`、`session/attachment` |
| 命令/模式 | `commands/list`、`commands/execute` |
| 模型 | `models/catalog`、`llm/listProviders`、`llm/listConfigurableProviders`、`llm/discoverModels` |
| 审批/提问 | `userQuestions/answer`、`userQuestions/attachWait`、`userQuestions/holdTimeout`、`userQuestions/watchTimeout`、`toolResults/watch` |
| 权限预设 | `permissionPresets/catalog`（`permissionPresets/set` 已锁定） |
| agent preset | `agentPresets/list`、`agentPresets/read`、`agentPresets/select`、`agentPresets/composed` |
| 子代理/团队 | `subagents/prompt`、`subagents/interruptByUser`、`subagents/selectModelByUser`、`agentTeams/setEnabled` |
| 反馈 | `messageFeedback/*`、`sessionFeedback/record` |

示例：

```json
// session/prompt
{ "type":"client-request", "rpcId":"...", "method":"session/prompt",
  "payload": { "args": { "request": {
    "requestId":"uuid", "sessionId":"session-...", "mode":"queue",
    "content":[{"type":"text","text":"hello"}]
  } } } }
```

```json
// session/events
{ "type":"client-request", "rpcId":"...", "method":"session/events",
  "payload": { "args": { "request": {
    "address":{"kind":"session","sessionId":"session-..."},
    "maxMessages":100
  } } } }
```

### 3.2 管理/工作区/设置

| 功能 | DSH RPC 方法 |
|---|---|
| 工作区 | `workspace/follow`、`workspace/create`、`workspace/rename`、`workspace/delete`、`workspace/initializeDefault`、`workspace/archiveSession`、`workspace/unarchiveSession`、`workspace/pinSession`、`workspace/unpinSession` |
| 工作区文件 | `workspaceFiles/list`、`workspaceFiles/read`、`workspaceFiles/readBytes`、`workspaceFiles/search`、`workspaceFiles/stat`、`workspaceFiles/changes` |
| 文件上传/引用 | `fileUploads/upload`、`fileReferences/list`、`GET /api/file` |
| Jobs | `job/list`、`job/follow`、`job/kill` |
| Goals | `goals/get`、`goals/create`、`goals/edit`、`goals/complete`、`goals/pause`、`goals/resume`、`goals/clear` |
| Schedule | `schedule/list`、`schedule/view`、`schedule/create`、`schedule/edit`、`schedule/deleteInactive`、`schedule/run`、`schedule/history`、`schedule/catalog`、`schedule/deliveryLimits` |
| 设置 | `settings/describe`、`settings/update`、`settings/mutate`、`settings/replace`、`settings/openSettingsDocument` |
| 插件/市场 | `pluginManager/*`、`pluginMarket/*`、`pluginInventory/list`、`pluginEvents/follow` |
| 终端 | `terminal/list`、`terminal/create`、`terminal/attach`、`terminal/close`、`terminal/rename`、`terminal/watch`、`terminal/handBack`、`terminal/environment`、`terminal/retain`、`terminal/shells` |
| 账号/远程连接 | `account/*`、`remoteConnection/*`、`deviceHub/*` |
| 其他 UI | `skills/list`、`web/listProviders`、`speech/*`、`readAloud/*`、`officePreview/*`、`officeKit/*`、`cuaAccess/*`、`directoryPicker/*`、`actionCards/act` |

完整方法清单见 [dsh-0.3.0-rc.4-rpc-methods.md](api/dsh-0.3.0-rc.4-rpc-methods.md)。Gateway 只开放 allowlist 内的子集。

### 3.3 流式

- DSH WebSocket：`/api/remote.mux`（DSH 多路复用协议；Gateway 按 allowlist 转发帧）。
- Owner 路由 SSE：`/_astronexus/devices/stream`、`/_astronexus/tasks/stream`、`/_astronexus/permissions/stream`。
- 会话事件：`session/events`、`session/follow`、`session/observe*`，具体帧/事件格式以 DSH 0.3.0-rc.4 客户端协议为准。
- 断线重连：客户端保存 `seq`/`beforeSeq`，按 DSH 事件语义恢复。

## 4. 现有 `/_astronexus/*` owner 路由

Gateway 将 owner token 映射到 owner 身份；以下路由 owner-only：

| 前缀 | 端点 |
|---|---|
| `/_astronexus/devices` | `GET /list`、`GET /stream`（SSE）、`GET /routes`、`POST /route`、`POST /pair`、`POST /rename`、`POST /revoke`、`POST /rotate`、`GET /client-releases`、`POST /client-releases-refresh`、`POST /update`、`POST /update-cancel`、`GET /update-status`、`GET /update-audit` |
| `/_astronexus/tasks` | `GET /list`、`GET /stream`（SSE）、`GET /get?taskId=`、`POST /cancel` |
| `/_astronexus/domains` | `GET /`（或 `/list`）、`POST /sessions`、`POST /resolve` |
| `/_astronexus/memory` | `GET /export`、`GET /experience/export`、`GET /episode/export`、`GET /episode/list`；`POST /forget`、`POST /experience/forget`、`POST /episode/forget`、`POST /backfill` |
| `/_astronexus/permissions` | `GET /pending`、`GET /requests`、`GET /grants`、`GET /usage`、`GET /stream`（SSE）；`POST /answer`、`POST /cancel`、`POST /revoke` |
| `/_astronexus/sessions` | `GET /list`、`GET /audit`、`GET /export`；`POST /archive`、`POST /unarchive`、`POST /delete` |

所有 owner 路由由 Gateway 转发；响应/请求格式保持现有 owner API 形状。`/_astronexus/executor/*` 明确禁止。

## 5. 推送订阅（alpha.5）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/client/push/register` | 为当前 Gateway client session 注册 FCM 推送 token；不返回 token/hash |
| POST | `/client/push/unregister` | 注销当前 session 的订阅（单个/token/all） |
| GET | `/client/push/subscriptions` | 列出当前 session 的订阅元数据 |

- 订阅绑定 access token 中的 `sid`；不接受 body 里的 `clientId`/`sessionId`/`ownerId`。
- 推送 payload v1 内容无关：`{v,id,kind,ts,target}`；不包含 token、cookie、消息文本或审批操作。
- alpha.5 已实现注册表/provider/outbox；alpha.6 接入 DSH owner 事件 observer，自动覆盖设备权限请求、任务终态和 client 更新结果；DSH 工具审批/提问/session turn 仍为 mux-only，尚未自动推送。FCM/UnifiedPush 凭据只从 env/file 读取，未配置时发送 fail closed。
- 事件/深链/后台行为见 [57 · 推送与后台](57-client-gateway-push.md)。

## 6. 错误与安全

- HTTP 状态 + `{ "ok": false, "error": { "code": "...", "message": "..." } }`（owner routes）；DSH RPC 使用 DSH envelope 错误。
- Gateway 仅允许配置的 Origin/Host；独立 Web 使用 CORS allowlist；Android 使用 bearer，不依赖 cookie。
- Cookie 写操作要求 CSRF token；Gateway 自身 token 可撤销。
- 不返回 DSH owner cookie、设备 token、provider key、report token。
- 审计：登录/刷新/撤销、owner 路由写操作、update/domain/forget/answer/revoke 等。
- 限流：按 owner/token/IP；具体阈值部署配置。

## 7. 客户端实现注意

- **client-ui**：可以复用 DSH client RPC 协议/事件语义，但不能复用 DSH Web UI 组件；tool/approval/job/terminal/plugin 等需要自己渲染。
- **Android**：alpha.1 为 relay-only，需要实现 DSH RPC + `/api/remote.mux` 客户端；如果成本过高，alpha.2 可加高价值接口翻译，但不能假设 Gateway 已翻译。
- DSH Web UI 不经过 Gateway；其 owner 登录仍走 DSH Web。
- 全量功能对齐按阶段推进：alpha.1 网关核心，alpha.2 配对/客户端管理/Android manifest，alpha.3+ 可选翻译/全量 parity；client scopes/elevation 已退役，不再推进。

## 8. 部署/启用

- Web bundle 已装配 `astronexus-client-gateway` 行；默认 `disabled`，仅当 `CLIENT_GATEWAY_OWNER_SECRET` 和 `CLIENT_GATEWAY_TOKEN_SECRET` 同时存在时启用。
- 启用前设置：`CLIENT_GATEWAY_ALLOWED_HOSTS`、`CLIENT_GATEWAY_ALLOWED_ORIGINS`（空 = 仅 Android/原生 bearer）、两个 secret；Gateway 监听 3090，DSH 上游仍 3080。
- 容器内 entrypoint 会把 `CLIENT_GATEWAY_UPSTREAM_HOST` 设为 DSH Web 的容器 IP；手工部署时按实际监听地址设置。
- Gateway 不终止 TLS；生产必须放在 TLS 反代之后。
- `allowedOrigins` 为空时独立 Web 会被 CORS 拒绝；client-ui 上线前配置其 origin。

## 9. 待确认

- Android 是否接受 DSH RPC/mux 实现成本，或需要 alpha.2 翻译层。
- ~~管理 scopes/elevation 的拆分（alpha.3）~~：已取消，scopes/elevation 退役。
