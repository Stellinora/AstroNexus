# 基础镜像按 digest 固定（linux/amd64，node:24.22.3-bookworm-slim）。
# DSH 0.3 的 engines 要求 node ^24.22.3 || >=26.13.1；旧 digest 的 NODE_VERSION=24.22.2，不满足。
# Docker Hub 直连不可达时，可通过 NODE_IMAGE 指向同一 digest 的可达镜像源；默认仍钉官方 digest。
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
FROM ${NODE_IMAGE}

# 构建上下文是仓库根（compose：../..；CI：.），本文件在 infra/docker。
# 镜像内的 /opt/astronexus/* 路径约定保持不变；这里只使用新布局下的源路径。
ARG DSH_VERSION=0.3.0-rc.4

ENV DSH_HOME=/home/dsh/.dsh \
    NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    ASTRONEXUS_CLIENT_RELEASE_SIGNING_KEYS_PATH=/opt/astronexus/client-release-keys.json

RUN apt-get update \
 && apt-get install -y --no-install-recommends patch ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# 只从 vendored tarball 安装（ADR 0005 §1、docs/15 §2.2）：先校验 sha256，再装本地包，
# 最后断言 dsh --version 与 ARG 一致。registry 只用于解析 DSH 的第三方传递依赖。
# 传递依赖尚未 vendor 化（docs/15 §8），因此这一步仍需要网络。
COPY infra/vendor/dsh /opt/astronexus/vendor/dsh

# 上游部分包带 install scripts；npm 11+ 默认拦截，这里显式放行。
RUN set -eux; \
    cd /opt/astronexus/vendor/dsh; \
    sha256sum -c SHA256SUMS; \
    npm install -g --no-fund --no-audit \
      --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs \
      "./deepseek-ai-dsh-${DSH_VERSION}.tgz" \
      "pnpm@12.15.0"; \
    npm cache clean --force

# 冻结断言的运行时一半：tarball 装错版本、或 registry 上有同名包被误装，都在这里失败。
RUN set -eux; \
    version="$(dsh --version)"; \
    [ "$version" = "${DSH_VERSION}" ] || { echo "dsh --version = $version, expected ${DSH_VERSION}" >&2; exit 1; }

WORKDIR /opt/astronexus
COPY core/profiles/astronexus ./profile
COPY core/profiles/astronexus-web ./profile-web
# 执行器 profile 也进镜像：同一份镜像可以当云端，也可以当执行器。
# 设备 runner 不在镜像里（只留在 plugin-client/device/runner），设备侧自行部署。
# 只有 worker（每任务起一次 dsh）：常驻 acp 宿主那条通道已删除（ADR 0007 修订）。
COPY plugin-client/profile-worker ./profile-worker
# 执行器 profile 的托管装配层；worker profile 的 bundle 列表选择它。
COPY plugin-client/worker-bundle ./worker-bundle
COPY plugin-cloud/bundle ./bundle
COPY plugin-cloud/web-bundle ./web-bundle
COPY plugin-cloud/theme ./theme
COPY plugin-cloud/ui ./ui
COPY plugin-cloud/client-gateway ./client-gateway
COPY plugin-cloud/temporary-key ./temporary-key
COPY plugin-cloud/identity ./identity
# domain 是共享的纯逻辑层（memory / experience / episode / executor 的契约与存储实现），
# 被多个插件包共用，所以单独成包（docs/24）。
COPY core/packages/domain ./domain
COPY plugin-cloud/gateway ./gateway
# 反思 Worker：独立包，只读 episode 与写记忆/经验，自己不带工具
COPY plugin-cloud/reflect ./reflect
# 记忆：12 个工具 + 两段提示词注入 + 三个事件钩子，提供 astronexusMemory
COPY plugin-cloud/memory ./memory
# 编排：4 个 agent_* 工具 + 花名册 + 审批门，委派但不执行
COPY plugin-cloud/orchestrate ./orchestrate
# 委派：把设备包装成 DSH 原生的 subagent provider（每台设备一个实例）
COPY plugin-cloud/device-provider ./device-provider
# 权限：授予存储 + 设备侧申请通道 + owner Web API（云端不注册权限模型工具）
COPY plugin-cloud/permission ./permission
# B3 会话数据运维：owner-only 会话清单/导出/归档审计（只读 DSH 原生会话服务，无模型工具）
COPY plugin-cloud/session-ops ./session-ops
# 联网搜索 provider：只在 ctx.web 注册搜索后端，不注册模型工具；无 API key/外部依赖
COPY plugin-cloud/web-search ./web-search
# 设备侧权限：显式申请/结束工具、段落义务注入、0.3 审批接缝（经 runner 的每任务 loopback 桥）
COPY plugin-client/device-permission ./device-permission
# 工作区信任根：独立包，和 bundle 分开装，避免又挤成一个包
COPY plugin-cloud/workspace ./workspace
COPY plugin-client/client-agent/updater/keys/client-release-keys.json /opt/astronexus/client-release-keys.json
COPY core/brand ./brand
COPY core/patches ./patches
COPY infra/docker/log-redaction-core.mjs /opt/astronexus/log-redaction-core.mjs
COPY infra/docker/log-redactor.mjs /opt/astronexus/log-redactor.mjs
COPY infra/docker/log-supervisor.mjs /opt/astronexus/log-supervisor.mjs
COPY infra/docker/profile-migrate.mjs /opt/astronexus/profile-migrate.mjs
COPY infra/docker/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /opt/astronexus/log-supervisor.mjs

