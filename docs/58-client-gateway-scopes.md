# 58 · Client Gateway scopes 与提权设计（Cloud 0.3.1）

> 状态：**已被取代（2027-01-01）**。本文仅保留为历史设计记录；client scopes 与 elevation 已在单租户两 token 模型中退役。当前契约以 [55 · Client Gateway](55-client-gateway.md)、[Gateway CONTRACT](../plugin-cloud/client-gateway/CONTRACT.md) 和 [README](../plugin-cloud/client-gateway/README.md) 为准。
>
> 当前模型：Gateway 只签发**用户 token**（`owner`，系统内最高权限）；设备侧 **device-agent token** 由 DSH 签发，直连 `/_astronexus/executor/*`，不经过 Gateway，其账号权限由用户治理（见 [36](36-设备侧权限申请通道设计.md)、[60](60-权限模型.md)）。Gateway 不再有 per-client scopes、`admin` 区分或 scope 选择，也没有 elevation；放行只由部署 allowlist 决定，`executor/*` 与设备流量仍永久拒绝。
>
> 兼容与迁移：旧 session/配对码缺少 scopes 时按 `owner` 处理；带显式非 owner scopes 的旧 session 和旧配对码在启动时被撤销（不自动提升），相关 access/refresh 立即失效。`/client/auth/pairing` 与 Web UI 同源配对始终签发用户/owner token；`scopes`/`elevations` 字段保留为兼容展示，elevation 端点固定返回 `403 gateway/elevation-disabled`。旧 scope 目录与 `rpc-manifest.json` 的 scope 映射仅作遗留元数据，不再参与授权。
>
> 历史状态：设计（2026-12-29）；alpha.5 曾实现 scope model、HTTP/mux enforcement、配对默认 chat、admin 限制与 push 自助端点；alpha.6 曾实现 elevation 端点（默认 disabled）。依据：[55 · Client Gateway](55-client-gateway.md)、[57 · 推送与后台行为](57-client-gateway-push.md)、[Gateway CONTRACT](../plugin-cloud/client-gateway/CONTRACT.md)、[0.3.0-alpha.5 计划](internal/58-0.3.0-alpha.5-计划.md)。DSH 基座固定 `0.3.0-rc.4`。
>
> 目标：在不破坏现有 owner token 的前提下，为 Android 与独立 client-ui 引入 per-client scopes、配对/登录/刷新绑定和 owner 批准的最小提权。DSH Web UI 仍直连 DSH，不经过 Gateway。

## 1. 结论

- 当前每个 Gateway token 都等价于 owner；scope 是**能力标签**，不是按会话/工作区划分的资源 ACL。默认最小权限，危险能力必须显式授予。
- 新配对码默认只带 `["chat"]`；`owner` 只在 ownerSecret/launchToken 登录，或 owner 显式创建 `["owner"]` 配对码时出现。`owner` 不能通过提权获得。
- 放行条件统一为：`部署 allowlist ∩ 代码内 scope 映射`。未映射的端点只有 `owner` 可用；HTTP relay 与 WebSocket mux 的每个 `open` 都执行同一判断。
- 授权以 session 的实时 scopes 为准；access token 里的 scopes 只是快照，用于展示与审计。改 scope、撤销、过期都必须立即生效。
- 提权请求与批准都走 Gateway 自己的 `/client/auth/*`，不进入 DSH RPC/mux，也不进入模型工具面；批准只认 owner。alpha.5 默认关闭提权，等 owner 审批入口可用后再开。
- 迁移兼容：旧 access token、旧 session、旧配对码缺少 scopes 时一律按 `owner` 处理；旧 refresh token 因绑定旧 session 也按 `owner`。旧 owner token 继续拥有全部能力。回滚会使新 token 重新变成 owner（见 §8）。

## 2. 现状：为什么 owner-only 太宽

### 2.1 现有模型

- `lib/auth.js`：access token 只有 `iss`、`aud`、`sub="owner"`、`typ`、`iat`、`exp`、`jti`、`epoch`、`sid`，没有 scopes；`createSession` 只记录 creator；refresh 记录只绑定 `sessionId`；`verifyAccess` 只校验签名、epoch、撤销和 session 状态。
- `lib/server.js`：`/client/auth/me` 硬编码返回 `scopes: ["owner"]`；`relayTarget`/`relay` 只按全局 `rpcAllowlist`/`ownerRouteAllowlist` 判断；mux 的 `open` 只调用 `rpcAllowed`。
- 配对、会话列表/撤销、`logout {all:true}` 只要求“任意 owner token”；配对码记录没有 scopes。任何已登录 client 都可以调用 `POST /client/auth/pairing` 再签发一个新的 owner token。
- CONTRACT 已记录该缺口：每个 Gateway owner token 都带 `owner` scope，per-client scopes 和提权后置。

