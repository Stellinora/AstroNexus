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
				modePlanDescription: "计划：只读探索与设计",
				modeChatDescription: "对话：只读问答",
				modeBuildDescription: "构建：正常执行",
				modeMenuAria: "会话模式：{mode}",
				modeMenuLabel: "会话模式",
				unknownModeCommand: "未知命令：/mode {mode}",
			}),
			en: Object.freeze({
				modePlan: "Plan",
				modeChat: "Chat",
				modeBuild: "Build",
				modePlanDescription: "Plan: read-only exploration and design",
				modeChatDescription: "Chat: read-only Q&A",
				modeBuildDescription: "Build: normal execution",
				modeMenuAria: "Session mode: {mode}",
				modeMenuLabel: "Session mode",
				unknownModeCommand: "unknown command: /mode {mode}",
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
				["path", Object.freeze({ d: "M5.5 4.5 2.5 8l3 3.5" })],
				["path", Object.freeze({ d: "M10.5 4.5 13.5 8l-3 3.5" })],
				["path", Object.freeze({ d: "M9.5 3 6.5 13" })],
			]),
		});
		const CHEVRON_PATHS = Object.freeze([
			["path", Object.freeze({ d: "m4 6 4 4 4-4" })],
		]);
		const CHECK_PATHS = Object.freeze([
			["path", Object.freeze({ d: "m3.5 8.5 3 3 6-7" })],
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
  padding: 0 4px 0 12px;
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

.astronexus-mode-chevron {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--dsw-alias-label-caption);
  transition: transform 120ms ease;
}

.astronexus-mode-chevron svg {
  width: 16px;
  height: 16px;
}

.astronexus-mode-chevron--open {
  transform: rotate(180deg);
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
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.astronexus-mode-menu-label {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
}

.astronexus-mode-menu-description {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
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
							jsx("span", {
								key: "chevron",
								className: "astronexus-mode-chevron"
									+ (open ? " astronexus-mode-chevron--open" : ""),
								"aria-hidden": true,
								children: svgGlyph(CHEVRON_PATHS, "astronexus-mode-glyph"),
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
		}

		exports.__modeTest = Object.freeze({
			MODE_ORDER,
			MODE_LABELS,
			dictionaries,
			modeLabel: (id) => MODE_LABELS[id] || id,
			describeModes,
		});
		exports.apply = apply;
		exports.inject = ["slots", "remote", "remote.commands", "locale"];
		exports.name = "astronexus-identity";
		return module.exports;
	},
});
