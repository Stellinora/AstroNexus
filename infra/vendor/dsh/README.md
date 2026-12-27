# infra/vendor/dsh · 冻结的 DSH 产物

本目录冻结 `@deepseek-ai/dsh@0.3.0-rc.4`，同时保留 `0.3.0-rc.2` 与 `0.2.1-rc.2` 的 tarball 供回滚。策略见 `docs/15-DSH依赖策略.md` 与 `docs/adr/0005-freeze-dsh-and-couple.md`。

| 文件 | 用途 |
|---|---|
| `deepseek-ai-dsh-0.3.0-rc.4.tgz` | 当前冻结版本的原始 tarball |
| `deepseek-ai-dsh-0.3.0-rc.2.tgz` | 上一版 tarball，仅用于回滚 |
| `deepseek-ai-dsh-0.2.1-rc.2.tgz` | 更早的 tarball，仅用于回滚 |
| `SHA256SUMS` | 三个 tarball 的校验值，镜像构建前强制校验 |
| `resolved-tree.txt` | 当前冻结版本干净安装后的完整依赖版本快照，用于重建比对 |
| `README.md` | 本文件 |

## 校验

```bash
cd infra/vendor/dsh
sha256sum -c SHA256SUMS
```

## 安装（镜像内使用）

```bash
npm install -g --no-fund --no-audit \
  --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs \
  ./deepseek-ai-dsh-0.3.0-rc.4.tgz "pnpm@12.15.0"
dsh --version   # 必须等于 0.3.0-rc.4
```

目录同时保留旧 tarball，安装必须写显式版本文件名（Dockerfile 使用 `./deepseek-ai-dsh-${DSH_VERSION}.tgz`），不能用通配符。

## resolved-tree.txt

在与 Docker 构建相同的 registry 下，对当前冻结版本做一次干净的全局前缀安装，遍历安装树收集所有 `package.json` 的 `name@version`，排序去重后写入。头部记录生成时的 npm/node 版本与 registry；升级版本或工具链时同步更新。`resolved-tree.txt` 是生成数据，不手改。

## 冻结边界

- `dsh` 主包由 tarball 提供，版本不可漂移；`@deepseek-ai/dsh-*` 传递依赖使用精确版本，同样不可漂移。
- 少数依赖仍带范围（如 `@deepseek-ai/cordis ~4.2.0`、`js-yaml ^4.3.2`、`commander ^15.0.0` 及部分 `@deepseek-ai/*` 插件包），构建时按 registry 解析；重建后与 `resolved-tree.txt` diff 可发现版本漂移。
- 当前未完全离线；补齐传递依赖 tarball 或使用私有 registry 镜像后才能完全离线。

## 升级

1. `npm pack @deepseek-ai/dsh@<new> --pack-destination infra/vendor/dsh`，保留上一版 tarball。
2. 更新 `SHA256SUMS`，按上文重生成 `resolved-tree.txt`，并同步 `infra/docker/Dockerfile` 的 `ARG DSH_VERSION`、`plugin-cloud/bundle/package.json` 的 `engines.dsh`/`engines.node`、根 `package.json` 的 `engines.node`、CI Node 版本与 `infra/docker/compose.yml` 的版本/tag。
3. 跑 `pnpm run check` 与 `astronexus`/`astronexus-web`/`worker` 三个 profile 的 `--dump-config`。
4. 构建镜像并跑 `docs/15` §4 的升级 checklist。
5. 至少保留上一版 tarball 供回滚。
