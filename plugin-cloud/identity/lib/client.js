window.__ModuleLoader__.load({
	id: "@astronexus/dsh-plugin-identity",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const { jsx } = require("react/jsx-runtime");
		const { useEffect, useRef, useState } = require("react");

		const NS = "astronexusIdentity";
		const MODE_ORDER = ["plan", "chat", "build"];
		const dictionaries = Object.freeze({
			zh: Object.freeze({
				modePlan: "计划",
				modeChat: "对话",
				modeBuild: "构建",
				modePlanDescription: "只读探索与设计",
				modeChatDescription: "只读问答",
				modeBuildDescription: "正常执行",
				modeMenuAria: "会话模式：{mode}",
				modeMenuLabel: "会话模式",
				unknownModeCommand: "未知命令：/mode {mode}",
				identityLabel: "身份域",
				identityMenuAria: "选择身份域",
				identityLoading: "正在读取身份域…",
				identityError: "无法读取身份域，请稍后重试。",
				identityEmpty: "没有可用的身份域。",
				identityDefault: "默认",
				identitySearch: "搜索身份域",
				identityNoResults: "没有匹配的身份域。",
				identityCreateError: "创建身份域会话失败：{message}",
			}),
			en: Object.freeze({
				modePlan: "Plan",
				modeChat: "Chat",
				modeBuild: "Build",
				modePlanDescription: "Read-only exploration and design",
				modeChatDescription: "Read-only Q&A",
				modeBuildDescription: "Normal execution",
				modeMenuAria: "Session mode: {mode}",
				modeMenuLabel: "Session mode",
				unknownModeCommand: "unknown command: /mode {mode}",
				identityLabel: "Identity domain",
				identityMenuAria: "Choose identity domain",
				identityLoading: "Loading identity domains…",
				identityError: "Could not read identity domains. Try again later.",
				identityEmpty: "No identity domains available.",
				identityDefault: "Default",
				identitySearch: "Search identity domains",
				identityNoResults: "No matching identity domains.",
				identityCreateError: "Could not create the identity session: {message}",
			}),
		});
		const MODE_LABEL_KEYS = Object.freeze({
			plan: "modePlan",
			chat: "modeChat",
			build: "modeBuild",
		});
		const MODE_DESCRIPTION_KEYS = Object.freeze({
			plan: "modePlanDescription",
			chat: "modeChatDescription",
			build: "modeBuildDescription",
		});
		// Kept for the existing test/export surface. Runtime UI reads the
		// active locale through the `t` seat instead of these constants.
		const MODE_LABELS = Object.freeze({
			plan: dictionaries.zh.modePlan,
			chat: dictionaries.zh.modeChat,
			build: dictionaries.zh.modeBuild,
		});

		function fallbackTranslate(key, params) {
			const template = Object.prototype.hasOwnProperty.call(dictionaries.zh, key)
				? dictionaries.zh[key]
				: key;
			if (!params) return template;
			return template.replace(/\{(\w+)\}/g, (match, name) => (
				name in params ? String(params[name]) : match
			));
		}

		// The mode artwork follows currentColor, so the trigger and menu rows
		// tint the glyphs with their own text color.
		const MODE_ICON_PATHS = Object.freeze({
			plan: Object.freeze([
				["rect", Object.freeze({ x: "3", y: "2.5", width: "10", height: "11", rx: "2" })],
				["path", Object.freeze({ d: "M5.5 5.5h5M5.5 8h5M5.5 10.5h3" })],
			]),
			chat: Object.freeze([
				["path", Object.freeze({ d: "M2.5 3.5h11a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H7.5L4.5 13v-2H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" })],
				["path", Object.freeze({ d: "M5 6h6M5 8.5h4" })],
			]),
			build: Object.freeze([
				["path", Object.freeze({ d: "M4.5 4.5 2 8l2.5 3.5" })],
				["path", Object.freeze({ d: "M11.5 4.5 14 8l-2.5 3.5" })],
				["path", Object.freeze({ d: "M9 4.5 7 11.5" })],
			]),
		});
		const CHECK_PATHS = Object.freeze([
			["path", Object.freeze({ d: "m3.5 8.5 3 3 6-7" })],
		]);
		const IDENTITY_ICON_PATHS = Object.freeze([
			["circle", Object.freeze({ cx: "8", cy: "5.5", r: "2.5" })],
			["path", Object.freeze({ d: "M3 13.5c0-2.2 2.2-3.8 5-3.8s5 1.6 5 3.8" })],
		]);
		const SEARCH_ICON_PATHS = Object.freeze([
			["circle", Object.freeze({ cx: "7", cy: "7", r: "4" })],
			["path", Object.freeze({ d: "M10 10l3.5 3.5" })],
		]);

		function svgGlyph(paths, className) {
			return jsx("svg", {
				className,
				viewBox: "0 0 16 16",
				width: 16,
				height: 16,
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.3,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true,
				focusable: "false",
				children: paths.map(([tag, attributes], index) => jsx(tag, {
					key: `glyph-${index}`,
					...attributes,
				})),
			});
		}

		function modeIcon(mode, className) {
			return svgGlyph(MODE_ICON_PATHS[mode] || MODE_ICON_PATHS.build, className);
		}

		function describeModes(translate) {
			return MODE_ORDER.map((id) => ({
				id,
				label: translate(MODE_LABEL_KEYS[id]),
				description: translate(MODE_DESCRIPTION_KEYS[id]),
			}));
		}

		let pendingIdentityDomain = "";
		const identityDomainListeners = new Set();

		function getPendingIdentityDomain() {
			return pendingIdentityDomain;
		}

		function setPendingIdentityDomain(value) {
			const next = typeof value === "string" ? value.trim() : "";
			if (next === pendingIdentityDomain) return;
			pendingIdentityDomain = next;
			for (const listener of identityDomainListeners) {
				try {
					listener(next);
				} catch {
					// A selector that unmounted while the store changed cannot veto the change.
				}
			}
		}

		function subscribePendingIdentityDomain(listener) {
			if (typeof listener !== "function") return () => {};
			identityDomainListeners.add(listener);
			return () => identityDomainListeners.delete(listener);
		}

		function identityDomainLabel(domain, defaultDomainId, translate) {
			if (domain && domain.id === defaultDomainId) return translate("identityDefault");
			if (domain && typeof domain.label === "string" && domain.label.trim() !== "") return domain.label.trim();
			if (domain && typeof domain.id === "string" && domain.id.trim() !== "") return domain.id.trim();
			return translate("identityLabel");
		}

		async function createIdentityDomainSession(domainId, options = {}) {
			const id = typeof domainId === "string" ? domainId.trim() : "";
			if (id === "") throw new Error("identity domain id is missing");
			const body = { domainId: id };
			if (typeof options.dshWorkspaceId === "string" && options.dshWorkspaceId.trim() !== "") {
				body.dshWorkspaceId = options.dshWorkspaceId.trim();
			} else if (typeof options.cwd === "string" && options.cwd.trim() !== "") {
				body.cwd = options.cwd.trim();
			}
			const response = await fetch("/_astronexus/domains/sessions", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				credentials: "same-origin",
				body: JSON.stringify(body),
			});
			const payload = await response.json().catch(() => ({}));
			if (!response.ok || payload?.ok !== true || typeof payload?.sessionId !== "string" || payload.sessionId === "") {
				const message = payload?.error?.message || `identity session creation failed (${response.status})`;
				throw new Error(message);
			}
			return payload;
		}

		const css = `
.astronexus-mode-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.astronexus-mode-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 220px;
  height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  cursor: pointer;
}

@media (hover: hover) {
  .astronexus-mode-trigger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.astronexus-mode-trigger:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}

.astronexus-mode-trigger:disabled {
  color: var(--dsw-alias-label-dimmed);
  cursor: default;
}

.astronexus-mode-trigger-icon {
  display: inline-flex;
  flex: 0 0 auto;
}

.astronexus-mode-trigger-icon svg {
  width: 16px;
  height: 16px;
}

.astronexus-mode-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.astronexus-mode-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 1000;
  min-width: 248px;
  max-width: 320px;
  padding: 4px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-overlay);
  box-shadow: var(--dsw-shadow-lg, 0 8px 24px rgba(0, 0, 0, 0.12));
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.astronexus-mode-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  padding: 7px 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
}

.astronexus-mode-menu-item:hover,
.astronexus-mode-menu-item:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: none;
}

.astronexus-mode-menu-item--selected {
  color: var(--dsw-alias-state-business-primary);
}

.astronexus-mode-menu-icon {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--dsw-alias-label-secondary);
}

.astronexus-mode-menu-item--selected .astronexus-mode-menu-icon {
  color: currentColor;
}

.astronexus-mode-menu-icon svg {
  width: 16px;
  height: 16px;
}

.astronexus-mode-menu-text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: row;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.astronexus-mode-menu-label {
  flex: 0 0 auto;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.astronexus-mode-menu-description {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 400;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.astronexus-mode-check {
  display: inline-flex;
  flex: 0 0 auto;
  color: currentColor;
}

.astronexus-mode-check svg {
  width: 16px;
  height: 16px;
}

.astronexus-mode-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}

/* Narrow composer: the mode text collapses while the icon stays visible. */
@container (max-width: 460px) {
  .astronexus-mode-trigger-icon ~ .astronexus-mode-trigger-label {
    display: none;
  }
}

.astronexus-identity-selector {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.astronexus-identity-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 220px;
  height: 28px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 60%, transparent);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  cursor: pointer;
}

@media (hover: hover) {
  .astronexus-identity-trigger:hover:not(:disabled) {
    background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 80%, transparent);
  }
}

.astronexus-identity-trigger[aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 80%, transparent);
}

.astronexus-identity-trigger-icon {
  display: inline-flex;
  flex: 0 0 auto;
}

.astronexus-identity-trigger-icon svg {
  width: 16px;
  height: 16px;
}

.astronexus-identity-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.astronexus-identity-menu {
  box-sizing: border-box;
  position: absolute;
  left: 0;
  bottom: calc(100% + 4px);
  z-index: 1100;
  min-width: min(216px, calc(100vw - 24px));
  max-width: min(360px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 0;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px));
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px));
  box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, 0.12));
  overflow-y: auto;
  --dsh-menu-row-height: 34px;
}

.astronexus-identity-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: calc(var(--dsh-menu-row-height) + 3px + 0.5px);
  margin: 0;
  margin-block-end: 3px;
  padding: 0 8px 3px;
  box-sizing: border-box;
  border-block-end: 0.5px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
}

.astronexus-identity-search-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  color: var(--dsw-alias-menu-icon);
}

.astronexus-identity-search-icon svg {
  width: 14px;
  height: 14px;
}

.astronexus-identity-search-input {
  flex: 1;
  width: 0;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  margin: 0;
  padding: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.astronexus-identity-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-identity-menu-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: var(--dsh-menu-row-height);
  padding: 6px 8px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  text-align: left;
}

@media (hover: hover) {
  .astronexus-identity-menu-row:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.astronexus-identity-menu-row:focus-visible:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: none;
}

.astronexus-identity-menu-row:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.astronexus-identity-menu-icon {
  display: inline-flex;
  flex: none;
  width: 14px;
  height: 14px;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-menu-icon);
}

.astronexus-identity-menu-icon svg {
  width: 14px;
  height: 14px;
}

.astronexus-identity-menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.astronexus-identity-menu-check {
  flex: none;
  display: inline-flex;
  width: 14px;
  height: 14px;
  color: var(--dsw-alias-label-primary);
}

.astronexus-identity-menu-check svg {
  width: 14px;
  height: 14px;
}

.astronexus-identity-menu-status {
  box-sizing: border-box;
  min-block-size: var(--dsh-menu-row-height);
  display: flex;
  align-items: center;
  padding: 6px 8px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.astronexus-identity-menu-status--error {
  color: var(--dsw-alias-state-error-primary);
}

/* The new-session workspace row: two centered floating chips above the input. */
div:has(> .astronexus-identity-selector) {
  justify-content: center;
  gap: 8px;
  padding-left: 0;
}

div:has(> .astronexus-identity-selector) > button[aria-haspopup="menu"] {
  border: 0.5px solid var(--dsw-alias-border-l2);
  background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 60%, transparent);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}

div:has(> .astronexus-identity-selector) > button[aria-haspopup="menu"]:hover,
div:has(> .astronexus-identity-selector) > button[aria-haspopup="menu"][aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-bg-overlay) 80%, transparent);
}
`;

		function ModeSelector({
			sessionId,
			useProjection,
			useAccess,
			useDocumentPortal,
			locked,
			setMode,
			t,
		}) {
			const translate = typeof t === "function" ? t : fallbackTranslate;
			const stored = useProjection("astronexusMode");
			const plan = useProjection("plan");
			const canExecute = useAccess === undefined || useAccess("commands/execute") !== false;
			const [open, setOpen] = useState(false);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const [position, setPosition] = useState(null);
			const rootRef = useRef(null);
			const triggerRef = useRef(null);
			const menuRef = useRef(null);
			const itemRefs = useRef([]);
			const Portal = typeof useDocumentPortal === "function" ? useDocumentPortal() : null;

			const storedMode = stored && (stored.mode === "chat" || stored.mode === "build") ? stored.mode : null;
			const planActive = plan !== undefined && plan !== null && (plan.active === true || plan.pending === true);
			const mode = planActive ? "plan" : (storedMode ?? "build");
			const available = storedMode !== null || planActive;
			const triggerDisabled = locked === true || busy || !canExecute;
			const items = describeModes(translate);

			useEffect(() => {
				setOpen(false);
				setError(null);
			}, [sessionId, locked]);

			const placeMenu = () => {
				if (typeof window === "undefined" || !triggerRef.current) return;
				const rect = triggerRef.current.getBoundingClientRect();
				const width = 280;
				const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
				setPosition({ left, bottom: Math.max(8, window.innerHeight - rect.top + 6) });
			};
			const openMenu = () => {
				if (triggerDisabled) return;
				placeMenu();
				setOpen(true);
			};

			useEffect(() => {
				if (!open) return undefined;
				const selected = MODE_ORDER.indexOf(mode);
				const node = itemRefs.current[selected >= 0 ? selected : 0];
				if (node && typeof node.focus === "function") node.focus();
				const onPointerDown = (event) => {
					const insideRoot = rootRef.current && rootRef.current.contains(event.target);
					const insideMenu = menuRef.current && menuRef.current.contains(event.target);
					if (!insideRoot && !insideMenu) setOpen(false);
				};
				const onKeyDown = (event) => {
					if (event.key !== "Escape") return;
					setOpen(false);
					if (triggerRef.current && typeof triggerRef.current.focus === "function") {
						triggerRef.current.focus();
					}
				};
				document.addEventListener("mousedown", onPointerDown);
				document.addEventListener("keydown", onKeyDown);
				window.addEventListener("resize", placeMenu);
				window.addEventListener("scroll", placeMenu, true);
				return () => {
					document.removeEventListener("mousedown", onPointerDown);
					document.removeEventListener("keydown", onKeyDown);
					window.removeEventListener("resize", placeMenu);
					window.removeEventListener("scroll", placeMenu, true);
				};
			}, [open, mode]);

			const change = async (next) => {
				if (busy || next === mode) return;
				setBusy(true);
				setError(null);
				try {
					const failure = await setMode(next);
					if (failure) setError(failure);
				} catch (failure) {
					setError(failure instanceof Error ? failure.message : String(failure));
				} finally {
					setBusy(false);
				}
			};

			const choose = (next) => {
				setOpen(false);
				if (next === mode) return;
				void change(next);
			};

			const moveFocus = (event) => {
				const current = itemRefs.current.findIndex((node) => node === document.activeElement);
				const from = current >= 0 ? current : Math.max(MODE_ORDER.indexOf(mode), 0);
				let next = from;
				switch (event.key) {
					case "ArrowDown":
						next = (from + 1) % items.length;
						break;
					case "ArrowUp":
						next = (from - 1 + items.length) % items.length;
						break;
					case "Home":
						next = 0;
						break;
					case "End":
						next = items.length - 1;
						break;
					default:
						return;
				}
				event.preventDefault();
				const node = itemRefs.current[next];
				if (node && typeof node.focus === "function") node.focus();
			};

			if (!available) return null;

			const menu = open ? jsx("div", {
				ref: menuRef,
				className: "astronexus-mode-menu",
				style: position
					? { position: "fixed", left: position.left, bottom: position.bottom }
					: undefined,
				role: "menu",
				"aria-label": translate("modeMenuLabel"),
				onKeyDown: moveFocus,
				children: items.map((item, index) => jsx("button", {
					key: item.id,
					ref: (node) => { itemRefs.current[index] = node; },
					type: "button",
					role: "menuitemradio",
					"aria-checked": mode === item.id,
					tabIndex: -1,
					className: "astronexus-mode-menu-item"
						+ (mode === item.id ? " astronexus-mode-menu-item--selected" : ""),
					onClick: () => { choose(item.id); },
					children: [
						jsx("span", {
							key: "icon",
							className: "astronexus-mode-menu-icon",
							"aria-hidden": true,
							children: modeIcon(item.id, "astronexus-mode-glyph"),
						}),
						jsx("span", {
							key: "text",
							className: "astronexus-mode-menu-text",
							children: [
								jsx("span", {
									key: "label",
									className: "astronexus-mode-menu-label",
									children: item.label,
								}),
								jsx("span", {
									key: "description",
									className: "astronexus-mode-menu-description",
									children: item.description,
								}),
							],
						}),
						mode === item.id ? jsx("span", {
							key: "check",
							className: "astronexus-mode-check",
							"aria-hidden": true,
							children: svgGlyph(CHECK_PATHS, "astronexus-mode-glyph"),
						}) : null,
					],
				})),
			}) : null;

			return jsx("span", {
				ref: rootRef,
				className: "astronexus-mode-wrap",
				children: [
					jsx("button", {
						key: "trigger",
						ref: triggerRef,
						type: "button",
						className: "astronexus-mode-trigger",
						"aria-label": translate("modeMenuAria", { mode: translate(MODE_LABEL_KEYS[mode]) }),
						"aria-haspopup": "menu",
						"aria-expanded": open,
						disabled: triggerDisabled,
						title: translate(MODE_DESCRIPTION_KEYS[mode]),
						onClick: () => {
							if (open) setOpen(false);
							else openMenu();
						},
						onKeyDown: (event) => {
							if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
							event.preventDefault();
							if (!open) openMenu();
						},
						children: [
							jsx("span", {
								key: "icon",
								className: "astronexus-mode-trigger-icon",
								"aria-hidden": true,
								children: modeIcon(mode, "astronexus-mode-glyph"),
							}),
							jsx("span", {
								key: "label",
								className: "astronexus-mode-trigger-label",
								children: translate(MODE_LABEL_KEYS[mode]),
							}),
						],
					}),
					Portal && menu
						? jsx(Portal, { key: "menu-portal", children: menu })
						: menu,
					error !== null ? jsx("span", {
						key: "error",
						className: "astronexus-mode-error",
						role: "status",
						title: error,
						children: error,
					}) : null,
				],
			});
		}

		// The native DSH plan chip shares its single seat with this plugin. AN's
		// mode selector is the only visible mode/plan control, so this nullable
		// shadow entry occupies the seat at a lower priority; plan state itself
		// stays in DSH plan mode and is still switched through /mode.
		function PlanSeatSuppressor() {
			return null;
		}

		function IdentityDomainSelector(props) {
			const translate = typeof props?.t === "function" ? props.t : fallbackTranslate;
			const Portal = typeof props?.useDocumentPortal === "function" ? props.useDocumentPortal() : null;
			const [domains, setDomains] = useState([]);
			const [defaultDomainId, setDefaultDomainId] = useState("");
			const [selectedId, setSelectedId] = useState(() => getPendingIdentityDomain());
			const [currentDomainId, setCurrentDomainId] = useState("");
			const [open, setOpen] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [actionError, setActionError] = useState("");
			const [busy, setBusy] = useState(false);
			const [query, setQuery] = useState("");
			const [position, setPosition] = useState(null);
			const rootRef = useRef(null);
			const triggerRef = useRef(null);
			const menuRef = useRef(null);

			useEffect(() => {
				let alive = true;
				const controller = typeof AbortController === "function" ? new AbortController() : null;
				const load = async () => {
					setLoading(true);
					try {
						const response = await fetch("/_astronexus/domains", {
							credentials: "same-origin",
							signal: controller?.signal,
						});
						const payload = await response.json().catch(() => ({}));
						if (!response.ok || payload?.ok !== true) {
							throw new Error(payload?.error?.message || "identity domains unavailable");
						}
						if (!alive) return;
						setDomains(Array.isArray(payload.domains) ? payload.domains : []);
						setDefaultDomainId(typeof payload.defaultDomainId === "string" ? payload.defaultDomainId : "");
						setError("");
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						setError(translate("identityError"));
					} finally {
						if (alive) setLoading(false);
					}
				};
				void load();
				return () => {
					alive = false;
					if (controller !== null) controller.abort();
				};
			}, []);

			useEffect(() => subscribePendingIdentityDomain((value) => setSelectedId(value)), []);

			useEffect(() => {
				const currentSessionId = typeof props?.sessionId === "string" ? props.sessionId : "";
				if (currentSessionId === "") {
					setCurrentDomainId("");
					return undefined;
				}
				let alive = true;
				const controller = typeof AbortController === "function" ? new AbortController() : null;
				const load = async () => {
					try {
						const response = await fetch("/_astronexus/sessions/list", {
							credentials: "same-origin",
							signal: controller?.signal,
						});
						const payload = await response.json().catch(() => ({}));
						if (!response.ok || payload?.ok !== true) return;
						const sessions = Array.isArray(payload.sessions) ? payload.sessions : [];
						const entry = sessions.find((item) => item && item.sessionId === currentSessionId);
						if (alive && entry && typeof entry.domainId === "string") setCurrentDomainId(entry.domainId);
					} catch {
						// Keep the default label; selecting a domain still creates a fresh session.
					}
				};
				void load();
				return () => {
					alive = false;
					if (controller !== null) controller.abort();
				};
			}, [props?.sessionId]);

			const effectiveId = selectedId || currentDomainId || defaultDomainId || (domains[0] && domains[0].id) || "";
			const selectedDomain = domains.find((domain) => domain.id === effectiveId);
			const label = selectedDomain
				? identityDomainLabel(selectedDomain, defaultDomainId, translate)
				: translate("identityLabel");

			useEffect(() => {
				if (!open) setQuery("");
			}, [open]);

			const placeMenu = () => {
				if (typeof window === "undefined" || !triggerRef.current) return;
				const rect = triggerRef.current.getBoundingClientRect();
				const width = 280;
				setPosition({
					left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
					bottom: Math.max(12, window.innerHeight - rect.top + 4),
				});
			};

			useEffect(() => {
				if (!open) return undefined;
				const onPointerDown = (event) => {
					const insideRoot = rootRef.current && rootRef.current.contains(event.target);
					const insideMenu = menuRef.current && menuRef.current.contains(event.target);
					if (!insideRoot && !insideMenu) setOpen(false);
				};
				const onKeyDown = (event) => {
					if (event.key !== "Escape") return;
					setOpen(false);
					if (triggerRef.current && typeof triggerRef.current.focus === "function") {
						triggerRef.current.focus();
					}
				};
				document.addEventListener("mousedown", onPointerDown);
				document.addEventListener("keydown", onKeyDown);
				window.addEventListener("resize", placeMenu);
				window.addEventListener("scroll", placeMenu, true);
				return () => {
					document.removeEventListener("mousedown", onPointerDown);
					document.removeEventListener("keydown", onKeyDown);
					window.removeEventListener("resize", placeMenu);
					window.removeEventListener("scroll", placeMenu, true);
				};
			}, [open]);

			const choose = async (domainId) => {
				if (busy) return;
				setBusy(true);
				setActionError("");
				try {
					let result;
					if (typeof props?.chooseDomain === "function") {
						result = await props.chooseDomain(domainId, props?.sessionId);
					} else {
						setPendingIdentityDomain(domainId);
						result = { pending: true };
					}
					if (result === undefined || result.pending !== false) setSelectedId(domainId);
					setOpen(false);
				} catch (failure) {
					setActionError(translate("identityCreateError", {
						message: failure instanceof Error ? failure.message : String(failure),
					}));
				} finally {
					setBusy(false);
				}
			};

			const normalizedQuery = query.trim().toLowerCase();
			const filteredDomains = normalizedQuery === ""
				? domains
				: domains.filter((domain) => (
					identityDomainLabel(domain, defaultDomainId, translate).toLowerCase().includes(normalizedQuery)
				));
			const showSearch = domains.length > 1 && !loading && error === "";
			const menu = open ? jsx("div", {
				ref: menuRef,
				className: "astronexus-identity-menu",
				style: position
					? { position: "fixed", left: position.left, bottom: position.bottom }
					: undefined,
				role: "menu",
				"aria-label": translate("identityMenuAria"),
				children: [
					showSearch
						? jsx("div", {
							key: "search",
							className: "astronexus-identity-search",
							children: [
								jsx("span", {
									key: "icon",
									className: "astronexus-identity-search-icon",
									"aria-hidden": true,
									children: svgGlyph(SEARCH_ICON_PATHS, "astronexus-identity-glyph"),
								}),
								jsx("input", {
									key: "input",
									type: "text",
									className: "astronexus-identity-search-input",
									value: query,
									placeholder: translate("identitySearch"),
									"aria-label": translate("identitySearch"),
									autoComplete: "off",
									spellCheck: false,
									onChange: (event) => setQuery(event.target.value),
								}),
							],
						})
						: null,
					loading
						? jsx("div", { key: "loading", className: "astronexus-identity-menu-status", role: "status", children: translate("identityLoading") })
						: error !== ""
							? jsx("div", { key: "error", className: "astronexus-identity-menu-status astronexus-identity-menu-status--error", role: "alert", children: error })
							: filteredDomains.length === 0
								? jsx("div", {
									key: "empty",
									className: "astronexus-identity-menu-status",
									role: "status",
									children: normalizedQuery !== "" ? translate("identityNoResults") : translate("identityEmpty"),
								})
								: filteredDomains.map((domain) => jsx("button", {
									key: domain.id,
									type: "button",
									role: "menuitemradio",
									"aria-checked": effectiveId === domain.id,
									disabled: busy || domain.archived === true,
									className: "astronexus-identity-menu-row",
									onClick: () => { void choose(domain.id); },
									children: [
										jsx("span", {
											key: "icon",
											className: "astronexus-identity-menu-icon",
											"aria-hidden": true,
											children: svgGlyph(IDENTITY_ICON_PATHS, "astronexus-identity-glyph"),
										}),
										jsx("span", {
											key: "label",
											className: "astronexus-identity-menu-label",
											children: identityDomainLabel(domain, defaultDomainId, translate),
										}),
										effectiveId === domain.id
											? jsx("span", {
												key: "check",
												className: "astronexus-identity-menu-check",
												"aria-hidden": true,
												children: svgGlyph(CHECK_PATHS, "astronexus-mode-glyph"),
											})
											: null,
									],
								})),
					actionError !== ""
						? jsx("div", {
							key: "action-error",
							className: "astronexus-identity-menu-status astronexus-identity-menu-status--error",
							role: "alert",
							children: actionError,
						})
						: null,
				],
			}) : null;

			return jsx("span", {
				ref: rootRef,
				className: "astronexus-identity-selector",
				children: [
					jsx("button", {
						key: "trigger",
						ref: triggerRef,
						type: "button",
						className: "astronexus-identity-trigger",
						"aria-label": translate("identityMenuAria"),
						"aria-haspopup": "menu",
						"aria-expanded": open,
						title: actionError !== "" ? actionError : (error !== "" ? error : label),
						disabled: busy,
						onClick: () => {
							if (open) setOpen(false);
							else {
								setActionError("");
								placeMenu();
								setOpen(true);
							}
						},
						children: [
							jsx("span", {
								key: "icon",
								className: "astronexus-identity-trigger-icon",
								"aria-hidden": true,
								children: svgGlyph(IDENTITY_ICON_PATHS, "astronexus-identity-glyph"),
							}),
							jsx("span", {
								key: "label",
								className: "astronexus-identity-trigger-label",
								children: label,
							}),
						],
					}),
					Portal && menu
						? jsx(Portal, { key: "menu-portal", children: menu })
						: menu,
				],
			});
		}

		function installIdentitySessionCreateHook(ctx) {
			const sessions = ctx && ctx.sessions;
			if (!sessions || typeof sessions.create !== "function") return;
			if (sessions.__astronexusIdentityCreateWrapped === true) return;
			const originalCreate = sessions.create.bind(sessions);
			const wrappedCreate = async (opts = {}) => {
				const domainId = getPendingIdentityDomain();
				if (domainId === "") return originalCreate(opts);
				let dshWorkspaceId;
				if (typeof opts.workspaceId === "string" && opts.workspaceId.trim() !== "") {
					dshWorkspaceId = opts.workspaceId.trim();
				}
				let cwd;
				if (dshWorkspaceId === undefined && typeof opts.cwd === "string" && opts.cwd.trim() !== "") {
					cwd = opts.cwd.trim();
				}
				const payload = await createIdentityDomainSession(domainId, { dshWorkspaceId, cwd });
				setPendingIdentityDomain("");
				return payload.sessionId;
			};
			try {
				sessions.create = wrappedCreate;
				sessions.__astronexusIdentityCreateWrapped = true;
			} catch {
				return;
			}
			if (typeof ctx.effect === "function") {
				ctx.effect(() => () => {
					if (sessions.create === wrappedCreate) sessions.create = originalCreate;
					sessions.__astronexusIdentityCreateWrapped = false;
				});
			}
		}

		function chooseIdentityDomain(ctx, sessionId, domainId) {
			if (typeof sessionId !== "string" || sessionId === "") {
				setPendingIdentityDomain(domainId);
				return Promise.resolve({ pending: true });
			}
			let dshWorkspaceId;
			try {
				const items = ctx?.workspaces?.list?.getSnapshot?.().items;
				const workspace = Array.isArray(items)
					? items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId))
					: undefined;
				if (workspace && typeof workspace.workspaceId === "string") {
					dshWorkspaceId = workspace.workspaceId;
				}
			} catch {
				// Fall back to the session cwd below.
			}
			let cwd;
			try {
				const summary = ctx?.sessions?.list?.getSnapshot?.().byId?.[sessionId];
				if (summary && typeof summary.cwd === "string") cwd = summary.cwd;
			} catch {
				// The owner route also accepts the workspace id alone.
			}
			return createIdentityDomainSession(domainId, { dshWorkspaceId, cwd }).then((payload) => {
				if (ctx?.uiWorkspace && typeof ctx.uiWorkspace.openSession === "function") {
					ctx.uiWorkspace.openSession(payload.sessionId);
				}
				return { pending: false, sessionId: payload.sessionId };
			});
		}

		function apply(ctx) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-plugin-identity";
			tag.textContent = css;
			document.head.appendChild(tag);
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
			}
			if (ctx && ctx.locale && typeof ctx.locale.register === "function") {
				const register = () => ctx.locale.register(NS, dictionaries);
				if (typeof ctx.effect === "function") {
					ctx.effect(register, "astronexus-identity: dictionaries");
				} else {
					register();
				}
			}
			const translate = ctx && ctx.locale && typeof ctx.locale.bind === "function"
				? ctx.locale.bind(NS)
				: fallbackTranslate;
			installIdentitySessionCreateHook(ctx);
			if (!ctx || !ctx.slots || typeof ctx.slots.inject !== "function") return;
			ctx.slots.inject("conversation.input.permission", () => ctx.slots.register({
				name: "conversation.input.permission",
				priority: -1,
				locale: NS,
				inject: (sessionId) => ({
					setMode: async (mode) => {
						const result = await ctx.remote.commands.execute(sessionId, `/mode ${mode}`, []);
						if (!result.ok) return `${result.error.message} (${result.error.code})`;
						if (result.value === undefined) return translate("unknownModeCommand", { mode });
						return null;
					},
				}),
			}, ModeSelector));
			ctx.slots.inject("conversation.input.plan", () => ctx.slots.register({
				name: "conversation.input.plan",
				priority: -1,
			}, PlanSeatSuppressor));
			ctx.slots.inject("conversation.hero.agentPreset", () => ctx.slots.register({
				name: "conversation.hero.agentPreset",
				locale: NS,
				inject: () => ({
					chooseDomain: (domainId, sessionId) => chooseIdentityDomain(ctx, sessionId, domainId),
				}),
			}, IdentityDomainSelector));
		}

		exports.__identitySelectorTest = Object.freeze({
			IdentityDomainSelector,
			getPendingIdentityDomain,
			setPendingIdentityDomain,
			identityDomainLabel,
			createIdentityDomainSession,
		});
		exports.__modeTest = Object.freeze({
			MODE_ORDER,
			MODE_LABELS,
			dictionaries,
			modeLabel: (id) => MODE_LABELS[id] || id,
			describeModes,
		});
		exports.apply = apply;
		exports.inject = ["slots", "remote", "remote.commands", "locale", "sessions", "workspaces", "uiWorkspace"];
		exports.name = "astronexus-identity";
		return module.exports;
	},
});
