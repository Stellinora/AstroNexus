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

test("theme client exposes brand helpers and registers the sidebar brand slot", async () => {
	const module = await loadClientModule();
	const { BRAND_DEFAULTS, brandIconType, dictionaries, previewBadgeLabels } = module.__brandTest;
	assert.equal(BRAND_DEFAULTS.name, "AstroNexus");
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