# 仓库里用 workspace:* 互相引用，镜像里没有 workspace，所以靠这条 symlink 农场解析：
# 任何 /opt/astronexus/* 下的包向上找 node_modules 都能找到 @astronexus/dsh-domain。
# 同时把 bundle 清单里的 workspace:* 依赖删掉——pnpm 在镜像里解析不了它。
RUN set -eux; \
    mkdir -p /opt/astronexus/node_modules/@astronexus; \
    ln -sfn ../../domain /opt/astronexus/node_modules/@astronexus/dsh-domain; \
    ln -sfn ../../gateway /opt/astronexus/node_modules/@astronexus/dsh-plugin-gateway; \
    ln -sfn ../../reflect /opt/astronexus/node_modules/@astronexus/dsh-plugin-reflect; \
    ln -sfn ../../memory /opt/astronexus/node_modules/@astronexus/dsh-plugin-memory; \
    ln -sfn ../../orchestrate /opt/astronexus/node_modules/@astronexus/dsh-plugin-orchestrate; \
    ln -sfn ../../device-provider /opt/astronexus/node_modules/@astronexus/dsh-plugin-device-provider; \
    ln -sfn ../../permission /opt/astronexus/node_modules/@astronexus/dsh-plugin-permission; \
    ln -sfn ../../session-ops /opt/astronexus/node_modules/@astronexus/dsh-plugin-session-ops; \
    ln -sfn ../../device-permission /opt/astronexus/node_modules/@astronexus/dsh-plugin-device-permission; \
    ln -sfn ../../client-gateway /opt/astronexus/node_modules/@astronexus/dsh-plugin-client-gateway; \
    ln -sfn "$(npm root -g)/@deepseek-ai/dsh/node_modules/yaml" /opt/astronexus/node_modules/yaml; \
    node -e "const fs=require('fs');const p='/opt/astronexus/bundle/package.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));delete d.dependencies;fs.writeFileSync(p,JSON.stringify(d,null,2)+'\\n');"; \
    node -e "const fs=require('fs');const p='/opt/astronexus/temporary-key/package.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));delete d.dependencies;fs.writeFileSync(p,JSON.stringify(d,null,2)+'\\n');"; \
    node -e "import('/opt/astronexus/node_modules/@astronexus/dsh-domain/executor/protocol.ts').then(()=>console.log('domain 可解析'))" --experimental-strip-types

