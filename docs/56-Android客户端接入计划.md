# 56 · Android 客户端接入计划（Client Gateway）

> 状态：计划（2026-12-29），未开始实现。选型与接入边界已定；手机 agent 后置，runtime / 模式细节可后改。
>
> 依据：[55 · Client Gateway](55-client-gateway.md)、[54 · Client Gateway 计划](internal/54-client-api-计划.md)、[DSH RPC 方法清单](api/dsh-0.3.0-rc.4-rpc-methods.md)、[51 · 身份域设计](internal/51-身份域设计.md)、[47 · 身份与模式](47-身份与模式.md)、[39 · Client Agent](39-Client-Agent插件.md)、[release/README](../release/README.md)。

## 1. 结论

- **Android 发官方签名 APK**；iOS 只保留源码 / 构建说明，不发官方包（见 [release/README](../release/README.md)）。
- **基座**：fork [sorsama/deepseek-harness-mobile](https://github.com/sorsama/deepseek-harness-mobile)，Android 单端 Kotlin / Compose。不自己写 Flutter，不选 Clarklevis 的 mobile gateway。
- **接入**：Android 只走 Client Gateway（当前工作区 `0.3.0-alpha.3`；`alpha.1` relay-only 基线仍兼容）；不直连 DSH Web，不拿 DSH owner cookie。
- **手机 agent**：后置，同一个 app；作为设备角色直连 DSH `/_astronexus/executor/*`，不经过 Gateway；UI 通过 Gateway owner routes 管理 / 审批。
- **低权限**：设备侧受限 profile / preset / root + 云端身份域策略；不做成 mode。默认只读写报告目录，无 shell / phone control / 宽 fs，不写记忆，route 默认关。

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
- 鉴权：`POST /client/auth/login`（`launchToken` 或 `ownerSecret`）、`/client/auth/refresh`、`/client/auth/logout`、`GET /client/auth/me`。access 默认 15 分钟，refresh 默认 30 天并轮换；Android 不依赖 cookie / CSRF。
- Gateway 内部持有 DSH owner cookie，客户端永远拿不到；不要尝试在 Android 端保存 / 使用 DSH owner cookie。
- DSH RPC：`POST /api/<method>`，DSH `client-request` envelope；流式走 `/api/remote.mux` 和会话 follow / observe；owner routes 走 `/_astronexus/*`，包括 permissions / devices / tasks / sessions / domains 等。
- `0.3.0-alpha.1` 是 relay-only：Android 必须实现 DSH RPC + `/api/remote.mux` 客户端，不能假设 Gateway 已翻译。`alpha.2` 增加配对 / QR / Android manifest / push / background；`alpha.3` 增加配对码 / 客户端会话 / 管理；`alpha.4` 是 push 契约设计（服务端 push 未实现）。
- 只调用 Gateway allowlist 内的 DSH RPC；allowlist 最终定稿后按 manifest / codegen 收敛客户端调用面。不要调用 `/_astronexus/executor/*`。

## 4. sorsama 基座改造

- **保留**：DSH RPC / mux core、会话列表、聊天 / 流式、审批 / 提问、通知、token 存储、自适应布局、测试。
- **裁掉 v1**：内置 proot harness、relay、workspace / terminal / plugin market / agent teams 等非 v1 入口；iOS 不进官方发布。
- **保留源码、不打包**：内置 harness 源码可作为后续手机 agent 的候选 runtime，但需要适配 client-agent / executor 协议和沙箱；v1 不打包。
- **加**：Gateway auth / token 存储 / refresh、Gateway owner routes、AN 自定义权限面板与 SSE、AN 品牌 / 包名 / 会话与工作区映射。
- **发布**：Android APK 走 GitHub Releases；release keystore、密码、alias 放 GitHub Secrets，不进仓库；标签 `android-v*`（首个 `android-v0.1.0`）。
- **来源**：MIT；保留上游 LICENSE / NOTICE，换掉 DSH Mobile 品牌与图标；跟踪上游 DSH 协议变化。

## 5. 手机 agent（后置，同一个 app）

- **角色**：设备侧 agent，不是主 agent 的一个 mode；有独立 device token / 进程 / 存储，UI 通过 Gateway owner routes 管理。
- **配对**：UI 经 Gateway owner route 生成配对码 → 设备 agent 直连 DSH enroll → 拿 device token；route 默认关，owner 显式开。
- **runtime 待定**：原生最小 agent（先做报告读写）或嵌入式 DSH worker（保留 DSH agent 语义）；sorsama 的 built-in harness 只是候选，不是现成设备 agent。
- **默认权限**：
  - 设备侧：受限 worker profile / preset；默认 root = 报告目录；无 shell、无 phone control、无宽 fs；不写长期记忆；`declaredCapabilities` 只声明报告读写；`permissionPreset` 低；`approvalPolicy` 严；Android scoped storage，不申请 `MANAGE_EXTERNAL_STORAGE`，不用 Shizuku / 无障碍。
  - 云端侧：设备任务继承来源会话的身份域；需要更紧的记忆 / 工具范围时，给“手机汇报”建专用域（如 `phone-reports`），使用 `autoMemory:false`、`tools.deny`、`allowedModes`、`approvalPolicy` 等；不要新建记忆身份。
- **身份域**：身份域是安全 / 工作域，不是 plan / chat / build 操作模式；mode 仍可变；手机 agent 低权限不是 mode，而是设备策略 + 域策略。
- **报告目录**：app 私有 `files/reports`，或用户用 SAF 选的 Documents 子目录；只读写那里；需要用户可见 / 分享时用 SAF 或导出，不要申请全盘存储权限。
- **边界**：`allowedRoots` / `workingDirectory` 不是工具沙箱，见 [39 · Client Agent](39-Client-Agent插件.md)；真正限制要靠受限工具集 / preset + 进程 / 文件系统边界。嵌入 DSH / proot 时只 bind-mount 报告目录。
- **后台**：设备 agent 只在前台服务 / 任务运行时工作，不做常驻后台；push / background 细节跟 Gateway `alpha.2` 对齐。

## 6. 阶段

1. **Phase 0**：对齐 Gateway 当前 `0.3.0-alpha.3`（`alpha.1` relay-only 基线）；fork sorsama，Android-only 裁剪；接 Gateway auth / token / DSH RPC / mux；先跑通会话列表、聊天、审批；保留 harness 源码不打包。
2. **Phase 1**：接 Gateway owner routes（permissions / devices / tasks / sessions）；做 AN 权限面板 / SSE；出签名 APK；跟 `alpha.2` 的配对 / QR / Android manifest / push 对齐。
3. **Phase 2**：加手机 agent 模块 / 进程；定 runtime（原生最小 agent 或嵌入式 DSH worker）；报告目录、严格权限、route / 审计；同一个 app 内完成配对 / 管理。
4. **Phase 3**：补身份 / 模式 UI；iOS 只保留源码 / 构建说明；官方 iOS 包另立项。

## 7. 待定 / 风险

- Gateway 配对 / QR / Android manifest / push 在 `alpha.2` 才定；登录字段和 token 语义按 `55` 当前版本，但实现时以代码为准。
- Gateway allowlist 最终范围；owner routes 是否全部可用；Android RPC / mux 的实现成本（sorsama core 已覆盖大部分）。
- 手机 agent runtime：原生最小 agent vs 嵌入式 DSH worker；sorsama harness 需要协议 / 沙箱适配。
- 低权限到底用设备策略、专用身份域，还是两者叠加；报告目录用 app 私有还是 SAF；前台 / 后台与电池限制。
- Android APK 签名 / keystore 归属 / 更新通道；上游 sorsama 的持续跟踪与 MIT 归属。

## 8. 非目标

- 不做 WebView / PWA 手机 UI。
- 不从零写 Flutter 客户端。
- 不发官方 iOS 包。
- 不把手机本地 DSH 当主入口 / 记忆权威。
- 不让设备 agent 流量经过 Gateway，不让 Gateway 接受 device token / executor。
- v1 不做手机 agent。

## 9. 实现进展（2026-12-29）

- 源码：`sorsama/deepseek-harness-mobile` 已拉到 `mobile/`（upstream `289b9e4`），当前开发分支 `astronexus/android-gateway`，最新提交 `56eb1f1`（首轮 `ebfb879`）。
- 已完成并通过测试：
  - `core/.../wire/GatewayAuth.kt`：`/client/auth/login|refresh|logout|me`、token 解析与 Gateway 错误信封。
  - `GatewaySession` 保存 Gateway 返回的 `sessionId` / `scopes`，为后续 push 订阅与 scope 门控留字段。
  - Gateway `alpha.3` 配对码：`login` 支持 `{pairingCode}`，Android 登录页增加 Pairing code 模式。
  - `core/.../wire/GatewayOwnerClient.kt` + Android `GatewayOwnerApi`：`/_astronexus/permissions/pending|requests|grants|answer|revoke`。
  - Android `DevicePermissionScreen` / `DevicePermissionViewModel`：按当前会话轮询待审批/授权/历史；支持单次、永久、拒绝、段落（带 stopWhen）与撤销；入口在 Settings 的连接卡片。
  - `core/.../wire/GatewayTokenManager.kt`：单飞 refresh、过期预刷新、refresh 轮换持久化、401 后 refresh、`GatewayReauthRequired`。
  - `core/.../wire/GatewayRpcTransport.kt`：Gateway bearer + 401 重试一次；upload 不重放。
  - `core/.../wire/ConnectionLoop.kt`：`muxFactory` 异常改为 `GenerationFailure.MuxFailed`，避免 token 失败直接打死连接循环。
  - Android：`GatewayCredentialStore`（独立 Keystore alias `an_gateway_owner`）、`GatewayAuthRepository`、`HostConfig.gateway` / `ConnectMode.GATEWAY`、`HarnessClientFactory` Gateway 分支、`ConnectionManager` 401 刷新 / 403 终止。
  - Android：`GatewayConnectScreen` / `GatewayConnectViewModel`；`AppRoot` 的 Connect 路由改为 Gateway 登录。
  - Android push（UnifiedPush，不依赖 GMS/FCM）：`org.unifiedpush.android:connector:3.3.6`、`AstroPushService`、`PushRepository`；Settings 增加推送开关/分发器状态；通过 Gateway `/client/push/register|unregister` 绑定当前 Gateway session；endpoint + `p256dh`/`auth` 只存私有 SharedPreferences，不写日志；本地通知复用 `DshNotifications`；忘记 host / 清空 host 时先注销订阅。
  - Gateway push（UnifiedPush）：新增 `webpush.js`（RFC 8291 `aes128gcm`，Node 内建 crypto）、`UnifiedPushProvider`、`keys` 存储/脱敏、`CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS` allowlist；FCM 仅保留兼容；docs/57 与 CONTRACT 已改为 Android v1 UnifiedPush。
  - 通知深链：新增 `astronexus://session/<sessionId>`，同时兼容旧 `dshmobile://host/current/session/<sessionId>`；`MainActivity` 等 Gateway 连接后调用 `SessionStore.openSession`。
  - 长连接优先：`NotificationObserver` 与 `PushRepository` 共享 `LongConnectionNotifications`；App 连接存活时，DSH 原生审批/提问/会话完成由长连接通知显示，UnifiedPush 同 session/channel 在 30 秒内不重复；通知 ID 对齐，后到的通知覆盖先到的。
  - 推送长连接（App 自有 SSE）：新增 Android `PushStreamClient` / `PushStreamRunner`（`GET /client/push/stream`，Gateway bearer + 401 refresh、断线退避重连、多行 `data:` / `: keepalive` 解析，流式调用无读超时）；`PushRepository` 在 Gateway 已连接且推送启用时启动，禁用 / 分发器注销 / 移除 host / 断连时停止，回调复用 `onMessage`；同一 host 不重复建流、切换 host 会重连。App 进程存活时 AN owner events（permissions/tasks/devices）走该长连接，UnifiedPush 保留为进程被杀后的兜底。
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
  - `./gradlew :app:assembleAstronexusRelease` 通过（本地因 WSL 资源限制用 `--no-daemon` 并跳过 lintVital）；用临时测试 keystore 签名后 `apksigner verify` 通过，包名 `com.astronexus.mobile`、label AstroNexus。正式签名仍需项目自己的 release keystore。
  - `mobile/.github/workflows/ci.yml` 改为 AN 的 Android tests/lint/debug APK；`release.yml` 改为 `android-v*` 标签触发、secrets 签名、`apksigner` 校验和 draft GitHub Release。`release/README.md` 已记录 Android secrets 与构建命令。
  - 首个 Android 正式发布：`android-v0.1.0`（`AstroNexus-0.1.0.apk`、`AstroNexus-Android-0.1.0-source.tar.gz`、`SHA256SUMS.txt`）；APK 版本 `0.1.0`、包名 `com.astronexus.mobile`、正式 release keystore 签名。
  - Gateway：`node --test plugin-cloud/client-gateway/tests/push.test.js plugin-cloud/client-gateway/tests/push-outbox.test.js plugin-cloud/client-gateway/tests/push-unifiedpush.test.js plugin-cloud/client-gateway/tests/config.test.js` 通过（39/39）；全量 client-gateway 测试 142/142。
- 未完成：
  - permissions 已有轮询面板；devices / tasks / sessions / domains 的完整 owner routes UI 尚未接入（push stream 已覆盖这些源的 attention 通知）。
  - iOS targets、旧 harness / relay / Termux 源码仍在仓库（AN flavor 不打包它们）。
  - 正式 release keystore 已生成并由 release owner 本机保管，不入库；首个 `android-v0.1.0` 已发布，但 `mobile/.github/workflows/release.yml` 尚未在 GitHub Actions 实际跑过（本次由本机构建/上传）。
  - 首个 AN Android 版本号为 `0.1.0`；本地构建 fallback 仍是上游 `0.27.1`，release 通过 `DSH_VERSION_NAME` 设置版本。
  - 真实 Gateway + DSH 联调（当前只到编译、单测和 JVM 单测）。
  - UnifiedPush 真机 / distributor / ntfy 联调尚未做；VAPID_REQUIRED 的分发器暂不支持（ntfy 不需要 VAPID）；Gateway 部署必须设置 `CLIENT_GATEWAY_UNIFIEDPUSH_ALLOWED_HOSTS`，否则发送 fail closed。
  - AN owner SSE 事件（permissions/tasks/devices）已改走 App 长连接（`/client/push/stream`，进程存活时）；UnifiedPush 仍作为进程被杀后的兜底，真实 Gateway / 设备联调尚未完成。
  - docs/57 的 `astronexus://permissions`、`astronexus://job/...`、`astronexus://devices/updates` 导航尚未实现；当前只处理 session 链接。
  - 手机设备 agent：按用户决定后置，本轮未实现；`mobile/` 仍是嵌套 clone，vendoring / 裁剪后再并入 AN git。
