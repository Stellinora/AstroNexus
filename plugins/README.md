# plugins/ · 各端共用插件

放**不绑定某一个 runtime** 的插件：同一个功能既要能给云端 DSH 用，也要能给本地 agent 用。

现在还没有内容——现有插件都还带着各自的宿主假设，等出现第一个"两边都要"的功能再往里搬。
判断标准：**它只依赖 `@astronexus/dsh-domain`，不 import 任何宿主的包**。

| 目录 | 宿主 | 说明 |
|---|---|---|
| [`core/packages/`](../core/packages/) | 云端 DSH | memory / reflect / orchestrate / gateway / workspace / communicator / device-provider |
| [`dsh-client/`](../dsh-client/) | 本地 agent | 会话上行、工具代理、权限申请 |