### 2.2 具体风险

Android 与 client-ui 一旦拿到 token，就同时能调用：

- `POST /client/auth/pairing`：给自己或攻击者再签发 owner token，这是最直接的持久化提权路径；
- `POST /client/auth/sessions/revoke {all:true}`、`POST /client/auth/logout {all:true}`：把 owner 的所有会话踢掉；
- `/_astronexus/devices/pair`、`revoke`、`rotate`；`/_astronexus/permissions/answer`、`cancel`、`revoke`；`/_astronexus/memory/forget`；`/_astronexus/sessions/archive`、`delete`（删除需 `confirm`，活跃会话 409）；
- `/api/terminal/*`、`/api/settings/*`、`/api/pluginManager/*`、`/api/credentials/*`，以及 `remote.mux` 上所有 allowlist 内的流。

Android 是易丢失、可被推送唤醒的客户端；client-ui 是独立 Web origin，XSS 或第三方脚本的爆炸半径不应等于 owner。当前只有一个全局 allowlist，无法同时做到“Android 只聊天/审批”和“管理端能管理设备/设置”。把 allowlist 收窄会伤及管理端，不收窄则 Android 拥有全部能力。scope 解决的是这个“同一 Gateway、不同客户端能力”的问题。

## 3. Scope 模型

### 3.1 语义

- scope 是扁平字符串；除 `owner` 外没有继承关系。`owner` 是兼容用的通配 scope，满足任何 required scope。
- 有效 scopes = session 的基础 scopes ∪ 未过期的提权 grant scopes；基础 scopes 含 `owner` 时直接视为全部。
- 一个端点可以要求“任一”scope（例如 `file` 可由 `chat` 或 `workspace:read` 满足）。映射是代码内静态表，部署 allowlist 只能继续收窄，不能通过配置扩大。
- 任何未映射的 `/api/*` 或 `/_astronexus/*` 端点，对 scoped token 一律拒绝，只有 `owner` 能调用。`executor/*` 仍由 allowlist 永久拒绝。
- 映射写入 `rpc-manifest.json`（建议新增 `rpc.scopes` 与 `ownerRoutes.scopes`），由生成器/校验测试保证 allowlist 与映射不漂移。

### 3.2 Scope 目录

| Scope | 能力 | 风险 |
|---|---|---|
| `chat` | 会话对话、事件、模型/命令、agent preset、子代理、job/goal/schedule、会话内审批与提问（`userQuestions/*`、`toolResults/watch`）、附件上传与 `file` 读取。**不是只读**：可发送 prompt，可触发 DSH 工具审批。 | 中 |
| `sessions:read` | owner 会话列表、审计、导出。 | 中 |
| `sessions:write` | owner 会话归档/取消归档/删除。 | 高 |
| `devices:read` | 设备列表/路由/流、设备任务列表/流、DSH deviceHub 只读信息。 | 中 |
| `devices:write` | 设备路由、配对、改名、撤销、轮换、设备任务取消。 | 高 |
| `updates:read` | client release 列表、更新状态、更新审计。 | 低 |
| `updates:write` | 刷新 release、发起/取消设备更新。 | 高 |
| `workspace:read` | workspace 元数据、`workspaceFiles` 读/搜索/stat/changes、目录选择只读、office 预览。 | 中 |
| `workspace:write` | workspace 创建/改名/删除/初始化/归档/置顶、目录创建、office 生成、forgePanel。 | 高 |
| `memory:read` | memory/experience/episode 导出与列表。 | 中 |
| `memory:write` | memory/experience/episode forget、backfill。 | 高 |
| `permissions:read` | 设备权限 pending/requests/grants/usage/stream。 | 中 |
| `permissions:write` | 设备权限 answer/cancel/revoke。 | 高 |
| `settings:read` | settings 读取、插件/市场/inventory/事件、MCP、connectors、skills 列表。 | 中 |
| `settings:write` | settings 更新、插件安装/卸载/启停/升级、市场索引、MCP 重启、connector 保存。插件安装等价于宿主机代码执行。 | 高 |
| `terminal` | `terminal/*` 终端创建、attach、watch、关闭等。 | 高 |
| `credentials:read` | `credentials/describe`（只返回安全摘要）。 | 高 |
| `credentials:write` | `credentials/set`、`unset`。 | 高 |
| `admin` | Gateway 的会话管理、域策略（`/_astronexus/domains/*`）、account/deviceHub requestLogout/remoteConnection/remoteAccess/appCast 等系统级管理。**不隐含**其他 scope，也不能创建配对码或批准提权。 | 高 |
| `owner` | 兼容通配；现有 owner token 和 ownerSecret/launchToken 登录。仅 owner 可显式配对；**不能通过提权获得**。 | 最高 |

