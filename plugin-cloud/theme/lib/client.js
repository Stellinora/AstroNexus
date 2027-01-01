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
			notificationTitle: dictionaries.zh.notificationTitle,
			mark: "/favicon.svg",
			markDark: "/favicon-dark.svg",
			favicon: "/favicon.svg",
			faviconDark: "/favicon-dark.svg",
			appleTouchIcon: "/favicon.svg",
			manifest: "/manifest.webmanifest",
		});
		let brandState = { ...BRAND_DEFAULTS };
		let brandNotificationTitleFromServer = false;
		let translateTheme = fallbackTranslate;
		let translateCommon = null;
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

		function loadBrand() {
			if (typeof fetch !== "function") return;
			fetch("/_astronexus/brand", { cache: "no-store", credentials: "same-origin" })
				.then((response) => (response.ok ? response.json() : null))
				.then((value) => {
					if (!value || typeof value !== "object" || Array.isArray(value)) return;
					const next = {};
					for (const key of Object.keys(BRAND_DEFAULTS)) {
						if (typeof value[key] === "string" && value[key].trim() !== "") {
							next[key] = value[key].trim();
						}
					}
					brandNotificationTitleFromServer = next.notificationTitle !== undefined;
					brandState = { ...brandState, ...next };
					if (!brandNotificationTitleFromServer) {
						brandState = { ...brandState, notificationTitle: localizedNotificationTitle() };
					}
					for (const listener of brandListeners) listener();
					applyBrandToDocument();
				})
				.catch(() => {});
		}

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
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-plugin-theme";
			tag.textContent = css + brandCss;
			document.head.appendChild(tag);
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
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
			loadBrand();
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
			brandIconType,
			dictionaries,
			previewBadgeLabels,
		});
		exports.apply = apply;
		exports.inject = ["slots", "locale"];
		exports.name = "astronexus-theme";
		return module.exports;
	},
});
