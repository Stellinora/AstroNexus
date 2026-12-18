window.__ModuleLoader__.load({
	id: "@astronexus/dsh-bundle",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const { jsx } = require("react/jsx-runtime");
		const { useCallback, useEffect, useState } = require("react");

		const css = `
:root, body {
  --dsw-alias-brand-primary: #4d6bfe !important;
  --dsw-alias-brand-text: #4d6bfe !important;
  --dsw-alias-link: #4d6bfe !important;

  --dsw-specific-sidebar-fill: #f7f8fa !important;
  --dsw-specific-input-major: #ffffff !important;
  --dsw-alias-button-info-fill: #4d6bfe !important;
  --dsw-alias-button-info-hover: #3f5cf0 !important;
  --dsw-alias-state-business-primary: #4d6bfe !important;

  --dsw-alias-bg-base: #ffffff !important;
  --dsw-alias-bg-layer-1: #ffffff !important;
  --dsw-alias-bg-layer-2: #f3f4f6 !important;
  --dsw-alias-bg-layer-3: #edeff2 !important;
  --dsw-alias-bg-module-platform: #f1f3f6 !important;
  --dsw-alias-bg-overlay: #ffffff !important;

  --dsw-alias-label-primary: #1b1b1f !important;
  --dsw-alias-label-secondary: #4f535a !important;
  --dsw-alias-label-tertiary: #5f646c !important;
  --dsw-alias-label-caption: #767b84 !important;

  --dsw-alias-border-l1: #e9ebef !important;
  --dsw-alias-border-l2: #d7dce3 !important;
  --dsw-alias-border-l3: #ccd2da !important;
  --dsw-alias-border-l4: #c9cfd7 !important;

  --dsw-alias-interactive-bg-hover: #eef1f5 !important;
  --dsw-alias-interactive-bg-active: #e5eaf0 !important;

  --dsw-alias-button-primary-fill: #4d6bfe !important;
  --dsw-alias-button-primary-hover: #3f5cf0 !important;
}

body[data-ds-dark-theme] {
  --dsw-alias-brand-primary: #6b83ff !important;
  --dsw-alias-button-primary-fill: #5b78ff !important;
  --dsw-alias-button-primary-hover: #4f6ef5 !important;

  --dsw-specific-sidebar-fill: #141416 !important;
  --dsw-specific-input-major: #26262b !important;
  --dsw-alias-button-info-fill: #5b78ff !important;
  --dsw-alias-button-info-hover: #4f6ef5 !important;
  --dsw-alias-state-business-primary: #6b83ff !important;

  --dsw-alias-bg-base: #1a1a1d !important;
  --dsw-alias-bg-layer-1: #1a1a1d !important;
  --dsw-alias-bg-layer-2: #202024 !important;
  --dsw-alias-bg-layer-3: #26262b !important;
  --dsw-alias-bg-module-platform: #1e1e22 !important;
  --dsw-alias-bg-overlay: #242428 !important;

  --dsw-alias-label-primary: #ededf0 !important;
  --dsw-alias-label-secondary: #b4b8bf !important;
  --dsw-alias-label-tertiary: #aab0b8 !important;
  --dsw-alias-label-caption: #7f838b !important;

  --dsw-alias-border-l1: #2a2a2f !important;
  --dsw-alias-border-l2: #3a3a42 !important;
  --dsw-alias-border-l3: #43434c !important;
  --dsw-alias-border-l4: #464650 !important;

  --dsw-alias-interactive-bg-hover: #303036 !important;
  --dsw-alias-interactive-bg-active: #34343c !important;
}
`;

		const permissionsCss = `
.astronexus-perm-root {
  box-sizing: border-box;
  flex: 0 1 auto;
  min-width: 0;
  width: calc(100vw - 2 * var(--dsh-composer-side-clearance, 16px) - 4 * var(--dsh-composer-dock-inset, 8px));
  max-width: min(calc(var(--dsh-composer-card-max-width, 912px) - 4 * var(--dsh-composer-dock-inset, 8px)), 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-perm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.astronexus-perm-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0 2px 0 0;
  list-style: none;
  overscroll-behavior: contain;
}

.astronexus-perm-list--pending {
  max-height: min(42vh, 320px);
  overflow-y: auto;
}

.astronexus-perm-list--grants {
  max-height: min(30vh, 220px);
  overflow-y: auto;
}

.astronexus-perm-list--history {
  max-height: min(36vh, 280px);
  overflow-y: auto;
}

.astronexus-perm-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-perm-card-head,
.astronexus-perm-grant-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-card-title {
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.astronexus-perm-chip,
.astronexus-perm-state {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-perm-state--active {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--consumed {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-state--revoked {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--expired {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-state--answered,
.astronexus-perm-state--delivered,
.astronexus-perm-state--granted {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--denied {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--cancelled,
.astronexus-perm-state--canceled {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
}

.astronexus-perm-meta-item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.astronexus-perm-meta-key {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}

.astronexus-perm-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-intent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-intent-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-intent-key {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-intent-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.astronexus-perm-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-perm-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-perm-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.astronexus-perm-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.astronexus-perm-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.astronexus-perm-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn--primary:active:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn:focus-visible,
.astronexus-perm-toggle:focus-visible,
.astronexus-perm-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.astronexus-perm-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-perm-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-perm-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-perm-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-perm-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.astronexus-perm-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-grant {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}
`;

		function BrandMark({ size = 24 } = {}) {
			return jsx("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				"aria-hidden": true,
				style: { color: "var(--dsw-alias-brand-primary)" },
				children: [
					jsx("circle", { key: "core", cx: 12, cy: 12, r: 3.1, fill: "currentColor" }),
					jsx("ellipse", {
						key: "orbit",
						cx: 12,
						cy: 12,
						rx: 10,
						ry: 4.4,
						stroke: "currentColor",
						strokeWidth: 1.6,
						transform: "rotate(-28 12 12)",
					}),
					jsx("circle", { key: "moon", cx: 20.1, cy: 7.3, r: 1.5, fill: "currentColor" }),
				],
			});
		}

		function BrandName() {
			return jsx("span", {
				style: { fontWeight: 600, letterSpacing: "0.01em", whiteSpace: "nowrap" },
				children: "AstroNexus",
			});
		}

		function applyTitle() {
			if (document.title !== "AstroNexus") document.title = "AstroNexus";
		}

		function hidePreviewBadge() {
			const hero = document.querySelector('[class*="hero"]');
			if (!hero) return;
			for (const el of hero.querySelectorAll("span,div")) {
				if (el.children.length === 0 && (el.textContent === "预览版" || el.textContent === "Preview")) {
					el.style.display = "none";
				}
			}
		}

		const PERMISSION_KIND_LABELS = { permanent: "永久", single: "单次", paragraph: "段落" };
		const PERMISSION_STATE_LABELS = { active: "生效", consumed: "已使用", revoked: "已撤销", expired: "已过期" };
		const PERMISSION_REQUEST_STATUS_LABELS = {
			pending: "待审批",
			answered: "已答复",
			delivered: "已送达",
			granted: "已批准",
			denied: "已拒绝",
			expired: "已过期",
			cancelled: "已取消",
			canceled: "已取消",
		};
		const PERMISSION_DECISION_LABELS = { grant: "批准", deny: "拒绝" };
		const PERMISSION_INTENT_FIELDS = [
			["what", "要做什么"],
			["why", "为什么"],
			["how", "怎么做"],
			["risk", "风险"],
			["fallback", "失败回退"],
		];
		const PERMISSION_POLL_MS = 2000;
		const PERMISSION_API = "/_astronexus/permissions";
		const PERMISSION_HISTORY_LIMIT = 20;
		const PERMISSION_HISTORY_FETCH_LIMIT = 50;
		const PERMISSION_MAX_SERIALIZED_LENGTH = 4000;
		const PERMISSION_MAX_SERIALIZED_ITEMS = 200;
		const PERMISSION_MAX_SERIALIZED_DEPTH = 8;

		function permissionTruncate(text) {
			if (text.length <= PERMISSION_MAX_SERIALIZED_LENGTH) return text;
			let end = PERMISSION_MAX_SERIALIZED_LENGTH;
			const last = text.charCodeAt(end - 1);
			if (last >= 0xd800 && last <= 0xdbff) end -= 1;
			return text.slice(0, end) + "…（已截断）";
		}

		// scope/intent 可以是对象或数组；只在内存中做可读序列化，结果始终作为 React 文本显示。
		function permissionSerializeObject(value) {
			const ancestors = new WeakSet();
			let remaining = PERMISSION_MAX_SERIALIZED_ITEMS;
			let truncated = false;

			function walk(item, depth) {
				if (item === null) return "null";
				const type = typeof item;
				if (type === "string") return JSON.stringify(item);
				if (type === "number") return Number.isFinite(item) ? String(item) : JSON.stringify(String(item));
				if (type === "boolean") return item ? "true" : "false";
				if (type === "bigint") return JSON.stringify(String(item));
				if (type === "undefined") return "[未定义]";
				if (type === "function") return "[函数]";
				if (type === "symbol") return JSON.stringify(String(item));
				if (type !== "object") return JSON.stringify("[无法显示]");
				if (depth >= PERMISSION_MAX_SERIALIZED_DEPTH) {
					truncated = true;
					return "[嵌套过深]";
				}
				if (ancestors.has(item)) return "[循环引用]";
				ancestors.add(item);
				try {
					if (Array.isArray(item)) {
						const output = [];
						for (let index = 0; index < item.length; index += 1) {
							if (remaining <= 0) {
								truncated = true;
								output.push("…");
								break;
							}
							remaining -= 1;
							output.push(walk(item[index], depth + 1));
						}
						return "[" + output.join(", ") + "]";
					}
					const output = [];
					const keys = Object.keys(item);
					for (let index = 0; index < keys.length; index += 1) {
						if (remaining <= 0) {
							truncated = true;
							output.push("…");
							break;
						}
						remaining -= 1;
						const key = keys[index];
						let child;
						try {
							child = item[key];
						} catch (error) {
							child = "[无法读取]";
						}
						output.push(JSON.stringify(key) + ": " + walk(child, depth + 1));
					}
					return "{" + output.join(", ") + "}";
				} finally {
					ancestors.delete(item);
				}
			}

			let text;
			try {
				text = walk(value, 0);
			} catch (error) {
				return "[无法显示对象]";
			}
			if (truncated) text += "…（内容已截断）";
			return text;
		}

		function permissionText(value) {
			if (typeof value === "string") return value;
			if (typeof value === "number") return String(value);
			if (typeof value === "boolean") return value ? "true" : "false";
			if (value === null || value === undefined) return "";
			if (typeof value === "bigint") return String(value);
			if (typeof value === "symbol") return String(value);
			if (typeof value === "function") return "[函数]";
			if (typeof value === "object") return permissionTruncate(permissionSerializeObject(value));
			return "[无法显示]";
		}

		function permissionObject(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
		}

		function permissionObjects(value) {
			return Array.isArray(value) ? value.filter((item) => item !== null && typeof item === "object") : [];
		}

		function permissionLabel(value, labels) {
			const key = permissionText(value);
			if (Object.prototype.hasOwnProperty.call(labels, key)) return labels[key];
			return key || "未知";
		}

		function formatPermissionTime(value) {
			const raw = permissionText(value).trim();
			if (raw === "") return "—";
			let date;
			if (typeof value === "number" || /^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
				const numeric = Number(raw);
				if (!Number.isFinite(numeric)) return raw;
				date = new Date(numeric < 1e11 ? numeric * 1000 : numeric);
			} else {
				date = new Date(raw);
			}
			if (Number.isNaN(date.getTime())) return raw;
			try {
				return date.toLocaleString("zh-CN", {
					year: "numeric",
					month: "2-digit",
					day: "2-digit",
					hour: "2-digit",
					minute: "2-digit",
					second: "2-digit",
					hour12: false,
				});
			} catch (error) {
				return raw;
			}
		}

		function permissionErrorMessage(error, fallback) {
			if (error && typeof error.message === "string" && error.message.trim() !== "") return error.message;
			return fallback;
		}

		function permissionHistoryStatusClass(status) {
			switch (status) {
				case "answered":
				case "delivered":
				case "granted":
				case "denied":
				case "expired":
				case "cancelled":
				case "canceled":
					return "astronexus-perm-state--" + status;
				default:
					return "";
			}
		}

		// 历史只展示终态；pending 仍由 /pending 的待审批卡片负责，避免同一请求出现两次。
		function permissionHistoryRequests(requests, pendingRequests) {
			const pendingIds = new Set();
			for (const pendingRequest of permissionObjects(pendingRequests)) {
				const pendingId = permissionText(pendingRequest.requestId).trim();
				if (pendingId !== "") pendingIds.add(pendingId);
			}
			const seenIds = new Set();
			const history = [];
			for (const request of permissionObjects(requests)) {
				if (history.length >= PERMISSION_HISTORY_LIMIT) break;
				const status = permissionText(request.status).trim().toLowerCase();
				if (status === "" || status === "pending") continue;
				const requestId = permissionText(request.requestId).trim();
				if (requestId !== "") {
					if (pendingIds.has(requestId) || seenIds.has(requestId)) continue;
					seenIds.add(requestId);
				}
				history.push(request);
			}
			return history;
		}

		// 面板可见性：pending/grants/终态历史任一有内容，或已有加载/操作错误时显示。
		// 历史是异步加载的独立状态；到达后由组件重新渲染自然变为可见，不需要额外的“已隐藏”标志。
		function permissionPanelState(input) {
			const value = permissionObject(input);
			const pending = permissionObjects(value.pending);
			const grants = permissionObjects(value.grants);
			const historyRows = permissionHistoryRequests(value.history, pending);
			const historyError = permissionText(value.historyError);
			const showHistoryHint = historyError !== ""
				&& (historyRows.length > 0 || pending.length > 0 || grants.length > 0);
			const actionError = permissionText(value.actionError);
			const showLoadHint = value.showLoadHint === true;
			const visible = pending.length > 0
				|| grants.length > 0
				|| historyRows.length > 0
				|| showHistoryHint
				|| showLoadHint
				|| actionError !== "";
			return { visible, historyRows, showHistoryHint };
		}

		// 终态请求的展示模型；所有字段都在这里转为安全的可读字符串，组件只按文本渲染。
		function permissionHistoryView(request) {
			const value = permissionObject(request);
			const intent = permissionObject(value.intent);
			const status = permissionText(value.status).trim();
			const statusKey = status.toLowerCase();
			const decision = permissionText(value.decision).trim();
			const decisionKey = decision.toLowerCase();
			return {
				requestId: permissionText(value.requestId),
				capability: permissionText(value.capability) || "未知能力",
				deviceId: permissionText(value.deviceId) || "未知设备",
				taskId: permissionText(value.taskId) || "—",
				status: statusKey,
				statusLabel: statusKey === ""
					? "未知状态"
					: permissionLabel(statusKey, PERMISSION_REQUEST_STATUS_LABELS),
				stateClass: permissionHistoryStatusClass(statusKey),
				decisionLabel: decisionKey === ""
					? "—"
					: permissionLabel(decisionKey, PERMISSION_DECISION_LABELS),
				requestedLabel: permissionLabel(value.requested, PERMISSION_KIND_LABELS),
				scope: permissionText(value.scope) || "—",
				stopWhen: permissionText(value.stopWhen) || "—",
				answeredBy: permissionText(value.answeredBy) || "—",
				createdAt: formatPermissionTime(value.createdAt),
				answeredAt: formatPermissionTime(value.answeredAt),
				deliveredAt: formatPermissionTime(value.deliveredAt),
				expiresAt: formatPermissionTime(value.expiresAt),
				intentWhat: permissionText(intent.what) || "未说明",
			};
		}

		// 终态历史行的纯渲染函数（不包含任何回答/撤销交互）；导出供 Node 展示测试直接检查元素树。
		function permissionHistoryRow(request) {
			const view = permissionHistoryView(request);
			const stateClass = view.stateClass === ""
				? "astronexus-perm-state"
				: "astronexus-perm-state " + view.stateClass;
			return jsx("li", {
				className: "astronexus-perm-card astronexus-perm-history-item",
				"data-permission-status": view.status,
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: view.capability }),
							jsx("span", { className: stateClass, children: view.statusLabel }),
							view.decisionLabel !== "—"
								? jsx("span", {
									className: "astronexus-perm-chip",
									children: "决定：" + view.decisionLabel,
								})
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: view.deviceId }),
							jsx(PermissionMeta, { key: "task", label: "任务", value: view.taskId }),
							jsx(PermissionMeta, { key: "requested", label: "申请", value: view.requestedLabel }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: view.scope }),
							jsx(PermissionMeta, { key: "stopWhen", label: "停止条件", value: view.stopWhen }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: view.createdAt }),
							jsx(PermissionMeta, { key: "answered", label: "答复", value: view.answeredAt }),
							jsx(PermissionMeta, { key: "delivered", label: "送达", value: view.deliveredAt }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: view.expiresAt }),
							jsx(PermissionMeta, { key: "answeredBy", label: "答复人", value: view.answeredBy }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: jsx("div", {
							className: "astronexus-perm-intent-row",
							children: [
								jsx("span", { className: "astronexus-perm-intent-key", children: "申请目的" }),
								jsx("span", { className: "astronexus-perm-intent-value", children: view.intentWhat }),
							],
						}),
					}),
				],
			});
		}

		function PermissionHistoryRow({ request }) {
			return permissionHistoryRow(request);
		}

		async function permissionRequestJson(url, options) {
			const { headers, ...rest } = options || {};
			let response;
			try {
				response = await fetch(url, {
					credentials: "same-origin",
					cache: "no-store",
					...rest,
					headers: { Accept: "application/json", ...(headers || {}) },
				});
			} catch (failure) {
				if (failure && failure.name === "AbortError") throw failure;
				throw new Error("无法连接服务器，请稍后重试。");
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch (error) {
				payload = null;
			}
			if (!response.ok || payload === null || payload.ok === false) {
				let message = "";
				if (payload && payload.error && typeof payload.error.message === "string") message = payload.error.message;
				if (message === "") {
					message = response.ok ? "服务器响应格式异常" : "请求失败（HTTP " + String(response.status) + "）";
				}
				throw new Error(message);
			}
			return payload;
		}

		function PermissionMeta({ label, value }) {
			return jsx("div", {
				className: "astronexus-perm-meta-item",
				children: [
					jsx("span", { className: "astronexus-perm-meta-key", children: label }),
					jsx("span", { className: "astronexus-perm-meta-value", children: value }),
				],
			});
		}

		function PendingRequestCard({ request, onAnswer }) {
			const [busy, setBusy] = useState(false);
			const [paragraphOpen, setParagraphOpen] = useState(false);
			const [stopWhen, setStopWhen] = useState("");
			const requestId = permissionText(request.requestId);
			const intent = permissionObject(request.intent);
			const canSubmit = requestId !== "";
			const trimmedStopWhen = stopWhen.trim();

			const submit = async (decision, kind, nextStopWhen) => {
				if (busy) return;
				if (!canSubmit) return;
				setBusy(true);
				try {
					await onAnswer(requestId, decision, kind, nextStopWhen);
					setParagraphOpen(false);
				} catch {
					// 提交失败原因由外层权限面板统一显示，避免请求被并发处理后提示随卡片消失。
				} finally {
					setBusy(false);
				}
			};

			const openParagraph = () => {
				if (busy || paragraphOpen) return;
				setStopWhen(permissionText(request.stopWhen));
				setParagraphOpen(true);
			};

			const submitParagraph = () => {
				if (trimmedStopWhen === "" || busy) return;
				void submit("grant", "paragraph", trimmedStopWhen);
			};

			const onStopWhenKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				submitParagraph();
			};

			return jsx("li", {
				className: "astronexus-perm-card",
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: "待审批权限申请" }),
							jsx("span", {
								className: "astronexus-perm-chip",
								children: permissionLabel(request.requested, PERMISSION_KIND_LABELS),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: permissionText(request.deviceId) || "未知" }),
							jsx(PermissionMeta, { key: "task", label: "任务", value: permissionText(request.taskId) || "—" }),
							jsx(PermissionMeta, { key: "capability", label: "能力", value: permissionText(request.capability) || "—" }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: permissionText(request.scope) || "—" }),
							jsx(PermissionMeta, { key: "requested", label: "申请", value: permissionLabel(request.requested, PERMISSION_KIND_LABELS) }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: formatPermissionTime(request.createdAt) }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: formatPermissionTime(request.expiresAt) }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: PERMISSION_INTENT_FIELDS.map(([field, label]) =>
							jsx("div", {
								key: field,
								className: "astronexus-perm-intent-row",
								children: [
									jsx("span", { className: "astronexus-perm-intent-key", children: label }),
									jsx("span", {
										className: "astronexus-perm-intent-value",
										children: permissionText(intent[field]) || "未说明",
									}),
								],
							}),
						),
					}),
					jsx("div", {
						className: "astronexus-perm-actions",
						children: [
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "permanent"); },
								children: "永久",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "single"); },
								children: "单次",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: openParagraph,
								"aria-expanded": paragraphOpen,
								children: "段落",
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("deny"); },
								children: "不予",
							}),
						],
					}),
					paragraphOpen
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: "段落权限的停止条件（必填）" }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: stopWhen,
											placeholder: "例如：完成本次迁移后",
											autoFocus: true,
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setStopWhen(event.target.value),
											onKeyDown: onStopWhenKeyDown,
										}),
									],
								}),
								trimmedStopWhen === ""
									? jsx("span", { className: "astronexus-perm-hint", children: "为空不能提交段落授予；请填写停止条件。" })
									: null,
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy || !canSubmit || trimmedStopWhen === "",
											onClick: submitParagraph,
											children: "确认段落",
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn",
											disabled: busy,
											onClick: () => setParagraphOpen(false),
											children: "取消",
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function GrantRow({ grant, onRevoke }) {
			const [reason, setReason] = useState("user revoked");
			const [busy, setBusy] = useState(false);
			const grantId = permissionText(grant.grantId);
			const state = permissionText(grant.state);
			const canRevoke = state === "active" && grantId !== "";
			const stateClass = state === "active" || state === "consumed" || state === "revoked" || state === "expired"
				? "astronexus-perm-state--" + state
				: "";

			const revoke = async () => {
				if (busy || !canRevoke) return;
				setBusy(true);
				try {
					await onRevoke(grantId, reason);
				} catch {
					// 撤销失败原因由外层权限面板统一显示。
				} finally {
					setBusy(false);
				}
			};

			const onReasonKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				void revoke();
			};

			return jsx("li", {
				className: "astronexus-perm-grant",
				children: [
					jsx("div", {
						className: "astronexus-perm-grant-head",
						children: [
							jsx("span", {
								className: "astronexus-perm-card-title",
								children: permissionText(grant.capability) || "未知能力",
							}),
							jsx("span", {
								className: "astronexus-perm-state" + (stateClass === "" ? "" : " " + stateClass),
								children: permissionLabel(state, PERMISSION_STATE_LABELS),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: "设备", value: permissionText(grant.deviceId) || "未知" }),
							jsx(PermissionMeta, { key: "kind", label: "类型", value: permissionLabel(grant.kind, PERMISSION_KIND_LABELS) }),
							jsx(PermissionMeta, { key: "scope", label: "范围", value: permissionText(grant.scope) || "—" }),
							jsx(PermissionMeta, { key: "stopWhen", label: "停止条件", value: permissionText(grant.stopWhen) || "—" }),
							jsx(PermissionMeta, { key: "created", label: "创建", value: formatPermissionTime(grant.createdAt) }),
							jsx(PermissionMeta, { key: "used", label: "使用", value: formatPermissionTime(grant.usedAt) }),
							jsx(PermissionMeta, { key: "revoked", label: "撤销", value: formatPermissionTime(grant.revokedAt) }),
							jsx(PermissionMeta, { key: "reason", label: "原因", value: permissionText(grant.revokeReason) || "—" }),
							jsx(PermissionMeta, { key: "expires", label: "到期", value: formatPermissionTime(grant.expiresAt) }),
						],
					}),
					canRevoke
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: "撤销原因" }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: reason,
											placeholder: "user revoked",
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setReason(event.target.value),
											onKeyDown: onReasonKeyDown,
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy,
											onClick: () => { void revoke(); },
											children: "撤销授予",
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function PermissionsPanel({ sessionId }) {
			const [pending, setPending] = useState([]);
			const [grants, setGrants] = useState([]);
			const [history, setHistory] = useState([]);
			const [historyError, setHistoryError] = useState("");
			const [loadError, setLoadError] = useState("");
			const [actionError, setActionError] = useState("");
			const [hasLoaded, setHasLoaded] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [grantsOpen, setGrantsOpen] = useState(false);
			const [historyOpen, setHistoryOpen] = useState(false);

			const reload = useCallback(() => setReloadToken((value) => value + 1), []);

			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;

				const load = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const [pendingPayload, grantsPayload] = await Promise.all([
							permissionRequestJson(PERMISSION_API + "/pending?sessionId=" + encodedSession, { signal }),
							permissionRequestJson(PERMISSION_API + "/grants?sessionId=" + encodedSession, { signal }),
						]);
						if (!alive) return;
						setPending(permissionObjects(pendingPayload.requests));
						setGrants(permissionObjects(grantsPayload.grants));
						setLoadError("");
						setHasLoaded(true);
					} catch (failure) {
						if (!alive) return;
						if (failure && failure.name === "AbortError") return;
						setLoadError("暂时无法读取设备权限状态，正在重试。");
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const start = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight) return;
						void load();
					}, PERMISSION_POLL_MS);
				};

				const stop = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stop();
						if (controller) controller.abort();
						return;
					}
					stop();
					void load();
					start();
				};

				if (!document.hidden) {
					void load();
					start();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stop();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			// 历史请求独立轮询：即使该路由失败、变慢或不存在，也不影响待审批/授予的加载与操作。
			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;

				const loadHistory = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const payload = await permissionRequestJson(
							PERMISSION_API + "/requests?sessionId=" + encodedSession
								+ "&limit=" + String(PERMISSION_HISTORY_FETCH_LIMIT),
							{ signal },
						);
						if (!alive || signal.aborted) return;
						setHistory(permissionObjects(payload.requests));
						setHistoryError("");
					} catch (failure) {
						if (!alive || signal.aborted) return;
						if (failure && failure.name === "AbortError") return;
						// 保留上一次成功加载的历史；失败只在历史区提示，不清空列表、不覆盖待审批错误。
						setHistoryError("暂时无法刷新权限请求历史，正在重试。");
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const start = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight) return;
						void loadHistory();
					}, PERMISSION_POLL_MS);
				};

				const stop = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stop();
						if (controller) controller.abort();
						return;
					}
					stop();
					void loadHistory();
					start();
				};

				if (!document.hidden) {
					void loadHistory();
					start();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stop();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			const answer = useCallback(async (requestId, decision, kind, stopWhen) => {
				const body = { requestId, decision };
				if (kind !== undefined) body.kind = kind;
				if (stopWhen !== undefined) body.stopWhen = stopWhen;
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/answer", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					setActionError("提交失败：" + permissionErrorMessage(failure, "请稍后重试。"));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const revoke = useCallback(async (grantId, reason) => {
				const trimmed = permissionText(reason).trim();
				const body = {
					grantId,
					reason: trimmed === "" ? "user revoked" : trimmed,
				};
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/revoke", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					setActionError("撤销失败：" + permissionErrorMessage(failure, "请稍后重试。"));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const activeGrantCount = grants.reduce((count, grant) =>
				count + (permissionText(grant.state) === "active" ? 1 : 0), 0);
			const showLoadHint = hasLoaded && loadError !== "";
			const panel = permissionPanelState({
				pending,
				grants,
				history,
				historyError,
				showLoadHint,
				actionError,
			});
			const historyRows = panel.historyRows;
			const showHistoryHint = panel.showHistoryHint;
			if (!panel.visible) return null;

			return jsx("section", {
				className: "astronexus-perm-root",
				"aria-label": "设备权限申请",
				children: [
					actionError
						? jsx("p", { className: "astronexus-perm-error", role: "alert", children: actionError })
						: null,
					pending.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("div", {
									className: "astronexus-perm-heading",
									children: [
										jsx("span", { children: "设备权限申请" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: "待审批 " + String(pending.length) + " 条",
										}),
									],
								}),
								jsx("ul", {
									className: "astronexus-perm-list astronexus-perm-list--pending",
									children: pending.map((request, index) => jsx(PendingRequestCard, {
										key: permissionText(request.requestId) || "pending-" + String(index),
										request,
										onAnswer: answer,
									})),
								}),
							],
						})
						: null,
					grants.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": grantsOpen,
									onClick: () => setGrantsOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: grantsOpen ? "▾" : "▸" }),
										jsx("span", { children: "已授予权限" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: String(grants.length) + " 条"
												+ (activeGrantCount > 0 ? "，生效 " + String(activeGrantCount) + " 条" : ""),
										}),
									],
								}),
								grantsOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--grants",
										children: grants.map((grant, index) => jsx(GrantRow, {
											key: permissionText(grant.grantId) || "grant-" + String(index),
											grant,
											onRevoke: revoke,
										})),
									})
									: null,
							],
						})
						: null,
					historyRows.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": historyOpen,
									onClick: () => setHistoryOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: historyOpen ? "▾" : "▸" }),
										jsx("span", { children: "请求历史" }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: String(historyRows.length) + " 条",
										}),
									],
								}),
								historyOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--history",
										children: historyRows.map((request, index) => jsx(PermissionHistoryRow, {
											key: permissionText(request.requestId) || "history-" + String(index),
											request,
										})),
									})
									: null,
								historyError !== ""
									? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
									: null,
							],
						})
						: null,
					showHistoryHint && historyRows.length === 0
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
						: null,
					showLoadHint
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: loadError })
						: null,
				],
			});
		}

		function DevicePermissionsDock(props) {
			const sessionId = permissionText(props && props.sessionId);
			if (sessionId === "") return null;
			return jsx(PermissionsPanel, { key: sessionId, sessionId });
		}

		function apply(ctx) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-bundle";
			tag.textContent = css + permissionsCss;
			document.head.appendChild(tag);
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
			}
			if (ctx && ctx.slots) {
				ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.inject("sidebar.brand.name", function* () {
					yield ctx.slots.register({ name: "sidebar.brand.mark" }, BrandMark);
					yield ctx.slots.register({ name: "sidebar.brand.name" }, BrandName);
				}));
				ctx.slots.inject("conversation.composer.dock", () =>
					ctx.slots.register({
						name: "conversation.composer.dock",
						id: "astronexus-permissions",
						order: 50,
						label: "设备权限",
					}, DevicePermissionsDock));
			}
			if (typeof MutationObserver === "function") {
				const observer = new MutationObserver(() => {
					hidePreviewBadge();
					applyTitle();
				});
				observer.observe(document.body, { childList: true, subtree: true });
				hidePreviewBadge();
				applyTitle();
				const titleObserver = new MutationObserver(() => applyTitle());
				titleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
				if (ctx && typeof ctx.effect === "function") {
					ctx.effect(() => () => {
						observer.disconnect();
						titleObserver.disconnect();
					});
				}
			}
		}

		// 只读测试入口：供 Node 单测验证纯展示 helper，UI 运行时不读取。
		exports.__permissionsTest = Object.freeze({
			permissionText,
			permissionObjects,
			permissionLabel,
			formatPermissionTime,
			permissionHistoryRequests,
			permissionPanelState,
			permissionHistoryView,
			permissionHistoryRow,
		});
		exports.apply = apply;
		exports.inject = ["slots"];
		exports.name = "astronexus-theme";
		return module.exports;
	},
});