默认配对：`["chat"]`。高危 scope（上表“高”与“最高”）不得进入 `pairing.defaultScopes`；owner 显式创建配对码时可以选，但 UI 应二次确认。alpha.5 不做预设 UI，`chat` 是唯一默认。

### 3.3 RPC / mux 映射

以下为代表性映射；完整表以 manifest 为准。`*` 为现有 allowlist 通配。

| Scope | `/api/*`（HTTP 与 mux `open`） |
|---|---|
| `chat` | `session/*`、`commands/*`、`models/*`、`llm/*`、`agentPresets/*`、`subagents/*`、`agentTeams/setEnabled`、`messageFeedback/*`、`sessionFeedback/record`、`userQuestions/*`、`toolResults/watch`、`permissionPresets/catalog`、`job/*`、`goals/*`、`schedule/*`、`fileUploads/upload`、`fileReferences/list`、`file`、`skills/list`、`$events`、`$events/result`、`actionCards/act`、`speech/*`、`readAloud/*`、`web/listProviders`、`cotTranslation/*`、`sessionStatus/*`、`sessionAutoResume/*`、`sessionReferenceResolver/*`、`frameForwarding/*` |
| `sessions:read` | `session.export`（HTTP 下载；不是 RPC 方法） |
| `devices:read` | `deviceHub/list`、`deviceHub/presence`、`deviceHub/reportBrowserDetails`、`deviceHub/reportRecognition` |
| `workspace:read` | `workspace/follow`、`workspaceFiles/list`、`workspaceFiles/read`、`workspaceFiles/readBytes`、`workspaceFiles/search`、`workspaceFiles/stat`、`workspaceFiles/changes`、`file`、`fileReferences/list`、`directoryPicker/list`、`directoryPicker/pick`、`officePreview/*`、`skills/list` |
| `workspace:write` | `workspace/create`、`workspace/rename`、`workspace/delete`、`workspace/initializeDefault`、`workspace/archiveSession`、`workspace/unarchiveSession`、`workspace/pinSession`、`workspace/unpinSession`、`workspace/archiveAllSessions`、`workspace/insertBefore`、`workspace/insertSessionBefore`、`directoryPicker/createDirectory`、`officeKit/*`、`forgePanel/*` |
| `settings:read` | `settings/describe`、`pluginManager/listBundles`、`pluginManager/listPlugins`、`pluginManager/inspect`、`pluginManager/listVersions`、`pluginManager/registries`、`pluginManager/readBundleDetail`、`pluginManager/listVersionExemptions`、`pluginMarket/listIndexes`、`pluginMarket/search`、`pluginMarket/readEntryDetail`、`pluginInventory/list`、`pluginEvents/follow`、`pluginRecommendations/describe`、`pluginRegistryProbe/fastest`、`mcpManager/watch`、`connectors/watchServers`、`connectors/scanImports`、`productAnalytics/*`、`deepseekChatImport/*`、`skills/list` |
| `settings:write` | `settings/update`、`settings/mutate`、`settings/replace`、`settings/openSettingsDocument`、`pluginManager/installBundle`、`pluginManager/removeBundle`、`pluginManager/setBundleEnabled`、`pluginManager/setPluginEnabled`、`pluginManager/updateBundle`、`pluginManager/cancelInstall`、`pluginManager/waitForInstall`、`pluginManager/setVersionExemption`、`pluginMarket/setIndexes`、`mcpManager/probe`、`mcpManager/restart`、`connectors/saveServer`、`connectors/removeServer`、`connectors/setServerEnabled`、`connectors/importServers`、`connectorAccounts/*` |
| `terminal` | `terminal/*` |
| `credentials:read` | `credentials/describe` |
| `credentials:write` | `credentials/set`、`credentials/unset` |
| `admin` | `account/*`、`deviceHub/requestLogout`、`remoteConnection/*`、`remoteAccess/*`、`appCast/*` |
| `owner` only | `dynamicCordisRunner/*`、`cuaAccess/*`、`desktopFiles/*`、`liveshareShares/*`，以及所有未映射端点 |

`sessions:write`、`updates:read`、`updates:write`、`memory:read`、`memory:write`、`permissions:read` 只映射 owner routes；`sessions:read` 还映射上表的 `session.export`；DSH 权限预设由产品锁定（`core/patches/0010-lock-permission-presets.patch`）：`permissionPresets/set` 不映射任何客户端 scope（仅 owner 且服务端拒绝），`permissionPresets/catalog` 仍为 `chat` 只读。

### 3.4 Owner route 映射

