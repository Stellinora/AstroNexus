#!/usr/bin/env bash
# AstroNexus Cloud 发布包内的升级入口。
#
# 从“新版本”的发布包运行本脚本，把它应用到已有的部署目录（通常由上一版 deploy.sh 部署）。
# 流程：停服 → 用本发布包内的 backup.sh 做停服一致性备份 → 替换发布包管理的文件 →
# 把 .env 的 ASTRO_IMAGE 重新固定到本版不可变引用 → 预检 → 启动。
# 不会删除数据卷，不会覆盖 .env / dsh.env / cordis.patch.yml 中操作者自己的配置，也不会
# 自动回滚；备份路径与旧镜像会在失败时打印出来，供人工处理。
set -euo pipefail

die() { printf '[upgrade] %s\n' "$*" >&2; exit 1; }
say() { printf '[upgrade] %s\n' "$*"; }
warn() { printf '[upgrade] WARN: %s\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Usage: bash upgrade.sh --target <existing-install-dir> [--backup-dir <dir>] [--no-start] [--help]

Apply this versioned release bundle to an existing deployment directory created by a
previous published release bundle.

  --target <dir>      Existing deployment directory (contains .env, compose.prod.yml,
                      backup.sh and release.env). Required.
  --backup-dir <dir>  Where to write the consistent pre-upgrade backup. Default:
                      <target>/backups. The backup is sensitive; protect it accordingly.
  --no-start          Update files/config and run preflight, but leave the service stopped.
  --help              Show this help.

The script always stops the cloud service and runs this release's backup.sh first, using
the target deployment's current ASTRO_IMAGE so the old image's node:sqlite performs the
snapshot. It never starts/stops unrelated containers and never deletes volumes or user
config. It refuses workflow_dispatch verification bundles. There is no automatic rollback.
EOF
}

TARGET=""
BACKUP_DIR=""
NO_START=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --target)
      [ "$#" -ge 2 ] || die "--target 需要一个目录"
      TARGET="$2"; shift 2 ;;
    --backup-dir)
      [ "$#" -ge 2 ] || die "--backup-dir 需要一个目录"
      BACKUP_DIR="$2"; shift 2 ;;
    --no-start) NO_START=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$ROOT/release.env" ] || die "release.env 缺失；这不是完整的 release 部署包"
# shellcheck disable=SC1091
. "$ROOT/release.env"

[ "${RELEASE_MODE:-}" = "release" ] || die "当前包是 workflow_dispatch 验证构建，镜像未发布，拒绝升级"
[ "${IMAGE_PUBLISHED:-}" = "true" ] || die "镜像未发布（IMAGE_PUBLISHED=${IMAGE_PUBLISHED:-missing}），拒绝升级"
[ -n "${PRODUCT_VERSION:-}" ] && [ -n "${RELEASE_TAG:-}" ] && [ -n "${DSH_VERSION:-}" ] || die "release.env 缺少产品/DSH/标签版本信息"
[[ "${IMAGE_REF:-}" =~ ^ghcr\.io/[a-z0-9-]+/[a-z0-9._-]+:cloud-v[0-9][^@]*@sha256:[0-9a-f]{64}$ ]] \
  || die "release.env 的 IMAGE_REF 不是固定的 GHCR 不可变引用"

env_get() {
  local key="$1" file="$2" line value
  line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
  value="${line#*=}"
  case "$value" in
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
    \'*\') value="${value#\'}"; value="${value%\'}" ;;
  esac
  printf '%s' "$value"
}

