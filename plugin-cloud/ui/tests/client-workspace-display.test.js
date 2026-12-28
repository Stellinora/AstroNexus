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
			assert.ok(module.__workspaceTest, "client.js did not export __workspaceTest");
			assert.ok(Object.isFrozen(module.__workspaceTest), "workspace test helpers must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

function collectElements(root) {
	const nodes = [];
	const stack = [root];
	while (stack.length > 0) {
		const current = stack.pop();
		if (current === null || current === undefined || typeof current === "boolean") continue;
		if (Array.isArray(current)) {
			for (const item of current) stack.push(item);
			continue;
		}
		if (typeof current !== "object" || !Object.prototype.hasOwnProperty.call(current, "type")) continue;
		nodes.push(current);
		if (current.props && current.props.children !== undefined) stack.push(current.props.children);
	}
	return nodes;
}

function collectStrings(root) {
	const output = [];
	const seen = new WeakSet();
	const visit = (value) => {
		if (typeof value === "string") {
			output.push(value);
			return;
		}
		if (value === null || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		for (const child of Object.values(value)) visit(child);
	};
	visit(root);
	return output;
}

test("工作区页面包含标题、副标题、左侧导航和内容区", async () => {
	const { __workspaceTest } = await loadClientModule();
	const tree = __workspaceTest.WorkspaceSection();
	const strings = collectStrings(tree);
	assert.ok(strings.includes("AstroNexus 工作区"));
	assert.ok(strings.includes("集中查看权限使用记录与记忆片段。仅 owner 可访问。"));
	assert.ok(strings.includes("权限使用"));
	assert.ok(strings.includes("记忆片段"));

	const elements = collectElements(tree);
	const nav = elements.find((element) => element.props.className === "astronexus-ws-nav");
	assert.ok(nav, "工作区缺少左侧导航");
	assert.equal(nav.type, "nav");
	assert.equal(nav.props["aria-label"], "工作区导航");
	const current = elements.find((element) => element.props["aria-current"] === "page");
	assert.ok(current, "工作区导航缺少当前项");
	assert.equal(current.props.children, "权限使用");
	assert.ok(
		elements.some((element) => element.props.className === "astronexus-ws-content"),
		"工作区缺少内容区",
	);
});

test("workspaceSessionOptions reads the DSH 0.3 snapshot and legacy list shapes", async () => {
	const { __workspaceTest } = await loadClientModule();
	const { workspaceSessionOptions } = __workspaceTest;

	const snapshot = {
		list: {
			getSnapshot: () => ({
				ids: ["s1", "s2", "s3"],
				byId: {
					s1: { displayTitle: "会话一" },
					s2: { title: "会话二" },
					s3: { displayTitle: "" },
				},
			}),
		},
	};
	assert.deepEqual(workspaceSessionOptions(snapshot), [
		{ id: "s1", title: "会话一" },
		{ id: "s2", title: "会话二" },
		{ id: "s3", title: "s3" },
	]);

	const legacy = {
		list: () => [
			{ id: "s1", title: "旧会话" },
			{ sessionId: "s4", displayTitle: "四" },
			{ id: "s1", title: "重复" },
		],
	};
	assert.deepEqual(workspaceSessionOptions(legacy), [
		{ id: "s1", title: "旧会话" },
		{ id: "s4", title: "四" },
	]);
	assert.deepEqual(workspaceSessionOptions(null), []);
	assert.deepEqual(workspaceSessionOptions({}), []);
});

test("workspace usage ledger helpers keep only usage arrays and map safe labels", async () => {
	const { __workspaceTest } = await loadClientModule();
	const { workspaceUsageStreamSnapshot, workspaceUsageView, workspaceUsageListState } = __workspaceTest;
	const usage = {
		usageId: "u1",
		grantId: "g1",
		requestId: null,
		sessionId: "s1",
		deviceId: "example-pc",
		capability: "dsh.tool.bash",
		scope: { cwd: "/srv/acme-api" },
		kind: "permanent",
		stopWhen: "deploy finished",
		grantedBy: "owner",
		approvalId: "a1",
		taskId: "task-1",
		leaseId: "lease-1",
		clientRequestId: "client-1",
		callId: "call-1",
		usedAt: 1766000000000,
		source: "wait",
	};

	assert.deepEqual(workspaceUsageStreamSnapshot({ usage: [usage, "bad", null] }), [usage]);
	assert.equal(workspaceUsageStreamSnapshot({}), null);
	assert.equal(workspaceUsageStreamSnapshot({ ok: false, usage: [] }), null);
	assert.equal(workspaceUsageStreamSnapshot(null), null);

	const view = workspaceUsageView(usage);
	assert.equal(view.capability, "dsh.tool.bash");
	assert.equal(view.kindLabel, "永久");
	assert.equal(view.sourceLabel, "等待领取");
	assert.equal(view.requestId, "");
	assert.equal(view.deviceId, "example-pc");
	assert.equal(view.grantedBy, "owner");
	assert.match(view.usedAt, /\d/);
	assert.match(view.scope, /\/srv\/acme-api/);
	assert.equal("leaseId" in view, false);
	assert.equal(JSON.stringify(view).includes("token"), false);

	assert.equal(workspaceUsageListState({ sessionId: "", loaded: false }).mode, "no-session");
	assert.equal(workspaceUsageListState({ sessionId: "s1", loaded: false, loading: true }).mode, "loading");
	assert.equal(workspaceUsageListState({ sessionId: "s1", loaded: false, error: "bad" }).mode, "error");
	assert.equal(workspaceUsageListState({ sessionId: "s1", loaded: true, usage: [] }).mode, "empty");
	assert.equal(workspaceUsageListState({ sessionId: "s1", loaded: true, usage: [usage] }).mode, "list");
	assert.equal(workspaceUsageListState({ sessionId: "s1", forbidden: true }).mode, "forbidden");
});

test("workspace episode helpers render tombstones without transcript content", async () => {
	const { __workspaceTest } = await loadClientModule();
	const { workspaceEpisodeView, workspaceEpisodeListState, workspaceErrorMessage } = __workspaceTest;

	const active = workspaceEpisodeView({
		episodeId: 7,
		sessionId: "s1",
		turn: 2,
		transcript: [{ role: "user", text: "你好", seq: 1 }],
		source: "human",
		projectId: "p1",
		visibility: "project",
		startedAt: 1_000,
		endedAt: 2_000,
		reflectedAt: null,
		attempts: 0,
		lifecycle: "active",
		forgottenAt: null,
		forgottenReason: null,
	});
	assert.equal(active.episodeId, 7);
	assert.equal(active.forgotten, false);
	assert.equal(active.lifecycleLabel, "生效");
	assert.equal(active.sourceLabel, "人工");
	assert.equal(active.reflectionLabel, "未反思");
	assert.match(active.transcriptPreview, /用户：你好/);

	const tombstone = workspaceEpisodeView({
		episodeId: 8,
		sessionId: "s2",
		turn: 1,
		transcript: [],
		source: "human",
		projectId: null,
		visibility: "project",
		startedAt: 1_000,
		endedAt: 2_000,
		reflectedAt: 3_000,
		attempts: 1,
		lifecycle: "soft_deleted",
		forgottenAt: 5_000,
		forgottenReason: "owner cleanup",
	});
	assert.equal(tombstone.forgotten, true);
	assert.equal(tombstone.lifecycleLabel, "已遗忘");
	assert.equal(tombstone.forgottenReason, "owner cleanup");
	assert.equal(tombstone.transcriptCount, 0);
	assert.equal(tombstone.transcriptPreview, "");
	assert.equal(tombstone.reflectionLabel, "已反思");
	assert.match(tombstone.forgottenAt, /\d/);

	assert.equal(workspaceEpisodeListState({ loaded: false, loading: true }).mode, "loading");
	assert.equal(workspaceEpisodeListState({ loaded: false, error: "bad" }).mode, "error");
	assert.equal(workspaceEpisodeListState({ loaded: true, episodes: [] }).mode, "empty");
	assert.equal(workspaceEpisodeListState({ loaded: true, episodes: [{ episodeId: 7 }] }).mode, "list");
	assert.equal(workspaceEpisodeListState({ forbidden: true }).mode, "forbidden");

	assert.match(workspaceErrorMessage({ status: 401 }, "fallback"), /登录/);
	assert.match(workspaceErrorMessage({ status: 403 }, "fallback"), /owner/);
	assert.match(workspaceErrorMessage({ status: 404 }, "fallback"), /不存在/);
	assert.equal(workspaceErrorMessage(new Error("具体错误"), "fallback"), "具体错误");
	assert.equal(workspaceErrorMessage(null, "fallback"), "fallback");
});

test("客户端插件把工作区注册到标准 settings.section 并保留既有注册", async () => {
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
		const sessions = {
			list: {
				getSnapshot: () => ({
					ids: ["s1"],
					byId: { s1: { displayTitle: "当前会话" } },
				}),
			},
		};
		module.apply({
			effect(fn) {
				const dispose = fn();
				return typeof dispose === "function" ? dispose : undefined;
			},
			sessions,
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
		const workspace = registrations.find((entry) => entry.options.id === "astronexus-workspace");
		assert.ok(workspace, "工作区注册缺失");
		assert.equal(workspace.options.name, "settings.section");
		assert.equal(workspace.options.label, "AstroNexus 工作区");
		assert.equal(workspace.options.order, 29);
		assert.equal(typeof workspace.component, "function");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-devices"), "设备管理注册应保留");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-tasks"), "任务注册应保留");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-permissions"), "权限面板注册应保留");

		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-ui");
		assert.ok(style, "应注入客户端样式");
		assert.match(style.textContent, /\.astronexus-ws-root/);
		assert.match(style.textContent, /\.astronexus-ws-nav/);

		assert.deepEqual(module.__workspaceTest.workspaceSessionOptions(), [
			{ id: "s1", title: "当前会话" },
		]);
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});