| Scope | `/_astronexus/*` |
|---|---|
| `chat` | `brand`、`brand/asset/*` |
| `sessions:read` | `sessions/list`、`sessions/audit`、`sessions/export` |
| `sessions:write` | `sessions/archive`、`sessions/unarchive`、`sessions/delete` |
| `devices:read` | `devices/list`、`devices/stream`、`devices/routes`、`tasks/list`、`tasks/stream`、`tasks/get` |
| `devices:write` | `devices/route`、`devices/pair`、`devices/rename`、`devices/revoke`、`devices/rotate`、`tasks/cancel` |
| `updates:read` | `devices/client-releases`、`devices/update-status`、`devices/update-audit` |
| `updates:write` | `devices/client-releases-refresh`、`devices/update`、`devices/update-cancel` |
| `memory:read` | `memory/export`、`memory/experience/export`、`memory/episode/export`、`memory/episode/list` |
| `memory:write` | `memory/forget`、`memory/experience/forget`、`memory/episode/forget`、`memory/backfill` |
| `permissions:read` | `permissions/pending`、`permissions/requests`、`permissions/grants`、`permissions/usage`、`permissions/stream` |
| `permissions:write` | `permissions/answer`、`permissions/cancel`、`permissions/revoke` |
| `admin` | `domains`、`domains/list`、`domains/sessions`、`domains/resolve` |
| `owner` only | 所有未映射 owner routes |

`executor/*` 仍然永久拒绝，不因 scope 改变。

### 3.5 与 push 的关系

`/client/push/register`、`/client/push/unregister`、`/client/push/subscriptions` 是**按 `sid` 的自助端点**：任何已认证 session 只能管理自己的订阅，不需要额外 scope，也不能读写其他 session 的订阅。推送只表示“需要 owner 注意”，不携带内容；唤醒后仍按当前 scopes 调 API。这样默认 `chat` 的 Android 才能注册审批/任务推送，而不必为了推送拿到 owner scope。

[57](57-client-gateway-push.md) 中“push 管理归 owner scope”是 scopes 之前的简化，建议后续改为“按 session 自助”；若 owner 要禁止某 client 的 push，撤销该 session 或关闭 push 配置。`/client/push/*` 不进入 relay/mux，也不受 scope 映射影响。

## 4. Token / session 绑定

### 4.1 字段

| 位置 | 新增/变更 | 规则 |
|---|---|---|
| 配对码（`agp_...`） | `scopes`、`label` | 由创建者写入；`scopes` 非空、去重、排序；`label` 可选、≤64 字符；`GET /client/auth/pairing` 返回，code/hash 仍不返回。QR payload 不变（仍只带 code 与 gateway）。 |
| 登录 | 响应增加 `scopes`、`sessionId` | 配对码登录继承码上 scopes；ownerSecret/launchToken 登录为 `["owner"]`。登录请求**不接受** `scopes`。 |
| 刷新 | 响应增加 `scopes`、`sessionId` | 复用同一 session，不新建 session；scopes 取 session 当前值；不延长提权 grant 的到期时间。刷新请求**不接受** `scopes`。 |
| access token | payload 增加 `scopes` | 快照；授权判断仍以 session 实时 scopes 为准。新 token 必带 `sid`。 |
| refresh token | 无变化 | 仍只关联 `sessionId`；scopes 不放在 refresh token 上。 |
| session（`ags_...`） | `scopes`、`label`、提权 grant 引用 | 基础 scopes；缺失时按 `owner`（兼容旧 session）。 |
| `/client/auth/me` | 返回 `sessionId`、有效 `scopes`、`elevations` | `scopes` 为 base ∪ 未过期 grant；旧 owner 仍返回 `["owner"]`。 |

当前没有独立的 client id；Gateway 以 `sid`（`ags_...`）作为 client 身份，refresh 轮换不改变 `sid`，push 订阅也按 `sid` 绑定（见 [57](57-client-gateway-push.md)）。`label` 只是审计/UI 显示名，不是安全边界；同一设备重新配对会产生新 session。

`ownerSecret`/`launchToken` 是 owner bootstrap，不是 Android/client-ui 的日常凭据；用它们登录会得到 owner session。客户端应使用 owner 创建的配对码。

### 4.2 绑定规则

1. owner 创建配对码时选择 scopes；client 登录时不能增减。配对码是 owner 的显式授权动作，admin 不能创建。
2. `owner` 配对码只能由 owner-scoped 创建者显式创建，且 scopes 必须正好是 `["owner"]`；不能作为默认值，不能由 admin 创建。
3. 配对端点只认 `owner`；会话列表/撤销需要 `admin` 或 `owner`；普通 client 只能用 `logout` 撤销自己。admin 不能修改/撤销 owner-scoped session，`{all:true}` 只认 `owner`。
4. 登录和刷新如果带 `scopes` 字段，返回 `400 gateway/scope-not-requestable`；不存在“客户端在登录/刷新时顺便加 scope”的路径。
5. scope 的来源只有三种：owner 创建的配对码（新 session）、owner 更新 session 基础 scopes、owner 批准提权。登录/刷新不能新增；除此之外一律不扩大。
6. 旧数据兼容：token 无 scopes、session 无 scopes、配对码无 scopes，均按 `["owner"]`。若 session 有显式 scopes，即使旧 access token 没带 scopes，也以 session 为准，不能凭旧 token 恢复 owner。