# 仅当 patches/ 下有 .patch 时应用；无 patch 时该步为 no-op。
RUN set -eux; \
    for p in /opt/astronexus/patches/*.patch; do \
      [ -e "$p" ] || continue; \
      patch -p1 -d "$(npm root -g)/@deepseek-ai/dsh" < "$p"; \
    done

# 两个 profile：headless（CLI 任务/校验）与 web（云端界面）。
# 品牌静态资源：覆盖内置前端 dist（路径按 0.3.0-rc.4 固定，升级时复核）。
RUN set -eux; \
    dist="$(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist"; \
    cp /opt/astronexus/brand/favicon.svg "$dist/favicon.svg"; \
    cp /opt/astronexus/brand/favicon-dark.svg "$dist/favicon-dark.svg"; \
    cp /opt/astronexus/brand/manifest.webmanifest "$dist/manifest.webmanifest"; \
    sed -i 's#<title>DeepSeek Harness</title>#<title>AstroNexus</title>#' "$dist/index.html"; \
    grep -q '<title>AstroNexus</title>' "$dist/index.html"

RUN set -eux; \
    mkdir -p "${DSH_HOME}/profiles"; \
    cp -R /opt/astronexus/profile "${DSH_HOME}/profiles/astronexus"; \
    cp -R /opt/astronexus/profile-web "${DSH_HOME}/profiles/astronexus-web"; \
    cp -R /opt/astronexus/profile-worker "${DSH_HOME}/profiles/worker"; \
    dsh plugin --profile astronexus add /opt/astronexus/bundle; \
    dsh plugin --profile astronexus-web add /opt/astronexus/bundle; \
    dsh plugin --profile astronexus add /opt/astronexus/temporary-key; \
    dsh plugin --profile astronexus-web add /opt/astronexus/temporary-key; \
    dsh plugin --profile astronexus add /opt/astronexus/identity; \
    dsh plugin --profile astronexus-web add /opt/astronexus/identity; \
    dsh plugin --profile astronexus-web add /opt/astronexus/theme; \
    dsh plugin --profile astronexus-web add /opt/astronexus/ui; \
    dsh plugin --profile astronexus-web add /opt/astronexus/client-gateway; \
    dsh plugin --profile astronexus-web add /opt/astronexus/web-bundle; \
    dsh plugin --profile astronexus add /opt/astronexus/workspace; \
    dsh plugin --profile astronexus-web add /opt/astronexus/workspace; \
    dsh plugin --profile astronexus add /opt/astronexus/gateway; \
    dsh plugin --profile astronexus-web add /opt/astronexus/gateway; \
    dsh plugin --profile astronexus add /opt/astronexus/reflect; \
    dsh plugin --profile astronexus-web add /opt/astronexus/reflect; \
    dsh plugin --profile astronexus add /opt/astronexus/memory; \
    dsh plugin --profile astronexus-web add /opt/astronexus/memory; \
    dsh plugin --profile astronexus add /opt/astronexus/orchestrate; \
    dsh plugin --profile astronexus-web add /opt/astronexus/orchestrate; \
    dsh plugin --profile astronexus add /opt/astronexus/device-provider; \
    dsh plugin --profile astronexus-web add /opt/astronexus/device-provider; \
    dsh plugin --profile astronexus add /opt/astronexus/permission; \
    dsh plugin --profile astronexus-web add /opt/astronexus/permission; \
    dsh plugin --profile astronexus add /opt/astronexus/session-ops; \
    dsh plugin --profile astronexus-web add /opt/astronexus/session-ops; \
    dsh plugin --profile astronexus add /opt/astronexus/web-search; \
    dsh plugin --profile astronexus-web add /opt/astronexus/web-search; \
    dsh plugin --profile worker add /opt/astronexus/device-permission; \
    dsh plugin --profile worker add /opt/astronexus/worker-bundle; \
    dsh --profile astronexus --dump-config > /opt/astronexus/composed-headless.yml; \
    dsh --profile astronexus-web --dump-config > /opt/astronexus/composed-web.yml; \
    dsh --profile worker --dump-config > /opt/astronexus/composed-worker.yml; \
    grep -q 'headless-runner' /opt/astronexus/composed-headless.yml; \
    grep -q 'headless-runner' /opt/astronexus/composed-worker.yml; \
    grep -q 'astronexus-device-permission' /opt/astronexus/composed-worker.yml; \
    grep -q 'execution worker' /opt/astronexus/composed-worker.yml; \
    grep -q 'webserver' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-workspace' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-session-ops' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-web-search' /opt/astronexus/composed-headless.yml; \
    grep -q 'astronexus-web-search' /opt/astronexus/composed-web.yml; \
    grep -q 'searchProvider: multi' /opt/astronexus/composed-headless.yml; \
    grep -q 'searchProvider: multi' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-theme' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-ui' /opt/astronexus/composed-web.yml; \
    grep -q 'astronexus-client-gateway' /opt/astronexus/composed-web.yml; \
    awk '/id: session-log-deepseek/{f=1} f&&/disabled: true/{found=1;exit} END{exit !found}' /opt/astronexus/composed-web.yml

# 现有 client-entrypoint 直接把 /opt/astronexus/profile-worker 拷进各自容器的 DSH_HOME，
# 不会调用 `dsh plugin add`。让这份“播种源”自带与镜像内 worker profile 相同的绝对包链接：
# 旧播种逻辑原样复制过去即可解析到 /opt/astronexus/device-permission 与 worker bundle，
# 无需改运行中的容器。
RUN set -eux; \
    mkdir -p /opt/astronexus/profile-worker/node_modules/@astronexus; \
    ln -sfn /opt/astronexus/device-permission /opt/astronexus/profile-worker/node_modules/@astronexus/dsh-plugin-device-permission; \
    ln -sfn /opt/astronexus/worker-bundle /opt/astronexus/profile-worker/node_modules/@astronexus/dsh-worker-bundle; \
    node -e "const fs=require('fs');const p='/opt/astronexus/profile-worker/package.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));d.dependencies={...(d.dependencies||{}),'@astronexus/dsh-plugin-device-permission':'link:/opt/astronexus/device-permission','@astronexus/dsh-worker-bundle':'link:/opt/astronexus/worker-bundle'};fs.writeFileSync(p,JSON.stringify(d,null,2)+'\\n');"

RUN useradd --create-home --uid 10001 dsh \
 && chown -R dsh:dsh /opt/astronexus "${DSH_HOME}"

# 「添加工作区」的目录选择器硬编码从 os.homedir() 开始（只暴露 maxEntries，
# 没有可配置的初始目录）。容器的 home 里除了隐藏的 .dsh 是空的，于是弹窗一片空白，
# 用户既选不了也找不到 /workspace —— 表现出来就是「无法新建工作区」。
# 放一个可见的软链，让选择器一打开就有入口。
RUN ln -sfn /workspace /home/dsh/workspaces

USER dsh
WORKDIR /workspace
EXPOSE 3080 3090
# 容器级 stdout/stderr 脱敏主管：包住真正入口，覆盖 Node 与非 Node 子进程输出。
ENTRYPOINT ["/opt/astronexus/log-supervisor.mjs"]
