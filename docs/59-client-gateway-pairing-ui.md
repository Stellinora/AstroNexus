# 59 · Client Gateway 配对与客户端管理 UI 计划

> 状态：计划（2026-12-29）。先写计划，不实现。依据：[55 · Client Gateway](55-client-gateway.md)、[56 · Android 客户端接入计划](56-Android客户端接入计划.md)、[58 · Client Gateway scopes 与提权设计](58-client-gateway-scopes.md)、[36 · 设备侧权限申请通道](36-设备侧权限申请通道设计.md)。

## 1. 结论

- **配对与客户端管理是 Web UI 的永久页面**，不是一次性弹窗。入口长期存在于 DSH Web UI；`client-ui` 之后做同样的永久页面。
- **Android 只输入 pairing code**，不创建、不管理配对码，也不提供手机权限面板或独立的 API 权限设置。
- **配对码由已经登录 Web UI 的用户创建**，使用 Web UI 的登录态，不要求部署方的 owner secret / launch token，也不要求手机用户是“掌控这个网站的人”。
- **权限统一使用 Web UI 已有的权限设计**（docs/36 + `plugin-cloud/permission` + Web 权限面板）；不在 Android/API 侧另起一套手机权限或 API 权限模型。
- **“永久态”指页面和已配对客户端列表长期存在**；配对码本身仍是短时、一次性（默认 300 秒），不是永久凭据。如果“永久态”是指永久有效的配对码，需要另行确认安全取舍。

## 2. 页面与能力

### Web UI（先做）

位置：DSH Web UI 设置/连接区域的永久“Gateway 客户端与配对”页。

- 生成配对码：标签、用途、过期时间；不暴露 Gateway 的 `owner`/`chat` scope 选择，权限由 Web UI 现有权限设计决定。
- 展示 code 与 `qrPayload`（仅创建时一次）；复制；过期提示。
- 列出活动配对码元数据（不返回 code/QR/hash）；撤销。
- 列出已配对客户端/session 元数据（label、scopes、createdAt/lastSeen、状态）；撤销。
- 权限、设备、任务等管理链接回现有 Web UI 权限/设备页面，不复制另一套权限 UI。

### client-ui（后续）

- 做与 Web UI 相同的永久页，使用 Gateway owner cookie/bearer。
- 复用同一套 API 与交互；不重新设计权限模型。

### Android

- 只保留 Gateway 登录页的 Pairing code 输入。
- 不提供配对码创建、客户端列表、设备权限面板、API scope 选择。
- 在 Web UI 配对页落地前，0.1.0 里已有的 owner secret/launch token 输入只作为部署方应急入口；不作为正常配对要求，后续从登录页移除。

## 3. 认证与 API

现有 Gateway 端点可继续使用：

- `POST /client/auth/pairing`（创建；返回 code/QR，仅一次）
- `GET /client/auth/pairing`（列表元数据）
- `POST /client/auth/pairing/revoke`
- `GET /client/auth/sessions`、`POST /client/auth/sessions/revoke`

关键点是 Web UI 的认证路径：

- Web UI 用户已经通过 DSH Web 的 owner 登录；配对页应通过 Web UI 的登录态调用管理能力，不能要求用户在浏览器里输入部署方 owner secret。
- 首选由 Gateway 插件在 DSH Web 同源提供管理接口，使用 DSH Web owner 会话；或提供一次性的 owner-session 交换。具体实现前需要确认。
- `client-ui` 使用 Gateway owner cookie/bearer；cookie 写操作继续要求 allowed Origin + CSRF。
- 配对码仍短时、一次性；列表/审计不返回 code/QR/hash；创建和撤销都写审计。

## 4. 权限设计

- 设备侧权限继续使用 Web UI 的既有设计：`docs/36` 的“永久 / 单次 / 段落 / 拒绝”四种授予、`plugin-cloud/permission` 存储和 Web 权限面板。
- Android 不再实现 `DevicePermissionScreen`、`GatewayOwnerApi` 的 permissions 调用、`GatewaySession.scopes` 或单独的 API 权限 UI。
- Gateway 服务端已有的 alpha.5 scopes（docs/58）是既有 API 授权实现；本计划不新增第二套权限模型，也不把 raw scopes 暴露给手机配对页。是否需要/如何把 Web UI 权限映射到现有 scopes，作为实现前待确认项。

## 5. 阶段

1. **Phase 0**：本计划；删除 Android/计划里重复的手机权限、API 权限和配对 UI 设计。
2. **Phase 1**：Web UI 永久配对/客户端管理页；Web UI → Gateway 的 owner 认证路径；生成/QR/列表/撤销/客户端撤销。
3. **Phase 2**：client-ui 做同一页；Android 登录页收敛为 Pairing code only。
4. **Phase 3**：QR 扫码、权限/提权管理、推送订阅管理（按需）。

## 6. 待确认

1. Web UI 调用 Gateway 管理接口的认证路径：Gateway 插件同源接口，还是 DSH Web owner session 交换。
2. “永久态”是指永久页面/客户端列表，还是也要永久有效的配对码；后者会改变当前 300 秒一次性安全模型。
3. Web UI 现有权限设计如何映射到 Gateway 的 API scopes；是否需要保留 scopes 作为内部实现。
4. Web UI/client-ui 是否直接显示二维码；Android 后续是否增加 Gateway QR 扫码。
