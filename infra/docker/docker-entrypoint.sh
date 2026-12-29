#!/usr/bin/env bash
set -euo pipefail

# B6：DSH 启动时会把带一次性 token 的 owner 引导 URL 写进日志。镜像 ENTRYPOINT 的
# log-supervisor.mjs 负责容器级 stdout/stderr 脱敏（含非 Node 子进程）；本脚本再用
# Node --import 预加载做进程内纵深防御。日志只出现脱敏值；完整引导行保存在容器内
# 0600 文件，由受控主机上的 owner 用 docker exec 读取。
# 必须在任何 node/dsh/plugin add/cli render 之前生效，否则早期命令输出不受保护。

# 启动时重置原始捕获文件。预加载器只追加不截断，所以这里（以及 supervisor）是唯一
# 的重置点；这样 DSH 子进程即使清洗掉 DSH_* 环境变量也不会误清空已捕获的引导链接。
bootstrap_file="${DSH_OWNER_BOOTSTRAP_FILE:-/tmp/astronexus-owner-bootstrap-url}"
mkdir -p "$(dirname "$bootstrap_file")"
install -m 600 /dev/null "$bootstrap_file"

if [[ ! -r /opt/astronexus/log-redactor.mjs ]]; then
  printf '[entrypoint] 缺少 /opt/astronexus/log-redactor.mjs；拒绝在启动令牌可能进入日志的情况下启动。\n' >&2
  exit 1
fi
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=file:///opt/astronexus/log-redactor.mjs"

profile="${DSH_PROFILE:-astronexus-web}"
args=(--profile "$profile")

# $DSH_HOME 是卷。卷是构建时从镜像拷过去的副本，所以：
#   1. 镜像里改了 profile 的 bundle（增删插件行），卷上还是旧的；
#   2. 镜像里新增的插件包，卷上的 profile 不认识。
# 这里每次启动补齐 profile 包与链接，但**不再整份覆盖 profile 的 cordis.patch.yml**：
# 该文件是用户/Web UI 写入的覆盖层（模型 provider、默认模型、插件设置等）。
# 镜像管理的 Web/worker 专属行分别在 @astronexus/dsh-web-bundle /
# @astronexus/dsh-worker-bundle；旧卷上残留的镜像行由 profile-migrate.mjs 迁移：
# 只删除与托管行/上一版托管基线完全相同的行，保留用户行。
# 用户数据（会话、凭据、记忆库）一概不动。
case "$profile" in
  *-web) image_profile="/opt/astronexus/profile-web" ;;
  worker) image_profile="/opt/astronexus/profile-worker" ;;
  *) image_profile="/opt/astronexus/profile" ;;
esac
user_profile="${DSH_HOME:-$HOME/.dsh}/profiles/$profile"

if [[ "$profile" == "worker" ]]; then
  # 执行器 profile 只挂 worker bundle 与设备侧权限插件，绝不挂云端 bundle。卷上的旧副本
  # 可能来自更早的镜像，所以只补齐缺失文件，再确保 bundle/插件链接进 profile。
  if [[ -d "$image_profile" ]]; then
    mkdir -p "$user_profile"
    [[ -f "$user_profile/package.json" ]] || cp "$image_profile/package.json" "$user_profile/package.json"
    # Seed a missing profile patch only. An existing patch is the user/device layer and must
    # never be replaced by the image copy; managed worker rows live in the worker bundle.
    for file in cordis.yml cordis.patch.yml; do
      [[ -f "$image_profile/$file" && ! -f "$user_profile/$file" ]] && cp "$image_profile/$file" "$user_profile/$file"
    done
  fi
  if [[ -d /opt/astronexus/worker-bundle ]]; then
    dsh plugin --profile "$profile" add /opt/astronexus/worker-bundle >/dev/null 2>&1 || true
  fi
  if [[ -d /opt/astronexus/device-permission ]]; then
    dsh plugin --profile "$profile" add /opt/astronexus/device-permission >/dev/null 2>&1 || true
  fi
  # The worker bundle carries the executor persona and the privacy/delegation disables. Without
  # it, an empty user layer would silently run a default headless profile, so fail closed.
  if [[ ! -f "$user_profile/node_modules/@astronexus/dsh-worker-bundle/package.json" ]] \
    || ! node -e 'const fs=require("fs");const p=process.argv[1];const d=JSON.parse(fs.readFileSync(p,"utf8"));process.exit((d.dsh?.profile?.bundles??[]).includes("@astronexus/dsh-worker-bundle")?0:1);' "$user_profile/package.json"; then
    printf '[entrypoint] worker bundle 未安装到 profile；拒绝在缺少执行器人格/关闭项的情况下启动。\n' >&2
    exit 1
  fi
  if [[ -f "$user_profile/cordis.patch.yml" ]] \
    && [[ -f /opt/astronexus/worker-bundle/cordis.patch.yml ]] \
    && [[ -f /opt/astronexus/profile-migrate.mjs ]]; then
    node /opt/astronexus/profile-migrate.mjs \
      "$user_profile/cordis.patch.yml" \
      /opt/astronexus/worker-bundle/cordis.patch.yml \
      "$user_profile/.astronexus-managed-worker.patch.yml" \
      || printf '[entrypoint] worker profile patch 迁移失败；保留现有配置并继续启动。\n' >&2
  fi
