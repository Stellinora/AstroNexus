# 31 · 界面与后端 agent 的分工

> 状态：已定（2026-12-14）。代替此前"DSH 会话跨机续聊"的做法。
> 交接注（2026-12-16）：§七的待做项仍未变；聊天壳使用本地 JSONL，**未接云端 `session_*` 表**。

## 一、一句话

**界面只做聊天；干活的后端 agent 是另一层，可以换、可以不在同一台机器上。**

```
用户 ──▶ fork 的 DSH：聊天界面 + 记忆 + 会话记录（云端）
              │  一轮对话 = 一段聊天记录
              ▼
         后端 agent（Codex / Claude Code / …）：工具、仓库、执行
```

## 二、同步什么，不同步什么

| 跟着人走（同步） | 跟着机器留（不同步） |
|---|---|
| 用户说了什么、助手回了什么 | 系统提示词、身份行 |
| 工具调用的结果（可摘要） | 工具清单、权限、cwd |
| 时间与顺序 | turn/step、request header 等内部标记 |

B 机上打开这段聊天：**对话是 A 机留下的，agent 的"身体"是 B 机自己的。**

## 三、后端 agent 是无状态的

每一轮把"到目前为止的聊天"渲染成文本喂给它，它回答一次。它的内部会话（Codex 的 rollout、
CC 的 transcript）**不是真相**，不参与同步。

好处：
- 换 agent 不影响对话；
- 跨机续聊 = 同一条聊天记录，天然成立；
- 不用去适配各家 agent 的会话格式。

代价：每一轮都要重发上下文（可以用预算裁剪，见 `buildAgentInput`）。

## 四、接口

后端 agent 就是一个命令：**stdin 收到渲染好的对话，stdout 是回答**。

```js
createTurnRunner({ store, agent: { command, args, cwd, timeoutMs }, device, buildInput })
  .runTurn({ sessionId, message })
```

先记用户消息、再调 agent、再记回答。agent 失败时用户那句话不丢，重试只需重跑 agent。

## 五、为什么不再去写 DSH 的会话

真机验证过：DSH 的会话日志除了对话，还必须有 `system/message`、`request/header`、turn/step 等
脚手架，否则判非法；而插件建的会话不进会话后端、活不过进程。

那条路的终点是"把云端做成 DSH 的会话后端"，代价大且绑死 DSH 的格式。
既然界面是 fork 的，**会话就是我们自己的（`session_head` / `session_turn`），格式我们定**。

## 六、聊天壳（先说能跑）

插件 `@astronexus/dsh-client/chat-bridge/plugin`，在任意 DSH profile 里加一行即可：

```yaml
- insert:
    - id: astronexus-chat
      name: '@astronexus/dsh-client/chat-bridge/plugin'
      config:
        sessionId: demo
        agent:
          command: dsh
          args: ["--profile", "headless", "-"]
```

打开 `http://<host>:<port>/_astronexus/chat/?token=<launch token>` 就是聊天页：
只有消息和输入框，工具细节不出现。页面调两个接口：`history`（增量）与 `send`。

后端 agent 就是个命令，示例里用的是本机 `dsh --profile headless -`（一次性问答），
换成 `claude -p`、`codex exec` 也一样——**不动那些 agent，只把它们当子进程**。

## 七、进度

| 块 | 状态 |
|---|---|
| 云端会话表（`session_head` / `session_turn`） | ✅ 已有 |
| 聊天 → agent 输入（`buildAgentInput`，带预算裁剪） | ✅ 2026-12-14，5 个测试 |
| 一轮对话的骨架（`createTurnRunner`，命令即 agent） | ✅ 2026-12-14，4 个测试 |
| 聊天壳（页面 + history/send 路由 + 本地会话文件） | ✅ 2026-12-14，真机跑通（DSH headless 当后端） |
| fork 的界面 | 待做（先用壳验证体验） |
| 真实 agent 适配（Codex / Claude Code） | 待做（本机未安装） |
| 聊天记录上云（和 docs/30 的同步接起来） | 待做——现在壳用的是本地 JSONL |
