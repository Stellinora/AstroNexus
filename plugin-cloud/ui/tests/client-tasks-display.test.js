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
			assert.ok(loaded, "client.js did not register with window.__ModuleLoader__");
			assert.equal(loaded.id, "@astronexus/dsh-plugin-ui");
			assert.equal(typeof loaded.factory, "function");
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
						useState: (initial) => [
							typeof initial === "function" ? initial() : initial,
							() => {},
						],
						useEffect: () => {},
						useCallback: (callback) => callback,
						useRef: (value) => ({ current: value }),
					};
				}
				throw new Error("unexpected require from client.js: " + id);
			});
			assert.ok(module.__i18nTest, "client.js did not export __i18nTest");
			assert.ok(module.__workspaceTest, "client.js did not export __workspaceTest");
			return module;
		})();
	}
	return modulePromise;
}

test("任务设置面板已移除，不再向 Settings 注册或注入任务样式", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const created = [];
	const registrations = [];
	const injected = [];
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
				return typeof dispose === "function" ? dispose : undefined;
			},
			locale: {
				register() {
					return () => {};
				},
			},
			slots: {
				inject(key, callback) {
					injected.push(key);
					if (
						key === "conversation.session.panel.section"
						|| key === "sidebar.panellist"
						|| key === "main"
						|| key === "settings.section"
					) return callback();
					return undefined;
				},
				register(options, component) {
					registrations.push({ options, component });
					return () => {};
				},
			},
		});

		assert.deepEqual(injected, [
			"conversation.session.panel.section",
			"sidebar.panellist",
			"main",
			"settings.section",
		]);
		assert.equal(injected.includes("settings.section"), true, "Settings 仍注入设备/Gateway 分区");
		assert.equal(
			registrations.some(
				(entry) => entry.options.name === "settings.section" && entry.options.id === "astronexus-tasks",
			),
			false,
			"Settings 中不应再出现任务设置项",
		);
		assert.equal(
			registrations.some((entry) => entry.options.id === "astronexus-tasks"),
			false,
			"astronexus-tasks 设置项应移除",
		);
		assert.equal(module.__tasksTest, undefined, "任务面板测试入口应随死代码一起移除");

		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-ui");
		assert.ok(style, "应注入客户端样式");
		assert.doesNotMatch(style.textContent, /\.astronexus-task-root/);
		assert.match(style.textContent, /\.astronexus-ws-root/);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("任务看板词典已清理，权限与工作区仍保留任务相关标签", async () => {
	const module = await loadClientModule();
	const { dictionaries, translateFor } = module.__i18nTest;

	for (const locale of ["zh", "en"]) {
		const taskBoardKeys = Object.keys(dictionaries[locale]).filter((key) => key.startsWith("task."));
		assert.deepEqual(taskBoardKeys, [], locale + " 不应保留任务看板词典");
		assert.equal(dictionaries[locale]["workspace.tab.tasks"], undefined);
	}
	assert.equal(translateFor("zh")("permission.kind.task"), "本任务");
	assert.equal(translateFor("en")("permission.kind.task"), "This task");
	assert.equal(translateFor("zh")("workspace.title"), "AstroNexus 工作区");
	assert.equal(translateFor("en")("workspace.title"), "AstroNexus workspace");
	assert.equal(translateFor("zh")("section.devices"), "设备管理");
	assert.equal(translateFor("en")("section.clientGateway"), "Gateway pairing");
});
