# 59 · Client Gateway 配对与客户端管理 UI 计划

> 状态：Phase 1 已实现（cloud 0.3.1，2026-12-29）；Phase 2/3 未开始。2027-01-01 起 client scopes/elevation 已退役，配对始终签发用户/owner token（[58](58-client-gateway-scopes.md) 仅作历史记录）。依据：[55 · Client Gateway](55-client-gateway.md)、[56 · Android 客户端接入计划](56-Android客户端接入计划.md)、[58 · Client Gateway scopes 与提权设计（历史）](58-client-gateway-scopes.md)、[36 · 设备侧权限申请通道](36-设备侧权限申请通道设计.md)。

## 1. 结论

- **配对与客户端管理是 Web UI 的永久页面**，不是一次性弹窗。入口长期存在于 DSH Web UI；`client-ui` 之后做同样的永久页面。
- **Android 只输入 pairing code**，不创建、不管理配对码，也不提供手机权限面板或独立的 API 权限设置。
- **配对码由已经登录 Web UI 的用户创建**，使用 Web UI 的登录态，不要求部署方的 owner secret / launch token，也不要求手机用户是“掌控这个网站的人”。
- **权限统一使用 Web UI 已有的权限设计**（docs/36 + `plugin-cloud/permission` + Web 权限面板）；不在 Android/API 侧另起一套手机权限或 API 权限模型。
- **“永久态”指页面和已配对客户端列表长期存在**；配对码本身仍是短时、一次性（默认 300 秒），不是永久凭据（已确认；不提供永久配对码）。

## 2. 页面与能力

### Web UI（先做）

位置：DSH Web UI 侧栏“AstroNexus 工作区”全局面板的“Gateway 配对”页签（永久页面；2027-01-01 起从 Settings 移入工作区）。

- 生成配对码：标签、用途、过期时间；Web UI 配对页始终创建用户/owner token（手机 App 完整/最高权限），不暴露任何 scope 选择。Gateway 自己的 `/client/auth/pairing` 同样始终签发用户/owner token，不再有 `chat` 默认。
- 展示 code 与 `qrPayload`（仅创建时一次）；复制；过期提示。
- 列出活动配对码元数据（不返回 code/QR/hash）；撤销。
- 列出已配对客户端/session 元数据（label、createdAt/lastSeen、状态；`scopes` 仅兼容展示）；撤销。
- 权限、设备、任务等管理链接回现有 Web UI 权限/设备页面，不复制另一套权限 UI。

### client-ui（后续）

- 做与 Web UI 相同的永久页，使用 Gateway owner cookie/bearer。
- 复用同一套 API 与交互；不重新设计权限模型。

### Android

- 只保留 Gateway 登录页的 Pairing code 输入。
- 不提供配对码创建、客户端列表、设备权限面板、API scope 选择。
- 在 Web UI 配对页落地前，0.1.0 里已有的 owner secret/launch token 输入只作为部署方应急入口；不作为正常配对要求，后续从登录页移除。

## 3. 认证与 API

现有 Gateway 端点继续保留（独立客户端使用）：

- `POST /client/auth/pairing`（创建；返回 code/QR，仅一次）
- `GET /client/auth/pairing`（列表元数据）
- `POST /client/auth/pairing/revoke`
- `GET /client/auth/sessions`、`POST /client/auth/sessions/revoke`

Web UI 使用 DSH Web 同源管理接口（Phase 1 已实现，cloud 0.3.1）：

| 方法 | 路径（DSH Web，owner 登录态） | 说明 |
|---|---|---|
| GET | `/_astronexus/client-gateway/status` | 配对码有效期、兼容默认 scopes 字段（固定 `["owner"]`）、Gateway 地址（只读） |
| GET | `/_astronexus/client-gateway/pairing` | 列出配对码元数据（不含 code/QR/hash） |
| POST | `/_astronexus/client-gateway/pairing` | 创建配对码；只接受可选 `label`，不接受 scopes |
| POST | `/_astronexus/client-gateway/pairing/revoke` | 撤销配对码（`{id}`） |
| GET | `/_astronexus/client-gateway/sessions` | 列出已配对客户端会话元数据 |
| POST | `/_astronexus/client-gateway/sessions/revoke` | 撤销单个会话（`{id}`）或全部（`{all:true}`） |

