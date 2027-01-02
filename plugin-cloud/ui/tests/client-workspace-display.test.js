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

test("工作区页面包含标题、副标题、页签导航和内容区", async () => {
	const { __workspaceTest } = await loadClientModule();
	const tree = __workspaceTest.WorkspaceSection();
	const strings = collectStrings(tree);
	assert.ok(strings.includes("AstroNexus 工作区"));
	assert.ok(strings.includes("集中查看权限使用、记忆片段、大工作区和身份域。仅 owner 可访问。"));
	assert.ok(strings.includes("权限使用"));
	assert.ok(strings.includes("记忆片段"));
	assert.equal(strings.includes("项目权限"), false);

	const elements = collectElements(tree);
	const nav = elements.find((element) => element.props.className === "astronexus-ws-nav");
	assert.ok(nav, "工作区缺少页签导航");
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

test("客户端插件把工作区注册为侧栏全局面板并保留权限面板", async () => {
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
			locale: {
				register(namespace, dictionaries) {
					localeRegistrations.push({ namespace, dictionaries });
					return () => {};
				},
			},
			sessions,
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
		assert.equal(injected.includes("settings.section"), true, "Settings 注入设备与 Gateway 分区");
		assert.ok(module.inject.includes("locale"), "插件应注入 locale 服务");
		assert.equal(localeRegistrations.length, 1, "应注册 zh/en 字典");
		assert.equal(localeRegistrations[0].namespace, module.__i18nTest.NS);
		assert.ok(localeRegistrations[0].dictionaries.zh, "应包含中文字典");
		assert.ok(localeRegistrations[0].dictionaries.en, "应包含英文字典");

		const panelId = module.__workspaceTest.WORKSPACE_PANEL_ID;
		const sidebar = registrations.find((entry) => entry.options.name === "sidebar.panellist");
		assert.ok(sidebar, "工作区侧栏入口注册缺失");
		assert.equal(sidebar.options.id, panelId);
		assert.equal(sidebar.options.order, 20);
		assert.equal(typeof sidebar.options.label, "function");
		assert.equal(sidebar.options.label(), "AstroNexus 工作区");
		assert.equal(sidebar.options.locale, module.__i18nTest.NS);
		assert.equal(sidebar.component, module.__workspaceTest.WorkspacePanelIcon);

		const main = registrations.find((entry) => entry.options.name === "main");
		assert.ok(main, "工作区主面板注册缺失");
		assert.equal(main.options.key, panelId);
		assert.equal(main.options.locale, module.__i18nTest.NS);
		assert.equal(main.component, module.__workspaceTest.WorkspaceSection);

		assert.ok(
			registrations.some(
				(entry) => entry.options.name === "settings.section" && entry.options.id === "astronexus-devices",
			),
			"设备管理应注册到 Settings",
		);
		assert.ok(
			registrations.some(
				(entry) => entry.options.name === "settings.section" && entry.options.id === "astronexus-client-gateway",
			),
			"Gateway 配对应注册到 Settings",
		);
		for (const removed of [
			"astronexus-workspace",
			"astronexus-tasks",
		]) {
			assert.equal(
				registrations.some((entry) => entry.options.id === removed && entry.options.name === "settings.section"),
				false,
				"旧设置分区应移除: " + removed,
			);
		}
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-permissions"), "权限面板注册应保留");
		const goalSection = registrations.find((entry) => entry.options.id === "astronexus-goal");
		assert.ok(goalSection, "目标面板注册缺失");
		assert.equal(goalSection.options.name, "conversation.session.panel.section");
		assert.equal(goalSection.options.order, 260);
		assert.equal(typeof goalSection.options.label, "function");
		assert.equal(goalSection.options.label(), "目标");
		assert.equal(goalSection.component, module.__workspaceTest.GoalPanelSection);
		const permissions = registrations.find((entry) => entry.options.id === "astronexus-permissions");
		assert.equal(permissions.options.name, "conversation.session.panel.section");
		assert.equal(typeof permissions.options.label, "function");
		assert.equal(permissions.options.label(), "权限");
		assert.equal(permissions.options.order, 300);

		const icon = module.__workspaceTest.WorkspacePanelIcon({ size: 18 });
		assert.equal(icon.type, "svg");
		assert.equal(icon.props.width, 18);
		assert.equal(icon.props.height, 18);
		assert.equal(icon.props["aria-hidden"], "true");

		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-ui");
		assert.ok(style, "应注入客户端样式");
		assert.match(style.textContent, /\.astronexus-ws-root/);
		assert.match(style.textContent, /\.astronexus-ws-scroll/);
		assert.match(style.textContent, /\.astronexus-ws-nav/);
		assert.doesNotMatch(style.textContent, /\.astronexus-task-root/);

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

test("设备管理与 Gateway 配对不再作为工作区页签", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const devices = module.__workspaceTest.workspaceTabContent("devices", zh);
	assert.notEqual(devices.type, module.__devicesTest.DeviceManagementSection);
	const gateway = module.__workspaceTest.workspaceTabContent("gateway", zh);
	assert.notEqual(gateway.type, module.__gatewayPairingTest.GatewayPairingSection);
});

test("i18n 字典键集合一致、只读，并在缺键时不回退为原始 key", async () => {
	const { __i18nTest } = await loadClientModule();
	const { dictionaries, translateFor, makeTranslator, NS } = __i18nTest;

	assert.equal(NS, "astronexusUi");
	assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort());
	assert.ok(Object.keys(dictionaries.zh).length > 100);
	assert.ok(Object.isFrozen(dictionaries));
	assert.ok(Object.isFrozen(dictionaries.zh));
	assert.ok(Object.isFrozen(dictionaries.en));

	const zh = translateFor("zh");
	const en = translateFor("en");
	assert.equal(zh("workspace.title"), "AstroNexus 工作区");
	assert.equal(en("workspace.title"), "AstroNexus workspace");
	assert.equal(zh("missing.key"), "—");
	assert.equal(en("missing.key"), "—");

	// DSH 的 t 在缺键时会原样返回 key；包装层必须回退到字典，不能把 key 渲染给用户。
	const rawKeyT = makeTranslator((key) => key, "en");
	assert.equal(rawKeyT("workspace.title"), "AstroNexus workspace");
	assert.equal(rawKeyT("missing.key"), "—");
});

test("目标面板区分 active-armed、active-disarmed 与尚未读到激活状态", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const zh = __i18nTest.translateFor("zh");
	const en = __i18nTest.translateFor("en");

	const armed = __workspaceTest.goalPanelStatus({ phase: "active" }, "armed", zh);
	assert.equal(armed.phaseLabel, "进行中");
	assert.equal(armed.resume, false);
	assert.equal(armed.toggleDisabled, false);

	const disarmed = __workspaceTest.goalPanelStatus({ phase: "active" }, "disarmed", zh);
	assert.equal(disarmed.phaseLabel, "待继续");
	assert.equal(disarmed.resume, true);
	assert.equal(disarmed.toggleDisabled, false);

	const unknown = __workspaceTest.goalPanelStatus({ phase: "active" }, undefined, zh);
	assert.equal(unknown.phaseLabel, "进行中");
	assert.equal(unknown.resume, false);
	assert.equal(unknown.toggleDisabled, true);

	assert.equal(
		__workspaceTest.goalPanelStatus({ phase: "paused" }, "disarmed", zh).phaseLabel,
		"已暂停",
	);
	const blocked = __workspaceTest.goalPanelStatus({ phase: "blocked" }, "disarmed", en);
	assert.equal(blocked.phaseLabel, "Blocked");
	assert.equal(blocked.resume, true);
});

test("工作区页面按 en/zh 字典渲染，原始 key 不会出现在界面", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");
	const enTree = __workspaceTest.WorkspaceSection({ t: en });
	const enStrings = collectStrings(enTree);
	for (const expected of [
		"AstroNexus workspace",
		"View permission usage, memory episodes, big workspaces and domains in one place. Owner only.",
		"Permission usage",
		"Memory episodes",
	]) {
		assert.ok(enStrings.includes(expected), "英文工作区应包含 " + expected);
	}
	assert.equal(enStrings.includes("Project permissions"), false);
	const enElements = collectElements(enTree);
	const enNav = enElements.find((element) => element.props.className === "astronexus-ws-nav");
	assert.equal(enNav.props["aria-label"], "Workspace navigation");
	assert.equal(
		enElements.find((element) => element.props["aria-current"] === "page").props.children,
		"Permission usage",
	);
	for (const chinese of ["权限使用", "记忆片段", "项目权限", "设备管理", "Gateway 配对", "工作区导航", "AstroNexus 工作区"]) {
		assert.equal(enStrings.includes(chinese), false, "英文界面不应出现 " + chinese);
	}

	const zhTree = __workspaceTest.WorkspaceSection({ t: __i18nTest.translateFor("zh") });
	const zhStrings = collectStrings(zhTree);
	assert.ok(zhStrings.includes("AstroNexus 工作区"));
	assert.ok(zhStrings.includes("权限使用"));
	assert.ok(zhStrings.includes("记忆片段"));
	assert.equal(zhStrings.includes("项目权限"), false);

	// 即使宿主提供的 t 只会回显 key，也不能把 "workspace.title" 之类的原始 key 渲染出来。
	const rawTree = __workspaceTest.WorkspaceSection({ t: (key) => key });
	const rawStrings = collectStrings(rawTree);
	assert.ok(rawStrings.includes("AstroNexus 工作区"));
	assert.equal(rawStrings.some((text) => text === "workspace.title"), false);
	assert.equal(rawStrings.some((text) => text === "workspace.subtitle"), false);
});

