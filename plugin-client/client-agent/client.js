/**
 * Client 配置页：在 plugins.row.config 上注册本行的配置入口，读取 Host 的 owner-only 状态路由。
 * 浏览器模块由 window.__ModuleLoader__ 加载，不 import 任何 DSH client 包或第三方 UI 依赖。
 */
window.__ModuleLoader__.load({
  id: "@astronexus/dsh-client-agent",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const NS = "astronexusClientAgent";
    const ROW_CONFIG_KEY = "@astronexus/dsh-client-agent#astronexus-client-agent";
    const STATUS_ROUTE = "api/astronexus-client-agent/status";

    const dictionaries = {
      zh: {
        summary: "云代理配置",
        formHint:
          "填写云端设备协议地址和一次性配对码。云端 owner 批准的 workspace 目录经本机校验后可直接执行任务，本地 allowedRoots / workingDirectory 只是可选的 fallback。保存后插件会匿名 enroll；配对成功后配对码会被自动清除，设备令牌只保存在 DSH 凭据中。",
        cloudBaseUrlLabel: "云端设备协议地址",
        cloudBaseUrlPlaceholder: "https://cloud.example/_astronexus/executor",
        cloudBaseUrlHint:
          "必须填写完整的设备协议 http(s) 基址，并以 /_astronexus/executor 结尾；不要只填主机地址或根路径。不要包含查询串或片段，末尾斜杠会被忽略。留空可停止配对。",
        cloudBaseUrlExampleLabel: "完整地址示例：",
        cloudBaseUrlExample: "https://cloud.example/_astronexus/executor",
        cloudBaseUrlCurrentLabel: "当前完整地址：",
        copyCloudBaseUrl: "复制完整地址",
        copiedCloudBaseUrl: "已复制完整地址。",
        copyCloudBaseUrlFailed: "复制失败；请在上方输入框中手动选择地址后复制。",
        pairingCodeLabel: "一次性配对码",
        pairingCodePlaceholder: "粘贴云端生成的配对码",
        pairingCodeSetPlaceholder: "已设置（不会回显）；输入新码可重新配对",
        pairingCodeHint: "配对码只在保存时发送给云端，不会回显，也不会出现在日志或设备令牌里。",
        executionSectionTitle: "本地 fallback 目录（可选）",
        executionNotConfigured:
          "未配置本地 fallback：带云端 workspace target 的任务仍可执行；没有云端 target 的任务会在本机失败（no allowedRoots or workingDirectory is configured）。如需让无 target 的任务执行，可在下方设置 allowedRoots / workingDirectory 的绝对路径；插件不会自动创建目录。",
        allowedRootsLabel: "允许执行目录 allowedRoots（每行一个绝对路径）",
        allowedRootsPlaceholder: "/home/you/project\nC:\\Users\\you\\project",
        allowedRootsHint:
          "可选 fallback：没有云端 workspace target 的任务只能在这些目录内执行；任务给出的 cwd 经 realpath 解析后必须落在其中。目录必须已经存在，插件不会自动创建。",
        workingDirectoryLabel: "默认工作目录 workingDirectory（绝对路径）",
        workingDirectoryPlaceholder: "/home/you/project",
        workingDirectoryHint:
          "可选 fallback：没有云端 workspace target 且任务未指定 cwd 时使用；必须是已存在的目录。设置了 allowedRoots 时它必须位于其中一个目录内；两者都为空时仅影响没有云端 target 的任务。",
        invalidLocalPaths:
          "本地 fallback 目录必须填写绝对路径（例如 /home/you/project 或 C:\\Users\\you\\project），不能填写相对路径。可以全部留空；使用云端 workspace target 的任务不需要它们。",
        optionalSectionTitle: "可选：Agent preset 与向云端公告的能力",
        declaredCapabilitiesLabel: "公告能力 declaredCapabilities（每行一个）",
        declaredCapabilitiesPlaceholder: "例如 task.execute",
        declaredCapabilitiesHint:
          "enroll 和 hello 时把这些能力名公告给云端；云端再按允许列表取交集。内置的 x-astronexus-task-grant 支持标记始终自动公告。",
        agentPresetLabel: "Agent preset agentPreset",
        agentPresetPlaceholder: "留空使用部署默认 preset",
        agentPresetHint:
          "云端任务使用的 Agent preset id；留空使用部署默认 preset。部署只有 preset 花名册而没有默认 preset 时，任务会失败。",
        localPathsHint:
          "allowedRoots、workingDirectory 等本地配置只保存在当前 profile 的插件配置中，不会上传到云端，也不会出现在状态接口或日志中。这里只保存路径，不创建目录，也不提供云端工作区选择。",
        save: "保存",
        saving: "保存中…",
        clearPairingCode: "清除配对码",
        noChanges: "没有需要保存的修改。",
        saved: "已保存。",
        saveFailed: "保存失败；请检查输入或查看插件日志。",
        pairingCleared: "配对码已清除。",
        loading: "正在读取配置…",
        configUnavailable: "当前配置不可用；请确认插件行已启用且配置服务已就绪。",
        readOnly: "当前配置为只读。",
        securityHint:
          "云端地址等配置字段写入当前 profile 的插件配置；本地目录只在本机使用；配对码保存后由 Host 在配对成功时清除；设备令牌只写入 DSH credentials。",
        statusTitle: "配对与连接状态",
        refreshStatus: "刷新状态",
        statusLoading: "正在读取状态…",
        statusUnavailable: "状态暂不可用：",
        statusStateLabel: "连接状态",
        statusPairingCodeLabel: "配对码",
        statusPairingCodeSet: "已填写（不会回显）",
        statusPairingCodeUnset: "未填写",
        statusIdentityLabel: "设备身份",
        statusUnpaired: "尚未配对",
        stateUnconfigured: "未配置",
        statePairing: "正在配对",
        stateConnecting: "正在连接",
        stateConnected: "已连接",
        stateDisconnected: "连接中断，正在重试",
        stateError: "错误",
        stateStopped: "已停止",
        stateUnknown: "未知",
      },
      en: {
        summary: "Cloud agent configuration",
        formHint:
          "Enter the cloud device-protocol base URL and the one-time pairing code. Cloud workspace directories approved by the owner execute after local validation, so allowedRoots/workingDirectory are optional fallbacks. Saving enrolls anonymously; after pairing the code is cleared and the device token stays in DSH credentials.",
        cloudBaseUrlLabel: "Cloud device-protocol URL",
        cloudBaseUrlPlaceholder: "https://cloud.example/_astronexus/executor",
        cloudBaseUrlHint:
          "Enter the complete device-protocol http(s) base URL, ending with /_astronexus/executor; do not enter only the host or root path. Do not include a query string or fragment; a trailing slash is ignored. Leave empty to stop pairing.",
        cloudBaseUrlExampleLabel: "Full URL example:",
        cloudBaseUrlExample: "https://cloud.example/_astronexus/executor",
        cloudBaseUrlCurrentLabel: "Current full URL:",
        copyCloudBaseUrl: "Copy full URL",
        copiedCloudBaseUrl: "Full URL copied.",
        copyCloudBaseUrlFailed: "Copy failed; select the URL in the field above and copy it manually.",
        pairingCodeLabel: "One-time pairing code",
        pairingCodePlaceholder: "Paste the pairing code generated by the cloud owner",
        pairingCodeSetPlaceholder: "Set (not shown); enter a new code to pair again",
        pairingCodeHint:
          "The code is sent only when saved, is never shown back, and does not appear in logs or the device token.",
        executionSectionTitle: "Local fallback directories (optional)",
        executionNotConfigured:
          "No local fallback is configured: tasks carrying a cloud workspace target can still run, while tasks without one will fail on this host (no allowedRoots or workingDirectory is configured). Set allowedRoots/workingDirectory below only if plain tasks should also run; the plugin does not create directories.",
        allowedRootsLabel: "Allowed roots allowedRoots (one absolute path per line)",
        allowedRootsPlaceholder: "/home/you/project\nC:\\Users\\you\\project",
        allowedRootsHint:
          "Optional fallback: tasks without a cloud workspace target may run only inside these directories. A task cwd is resolved with realpath and must be inside one of them (symlinks are checked by their target). Directories must already exist; the plugin does not create them.",
        workingDirectoryLabel: "Default working directory workingDirectory (absolute path)",
        workingDirectoryPlaceholder: "/home/you/project",
        workingDirectoryHint:
          "Optional fallback used when a task has no cloud workspace target and provides no cwd; it must be an existing directory. When allowedRoots is set it must be inside one of those roots. Empty values only affect tasks without a cloud target.",
        invalidLocalPaths:
          "Local fallback paths must be absolute (for example /home/you/project or C:\\Users\\you\\project); relative paths are not accepted. You may leave them all empty; tasks using a cloud workspace target do not need them.",
        optionalSectionTitle: "Optional: agent preset and capabilities announced to the cloud",
        declaredCapabilitiesLabel: "Declared capabilities declaredCapabilities (one per line)",
        declaredCapabilitiesPlaceholder: "for example task.execute",
        declaredCapabilitiesHint:
          "These capability names are announced to the cloud at enroll and hello; the cloud then intersects them with its allow list. The built-in x-astronexus-task-grant support flag is always announced automatically.",
        agentPresetLabel: "Agent preset agentPreset",
        agentPresetPlaceholder: "Leave empty to use the deployment default preset",
        agentPresetHint:
          "Agent preset id used for cloud tasks. Leave empty to use the deployment default preset; if the deployment has a preset catalog but no default preset, tasks fail.",
        localPathsHint:
          "Local values such as allowedRoots and workingDirectory stay in this profile's plugin configuration; they are not uploaded to the cloud and do not appear in the status endpoint or logs. Saving only stores the paths: directories are not created, and there is no cloud workspace selector.",
        save: "Save",
        saving: "Saving…",
        clearPairingCode: "Clear pairing code",
        noChanges: "There are no changes to save.",
        saved: "Saved.",
        saveFailed: "Save failed. Check the fields or the plugin log.",
        pairingCleared: "Pairing code cleared.",
        loading: "Reading configuration…",
        configUnavailable:
          "Configuration is unavailable. Check that this plugin row is on and the configuration service is ready.",
        readOnly: "This configuration is read-only.",
        securityHint:
          "The cloud URL and other configuration fields are saved in this profile's plugin configuration; local directories are used only on this host; the pairing code is cleared by the Host after a successful pairing; the device token is stored only in DSH credentials.",
        statusTitle: "Pairing and connection",
        refreshStatus: "Refresh status",
        statusLoading: "Reading status…",
        statusUnavailable: "Status unavailable: ",
        statusStateLabel: "Connection",
        statusPairingCodeLabel: "Pairing code",
        statusPairingCodeSet: "Set (not shown)",
        statusPairingCodeUnset: "Not set",
        statusIdentityLabel: "Device identity",
        statusUnpaired: "Not paired",
        stateUnconfigured: "Not configured",
        statePairing: "Pairing",
        stateConnecting: "Connecting",
        stateConnected: "Connected",
        stateDisconnected: "Disconnected, retrying",
        stateError: "Error",
        stateStopped: "Stopped",
        stateUnknown: "Unknown",
      },
    };

    const css = `
.astnx-ca { display: flex; flex-direction: column; gap: 16px; width: 100%; max-width: 560px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
.astnx-ca-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
.astnx-ca-field { display: flex; flex-direction: column; gap: 6px; }
.astnx-ca-label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.astnx-ca-input { box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.astnx-ca-input:focus-visible { border-color: var(--dsw-alias-brand-primary); }
.astnx-ca-input:disabled { opacity: 0.6; cursor: not-allowed; }
.astnx-ca-textarea { box-sizing: border-box; width: 100%; min-height: 72px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; outline: none; resize: vertical; }
.astnx-ca-textarea:focus-visible { border-color: var(--dsw-alias-brand-primary); }
.astnx-ca-textarea:disabled { opacity: 0.6; cursor: not-allowed; }
.astnx-ca-section-title { margin: 0; padding-top: 4px; border-top: 1px solid var(--dsw-alias-border-l1); font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.astnx-ca-url { display: flex; gap: 8px; align-items: center; }
.astnx-ca-url .astnx-ca-input { flex: 1 1 auto; min-width: 0; }
.astnx-ca-url .astnx-ca-button { flex: none; white-space: nowrap; }
.astnx-ca-example { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: baseline; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
.astnx-ca-code { padding: 1px 5px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
.astnx-ca-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.astnx-ca-button { height: 34px; padding: 0 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer; }
.astnx-ca-button:hover:not(:disabled) { border-color: var(--dsw-alias-border-l1); }
.astnx-ca-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.astnx-ca-button:disabled { opacity: 0.55; cursor: default; }
.astnx-ca-primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.astnx-ca-status { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.astnx-ca-status-head { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; }
.astnx-ca-status-title { margin: 0; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
.astnx-ca-status-line { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
.astnx-ca-status-value { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.astnx-ca-ok { color: var(--dsw-alias-state-success-primary); }
.astnx-ca-error { margin: 0; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
.astnx-ca-warn { color: var(--dsw-alias-state-warn-primary); }
.astnx-ca-warning { margin: 0; padding: 8px 10px; border: 1px solid var(--dsw-alias-state-warn-primary); border-radius: 8px; color: var(--dsw-alias-state-warn-primary); overflow-wrap: anywhere; }
.astnx-ca-muted { margin: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.astnx-ca-pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

    function statusFetchUrl() {
      return new URL(STATUS_ROUTE, document.baseURI).href;
    }

    /**
     * 非安全上下文（例如通过 HTTP/Tailscale 访问 DSH Web）可能没有 navigator.clipboard。
     * 这里用临时 textarea + execCommand 复制作为降级；只复制调用方给出的文本。
     */
    function copyTextWithSelection(text) {
      if (
        typeof document === "undefined"
        || document.body === null
        || document.body === undefined
        || typeof document.createElement !== "function"
      ) {
        return false;
      }
      const area = document.createElement("textarea");
      if (area === null || typeof area !== "object") return false;
      area.value = text;
      area.setAttribute("readonly", "");
      area.setAttribute("aria-hidden", "true");
      area.style.position = "fixed";
      area.style.top = "0";
      area.style.left = "-9999px";
      area.style.opacity = "0";
      let copied = false;
      try {
        document.body.appendChild(area);
        if (typeof area.select === "function") area.select();
        if (typeof area.setSelectionRange === "function") area.setSelectionRange(0, text.length);
        copied = typeof document.execCommand === "function" && document.execCommand("copy") === true;
      } catch {
        copied = false;
      } finally {
        try {
          if (typeof area.remove === "function") area.remove();
          else if (typeof document.body.removeChild === "function") document.body.removeChild(area);
        } catch {
          // 清理临时节点失败不影响复制结果。
        }
      }
      return copied;
    }

    async function copyText(text) {
      let clipboard;
      try {
        clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
      } catch {
        clipboard = undefined;
      }
      if (clipboard !== undefined && clipboard !== null && typeof clipboard.writeText === "function") {
        try {
          await clipboard.writeText(text);
          return true;
        } catch {
          // 权限被拒绝或非安全上下文没有实现时，继续尝试选区复制。
        }
      }
      return copyTextWithSelection(text);
    }

    async function readStatus() {
      const response = await fetch(statusFetchUrl(), {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("invalid status response");
      }
      return payload;
    }

    function stateLabel(t, state) {
      switch (state) {
        case "unconfigured":
          return t("stateUnconfigured");
        case "pairing":
          return t("statePairing");
        case "connecting":
          return t("stateConnecting");
        case "connected":
          return t("stateConnected");
        case "disconnected":
          return t("stateDisconnected");
        case "error":
          return t("stateError");
        case "stopped":
          return t("stateStopped");
        default:
          return t("stateUnknown");
      }
    }

    function stateClass(state) {
      if (state === "connected") return "astnx-ca-ok";
      if (state === "error") return "astnx-ca-error";
      if (state === "pairing" || state === "connecting" || state === "disconnected") return "astnx-ca-warn";
      return "astnx-ca-muted";
    }

    /** 与 Host 配置归一化一致：只保留非空字符串并去重，保持首次出现的顺序。 */
    function normalizeStringList(value) {
      if (!Array.isArray(value)) return [];
      const seen = new Set();
      const result = [];
      for (const item of value) {
        if (typeof item !== "string") continue;
        const text = item.trim();
        if (text === "" || seen.has(text)) continue;
        seen.add(text);
        result.push(text);
      }
      return result;
    }

    /** 每行一项；去掉空行、首尾空白和重复项。 */
    function parseLineList(text) {
      const result = [];
      const seen = new Set();
      for (const line of String(text ?? "").split(/\r?\n/)) {
        const item = line.trim();
        if (item === "" || seen.has(item)) continue;
        seen.add(item);
        result.push(item);
      }
      return result;
    }

    function sameStringList(left, right) {
      return left.length === right.length && left.every((item, index) => item === right[index]);
    }

    /**
     * 浏览器端无法访问宿主文件系统或 path 模块，这里只按常见平台形态拦住明显不是绝对路径的输入；
     * 真正的 realpath/目录校验仍由设备端执行器完成并保持失败关闭。
     */
    function looksLikeAbsolutePath(text) {
      return text.startsWith("/") || text.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(text);
    }

    function ConfigSummary(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      return t("summary");
    }

    function StatusBlock(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const status = props.status;
      const data = status.kind === "ready" ? status.data : undefined;
      const details = [];
      if (data !== undefined) {
        details.push(
          h(
            "div",
            { key: "state", className: "astnx-ca-status-line" },
            h("span", { className: "astnx-ca-muted" }, t("statusStateLabel")),
            h(
              "span",
              { className: `astnx-ca-status-value ${stateClass(data.state)}` },
              stateLabel(t, data.state),
            ),
          ),
          h(
            "div",
            { key: "pairing-code", className: "astnx-ca-status-line" },
            h("span", { className: "astnx-ca-muted" }, t("statusPairingCodeLabel")),
            h(
              "span",
              { className: "astnx-ca-status-value" },
              data.pairingCodePresent ? t("statusPairingCodeSet") : t("statusPairingCodeUnset"),
            ),
          ),
          h(
            "div",
            { key: "identity", className: "astnx-ca-status-line" },
            h("span", { className: "astnx-ca-muted" }, t("statusIdentityLabel")),
            h(
              "span",
              { className: "astnx-ca-status-value astnx-ca-pre" },
              data.paired
                ? `${data.deviceLabel ? `${data.deviceLabel} · ` : ""}${data.agentId ?? ""}`
                : t("statusUnpaired"),
            ),
          ),
        );
        if (typeof data.configError === "string" && data.configError !== "") {
          details.push(h("p", { key: "config-error", className: "astnx-ca-error" }, data.configError));
        }
        if (typeof data.lastError === "string" && data.lastError !== "") {
          details.push(h("p", { key: "last-error", className: "astnx-ca-error" }, data.lastError));
        }
      }
      return h(
        "section",
        { className: "astnx-ca-status" },
        h(
          "div",
          { className: "astnx-ca-status-head" },
          h("h4", { className: "astnx-ca-status-title" }, t("statusTitle")),
          h(
            "button",
            { type: "button", className: "astnx-ca-button", onClick: props.onRefresh },
            t("refreshStatus"),
          ),
        ),
        status.kind === "loading" ? h("p", { className: "astnx-ca-muted" }, t("statusLoading")) : null,
        status.kind === "error"
          ? h("p", { className: "astnx-ca-error" }, `${t("statusUnavailable")}${status.message}`)
          : null,
        details.length > 0 ? details : null,
      );
    }

    function ConfigForm(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const form = props.form;
      const ready = form !== undefined && form.state.status === "ready";
      const value = form?.state?.value !== null && typeof form?.state?.value === "object" ? form.state.value : {};
      const serverBase = ready && typeof value.cloudBaseUrl === "string" ? value.cloudBaseUrl : "";
      const serverRoots = ready ? normalizeStringList(value.allowedRoots) : [];
      const serverRootsText = serverRoots.join("\n");
      const serverWorking =
        ready && typeof value.workingDirectory === "string" ? value.workingDirectory.trim() : "";
      const serverCapabilities = ready ? normalizeStringList(value.declaredCapabilities) : [];
      const serverCapabilitiesText = serverCapabilities.join("\n");
      const serverAgentPreset = ready && typeof value.agentPreset === "string" ? value.agentPreset.trim() : "";
      const executionConfigured = serverRoots.length > 0 || serverWorking !== "";
      const writable = ready && form.state.writable === true;

      const [baseUrl, setBaseUrl] = React.useState(serverBase);
      const [pairingCode, setPairingCode] = React.useState("");
      const [rootsText, setRootsText] = React.useState(serverRootsText);
      const [workingDirectory, setWorkingDirectory] = React.useState(serverWorking);
      const [capabilitiesText, setCapabilitiesText] = React.useState(serverCapabilitiesText);
      const [agentPreset, setAgentPreset] = React.useState(serverAgentPreset);
      const [saving, setSaving] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const [copyNotice, setCopyNotice] = React.useState(null);
      const [status, setStatus] = React.useState({ kind: "loading" });
      const [refreshNonce, setRefreshNonce] = React.useState(0);
      const lastBase = React.useRef(null);
      const lastRoots = React.useRef(null);
      const lastWorking = React.useRef(null);
      const lastCapabilities = React.useRef(null);
      const lastPreset = React.useRef(null);
      const baseInputRef = React.useRef(null);
      const baseId = React.useId();
      const codeId = React.useId();
      const rootsId = React.useId();
      const workingId = React.useId();
      const capabilitiesId = React.useId();
      const presetId = React.useId();
      const baseHintId = `${baseId}-hint`;
      const codeHintId = `${codeId}-hint`;
      const rootsHintId = `${rootsId}-hint`;
      const workingHintId = `${workingId}-hint`;
      const capabilitiesHintId = `${capabilitiesId}-hint`;
      const presetHintId = `${presetId}-hint`;

      React.useEffect(() => {
        if (lastBase.current === serverBase) return;
        lastBase.current = serverBase;
        setBaseUrl(serverBase);
      }, [serverBase]);

      React.useEffect(() => {
        if (lastRoots.current === serverRootsText) return;
        lastRoots.current = serverRootsText;
        setRootsText(serverRootsText);
      }, [serverRootsText]);

      React.useEffect(() => {
        if (lastWorking.current === serverWorking) return;
        lastWorking.current = serverWorking;
        setWorkingDirectory(serverWorking);
      }, [serverWorking]);

      React.useEffect(() => {
        if (lastCapabilities.current === serverCapabilitiesText) return;
        lastCapabilities.current = serverCapabilitiesText;
        setCapabilitiesText(serverCapabilitiesText);
      }, [serverCapabilitiesText]);

      React.useEffect(() => {
        if (lastPreset.current === serverAgentPreset) return;
        lastPreset.current = serverAgentPreset;
        setAgentPreset(serverAgentPreset);
      }, [serverAgentPreset]);

      React.useEffect(() => {
        setCopyNotice(null);
      }, [baseUrl]);

      React.useEffect(() => {
        let cancelled = false;
        let inFlight = false;
        const load = async () => {
          if (inFlight) return;
          inFlight = true;
          try {
            const payload = await readStatus();
            if (!cancelled) setStatus({ kind: "ready", data: payload });
          } catch (error) {
            if (!cancelled) {
              setStatus({
                kind: "error",
                message: error instanceof Error ? error.message : String(error),
              });
            }
          } finally {
            inFlight = false;
          }
        };
        void load();
        const timer = setInterval(() => {
          void load();
        }, 5000);
        return () => {
          cancelled = true;
          clearInterval(timer);
        };
      }, [refreshNonce]);

      const pairingPresent = status.kind === "ready" && status.data.pairingCodePresent === true;

      const save = async () => {
        if (!ready || !writable || saving) return;
        const current = form.state.value !== null && typeof form.state.value === "object" ? form.state.value : {};
        const currentBase = typeof current.cloudBaseUrl === "string" ? current.cloudBaseUrl : "";
        const nextBase = baseUrl.trim();
        const nextCode = pairingCode.trim();
        const nextRoots = parseLineList(rootsText);
        const nextWorking =
          typeof workingDirectory === "string" ? workingDirectory.trim() : "";
        const nextCapabilities = parseLineList(capabilitiesText);
        const nextPreset = typeof agentPreset === "string" ? agentPreset.trim() : "";
        const currentRoots = normalizeStringList(current.allowedRoots);
        const currentWorking =
          typeof current.workingDirectory === "string" ? current.workingDirectory.trim() : "";
        const currentCapabilities = normalizeStringList(current.declaredCapabilities);
        const currentPreset = typeof current.agentPreset === "string" ? current.agentPreset.trim() : "";
        if (
          nextRoots.some((item) => !looksLikeAbsolutePath(item))
          || (nextWorking !== "" && !looksLikeAbsolutePath(nextWorking))
        ) {
          setNotice({ tone: "error", key: "invalidLocalPaths" });
          return;
        }
        const ops = [];
        if (nextBase !== currentBase) ops.push({ op: "set", path: ["cloudBaseUrl"], value: nextBase });
        if (nextCode !== "") ops.push({ op: "set", path: ["pairingCode"], value: nextCode });
        if (!sameStringList(nextRoots, currentRoots)) {
          ops.push({ op: "set", path: ["allowedRoots"], value: nextRoots });
        }
        if (nextWorking !== currentWorking) {
          ops.push({ op: "set", path: ["workingDirectory"], value: nextWorking });
        }
        if (!sameStringList(nextCapabilities, currentCapabilities)) {
          ops.push({ op: "set", path: ["declaredCapabilities"], value: nextCapabilities });
        }
        if (nextPreset !== currentPreset) {
          ops.push({ op: "set", path: ["agentPreset"], value: nextPreset });
        }
        if (ops.length === 0) {
          setNotice({ tone: "info", key: "noChanges" });
          return;
        }
        setSaving(true);
        setNotice(null);
        try {
          const accepted = await form.mutate(ops, form.state.revision);
          if (accepted) {
            setNotice({ tone: "ok", key: "saved" });
            setPairingCode("");
            setRefreshNonce((nonce) => nonce + 1);
          } else {
            setNotice({ tone: "error", key: "saveFailed" });
          }
        } catch {
          setNotice({ tone: "error", key: "saveFailed" });
        } finally {
          setSaving(false);
        }
      };

      const clearPairingCode = async () => {
        if (!ready || !writable || saving) return;
        setSaving(true);
        setNotice(null);
        try {
          const accepted = await form.mutate([{ op: "unset", path: ["pairingCode"] }], form.state.revision);
          setNotice(
            accepted
              ? { tone: "ok", key: "pairingCleared" }
              : { tone: "error", key: "saveFailed" },
          );
          setPairingCode("");
          setRefreshNonce((nonce) => nonce + 1);
        } catch {
          setNotice({ tone: "error", key: "saveFailed" });
        } finally {
          setSaving(false);
        }
      };

      const copyBaseUrl = async () => {
        const text = baseUrl.trim();
        if (text === "") return;
        const copied = await copyText(text);
        setCopyNotice(copied ? "copied" : "failed");
        if (!copied) {
          const input = baseInputRef.current;
          if (input !== null && input !== undefined) {
            if (typeof input.focus === "function") input.focus();
            if (typeof input.select === "function") input.select();
          }
        }
      };

      const noticeClass =
        notice === null
          ? "astnx-ca-muted"
          : notice.tone === "error"
            ? "astnx-ca-error"
            : notice.tone === "ok"
              ? "astnx-ca-ok"
              : "astnx-ca-muted";

      const formBody = ready
        ? h(
            React.Fragment,
            null,
            h(
              "div",
              { className: "astnx-ca-field" },
              h("label", { className: "astnx-ca-label", htmlFor: baseId }, t("cloudBaseUrlLabel")),
              h(
                "div",
                { className: "astnx-ca-url" },
                h("input", {
                  id: baseId,
                  ref: baseInputRef,
                  className: "astnx-ca-input",
                  type: "text",
                  inputMode: "url",
                  autoComplete: "off",
                  spellCheck: false,
                  placeholder: t("cloudBaseUrlPlaceholder"),
                  "aria-describedby": baseHintId,
                  value: baseUrl,
                  disabled: !writable || saving,
                  onChange: (event) => setBaseUrl(event.target.value),
                }),
                h(
                  "button",
                  {
                    type: "button",
                    className: "astnx-ca-button",
                    disabled: baseUrl.trim() === "",
                    onClick: copyBaseUrl,
                  },
                  t("copyCloudBaseUrl"),
                ),
              ),
              h("p", { id: baseHintId, className: "astnx-ca-hint" }, t("cloudBaseUrlHint")),
              h(
                "p",
                { className: "astnx-ca-example" },
                h("span", null, t("cloudBaseUrlExampleLabel")),
                h("code", { className: "astnx-ca-code" }, t("cloudBaseUrlExample")),
              ),
              baseUrl.trim() === ""
                ? null
                : h(
                    "p",
                    { className: "astnx-ca-example" },
                    h("span", null, t("cloudBaseUrlCurrentLabel")),
                    h("code", { className: "astnx-ca-code" }, baseUrl.trim()),
                  ),
              copyNotice === null
                ? null
                : h(
                    "p",
                    {
                      className: copyNotice === "copied" ? "astnx-ca-ok" : "astnx-ca-error",
                      role: "status",
                    },
                    t(copyNotice === "copied" ? "copiedCloudBaseUrl" : "copyCloudBaseUrlFailed"),
                  ),
            ),
            h(
              "div",
              { className: "astnx-ca-field" },
              h("label", { className: "astnx-ca-label", htmlFor: codeId }, t("pairingCodeLabel")),
              h("input", {
                id: codeId,
                className: "astnx-ca-input",
                type: "password",
                autoComplete: "off",
                spellCheck: false,
                placeholder: pairingPresent
                  ? t("pairingCodeSetPlaceholder")
                  : t("pairingCodePlaceholder"),
                "aria-describedby": codeHintId,
                value: pairingCode,
                disabled: !writable || saving,
                onChange: (event) => setPairingCode(event.target.value),
              }),
              h("p", { id: codeHintId, className: "astnx-ca-hint" }, t("pairingCodeHint")),
            ),
            h("h4", { className: "astnx-ca-section-title" }, t("executionSectionTitle")),
            h(
              "div",
              { className: "astnx-ca-field" },
              h("label", { className: "astnx-ca-label", htmlFor: rootsId }, t("allowedRootsLabel")),
              h("textarea", {
                id: rootsId,
                className: "astnx-ca-textarea",
                rows: 3,
                autoComplete: "off",
                spellCheck: false,
                placeholder: t("allowedRootsPlaceholder"),
                "aria-describedby": rootsHintId,
                value: rootsText,
                disabled: !writable || saving,
                onChange: (event) => setRootsText(event.target.value),
              }),
              h("p", { id: rootsHintId, className: "astnx-ca-hint" }, t("allowedRootsHint")),
            ),
            h(
              "div",
              { className: "astnx-ca-field" },
              h("label", { className: "astnx-ca-label", htmlFor: workingId }, t("workingDirectoryLabel")),
              h("input", {
                id: workingId,
                className: "astnx-ca-input",
                type: "text",
                autoComplete: "off",
                spellCheck: false,
                placeholder: t("workingDirectoryPlaceholder"),
                "aria-describedby": workingHintId,
                value: workingDirectory,
                disabled: !writable || saving,
                onChange: (event) => setWorkingDirectory(event.target.value),
              }),
              h("p", { id: workingHintId, className: "astnx-ca-hint" }, t("workingDirectoryHint")),
            ),
            h("h4", { className: "astnx-ca-section-title" }, t("optionalSectionTitle")),
            h(
              "div",
              { className: "astnx-ca-field" },
              h(
                "label",
                { className: "astnx-ca-label", htmlFor: capabilitiesId },
                t("declaredCapabilitiesLabel"),
              ),
              h("textarea", {
                id: capabilitiesId,
                className: "astnx-ca-textarea",
                rows: 2,
                autoComplete: "off",
                spellCheck: false,
                placeholder: t("declaredCapabilitiesPlaceholder"),
                "aria-describedby": capabilitiesHintId,
                value: capabilitiesText,
                disabled: !writable || saving,
                onChange: (event) => setCapabilitiesText(event.target.value),
              }),
              h("p", { id: capabilitiesHintId, className: "astnx-ca-hint" }, t("declaredCapabilitiesHint")),
            ),
            h(
              "div",
              { className: "astnx-ca-field" },
              h("label", { className: "astnx-ca-label", htmlFor: presetId }, t("agentPresetLabel")),
              h("input", {
                id: presetId,
                className: "astnx-ca-input",
                type: "text",
                autoComplete: "off",
                spellCheck: false,
                placeholder: t("agentPresetPlaceholder"),
                "aria-describedby": presetHintId,
                value: agentPreset,
                disabled: !writable || saving,
                onChange: (event) => setAgentPreset(event.target.value),
              }),
              h("p", { id: presetHintId, className: "astnx-ca-hint" }, t("agentPresetHint")),
            ),
            h("p", { className: "astnx-ca-hint" }, t("localPathsHint")),
            h(
              "div",
              { className: "astnx-ca-actions" },
              h(
                "button",
                {
                  type: "button",
                  className: "astnx-ca-button astnx-ca-primary",
                  disabled: !writable || saving,
                  onClick: save,
                },
                saving ? t("saving") : t("save"),
              ),
              h(
                "button",
                {
                  type: "button",
                  className: "astnx-ca-button",
                  disabled:
                    !writable || saving || (status.kind === "ready" && status.data.pairingCodePresent === false),
                  onClick: clearPairingCode,
                },
                t("clearPairingCode"),
              ),
            ),
            h("p", { className: "astnx-ca-hint" }, t("securityHint")),
            writable ? null : h("p", { className: "astnx-ca-muted" }, t("readOnly")),
          )
        : h(
            "p",
            { className: "astnx-ca-muted" },
            form === undefined || form.state.status === "unavailable"
              ? t("configUnavailable")
              : t("loading"),
          );

      return h(
        "section",
        { className: "astnx-ca" },
        h("style", null, css),
        h("p", { className: "astnx-ca-hint" }, t("formHint")),
        ready && !executionConfigured
          ? h("p", { className: "astnx-ca-warning", role: "alert" }, t("executionNotConfigured"))
          : null,
        formBody,
        notice !== null
          ? h("p", { className: noticeClass, role: "status" }, t(notice.key))
          : null,
        h(StatusBlock, {
          status,
          t,
          onRefresh: () => setRefreshNonce((nonce) => nonce + 1),
        }),
      );
    }

    function ConfigPage(props) {
      if (props?.view === "summary") return h(ConfigSummary, props);
      return h(ConfigForm, props);
    }

    return {
      inject: ["slots", "locale"],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, dictionaries),
          "astronexus client-agent: dictionaries",
        );
        ctx.slots.inject("plugins.row.config", () =>
          ctx.slots.register(
            {
              name: "plugins.row.config",
              key: ROW_CONFIG_KEY,
              locale: NS,
            },
            ConfigPage,
          ),
        );
      },
    };
  },
});
