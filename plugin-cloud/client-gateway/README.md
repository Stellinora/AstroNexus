# 客户端网关

- 独立监听，作为独立 Web / Android 客户端的唯一入口
- 网关自签 owner access / refresh token（Web Cookie、Android Bearer）
- owner 可创建短时一次性配对码（仅存哈希，创建时返回明文与 `astronexus://pair?...` QR payload），`/client/auth/login` 支持 `pairingCode`
- 配对码/会话带持久化 scopes：新配对码默认 `["chat"]`，ownerSecret/launchToken 登录为 owner，旧数据缺 scopes 按 owner 兼容；access token 的 scopes 只是快照，授权以 session 实时 scopes 为准
- owner 可列出/撤销配对码、管理会话 scopes，admin 可列出/撤销非 owner 会话；配对码与 `all` 操作只认 owner（不暴露 token、签名密钥或 DSH owner cookie）
- 可选提权 API（`elevation.enabled` 默认 false）：session 申请额外非 owner scope，独立 owner session 批准/拒绝/撤销；grant 绑定请求与批准 session、短时有效、刷新不延长，会话/批准者撤销或签名密钥轮换会清理；授权始终按实时 scopes
- 任意已认证网关会话可按当前 `sid` 注册/刷新/注销 UnifiedPush（Android v1）或 FCM（兼容）push 订阅（不需要额外 scope，不返回 endpoint/token/keys/hash）；会话撤销、logout、logout-all 会删除订阅；provider 未配置或 UnifiedPush host 未配置 allowlist 时发送失败关闭并审计
- push payload v1 仅含 `{v,id,kind,ts,target}`；可选 owner observer（`push.observer.enabled` 默认 false）使用网关私有 DSH owner session 订阅 permissions/tasks/devices SSE 并轮询 update-status，覆盖设备权限请求、任务终态与客户端升级终态；DSH 工具审批/提问/会话轮次没有已验证的 owner HTTP 源，仍未自动推送（详见 CONTRACT.md 的 Known gaps）
- 仅转发 allowlist 与代码内 scope 映射同时允许的 DSH `/api/*` RPC、`/_astronexus/*` owner 路由、SSE、文件路由和 `/api/remote.mux`；未映射端点仅 owner 可用
- 内部持有 DSH owner cookie，永不返回给客户端
- CORS / Origin / Host / CSRF、限流、审计、token 撤销
- 拒绝 `/_astronexus/executor/*` 与设备 token / 设备协议流量
- 配置、认证和转发契约见 [CONTRACT.md](CONTRACT.md)
