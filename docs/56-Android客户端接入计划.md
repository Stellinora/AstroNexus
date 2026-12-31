# 56 · Android 客户端接入计划（Client Gateway）

> 状态：计划（2026-12-29）；Android 0.1.2 已发布，Web UI 配对/客户端管理页在 cloud 0.3.1 已实现；手机 agent 后置，runtime / 模式细节可后改。
>
> 依据：[55 · Client Gateway](55-client-gateway.md)、[54 · Client Gateway 计划](internal/54-client-api-计划.md)、[DSH RPC 方法清单](api/dsh-0.3.0-rc.4-rpc-methods.md)、[51 · 身份域设计](internal/51-身份域设计.md)、[47 · 身份与模式](47-身份与模式.md)、[39 · Client Agent](39-Client-Agent插件.md)、[release/README](../release/README.md)。

## 1. 结论

- **Android 发官方签名 APK**；iOS 只保留源码 / 构建说明，不发官方包（见 [release/README](../release/README.md)）。
- **基座**：fork [sorsama/deepseek-harness-mobile](https://github.com/sorsama/deepseek-harness-mobile)，Android 单端 Kotlin / Compose。不自己写 Flutter，不选 Clarklevis 的 mobile gateway。
- **接入**：Android 只走 Client Gateway（当前工作区 `0.3.1`；`alpha.1` relay-only 基线仍兼容）；不直连 DSH Web，不拿 DSH owner cookie。
- **手机 agent**：后置，同一个 app；作为设备角色直连 DSH `/_astronexus/executor/*`，不经过 Gateway；UI 通过 Gateway owner routes 管理 / 审批。
- **权限/配对**：统一使用 Web UI 已有的权限设计（docs/36 + `plugin-cloud/permission` + Web 权限面板）；不在 Android 或 API 侧另做手机权限/API 权限设置。配对码由 Web UI 永久配对页创建（0.3.1 已实现），Android 只输入；见 [59](59-client-gateway-pairing-ui.md)。手机 agent 后置，其权限设计另行按同一套 Web UI 权限设计展开。
- **配对码权限**：Web UI 配对页固定创建 `owner` 配对码（手机拥有完整/最高权限，不逐次提权）；此前默认 `chat` 会让 App 的 `workspace/follow` 被关、Settings / Workspace / Terminal / Account 403。Gateway 自有 `/client/auth/pairing` 仍保留配置默认（默认 `chat`）；手机侧不再选择 scopes。

## 2. 角色与流量

| 角色 | 入口 | 凭据 | 说明 |
|---|---|---|---|
| UI | Gateway host，`/api/*`、`/_astronexus/*` | Gateway bearer | 会话、聊天、审批、通知、设备管理 |
| 设备 agent（后置） | DSH host，`/_astronexus/executor/*` | device token | 直连 DSH；Gateway 明确拒绝设备 token / executor |
| DSH Web UI | DSH host，直连 | DSH owner cookie | 不变，不经过 Gateway |

- UI 与设备 agent 分开进程 / 存储 / Keystore alias；UI token 不能给设备 agent 用，设备 token 不能发 Gateway。
- 设备 agent 不能自批权限；owner 可撤销设备 / 关闭 route。

## 3. Gateway 接入

- 当前状态：Gateway 核心已实现，Web 镜像已装配，默认 `disabled`；设置 gateway secrets 后启用。Gateway 监听 `3090`，DSH 上游 `3080`，生产必须放在 TLS 反代之后。
- 客户端只配置 Gateway base URL；Android 使用 `Authorization: Bearer <accessToken>`。
- 鉴权：`POST /client/auth/login`（正常配对用 `pairingCode`，由 Web UI 配对页创建；owner secret/launch token 只保留为部署方应急入口，不作为手机配对前提）、`/client/auth/refresh`、`/client/auth/logout`、`GET /client/auth/me`。access 默认 15 分钟，refresh 默认 30 天并轮换；Android 不依赖 cookie / CSRF。
- Gateway 内部持有 DSH owner cookie，客户端永远拿不到；不要尝试在 Android 端保存 / 使用 DSH owner cookie。
- DSH RPC：`POST /api/<method>`，DSH `client-request` envelope；流式走 `/api/remote.mux` 和会话 follow / observe；owner routes 走 `/_astronexus/*`，包括 devices / tasks / sessions / domains 等（权限管理归 Web UI，不在 Android 侧另做）。
- `0.3.0-alpha.1` 是 relay-only：Android 必须实现 DSH RPC + `/api/remote.mux` 客户端，不能假设 Gateway 已翻译。`alpha.2` 增加配对 / QR / Android manifest / push / background；`alpha.3` 增加配对码 / 客户端会话 / 管理；`alpha.4` 是 push 契约设计（服务端 push 未实现）。
- 只调用 Gateway allowlist 内的 DSH RPC；allowlist 最终定稿后按 manifest / codegen 收敛客户端调用面。不要调用 `/_astronexus/executor/*`。

## 4. sorsama 基座改造

- **保留**：DSH RPC / mux core、会话列表、聊天 / 流式、审批 / 提问、通知、token 存储、自适应布局、测试。
- **裁掉 v1**：内置 proot harness、relay、workspace / terminal / plugin market / agent teams 等非 v1 入口；iOS 不进官方发布。
- **保留源码、不打包**：内置 harness 源码可作为后续手机 agent 的候选 runtime，但需要适配 client-agent / executor 协议和沙箱；v1 不打包。
- **加**：Gateway auth / token 存储 / refresh、Gateway owner routes、push stream、AN 品牌 / 包名 / 会话与工作区映射。手机权限/API 权限 UI 不新增，统一用 Web UI 权限设计。
- **发布**：Android APK 走 GitHub Releases；release keystore、密码、alias 放 GitHub Secrets，不进仓库；标签 `android-v*`（首个 `android-v0.1.0`）。
- **来源**：MIT；保留上游 LICENSE / NOTICE，换掉 DSH Mobile 品牌与图标；跟踪上游 DSH 协议变化。

## 5. 手机 agent（后置，同一个 app）

- 角色：设备侧 agent，不是主 agent 的一个 mode；独立 device token / 进程 / 存储；UI 通过 Gateway owner routes 管理。
- 权限与配对沿用 Web UI 现有权限设计（docs/36）和 [59](59-client-gateway-pairing-ui.md) 的配对管理；本计划不再单独定义手机权限/API 权限模型。
- runtime、报告目录、身份域、后台策略等实现细节后置；当前不新增手机权限面板或 API 权限设置。

## 6. 阶段

1. **Phase 0**：对齐 Gateway 当前 `0.3.1`（`alpha.1` relay-only 基线）；fork sorsama，Android-only 裁剪；接 Gateway auth / token / DSH RPC / mux；先跑通会话列表、聊天、审批；保留 harness 源码不打包。
2. **Phase 1**：接 Gateway owner routes（devices / tasks / sessions）；做 push stream / UnifiedPush；出签名 APK；跟 `alpha.2` 的配对 / QR / Android manifest / push 对齐。
3. **Phase 2**：加手机 agent 模块 / 进程；定 runtime；权限/配对按 Web UI 现有设计和 [59](59-client-gateway-pairing-ui.md)。
4. **Phase 3**：补身份 / 模式 UI；iOS 只保留源码 / 构建说明；官方 iOS 包另立项。

## 7. 待定 / 风险

- 配对/客户端管理 UI 由 Web UI 永久页先做、client-ui 后续；Android 只输入配对码（见 [59](59-client-gateway-pairing-ui.md)）。Web UI 配对页已改为固定 `owner`，修复 App 因默认 `chat` 导致的 mux 被关/大量 403；Gateway 需部署到包含该修复的版本。
- Gateway allowlist 最终范围；owner routes 是否全部可用；Android RPC / mux 的实现成本（sorsama core 已覆盖大部分）。
- 手机 agent runtime：原生最小 agent vs 嵌入式 DSH worker；sorsama harness 需要协议 / 沙箱适配。
- 手机 agent 的低权限/报告目录/后台策略后置；不在此处另定义手机权限或 API 权限设置。
- Android APK 签名 / keystore 归属 / 更新通道；上游 sorsama 的持续跟踪与 MIT 归属。

## 8. 非目标

- 不做 WebView / PWA 手机 UI。
- 不从零写 Flutter 客户端。
- 不发官方 iOS 包。
- 不把手机本地 DSH 当主入口 / 记忆权威。
- 不让设备 agent 流量经过 Gateway，不让 Gateway 接受 device token / executor。
- v1 不做手机 agent。

## 9. 实现进展（2026-12-29）

- 源码：`sorsama/deepseek-harness-mobile` 已拉到 `mobile/`（upstream `289b9e4`），当前开发分支 `astronexus/android-gateway`，最新提交 `3fbf66d`（首轮 `ebfb879`）。
- 已完成并通过测试：
  - `core/.../wire/GatewayAuth.kt`：`/client/auth/login|refresh|logout|me`、token 解析与 Gateway 错误信封。
  - Gateway `alpha.3` 配对码：`login` 支持 `{pairingCode}`，Android 登录页增加 Pairing code 模式。
  - `core/.../wire/GatewayTokenManager.kt`：单飞 refresh、过期预刷新、refresh 轮换持久化、401 后 refresh、`GatewayReauthRequired`。
  - `core/.../wire/GatewayRpcTransport.kt`：Gateway bearer + 401 重试一次；upload 不重放。
  - `core/.../wire/ConnectionLoop.kt`：`muxFactory` 异常改为 `GenerationFailure.MuxFailed`，避免 token 失败直接打死连接循环。
  - Android：`GatewayCredentialStore`（独立 Keystore alias `an_gateway_owner`）、`GatewayAuthRepository`、`HostConfig.gateway` / `ConnectMode.GATEWAY`、`HarnessClientFactory` Gateway 分支、`ConnectionManager` 401 刷新 / 403 终止。
  - Android：`GatewayConnectScreen` / `GatewayConnectViewModel`；`AppRoot` 的 Connect 路由改为 Gateway 登录。
  - Android push（UnifiedPush，不依赖 GMS/FCM）：`org.unifiedpush.android:connector:3.3.6`、`AstroPushService`、`PushRepository`；Settings 增加推送开关/分发器状态；通过 Gateway `/client/push/register|unregister` 绑定当前 Gateway session；endpoint + `p256dh`/`auth` 只存私有 SharedPreferences，不写日志；本地通知复用 `DshNotifications`；忘记 host / 清空 host 时先注销订阅。
  - Gateway push（UnifiedPush）：新增 `webpush.js`（RFC 8291 `aes128gcm`，Node 内建 crypto）、`UnifiedPushProvider`、`keys` 存储/脱敏、`CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS` allowlist；FCM 仅保留兼容；docs/57 与 CONTRACT 已改为 Android v1 UnifiedPush。
  - 通知深链：新增 `astronexus://session/<sessionId>`，同时兼容旧 `dshmobile://host/current/session/<sessionId>`；`MainActivity` 等 Gateway 连接后调用 `SessionStore.openSession`。
  - 长连接优先：`NotificationObserver` 与 `PushRepository` 共享 `LongConnectionNotifications`；App 连接存活时，DSH 原生审批/提问/会话完成由长连接通知显示，UnifiedPush 同 session/channel 在 30 秒内不重复；通知 ID 对齐，后到的通知覆盖先到的。
  - 推送长连接（App 自有 SSE）：新增 Android `PushStreamClient` / `PushStreamRunner`（`GET /client/push/stream`，Gateway bearer + 401 refresh、断线退避重连、多行 `data:` / `: keepalive` 解析，流式调用无读超时）；`PushRepository` 在 Gateway 已连接且推送启用时启动，禁用 / 分发器注销 / 移除 host / 断连时停止，回调复用 `onMessage`；同一 host 不重复建流、切换 host 会重连。App 进程存活时 AN owner attention events 走该长连接，UnifiedPush 保留为进程被杀后的兜底。
  - Owner 控制台：Gateway 连接时 Settings 显示 “Gateway” 卡片，进入后可查看 devices / tasks / sessions / domains（分别调用 `/_astronexus/devices/list`、`tasks/list`、`sessions/list`、`domains`）；非终态任务可在确认后取消（`POST /_astronexus/tasks/cancel`），设备可改名（`POST /_astronexus/devices/rename`）、在确认后轮换令牌（`POST /_astronexus/devices/rotate`）或撤销（`POST /_astronexus/devices/revoke`），并显示设备列表里安全投影的客户端更新状态/目标版本，会话可导出 JSON 并经系统分享（`GET /_astronexus/sessions/export`，写入 app cache 后经 FileProvider 分享）；非活动会话可确认后归档、已归档会话可确认后取消归档（`POST /_astronexus/sessions/archive|unarchive`，请求带 `confirm=sessionId`），也可确认后永久删除（`POST /_astronexus/sessions/delete`，同样带 `confirm=sessionId`；活跃会话不提供删除按钮）。其他写操作与权限管理仍归 Web UI。
  - 设备更新结果：Settings 的 Gateway 卡片增加只读入口；`astronexus://devices/updates` 深链在 Gateway 连接后打开同一屏（`GET /_astronexus/devices/update-status`，最多显示 100 条，无更新/取消操作）；`client.update.*` 推送点击也指向该深链。
  - 任务详情：`astronexus://job/<jobId>` 深链在 Gateway 连接后打开只读任务详情屏，调用 owner 路由 `GET /_astronexus/tasks/get?taskId=`；owner 控制台任务列表也提供“详情”入口，详情内的“打开来源会话”经 SessionStore 打开来源会话并关闭浮层；`job.completed` / `job.failed` 推送在带 jobId 时指向该深链（不再同时带会话深链）。
  - 通知设置：Settings 增加“通知设置”入口（`NotificationSettingsScreen` / `NotificationSettingsViewModel`）：系统通知总开关状态与跳转、按分类跳转系统通知设置、应用内提醒开关、后台长连接开关、UnifiedPush 推送入口和状态；从系统设置返回时自动刷新状态。
  - Android：新增 `astronexus` flavor：`applicationId = com.astronexus.mobile`、应用名 AstroNexus、AN 轨道图标；不包含内置 harness / updater / Play Billing / tips。
  - 删除上游 `github` / `play` flavor，只保留 `astronexus`；`src/github` / `src/play` 源码目录保留但不再参与编译。
  - `plugin-cloud/web-bundle/cordis.patch.yml` 的 Gateway `rpcAllowlist` 补了 `$events/result`、`session.export`、`desktopFiles/*`、`subscriptions-auth.*`、`sessionReferenceResolver/*`。
- 验证：
  - `./gradlew -Pdsh.iosOnly=true :core:jvmTest` 通过。
  - `./gradlew :app:assembleAstronexusDebug` 通过，产出 `mobile/app/build/outputs/apk/astronexus/debug/app-astronexus-debug.apk`（`com.astronexus.mobile.debug`；AN flavor）。
  - `./gradlew :app:compileAstronexusDebugKotlin` 通过（含 UnifiedPush 客户端与推送设置 UI）。
  - `./gradlew :app:testAstronexusDebugUnitTest` 通过（含通知设置与长连接优先相关代码）。
  - Android 推送长连接：`PushStreamProtocolTest`（9）与 `PushStreamClientTest`（8）通过（SSE 多行 data / 心跳注释 / 断线、401 refresh、重连与 stop）；`./gradlew :app:compileAstronexusDebugKotlin`、`:app:testAstronexusDebugUnitTest`、`:app:lintAstronexusDebug` 均通过。
  - `./gradlew :app:lintAstronexusDebug` 通过。
  - Owner 控制台（只读 + 设备更新摘要显示 + 任务取消 + 设备改名/轮换/撤销 + 会话导出/归档/取消归档/删除）：`./gradlew :app:testAstronexusDebugUnitTest --tests 'com.labteto.dshmobile.ui.screens.owner.*'` 与 `:app:compileAstronexusDebugKotlin` 通过。
  - 设备更新结果屏与深链：`AppDeepLinkTest`（scheme/host/path 路由）与 `PushPayloadTest`（`client.update.*` / `job.*` 通知深链）通过；`./gradlew :app:testAstronexusDebugUnitTest` 与 `:app:assembleAstronexusDebug` 通过。
  - 任务详情：`OwnerConsoleModelsTest` 覆盖 `tasks/get` 响应解析；`AppDeepLinkTest` 覆盖 job 深链的单个合法 ID；“打开来源会话”经 `SessionStore` 打开并关闭浮层；`./gradlew :app:testAstronexusDebugUnitTest` 与 `:app:assembleAstronexusDebug` 通过。
  - `./gradlew :app:assembleAstronexusRelease` 通过（本地因 WSL 资源限制用 `--no-daemon` 并跳过 lintVital）；用临时测试 keystore 签名后 `apksigner verify` 通过，包名 `com.astronexus.mobile`、label AstroNexus。正式签名仍需项目自己的 release keystore。
  - `mobile/.github/workflows/ci.yml` 改为 AN 的 Android tests/lint/debug APK；`release.yml` 改为 `android-v*` 标签触发、secrets 签名、`apksigner` 校验和 draft GitHub Release。`release/README.md` 已记录 Android secrets 与构建命令。
  - 首个 Android 正式发布：`android-v0.1.0`（`AstroNexus-0.1.0.apk`、`AstroNexus-Android-0.1.0-source.tar.gz`、`SHA256SUMS.txt`）；APK 版本 `0.1.0`、包名 `com.astronexus.mobile`、正式 release keystore 签名。
  - 修复发布 `android-v0.1.1`（2026-12-31）：移除 0.1.0 的旧手机权限面板/API 权限字段；登录默认 Pairing code；修复 Web UI 配对页默认 chat 导致 App 大量 403/mux 被关；Web UI 配对页改为创建 owner 配对码（手机完整/最高权限）。Gateway 需部署包含 `35eb552` 的版本。
  - 修复发布 `android-v0.1.2`（2027-01-01）：Android 模拟器（Windows AVD + mock harness + 本地 Gateway）实测发现 Gateway unary RPC 的 `Authorization` 漏了 `Bearer ` 前缀，导致登录成功后所有 `/api/*` 都 401；`3fbf66d` 修复。模拟器已验证：owner 配对码登录、session/list、workspace/follow、聊天发送、Settings、通知设置。
  - Gateway：`node --test plugin-cloud/client-gateway/tests/push.test.js plugin-cloud/client-gateway/tests/push-outbox.test.js plugin-cloud/client-gateway/tests/push-unifiedpush.test.js plugin-cloud/client-gateway/tests/config.test.js` 通过（39/39）；全量 client-gateway 测试 142/142。
- 未完成：
  - devices / tasks / sessions / domains 目前有 owner 控制台（查看 + 任务取消 + 设备改名/轮换/撤销 + 会话导出/归档/取消归档/删除）、只读设备更新结果屏与任务详情屏；其余写操作（设备路由配置、域管理等）与完整管理 UI 尚未接入（push stream 已覆盖这些源的 attention 通知）；权限管理归 Web UI，Android 不提供权限面板/API 权限设置。
  - iOS targets、旧 harness / relay / Termux 源码仍在仓库（AN flavor 不打包它们）。
  - 正式 release keystore 已生成并由 release owner 本机保管，不入库；`android-v0.1.2` 已发布，但 `mobile/.github/workflows/release.yml` 尚未在 GitHub Actions 实际跑过（本次由本机构建/上传）。
  - 当前 AN Android 版本为 `0.1.2`；本地构建 fallback 仍是上游 `0.27.1`，release 通过 `DSH_VERSION_NAME` 设置版本。
  - 真实 Gateway + DSH 联调（当前只到编译、单测和 JVM 单测）。
  - UnifiedPush 真机 / distributor / ntfy 联调尚未做；VAPID_REQUIRED 的分发器暂不支持（ntfy 不需要 VAPID）；Gateway 部署必须设置 `CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS`，否则发送 fail closed。
  - AN owner attention events 已改走 App 长连接（`/client/push/stream`，进程存活时）；UnifiedPush 仍作为进程被杀后的兜底，真实 Gateway / 设备联调尚未完成。
  - `astronexus://job/<jobId>`（owner 任务详情）与 `astronexus://devices/updates`（设备更新结果）已接入；session 链接继续按原路径处理。
  - 手机设备 agent：按用户决定后置，本轮未实现；`mobile/` 仍是嵌套 clone，vendoring / 裁剪后再并入 AN git。
