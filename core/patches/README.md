# patches/ · DSH 上游补丁

仅对冻结版本有效，判定门槛见 [docs/15-DSH依赖策略.md](../../docs/15-DSH依赖策略.md) §6。容器内由 `infra/docker/Dockerfile` 在从 `infra/vendor/dsh/` 安装后按目录内 `.patch` 应用；本地开发可 `git apply` / `patch -p1`。

## 生成

```bash
pnpm patch @deepseek-ai/dsh@0.3.0-rc.4
# 编辑 pnpm 打印的临时目录
pnpm patch-commit <临时目录>
```

把产出的 `.patch` 复制到本目录并登记到下表；没有登记的 patch 不允许合入。

| patch | 目标冻结版本 | 原因 | 影响面 | 移除条件 | 验证方式 |
|---|---|---|---|---|---|
| `0001-tool-subagent-cwd.patch` | `0.3.0-rc.4` | 设备委派需要把工作区 `targetRef` 作为单次 `cwd` 传下；上游工具只暴露 `description/name/prompt` | 给声明 `capabilities.cwd` 的 provider 增加可选 `cwd` 工具参数并透传至 start 请求；`device-provider` 声明支持，其它 provider 不暴露 | 上游 `dsh-tool-subagent` 原生支持按 provider 能力暴露 `cwd` 后 | 冻结树 `patch --dry-run`；重建镜像后检查设备工具 schema 并把 `workspace_resolve` 的 `targetRef` 传入任务 |
| `0002-temporary-key-per-session.patch` | `0.3.0-rc.4` | 无可用长期 key 时需按会话使用临时 key；上游 `resolveApiKey` 只按 `profile.apiKeyEnv` 解析，没有会话注入点 | `dsh-llm-pi-ai` 的 `resolveApiKey` 新增可选 `sessionId`，优先经 `ctx.get('astronexusGateway')?.temporaryKeys?.resolveForSession(sessionId, provider)` 取临时 key；未命中/服务缺失/抛异常回退原逻辑；`streamWithSnapshot` 传入 `options.sessionId`，`listModels`/discovery 等其它调用点不传，保持原行为 | 上游提供按会话的凭据提供者，或 gateway 改为走正式凭据通道后 | 冻结树 `patch -p1 --dry-run`；重建镜像后验证有临时 key 的会话无需长期 key 即可请求，服务不可用/过期时回退原 `MISSING_CREDENTIAL` 行为 |
| `0003-session-delete.patch` | `0.3.0-rc.4` | 需要永久删除已存会话及其独占产物；上游 `SessionPersistence` 无删除接口，Session Controller 无删除命令与 `session/removed` 事件 | `SessionPersistence` 增 `delete(id, options)`；JSONL 删除会话目录并在有打开句柄时以 `SessionAlreadyOwnedError` 拒绝；SQLite 删除会话行、路径行与独占 Segment/events/冷归档，保留与 fork 共享的祖先 Segment；Session Controller 增 `delete` 命令，拒绝活跃 Agent/会话，成功后发 `session/removed` 并转发 `api-session/removed` | 上游 persistence 与 session controller 原生提供会话删除及事件后 | 冻结树 `patch -p1 --dry-run`；重建镜像后调用 session controller `delete` 删除空闲会话，确认打开句柄被拒、fork 子会话保留自身产物、`session/removed` 被触发 |
| `0004-remove-archive-hover-button.patch` | `0.3.0-rc.4` | 会话行 hover 归档按钮易误触，且归档入口已存在于右键菜单，需去掉 hover 入口只保留右键菜单 | `dsh-client-ui-workspace` 的 `sidebar.workspaces.session.row.action` 不再注册 `archive`（order 100）按钮，仅保留 `pin`（order 200）；删除只被该按钮使用的 `ArchiveSessionRowButton` 组件与相关 import，`lib/client.js` 与 `lib/types/.../ArchiveSession.d.ts` 同步；归档确认弹窗、右键菜单归档与 `archiveInjected` 不变 | 上游移除 hover 归档按钮，或提供按客户端配置隐藏该入口后 | 冻结树 `patch -p1 --dry-run`；重建镜像后 hover 会话行不再出现归档按钮（仅 pin），右键菜单归档/取消归档仍可用 |
| `0005-decouple-approval-from-preset.patch` | `0.3.0-rc.4` | `/permission <preset>` 与 Remote `set` 切换预设时会把 `approval/policy` 一并写成预设值（`danger-full-access` → `never`），导致后续授权申请自动拒绝；审批策略应与预设解耦 | `dsh-permission-presets` 的交互切换路径（`/permission` 命令、Remote `setPreset`、公开 `set()`、内部 `apply()`）只写 `sandbox/mode` 并记录 `permission/preset`，不改 `approval/policy`；新建/恢复会话的 `pinInitialPermission` 仍按默认预设初始化两个 knob；`/permission` 帮助与默认 `danger-full-access` 描述同步；`src/index.ts` 与编译产物 `lib/index.js` 同步 | 上游提供只切换沙箱或显式区分 approval 写入的预设接口后 | 冻结树 `patch -p1 --dry-run`；重建镜像后在同一会话（approval=`ask`）执行 `/permission danger-full-access`，确认只新增 `sandbox/mode` 事件、`approval/policy` 仍为 `ask`，随后授权申请仍走审批；新会话默认预设初始化行为不变 |
| `0006-webui-advanced-title.patch` | `0.3.0-rc.4` | Web UI 需要把不常用视图合并进“更多操作”三点菜单、隐藏独立的视图 More 菜单，并让顶部 session 标题点击可编辑；上游没有这些可配置入口 | `dsh-client-ui-conversation`：默认把 `trajectory` / `agent-bridge` 设为 unpinned；隐藏视图 More 菜单（`hasEntryActions=false`），仅一个可见视图时隐藏视图 tab 行；为 `sessionHeader` 注册 context-menu contribution，列出 `对话/轨迹/Agent Bridge` 并切换视图（`activateView` + 单实例 conversation store `setView`）；新增 `SessionTitleEditor`，当前会话标题点击后 inline 编辑并调用 `sessions.using(...).binding.session.rename` | 上游提供视图菜单可配置入口与原生 inline 标题编辑后 | 冻结树 `patch -p1 --dry-run`；重建镜像后在 Web UI 验证：主视图不再显示轨迹 tab，三点“更多操作”含对话/轨迹/Agent Bridge 并可切换，顶部标题点击可编辑并保存，子智能体 lineage 与侧栏插件入口仍可用 |
| `0007-session-mode-event.patch` | `0.3.0-rc.4` | AstroNexus 模式状态需要作为 log-only 会话事件持久化；DSH 持久化读路径会拒绝未知且非 ignorable 的事件类型 | `dsh-session/src/known-event-types.ts`、`lib/types/known-event-types.js` 与打包入口 `lib/index.js` 的 `KNOWN_SESSION_EVENT_TYPES` 增加 `astronexus/mode`；投影与工具门禁由 `plugin-cloud/identity` 负责 | 上游提供下游插件事件注册/分类机制，或 `astronexus/mode` 被纳入 DSH 事件目录后 | 冻结树 `patch -p1 --dry-run`；重建镜像后验证 `/mode chat` 写入 `astronexus/mode`，会话重启/恢复仍读取该模式 |

## 冻结版本台账

冻结期拿不到上游修复，因此这里同时记录**安全相关**的跟进项：

| 项 | 上游状态 | 我们的处理 | 日期 |
|---|---|---|---|
| （暂无） | | | |

## 要求

- 能提上游 PR 就先提；上游不接或等不及才落 patch。
- patch 只改 DSH 自身，不夹带业务逻辑。
- 每次升级冻结版本：先删 patch 再跑 `pnpm run check` 与 `dsh --profile astronexus --dump-config`，通过则不要保留。
- 移除条件写清楚：上游哪个版本修了、或我们换了实现。

