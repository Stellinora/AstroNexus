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
	const { BRAND_DEFAULTS, brandIconType } = module.__brandTest;
	assert.equal(BRAND_DEFAULTS.name, "AstroNexus");
	assert.equal(brandIconType("/favicon.svg"), "image/svg+xml");
	assert.equal(brandIconType("/manifest.webmanifest"), undefined);

	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const created = [];
	const injected = [];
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
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-theme");
		assert.ok(style, "theme client should inject its own style");
		assert.match(style.textContent, /\.astronexus-brand-mark/);
		assert.ok(effects.length > 0, "theme style should register its effect lifecycle");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});
