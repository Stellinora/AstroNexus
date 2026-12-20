# infra/vendor/dsh · 冻结的 DSH 产物

本目录冻结 `@deepseek-ai/dsh@0.3.0-rc.4`（策略见 `docs/15-DSH依赖策略.md`、`docs/adr/0005-freeze-dsh-and-couple.md`），
同时保留 `0.3.0-rc.2` 与 `0.2.1-rc.2` 的 tarball，供回滚使用。

| 文件 | 用途 |
|---|---|
| `deepseek-ai-dsh-0.3.0-rc.4.tgz` | 当前冻结版本 `npm pack` 产出的原始 tarball |
| `deepseek-ai-dsh-0.3.0-rc.2.tgz` | 上一版 tarball，仅用于回滚；默认安装与构建不引用 |
| `deepseek-ai-dsh-0.2.1-rc.2.tgz` | 更早的生产基线，仅用于回滚；默认安装与构建不引用 |
| `SHA256SUMS` | 三个 tarball 的校验值，镜像构建前强制校验 |
| `resolved-tree.txt` | 当前冻结版本干净安装后解析出的完整依赖版本快照（含第三方范围解析结果），用于重建比对 |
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

> 目录里同时保留旧 tarball，所以安装**必须写显式版本文件名**（Dockerfile 用
> `./deepseek-ai-dsh-${DSH_VERSION}.tgz`）。用 `./deepseek-ai-dsh-*.tgz` 会匹配到多个版本。

## 生成 resolved-tree.txt

在**与 Docker 构建相同的 registry**（Docker 默认 `https://registry.npmjs.org/`）下，用 Node 24.22.3 /
npm 11.19.1 做一次干净的全局前缀安装，然后遍历安装树收集所有 `package.json`：

```bash
export PATH=/path/to/node-v24.22.3/bin:$PATH
rm -rf /tmp/dsh-install
npm install -g --prefix /tmp/dsh-install --no-fund --no-audit \
  --registry https://registry.npmjs.org/ \
  --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs \
  ./deepseek-ai-dsh-0.3.0-rc.4.tgz "pnpm@12.15.0"

node --input-type=module - <<'EOF'
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = '/tmp/dsh-install/lib/node_modules';
const found = new Set();

function scanPkg(dir) {
  const pj = join(dir, 'package.json');
  if (existsSync(pj)) {
    const { name, version } = JSON.parse(readFileSync(pj, 'utf8'));
    if (name && version) found.add(`${name}@${version}`);
  }
  const nested = join(dir, 'node_modules');
  if (existsSync(nested)) scanNm(nested);
}

function scanNm(nm) {
  for (const entry of readdirSync(nm)) {
    if (entry.startsWith('.')) continue;
    const p = join(nm, entry);
    if (entry.startsWith('@')) {
      for (const sub of readdirSync(p)) scanPkg(join(p, sub));
    } else {
      scanPkg(p);
    }
  }
}

scanNm(root);
const header = '# resolved 2026-12-20, npm 11.19.1, node v24.22.3, registry https://registry.npmjs.org/';
process.stdout.write(header + '\n' + [...found].sort().map((e) => e + '\n').join(''));
EOF
```

把输出写入 `resolved-tree.txt`：头部记录日期、npm/node 版本与 registry，其余为排序去重后的
`name@version`（包含根包 `@deepseek-ai/dsh` 与 `pnpm@12.15.0`，含嵌套 `node_modules`）。
升级日期或工具链变化时同步改头部的日期与版本号。

## 冻结边界（重要）

- **dsh 主包本身**：由 tarball 提供，版本不可漂移，且 `0.3.0-rc.4` 在 registry 被撤下也不影响构建。
- **`@deepseek-ai/dsh-*` 传递依赖**：dsh 的 `package.json` 对它们全部使用精确版本（`0.3.0-rc.4`），因此同样不可漂移。
- **少数依赖仍带范围**（如 `@deepseek-ai/cordis ~4.2.0`、`js-yaml ^4.3.2`、`commander ^15.0.0`，
  以及 cordis 插件等 `@deepseek-ai/*` 包）：构建时仍按 registry 解析。
  这正是 `resolved-tree.txt` 存在的原因——重建后与之 diff，可发现第三方版本漂移。
- 要升级为**完全离线**，需再补一步：把这些传递依赖的 tarball 也 vendored 进来（或用私有 registry 镜像）。当前未做，登记在 `docs/15` §8。

## 升级流程

1. `npm pack @deepseek-ai/dsh@<new> --pack-destination infra/vendor/dsh`（保留上一个版本的 tarball）
2. 更新 `SHA256SUMS`，按上文方法用干净安装重生成 `resolved-tree.txt`；同步修改
   `infra/docker/Dockerfile` 的 `ARG DSH_VERSION`、`plugin-cloud/bundle/package.json` 的 `engines.dsh` 与 `engines.node`、
   根 `package.json` 的 `engines.node`、CI 的 Node 版本、`infra/docker/compose.yml` 的版本与 tag
3. `pnpm run check` + 三个 profile 的 `--dump-config`（本地临时 `DSH_HOME`；2026-12-18 重建的镜像已包含 `astronexus`/`astronexus-web`/`worker` profile（worker 源 + device plugin），主云端旧数据卷不装/不需要 worker；C2 本机模拟设备在自己的 `DSH_HOME` 复制 `profile-worker` 源）
4. `docker compose build` 后跑 `docs/15` §4 的升级 checklist
5. 至少保留上一个版本的 tarball，便于回滚