# The DSH process runs as uid 10001. Probe through the new image so this also
# works when the deployment operator is not root; if the workspace root is not
# writable, repair its ownership with a one-off privileged container. Do not
# recursively chown arbitrary existing workspace contents.
ensure_workspace_writable() {
  local workspace_dir="$1" image="$2" workspace_abs
  [ -d "$workspace_dir" ] || mkdir -p "$workspace_dir" || die "无法创建 WORKSPACE_DIR=$workspace_dir"
  workspace_abs="$(cd "$workspace_dir" && pwd)" || die "无法解析 WORKSPACE_DIR=$workspace_dir"
  [ "$workspace_abs" != "/" ] || die "WORKSPACE_DIR 不能是 /"
  if docker run --rm --user 10001:10001 --volume "$workspace_abs:/workspace" \
    --entrypoint sh "$image" \
    -c 'f="$(mktemp /workspace/.astronexus-write-probe.XXXXXX)" && rm -f "$f"' >/dev/null 2>&1; then
    say "WORKSPACE_DIR=$workspace_abs 对容器内 uid 10001 可写"
    return 0
  fi
  warn "WORKSPACE_DIR=$workspace_abs 对容器内 uid 10001 不可写；尝试把目录属主修正为 10001:10001"
  if docker run --rm --user 0:0 --volume "$workspace_abs:/workspace" \
    --entrypoint chown "$image" 10001:10001 /workspace \
    && docker run --rm --user 10001:10001 --volume "$workspace_abs:/workspace" \
      --entrypoint sh "$image" \
      -c 'f="$(mktemp /workspace/.astronexus-write-probe.XXXXXX)" && rm -f "$f"' >/dev/null 2>&1; then
    say "WORKSPACE_DIR 属主已修正为 10001:10001"
    return 0
  fi
  die "无法让 WORKSPACE_DIR=$workspace_abs 对容器内 uid 10001 可写；若 Docker 为 rootless，请在宿主机把该目录交给 uid 10001，或改用可写目录后重试"
}

[ -n "$TARGET" ] || { usage >&2; die "必须用 --target 指定已有部署目录"; }
[ -d "$TARGET" ] || die "目标部署目录不存在：$TARGET"
TARGET="$(cd "$TARGET" && pwd)"

for required in .env compose.prod.yml backup.sh restore.sh release.env; do
  [ -f "$TARGET/$required" ] || die "目标 $TARGET 缺少 $required；它不是由发布部署包管理的目录"
done
grep -qx 'RELEASE_MODE=release' "$TARGET/release.env" || die "目标不是已发布的 release 部署目录；拒绝升级"

MANAGED_FILES=(
  compose.prod.yml
  .env.example
  dsh.env.example
  cordis.patch.example.yml
  backup.sh
  restore.sh
  deploy.sh
  upgrade.sh
  README.md
  release.json
  release.env
  SHA256SUMS
)
# 在停服/备份前先确认新包完整，避免只替换了一部分受管文件后才发现缺少文件。
for file in "${MANAGED_FILES[@]}"; do
  [ -f "$ROOT/$file" ] || die "新发布包缺少 $file，无法升级；目标未作任何修改"
done

old_version="$(env_get PRODUCT_VERSION "$TARGET/release.env")"
[ -n "$old_version" ] || old_version="(unknown)"
old_image="$(env_get ASTRO_IMAGE "$TARGET/.env")"
volume="$(env_get DSH_HOME_VOLUME "$TARGET/.env")"
[ -n "$old_image" ] || die "目标 .env 缺少 ASTRO_IMAGE，无法确定当前运行镜像与备份辅助镜像"
[ -n "$volume" ] || die "目标 .env 缺少 DSH_HOME_VOLUME；升级前备份无法确定数据卷，拒绝继续"

command -v docker >/dev/null 2>&1 || die "需要 Docker"
docker compose version >/dev/null 2>&1 || die "需要 Docker Compose v2（docker compose）"

if [ -z "$BACKUP_DIR" ]; then
  BACKUP_DIR="$TARGET/backups"
fi
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

say "升级目标：$TARGET（$old_version → $PRODUCT_VERSION）；旧镜像：$old_image"

say "停止云端服务（只为一致性备份；不触碰其它容器）"
( cd "$TARGET" && docker compose -f compose.prod.yml stop dsh )

