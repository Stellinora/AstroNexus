#!/usr/bin/env bash
# B7：把 backup.sh 的存档恢复到**空**的 DSH_HOME 卷（默认不覆盖任何现有卷）。
#
# 用法：
#   ASTRO_IMAGE=<与运行容器一致的镜像> \
#   DSH_HOME_VOLUME=<目标卷名> \
#     bash infra/docker/restore.sh <dsh-home-*.tar.gz>
#
# 目标卷不存在时会新建；已存在且非空时拒绝执行。要恢复并替换旧数据，请先恢复到一个
# 新卷、用临时容器/compose 验收，再显式切换 compose 的 DSH_HOME_VOLUME，脚本不删除卷。
# 存档里的任意层级 cordis.patch.yml、根 .env/.env.* 与 .credentials* / *.key / *.pem 会被视为
# 不允许项：部署配置、DSH 的 API key/proxy 环境、owner cookie 签名密钥与模型 key 必须从独立的
# 密钥/配置渠道放回。profile 级 cordis.patch.yml 是用户/Web UI 层，不在存档里；入口脚本只在缺失时播种空用户层，不会覆盖或恢复用户 provider。
set -euo pipefail
umask 077

die() { printf '[restore] %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' \
    "Usage: ASTRO_IMAGE=<image> DSH_HOME_VOLUME=<volume> bash infra/docker/restore.sh <backup.tar.gz>" \
    "" \
    "Restores an astronexus-dsh-home-backup-v1 archive into an empty volume. Refuses existing" \
    "non-empty volumes and archives that carry deployment config/credential files."
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
esac

ARCHIVE="${1:-}"
[ -n "$ARCHIVE" ] || { usage >&2; exit 2; }
[ -f "$ARCHIVE" ] || die "找不到存档 $ARCHIVE"
[ -n "${ASTRO_IMAGE:-}" ] || die "需要 ASTRO_IMAGE（与运行容器一致的镜像）"
[ -n "${DSH_HOME_VOLUME:-}" ] || die "需要 DSH_HOME_VOLUME（目标卷名；脚本不会删已有卷）"
command -v docker >/dev/null || die "需要 docker"
command -v tar >/dev/null || die "需要 tar"

LIST="$(mktemp)"
NORMALIZED="$(mktemp)"
trap 'rm -f "$LIST" "$NORMALIZED"' EXIT
tar -tzf "$ARCHIVE" >"$LIST"

# 只接受本仓库约定格式；拒绝绝对路径、.. 路径穿越和其它形状的成员。
BAD="$(awk '($0 != "." && $0 !~ /^\.\//) || $0 ~ /(^|\/)\.\.(\/|$)/ { bad=$0 } END { if (bad != "") print bad }' "$LIST")"
[ -z "$BAD" ] || die "存档包含不支持的路径成员：$BAD"
# 规范化成员名后再检查根 .env/.env.* 与部署配置/凭据；././.env、.//.env 等在解包后
# 都等价于根 .env，不能用重复前导 ./ 或斜杠绕过。
awk '
  {
    p=$0
    while (substr(p,1,2) == "./") p=substr(p,3)
    gsub(/\/+/, "/", p)
    sub(/^\/+/, "", p)
    sub(/\/$/, "", p)
    print p
  }
' "$LIST" >"$NORMALIZED"
if grep -Eq '(^\.env$|^\.env\.[^/]*$|(^|/)cordis\.patch\.yml$|(^|/)\.credentials[^/]*$|(^|/)[^/]*\.(key|pem)$|(^|/)id_rsa[^/]*$)' "$NORMALIZED"; then
  die "存档里有部署配置/凭据文件（cordis.patch.yml、根 .env/.env.*、.credentials*、*.key、*.pem 等）；拒绝恢复。请从独立渠道提供这些文件。"
fi
MANIFEST="$(tar -xOzf "$ARCHIVE" ./MANIFEST 2>/dev/null || true)"
printf '%s\n' "$MANIFEST" | grep -qx 'format=astronexus-dsh-home-backup-v1' \
  || die "不是 astronexus-dsh-home-backup-v1 格式的存档（缺少 MANIFEST）"

if ! docker volume inspect "$DSH_HOME_VOLUME" >/dev/null 2>&1; then
  docker volume create "$DSH_HOME_VOLUME" >/dev/null
  printf '[restore] 已新建目标卷 %s\n' "$DSH_HOME_VOLUME"
fi
if ! docker run --rm --user root --entrypoint sh -v "$DSH_HOME_VOLUME:/target" "$ASTRO_IMAGE" \
  -c 'if [ -n "$(ls -A /target 2>/dev/null)" ]; then exit 3; fi'; then
  die "目标卷 $DSH_HOME_VOLUME 非空或不可检查；拒绝覆盖。请恢复到新卷后验收，再切换 DSH_HOME_VOLUME。"
fi

ARCHIVE_DIR="$(cd "$(dirname "$ARCHIVE")" && pwd)"
ARCHIVE_BASE="$(basename "$ARCHIVE")"
docker run --rm --user root \
  -e "BACKUP_NAME=$ARCHIVE_BASE" \
  -v "$DSH_HOME_VOLUME:/target" \
  -v "$ARCHIVE_DIR:/backup:ro" \
  --entrypoint sh "$ASTRO_IMAGE" -c '
set -eu
umask 077
tar -xzf "/backup/$BACKUP_NAME" -C /target --no-same-owner
chown -R 10001:10001 /target
if [ -f /target/memory/memory.db ]; then
  # 备份快照可能是 WAL 模式；直接在 /target 上只读打开会让 SQLite 以 root 身份创建
  # memory.db-shm/-wal，落在已 chown 给 10001 的卷里并保持 root 属主，容器里 uid 10001
  # 随后打开同一个库就会失败。改在可写临时副本上校验，绝不改动目标卷里的属主/文件。
  check="$(mktemp -d /tmp/astronexus-restore-check.XXXXXX)"
  trap "rm -rf \"\$check\"" EXIT
  for suffix in "" -wal -shm -journal; do
    if [ -f "/target/memory/memory.db$suffix" ]; then
      cp "/target/memory/memory.db$suffix" "$check/memory.db$suffix"
    fi
  done
  chmod -R u+rwX "$check"
  node -e "
    const { DatabaseSync } = require(\"node:sqlite\");
    const db = new DatabaseSync(process.argv[1]);
    const rows = db.prepare(\"PRAGMA integrity_check\").all();
    db.close();
    if (rows.length !== 1 || rows[0].integrity_check !== \"ok\") process.exit(1);
  " "$check/memory.db"
fi
'

printf '[restore] 已恢复到卷 %s。\n' "$DSH_HOME_VOLUME"
printf '%s\n' '[restore] 部署配置（cordis.patch.yml）、DSH_HOME 的 .env/.env.* 与 .credentials* 不在此存档里：'
printf '%s\n' '[restore] 请从独立渠道放回，再启动 compose 并用 --dump-config / 设备 CLI list / 会话检查验收。'
