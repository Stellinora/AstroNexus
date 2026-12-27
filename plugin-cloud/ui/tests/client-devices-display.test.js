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
				if (id === "react") return {};
				throw new Error("unexpected require from client.js: " + id);
			});
			assert.ok(module.__devicesTest, "client.js did not export __devicesTest");
			assert.ok(Object.isFrozen(module.__devicesTest), "device test helper surface must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

test("设备列表状态区分加载、错误、空态、无权限和正常列表", async () => {
	const module = await loadClientModule();
	const { deviceListState } = module.__devicesTest;

	assert.equal(deviceListState({ loaded: false, loading: true }).mode, "loading");
	assert.equal(deviceListState({ loaded: false, loading: false, error: "" }).mode, "loading");
	assert.equal(deviceListState({ loaded: false, loading: false, error: "读取失败" }).mode, "error");
	assert.equal(deviceListState({ loaded: true, devices: [] }).mode, "empty");
	assert.equal(deviceListState({ loaded: true, devices: [], error: "刷新失败" }).mode, "empty");
	assert.equal(deviceListState({ loaded: true, forbidden: true, devices: [{ agentId: "d1" }] }).mode, "forbidden");
	assert.equal(deviceListState({ loaded: true, devices: [{ agentId: "d1" }] }).mode, "list");
	assert.equal(deviceListState({ loaded: true, devices: "bad" }).mode, "empty");
	assert.equal(deviceListState().mode, "loading");
});

test("设备摘要只展示安全元数据，不包含 raw token、哈希或未知凭据字段", async () => {
	const module = await loadClientModule();
	const { deviceView } = module.__devicesTest;

	const device = {
		agentId: "device-1",
		label: '<img src=x onerror="alert(1)">',
		kind: "dsh",
		status: "active",
		source: "paired",
		online: true,
		health: { status: "busy", taskId: "task-42", at: 1766000000000, version: "runner-2" },
		version: "runner-2",
		lastSeenAt: 1766000000000,
		createdAt: 1766000000000,
		allow: ["shell", "notify"],
		declared: ["shell"],
		tokens: [
			{
				state: "active",
				createdAt: 1,
				expiresAt: null,
				lastUsedAt: null,
				expired: false,
				token: "SECRET-TOKEN",
				token_hash: "SECRET-HASH",
			},
			{ state: "pending", createdAt: 2, expiresAt: 3, lastUsedAt: null, expired: false, token: "SECRET-PENDING" },
			{ state: "revoked", createdAt: 4, expiresAt: null, lastUsedAt: null, expired: true },
		],
		rotationPending: false,
		rotationRequestedAt: null,
		token: "SECRET-TOKEN",
		token_hash: "SECRET-HASH",
		hash: "SECRET-HASH",
	};
	const view = deviceView(device);

	assert.equal(view.kindLabel, "DSH（当前 runner）");
	assert.equal(view.statusLabel, "生效");
	assert.equal(view.onlineLabel, "在线");
	assert.equal(view.sourceLabel, "配对");
	assert.equal(view.healthLabel, "忙碌");
	assert.equal(view.healthDetail, "任务 task-42");
	assert.equal(view.version, "runner-2");
	assert.equal(view.capabilities, "shell、notify");
	assert.equal(view.declared, "shell");
	assert.equal(view.tokenSummary, "生效 1 / 待轮换 1 / 已吊销 1");
	assert.equal(view.rotationState, "未请求");
	assert.equal(view.canRotate, true);
	assert.equal(view.canRevoke, true);
	assert.ok(view.label.includes("<img src=x onerror"), "标签文本应按原样展示供 React 转义");

	const serialized = JSON.stringify(view);
	for (const secret of ["SECRET-TOKEN", "SECRET-PENDING", "SECRET-HASH", "token_hash"]) {
		assert.equal(serialized.includes(secret), false, "设备摘要不得泄露 " + secret);
	}

	const revoked = deviceView({
		...device,
		status: "revoked",
		online: false,
		revokedAt: 1766000001000,
		revokeReason: "lost",
	});
	assert.equal(revoked.statusLabel, "已吊销");
	assert.equal(revoked.onlineLabel, "离线");
	assert.equal(revoked.healthLabel, "无健康上报");
	assert.equal(revoked.canRevoke, false);
	assert.equal(revoked.canRotate, false);
	assert.equal(revoked.revokeReason, "lost");

	const rotating = deviceView({ ...device, rotationRequestedAt: 1766000000500 });
	assert.equal(rotating.rotationState, "已请求轮换");
	assert.equal(rotating.canRotate, false);

	const legacy = deviceView({
		agentId: "client-old",
		label: "Old",
		kind: "device",
		status: "active",
		source: "static",
		online: false,
	});
	assert.equal(legacy.kindLegacy, true);
	assert.match(legacy.kindLabel, /旧 device/);
	assert.equal(legacy.sourceLabel, "静态导入");
	assert.equal(legacy.onlineLabel, "离线");
});

test("配对请求默认省略 kind，只有显式旧身份才发送 device", async () => {
	const module = await loadClientModule();
	const {
		DEVICE_LABEL_MAX,
		devicePairRequest,
		deviceRenameRequest,
		deviceRevokeRequest,
		deviceRotateRequest,
	} = module.__devicesTest;

	assert.deepEqual(devicePairRequest({ label: "  Pixel  " }), { label: "Pixel" });
	assert.deepEqual(devicePairRequest({ label: "Pixel", legacyKind: false }), { label: "Pixel" });
	assert.deepEqual(devicePairRequest({ label: "Pixel", legacyKind: true }), { label: "Pixel", kind: "device" });
	assert.throws(() => devicePairRequest({ label: "   " }), /设备名称不能为空/);
	assert.throws(() => devicePairRequest({ label: "x".repeat(DEVICE_LABEL_MAX + 1) }), /不能超过/);
	assert.deepEqual(devicePairRequest({ label: "x".repeat(DEVICE_LABEL_MAX) }), {
		label: "x".repeat(DEVICE_LABEL_MAX),
	});

	assert.deepEqual(deviceRenameRequest(" device-1 ", "  New name "), { agentId: "device-1", label: "New name" });
	assert.throws(() => deviceRenameRequest("device-1", " "), /设备名称不能为空/);
	assert.throws(() => deviceRenameRequest("", "Name"), /缺少设备 ID/);
	assert.deepEqual(deviceRevokeRequest("device-1"), { agentId: "device-1" });
	assert.deepEqual(deviceRotateRequest("device-1"), { agentId: "device-1" });
	assert.throws(() => deviceRevokeRequest(" "), /缺少设备 ID/);
	assert.throws(() => deviceRotateRequest(undefined), /缺少设备 ID/);
});

test("配对码展示模型包含代码、过期时间和所处 kind 标识", async () => {
	const module = await loadClientModule();
	const { devicePairingView } = module.__devicesTest;

	const view = devicePairingView({
		code: "one-time-code",
		expiresAt: 1766000060000,
		kind: "dsh",
		label: "Pixel",
		agentId: null,
	});
	assert.equal(view.code, "one-time-code");
	assert.notEqual(view.expiresAt, "—");
	assert.equal(view.label, "Pixel");
	assert.equal(view.kindLabel, "DSH（当前 runner）");
	assert.equal(view.agentId, "");

	const legacy = devicePairingView({ code: "legacy-code", kind: "device" });
	assert.equal(legacy.kindLabel, "旧 device 身份（兼容）");
	assert.equal(legacy.label, "未命名设备");
});

test("客户端插件把设备管理注册到标准 settings.section 插槽并注入设备样式", async () => {
	const module = await loadClientModule();
	const previousDocument = globalThis.document;
	const previousMutationObserver = globalThis.MutationObserver;
	const created = [];
	const registrations = [];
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
		const devices = registrations.find((entry) => entry.options.name === "settings.section");
		assert.ok(devices, "settings.section 注册缺失");
		assert.equal(devices.options.id, "astronexus-devices");
		assert.equal(devices.options.label, "设备管理");
		assert.equal(devices.options.order, 30);
		assert.equal(typeof devices.component, "function");
		assert.ok(registrations.some((entry) => entry.options.id === "astronexus-permissions"), "原有权限面板注册应保留");
		const permissions = registrations.find((entry) => entry.options.id === "astronexus-permissions");
		assert.equal(permissions.options.name, "conversation.session.panel.section");
		assert.equal(permissions.options.label, "权限");
		assert.equal(permissions.options.order, 300);
		const style = created.find((element) => element.dataset.plugin === "@astronexus/dsh-plugin-ui");
		assert.ok(style, "应注入客户端样式");
		assert.match(style.textContent, /\.astronexus-device-root/);
		assert.match(style.textContent, /\.astronexus-perm-root/);
		assert.ok(effects.length > 0, "样式与监听应注册到插件 effect 生命周期");
	} finally {
		if (previousDocument === undefined) delete globalThis.document;
		else globalThis.document = previousDocument;
		if (previousMutationObserver === undefined) delete globalThis.MutationObserver;
		else globalThis.MutationObserver = previousMutationObserver;
	}
});

