#!/usr/bin/env bash
# AstroNexus Cloud 发布包内的部署入口。
#
# 只使用本包 release.env 固定的不可变镜像与版本；不会从 main、latest 或本机漂移 tag 取内容。
# 发布包不携带任何密钥：.env / dsh.env / cordis.patch.yml 的骨架由本脚本首次运行时创建，
# 由部署主机上的操作者从私有渠道填写。请勿提交这些文件，也不要打印其内容。
set -euo pipefail

die() { printf '[deploy] %s\n' "$*" >&2; exit 1; }
say() { printf '[deploy] %s\n' "$*"; }
warn() { printf '[deploy] WARN: %s\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Usage: bash deploy.sh [--prepare] [--help]

Prepare or start the cloud deployment from this versioned release bundle. The bundle must
come from a published GitHub Release (workflow_dispatch verification bundles are refused).

  --prepare   Create missing private config skeletons from the examples (never overwrite
              existing ones), verify the pinned image, then exit. Does not require Docker.
  --help      Show this help.

The first normal run may stop after creating .env / dsh.env / cordis.patch.yml when private
values are still placeholders. Fill them on the host, then rerun deploy.sh. The bundle ships
no secrets; never commit .env, dsh.env or cordis.patch.yml.
EOF
}

PREPARE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --prepare) PREPARE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown argument: $1" ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

[ -f release.env ] || die "release.env 缺失；这不是完整的 release 部署包"
# shellcheck disable=SC1091
. ./release.env

[ "${RELEASE_MODE:-}" = "release" ] || die "当前包是 workflow_dispatch 验证构建（RELEASE_MODE=${RELEASE_MODE:-missing}），镜像未发布，拒绝部署；请使用 GitHub Release 中的部署包"
[ "${IMAGE_PUBLISHED:-}" = "true" ] || die "镜像未发布（IMAGE_PUBLISHED=${IMAGE_PUBLISHED:-missing}），拒绝部署"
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

# The DSH process runs as uid 10001. Probe through the pinned image so this also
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

# 只创建缺失的骨架；已有配置一律保留。
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  say "已从 .env.example 创建 .env（非敏感运行配置；按需修改绑定地址、卷与工作区）"
fi
if [ ! -f dsh.env ]; then
  cp dsh.env.example dsh.env
  chmod 600 dsh.env
  say "已从 dsh.env.example 创建 dsh.env（只填云端自己的 provider key，保持 0600）"
fi
if [ ! -f cordis.patch.yml ]; then
  cp cordis.patch.example.yml cordis.patch.yml
  say "已从 cordis.patch.example.yml 创建 cordis.patch.yml（只放非凭据部署覆盖）"
fi

current_image="$(env_get ASTRO_IMAGE .env)"
[ -n "$current_image" ] || die ".env 缺少 ASTRO_IMAGE；本发布固定镜像为 $IMAGE_REF"
[ "$current_image" = "$IMAGE_REF" ] || die ".env 的 ASTRO_IMAGE=$current_image 与本发布固定镜像 $IMAGE_REF 不一致；请使用与目标版本对应的发布包，不要写入 latest 或其它镜像"

workspace_dir="$(env_get WORKSPACE_DIR .env)"
[ -n "$workspace_dir" ] || workspace_dir="./workspace"
if [ ! -d "$workspace_dir" ]; then
  mkdir -p "$workspace_dir" || die "无法创建 WORKSPACE_DIR=$workspace_dir"
  say "已创建 WORKSPACE_DIR=$workspace_dir"
fi

config_file="$(env_get DSH_CONFIG_FILE .env)"
[ -n "$config_file" ] || config_file="./cordis.patch.yml"
[ -f "$config_file" ] || die "DSH_CONFIG_FILE=$config_file 不存在；请先准备该非凭据覆盖文件（本包示例为 cordis.patch.yml）"
env_file="$(env_get DSH_ENV_FILE .env)"
[ -n "$env_file" ] || env_file="./dsh.env"
[ -f "$env_file" ] || die "DSH_ENV_FILE=$env_file 不存在；请准备仅含云端凭据的 0600 文件"

bind_addr="$(env_get DSH_BIND_ADDR .env)"
[ -n "$bind_addr" ] || bind_addr="127.0.0.1"
case "$bind_addr" in
  0.0.0.0|::) die "DSH_BIND_ADDR=$bind_addr 会暴露到所有接口；请保持回环或填写受控的 tailnet/内网地址" ;;
esac

if [ "$PREPARE" -eq 1 ]; then
  say "配置准备完成（未启动服务）。请编辑 .env、$env_file 与 $config_file，然后在 $ROOT 运行：bash deploy.sh"
  exit 0
fi

if grep -q 'REPLACE_WITH_' .env; then
  die ".env 仍有 REPLACE_WITH_* 占位符（行号：$(grep -n 'REPLACE_WITH_' .env | cut -d: -f1 | paste -sd, -)）；填写后再运行 deploy.sh"
fi
if grep -Eq '^OPENCODE_API_KEY=(REPLACE_WITH_CLOUD_PROVIDER_KEY)?$' "$env_file"; then
  die "$env_file 的 OPENCODE_API_KEY 仍是占位符或空值；请在部署主机上填入云端自己的 key（不要提交、不要发到聊天或日志）"
fi

command -v docker >/dev/null 2>&1 || die "需要 Docker"
docker compose version >/dev/null 2>&1 || die "需要 Docker Compose v2（docker compose）"

say "预检固定镜像 $IMAGE_REF"
docker pull "$IMAGE_REF"
docker compose -f compose.prod.yml config --quiet
docker run --rm --entrypoint dsh "$IMAGE_REF" --profile astronexus-web --dump-config >/dev/null
docker run --rm --entrypoint dsh "$IMAGE_REF" --profile worker --dump-config >/dev/null

say "检查 WORKSPACE_DIR 对容器内 uid 10001 的可写性"
ensure_workspace_writable "$workspace_dir" "$IMAGE_REF"

say "启动云端服务（不输出启动日志；日志可能含 owner 引导信息，按敏感数据处理）"
docker compose -f compose.prod.yml up -d --wait --wait-timeout 180
docker compose -f compose.prod.yml ps
say "部署后自检设备委派路由（不读取/输出设备凭据或配对码）"
docker compose -f compose.prod.yml exec -T dsh \
  node /opt/astronexus/gateway/cli.mjs doctor
say "完成。首次 owner 登录请按 README 使用 DSH 的登录链接/QR；不要把启动日志粘贴到聊天或工单。"
