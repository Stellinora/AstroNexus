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
				planModeOnAria: "计划模式已开启，点击关闭",
				modeMenuAria: "会话模式：{mode}",
				unknownModeCommand: "未知命令：/mode {mode}",
				unknownPlanOffCommand: "未知命令：/plan off",
			}),
			en: Object.freeze({
				modePlan: "Plan",
				modeChat: "Chat",
				modeBuild: "Build",
				modePlanDescription: "Plan: read-only exploration and design",
				modeChatDescription: "Chat: read-only Q&A",
				modeBuildDescription: "Build: normal execution",
				planModeOnAria: "Plan mode is on; click to turn it off",
				modeMenuAria: "Session mode: {mode}",
				unknownModeCommand: "unknown command: /mode {mode}",
				unknownPlanOffCommand: "unknown command: /plan off",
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

		const css = `
.astronexus-mode-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.astronexus-mode-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 40;
  min-width: 120px;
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
  justify-content: space-between;
  gap: 12px;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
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
  font-weight: 500;
}

.astronexus-mode-check {
  font-size: 12px;
  line-height: 1;
}

.astronexus-mode-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  min-width: 34px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
}

.astronexus-mode-chip--plan {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
}

.astronexus-mode-chip--chat {
  color: var(--dsw-alias-label-secondary);
}

@media (hover: hover) {
  .astronexus-mode-chip:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .astronexus-mode-chip--plan:hover:not(:disabled) {
    background: color-mix(
      in srgb,
      var(--dsw-alias-state-business-tertiary),
      var(--dsw-alias-state-business-primary) 6%
    );
  }
}

.astronexus-mode-chip:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.astronexus-mode-chip:disabled {
  opacity: 0.6;
  cursor: default;
}

.astronexus-mode-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.75;
}

.astronexus-mode-caret {
  font-size: 10px;
  line-height: 1;
  opacity: 0.65;
}

.astronexus-mode-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
`;

		function ModeChip({ sessionId, useProjection, useAccess, locked, setMode, exitPlan, t }) {
			const translate = typeof t === "function" ? t : fallbackTranslate;
			const stored = useProjection("astronexusMode");
			const plan = useProjection("plan");
			const canExecute = useAccess === undefined || useAccess("commands/execute") !== false;
			const [open, setOpen] = useState(false);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const rootRef = useRef(null);

			const storedMode = stored && (stored.mode === "chat" || stored.mode === "build") ? stored.mode : null;
			const planActive = plan !== undefined && plan !== null && (plan.active === true || plan.pending === true);
			const mode = planActive ? "plan" : (storedMode ?? "build");
			const available = storedMode !== null || planActive;

			useEffect(() => {
				setOpen(false);
				setError(null);
			}, [sessionId, locked]);

			useEffect(() => {
				if (!open) return undefined;
				const onPointerDown = (event) => {
					if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
				};
				const onKeyDown = (event) => {
					if (event.key === "Escape") setOpen(false);
				};
				document.addEventListener("mousedown", onPointerDown);
				document.addEventListener("keydown", onKeyDown);
				return () => {
					document.removeEventListener("mousedown", onPointerDown);
					document.removeEventListener("keydown", onKeyDown);
				};
			}, [open]);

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

			if (!available) {
				// If our host projection is unavailable while DSH plan mode is active,
				// keep a minimal exit affordance instead of hiding the native plan chip.
				if (!planActive) return null;
				const exit = async () => {
					if (busy) return;
					setBusy(true);
					setError(null);
					try {
						const failure = await exitPlan();
						if (failure) setError(failure);
					} catch (failure) {
						setError(failure instanceof Error ? failure.message : String(failure));
					} finally {
						setBusy(false);
					}
				};
				return jsx("span", {
					className: "astronexus-mode-wrap",
					children: [
						jsx("button", {
							key: "chip",
							type: "button",
							className: "astronexus-mode-chip astronexus-mode-chip--plan",
							"aria-label": translate("planModeOnAria"),
							disabled: locked === true || busy || !canExecute,
							onClick: () => { void exit(); },
							children: translate(MODE_LABEL_KEYS.plan),
						}),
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

			const items = MODE_ORDER.map((id) => ({
				id,
				label: translate(MODE_LABEL_KEYS[id]),
			}));
			return jsx("span", {
				ref: rootRef,
				className: "astronexus-mode-wrap",
				children: [
					jsx("button", {
						key: "chip",
						type: "button",
						className: "astronexus-mode-chip"
							+ (mode === "plan" ? " astronexus-mode-chip--plan" : "")
							+ (mode === "chat" ? " astronexus-mode-chip--chat" : ""),
						"aria-label": translate("modeMenuAria", { mode: translate(MODE_LABEL_KEYS[mode]) }),
						"aria-haspopup": "menu",
						"aria-expanded": open,
						disabled: locked === true || busy || !canExecute,
						title: translate(MODE_DESCRIPTION_KEYS[mode]),
						onClick: () => setOpen((value) => !value),
						children: [
							jsx("span", { key: "dot", className: "astronexus-mode-dot", "aria-hidden": true }),
							jsx("span", { key: "label", children: translate(MODE_LABEL_KEYS[mode]) }),
							jsx("span", { key: "caret", className: "astronexus-mode-caret", "aria-hidden": true, children: "▾" }),
						],
					}),
					open ? jsx("div", {
						key: "menu",
						className: "astronexus-mode-menu",
						role: "menu",
						children: items.map((item) => jsx("button", {
							key: item.id,
							type: "button",
							role: "menuitemradio",
							"aria-checked": mode === item.id,
							className: "astronexus-mode-menu-item" + (mode === item.id ? " astronexus-mode-menu-item--selected" : ""),
							onClick: () => {
								setOpen(false);
								void change(item.id);
							},
							children: [
								jsx("span", { key: "label", children: item.label }),
								mode === item.id
									? jsx("span", { key: "check", className: "astronexus-mode-check", "aria-hidden": true, children: "✓" })
									: null,
							],
						})),
					}) : null,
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
			ctx.slots.inject("conversation.input.plan", () => ctx.slots.register({
				name: "conversation.input.plan",
				priority: -1,
				locale: NS,
				inject: (sessionId) => ({
					setMode: async (mode) => {
						const result = await ctx.remote.commands.execute(sessionId, `/mode ${mode}`, []);
						if (!result.ok) return `${result.error.message} (${result.error.code})`;
						if (result.value === undefined) return translate("unknownModeCommand", { mode });
						return null;
					},
					exitPlan: async () => {
						const result = await ctx.remote.commands.execute(sessionId, "/plan off", []);
						if (!result.ok) return `${result.error.message} (${result.error.code})`;
						if (result.value === undefined) return translate("unknownPlanOffCommand");
						return null;
					},
				}),
			}, ModeChip));
		}

		exports.__modeTest = Object.freeze({
			MODE_ORDER,
			MODE_LABELS,
			dictionaries,
			modeLabel: (id) => MODE_LABELS[id] || id,
		});
		exports.apply = apply;
		exports.inject = ["slots", "remote", "remote.commands", "locale"];
		exports.name = "astronexus-identity";
		return module.exports;
	},
});