else
  if [[ -d "$image_profile" ]]; then
    mkdir -p "$user_profile"
    [[ -f "$user_profile/package.json" ]] || cp "$image_profile/package.json" "$user_profile/package.json"
    # Seed a missing profile patch only. An existing patch is the user/Web-UI layer and must
    # never be replaced by the image copy; managed rows live in the web bundle instead.
    for file in cordis.yml cordis.patch.yml; do
      [[ -f "$image_profile/$file" && ! -f "$user_profile/$file" ]] && cp "$image_profile/$file" "$user_profile/$file"
    done
  fi

  for bundle in /opt/astronexus/bundle /opt/astronexus/temporary-key /opt/astronexus/identity /opt/astronexus/workspace /opt/astronexus/gateway /opt/astronexus/reflect /opt/astronexus/memory /opt/astronexus/orchestrate /opt/astronexus/device-provider /opt/astronexus/permission /opt/astronexus/session-ops /opt/astronexus/web-search; do
    [[ -d "$bundle" ]] || continue
    dsh plugin --profile "$profile" add "$bundle" >/dev/null 2>&1 || true
  done
  if [[ "$profile" == *-web ]]; then
    for bundle in /opt/astronexus/theme /opt/astronexus/ui /opt/astronexus/client-gateway /opt/astronexus/web-bundle; do
      [[ -d "$bundle" ]] || continue
      dsh plugin --profile "$profile" add "$bundle" >/dev/null 2>&1 || true
    done
    if [[ -f "$user_profile/cordis.patch.yml" ]] \
      && [[ -f /opt/astronexus/web-bundle/cordis.patch.yml ]] \
      && [[ -f /opt/astronexus/profile-migrate.mjs ]]; then
      if node -e 'const fs=require("fs");const p=process.argv[1];const d=JSON.parse(fs.readFileSync(p,"utf8"));process.exit((d.dsh?.profile?.bundles??[]).includes("@astronexus/dsh-web-bundle")?0:1);' "$user_profile/package.json"; then
        node /opt/astronexus/profile-migrate.mjs \
          "$user_profile/cordis.patch.yml" \
          /opt/astronexus/web-bundle/cordis.patch.yml \
          "$user_profile/.astronexus-managed-web.patch.yml" \
          || printf '[entrypoint] profile patch 迁移失败；保留现有配置并继续启动。\n' >&2
      else
        printf '[entrypoint] web bundle 未安装到 profile；跳过 profile patch 迁移，保留现有配置。\n' >&2
      fi
    fi
  fi
fi

# 设备委派路由由设备库的 route 表现决定，而 DSH 的 subagent provider/tool 行在组合时就固定。
# 官方镜像因此为每个非 worker profile 维护一个生成的 --patch overlay：
#   $DSH_HOME/device-routes.patch.yml
# 启动时按当前 route 表生成；之后 gateway/CLI 在显式启用/停用/吊销设备路由时原子更新它，
# DSH 的 --patch watcher 会热重载。路由仍默认未配置，只有显式 --enable 才会生成行。
# 如果操作者的 cordis.patch.yml 还保留旧版手工 render 的路由行，则保持旧行为，不生成第二份
# 以避免重复 provider/tool 行；doctor 会提示迁移。
if [[ "$profile" != "worker" && -f /opt/astronexus/gateway/cli.mjs ]]; then
  route_overlay="${DSH_HOME:-$HOME/.dsh}/device-routes.patch.yml"
  deployment_patch="${DSH_HOME:-$HOME/.dsh}/cordis.patch.yml"
  legacy_route_rows=0
  if [[ -f "$deployment_patch" ]] \
    && grep -Eq '^[[:space:]]*-[[:space:]]+id:[[:space:]]+(tool-subagent-device|astronexus-device-provider-)' "$deployment_patch"; then
    legacy_route_rows=1
  fi
  if [[ "$legacy_route_rows" -eq 1 ]]; then
    printf '[entrypoint] %s 含旧版手工设备路由行；保持旧 overlay，不生成托管 %s。迁移说明见 infra/docker/README.md（C8）。\n' \
      "$deployment_patch" "$route_overlay" >&2
  else
    route_overlay_tmp="${route_overlay}.$$.tmp"
    if node /opt/astronexus/gateway/cli.mjs render > "$route_overlay_tmp"; then
      chmod 644 "$route_overlay_tmp"
      mv -f "$route_overlay_tmp" "$route_overlay"
      args+=(--patch "$route_overlay")
    else
      rm -f "$route_overlay_tmp"
      printf '[entrypoint] 生成设备路由 overlay 失败；拒绝以缺少设备委派路由的配置启动。\n' >&2
      exit 1
    fi
  fi
fi

if [[ "$profile" == *-web ]]; then
  dsh_host="$(hostname -i | awk '{print $1}')"
  args+=(--no-open --host "$dsh_host")
  # The Client Gateway relays to the same Web listener; inside the container it
  # is bound to the container IP, not loopback.
  export CLIENT_GATEWAY_UPSTREAM_HOST="${CLIENT_GATEWAY_UPSTREAM_HOST:-$dsh_host}"
  if [[ -n "${DSH_PUBLIC_URL:-}" ]]; then
    args+=(--public-url "$DSH_PUBLIC_URL")
  fi
  if [[ -n "${DSH_TRUSTED_HOST:-}" ]]; then
    args+=(--trusted-host "$DSH_TRUSTED_HOST")
  fi
fi

exec dsh "${args[@]}" "$@"
