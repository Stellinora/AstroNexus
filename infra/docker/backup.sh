#!/usr/bin/env bash
# B7：备份 DSH_HOME 卷里的会话、记忆/设备库等数据，但不备份凭据与部署配置。
#
# 用法（在要备份的那台 Docker 主机上）：
#   ASTRO_IMAGE=<与运行容器一致的镜像> \
#   DSH_HOME_VOLUME=<DSH_HOME 卷名> \
#     bash infra/docker/backup.sh <输出目录>
#
# 产物：<输出目录>/dsh-home-<UTC 时间戳>.tar.gz（0600）。包含：
#   - memory/memory.db 的 SQLite backup API 一致性快照（含设备库/任务/记忆）
#   - DSH_HOME 下的 sessions、profiles 等其余数据
# 不包含（明确排除，恢复后需从独立的密钥/配置渠道放回）：
#   - 任意层级的 cordis.patch.yml（$DSH_HOME 根部署覆盖 + profile 级覆盖；C1 后不要放静态设备 token）
#   - $DSH_HOME 根目录的 .env 与 .env.*（DSH 可在这里保存 API key/proxy 配置；
#     compose 的宿主 .env/dsh.env 不在这个卷里）
#   - .credentials*（owner cookie 签名密钥/模型凭据等）与 *.key / *.pem
#
# 一致性（M2）：sessions/ 是活动中的 DSH 原生文件，不是 SQLite；本脚本不对磁盘做跨文件的
# 文件系统快照，所以**默认要求该 DSH_HOME 卷当前没有被任何运行中的容器使用**。检测到就拒绝，
# 绝不会替用户停止/重启容器。请先停掉云端服务（例如
#   docker compose -f compose.prod.yml stop dsh
# ），再执行备份；备份后自行启动。memory.db 仍用 SQLite backup API 生成自身的一致性快照。
# 运行中容器用 `docker ps --filter volume=<volume>` 检测；直接写卷挂载点的宿主机进程不在
# 检测范围内，操作者需自行保证没有别的 writer。
#
# 注意：memory.db 里有设备 token 的 SHA-256 哈希和待配对码哈希，不是原始 token；
# 但备份本身仍含全部会话/记忆，按敏感数据保管，异地拷贝前请自行加密。
set -euo pipefail
umask 077

die() { printf '[backup] %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' \
    "Usage: ASTRO_IMAGE=<image> DSH_HOME_VOLUME=<volume> bash infra/docker/backup.sh <output-dir>" \
    "" \
    "Copies sessions + memory/device DB from the named DSH_HOME volume. Excludes" \
    "any cordis.patch.yml, root .env/.env.*, .credentials*, *.key and *.pem. The source" \
    "volume is mounted read-only and must not be in use by a running container (stop the" \
    "cloud service first; this script never stops or restarts containers)."
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

OUT_DIR="${1:-}"
[ -n "$OUT_DIR" ] || { usage >&2; exit 2; }
[ -n "${ASTRO_IMAGE:-}" ] || die "需要 ASTRO_IMAGE（与运行容器一致的镜像）"
[ -n "${DSH_HOME_VOLUME:-}" ] || die "需要 DSH_HOME_VOLUME（例如 astronexus-prod_dsh-home）"
command -v docker >/dev/null || die "需要 docker"
docker volume inspect "$DSH_HOME_VOLUME" >/dev/null 2>&1 \
  || die "找不到卷 $DSH_HOME_VOLUME；先确认 DSH_HOME_VOLUME，不要猜默认卷"

# M2：不在活动卷上直接 tar。sessions/ 不是 SQLite，无法与 memory.db 组成同一时点；
# 脚本只检查并拒绝，不会擅自停容器。用户先停服，再重跑本脚本。
RUNNING="$(docker ps --filter "volume=$DSH_HOME_VOLUME" --format '{{.Names}}' | paste -sd' ' -)"
if [ -n "$RUNNING" ]; then
  die "卷 $DSH_HOME_VOLUME 正被运行中的容器使用：$RUNNING。sessions/ 不是时点一致快照；请先停掉使用该卷的服务（例如 docker compose -f compose.prod.yml stop dsh）再重跑。本脚本不会替你停/重启容器。"
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="dsh-home-${STAMP}.tar.gz"
[ ! -e "$OUT_DIR/$ARCHIVE_NAME" ] || die "$OUT_DIR/$ARCHIVE_NAME 已存在，稍后重试"

docker run --rm --user root \
  -e "BACKUP_NAME=$ARCHIVE_NAME" \
  -e "HOST_UID=$(id -u)" -e "HOST_GID=$(id -g)" \
  -v "$DSH_HOME_VOLUME:/source:ro" \
  -v "$OUT_DIR:/out" \
  --entrypoint sh "$ASTRO_IMAGE" -c '
set -eu
umask 077
work=/tmp/astronexus-backup
mkdir -p "$work/memory"

if [ -f /source/memory/memory.db ]; then
  node --input-type=module -e "
    import { DatabaseSync, backup } from \"node:sqlite\";
    const source = new DatabaseSync(\"/source/memory/memory.db\", { readOnly: true });
    await backup(source, \"$work/memory/memory.db\");
    source.close();
  "
fi

cd /source
tar \
  --exclude="cordis.patch.yml" \
  --exclude=./.credentials \
  --exclude="./.credentials*" \
  --exclude=./.env \
  --exclude="./.env.*" \
  --exclude=./memory/memory.db \
  --exclude="./memory/memory.db-*" \
  --exclude="*.key" \
  --exclude="*.pem" \
  -cf - . | tar -C "$work" -xf -

{
  printf "format=astronexus-dsh-home-backup-v1\n"
  printf "created_at=%s\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$work/MANIFEST"

tar -C "$work" -czf "/out/$BACKUP_NAME" .
chown "$HOST_UID:$HOST_GID" "/out/$BACKUP_NAME"
chmod 600 "/out/$BACKUP_NAME"
'

printf '[backup] 已写入 %s（0600，停服状态下的会话/记忆/设备库备份；.env、cordis.patch.yml、.credentials* 等配置与凭据均已排除）\n' "$OUT_DIR/$ARCHIVE_NAME"
printf '%s\n' '[backup] 存档含敏感数据；异地保存前请加密，并确认恢复流程后再删除源数据。'