## 5. 提权（elevation）

### 5.1 流程

1. client 用当前 session 调 `POST /client/auth/elevation/request`，提交需要的 scopes 与可选 `reason`。请求不能包含 `owner`、未知 scope 或已持有的 scope；创建 `age_...` pending 记录，默认 10 分钟过期。
2. owner 通过 Gateway owner API（或未来的 owner 审批界面）看到 pending；owner 必须使用 owner-scoped 会话，且不能是请求者 session。仅 admin（不含 owner）不能批准提权。
3. owner 调 `POST /client/auth/elevation/approve`，可批准请求的子集；服务端签发 `agg_...` grant，默认 15 分钟、最长 1 小时（配置），绑定请求者 session。批准后有效 scopes 立即变化。
4. 请求者通过 `GET /client/auth/me` 或 `GET /client/auth/elevation` 发现新 scopes；不必重新登录。access token 的 scopes 快照可以滞后，授权不会滞后。
5. owner 可 `deny`、`revoke`；请求者可撤销自己的 grant。pending 过期、grant 过期、session 撤销都会自动失效。

持久授权不走提权：owner 应更新 session 基础 scopes 或重新签发带 scopes 的配对码。alpha.5 的提权只做临时 grant。

### 5.2 端点（草案）

| 方法 | 路径 | 鉴权 | 请求 | 响应 |
|---|---|---|---|---|
| POST | `/client/auth/elevation/request` | 当前 session | `{scopes, reason?}` | `{ok, request:{id, scopes, status, expiresAt}}` |
| GET | `/client/auth/elevation` | 当前 session 看自己的；owner 看全部 | `?status=pending` 可选 | `{ok, requests:[...], grants:[...]}`，仅元数据 |
| POST | `/client/auth/elevation/approve` | `owner`，且非请求者 session | `{id, scopes?, durationSeconds?}` | `{ok, request, grant:{id, scopes, expiresAt}}` |
| POST | `/client/auth/elevation/deny` | `owner` | `{id}` | `{ok, request}` |
| POST | `/client/auth/elevation/revoke` | `owner` 或请求者 session | `{id}` | `{ok, revoked:true}` |

`reason` 只用于 owner 展示，限长、按纯文本处理、不写审计、不参与任何判断。请求/批准/拒绝/撤销/过期都写审计，记录 request id、session id、scopes、actor 与结果，不记录 token 或 reason。

### 5.3 防 prompt injection

- 提权端点在 `/client/auth/*`，不进入 DSH RPC allowlist，也不进入 `remote.mux`；模型/工具面不能通过 `/api/*` 或 `/_astronexus/*` 调用。
- 批准只认 owner 凭证，且要求独立的 owner 会话；请求者 session 不能批准自己。即使模型通过 prompt injection 让 client 发出了提权请求，也只能得到一条 pending，不能自动批准。
- 不得把提权请求做成模型可见的 `userQuestions/answer` 或普通审批瀑布；不得提供“通知里直接批准”的 action。若将来接 DSH Web 审批框，必须是 Gateway 自己的 owner-facing 审批入口，由 owner 登录态调用同一 owner API，不经过模型工具。
- 审批界面必须显示请求来源（session/label）、当前 scopes、请求 scopes、到期时间和 request id；`reason` 只作为不可信文本展示，不做 HTML 注入，不作为自动批准依据。

### 5.4 与 DSH 审批框的关系

alpha.5 只提供 Gateway owner API，不改 DSH Web UI。alpha.6 如果 DSH `0.3.0-rc.4` 有稳定的 owner 审批扩展点，再接 DSH Web 审批框；接入必须由服务端调用 Gateway owner API，并满足 §5.3。没有稳定扩展点就继续用 Gateway owner API，不能用注入 `userQuestions` 的方式模拟。DSH Web 如何取得 Gateway owner 凭证（ownerSecret 登录、短期审批 token、还是受控的 DSH owner cookie 校验）是 alpha.6 前必须定的问题。

## 6. 撤销、轮换与会话交互