test("设备 SSE 快照更新只接受成功列表并保留在线状态更新", async () => {
	const module = await loadClientModule();
	const { deviceStreamUpdate, deviceListState, deviceView } = module.__devicesTest;

	assert.equal(deviceStreamUpdate(null), null);
	assert.equal(deviceStreamUpdate({ ok: false, devices: [] }), null);
	assert.equal(deviceStreamUpdate({ ok: true, devices: "bad" }), null);

	const offline = deviceStreamUpdate({
		ok: true,
		devices: [{ agentId: "client1", label: "主设备", kind: "dsh", status: "active", online: false }],
	});
	assert.ok(offline);
	const state = deviceListState({ loaded: true, devices: offline.devices });
	assert.equal(state.mode, "list");
	assert.equal(deviceView(state.devices[0]).onlineLabel, "离线");

	const online = deviceStreamUpdate({
		ok: true,
		devices: [{ agentId: "client1", label: "主设备", kind: "dsh", status: "active", online: true }],
	});
	assert.equal(deviceView(online.devices[0]).onlineLabel, "在线");
});

test("设备摘要投影路由字段：provider、tool、启用状态、主设备与通告状态", async () => {
	const module = await loadClientModule();
	const { deviceView } = module.__devicesTest;

	const view = deviceView({
		agentId: "client1",
		label: "主设备",
		kind: "dsh",
		status: "active",
		online: true,
		route: {
			agentId: "client1",
			primary: true,
			enabled: true,
			enablement: "enabled",
			providerName: "astronexus-device-client1",
			toolName: "device_delegate_client1",
			requires: ["shell", "notify"],
			online: true,
			effective: ["shell"],
			advertised: true,
		},
	});
	assert.equal(view.route.present, true);
	assert.equal(view.route.primary, true);
	assert.equal(view.route.primaryLabel, "主设备");
	assert.equal(view.route.enablementLabel, "已启用");
	assert.equal(view.route.providerName, "astronexus-device-client1");
	assert.equal(view.route.toolName, "device_delegate_client1");
	assert.equal(view.route.requires, "shell、notify");
	assert.equal(view.route.onlineLabel, "在线");
	assert.equal(view.route.advertised, true);
	assert.equal(view.route.advertisedLabel, "已通告");

	const disabled = deviceView({
		agentId: "client2",
		label: "离线设备",
		kind: "dsh",
		status: "active",
		online: false,
		route: {
			agentId: "client2",
			primary: false,
			enabled: false,
			enablement: "disabled",
			providerName: "",
			toolName: "",
			online: false,
			advertised: false,
		},
	});
	assert.equal(disabled.route.primary, false);
	assert.equal(disabled.route.primaryLabel, "");
	assert.equal(disabled.route.enablementLabel, "已禁用");
	assert.equal(disabled.route.providerName, "—");
	assert.equal(disabled.route.toolName, "—");
	assert.equal(disabled.route.requires, "—");
	assert.equal(disabled.route.onlineLabel, "离线");
	assert.equal(disabled.route.advertisedLabel, "未通告");

	const unconfigured = deviceView({
		agentId: "client3",
		label: "未配置",
		kind: "dsh",
		status: "active",
		route: { agentId: "client3", enablement: "unconfigured", primary: false, online: true, advertised: false },
	});
	assert.equal(unconfigured.route.enablementLabel, "未配置");

	const absent = deviceView({ agentId: "client4", label: "无路由", kind: "dsh", status: "active" });
	assert.equal(absent.route.present, false);
	assert.equal(absent.route.enablementLabel, "未配置");
	assert.equal(absent.route.providerName, "—");
});