test("项目权限页签和相关 helper 已移除", async () => {
	const module = await loadClientModule();
	const tree = module.__workspaceTest.WorkspaceSection();
	const nav = collectElements(tree).find((element) => element.props.className === "astronexus-ws-nav");
	assert.ok(nav, "工作区缺少页签导航");
	const labels = nav.props.children.map((item) => item.props.children);
	assert.equal(labels.includes("项目权限"), false);
	assert.deepEqual(labels, ["权限使用", "记忆片段", "大工作区", "身份域"]);
	assert.equal("ProjectPermissionsPanel" in module.__workspaceTest, false);
	assert.equal("projectPermissionLabel" in module.__workspaceTest, false);
	assert.equal("projectPermissionDescription" in module.__workspaceTest, false);
	assert.equal("projectPolicyOptions" in module.__workspaceTest, false);
	assert.equal("projectPermissionLabel" in module.__permissionsTest, false);
	assert.equal("projectPermissionDescription" in module.__permissionsTest, false);
	assert.equal("projectPolicyOptions" in module.__permissionsTest, false);
});

test("大工作区卡片展示云端目录、设备目录、工具和策略", async () => {
	const module = await loadClientModule();
	const { BigWorkspaceCard, workspaceTabContent } = module.__workspaceTest;
	const zh = module.__i18nTest.translateFor("zh");
	const workspace = {
		version: 2,
		workspaceId: "ws-1",
		name: "acme",
		cloudRoots: ["/workspace"],
		roots: [{ device: "pc", path: "/srv/api", role: "primary", mode: "rw", name: "api" }],
		tools: { allow: ["read"], deny: ["bash"] },
		permissionPreset: "workspace-write",
		approvalPolicy: "ask",
		network: "allow",
		keyIssue: "deny",
		archived: false,
		sessionBindingCount: 2,
		scheduleBindingCount: 1,
	};
	const tree = BigWorkspaceCard({ workspace, isDefault: true, t: zh });
	const strings = collectStrings(tree);
	assert.ok(strings.includes("acme"));
	assert.ok(strings.includes("ws-1"));
	assert.ok(strings.includes("/workspace"));
	assert.ok(strings.includes("pc:/srv/api primary/rw (api)"));
	assert.ok(strings.includes("allow: read; deny: bash"));
	assert.ok(strings.includes("workspace-write"));
	assert.ok(strings.includes("2 / 1"));
	assert.ok(strings.includes("默认工作区"));
	const tab = workspaceTabContent("workspaces", zh);
	assert.equal(tab.type, module.__workspaceTest.BigWorkspacePanel);
});

