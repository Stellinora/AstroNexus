window.__ModuleLoader__.load({
	id: "@astronexus/dsh-plugin-theme",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const { jsx } = require("react/jsx-runtime");
		const { useCallback, useEffect, useRef, useState } = require("react");

		const NS = "astronexusTheme";
		const dictionaries = Object.freeze({
			zh: Object.freeze({
				notificationTitle: "AstroNexus 审批",
				previewBadge: "预览版",
			}),
			en: Object.freeze({
				notificationTitle: "AstroNexus approval",
				previewBadge: "Preview",
			}),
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

		const BRAND_DEFAULTS = Object.freeze({
			name: "AstroNexus",
			title: "AstroNexus",
			loginTitle: "AstroNexus",
			notificationTitle: dictionaries.zh.notificationTitle,
			mark: "/favicon.svg",
			markDark: "/favicon-dark.svg",
			favicon: "/favicon.svg",
			faviconDark: "/favicon-dark.svg",
			appleTouchIcon: "/favicon.svg",
			manifest: "/manifest.webmanifest",
			heroMark: "",
		});
		const BRAND_TOKEN_KEY = /^--(?:dsw|dsh)-[A-Za-z0-9_-]+$/;
		const BRAND_TOKEN_MODES = ["light", "dark"];
		const BRAND_FONT_ROLES = ["text", "code", "terminal"];
		const BRAND_FONT_VARIABLES = Object.freeze({
			text: "--dsh-font-family-text-default",
			code: "--dsh-font-family-code-default",
			terminal: "--astronexus-font-family-terminal",
		});
		function emptyTokens() {
			return { light: {}, dark: {} };
		}
		function defaultBrandState() {
			return { ...BRAND_DEFAULTS, tokens: emptyTokens(), fonts: {} };
		}
		function validCssValue(value) {
			return typeof value === "string" && value.trim() !== "" && !/[;{}\r\n]/.test(value);
		}
		function sanitizeTokens(value) {
			const tokens = emptyTokens();
			if (typeof value !== "object" || value === null || Array.isArray(value)) return tokens;
			for (const mode of BRAND_TOKEN_MODES) {
				const source = value[mode];
				if (typeof source !== "object" || source === null || Array.isArray(source)) continue;
				for (const [key, raw] of Object.entries(source)) {
					if (!BRAND_TOKEN_KEY.test(key) || !validCssValue(raw)) continue;
					tokens[mode][key] = raw.trim();
				}
			}
			return tokens;
		}
		function sanitizeFonts(value) {
			const fonts = {};
			if (typeof value !== "object" || value === null || Array.isArray(value)) return fonts;
			for (const role of BRAND_FONT_ROLES) {
				const raw = value[role];
				if (!validCssValue(raw)) continue;
				fonts[role] = raw.trim();
			}
			return fonts;
		}
		function resolveThemeService(ctx) {
			if (!ctx) return undefined;
			try {
				const direct = ctx.theme;
				if (direct && typeof direct.overrideTokens === "function") return direct;
			} catch {}
			try {
				if (typeof ctx.get === "function") {
					const service = ctx.get("theme");
					if (service && typeof service.overrideTokens === "function") return service;
				}
			} catch {}
			return undefined;
		}
		function splitBrandTokens(tokens) {
			const light = tokens && tokens.light ? tokens.light : {};
			const dark = tokens && tokens.dark ? tokens.dark : {};
			const pairs = {};
			const single = emptyTokens();
			for (const key of new Set([...Object.keys(light), ...Object.keys(dark)])) {
				const hasLight = Object.prototype.hasOwnProperty.call(light, key);
				const hasDark = Object.prototype.hasOwnProperty.call(dark, key);
				if (hasLight && hasDark) pairs[key] = { light: light[key], dark: dark[key] };
				else if (hasLight) single.light[key] = light[key];
				else single.dark[key] = dark[key];
			}
			return { pairs, single };
		}
		function tokenDeclarations(tokens) {
			const lines = [];
			for (const [key, value] of Object.entries(tokens)) lines.push(`  ${key}: ${value};`);
			return lines.join("\n");
		}
		function buildBrandTokenCss(tokens) {
			const light = tokens && tokens.light ? tokens.light : {};
			const dark = tokens && tokens.dark ? tokens.dark : {};
			const blocks = [];
			if (Object.keys(light).length > 0) {
				blocks.push(`body {\n${tokenDeclarations(light)}\n}`);
			}
			if (Object.keys(dark).length > 0) {
				blocks.push(`body[data-ds-dark-theme] {\n${tokenDeclarations(dark)}\n}`);
			}
			return blocks.join("\n");
		}
		let brandState = defaultBrandState();
		let brandNotificationTitleFromServer = false;
		let translateTheme = fallbackTranslate;
		let translateCommon = null;
		let brandApplyRevision = 0;
		let activeBrandActivation = null;
		const brandListeners = new Set();

		function localizedNotificationTitle() {
			const value = translateTheme("notificationTitle");
			return typeof value === "string" && value.trim() !== "" && value !== "notificationTitle"
				? value.trim()
				: BRAND_DEFAULTS.notificationTitle;
		}

		function applyLocalizedNotificationTitle() {
			if (brandNotificationTitleFromServer) return;
			const next = localizedNotificationTitle();
			if (brandState.notificationTitle === next) return;
			brandState = { ...brandState, notificationTitle: next };
			for (const listener of brandListeners) listener();
		}

		function previewBadgeLabels(t, commonT) {
			const labels = new Set();
			const add = (value, key) => {
				if (typeof value !== "string") return;
				const text = value.trim();
				if (text === "" || text === key) return;
				labels.add(text);
			};
			if (typeof t === "function") add(t("previewBadge"), "previewBadge");
			if (typeof commonT === "function") add(commonT("hero.preview"), "hero.preview");
			add(dictionaries.zh.previewBadge, "previewBadge");
			add(dictionaries.en.previewBadge, "previewBadge");
			return [...labels];
		}

		function useBrand() {
			const [, setRevision] = useState(0);
			useEffect(() => {
				const listener = () => setRevision((value) => value + 1);
				brandListeners.add(listener);
				return () => {
					brandListeners.delete(listener);
				};
			}, []);
			return brandState;
		}

		function brandIconType(href) {
			const value = String(href || "");
			if (value.startsWith("data:image/svg+xml")) return "image/svg+xml";
			const match = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(value);
			if (!match) return undefined;
			switch (match[1].toLowerCase()) {
				case "svg":
					return "image/svg+xml";
				case "png":
					return "image/png";
				case "ico":
					return "image/x-icon";
				case "webp":
					return "image/webp";
				case "jpg":
				case "jpeg":
					return "image/jpeg";
				case "gif":
					return "image/gif";
				default:
					return undefined;
			}
		}

		function upsertBrandLink(rel, href, options = {}) {
			if (!href) return;
			const media = options.media;
			const selector = media
				? `link[rel="${rel}"][data-astronexus-brand][media="${media}"]`
				: `link[rel="${rel}"][data-astronexus-brand]:not([media])`;
			let link = document.head.querySelector(selector);
			if (!link && !media && (rel === "manifest" || rel === "apple-touch-icon")) {
				link = document.head.querySelector(`link[rel="${rel}"]`);
			}
			if (!link) {
				link = document.createElement("link");
				link.rel = rel;
				if (media) link.media = media;
				document.head.appendChild(link);
			}
			link.dataset.astronexusBrand = "1";
			link.href = href;
			const type = brandIconType(href);
			if (type) link.type = type;
			else link.removeAttribute("type");
		}

		function applyBrandToDocument() {
			const title = brandState.title || brandState.name || BRAND_DEFAULTS.title;
			if (document.title !== title) document.title = title;
			for (const link of [...document.head.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]')]) {
				if (!link.hasAttribute("data-astronexus-brand")) link.remove();
			}
			upsertBrandLink("icon", brandState.favicon || brandState.mark);
			upsertBrandLink(
				"icon",
				brandState.faviconDark || brandState.favicon || brandState.mark,
				{ media: "(prefers-color-scheme: dark)" },
			);
			upsertBrandLink(
				"apple-touch-icon",
				brandState.appleTouchIcon || brandState.favicon || brandState.mark,
			);
			upsertBrandLink("manifest", brandState.manifest);
		}

		function applyBrandFonts(activation) {
			const root = typeof document !== "undefined" && document.documentElement;
			const style = root && root.style;
			if (!style || typeof style.setProperty !== "function") return;
			const fonts = brandState.fonts || {};
			for (const role of BRAND_FONT_ROLES) {
				const variable = BRAND_FONT_VARIABLES[role];
				const value = typeof fonts[role] === "string" ? fonts[role].trim() : "";
				if (!activation.fontPrevious.has(variable)) {
					const previous = typeof style.getPropertyValue === "function"
						? style.getPropertyValue(variable)
						: "";
					activation.fontPrevious.set(variable, previous);
				}
				if (value !== "") style.setProperty(variable, value);
				else if (typeof style.removeProperty === "function") style.removeProperty(variable);
			}
		}

		function restoreBrandFonts(activation) {
			const root = typeof document !== "undefined" && document.documentElement;
			const style = root && root.style;
			if (!style) return;
			for (const [variable, previous] of activation.fontPrevious) {
				if (typeof previous === "string" && previous !== "" && typeof style.setProperty === "function") {
					style.setProperty(variable, previous);
				} else if (typeof style.removeProperty === "function") {
					style.removeProperty(variable);
				}
			}
			activation.fontPrevious.clear();
		}

		function applyBrandTokens(ctx, activation) {
			if (activation.tokenDisposer) {
				activation.tokenDisposer();
				activation.tokenDisposer = null;
			}
			if (activation.tokenStyle) {
				activation.tokenStyle.remove();
				activation.tokenStyle = null;
			}
			const tokens = brandState.tokens || emptyTokens();
			const { pairs, single } = splitBrandTokens(tokens);
			const theme = resolveThemeService(ctx);
			let usedTheme = false;
			if (theme && Object.keys(pairs).length > 0) {
				try {
					const dispose = theme.overrideTokens("astronexus-brand", pairs);
					activation.tokenDisposer = typeof dispose === "function" ? dispose : null;
					usedTheme = true;
				} catch {
					usedTheme = false;
				}
			}
			const cssTokens = usedTheme ? single : tokens;
			const css = buildBrandTokenCss(cssTokens);
			if (css !== "") {
				const tag = document.createElement("style");
				tag.dataset.astronexusBrandTokens = "1";
				tag.textContent = css;
				document.head.appendChild(tag);
				activation.tokenStyle = tag;
			}
		}

		function createBrandActivation(ctx) {
			return {
				revision: ++brandApplyRevision,
				ctx,
				disposed: false,
				tokenDisposer: null,
				tokenStyle: null,
				heroSlotDisposer: null,
				fontPrevious: new Map(),
			};
		}

		function disposeBrandActivation(activation) {
			if (!activation || activation.disposed) return;
			activation.disposed = true;
			if (activation.tokenDisposer) {
				activation.tokenDisposer();
				activation.tokenDisposer = null;
			}
			if (activation.tokenStyle) {
				activation.tokenStyle.remove();
				activation.tokenStyle = null;
			}
			if (activation.heroSlotDisposer) {
				activation.heroSlotDisposer();
				activation.heroSlotDisposer = null;
			}
			restoreBrandFonts(activation);
			if (activeBrandActivation === activation) activeBrandActivation = null;
		}

		function loadBrand(activation) {
			if (typeof fetch !== "function") return;
			fetch("/_astronexus/brand", { cache: "no-store", credentials: "same-origin" })
				.then((response) => (response.ok ? response.json() : null))
				.then((value) => {
					if (!value || typeof value !== "object" || Array.isArray(value)) return;
					if (!activation || activation.disposed || activation.revision !== brandApplyRevision) return;
					const next = {};
					for (const key of Object.keys(BRAND_DEFAULTS)) {
						if (typeof value[key] === "string" && value[key].trim() !== "") {
							next[key] = value[key].trim();
						}
					}
					next.tokens = sanitizeTokens(value.tokens);
					next.fonts = sanitizeFonts(value.fonts);
					brandNotificationTitleFromServer = next.notificationTitle !== undefined;
					brandState = { ...brandState, ...next };
					if (!brandNotificationTitleFromServer) {
						brandState = { ...brandState, notificationTitle: localizedNotificationTitle() };
					}
					for (const listener of brandListeners) listener();
					applyBrandToDocument();
					applyBrandFonts(activation);
					applyBrandTokens(activation.ctx, activation);
					ensureHeroMarkSlot(activation.ctx, activation);
				})
				.catch(() => {});
		}

		const brandCss = `
.astronexus-brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.astronexus-brand-mark img {
  object-fit: contain;
}

.astronexus-brand-mark .astronexus-brand-mark__light {
  display: block;
}

.astronexus-brand-mark .astronexus-brand-mark__dark {
  display: none;
}

body[data-ds-dark-theme] .astronexus-brand-mark .astronexus-brand-mark__light {
  display: none;
}

body[data-ds-dark-theme] .astronexus-brand-mark .astronexus-brand-mark__dark {
  display: block;
}

.astronexus-brand-hero {
  display: block;
  object-fit: contain;
}

/* AstroNexus menus and DSH dropdown triggers do not need a trailing caret. */
button[aria-haspopup="menu"] svg[data-icon^="dsw-icon-chevron-down-outline"] {
  display: none;
}
`;

		function BrandMark({ size = 24 } = {}) {
			const brand = useBrand();
			const light = brand.mark || BRAND_DEFAULTS.mark;
			const dark = brand.markDark || light;
			return jsx("span", {
				className: "astronexus-brand-mark",
				"aria-hidden": true,
				style: { width: size, height: size },
				children: [
					jsx("img", {
						key: "light",
						className: "astronexus-brand-mark__light",
						src: light,
						width: size,
						height: size,
						alt: "",
						draggable: false,
					}),
					jsx("img", {
						key: "dark",
						className: "astronexus-brand-mark__dark",
						src: dark,
						width: size,
						height: size,
						alt: "",
						draggable: false,
					}),
				],
			});
		}

		function BrandName() {
			const brand = useBrand();
			return jsx("span", {
				style: { fontWeight: 600, letterSpacing: "0.01em", whiteSpace: "nowrap" },
				children: brand.name || BRAND_DEFAULTS.name,
			});
		}

		function HeroBrandMark({ size = 34 } = {}) {
			const brand = useBrand();
			const src = brand.heroMark;
			if (!src) return null;
			return jsx("img", {
				className: "astronexus-brand-hero",
				src,
				width: size,
				height: size,
				alt: "",
				draggable: false,
				style: { display: "block", objectFit: "contain" },
			});
		}

		function ensureHeroMarkSlot(ctx, activation) {
			if (activation.heroSlotDisposer || !brandState.heroMark) return;
			if (
				!ctx ||
				!ctx.slots ||
				typeof ctx.slots.inject !== "function" ||
				typeof ctx.slots.register !== "function"
			) {
				return;
			}
			try {
				const dispose = ctx.slots.inject("conversation.hero.brand.mark", () =>
					ctx.slots.register({ name: "conversation.hero.brand.mark" }, HeroBrandMark)
				);
				if (typeof dispose === "function") activation.heroSlotDisposer = dispose;
			} catch {
				// The slot is optional; a host without it keeps its built-in hero.
			}
		}

		function applyTitle() {
			const title = brandState.title || brandState.name || BRAND_DEFAULTS.title;
			if (document.title !== title) document.title = title;
		}

		function hidePreviewBadge() {
			const hero = document.querySelector('[class*="hero"]');
			if (!hero) return;
			const labels = previewBadgeLabels(translateTheme, translateCommon);
			for (const el of hero.querySelectorAll("span,div")) {
				if (el.children.length === 0 && labels.includes(el.textContent)) {
					el.style.display = "none";
				}
			}
		}
		function apply(ctx) {
			if (activeBrandActivation) disposeBrandActivation(activeBrandActivation);
			const activation = createBrandActivation(ctx);
			activeBrandActivation = activation;
			brandState = defaultBrandState();
			brandNotificationTitleFromServer = false;
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-plugin-theme";
			tag.textContent = brandCss;
			document.head.appendChild(tag);
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
				ctx.effect(() => () => disposeBrandActivation(activation), "astronexus-theme: brand");
			}
			if (ctx && ctx.locale && typeof ctx.locale.register === "function") {
				const register = () => ctx.locale.register(NS, dictionaries);
				if (typeof ctx.effect === "function") {
					ctx.effect(register, "astronexus-theme: dictionaries");
				} else {
					register();
				}
			}
			if (ctx && ctx.locale && typeof ctx.locale.bind === "function") {
				translateTheme = ctx.locale.bind(NS);
				translateCommon = ctx.locale.bind("common");
			}
			applyLocalizedNotificationTitle();
			if (ctx && ctx.locale && typeof ctx.locale.subscribe === "function" && typeof ctx.effect === "function") {
				ctx.effect(
					() => ctx.locale.subscribe(() => {
						applyLocalizedNotificationTitle();
						hidePreviewBadge();
					}),
					"astronexus-theme: locale",
				);
			}
			loadBrand(activation);
			if (ctx && ctx.slots) {
				ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.inject("sidebar.brand.name", function* () {
					yield ctx.slots.register({ name: "sidebar.brand.mark" }, BrandMark);
					yield ctx.slots.register({ name: "sidebar.brand.name" }, BrandName);
				}));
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

		exports.__brandTest = Object.freeze({
			BRAND_DEFAULTS,
			BRAND_FONT_VARIABLES,
			brandIconType,
			buildBrandTokenCss,
			dictionaries,
			previewBadgeLabels,
			sanitizeFonts,
			sanitizeTokens,
			splitBrandTokens,
		});
		exports.apply = apply;
		// `theme` is read through ctx.theme / ctx.get("theme") rather than
		// declared here, so the brand plugin still loads (with its CSS token
		// fallback) when the theme service is unavailable.
		exports.inject = ["slots", "locale"];
		exports.name = "astronexus-theme";
		return module.exports;
	},
});