test("路由请求体符合 gateway /route 约定且禁用/清除需要确认", async () => {
	const module = await loadClientModule();
	const {
		deviceRouteEnableRequest,
		deviceRoutePrimaryRequest,
		deviceRouteClearRequest,
		deviceRouteConfirmation,
		deviceRouteErrorMessage,
	} = module.__devicesTest;

	assert.deepEqual(deviceRouteEnableRequest(" device-1 ", true), { agentId: "device-1", enabled: true });
	assert.deepEqual(deviceRouteEnableRequest("device-1", false), { agentId: "device-1", enabled: false });
	assert.deepEqual(deviceRoutePrimaryRequest("device-1"), { agentId: "device-1", primary: true });
	assert.deepEqual(deviceRouteClearRequest("device-1"), { agentId: "device-1", clear: true });
	assert.throws(() => deviceRouteEnableRequest(" ", true), /缺少设备 ID/);
	assert.throws(() => deviceRoutePrimaryRequest(""), /缺少设备 ID/);
	assert.throws(() => deviceRouteClearRequest(undefined), /缺少设备 ID/);

	assert.equal(deviceRouteConfirmation("route-disable"), "route-disable");
	assert.equal(deviceRouteConfirmation("route-clear"), "route-clear");
	assert.equal(deviceRouteConfirmation("route-enable"), "");
	assert.equal(deviceRouteConfirmation("route-primary"), "");

	const withStatus = (status, message) => {
		const error = new Error(message || "server");
		error.status = status;
		return error;
	};
	assert.match(deviceRouteErrorMessage(withStatus(400), "x"), /400/);
	assert.match(deviceRouteErrorMessage(withStatus(401), "x"), /登录已失效/);
	assert.match(deviceRouteErrorMessage(withStatus(403), "x"), /owner/);
	assert.match(deviceRouteErrorMessage(withStatus(404), "x"), /设备不存在/);
	assert.match(deviceRouteErrorMessage(withStatus(409, "primary-name-mismatch"), "x"), /primary-name-mismatch/);
	assert.equal(deviceRouteErrorMessage(withStatus(500, "boom"), "备用提示"), "boom");
	assert.equal(deviceRouteErrorMessage(null, "备用提示"), "备用提示");
});