- **session 撤销**：access/refresh 立即失效，relay 拒绝；该 session 的 pending 提权取消、active grant 删除；按 [57](57-client-gateway-push.md) 清理该 session 的 push 订阅。`revokeAll`/`logout {all:true}` 同时清空所有 session、grant、pending 和 epoch。
- **基础 scopes 收窄**：立即生效（session 实时判断）；被移除 scope 对应的 active grant 删除，包含该 scope 的 pending 请求取消。收窄不需要等 access token 过期。
- **refresh 轮换**：保持 session 与 scopes，不创建新 session；不延长 grant 的 `expiresAt`。refresh token 被撤销/重放时仍按现有逻辑拒绝。
- **签名密钥轮换**：沿用现有行为：旧 access 签名失效，state fingerprint 变化清空 refresh/session/pairing；同时清空 elevation 请求与 grant。旧 token 全部失效。
- **配对码撤销**：只阻止该码继续登录；已由它创建的 session 不受影响，需单独撤销 session。已使用码撤销仍返回 `revoked:false`。
- **批准者撤销**：grant 记录 `approvedBySessionId`；批准者 session 被撤销，或批准者 scopes 收窄到不再包含该 grant 时，相关 grant 一并撤销。避免授权比批准者的授权活得更久。
- **旧 owner token**：没有 scopes 的 token、session、配对码继续是 owner；旧 session 被撤销时按现有逻辑失效。迁移期间不强制改签。
- **降级**：旧版本 Gateway 不认识 scopes，会把所有 token 当 owner；grant 也可能残留在 state 中但新代码只对 active session 计算。若不能接受降级后短暂放宽，降级前先 `logout {all:true}` 或轮换签名密钥。

## 7. API 契约变更

### 7.1 变更的端点

| 端点 | 变更 |
|---|---|
| `POST /client/auth/login` | 响应增加 `scopes`、`sessionId`；不接受 `scopes` 请求字段。 |
| `POST /client/auth/refresh` | 响应增加 `scopes`、`sessionId`；不接受 `scopes` 请求字段；不新建 session。 |
| `GET /client/auth/me` | 增加 `sessionId`、有效 `scopes`、`elevations`（`[{id, scopes, expiresAt}]`，可为空）。 |
| `POST /client/auth/pairing` | 需要 `owner`；请求可带 `{scopes?, label?}`；响应 `pairing` 增加 `scopes`、`label`；无 scopes 时用默认 `["chat"]`。 |
| `GET /client/auth/pairing` | 需要 `owner`；元数据增加 `scopes`、`label`。 |
| `POST /client/auth/pairing/revoke`、`DELETE /client/auth/pairing/<id>` | 需要 `owner`；其余不变。 |
| `GET /client/auth/sessions` | 需要 `admin`/`owner`；元数据增加 `scopes`、`label`。 |
| `POST /client/auth/sessions/revoke`、`DELETE /client/auth/sessions/<id>` | 需要 `admin`/`owner`；admin 不能撤销 owner-scoped session；`{all:true}` 只认 `owner`。 |
| `POST /client/auth/logout` | 撤销自己仍是任意已认证 session；`{all:true}` 只认 `owner`。 |
| 新 `POST /client/auth/sessions/scopes` | 需要 `owner`；`{id, scopes}`；设置基础 scopes（含 `["owner"]`）；收窄立即生效并按 §6 清理 grant/pending。 |
| `/client/push/register`、`/unregister`、`/subscriptions` | 不需要额外 scope；按 `sid` 自助管理自己的订阅（见 §3.5）。 |

### 7.2 新增提权端点

见 §5.2。`elevation.enabled` 默认 `false`；关闭时请求端点返回 `403 gateway/elevation-disabled`，其余端点不可用或同样拒绝。alpha.5 如需交付，只做 owner API，不做 UI/push。

### 7.3 错误码

沿用 `{ "ok": false, "error": { "code": "...", "message": "..." } }`；错误对象可增加 `requiredScopes`（仅 scope 名，不含任何凭证）。

| HTTP | code | 场景 |
|---|---|---|
| 400 | `gateway/invalid-scope` | 未知/非法 scope、空列表、超过数量限制。 |
| 400 | `gateway/scope-not-requestable` | 登录/刷新带 scopes；请求已持有 scope；owner 请求提权等。 |
| 403 | `gateway/insufficient-scope` | 已认证但缺少端点所需 scope；`requiredScopes` 可给出所需集合。 |
| 403 | `gateway/owner-scope-required` | owner-only 操作，或 admin 试图管理 owner-scoped session。 |
| 403 | `gateway/elevation-disabled` | 提权未启用。 |
| 403 | `gateway/elevation-self-approval` | 批准者与请求者 session 相同。 |
| 404 | `gateway/elevation-not-found` | 未知 request/grant id。 |
| 409 | `gateway/elevation-not-pending` | 请求已批准/拒绝/过期，不能再次决定。 |
| 429 | `gateway/rate-limited` | 提权请求/批准/撤销超限。 |

