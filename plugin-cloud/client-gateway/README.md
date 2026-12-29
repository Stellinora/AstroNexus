# 客户端网关

- 独立监听，作为独立 Web / Android 客户端的唯一入口
- 网关自签 owner access / refresh token（Web Cookie、Android Bearer）
- owner 可创建短时一次性配对码（仅存哈希，创建时返回明文与 `astronexus://pair?...` QR payload），`/client/auth/login` 支持 `pairingCode`
- owner 可列出/撤销配对码，以及列出/撤销网关会话（不暴露 token、签名密钥或 DSH owner cookie）
- owner 可按当前网关会话注册/刷新/注销 FCM push 订阅（订阅绑定 access token 的 `sid`，不返回 token/hash）；会话撤销、logout、logout-all 会删除订阅；provider 未配置时发送失败关闭并审计
- push payload v1 仅含 `{v,id,kind,ts,target}`；分类器/outbox/provider 契约已实现，但尚未接入 DSH owner 事件 observer（详见 CONTRACT.md 的 Known gaps）
- 仅转发 allowlist 内的 DSH `/api/*` RPC、`/_astronexus/*` owner 路由、SSE、文件路由和 `/api/remote.mux`
- 内部持有 DSH owner cookie，永不返回给客户端
- CORS / Origin / Host / CSRF、限流、审计、token 撤销
- 拒绝 `/_astronexus/executor/*` 与设备 token / 设备协议流量
- 配置、认证和转发契约见 [CONTRACT.md](CONTRACT.md)
