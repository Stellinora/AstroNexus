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
			assert.ok(module.__tasksTest, "client.js did not export __tasksTest");
			assert.ok(Object.isFrozen(module.__tasksTest), "task test helper surface must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

test("任务状态映射为中文标签，未知状态回退原文", async () => {
	const { taskView } = (await loadClientModule()).__tasksTest;

	assert.equal(taskView({ taskId: "t1", state: "pending" }).stateLabel, "待处理");
	assert.equal(taskView({ taskId: "t1", state: "running" }).stateLabel, "运行中");
	assert.equal(taskView({ taskId: "t1", state: "done" }).stateLabel, "已完成");
	assert.equal(taskView({ taskId: "t1", state: "failed" }).stateLabel, "失败");
	assert.equal(taskView({ taskId: "t1", state: "cancelled" }).stateLabel, "已取消");
	assert.equal(taskView({ taskId: "t1", state: "mystery" }).stateLabel, "mystery");
	assert.equal(taskView({ taskId: "t1" }).stateLabel, "未知");
});

test("只有 pending/running 显示停止按钮", async () => {
	const { taskView } = (await loadClientModule()).__tasksTest;

	for (const state of ["pending", "running"]) {
		assert.equal(taskView({ taskId: "t1", state }).canStop, true, state + " 应可停止");
	}
	for (const state of ["done", "failed", "cancelled", "canceled", "unknown", ""]) {
		assert.equal(taskView({ taskId: "t1", state }).canStop, false, state + " 不应可停止");
	}
});

test("任务过滤丢弃无 taskId 条目并按创建时间倒序，目标截断", async () => {
	const { taskViews, TASK_OBJECTIVE_MAX } = (await loadClientModule()).__tasksTest;

	const views = taskViews([
		{ taskId: "old", objective: "old", state: "done", createdAt: 1 },
		{ taskId: "", objective: "invalid", state: "running", createdAt: 9 },
		null,
		"bad",
		{ taskId: "new", objective: "new", state: "running", createdAt: 3 },
		{ taskId: "mid", objective: "mid", state: "pending", createdAt: 2 },
	]);
	assert.deepEqual(views.map((view) => view.taskId), ["new", "mid", "old"]);

	const longObjective = "x".repeat(TASK_OBJECTIVE_MAX + 10);
	const truncated = taskViews([{ taskId: "t1", objective: longObjective, createdAt: 1 }])[0];
	assert.equal(truncated.objective, "x".repeat(TASK_OBJECTIVE_MAX) + "…");
	assert.equal(truncated.objectiveFull, longObjective);

	const model = taskViews([{ taskId: "t1", model: "m1", provider: "p1", createdAt: 1 }])[0];
	assert.equal(model.modelLabel, "p1/m1");
	assert.equal(taskViews([{ taskId: "t1", createdAt: 1 }])[0].modelLabel, "—");
});

test("任务列表状态区分加载、错误、空态、无权限和正常列表", async () => {
	const { taskListState } = (await loadClientModule()).__tasksTest;

	assert.equal(taskListState({ loaded: false, loading: true }).mode, "loading");
	assert.equal(taskListState({ loaded: false, loading: false, error: "" }).mode, "loading");
	assert.equal(taskListState({ loaded: false, loading: false, error: "读取失败" }).mode, "error");
	assert.equal(taskListState({ loaded: true, tasks: [] }).mode, "empty");
	assert.equal(taskListState({ loaded: true, tasks: [{ objective: "no id" }] }).mode, "empty");
	assert.equal(taskListState({ loaded: true, forbidden: true, tasks: [{ taskId: "t1" }] }).mode, "forbidden");
	assert.equal(taskListState({ loaded: true, tasks: [{ taskId: "t1" }] }).mode, "list");
	assert.equal(taskListState({ loaded: true, tasks: "bad" }).mode, "empty");
	assert.equal(taskListState().mode, "loading");
});

test("停止请求体只包含 taskId，错误状态映射为中文提示", async () => {
	const { taskCancelRequest, taskCancelErrorMessage } = (await loadClientModule()).__tasksTest;

	assert.deepEqual(taskCancelRequest({ taskId: " t1 " }), { taskId: "t1" });
	assert.deepEqual(taskCancelRequest({ taskId: "t1", reason: "ignored" }), { taskId: "t1" });
	assert.throws(() => taskCancelRequest({ taskId: "  " }), /缺少任务 ID/);
	assert.throws(() => taskCancelRequest(null), /缺少任务 ID/);

	assert.match(taskCancelErrorMessage({ status: 409 }, "fallback"), /已结束/);
	assert.match(taskCancelErrorMessage({ status: 404 }, "fallback"), /不存在/);
	assert.match(taskCancelErrorMessage({ status: 403 }, "fallback"), /无权/);
	assert.match(taskCancelErrorMessage({ status: 401 }, "fallback"), /登录已失效/);
	assert.equal(taskCancelErrorMessage(new Error("网络错误"), "fallback"), "网络错误");
	assert.equal(taskCancelErrorMessage(null, "fallback"), "fallback");
});

test("SSE 快照只接受成功且带数组的任务载荷", async () => {
	const { taskStreamUpdate } = (await loadClientModule()).__tasksTest;

	assert.equal(taskStreamUpdate(null), null);
	assert.equal(taskStreamUpdate({ ok: false, tasks: [] }), null);
	assert.equal(taskStreamUpdate({ ok: true, tasks: "bad" }), null);
	assert.deepEqual(taskStreamUpdate({ ok: true, tasks: [{ taskId: "t1" }, null] }), {
		tasks: [{ taskId: "t1" }],
	});
	assert.deepEqual(taskStreamUpdate({ tasks: [{ taskId: "t2" }] }), { tasks: [{ taskId: "t2" }] });
});

test("客户端插件把任务面板注册到标准 settings.section 插槽并注入任务样式", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const created = [];
	const registrations = [];
	const injected = [];
	const localeRegistrations = [];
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
				register(namespace, dictionaries) {
					localeRegistrations.push({ namespace, dictionaries });
					return () => {};
				},
			},
			slots: {
				inject(key, callback) {
					injected.push(key);
					if (key === "conversation.session.panel.section" || key === "settings.section") return callback();
					return undefined;
				},
				register(options, component) {
					registrations.push({ options, component });
					return () => {};
				},
			},
		});

		assert.deepEqual(injected, ["conversation.session.panel.section", "settings.section"]);
		assert.ok(module.inject.includes("locale"), "插件应注入 locale 服务");
		assert.equal(localeRegistrations.length, 1, "应注册 zh/en 字典");
		assert.equal(localeRegistrations[0].namespace, module.__i18nTest.NS);
		assert.ok(localeRegistrations[0].dictionaries.zh, "应包含中文字典");
		assert.ok(localeRegistrations[0].dictionaries.en, "应包含英文字典");
		const tasks = registrations.find((entry) => entry.options.id === "astronexus-tasks");
		assert.ok(tasks, "任务面板注册缺失");
		assert.equal(tasks.options.name, "settings.section");
		assert.equal(typeof tasks.options.label, "function");
		assert.equal(tasks.options.label(), "任务");
		assert.equal(tasks.options.locale, module.__i18nTest.NS);
		assert.equal(tasks.options.order, 31);
		assert.equal(typeof tasks.component, "function");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-devices"), "设备面板注册应保留");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-permissions"), "权限面板注册应保留");
		const permissions = registrations.find((entry) => entry.options.id === "astronexus-permissions");
		assert.equal(permissions.options.name, "conversation.session.panel.section");
		assert.equal(typeof permissions.options.label, "function");
		assert.equal(permissions.options.label(), "权限");
		assert.equal(permissions.options.order, 300);
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-ui");
		assert.ok(style, "应注入客户端样式");
		assert.match(style.textContent, /\.astronexus-task-root/);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("任务 helper 在 en 字典下输出英文状态、校验与错误提示", async () => {
	const module = await loadClientModule();
	const en = module.__i18nTest.translateFor("en");
	const { taskView, taskCancelRequest, taskCancelErrorMessage } = module.__tasksTest;

	assert.equal(taskView({ taskId: "t1", state: "pending" }, en).stateLabel, "Pending");
	assert.equal(taskView({ taskId: "t1", state: "running" }, en).stateLabel, "Running");
	assert.equal(taskView({ taskId: "t1", state: "done" }, en).stateLabel, "Done");
	assert.equal(taskView({ taskId: "t1", state: "failed" }, en).stateLabel, "Failed");
	assert.equal(taskView({ taskId: "t1", state: "cancelled" }, en).stateLabel, "Cancelled");
	assert.equal(taskView({ taskId: "t1", state: "mystery" }, en).stateLabel, "mystery");
	assert.equal(taskView({ taskId: "t1" }, en).stateLabel, "Unknown");
	assert.equal(taskView({ taskId: "t1" }, en).objective, "(no objective)");

	assert.throws(() => taskCancelRequest({ taskId: "  " }, en), /Task ID is missing/);
	assert.match(taskCancelErrorMessage({ status: 401 }, "fallback", en), /session has expired/i);
	assert.match(taskCancelErrorMessage({ status: 403 }, "fallback", en), /owner or the task's session/i);
	assert.match(taskCancelErrorMessage({ status: 404 }, "fallback", en), /does not exist/i);
	assert.match(taskCancelErrorMessage({ status: 409 }, "fallback", en), /has ended/i);
});

test("任务面板在 en/zh 字典下渲染对应文案", async () => {
	const module = await loadClientModule();
	const { TaskBoardSection } = module.__tasksTest;
	const enText = JSON.stringify(TaskBoardSection({
		t: module.__i18nTest.translateFor("en"),
	}));
	for (const expected of [
		"Task board",
		"Tasks",
		"Read-only list of tasks delegated by devices; pending or running tasks can be stopped. Owner only.",
		"Loading the task list…",
		"Refreshing…",
	]) {
		assert.ok(enText.includes(expected), "英文任务面板应包含 " + expected);
	}
	for (const chinese of ["任务", "正在加载任务列表…", "刷新中…"]) {
		assert.equal(enText.includes(chinese), false, "英文任务面板不应出现 " + chinese);
	}

	const zhText = JSON.stringify(TaskBoardSection({
		t: module.__i18nTest.translateFor("zh"),
	}));
	assert.ok(zhText.includes("任务"));
	assert.ok(zhText.includes("正在加载任务列表…"));
});
