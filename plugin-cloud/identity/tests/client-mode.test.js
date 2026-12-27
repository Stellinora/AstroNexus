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
			assert.ok(loaded, "identity client.js did not register with window.__ModuleLoader__");
			assert.equal(loaded.id, "@astronexus/dsh-plugin-identity");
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
				if (id === "@deepseek-ai/dsh-client-ui-primitives/client") return { Menu: () => null };
				throw new Error("unexpected require from client.js: " + id);
			});
			assert.ok(module.__modeTest, "identity client.js did not export __modeTest");
			assert.ok(Object.isFrozen(module.__modeTest), "mode test helper surface must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

test("identity client registers the unified mode chip in the plan seat", async () => {
	const module = await loadClientModule();
	assert.deepEqual(module.__modeTest.MODE_ORDER, ["plan", "chat", "build"]);
	assert.equal(module.__modeTest.modeLabel("plan"), "计划");
	assert.equal(module.__modeTest.modeLabel("chat"), "对话");
	assert.equal(module.__modeTest.modeLabel("build"), "构建");

	const previousDocument = globalThis.document;
	const created = [];
	const injected = [];
	const registrations = [];
	const effects = [];
	const calls = [];
	globalThis.document = {
		createElement() {
			const element = { dataset: {}, textContent: "", remove() {} };
			created.push(element);
			return element;
		},
		head: { appendChild() {} },
	};
	try {
		module.apply({
			effect(fn) {
				const dispose = fn();
				if (typeof dispose === "function") effects.push(dispose);
				return dispose;
			},
			remote: {
				commands: {
					async execute(sessionId, line, attachments) {
						calls.push({ sessionId, line, attachments });
						return { ok: true, value: "ok" };
					},
				},
			},
			slots: {
				inject(key, callback) {
					injected.push(key);
					return callback();
				},
				register(options, component) {
					registrations.push({ options, component });
					return () => {};
				},
			},
		});
		assert.deepEqual(injected, ["conversation.input.plan"]);
		const registration = registrations.find((entry) => entry.options.name === "conversation.input.plan");
		assert.ok(registration, "plan seat registration missing");
		assert.equal(registration.options.priority, -1);
		assert.equal(typeof registration.component, "function");
		const face = registration.options.inject("session-1");
		assert.equal(await face.setMode("chat"), null);
		assert.equal(await face.exitPlan(), null);
		assert.deepEqual(calls, [
			{ sessionId: "session-1", line: "/mode chat", attachments: [] },
			{ sessionId: "session-1", line: "/plan off", attachments: [] },
		]);
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-identity");
		assert.ok(style, "identity client should inject its style");
		assert.match(style.textContent, /\.astronexus-mode-chip/);
		assert.ok(effects.length > 0, "identity style should register its effect lifecycle");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});
