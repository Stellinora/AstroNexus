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
这条记在 [`docs/30-会话与权限模型.md`](../../../../docs/30-会话与权限模型.md) 的已知缺口里。

## 下行：把别的机器写的轮次接回来

启动时和每 30 秒，对每个本地已打开的会话执行一次 `pull(sinceCursor)`：

- 游标是**云端的位置**（不是本地 seq），存在 `cursors.json`；
- `turnId` 以本机设备名开头的轮次跳过——那是自己发出去又拉回来的；
- 其余按 `user/message` / `assistant/message` / `tool/result` 追加进本地会话日志，
  追加期间置 `importing` 标志，上行监听器直接忽略，**否则两台机器会无限回环**。

## 作用域：只对特定会话生效

插件是 profile 级的，装上就对所有会话生效。`scope` 把它收窄：

```yaml
scope: { mode: all }              # 默认：全部
scope: { mode: new }              # 只对插件启动之后新建的会话；启动时已存在的一律不碰、不回填
scope: { mode: ids, ids: [...] }  # 只对指定会话
```

`new` 是用来"先开一点点看"的：它连历史都不回填，装上去只影响之后新建的会话。

## 工具：`sync_sessions`

| action | 作用 |
|---|---|
| `list` | 云端有哪些会话、各多少轮、本地有没有 |
| `pull` | 把某个会话的增量导进本地同名会话；本地没有时默认按云端 id 建一个再导入（`createIfMissing: false` 可关） |

## 已知限制

真机验证（2026-12-14）暴露的问题，后来在 docs/30 更正了判断：

1. **导入的是另建的本地会话，不是模型正在聊的那个会话**：B 机运行时模型所在会话由 agent loop 建，
   插件按云端 id 另建一个再灌轮次；模型只看得到自己所在会话，所以看不到导入内容。这不是
   「等下一轮用户消息才可见」的时机问题。
2. **插件建的会话不进会话后端**：能 append、能被 `get/list` 看到，但进程退出后不持久化
   （`--session-id` 恢复会报不存在）。会话的创建与持久化是宿主的职责。
3. **压缩/替换（`surfaceOp: replace`）不上行**：云端日志只追加。

产品路线已由 docs/31 改为「聊天壳 + 无状态后端 agent」；本插件保留为同步能力，不再围绕
DSH 会话持久化做跨机续聊。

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