test("工作区 helper 使用 en 字典时输出英文标签并保留用户数据原文", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");

	const usage = __workspaceTest.workspaceUsageView({
		usageId: "u1",
		capability: "dsh.tool.bash",
		kind: "permanent",
		source: "wait",
		usedAt: 1766000000000,
	}, en);
	assert.equal(usage.kindLabel, "Permanent");
	assert.equal(usage.sourceLabel, "Awaiting claim");

	const episode = __workspaceTest.workspaceEpisodeView({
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
	}, en);
	assert.equal(episode.lifecycleLabel, "Active");
	assert.equal(episode.sourceLabel, "Human");
	assert.equal(episode.visibilityLabel, "Project");
	assert.equal(episode.reflectionLabel, "Not reflected");
	assert.match(episode.transcriptPreview, /User: 你好/);

	assert.match(__workspaceTest.workspaceErrorMessage({ status: 401 }, "fallback", en), /session has expired/i);
	assert.match(__workspaceTest.workspaceErrorMessage({ status: 403 }, "fallback", en), /owner only/i);
	assert.match(__workspaceTest.workspaceErrorMessage({ status: 404 }, "fallback", en), /does not exist/i);
	assert.equal(__workspaceTest.workspaceErrorMessage(new Error("具体错误"), "fallback", en), "具体错误");
});

