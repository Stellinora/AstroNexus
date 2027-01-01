import assert from "node:assert/strict";
import test from "node:test";

let modulePromise;

function loadClientModule() {
	if (!modulePromise) {
		modulePromise = (async () => {
			let loaded = null;
			const previousWindow = globalThis.window;
			globalThis.window = {
				__ModuleLoader__: {
					load(definition) {
						loaded = definition;
					},
				},
			};
			try {
				await import(new URL("../lib/client.js", import.meta.url).href);
			} finally {
				if (previousWindow === undefined) delete globalThis.window;
				else globalThis.window = previousWindow;
			}
			assert.ok(loaded, "theme client.js did not register with window.__ModuleLoader__");
			assert.equal(loaded.id, "@astronexus/dsh-plugin-theme");
			const module = loaded.factory((id) => {
				if (id === "react/jsx-runtime") {
					const jsx = (type, props, key) => ({
						type,
						key: key === undefined ? (props && props.key) : key,
						props: props || {},
					});
					return { jsx, jsxs: jsx };
				}
				if (id === "react") return {};
				throw new Error("unexpected require from client.js: " + id);
			});
			assert.ok(module.__brandTest, "theme client.js did not export __brandTest");
			assert.ok(Object.isFrozen(module.__brandTest), "brand test helper surface must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

function createTestStyle() {
	const values = new Map();
	return {
		values,
		setProperty(name, value) {
			values.set(name, value);
		},
		getPropertyValue(name) {
			return values.get(name) || "";
		},
		removeProperty(name) {
			values.delete(name);
		},
	};
}

function createTestDocument() {
	const created = [];
	const style = createTestStyle();
	const head = {
		appendChild() {},
		querySelectorAll() {
			return [];
		},
		querySelector() {
			return null;
		},
	};
	const document = {
		title: "",
		documentElement: { style },
		head,
		body: {},
		createElement() {
			const element = {
				dataset: {},
				textContent: "",
				removed: false,
				remove() {
					this.removed = true;
				},
				removeAttribute() {},
			};
			created.push(element);
			return element;
		},
		querySelector() {
			return null;
		},
	};
	return { document, created, style };
}

function createBrandContext({ theme, themeViaGet = false } = {}) {
	const state = { effects: [], injected: [], registrations: [] };
	const ctx = {
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === "function") state.effects.push(dispose);
			return dispose;
		},
		locale: {
			register() {
				return () => {};
			},
			bind() {
				return (key) => key;
			},
			subscribe() {
				return () => {};
			},
		},
		slots: {
			inject(key, callback) {
				state.injected.push(key);
				if (
					key === "sidebar.brand.mark" ||
					key === "sidebar.brand.name" ||
					key === "conversation.hero.brand.mark"
				) {
					return callback();
				}
				return undefined;
			},
			register(options, component) {
				state.registrations.push({ options, component });
				return () => {};
			},
		},
	};
	if (theme) {
		if (themeViaGet) {
			Object.defineProperty(ctx, "theme", {
				get() {
					throw new Error("theme requires inject");
				},
			});
			ctx.get = (name) => (name === "theme" ? theme : undefined);
		} else {
			ctx.theme = theme;
		}
	}
	return { ctx, state };
}

function installFetch(config) {
	const previous = globalThis.fetch;
	globalThis.fetch = async () => ({
		ok: true,
		json: async () => config,
	});
	return () => {
		if (previous === undefined) delete globalThis.fetch;
		else globalThis.fetch = previous;
	};
}

async function flushBrand() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

test("theme client exposes brand helpers and registers the sidebar brand slot", async () => {
	const module = await loadClientModule();
	const { BRAND_DEFAULTS, brandIconType, dictionaries, previewBadgeLabels } = module.__brandTest;
	assert.equal(BRAND_DEFAULTS.name, "AstroNexus");
	assert.equal(BRAND_DEFAULTS.loginTitle, "AstroNexus");
	assert.equal(BRAND_DEFAULTS.heroMark, "");
	assert.equal(brandIconType("/favicon.svg"), "image/svg+xml");
	assert.equal(brandIconType("/manifest.webmanifest"), undefined);
	assert.ok(module.inject.includes("locale"), "theme client must inject the locale service");
	assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort());
	assert.equal(dictionaries.zh.notificationTitle, "AstroNexus 审批");
	assert.equal(dictionaries.en.notificationTitle, "AstroNexus approval");
	assert.equal(dictionaries.zh.previewBadge, "预览版");
	assert.equal(dictionaries.en.previewBadge, "Preview");
	const enBadgeLabels = previewBadgeLabels((key) => dictionaries.en[key] ?? key);
	assert.ok(enBadgeLabels.includes("Preview"));
	assert.ok(enBadgeLabels.includes("预览版"));
	const commonBadgeLabels = previewBadgeLabels(
		(key) => dictionaries.zh[key] ?? key,
		(key) => (key === "hero.preview" ? "Vorschau" : key),
	);
	assert.ok(commonBadgeLabels.includes("Vorschau"));

	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const created = [];
	const injected = [];
	const localeRegistrations = [];
	const effects = [];
	globalThis.document = {
		title: "",
		createElement() {
			const element = { dataset: {}, textContent: "", remove() {} };
			created.push(element);
			return element;
		},
		head: { appendChild() {} },
		querySelector() {
			return null;
		},
	};
	globalThis.MutationObserver = undefined;
	try {
		module.apply({
			effect(fn) {
				const dispose = fn();
				if (typeof dispose === "function") effects.push(dispose);
				return dispose;
			},
			locale: {
				register(namespace, registered) {
					localeRegistrations.push({ namespace, dictionaries: registered });
					return () => {};
				},
				bind(namespace) {
					return (key) => (
						namespace === "common"
							? (key === "hero.preview" ? "Preview" : key)
							: (dictionaries.en[key] ?? key)
					);
				},
				subscribe() {
					return () => {};
				},
			},
			slots: {
				inject(key, callback) {
					injected.push(key);
					if (key === "sidebar.brand.mark" || key === "sidebar.brand.name") return callback();
					return undefined;
				},
				register() {
					return () => {};
				},
			},
		});
		assert.deepEqual(injected, ["sidebar.brand.mark", "sidebar.brand.name"]);
		assert.equal(localeRegistrations.length, 1);
		assert.equal(localeRegistrations[0].namespace, "astronexusTheme");
		assert.equal(localeRegistrations[0].dictionaries.zh.previewBadge, "预览版");
		assert.equal(localeRegistrations[0].dictionaries.en.previewBadge, "Preview");
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-theme");
		assert.ok(style, "theme client should inject its own style");
		assert.match(style.textContent, /\.astronexus-brand-mark/);
		assert.doesNotMatch(
			style.textContent,
			/\.astronexus-brand-mark img\s*\{[^}]*\bdisplay\s*:\s*block/,
			"the generic img rule must not override the dark-mark visibility rule",
		);
		assert.match(
			style.textContent,
			/\.astronexus-brand-mark \.astronexus-brand-mark__dark\s*\{[^}]*display:\s*none/,
		);
		assert.match(
			style.textContent,
			/body\[data-ds-dark-theme\] \.astronexus-brand-mark \.astronexus-brand-mark__light\s*\{[^}]*display:\s*none/,
		);
		assert.match(
			style.textContent,
			/button\[aria-haspopup="menu"\] svg\[data-icon\^="dsw-icon-chevron-down-outline"\]/,
		);
		assert.ok(effects.length > 0, "theme style should register its effect lifecycle");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("theme client hides preview badges using the active locale and shared preview label", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const badges = [
		{ children: [], textContent: "Vorschau", style: {} },
		{ children: [], textContent: "预览版", style: {} },
		{ children: [], textContent: "Preview", style: {} },
		{ children: [], textContent: "Not a badge", style: {} },
	];
	const hero = {
		querySelectorAll() {
			return badges;
		},
	};
	globalThis.document = {
		title: "",
		createElement() {
			return { dataset: {}, textContent: "", remove() {} };
		},
		head: { appendChild() {} },
		querySelector(selector) {
			return selector === '[class*="hero"]' ? hero : null;
		},
	};
	globalThis.MutationObserver = class {
		observe() {}
		disconnect() {}
	};
	try {
		module.apply({
			effect(fn) {
				return fn();
			},
			locale: {
				register() {
					return () => {};
				},
				bind(namespace) {
					return (key) => (
						namespace === "common"
							? (key === "hero.preview" ? "Vorschau" : key)
							: (module.__brandTest.dictionaries.en[key] ?? key)
					);
				},
				subscribe() {
					return () => {};
				},
			},
			slots: {
				inject(_key, callback) {
					return callback();
				},
				register() {
					return () => {};
				},
			},
		});
		assert.equal(badges[0].style.display, "none");
		assert.equal(badges[1].style.display, "none");
		assert.equal(badges[2].style.display, "none");
		assert.equal(badges[3].style.display, undefined);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("theme client applies brand tokens through the theme service and fonts as defaults", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const { document, created } = createTestDocument();
	const themeCalls = [];
	const theme = {
		overrideTokens(source, tokens) {
			themeCalls.push({ source, tokens });
			return () => {};
		},
	};
	const { ctx, state } = createBrandContext({ theme, themeViaGet: true });
	const restoreFetch = installFetch({
		name: "Acme",
		title: "Acme Console",
		notificationTitle: "Acme 审批",
		heroMark: "/_astronexus/brand/asset/hero.svg",
		tokens: {
			light: {
				"--dsw-alias-brand-primary": "#111111",
				"--dsw-alias-link": "#222222",
			},
			dark: {
				"--dsw-alias-brand-primary": "#333333",
				"--dsw-alias-link": "#444444",
			},
		},
		fonts: {
			text: "Brand Sans, sans-serif",
			code: "Brand Code, monospace",
			terminal: "Brand Mono, monospace",
		},
	});
	globalThis.document = document;
	globalThis.MutationObserver = undefined;
	try {
		module.apply(ctx);
		await flushBrand();
		assert.equal(themeCalls.length, 1);
		assert.equal(themeCalls[0].source, "astronexus-brand");
		assert.deepEqual(themeCalls[0].tokens, {
			"--dsw-alias-brand-primary": { light: "#111111", dark: "#333333" },
			"--dsw-alias-link": { light: "#222222", dark: "#444444" },
		});
		assert.equal(
			document.documentElement.style.getPropertyValue("--dsh-font-family-text-default"),
			"Brand Sans, sans-serif",
		);
		assert.equal(
			document.documentElement.style.getPropertyValue("--dsh-font-family-code-default"),
			"Brand Code, monospace",
		);
		assert.equal(
			document.documentElement.style.getPropertyValue("--astronexus-font-family-terminal"),
			"Brand Mono, monospace",
		);
		assert.equal(
			document.documentElement.style.getPropertyValue("--dsh-font-family-text"),
			"",
			"the user's font variable must stay untouched",
		);
		assert.equal(document.title, "Acme Console");
		assert.ok(state.injected.includes("conversation.hero.brand.mark"));
		assert.ok(
			state.registrations.some(({ options }) => options.name === "conversation.hero.brand.mark"),
		);
		assert.equal(created.filter((element) => element.dataset.astronexusBrandTokens).length, 0);
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-theme");
		assert.ok(style);
		assert.doesNotMatch(style.textContent, /!important/);
		assert.doesNotMatch(style.textContent, /--dsw-alias-brand-primary/);
	} finally {
		for (const dispose of state.effects.reverse()) dispose();
		restoreFetch();
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("theme client falls back to CSS variables when the theme service is unavailable", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const { document, created } = createTestDocument();
	const { ctx, state } = createBrandContext();
	const restoreFetch = installFetch({
		name: "Acme",
		title: "Acme Console",
		tokens: {
			light: { "--dsw-alias-brand-primary": "#111111" },
			dark: { "--dsw-alias-brand-primary": "#333333" },
		},
	});
	globalThis.document = document;
	globalThis.MutationObserver = undefined;
	try {
		module.apply(ctx);
		await flushBrand();
		const tokenStyle = created.find((element) => element.dataset.astronexusBrandTokens);
		assert.ok(tokenStyle, "the CSS fallback should be injected");
		assert.ok(tokenStyle.textContent.includes("body {\n  --dsw-alias-brand-primary: #111111;"));
		assert.ok(
			tokenStyle.textContent.includes(
				"body[data-ds-dark-theme] {\n  --dsw-alias-brand-primary: #333333;",
			),
		);
		assert.doesNotMatch(tokenStyle.textContent, /!important/);
		assert.ok(
			!state.injected.includes("conversation.hero.brand.mark"),
			"the hero slot must stay unoccupied without heroMark",
		);
	} finally {
		for (const dispose of state.effects.reverse()) dispose();
		restoreFetch();
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("theme client keeps single-palette tokens in the CSS fallback", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const { document, created } = createTestDocument();
	const themeCalls = [];
	const theme = {
		overrideTokens(source, tokens) {
			themeCalls.push({ source, tokens });
			return () => {};
		},
	};
	const { ctx, state } = createBrandContext({ theme });
	const restoreFetch = installFetch({
		name: "Acme",
		title: "Acme Console",
		tokens: {
			light: { "--dsw-alias-link": "#111111" },
		},
	});
	globalThis.document = document;
	globalThis.MutationObserver = undefined;
	try {
		module.apply(ctx);
		await flushBrand();
		assert.equal(themeCalls.length, 0);
		const tokenStyle = created.find((element) => element.dataset.astronexusBrandTokens);
		assert.ok(tokenStyle);
		assert.ok(tokenStyle.textContent.includes("body {\n  --dsw-alias-link: #111111;"));
		assert.ok(!tokenStyle.textContent.includes("body[data-ds-dark-theme]"));
	} finally {
		for (const dispose of state.effects.reverse()) dispose();
		restoreFetch();
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("theme client sanitizes malformed brand tokens and fonts", async () => {
	const module = await loadClientModule();
	const { sanitizeTokens, sanitizeFonts, splitBrandTokens, buildBrandTokenCss } = module.__brandTest;
	const tokens = sanitizeTokens({
		light: {
			"--dsw-alias-brand-primary": "#ffffff",
			"--not-a-token": "#000000",
			"--dsw-alias-link": "red; }",
			"--dsw-alias-bg-base": 5,
		},
		dark: { "--dsw-alias-bg-base": "#111111" },
	});
	assert.deepEqual(tokens, {
		light: { "--dsw-alias-brand-primary": "#ffffff" },
		dark: { "--dsw-alias-bg-base": "#111111" },
	});
	assert.deepEqual(
		sanitizeFonts({
			text: "Brand Sans; }",
			code: "Brand Code",
			terminal: 5,
			other: "Ignored",
		}),
		{ code: "Brand Code" },
	);
	const split = splitBrandTokens({
		light: { "--dsw-alias-brand-primary": "#ffffff" },
		dark: {},
	});
	assert.deepEqual(split, {
		pairs: {},
		single: { light: { "--dsw-alias-brand-primary": "#ffffff" }, dark: {} },
	});
	assert.equal(
		buildBrandTokenCss(split.single),
		"body {\n  --dsw-alias-brand-primary: #ffffff;\n}",
	);
});
