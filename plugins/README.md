# plugins/ · 各端共用插件

放**不绑定某一个 runtime** 的插件：同一个功能既要能给云端 DSH 用，也要能给设备侧 agent 用。

现在还没有内容——现有插件都还带着各自的宿主假设，等出现第一个"两边都要"的功能再往里搬。
判断标准：**它只依赖 `@astronexus/dsh-domain`，不 import 任何宿主的包**。

| 目录 | 宿主 | 说明 |
|---|---|---|
| [`core/packages/`](../core/packages/) | 云端 DSH / 设备侧 worker | memory / reflect / orchestrate / gateway / workspace / permission / session-ops / device-provider / device-permission |

当前（2026-12-19 05:45）：云端工具面已按 D2 移除旧 `agent_*` 工具，`orchestrate` 只保留空兼容壳；跨机委派由 `device-provider` 的 `device_delegate` 承载，设备目录/花名册在 gateway（C6/C7/D2 代码未提交；C6/C7 隔离本地真实演练通过，限定环境；C7 stock 停止通道与记忆简报噪声待决策）；B6/B7 仓库侧与隔离本地验证已完成但真实环境未验收；当前内网 beta 仍为旧镜像（不含 B3、C1 UI、D3–D6 及本轮安全修复；旧生产未动、无 cutover；examplePc 未验）；C1/C8 隔离 staging 已过（本地 beta 镜像、3081 独立环境）；B3 `session-ops` owner-only 会话运维 API/唯一会话源已做（代码未提交；真实 owner HTTP 冒烟、包含新包的镜像未验）；D3–D6 工程侧验证完成（未提交；D3 删除/导出/作用域残余、D4 清单未接线、D6 原生调度真实运行未验，见 docs/35 §5）；C1 设备管理 UI 已实现（Settings →「设备管理」，复用现有 `/_astronexus/devices`，无新增 HTTP 端点或模型工具），隔离本地 headless Chrome 真实 Web 验收已通过（非 owner 浏览器/真机/生产入口未验）；当前工作树配对修复、B6/B7、B3、C1 设备管理 UI、D3–D6 代码/测试、gateway capabilities race 修复、发布前安全修复（H1/H2/M1/M2/M3）等未提交；core 当前全量 373 tests: 371 pass / 0 fail / 2 skipped（相对 370 新增 3：M1/M2 deployment-baseline；370 时相对 369 新增 1：gateway capabilities race 回归；369 时相对 359 新增 10：D3/D4 5、D5/D6 5 见 docs/00 01:05 节）。这里仍**没有**独立于宿主的通用插件，旧本地客户端已归档。

旧本地客户端（会话上行、工具代理、权限申请）已随 `dsh-client` 归档到 [`archive/dsh-client/`](../archive/dsh-client/)，不再是当前路线。