test("身份域视图只读汇总策略，归档域禁止新建会话", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const zh = __i18nTest.translateFor("zh");
	const view = __workspaceTest.workspaceDomainView({
		id: "core-secrets",
		label: "User core secrets",
		description: "Sensitive material",
		tools: { allow: [], deny: ["device_delegate", "schedule_create"] },
		autoMemory: false,
		archived: false,
	}, zh);
	assert.equal(view.label, "User core secrets");
	assert.equal(view.description, "Sensitive material");
	assert.equal(view.autoMemoryLabel, "关闭");
	assert.equal(view.archived, false);
	assert.equal(view.canCreateSession, true);
	assert.match(view.toolsLabel, /禁止/);
	assert.match(view.toolsLabel, /device_delegate/);
	for (const removed of [
		"defaultModeLabel",
		"allowedModesLabel",
		"agentPreset",
		"permissionPreset",
		"approvalPolicyLabel",
		"workspaceRootsLabel",
	]) {
		assert.equal(removed in view, false, "旧策略字段不再展示: " + removed);
	}

	const minimal = __workspaceTest.workspaceDomainView({ id: "oss-code" }, zh);
	assert.equal(minimal.label, "oss-code");
	assert.equal(minimal.autoMemoryLabel, "开启");
	assert.equal(minimal.canCreateSession, true);

	const card = __workspaceTest.WorkspaceDomainCard({ domain: view, isDefault: true, t: zh });
	const strings = collectStrings(card);
	for (const expected of [
		"User core secrets",
		"core-secrets",
		"默认域",
		"关闭",
		"工具限制",
		"在该域新建会话",
	]) {
		assert.ok(strings.includes(expected), "域卡片应包含 " + expected);
	}
	const elements = collectElements(card);
	const inputs = elements.filter((element) => element.type === "input");
	assert.equal(inputs.length, 1, "域卡片只应有工作目录输入框");
	assert.equal(inputs[0].props.placeholder, "例如 /home/polaris/project");
	assert.equal(elements.some((element) => element.type === "select"), false, "域策略不应有可编辑下拉框");
	const buttons = elements.filter((element) => element.type === "button");
	assert.equal(buttons.length, 1);
	assert.equal(buttons[0].props.children, "在该域新建会话");
	assert.equal(buttons[0].props.disabled, false);

	const archived = __workspaceTest.workspaceDomainView({
		id: "core-secrets",
		label: "User core secrets",
		archived: true,
	}, zh);
	assert.equal(archived.canCreateSession, false);
	const archivedCard = __workspaceTest.WorkspaceDomainCard({ domain: archived, isDefault: false, t: zh });
	const archivedStrings = collectStrings(archivedCard);
	assert.ok(archivedStrings.includes("已归档的域不能新建会话。"));
	const archivedButtons = collectElements(archivedCard).filter((element) => element.type === "button");
	assert.equal(archivedButtons[0].props.disabled, true);
});

test("身份域列表状态与过滤选项安全回退", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const zh = __i18nTest.translateFor("zh");
	const { workspaceDomainListState, workspaceDomainOptions } = __workspaceTest;

	assert.equal(workspaceDomainListState({ loaded: false, loading: true }).mode, "loading");
	assert.equal(workspaceDomainListState({ loaded: false, loading: false, error: "" }).mode, "loading");
	assert.equal(workspaceDomainListState({ loaded: false, error: "bad" }).mode, "error");
	assert.equal(workspaceDomainListState({ loaded: true, domains: [] }).mode, "empty");
	assert.equal(workspaceDomainListState({ forbidden: true, domains: [{ id: "default" }] }).mode, "forbidden");
	assert.equal(workspaceDomainListState({ loaded: true, domains: "bad" }).mode, "empty");
	assert.equal(workspaceDomainListState().mode, "loading");
	const listed = workspaceDomainListState({
		loaded: true,
		domains: [{ id: "default" }, { id: "oss-code" }],
		defaultDomainId: "oss-code",
	});
	assert.equal(listed.mode, "list");
	assert.equal(listed.defaultDomainId, "oss-code");
	assert.equal(listed.domains.length, 2);

	const options = workspaceDomainOptions([
		{ id: "oss-code", label: "Open-source code" },
		{ id: "", label: "invalid" },
		{ id: "oss-code", label: "duplicate" },
		{ id: "closed-core", label: "" },
	], zh);
	assert.deepEqual(options.map((option) => option.id), ["", "oss-code", "closed-core"]);
	assert.equal(options[0].label, "全部身份域");
	assert.equal(options[1].label, "Open-source code · oss-code");
	assert.equal(options[2].label, "closed-core");
});

