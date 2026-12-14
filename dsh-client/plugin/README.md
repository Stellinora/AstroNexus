# 本地 agent 的上行插件

把本机产生的每一轮对话送到云端，云端是会话记录的权威；断网时这一轮留在本地 outbox，联网后补发。

## 它挂在哪

订阅 DSH 的 `session/event`：事件是会话日志**已经接受**的那一条，所以上行的是同一份记录，
不存在"重新解析一遍对话"导致的偏差。`seq` 用日志自己的序号，重发不会产生第二条。

| 会话事件 | 上行成 |
|---|---|
| `user/message` | `role: "user"` |
| `assistant/message` | `role: "assistant"` |
| `tool/result` | `role: "tool"` |

`surfaceOp: replace`（压缩/替换）**暂时不上行**：它改写历史，而云端日志是只追加的。
这条记在 [`docs/30-会话与权限模型.md`](../../docs/30-会话与权限模型.md) 的已知缺口里。

## 下行：把别的机器写的轮次接回来

启动时和每 30 秒，对每个本地已打开的会话执行一次 `pull(sinceCursor)`：

- 游标是**云端的位置**（不是本地 seq），存在 `cursors.json`；
- `turnId` 以本机设备名开头的轮次跳过——那是自己发出去又拉回来的；
- 其余按 `user/message` / `assistant/message` / `tool/result` 追加进本地会话日志，
  追加期间置 `importing` 标志，上行监听器直接忽略，**否则两台机器会无限回环**。

## 工具：`sync_sessions`

| action | 作用 |
|---|---|
| `list` | 云端有哪些会话、各多少轮、本地有没有 |
| `pull` | 把某个会话的增量导进本地同名会话（本地没有就如实说"先在本机打开它"，不猜） |

本地没有会话时不自动创建：会话的创建是 UI/宿主的责任，插件只负责"记录搬过去"。

## 安装

```bash
# 在本地 DSH 的 profile 里加一行（也可以直接合并进 profile 的 cordis.patch.yml）
dsh --profile <你的 profile> --patch ./cordis.patch.yml
```

配置：

```yaml
- id: astronexus-client-sync
  name: '@astronexus/dsh-client/plugin'
  config:
    device: <这台机器的 agentId，与云端 gateway 的 tokens 对应>
    workspaceAlias: <默认工作区别名，可省>
    sync:
      url: https://<CLOUD_DOMAIN>/_astronexus/sync
      token: <这台机器的 device token>
```

`statePath` 默认 `$DSH_HOME/astronexus/outbox.json`，`flushIntervalMs` 默认 30 秒。

## 行为约定

- 上行失败**不打断对话**：这一轮已经写进本地会话日志，只是留在 outbox 里；
- 写状态文件是原子的（临时文件 + rename），并发两轮不会互相覆盖；
- 4xx 不重试（配置错了重试只会重复犯错），5xx 与网络错误按指数退避重试。