原有 `gateway/path-denied` 保留给“全局 allowlist 不允许”；`gateway/unauthorized`、`token-expired`、`token-revoked`、`invalid-refresh-token` 不变。mux 的 scope 失败沿用 `1008` 关闭，reason 用 `insufficient-scope`；审计写 `ws.denied`，包含 session id 与 required scope。

### 7.4 审计与状态

- `auth.login`/`auth.refresh`/`pairing.create`/`pairing.use` 增加 `scopes`、`sessionId`；`relay.forward`/`relay.denied`/`ws.open`/`ws.denied` 增加 `sessionId` 与命中/所需 scope；新增 `session.scope.update`、`elevation.request`、`elevation.approve`、`elevation.deny`、`elevation.revoke`、`elevation.expire`。
- state 增加 `sessions[].scopes`、`sessions[].label`、`pairingCodes[].scopes`、`pairingCodes[].label`、`elevationRequests`、`elevationGrants`。保持 `version: 1` 的**加字段**方式，缺失按 legacy owner；可选字段类型错误时 activation 失败关闭，不要静默猜测。grant/request 的保留期可沿用 session 的 7 天清理窗口。

## 8. 迁移与兼容

- 不改变现有 `rpcAllowlist`/`ownerRouteAllowlist` 的配置语义；scope 映射只对“有显式 scopes 的新 token/session”生效。现有 owner token、旧 session、旧配对码继续拥有全部能力。
- 新配对码默认 `["chat"]`，因此升级后**新签发**的配对码不再默认是 owner。owner 若需要管理端，应显式创建带 `admin`/其他 scopes 的码，或使用 ownerSecret/launchToken 登录。旧的已配对 session 不受影响。
- 旧 Android/client-ui 若调用 admin 端点，升级后会收到 `403 gateway/insufficient-scope` 或 `gateway/owner-scope-required`；客户端应读取 `/me` 的 scopes 并提示 owner 重新配对/提权。这是有意的权限收紧，应在发布说明中写明。
- 降级风险：旧 Gateway 忽略 scopes，所有 token 重新成为 owner。部署应固定版本；若必须降级，先撤销全部 session 或轮换签名密钥。state 的加字段不阻止旧版本读取，但旧版本不会执行 scope 限制。
- 建议新增但默认兼容的配置：

```yaml
pairing:
  defaultScopes: [chat]        # 非空；禁止 owner 和高危 scope
elevation:
  enabled: false               # alpha.5 默认关闭
  requestTtlSeconds: 600
  grantTtlSeconds: 900
  maxGrantTtlSeconds: 3600
```

`pairing.defaultScopes` 在 activation 时校验，出现 `owner` 或高危 scope 直接拒绝启用，避免配置失误把默认码变成管理员码。

## 9. 安全测试

建议新增/扩展 `plugin-cloud/client-gateway/tests/`：

- **绑定**：带 scopes 的配对码登录后 session/access token scopes 一致；refresh 保持 scopes；登录/刷新带 `scopes` 被拒；旧 token/session/pairing 无 scopes 时仍为 owner；session 显式 scopes 优先于旧 token 缺失。
- **强制**：`chat` token 可调 `session/list`、`session/prompt`、`userQuestions/answer`、`file`，不可调 `terminal/create`、`settings/update`、`pluginManager/installBundle`、`credentials/set`、`/_astronexus/permissions/answer`、`/_astronexus/memory/forget`；`owner` 全通过；未知 scope fail closed；全局 allowlist 之外的路径仍先返回 `path-denied`。
- **mux**：握手成功不代表可 `open` 任意流；`chat` 的 `open session/list` 通过，`open terminal/create` 以 1008 关闭并审计；`$events/result` 仍拒绝。
- **push**：默认 `chat` session 可注册/列出/注销自己的订阅，不能操作其他 session 的订阅；撤销 session 清掉其订阅；push 端点不因 scope 变化而可读其他能力。
- **配对委派**：无 scopes 默认 `chat`；chat/admin token 不能创建配对码；owner 显式 `["owner"]` 可创建；`["owner","chat"]` 被拒；owner 创建带 scopes 的码后登录只能得到这些 scopes。
- **管理面**：非 admin/owner 的 scoped token 不能列出/撤销会话或 `logout all`；admin 可撤销普通 session，不能撤销 owner session；`all` 只认 owner；自身 logout 始终可用。
- **提权**：请求→owner 批准→立即生效→TTL 过期；owner 可批准子集、拒绝、撤销；请求者不能自批；仅 admin 不能批；重复决定 409；请求 `owner`/未知/已持有 scope 被拒；reason 超长/含 HTML 不影响状态；审计无 token/reason。
- **防注入**：`/api/client/auth/elevation/approve`、`/_astronexus/elevation/*` 不可达；用 chat token 调 `userQuestions/answer` 不会产生 grant；模型无法通过 relay/mux 调用提权端点。
- **撤销/轮换**：撤销 session 清 pending/grant；收窄 scope 立即拒绝旧 access；grant 过期不因 refresh 延长；批准者撤销后其批准 grant 失效；签名密钥轮换清空 elevation；旧 owner 行为不变。
- **契约/泄漏**：所有 403/409 错误是安全 envelope，`requiredScopes` 只含 scope 名；audit/response/state 不含 access/refresh token、owner secret、DSH cookie、设备 token；`/me` 不返回 refresh token。
- **manifest**：每个 scope 映射引用的 DSH 方法都在 rc.4 inventory 内；allowlist 示例中的每个方法都有 scope 映射或明确 owner-only；映射不包含 `owner` 提权；配置默认值校验拒绝高危默认。