test("工作区域过滤默认 allDomains=1，选中域时带 domainId", async () => {
	const { __workspaceTest } = await loadClientModule();
	const {
		workspaceDomainFilterQuery,
		workspaceDomainScopeBody,
		workspaceUsageUrl,
		workspaceUsageStreamUrl,
		workspaceEpisodeListUrl,
	} = __workspaceTest;

	assert.equal(workspaceDomainFilterQuery(""), "allDomains=1");
	assert.equal(workspaceDomainFilterQuery("   "), "allDomains=1");
	assert.equal(workspaceDomainFilterQuery("core-secrets"), "domainId=core-secrets");
	assert.equal(
		workspaceUsageUrl("s 1", ""),
		"/_astronexus/permissions/usage?sessionId=s%201&limit=100&allDomains=1",
	);
	assert.equal(
		workspaceUsageUrl("s1", "oss-code"),
		"/_astronexus/permissions/usage?sessionId=s1&limit=100&domainId=oss-code",
	);
	assert.equal(
		workspaceUsageStreamUrl("s1", ""),
		"/_astronexus/permissions/stream?sessionId=s1&limit=100&allDomains=1",
	);
	assert.equal(
		workspaceEpisodeListUrl("", null),
		"/_astronexus/memory/episode/list?limit=50&includeForgotten=1&allDomains=1",
	);
	assert.equal(
		workspaceEpisodeListUrl("core-secrets", 42),
		"/_astronexus/memory/episode/list?limit=50&includeForgotten=1&domainId=core-secrets&beforeId=42",
	);
	assert.deepEqual(workspaceDomainScopeBody(""), { allDomains: true });
	assert.deepEqual(workspaceDomainScopeBody("oss-code"), { domainId: "oss-code" });
});

test("新建域会话只提交 domainId 与可选 cwd，并映射错误", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const {
		workspaceDomainSessionBody,
		workspaceCreateDomainSession,
		workspaceDomainCreateErrorMessage,
	} = module.__workspaceTest;

	assert.deepEqual(
		workspaceDomainSessionBody(" core-secrets ", " /srv/secrets "),
		{ domainId: "core-secrets", cwd: "/srv/secrets" },
	);
	assert.deepEqual(workspaceDomainSessionBody("oss-code", "   "), { domainId: "oss-code" });
	assert.throws(() => workspaceDomainSessionBody("  ", "", zh), /缺少身份域 ID/);

	const previousFetch = globalThis.fetch;
	const calls = [];
	try {
		globalThis.fetch = async (url, options) => {
			calls.push({ url, options });
			return {
				ok: true,
				status: 200,
				async json() {
					return { ok: true, sessionId: "session-1", domainId: "core-secrets" };
				},
			};
		};
		const created = await workspaceCreateDomainSession("core-secrets", "", zh);
		assert.deepEqual(created, { sessionId: "session-1", domainId: "core-secrets" });
		assert.equal(calls.length, 1);
		assert.equal(calls[0].url, "/_astronexus/domains/sessions");
		assert.equal(calls[0].options.method, "POST");
		assert.equal(calls[0].options.credentials, "same-origin");
		assert.equal(calls[0].options.headers["Content-Type"], "application/json");
		assert.deepEqual(JSON.parse(calls[0].options.body), { domainId: "core-secrets" });

		globalThis.fetch = async () => ({
			ok: false,
			status: 409,
			async json() {
				return {
					ok: false,
					error: { message: "domain is archived", code: "DOMAIN_ARCHIVED" },
				};
			},
		});
		await assert.rejects(workspaceCreateDomainSession("core-secrets", "", zh), (error) => {
			assert.equal(error.status, 409);
			assert.equal(error.code, "DOMAIN_ARCHIVED");
			assert.match(workspaceDomainCreateErrorMessage(error, zh), /已归档/);
			return true;
		});
	} finally {
		if (previousFetch === undefined) delete globalThis.fetch;
		else globalThis.fetch = previousFetch;
	}

	assert.match(workspaceDomainCreateErrorMessage({ status: 401 }, zh), /登录/);
	assert.match(workspaceDomainCreateErrorMessage({ status: 403 }, zh), /owner/);
	assert.match(
		workspaceDomainCreateErrorMessage({ status: 503, code: "DOMAIN_OPS_UNAVAILABLE" }, zh),
		/不可用/,
	);
	assert.equal(workspaceDomainCreateErrorMessage(new Error("具体错误"), zh), "具体错误");
});

