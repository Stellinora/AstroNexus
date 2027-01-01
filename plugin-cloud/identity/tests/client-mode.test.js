import assert from "node:assert/strict";
import test from "node:test";

let modulePromise;
let activeHooks = null;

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
						useEffect(...args) {
							return activeHooks === null ? undefined : activeHooks.useEffect(...args);
						},
						useRef(initial) {
							return activeHooks === null ? { current: initial } : activeHooks.useRef(initial);
						},
						useState(initial) {
							if (activeHooks === null) {
								return [typeof initial === "function" ? initial() : initial, () => {}];
							}
							return activeHooks.useState(initial);
						},
					};
				}
				if (id === "@deepseek-ai/dsh-client-ui-primitives/client") {
					return {
						Menu(props) {
							return {
								type: "div",
								props: {
									"data-identity-menu": "",
									open: props.open,
									items: props.items,
									selectedId: props.selectedId,
									onSelect: props.onSelect,
									onClose: props.onClose,
									side: props.side,
									portal: props.portal,
									search: props.search,
								},
							};
						},
					};
				}
				throw new Error("unexpected require from client.js: " + id);
			});
			assert.ok(module.__modeTest, "identity client.js did not export __modeTest");
			assert.ok(Object.isFrozen(module.__modeTest), "mode test helper surface must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

/** Render one function component with just enough hook state to rerun on setState. */
function createRenderer(component, props) {
	const cells = [];
	let cursor = 0;
	let currentProps = props;
	let rendering = false;
	const api = {
		render(nextProps) {
			if (nextProps !== undefined) currentProps = nextProps;
			const previous = activeHooks;
			activeHooks = hooks;
			cursor = 0;
			rendering = true;
			try {
				api.tree = component(currentProps);
			} finally {
				rendering = false;
				activeHooks = previous;
			}
			return api.tree;
		},
		tree: null,
	};
	const hooks = {
		useEffect() {},
		useRef(initial) {
			const index = cursor++;
			if (!(index in cells)) cells[index] = { current: initial };
			return cells[index];
		},
		useState(initial) {
			const index = cursor++;
			if (!(index in cells)) cells[index] = typeof initial === "function" ? initial() : initial;
			return [cells[index], (next) => {
				cells[index] = typeof next === "function" ? next(cells[index]) : next;
				if (!rendering) api.render();
			}];
		},
	};
	api.render();
	return api;
}

function childrenOf(node) {
	if (Array.isArray(node)) return node.flatMap(childrenOf);
	if (node === null || node === undefined || typeof node !== "object") return [];
	return [node, ...childrenOf(node.props && node.props.children)];
}

function findByClass(tree, className) {
	const matches = childrenOf(tree).filter((node) => {
		const value = node.props && node.props.className;
		return typeof value === "string" && value.split(/\s+/).includes(className);
	});
	assert.equal(matches.length, 1, `expected one .${className} node`);
	return matches[0];
}

function findAll(tree, predicate) {
	return childrenOf(tree).filter(predicate);
}

function textOf(node) {
	if (node === null || node === undefined || typeof node === "boolean") return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join("");
	return textOf(node.props && node.props.children);
}

function englishTranslate(key, params) {
	const en = {
		modePlan: "Plan",
		modeChat: "Chat",
		modeBuild: "Build",
		modePlanDescription: "Read-only exploration and design",
		modeChatDescription: "Read-only Q&A",
		modeBuildDescription: "Normal execution",
		modeMenuAria: "Session mode: {mode}",
		modeMenuLabel: "Session mode",
		identityLabel: "Identity domain",
		identityMenuAria: "Choose identity domain",
		identityLoading: "Loading identity domains…",
		identityError: "Could not read identity domains. Try again later.",
		identityEmpty: "No identity domains available.",
		identityDefault: "Default",
		identitySearch: "Search identity domains",
		identityNoResults: "No matching identity domains.",
		identityCreateError: "Could not create the identity session: {message}",
	};
	return applyParams(Object.prototype.hasOwnProperty.call(en, key) ? en[key] : key, params);
}

function applyParams(template, params) {
	if (!params) return template;
	return template.replace(/\{(\w+)\}/g, (match, name) => (
		name in params ? String(params[name]) : match
	));
}

function selectorRenderer(component, overrides = {}) {
	const calls = [];
	const props = {
		sessionId: "session-1",
		useProjection(key) {
			if (key === "astronexusMode") return { mode: "chat" };
			return undefined;
		},
		useAccess() {
			return true;
		},
		locked: false,
		setMode: async (mode) => {
			calls.push(mode);
			return null;
		},
		t: englishTranslate,
		...overrides,
	};
	const renderer = createRenderer(component, props);
	return { renderer, calls };
}

test("identity client registers the mode selector in the permission seat and suppresses the native plan chip", async () => {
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
		return applyParams(template, params);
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
		assert.deepEqual(injected, [
			"conversation.input.permission",
			"conversation.input.plan",
			"conversation.hero.agentPreset",
		]);
		assert.equal(localeRegistrations.length, 1);
		assert.equal(localeRegistrations[0].namespace, "astronexusIdentity");
		assert.equal(localeRegistrations[0].dictionaries.zh.modePlan, "计划");
		assert.equal(localeRegistrations[0].dictionaries.en.modePlan, "Plan");

		const permissionRegistration = registrations.find((entry) => entry.options.name === "conversation.input.permission");
		assert.ok(permissionRegistration, "mode selector must register in conversation.input.permission");
		assert.equal(permissionRegistration.options.priority, -1);
		assert.equal(permissionRegistration.options.locale, "astronexusIdentity");
		assert.equal(typeof permissionRegistration.component, "function");

		const planRegistration = registrations.find((entry) => entry.options.name === "conversation.input.plan");
		assert.ok(planRegistration, "the native plan chip seat must be shadowed");
		assert.equal(planRegistration.options.priority, -1);
		assert.equal(planRegistration.component({}), null, "the shadowed plan seat renders nothing");
		const identityRegistration = registrations.find(
			(entry) => entry.options.name === "conversation.hero.agentPreset",
		);
		assert.ok(identityRegistration, "identity domain selector must register in the hero row");
		assert.equal(identityRegistration.options.locale, "astronexusIdentity");
		assert.equal(typeof identityRegistration.component, "function");
		assert.equal(typeof identityRegistration.options.inject, "function");
		assert.equal(registrations.length, 3, "identity registers the mode, plan shadow and hero domain seats");

		const face = permissionRegistration.options.inject("session-1");
		assert.equal(await face.setMode("plan"), null);
		assert.equal(await face.setMode("chat"), null);
		assert.equal(await face.setMode("build"), null);
		assert.equal(face.exitPlan, undefined, "mode transitions go through /mode, not a separate /plan off call");
		assert.deepEqual(calls, [
			{ sessionId: "session-1", line: "/mode plan", attachments: [] },
			{ sessionId: "session-1", line: "/mode chat", attachments: [] },
			{ sessionId: "session-1", line: "/mode build", attachments: [] },
		]);

		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-identity");
		assert.ok(style, "identity client should inject its style");
		assert.match(style.textContent, /\.astronexus-mode-trigger/);
		assert.match(style.textContent, /\.astronexus-mode-menu/);
		assert.doesNotMatch(style.textContent, /\.astronexus-mode-chip/, "the old dot chip must be gone");
		assert.doesNotMatch(style.textContent, /\.astronexus-mode-dot/, "the old chip dot must be gone");
		assert.ok(effects.length > 0, "identity style should register its effect lifecycle");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});

test("identity selector renders a hero trigger and uses the shared Menu", async () => {
	const module = await loadClientModule();
	const component = module.__identitySelectorTest.IdentityDomainSelector;
	const renderer = createRenderer(component, { t: englishTranslate });
	const trigger = findByClass(renderer.tree, "astronexus-identity-trigger");
	assert.ok(trigger, "identity selector trigger missing");
	assert.equal(trigger.props["aria-haspopup"], "menu");
	assert.equal(findByClass(trigger, "astronexus-identity-trigger-label").props.children, "Identity domain");
	assert.equal(trigger.props.disabled, true, "the trigger waits for the domain list");
	const menu = findAll(
		renderer.tree,
		(node) => node.props && Array.isArray(node.props.items) && typeof node.props.onSelect === "function",
	)[0];
	assert.ok(menu, "identity selector must delegate its list to the shared Menu");
	assert.equal(menu.props.open, false);
	assert.equal(menu.props.side, "bottom");
	assert.equal(menu.props.portal, true);
});

test("identity selector sets a pending domain for the next session creation", async () => {
	const module = await loadClientModule();
	const previousFetch = globalThis.fetch;
	const previousDocument = globalThis.document;
	const requests = [];
	globalThis.fetch = async (url, options) => {
		requests.push({ url, options });
		return {
			ok: true,
			status: 200,
			async json() {
				return { ok: true, sessionId: "session-domain", domainId: "research" };
			},
		};
	};
	globalThis.document = {
		createElement() {
			return { dataset: {}, textContent: "", remove() {} };
		},
		head: { appendChild() {} },
	};
	try {
		const sessions = {
			async create() {
				return "session-default";
			},
			list: {
				getSnapshot() {
					return { byId: {} };
				},
			},
		};
		module.apply({
			effect(fn) {
				const dispose = fn();
				return typeof dispose === "function" ? dispose : undefined;
			},
			locale: {
				register() {
					return () => {};
				},
				bind() {
					return (key) => key;
				},
			},
			remote: {
				commands: {
					async execute() {
						return { ok: true, value: undefined };
					},
				},
			},
			sessions,
			slots: {
				inject(_key, callback) {
					return callback();
				},
				register() {
					return () => {};
				},
			},
		});
		const helper = module.__identitySelectorTest;
		helper.setPendingIdentityDomain("research");
		const created = await sessions.create({ workspaceId: "dsh-ws-1" });
		assert.equal(created, "session-domain");
		assert.equal(requests.length, 1);
		assert.equal(requests[0].url, "/_astronexus/domains/sessions");
		assert.deepEqual(JSON.parse(requests[0].options.body), {
			domainId: "research",
			dshWorkspaceId: "dsh-ws-1",
		});
		assert.equal(helper.getPendingIdentityDomain(), "");
		const fallback = await sessions.create({ workspaceId: "dsh-ws-2" });
		assert.equal(fallback, "session-default");
		assert.equal(requests.length, 1);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});

test("mode selector renders the three modes with icons, descriptions and an explicit selected mark", async () => {
	const module = await loadClientModule();
	const registrations = [];
	const previousDocument = globalThis.document;
	globalThis.document = {
		activeElement: null,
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
				register() {
					return () => {};
				},
				bind() {
					return englishTranslate;
				},
			},
			remote: { commands: { async execute() { return { ok: true, value: "ok" }; } } },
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
		const component = registrations.find((entry) => entry.options.name === "conversation.input.permission").component;

		const { renderer, calls } = selectorRenderer(component);
		const trigger = findByClass(renderer.tree, "astronexus-mode-trigger");
		assert.equal(trigger.type, "button");
		assert.equal(trigger.props["aria-label"], "Session mode: Chat");
		assert.equal(trigger.props["aria-haspopup"], "menu");
		assert.equal(trigger.props["aria-expanded"], false);
		assert.equal(trigger.props.title, "Read-only Q&A");
		assert.equal(findByClass(trigger, "astronexus-mode-trigger-label").props.children, "Chat");
		assert.ok(findByClass(trigger, "astronexus-mode-trigger-icon").props.children, "trigger must carry a mode icon");
		assert.equal(findAll(trigger, (node) => node.props && node.props.className === "astronexus-mode-chevron").length, 0);
		assert.equal(findAll(renderer.tree, (node) => node.props && node.props.role === "menu").length, 0);

		trigger.props.onClick();
		const menu = findAll(renderer.tree, (node) => node.props && node.props.role === "menu")[0];
		assert.ok(menu, "clicking the trigger must open the mode menu");
		assert.equal(menu.props["aria-label"], "Session mode");
		const items = findAll(menu, (node) => node.props && node.props.role === "menuitemradio");
		assert.equal(items.length, 3);
		assert.deepEqual(
			items.map((item) => findByClass(item, "astronexus-mode-menu-label").props.children),
			["Plan", "Chat", "Build"],
		);
		assert.deepEqual(
			items.map((item) => findByClass(item, "astronexus-mode-menu-description").props.children),
			[
				"Read-only exploration and design",
				"Read-only Q&A",
				"Normal execution",
			],
		);
		for (const item of items) {
			assert.ok(findByClass(item, "astronexus-mode-menu-icon").props.children, "each mode row carries an icon");
			assert.equal(item.props.tabIndex, -1, "roving tabindex keeps the trigger as the tab stop");
		}
		assert.deepEqual(items.map((item) => item.props["aria-checked"]), [false, true, false]);
		assert.deepEqual(
			items.map((item) => item.props.className.includes("astronexus-mode-menu-item--selected")),
			[false, true, false],
		);
		assert.equal(
			findAll(menu, (node) => node.props && node.props.className === "astronexus-mode-check").length,
			1,
			"only the selected mode carries the check mark",
		);

		const focusNodes = items.map(() => ({
			focus() { globalThis.document.activeElement = this; },
		}));
		items.forEach((item, index) => {
			assert.equal(typeof item.props.ref, "function");
			item.props.ref(focusNodes[index]);
		});
		globalThis.document.activeElement = focusNodes[1];
		menu.props.onKeyDown({ key: "ArrowDown", preventDefault() {} });
		assert.equal(globalThis.document.activeElement, focusNodes[2], "ArrowDown moves to the next mode");
		menu.props.onKeyDown({ key: "ArrowDown", preventDefault() {} });
		assert.equal(globalThis.document.activeElement, focusNodes[0], "ArrowDown wraps to the first mode");
		menu.props.onKeyDown({ key: "End", preventDefault() {} });
		assert.equal(globalThis.document.activeElement, focusNodes[2], "End moves to the last mode");
		menu.props.onKeyDown({ key: "ArrowUp", preventDefault() {} });
		assert.equal(globalThis.document.activeElement, focusNodes[1], "ArrowUp moves to the previous mode");
		menu.props.onKeyDown({ key: "Home", preventDefault() {} });
		assert.equal(globalThis.document.activeElement, focusNodes[0], "Home moves to the first mode");

		items[2].props.onClick();
		assert.deepEqual(calls, ["build"], "choosing Build must go through the /mode face");
		await Promise.resolve();
		assert.equal(findAll(renderer.tree, (node) => node.props && node.props.role === "menu").length, 0);
		assert.equal(findByClass(renderer.tree, "astronexus-mode-trigger").props["aria-expanded"], false);

		trigger.props.onKeyDown({ key: "ArrowDown", preventDefault() {} });
		assert.equal(findAll(renderer.tree, (node) => node.props && node.props.role === "menu").length, 1);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});

test("mode selector follows the DSH plan projection and keeps a localized fallback", async () => {
	const module = await loadClientModule();
	const registration = module.__modeTest;
	const registrations = [];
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
				register() {
					return () => {};
				},
			},
			remote: { commands: { async execute() { return { ok: true, value: "ok" }; } } },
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
		const component = registrations.find((entry) => entry.options.name === "conversation.input.permission").component;

		const planRenderer = selectorRenderer(component, {
			useProjection(key) {
				return key === "plan" ? { active: true } : undefined;
			},
		});
		const planTrigger = findByClass(planRenderer.renderer.tree, "astronexus-mode-trigger");
		assert.equal(planTrigger.props["aria-label"], "Session mode: Plan");
		assert.equal(planTrigger.props.title, "Read-only exploration and design");
		assert.equal(findByClass(planTrigger, "astronexus-mode-trigger-label").props.children, "Plan");

		const fallbackRenderer = selectorRenderer(component, {
			t: undefined,
			useProjection(key) {
				return key === "astronexusMode" ? { mode: "chat" } : undefined;
			},
		});
		const fallbackTrigger = findByClass(fallbackRenderer.renderer.tree, "astronexus-mode-trigger");
		assert.equal(fallbackTrigger.props["aria-label"], "会话模式：对话");

		const unavailableRenderer = selectorRenderer(component, {
			useProjection() {
				return undefined;
			},
		});
		assert.equal(unavailableRenderer.renderer.tree, null);
		assert.equal(typeof registration.describeModes, "function");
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
		return applyParams(template, params);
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
		const registration = registrations.find((entry) => entry.options.name === "conversation.input.permission");
		const face = registration.options.inject("session-1");
		assert.equal(await face.setMode("chat"), "unknown command: /mode chat");
		assert.deepEqual(calls, [
			{ sessionId: "session-1", line: "/mode chat", attachments: [] },
		]);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
	}
});
