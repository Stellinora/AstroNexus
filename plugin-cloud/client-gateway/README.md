# 客户端网关

- 独立监听，作为独立 Web / Android 客户端的唯一入口
- 网关自签 owner access / refresh token（Web Cookie、Android Bearer）
- owner 可创建短时一次性配对码（仅存哈希，创建时返回明文与 `astronexus://pair?...` QR payload），`/client/auth/login` 支持 `pairingCode`
- owner 可列出/撤销配对码，以及列出/撤销网关会话（不暴露 token、签名密钥或 DSH owner cookie）
- 仅转发 allowlist 内的 DSH `/api/*` RPC、`/_astronexus/*` owner 路由、SSE、文件路由和 `/api/remote.mux`
- 内部持有 DSH owner cookie，永不返回给客户端
- CORS / Origin / Host / CSRF、限流、审计、token 撤销
- 拒绝 `/_astronexus/executor/*` 与设备 token / 设备协议流量
- 配置、认证和转发契约见 [CONTRACT.md](CONTRACT.md)