- 认证：DSH Web owner 登录态；路由 `auth: required`，处理函数再要求 owner principal；不要求部署方 owner secret/launch token。
- 变更请求必须是 `application/json`；创建/撤销都写 Gateway 的 `audit.jsonl`，`auth` 记为 `dsh-owner-session`。
- 配对码仍短时、一次性；列表/审计不返回 code/QR/hash；创建和撤销都写审计。
- 创建不接收 scopes；Web UI 同源管理接口与 Gateway 自有 `/client/auth/pairing` 都始终签发用户/owner token。页面只读展示兼容字段，不提供 scope 选择。
- `qrPayload` 的 `gateway` 取 `pairing.gatewayUrl`；未配置时取 Gateway 监听地址（bind host + port）；bind 为通配地址时优先取第一个 `allowedHosts`，再退回 DSH Web 请求主机名。反向代理/端口映射场景应设置 `CLIENT_GATEWAY_PAIRING_GATEWAY_URL`。
- `client-ui` 之后使用 Gateway 用户 cookie/bearer；cookie 写操作继续要求 allowed Origin + CSRF。同源管理接口也可经 Gateway 的 owner-route allowlist 转发。

实现位置：`plugin-cloud/client-gateway/lib/management.js`（同源路由）、`plugin-cloud/ui/lib/client.js`（工作区 Gateway 配对分区）、对应测试。

## 4. 权限设计

- 设备侧权限继续使用 Web UI 的既有设计：`docs/36` 的“永久 / 单次 / 本任务 / 段落 / 拒绝”授予、`plugin-cloud/permission` 存储和 Web 权限面板。
- Android 不再实现 `DevicePermissionScreen`、`GatewayOwnerApi` 的 permissions 调用、`GatewaySession.scopes` 或单独的 API 权限 UI。
- Gateway 的 client scopes/elevation 已退役（docs/58 仅作历史记录）；不再有 API scope 授权或 scope 选择。Web UI 配对页固定给手机用户/owner token；设备侧权限继续走 docs/36 与 docs/60。

## 5. 阶段

1. **Phase 0**：已完成（本计划；删除 Android/计划里重复的手机权限、API 权限和配对 UI 设计）。
2. **Phase 1**：已完成（cloud 0.3.1）：Web UI 永久配对/客户端管理页；DSH Web 同源 owner 管理接口；生成/QR payload/列表/撤销/客户端撤销。
3. **Phase 2**：client-ui 做同一页；Android 登录页收敛为 Pairing code only。
4. **Phase 3**：QR 图片渲染/扫码、推送订阅管理（按需）。

## 6. 待确认

1. 已定：Web UI 使用 Gateway 插件在 DSH Web 的同源接口（不是 owner-session 交换）。
2. 已定：“永久态”指永久页面/客户端列表；配对码仍 300 秒、一次性。
3. 已定（2026-12-31）：Web UI 配对页固定 `owner`（手机拥有永久最高权限，不逐次提权）；2027-01-01 起 client scopes/elevation 退役，不再设计非 owner 手机的 API scope preset。
4. 未定：二维码图片渲染与扫码；Phase 1 展示 `qrPayload` 文本，Android 扫码后置 Phase 3。

## 7. 已知问题（2026-12-31，Android 0.1.0 实测反馈）

- 已修复（2026-12-31）：Web UI 配对页创建 `owner` 配对码；App 获得完整/最高权限。此前默认 `chat` 会导致 App 的 `workspace/follow` 被关、Settings / Workspace / Terminal / Account 403；现在两个配对入口都固定用户/owner token。
- 0.1.0 还包含旧的手机权限面板/API 权限字段；0.1.1 已发布并移除。
