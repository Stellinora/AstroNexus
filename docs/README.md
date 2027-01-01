# AstroNexus 文档

AstroNexus 的当前架构、使用与运维文档。云端 DSH 是唯一交互入口和会话 / 记忆权威，设备只作为出站能力端。

当前已发布：云端 `0.3.1`（`cloud-v0.3.1`），客户端 `0.2.0`（`client-v0.2.0`），Android `0.1.0`（`android-v0.1.0`）；DSH `0.3.0-rc.4`，Node `24.22.3`。下载与发布资产见 [release/README.md](../release/README.md)。

## 架构

- [00 · 定位与核心命题](00-定位与核心命题.md)
- [02 · 记忆架构](02-记忆架构.md)、[05 · Episode 与经验](05-Episode与经验.md)、[18 · 记忆最小闭环](18-记忆最小闭环.md)、[19 · 经验层](19-经验层.md)
- [12 · 执行体与租约](12-执行体与租约.md)、[20 · 执行器与任务编排框架](20-执行器与任务编排框架.md)
- [14 · 云端记忆与多 Agent 编排](14-云端记忆与多Agent编排.md)
- [47 · 身份与模式](47-身份与模式.md)

## 端云与安全

- [26 · 端云通信](26-端云通信.md)、[30 · 会话与权限模型](30-会话与权限模型.md)
- [33 · 认证分层](33-认证分层.md)、[36 · 设备侧权限申请通道](36-设备侧权限申请通道设计.md)、[60 · 权限模型](60-权限模型.md)
- [07 · 安全模型](07-安全模型.md)

## 开发与部署

- [15 · DSH 依赖策略](15-DSH依赖策略.md)、[23 · 各端安装](23-各端安装.md)
- [24 · 插件拆分](24-插件拆分.md)、[25 · 工作区](25-工作区落地.md)
- [38 · 仓库结构](38-仓库结构.md)、[39 · Client Agent 插件](39-Client-Agent插件.md)
- [16 · Web 界面](16-Web界面.md)、[17 · 品牌与标识符](17-品牌与标识符.md)
- [55 · Client Gateway API](55-client-gateway.md)、[59 · Client Gateway 配对与客户端管理 UI](59-client-gateway-pairing-ui.md)、[DSH 0.3.0-rc.4 RPC 方法清单](api/dsh-0.3.0-rc.4-rpc-methods.md)
- [61 · UI 风格参考（Gemini / ChatGPT）](61-ui-style-reference.md)
- [术语表](术语表.md)、[ADR](adr/README.md)