test("工作区导航包含身份域标签，域面板渲染加载态与只读说明", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const tree = module.__workspaceTest.WorkspaceSection({ t: zh });
	const elements = collectElements(tree);
	const nav = elements.find((element) => element.props.className === "astronexus-ws-nav");
	assert.ok(nav, "工作区缺少页签导航");
	assert.ok(
		nav.props.children.some((item) => item.props.children === "身份域"),
		"工作区导航应包含身份域标签",
	);

	const panel = module.__workspaceTest.WorkspaceDomainsPanel({ t: zh });
	const panelStrings = collectStrings(panel);
	assert.ok(panelStrings.includes("身份域由 owner 管理；点击一行查看或编辑。"));
	assert.ok(panelStrings.includes("正在加载身份域…"));
	assert.equal(panelStrings.some((text) => text.startsWith("workspace.")), false);

	const list = module.__workspaceTest.WorkspaceDomainList({
		domains: [
			module.__workspaceTest.workspaceDomainView({ id: "oss-code", label: "Open-source code" }, zh),
			module.__workspaceTest.workspaceDomainView({
				id: "core-secrets",
				label: "User core secrets",
				archived: true,
			}, zh),
		],
		defaultDomainId: "oss-code",
		t: zh,
	});
	const cards = collectElements(list).filter(
		(element) => element.type === module.__workspaceTest.WorkspaceDomainCard,
	);
	assert.equal(cards.length, 2);
	const openSource = cards.find((element) => element.props.domain.id === "oss-code");
	const secrets = cards.find((element) => element.props.domain.id === "core-secrets");
	assert.equal(openSource.props.domain.label, "Open-source code");
	assert.equal(openSource.props.isDefault, true);
	assert.equal(secrets.props.domain.archived, true);
	assert.equal(secrets.props.isDefault, false);
});

test("权限使用与记忆片段展示身份域列", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const { workspaceUsageView, workspaceEpisodeView, WorkspaceUsageCard, WorkspaceEpisodeCard } = module.__workspaceTest;

	const usage = workspaceUsageView({
		usageId: "u1",
		domainId: "core-secrets",
		capability: "dsh.tool.bash",
		kind: "permanent",
		source: "wait",
		usedAt: 1766000000000,
	}, zh);
	assert.equal(usage.domainId, "core-secrets");
	const usageCard = WorkspaceUsageCard({ usage, t: zh });
	const usageStrings = collectStrings(usageCard);
	assert.ok(usageStrings.includes("身份域"));
	assert.ok(usageStrings.includes("core-secrets"));

	const episode = workspaceEpisodeView({
		episodeId: 7,
		domainId: "oss-code",
		sessionId: "s1",
		turn: 2,
		transcript: [],
		source: "human",
		visibility: "project",
		startedAt: 1_000,
		endedAt: 2_000,
		reflectedAt: null,
		attempts: 0,
		lifecycle: "active",
		forgottenAt: null,
	}, zh);
	assert.equal(episode.domainId, "oss-code");
	const episodeCard = WorkspaceEpisodeCard({
		episode,
		confirming: false,
		busy: false,
		reason: "",
		onReasonChange: () => {},
		onAskForget: () => {},
		onCancelForget: () => {},
		onConfirmForget: () => {},
		t: zh,
	});
	const episodeStrings = collectStrings(episodeCard);
	assert.ok(episodeStrings.includes("身份域"));
	assert.ok(episodeStrings.includes("oss-code"));
});

test("身份域卡片与过滤在 en 字典下输出英文且不出现原始 key", async () => {
	const module = await loadClientModule();
	const en = module.__i18nTest.translateFor("en");
	const { workspaceDomainView, WorkspaceDomainCard, WorkspaceDomainFilter } = module.__workspaceTest;
	const view = workspaceDomainView({
		id: "oss-code",
		label: "Open-source code",
		autoMemory: true,
	}, en);
	const card = WorkspaceDomainCard({ domain: view, isDefault: true, t: en });
	const strings = collectStrings(card);
	for (const expected of [
		"Open-source code",
		"Enabled",
		"Default",
		"New session in domain",
	]) {
		assert.ok(strings.includes(expected), "英文域卡片应包含 " + expected);
	}
	for (const chinese of ["身份域", "默认域", "在该域新建会话", "从不询问"]) {
		assert.equal(strings.includes(chinese), false, "英文域卡片不应出现 " + chinese);
	}
	const filter = WorkspaceDomainFilter({
		domains: [{ id: "oss-code", label: "Open-source code" }],
		value: "",
		onChange: () => {},
		t: en,
	});
	const filterStrings = collectStrings(filter);
	assert.ok(filterStrings.includes("All domains"));
	assert.ok(filterStrings.includes("Open-source code · oss-code"));
	assert.equal(filterStrings.some((text) => text.startsWith("workspace.")), false);
});

