# patches/ · DSH 上游补丁

仅对**冻结版本**有效，判定门槛见 `docs/15-DSH依赖策略.md` §6。

## 生成

```bash
pnpm patch @deepseek-ai/dsh@0.3.0-rc.4
# 编辑 pnpm 打印的临时目录
pnpm patch-commit <临时目录>
```

把产出的 `.patch` 复制到本目录。容器里由 `infra/docker/Dockerfile` 在从 `infra/vendor/dsh/` 安装后应用，
本地开发可 `git apply` / `patch -p1`。

## 登记

每个 patch 必须在本表登记；没有登记的 patch 不允许合入：

| patch | 目标冻结版本 | 原因 | 影响面 | 移除条件 | 验证方式 |
|---|---|---|---|---|---|
| `0001-tool-subagent-cwd.patch` | `0.3.0-rc.4` | 设备委派需要把工作区 `targetRef` 作为单次 `cwd` 传下；上游工具只暴露 `description/name/prompt` | 给声明 `capabilities.cwd` 的 provider 增加可选 `cwd` 工具参数并透传至 start 请求；`device-provider` 声明支持，其它 provider 不暴露 | 上游 `dsh-tool-subagent` 原生支持按 provider 能力暴露 `cwd` 后 | 冻结树 `patch --dry-run`；重建镜像后检查设备工具 schema 并把 `workspace_resolve` 的 `targetRef` 传入任务 |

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
