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
			assert.ok(module.__permissionsTest, "client.js did not export __permissionsTest");
			assert.ok(module.__i18nTest, "client.js did not export __i18nTest");
			return Object.freeze({ ...module.__permissionsTest, __i18nTest: module.__i18nTest });
		})();
	}
	return modulePromise;
}

function fakeNotification(permission, requestPermission) {
	const ctor = function FakeNotification() {};
	ctor.permission = permission;
	ctor.requestPermission = requestPermission || (() => Promise.resolve(permission));
	return ctor;
}

test("权限判断：granted 通知、default 请求、denied/不支持时跳过", async () => {
	const { permissionNotificationPermission, permissionNotificationDecision } = await loadClientModule();

	assert.equal(permissionNotificationPermission(undefined), "unsupported");
	assert.equal(permissionNotificationPermission(null), "unsupported");
	assert.equal(permissionNotificationPermission("bad"), "unsupported");
	assert.equal(permissionNotificationPermission({ permission: "other" }), "unsupported");
	assert.equal(permissionNotificationPermission(fakeNotification("granted")), "granted");
	assert.equal(permissionNotificationPermission({ permission: "default" }), "default");

	assert.equal(permissionNotificationDecision(fakeNotification("granted")), "notify");
	assert.equal(permissionNotificationDecision(fakeNotification("default")), "request");
	assert.equal(permissionNotificationDecision(fakeNotification("denied")), "skip");
	assert.equal(permissionNotificationDecision(undefined), "skip");
});

test("按 requestId 去重：只返回新的 pending，已见集合不被修改", async () => {
	const { permissionNewPending } = await loadClientModule();
	const seen = new Set(["r1"]);
	const pending = [
		{ requestId: "r1", deviceId: "d1" },
		{ requestId: " r2 ", deviceId: "d2" },
		{ requestId: "r2", deviceId: "duplicate" },
		{ requestId: "", deviceId: "blank" },
		{ deviceId: "missing-id" },
		null,
		"bad",
	];

	const first = permissionNewPending(seen, pending);
	assert.deepEqual(first.fresh, [{ requestId: " r2 ", deviceId: "d2" }]);
	assert.deepEqual([...seen], ["r1"], "输入集合不应被修改");
	assert.deepEqual([...first.seen].sort(), ["r1", "r2"]);

	const second = permissionNewPending(first.seen, pending);
	assert.deepEqual(second.fresh, []);
	assert.deepEqual([...second.seen].sort(), ["r1", "r2"]);

	assert.deepEqual(permissionNewPending(null, null).fresh, []);
	assert.deepEqual(permissionNewPending(undefined, [{ requestId: "r3" }]).fresh, [{ requestId: "r3" }]);
});

test("通知内容包含设备、能力和意图摘要，并截断超长文本", async () => {
	const { permissionNotificationContent } = await loadClientModule();

	const content = permissionNotificationContent({
		requestId: "r1",
		deviceId: "client-01",
		capability: "dsh.tool.bash",
		intent: { what: "运行数据库迁移\n并校验结果" },
	});
	assert.equal(content.title, "AstroNexus 审批");
	assert.match(content.body, /client-01/);
	assert.match(content.body, /dsh\.tool\.bash/);
	assert.match(content.body, /运行数据库迁移 并校验结果/);

	const fallback = permissionNotificationContent(null);
	assert.equal(fallback.title, "AstroNexus 审批");
	assert.match(fallback.body, /未知设备/);
	assert.match(fallback.body, /未知能力/);

	const longWhat = "迁移".repeat(200);
	const long = permissionNotificationContent({
		deviceId: "d".repeat(200),
		capability: "c".repeat(200),
		intent: { what: longWhat },
	});
	assert.ok(Array.from(long.body).length < 200, "通知正文应被截断");
	assert.match(long.body, /…/);
	assert.ok(!long.body.includes("\n"));
});

test("通知计划：新 pending 且授权时生成通知；未授权或已见时跳过但记录已见", async () => {
	const { permissionNotificationPlan } = await loadClientModule();
	const granted = fakeNotification("granted");
	const defaulted = fakeNotification("default");
	const denied = fakeNotification("denied");
	const pending = [
		{ requestId: "r1", deviceId: "d1", capability: "cap1", intent: { what: "做一" } },
		{ requestId: "r2", deviceId: "d2", capability: "cap2", intent: { what: "做二" } },
	];

	const first = permissionNotificationPlan({ notification: granted, seen: new Set(), pending });
	assert.equal(first.decision, "notify");
	assert.equal(first.notifications.length, 2);
	assert.deepEqual(first.notifications.map((item) => item.requestId), ["r1", "r2"]);
	assert.match(first.notifications[0].title, /AstroNexus 审批/);
	assert.match(first.notifications[0].body, /d1/);
	assert.match(first.notifications[0].body, /做一/);

	const repeated = permissionNotificationPlan({
		notification: granted,
		seen: first.seen,
		pending: [...pending, { requestId: "r3", deviceId: "d3", capability: "cap3" }],
	});
	assert.deepEqual(repeated.notifications.map((item) => item.requestId), ["r3"]);

	// 未授权：静默跳过，仍把 pending 记为已见，之后授权不会补弹旧请求。
	const blocked = permissionNotificationPlan({ notification: denied, seen: new Set(), pending });
	assert.equal(blocked.decision, "skip");
	assert.deepEqual(blocked.notifications, []);
	assert.deepEqual([...blocked.seen].sort(), ["r1", "r2"]);
	const afterGrant = permissionNotificationPlan({
		notification: granted,
		seen: blocked.seen,
		pending,
	});
	assert.deepEqual(afterGrant.notifications, []);

	// 浏览器不支持 Notification：静默跳过且不抛错。
	const unsupported = permissionNotificationPlan({ notification: undefined, seen: new Set(), pending });
	assert.equal(unsupported.decision, "skip");
	assert.deepEqual(unsupported.notifications, []);

	// 权限待定：只标记需要请求权限，不在无用户手势时自动弹通知。
	const pendingPermission = permissionNotificationPlan({ notification: defaulted, seen: [], pending });
	assert.equal(pendingPermission.decision, "request");
	assert.deepEqual(pendingPermission.notifications, []);
	assert.deepEqual([...pendingPermission.seen].sort(), ["r1", "r2"]);
});

test("通知内容与计划在 en 字典下使用英文标题和正文", async () => {
	const { permissionNotificationContent, permissionNotificationPlan, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");

	const content = permissionNotificationContent({
		requestId: "r1",
		deviceId: "client-01",
		capability: "dsh.tool.bash",
		intent: { what: "run migrations" },
	}, en);
	assert.equal(content.title, "AstroNexus approval");
	assert.equal(content.body, "Device client-01 requests dsh.tool.bash: run migrations");

	const fallback = permissionNotificationContent(null, en);
	assert.equal(fallback.title, "AstroNexus approval");
	assert.equal(fallback.body, "Device Unknown device requests Unknown capability");
	assert.equal(en("missing.key"), "—");

	const granted = fakeNotification("granted");
	const plan = permissionNotificationPlan({
		notification: granted,
		seen: new Set(),
		pending: [{ requestId: "r1", deviceId: "d1", capability: "cap1" }],
	}, en);
	assert.equal(plan.decision, "notify");
	assert.equal(plan.notifications.length, 1);
	assert.equal(plan.notifications[0].title, "AstroNexus approval");
	assert.equal(plan.notifications[0].body, "Device d1 requests cap1");
});