test("工作区列表行只展示摘要，详情页用返回按钮回到列表", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const {
		workspaceUsageView,
		workspaceEpisodeView,
		workspaceDomainView,
		WorkspaceUsageRow,
		WorkspaceEpisodeRow,
		BigWorkspaceRow,
		WorkspaceDomainRow,
		WorkspaceDetailHeader,
	} = module.__workspaceTest;

	const usage = workspaceUsageView({
		usageId: "u1",
		capability: "dsh.tool.bash",
		kind: "permanent",
		source: "wait",
		usedAt: 1766000000000,
		deviceId: "laptop",
	}, zh);
	let opened = false;
	const usageRow = WorkspaceUsageRow({ usage, onOpen: () => { opened = true; }, t: zh });
	const usageStrings = collectStrings(usageRow);
	assert.ok(usageStrings.includes("dsh.tool.bash"));
	assert.ok(usageStrings.some((text) => text.includes("laptop")));
	assert.equal(usageStrings.includes("u1"), false, "列表行不应展示完整详情字段");
	collectElements(usageRow).find((element) => element.props.className === "astronexus-ws-row").props.onClick();
	assert.equal(opened, true);

	const episode = workspaceEpisodeView({
		episodeId: 7,
		sessionId: "s1",
		turn: 2,
		transcript: [{ role: "user", text: "你好", seq: 1 }],
		source: "human",
		visibility: "project",
		startedAt: 1_000,
		endedAt: 2_000,
		reflectedAt: null,
		attempts: 0,
		lifecycle: "active",
		forgottenAt: null,
	}, zh);
	const episodeRow = WorkspaceEpisodeRow({ episode, onOpen: () => {}, t: zh });
	const episodeStrings = collectStrings(episodeRow);
	assert.ok(episodeStrings.includes("会话 s1 · 第 2 轮"));
	assert.equal(episodeStrings.includes("你好"), false, "列表行不应展开对话内容");

	const workspace = {
		version: 2,
		workspaceId: "ws-1",
		name: "acme",
		cloudRoots: ["/workspace"],
		roots: [{ device: "pc", path: "/srv/api", role: "primary", mode: "rw", name: "api" }],
		tools: { allow: ["read"], deny: ["bash"] },
		permissionPreset: "workspace-write",
		approvalPolicy: "ask",
		archived: false,
	};
	const workspaceRow = BigWorkspaceRow({ workspace, isDefault: true, onOpen: () => {}, t: zh });
	const workspaceStrings = collectStrings(workspaceRow);
	assert.ok(workspaceStrings.includes("acme"));
	assert.ok(workspaceStrings.some((text) => text.includes("2 个目录")));
	assert.equal(workspaceStrings.includes("/srv/api"), false, "列表行不应展示根目录明细");
	assert.equal(workspaceStrings.includes("allow: read; deny: bash"), false);

	const domain = workspaceDomainView({
		id: "oss-code",
		label: "Open-source code",
		autoMemory: true,
		tools: { allow: ["read"], deny: ["bash"] },
	}, zh);
	const domainRow = WorkspaceDomainRow({
		domain,
		isDefault: true,
		onOpen: () => {},
		t: zh,
	});
	const domainStrings = collectStrings(domainRow);
	assert.ok(domainStrings.some((text) => text.includes("Open-source code")));
	assert.equal(domainStrings.includes("允许"), false, "列表行不应展示工具限制明细");

	let back = false;
	const header = WorkspaceDetailHeader({
		title: "权限使用详情",
		onBack: () => { back = true; },
		t: zh,
	});
	assert.ok(collectStrings(header).includes("返回列表"));
	collectElements(header).find((element) => element.props.className === "astronexus-ws-btn").props.onClick();
	assert.equal(back, true);
});

