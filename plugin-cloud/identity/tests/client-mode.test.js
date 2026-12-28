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
				if (id === "react") {
					return {
						useEffect() {},
						useRef(initial) {
							return { current: initial };
						},
						useState(initial) {
							return [typeof initial === "function" ? initial() : initial, () => {}];
						},
					};
				}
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
	const { zh, en } = module.__modeTest.dictionaries;
	assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
	assert.equal(zh.modePlan, "计划");
	assert.equal(zh.modeChat, "对话");
	assert.equal(zh.modeBuild, "构建");
	assert.equal(en.modePlan, "Plan");
	assert.equal(en.modeChat, "Chat");
	assert.equal(en.modeBuild, "Build");
	assert.match(zh.modeMenuAria, /\{mode\}/);
	assert.match(en.modeMenuAria, /\{mode\}/);
	assert.ok(module.inject.includes("locale"), "identity client must inject the locale service");

	const previousDocument = globalThis.document;
	const created = [];
	const injected = [];
	const registrations = [];
	const localeRegistrations = [];
	const effects = [];
	const calls = [];
	const t = (key, params) => {
		const template = Object.prototype.hasOwnProperty.call(en, key) ? en[key] : key;
		if (!params) return template;
		return template.replace(/\{(\w+)\}/g, (match, name) => (
			name in params ? String(params[name]) : match
		));
	};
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
			locale: {
				register(namespace, dictionaries) {
					localeRegistrations.push({ namespace, dictionaries });
					return () => {};
				},
				bind() {
					return t;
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
		assert.equal(localeRegistrations.length, 1);
		assert.equal(localeRegistrations[0].namespace, "astronexusIdentity");
		assert.equal(localeRegistrations[0].dictionaries.zh.modePlan, "计划");
		assert.equal(localeRegistrations[0].dictionaries.en.modePlan, "Plan");
		const registration = registrations.find((entry) => entry.options.name === "conversation.input.plan");
		assert.ok(registration, "plan seat registration missing");
		assert.equal(registration.options.priority, -1);
		assert.equal(registration.options.locale, "astronexusIdentity");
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

		const chatChip = registration.component({
			sessionId: "session-1",
			useProjection(key) {
				return key === "astronexusMode" ? { mode: "chat" } : undefined;
			},
			useAccess() {
				return true;
			},
			locked: false,
			setMode: async () => null,
			exitPlan: async () => null,
			t,
		});
		const chatButton = chatChip.props.children[0];
		assert.equal(chatButton.props["aria-label"], "Session mode: Chat");
		assert.equal(chatButton.props.title, "Chat: read-only Q&A");
		assert.equal(chatButton.props.children[1].props.children, "Chat");

		const planChip = registration.component({
			sessionId: "session-1",
			useProjection(key) {
				return key === "plan" ? { active: true } : undefined;
			},
			useAccess() {
				return true;
			},
			locked: false,
			setMode: async () => null,
			exitPlan: async () => null,
			t,
		});
		const planButton = planChip.props.children[0];
		assert.equal(planButton.props["aria-label"], "Session mode: Plan");
		assert.equal(planButton.props.title, "Plan: read-only exploration and design");
		assert.equal(planButton.props.children[1].props.children, "Plan");

		const fallbackChip = registration.component({
			sessionId: "session-1",
			useProjection(key) {
				return key === "astronexusMode" ? { mode: "chat" } : undefined;
			},
			useAccess() {
				return true;
			},
			locked: false,
			setMode: async () => null,
			exitPlan: async () => null,
		});
		assert.equal(fallbackChip.props.children[0].props["aria-label"], "会话模式：对话");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});

test("identity client localizes its unknown-command errors through the locale service", async () => {
	const module = await loadClientModule();
	const registrations = [];
	const calls = [];
	const localeRegistrations = [];
	const { en } = module.__modeTest.dictionaries;
	const t = (key, params) => {
		const template = Object.prototype.hasOwnProperty.call(en, key) ? en[key] : key;
		if (!params) return template;
		return template.replace(/\{(\w+)\}/g, (match, name) => (
			name in params ? String(params[name]) : match
		));
	};
	const previousDocument = globalThis.document;
	globalThis.document = {
		createElement() {
			return { dataset: {}, textContent: "", remove() {} };
		},
		head: { appendChild() {} },
	};
	try {
		module.apply({
			effect(fn) {
				return fn();
			},
			locale: {
				register(namespace, dictionaries) {
					localeRegistrations.push({ namespace, dictionaries });
					return () => {};
				},
				bind() {
					return t;
				},
			},
			remote: {
				commands: {
					async execute(sessionId, line, attachments) {
						calls.push({ sessionId, line, attachments });
						return { ok: true, value: undefined };
					},
				},
			},
			slots: {
				inject(_key, callback) {
					return callback();
				},
				register(options, component) {
					registrations.push({ options, component });
					return () => {};
				},
			},
		});
		const registration = registrations.find((entry) => entry.options.name === "conversation.input.plan");
		const face = registration.options.inject("session-1");
		assert.equal(await face.setMode("chat"), "unknown command: /mode chat");
		assert.equal(await face.exitPlan(), "unknown command: /plan off");
		assert.deepEqual(calls, [
			{ sessionId: "session-1", line: "/mode chat", attachments: [] },
			{ sessionId: "session-1", line: "/plan off", attachments: [] },
		]);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});
