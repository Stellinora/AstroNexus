# Android RPC manifest（Client Gateway 0.3.0-alpha.6）

机器可读清单：[rpc-manifest.json](../../plugin-cloud/client-gateway/rpc-manifest.json)。  
固定基座：`0.3.0-alpha.6` / DSH `0.3.0-rc.4`。Android 只通过 Client Gateway 访问 DSH，不直连 DSH Web，也不拿 DSH owner cookie。网关语义见 [55-client-gateway.md](../55-client-gateway.md)。

## 1. Android 怎么消费

1. 只配置一个 Gateway base URL（`https://<gateway-host>:<gateway-port>`）。TLS 由反代终止。
2. 登录：`POST /client/auth/login`，请求体只能三选一：`launchToken`、`ownerSecret`、`pairingCode`。Android 推荐 `pairingCode`（0.3.0-alpha.4 起）。
3. 保存 `accessToken` / `refreshToken`；请求带 `Authorization: Bearer <accessToken>`。刷新用 `POST /client/auth/refresh`，旧 refresh token 会失效；撤销用 `/client/auth/logout` 或 `/client/auth/sessions/revoke`。
4. 普通 RPC：`POST /api/<method>`，body 使用清单 `rpc.envelope` 里的 DSH `client-request` 形状。`payload.args` 的键是 DSH 方法自己的参数名，不是任意对象。
5. 流式：`WS /api/remote.mux`；`open.endpoint` 必须在 `rpc.allowlist` 内，`$events/result` 不能作为流端点。聊天至少需要 `$events`、`session/follow` 和 `$events/result`（见 `events`）。
6. Owner 路由：`/_astronexus/<route>`，使用清单 `ownerRoutes.patterns`；SSE 路径见 `streaming.sse`。`/_astronexus/executor/*` 和设备协议永远不要发给 Gateway。
7. 遇到未知 `schemaVersion`、未知 `dshPin` 或 allowlist 外的方法应 fail closed（不调用、不猜测）。

## 2. 生成 vs 手维护

`provenance` 字段标明了边界。

**派生（由脚本重算，测试强制一致）**

- `gateway.dshInventory`：来自 [dsh-0.3.0-rc.4-rpc-methods.md](dsh-0.3.0-rc.4-rpc-methods.md) 的 328 个方法和 57 个前缀。
- `rpc.allowlist.patterns`：来自 [cordis.patch.yml](../../plugin-cloud/web-bundle/cordis.patch.yml) 的 `astronexus-client-gateway.config.rpcAllowlist`。
- `rpc.allowlist.methods`：上述 pattern 在 DSH inventory 中的匹配并集，加上显式声明的特殊 RPC 方法（目前只有 `$events/result`）。
- `ownerRoutes.patterns`：来自同一行的 `ownerRouteAllowlist`。

更新 DSH 或 allowlist 后运行：

```bash
node plugin-cloud/client-gateway/scripts/rpc-manifest.mjs --write
node --test plugin-cloud/client-gateway/tests/rpc-manifest.test.js
```

**手维护（改动需人工审阅）**

- `gateway.versionLabel` / `dshPin`、`transport`、`auth`（登录模式、配对码、会话管理、token 模型）。
- `rpc.envelope`、`rpc.allowlist.specialEndpoints`（`$events`、`session.export`、`session/uploadFileBinary`、`file` 等非 inventory 端点）、`rpc.allowlist.optionalExtensions`（`subscriptions-auth.*`）。
- `streaming`、`events`、`ownerRoutes.sse`、`blocked`、`errors`、`security`。

## 3. 校验

[rpc-manifest.test.js](../../plugin-cloud/client-gateway/tests/rpc-manifest.test.js) 已加入根 `pnpm test`，检查：

- `rpc.allowlist.patterns` / `ownerRoutes.patterns` 与 `cordis.patch.yml` 完全一致；
- `rpc.allowlist.methods` 与 DSH inventory 的匹配结果完全一致，拒绝过期或未知方法；
- 每个 allowlist pattern 至少解析到一个 inventory 方法、特殊端点或 optional extension；
- 特殊端点和 optional extension 不能冒充 inventory 方法，不能与 allowlist 脱节；
- `$events/result`、`session/uploadFileBinary`、SSE 路径、聊天事件方法都在 allowlist 内；
- executor/device 路径被与网关相同的 matcher 拒绝；
- alpha.4 auth 端点、登录模式和配对码契约存在；
- 清单不含明显的密钥值或 operator 环境变量名。

## 4. Kotlin codegen 输入形状

当前不引入 Kotlin codegen，也不新增依赖。若后续生成，输入就是本 JSON：

- `rpc.allowlist.methods` → 方法名字符串常量/枚举（包含 `$events/result`，不包含 `session/uploadFileBinary` 这类 HTTP 路由）。
- `rpc.allowlist.specialEndpoints` → 单独的 HTTP/流端点表，按 `category` 分派，不要当成普通 unary RPC。
- `auth.login.modes` / `auth.endpoints` → 登录请求字段和 auth client 方法。
- `streaming.websocket`、`events.muxStreams` → 流端点常量；`events.responses` → waterfall 应答。
- `ownerRoutes.patterns`、`ownerRoutes.sse` → owner 路由守卫和 SSE 路径。
- `blocked` → 负向测试/禁止调用断言。

生成器应把 `schemaVersion` 和 `gateway.dshPin` 作为输入；任一变化都要求重新审阅，不能静默生成。

## 5. 已知缺口

- 清单不描述每个方法的完整 payload/response schema；这些仍以 DSH `0.3.0-rc.4` 包契约为准，Android 必须实现 DSH RPC/mux。
- 已有 per-client scopes、owner 批准的最小 elevation、push 注册表和 owner 事件 observer（覆盖设备权限/任务终态/client 更新；DSH 工具审批/提问/session turn 仍未自动产生）。
- `subscriptions-auth.*` 在当前 DSH inventory 中没有任何方法，是保留的 optional extension，升级 DSH 时必须复核。
- `ownerRoutes` 只列 allowlist pattern，不逐一枚举端点；端点形状见 [55-client-gateway.md](../55-client-gateway.md) §4。
- push 端点/事件/observer 契约见清单 `push` 字段和 [57-client-gateway-push.md](../57-client-gateway-push.md)；本清单不替代 Gateway 运行时代码。