say "备份当前 DSH_HOME 卷 $volume 到 $BACKUP_DIR（使用本发布的 backup.sh）"
# 用新发布包里的 backup.sh，而不是目标目录里可能仍带旧 bug 的副本；仍用目标当前的旧镜像，
# 保证快照由正在使用的旧镜像里的 node:sqlite 生成。这样从受 WAL 只读打开问题影响的旧
# 版本升级时，升级前备份不会卡在旧脚本上。
if ! ( cd "$TARGET" && ASTRO_IMAGE="$old_image" DSH_HOME_VOLUME="$volume" bash "$ROOT/backup.sh" "$BACKUP_DIR" ); then
  printf '%s\n' "[upgrade] 备份失败，升级中止，未修改目标文件。" >&2
  if ( cd "$TARGET" && docker compose -f compose.prod.yml start dsh ); then
    printf '%s\n' "[upgrade] 已尝试重新启动旧服务；请检查备份失败原因并确认服务状态。" >&2
  else
    printf '%s\n' "[upgrade] 重新启动旧服务也失败了；请人工检查 docker compose ps/logs 后再处理。" >&2
  fi
  die "升级中止"
fi

succeeded=0
on_exit() {
  local rc=$?
  if [ "$succeeded" -ne 1 ] && [ "$rc" -ne 0 ]; then
    printf '[upgrade] 升级未完成（退出码 %s）。旧镜像：%s；旧版本：%s；备份目录：%s。\n' "$rc" "$old_image" "$old_version" "$BACKUP_DIR" >&2
    printf '%s\n' '[upgrade] 服务可能处于停止状态。修复后可重新运行本升级，或把 .env 的 ASTRO_IMAGE 改回旧镜像（记录其不可变引用）并执行 docker compose -f compose.prod.yml up -d；不要删除数据卷与备份。' >&2
  fi
}
trap on_exit EXIT

# 备份成功后才替换发布包管理的文件；用户配置（.env/dsh.env/cordis.patch.yml）与数据不动。
for file in "${MANAGED_FILES[@]}"; do
  cp -p "$ROOT/$file" "$TARGET/$file"
done

# 把 .env 的 ASTRO_IMAGE 重新固定到新版本的不可变引用（tag@digest）。
update_env_image() {
  local file="$1" new_value="$2" tmp
  tmp="$(mktemp "${file}.XXXXXX")"
  if ! awk -v value="$new_value" '
    BEGIN { updated = 0 }
    /^ASTRO_IMAGE=/ { print "ASTRO_IMAGE=" value; updated = 1; next }
    { print }
    END { if (!updated) exit 2 }
  ' "$file" > "$tmp"; then
    rm -f "$tmp"
    die "无法在 $file 中更新 ASTRO_IMAGE 行"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}
update_env_image "$TARGET/.env" "$IMAGE_REF"

say "校验 compose 配置与新镜像"
( cd "$TARGET" && docker compose -f compose.prod.yml config --quiet )
docker pull "$IMAGE_REF"
( cd "$TARGET" && docker run --rm --entrypoint dsh "$IMAGE_REF" --profile astronexus-web --dump-config >/dev/null )
( cd "$TARGET" && docker run --rm --entrypoint dsh "$IMAGE_REF" --profile worker --dump-config >/dev/null )

workspace_dir="$(env_get WORKSPACE_DIR "$TARGET/.env")"
[ -n "$workspace_dir" ] || workspace_dir="./workspace"
say "检查 WORKSPACE_DIR 对容器内 uid 10001 的可写性"
( cd "$TARGET" && ensure_workspace_writable "$workspace_dir" "$IMAGE_REF" )

if [ "$NO_START" -eq 0 ]; then
  say "启动升级后的云端服务（不输出启动日志）"
  ( cd "$TARGET" && docker compose -f compose.prod.yml up -d --wait --wait-timeout 180 )
  ( cd "$TARGET" && docker compose -f compose.prod.yml ps )
  say "升级后自检设备委派路由（不读取/输出设备凭据或配对码）"
  ( cd "$TARGET" && docker compose -f compose.prod.yml exec -T dsh \
    node /opt/astronexus/gateway/cli.mjs doctor )
else
  say "--no-start 生效：配置与镜像已准备好，服务保持停止。确认后运行：cd $TARGET && docker compose -f compose.prod.yml up -d"
fi

succeeded=1
say "升级完成：$old_version → $PRODUCT_VERSION；备份位于 $BACKUP_DIR（含会话/记忆，按敏感数据保管，异地保存前先加密）"
say "请确认健康状态、根路径 401、owner 会话与设备在线/能力；回滚时把 .env 指回上一枚记录的不可变镜像并重新 up -d。"