test("身份域视图和编辑器表单保留可编辑字段", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const {
		workspaceDomainView,
		workspaceDomainEditorBody,
		WorkspaceDomainEditor,
	} = module.__workspaceTest;
	const view = workspaceDomainView({
		id: "research",
		label: "Research",
		description: "Long-running research",
		tools: { allow: ["memory_search"], deny: ["experience_search"] },
		autoMemory: false,
	}, zh);
	assert.equal(view.autoMemory, false);
	assert.deepEqual(view.allowTools, ["memory_search"]);
	assert.deepEqual(view.denyTools, ["experience_search"]);

	const body = workspaceDomainEditorBody({
		id: "research",
		label: "Research",
		description: "Long-running research",
		allowTools: "memory_search, experience_search",
		denyTools: "",
		autoMemory: false,
	}, zh);
	assert.deepEqual(body, {
		id: "research",
		label: "Research",
		description: "Long-running research",
		tools: { allow: ["memory_search", "experience_search"], deny: [] },
		autoMemory: false,
	});
	const editor = WorkspaceDomainEditor({
		mode: "edit",
		domain: view,
		onCancel: () => {},
		onSaved: () => {},
		t: zh,
	});
	const editorStrings = collectStrings(editor);
	for (const label of ["ID", "名称", "描述", "允许工具（逗号分隔）", "禁止工具（逗号分隔）", "自动记忆"]) {
		assert.ok(editorStrings.includes(label), "编辑器缺少 " + label);
	}
});

test("大工作区创建表单默认折叠，只显示创建按钮", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const form = module.__workspaceTest.BigWorkspaceCreateForm({ t: zh });
	const strings = collectStrings(form);
	assert.ok(strings.includes("新建大工作区"));
	assert.equal(strings.includes("名称"), false);
	assert.equal(strings.includes("云端目录（每行一个绝对路径）"), false);
});

test("大工作区创建请求只提交手动选择的云端目录，并检查基目录", async () => {
	const { __workspaceTest, __i18nTest } = await loadClientModule();
	const zh = __i18nTest.translateFor("zh");
	const en = __i18nTest.translateFor("en");
	assert.deepEqual(__workspaceTest.bigWorkspaceCreateBody("  Workspace  ", "  /workspace/demo  ", zh), {
		name: "Workspace",
		cloudRootMode: "manual",
		cloudRoots: ["/workspace/demo"],
	});
	assert.throws(() => __workspaceTest.bigWorkspaceCreateBody("Workspace", "", zh), /必填/);
	assert.throws(() => __workspaceTest.bigWorkspaceCreateBody("", "/workspace", en), /required/i);
	assert.equal(__workspaceTest.cloudRootPathWithinBase("/base/demo", "/base"), true);
	assert.equal(__workspaceTest.cloudRootPathWithinBase("/base", "/base/"), true);
	assert.equal(__workspaceTest.cloudRootPathWithinBase("/base-other/demo", "/base"), false);
});

test("身份域 i18n 键在 zh/en 完整且不回退原始 key", async () => {
	const { __i18nTest } = await loadClientModule();
	const { dictionaries, translateFor } = __i18nTest;
	const keys = Object.keys(dictionaries.zh).filter((key) =>
		key.startsWith("workspace.domains.")
		|| key === "workspace.tab.domains"
		|| key === "workspace.filter.domain.label"
		|| key === "workspace.filter.allDomains"
		|| key === "workspace.usage.meta.domain"
		|| key === "workspace.episode.meta.domain");
	assert.ok(keys.length > 30, "身份域字典应覆盖新界面文案");
	for (const key of keys) {
		assert.equal(typeof dictionaries.en[key], "string", key + " 缺少英文文案");
		for (const locale of ["zh", "en"]) {
			const text = translateFor(locale)(key);
			assert.notEqual(text, key, locale + " 不应回退原始 key: " + key);
			assert.notEqual(text, "—", locale + " 缺少文案: " + key);
		}
	}
	assert.equal(translateFor("zh")("workspace.tab.domains"), "身份域");
	assert.equal(translateFor("en")("workspace.tab.domains"), "Domains");
	assert.equal(translateFor("zh")("workspace.domains.newSession"), "在该域新建会话");
	assert.equal(translateFor("en")("workspace.domains.newSession"), "New session in domain");
	assert.equal(
		translateFor("zh")("workspace.domains.createdSession", { sessionId: "s1" }),
		"已创建会话：s1",
	);
	assert.equal(
		translateFor("en")("workspace.domains.createdSession", { sessionId: "s1" }),
		"Created session: s1",
	);
});