## 10. 分阶段建议

### alpha.5（后端最小实现，不做 UI）

必须：

1. scope 目录、静态映射与 manifest/校验测试；
2. session/pairing/token scopes 字段，默认 `chat`，旧数据 owner 兼容；
3. HTTP relay + mux `open` 强制；错误码与审计；
4. 配对端点 owner-only；会话端点 admin/owner 门禁；配对码 scopes 校验（默认 `chat`、`owner` 显式）；
5. `/me`、login/refresh 响应与 session/pairing 元数据；
6. 回归测试，尤其是旧 owner token 与 allowlist 行为不变。
7. push 端点保持按 `sid` 自助；`chat` session 可注册推送，不要求 owner scope。

可选（按剩余时间）：`sessions/scopes` 与提权 owner API；默认 `elevation.enabled=false`，无 owner UI/push/DSH 审批框。若时间不足，提权只冻结本文契约，端点放到 alpha.6。不得为了做提权而破坏现有 owner token 或把提权入口放进 DSH RPC。

### alpha.6

- 开启提权，补 DSH Web 的 owner 审批入口（先定 owner 认证方式）与 client-ui/Android 的 scopes/elevation UI；
- push 增加 `scope.elevation.requested`（无内容，点击后解锁并走 owner API，不在通知里直接批准）；同步更新 [57](57-client-gateway-push.md) 的事件表；
- DSH Web 配对/客户端管理 UI：创建码时选 scopes、显示高危提示、列出 session scopes 与 grant、收窄/撤销；
- 预设（Android companion、client-ui、admin console）、持久 scope 更新、按 scope 的限流与审计保留策略；
- 重新评估是否把 `permissions` 拆成会话内 `approvals` 与设备 `permissions`，以及把 `settings:write` 的插件安装/`terminal`/`credentials` 收紧为 owner-only。

## 11. 开放问题

1. 是否允许 owner 显式创建 `["owner"]` 配对码？本文建议允许（保持迁移与全权管理端），但必须显式、非默认、仅 owner 可创建。
2. DSH Web 的 owner 如何取得 Gateway owner 凭证来批准提权：ownerSecret/launchToken 登录、短期审批 token，还是受控的 DSH owner cookie 校验？alpha.6 前必须定。
3. DSH `0.3.0-rc.4` 是否有稳定的 owner 审批扩展点；没有的话 DSH 审批框继续后置，不能通过注入 `userQuestions` 模拟。
4. 会话内审批（`userQuestions/answer`）是否继续归 `chat`，还是拆出独立 `approvals` scope？Android 默认需要能审批，但设备权限授予（`/_astronexus/permissions`）应保持独立。
5. scope 是能力级，不是按 session/workspace 的资源 ACL；单 owner 下任何 chat client 仍可读所有会话。是否需要资源级 token，还是接受现状？
6. 临时提权是否足够？持久授予是否只允许 owner 改 session base scopes/重新配对，还是需要“永久提权”模式？
7. `admin` 范围是否过大（Gateway 会话管理 + domains + account/remoteConnection）？是否拆成 `clients` 与 `system`，以及是否允许 admin 创建受限配对码（本文建议 owner-only）？
8. 插件安装、`terminal`、`credentials:write` 等“等价于宿主机代码执行”的能力是否永远不能进配对码，只能 owner 登录使用？
9. 默认预设：Android companion 是否只给 `chat`，还是加 `workspace:read`/`updates:read`；client-ui 的默认集合是什么？
10. 提权/审计的限流阈值、保留期和 state 清理策略；多实例部署时这些状态如何共享。
11. push 订阅是否按 session 自助（本文建议，见 §3.5）还是维持 57 原文的 owner scope；若要求 owner，默认 `chat` 的 Android 将无法注册审批/任务推送。
