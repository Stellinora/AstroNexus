# 15 · DSH 依赖策略

DSH 是冻结平台，不是可替换运行时。当前冻结 `@deepseek-ai/dsh@0.3.0-rc.4`，Node `24.22.3`（engines `^24.22.3 || >=26.13.1`）。

- 冻结产物在 `infra/vendor/dsh/`：tarball、`SHA256SUMS`、`resolved-tree.txt`；镜像从 tarball 安装并校验版本。
- 版本必须一致：`infra/docker/Dockerfile` 的 `ARG DSH_VERSION`、`plugin-cloud/bundle/package.json` 的 `engines.dsh`、`release/cloud.json`、`resolved-tree.txt`。
- 保留上一冻结版本 tarball 供回滚；回滚要同时改版本定义并重跑 profile、seam 与发布测试，不能只改镜像 tag。

依赖边界：

| 位置 | 可引用 `@deepseek-ai/*` |
|---|---|
| `core/`（宿主、profiles、适配层） | 允许 |
| `core/packages/domain`、`protocol`、`schema` | 禁止 |
| `plugin-cloud/*`、`plugin-client/*` | 禁止 |
| `plugin-client/client-agent/` | 允许（host-only 例外，须声明 `engines.dsh`） |
| `plugin-cloud/identity/lib/client.js` | 仅允许 `@deepseek-ai/dsh-client-ui-primitives/client`（复用工作区选择器的 UI Menu primitive） |
| `infra/mcp/` | 禁止 |

守卫：`pnpm run guard`（`.dependency-cruiser.cjs` 的 `no-dsh-outside-dsh-host` 与 `no-dsh-outside-dsh-host-identity`）。

补丁：`core/patches/0001`–`0007`，登记在 `core/patches/README.md`，镜像构建时应用；先提上游，不接再 patch，满足内核语义/无 seam/上游拒绝/连续两版冲突才 fork。

升级 checklist：

1. 读上游 release notes，标破坏性变更；
2. `npm pack` 新版本进 `infra/vendor/dsh/`，更新 `SHA256SUMS` 与 `resolved-tree.txt`；
3. 更新 Dockerfile `ARG`、bundle `engines.dsh`、`release/cloud.json`；
4. 重放 `core/patches/`，能删则删；
5. 跑 `pnpm run check` 与三个 profile 的 `--dump-config`；
6. 构建镜像并做容器冒烟；
7. 记录版本、变更与回滚方式，保留上一个 tarball。

命令：

```bash
pnpm run check
dsh --profile astronexus --dump-config
dsh --profile astronexus-web --dump-config
dsh --profile worker --dump-config
```

相关：[ADR 0005](adr/0005-freeze-dsh-and-couple.md)、[14 云端架构](14-云端记忆与多Agent编排.md)。
