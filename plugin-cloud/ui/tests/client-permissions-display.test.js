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
			assert.ok(module.__permissionsTest, "client.js did not export __permissionsTest");
			assert.ok(Object.isFrozen(module.__permissionsTest), "test helper surface must be read-only");
			assert.ok(module.__i18nTest, "client.js did not export __i18nTest");
			return Object.freeze({ ...module.__permissionsTest, __i18nTest: module.__i18nTest });
		})();
	}
	return modulePromise;
}

function flattenElementNodes(root) {
	const nodes = [];
	const stack = [root];
	while (stack.length > 0) {
		const current = stack.pop();
		if (current === null || current === undefined || typeof current === "boolean") continue;
		if (Array.isArray(current)) {
			for (const item of current) stack.push(item);
			continue;
		}
		if (typeof current !== "object") continue;
		if (!Object.prototype.hasOwnProperty.call(current, "type")) continue;
		nodes.push(current);
		if (current.props && current.props.children !== undefined) stack.push(current.props.children);
	}
	return nodes;
}

function collectStrings(value, output, seen) {
	if (typeof value === "string") {
		output.push(value);
		return;
	}
	if (value === null || typeof value !== "object") return;
	if (seen.has(value)) return;
	seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, output, seen);
		return;
	}
	for (const child of Object.values(value)) collectStrings(child, output, seen);
}

function renderedStrings(root) {
	const output = [];
	collectStrings(root, output, new WeakSet());
	return output;
}

test("scope 对象和 intent.how 数组按可读文本展示，不被回退值吞掉", async () => {
	const { permissionText } = await loadClientModule();

	const scope = {
		paths: ["/srv/acme-api"],
		commands: ["systemctl restart api"],
		readOnly: false,
	};
	const scopeText = permissionText(scope) || "—";
	assert.notEqual(scopeText, "—");
	assert.match(scopeText, /\/srv\/acme-api/);
	assert.match(scopeText, /systemctl restart api/);
	assert.match(scopeText, /false/);

	const howText = permissionText(["读取日志", "重新部署"]) || "未说明";
	assert.notEqual(howText, "未说明");
	assert.match(howText, /读取日志/);
	assert.match(howText, /重新部署/);
});

test("非字符串 intent 字段不再被当作未说明丢弃", async () => {
	const { permissionText } = await loadClientModule();

	const intent = {
		what: "运行数据库迁移",
		why: 42,
		how: ["备份", "执行迁移", "校验"],
		risk: { level: "high", affected: ["orders", "users"] },
		fallback: false,
	};
	for (const field of ["what", "why", "how", "risk", "fallback"]) {
		const rendered = permissionText(intent[field]) || "未说明";
		assert.notEqual(rendered, "未说明", `intent.${field} 不应回退为“未说明”`);
	}
	assert.match(permissionText(intent.why), /42/);
	assert.match(permissionText(intent.how), /执行迁移/);
	assert.match(permissionText(intent.risk), /high/);
	assert.match(permissionText(intent.risk), /orders/);
	assert.match(permissionText(intent.fallback), /false/);
});

test("空对象和空数组保留内容，普通字符串仍按原文本展示", async () => {
	const { permissionText } = await loadClientModule();

	assert.equal(permissionText({}) || "未说明", "{}");
	assert.equal(permissionText([]) || "未说明", "[]");

	const raw = "https://example.invalid/<script>alert(1)</script> --run";
	assert.equal(permissionText(raw), raw);
	assert.match(
		permissionText({ command: "<img src=x onerror=alert(1)>" }),
		/<img src=x onerror=alert\(1\)>/,
	);
});

test("null/undefined 和未知类型有安全回退且不抛错", async () => {
	const { permissionText } = await loadClientModule();

	assert.equal(permissionText(null), "");
	assert.equal(permissionText(undefined), "");
	assert.equal(permissionText(null) || "未说明", "未说明");
	assert.equal(permissionText(undefined) || "未说明", "未说明");

	const functionText = permissionText(() => {});
	const symbolText = permissionText(Symbol("x"));
	assert.equal(typeof functionText, "string");
	assert.notEqual(functionText, "");
	assert.equal(typeof symbolText, "string");
	assert.notEqual(symbolText, "");
});

test("对象序列化容忍循环引用并限制超长或大量内容", async () => {
	const { permissionText } = await loadClientModule();

	const cyclic = { name: "loop" };
	cyclic.self = cyclic;
	const cyclicText = permissionText(cyclic);
	assert.match(cyclicText, /loop/);
	assert.match(cyclicText, /循环引用/);

	const huge = Array.from({ length: 2000 }, (_, index) => "item-" + index);
	const hugeText = permissionText(huge);
	assert.ok(hugeText.length > 0);
	assert.ok(hugeText.length < 6000, "超长数组应被截断");
	assert.match(hugeText, /已截断/);
	assert.ok(hugeText.includes("item-0"));
});

test("终态历史过滤 pending、区分状态并展示决定/时间/设备/capability", async () => {
	const { permissionHistoryRequests, permissionHistoryView } = await loadClientModule();
	const pending = {
		requestId: "req-pending",
		status: "pending",
		deviceId: "client1",
		capability: "dsh.tool.bash",
		requested: "single",
	};
	const createdAt = 1766000000000;
	const requests = [
		pending,
		{
			requestId: "req-answered",
			status: "answered",
			decision: "grant",
			deviceId: "client1",
			taskId: "task-1",
			capability: "dsh.tool.bash",
			requested: "single",
			scope: { paths: ["/srv/acme-api"] },
			intent: { what: "运行数据库迁移", how: ["备份", "执行迁移"] },
			createdAt,
			answeredAt: createdAt + 1000,
			answeredBy: "owner",
			expiresAt: createdAt + 60000,
		},
		{
			requestId: "req-denied-decision",
			status: "answered",
			decision: "deny",
			deviceId: "client2",
			capability: "dsh.tool.exec",
			requested: "permanent",
			createdAt,
			answeredAt: createdAt + 2000,
		},
		{ requestId: "req-delivered", status: "delivered", decision: "grant", createdAt },
		{ requestId: "req-granted", status: "granted", decision: "grant", createdAt },
		{ requestId: "req-denied", status: "denied", decision: "deny", createdAt },
		{ requestId: "req-expired", status: "expired", createdAt },
		{ requestId: "req-cancelled", status: "cancelled", createdAt },
	];

	const history = permissionHistoryRequests(requests, [pending]);
	assert.equal(history.length, 7);
	assert.ok(history.every((request) => request.requestId !== "req-pending"));
	assert.ok(history.every((request) => request.status !== "pending"));

	const views = history.map((request) => permissionHistoryView(request));
	const answered = views.find((view) => view.requestId === "req-answered");
	assert.equal(answered.statusLabel, "已答复");
	assert.equal(answered.decisionLabel, "批准");
	assert.equal(answered.deviceId, "client1");
	assert.equal(answered.capability, "dsh.tool.bash");
	assert.equal(answered.taskId, "task-1");
	assert.equal(answered.requestedLabel, "单次");
	assert.match(answered.scope, /\/srv\/acme-api/);
	assert.match(answered.intentWhat, /运行数据库迁移/);
	assert.notEqual(answered.createdAt, "—");
	assert.notEqual(answered.answeredAt, "—");
	assert.notEqual(answered.expiresAt, "—");
	assert.equal(answered.answeredBy, "owner");

	const deniedDecision = views.find((view) => view.requestId === "req-denied-decision");
	assert.equal(deniedDecision.decisionLabel, "拒绝");

	const labelsByStatus = new Map(views.map((view) => [view.status, view.statusLabel]));
	assert.equal(labelsByStatus.get("answered"), "已答复");
	assert.equal(labelsByStatus.get("delivered"), "已送达");
	assert.equal(labelsByStatus.get("granted"), "已批准");
	assert.equal(labelsByStatus.get("denied"), "已拒绝");
	assert.equal(labelsByStatus.get("expired"), "已过期");
	assert.equal(labelsByStatus.get("cancelled"), "已取消");
	assert.equal(new Set(labelsByStatus.values()).size, labelsByStatus.size);

	const classesByStatus = new Map(views.map((view) => [view.status, view.stateClass]));
	assert.ok([...classesByStatus.values()].every((value) => value.startsWith("astronexus-perm-state--")));
	assert.equal(new Set(classesByStatus.values()).size, classesByStatus.size);
});

test("终态历史行渲染不含回答按钮、事件处理器或危险 HTML 插槽", async () => {
	const { permissionHistoryRow, permissionHistoryView } = await loadClientModule();
	const request = {
		requestId: "req-history-row",
		status: "denied",
		decision: "deny",
		deviceId: "client1",
		taskId: "task-9",
		capability: "dsh.tool.bash",
		requested: "paragraph",
		scope: { command: "systemctl restart api" },
		stopWhen: "完成部署后",
		intent: { what: "重启服务" },
		createdAt: 1766000000000,
		answeredAt: 1766000001000,
		answeredBy: "owner",
	};
	const row = permissionHistoryRow(request);
	const nodes = flattenElementNodes(row);
	assert.ok(nodes.length > 0);
	assert.equal(nodes.filter((node) => node.type === "button").length, 0, "终态历史不能有回答按钮");
	for (const node of nodes) {
		const props = node.props || {};
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onClick"), false);
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onAnswer"), false);
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onRevoke"), false);
		assert.equal(props.dangerouslySetInnerHTML, undefined);
	}
	const strings = renderedStrings(row);
	for (const expected of [
		"已拒绝",
		"决定：拒绝",
		"dsh.tool.bash",
		"client1",
		"task-9",
		"systemctl restart api",
		"完成部署后",
		"重启服务",
		"owner",
	]) {
		assert.ok(strings.some((text) => text.includes(expected)), "历史行应展示 " + expected);
	}
	for (const forbidden of ["永久", "单次", "不予", "确认段落", "撤销授予"]) {
		assert.equal(strings.some((text) => text === forbidden), false, "历史行不应出现操作文案 " + forbidden);
	}

	// 纯展示 helper 也保持同一语义（不会生成可回答的 pending 卡片）。
	assert.equal(permissionHistoryView(request).statusLabel, "已拒绝");
});

test("终态历史渲染把注入文本和对象字段当作安全文本，不生成危险元素", async () => {
	const { permissionHistoryRow, permissionHistoryView } = await loadClientModule();
	const injection = '<img src=x onerror="alert(1)">';
	const cyclicScope = { command: injection, paths: ["/tmp/work"] };
	cyclicScope.self = cyclicScope;
	const cyclicIntent = { what: "读取日志", note: injection };
	cyclicIntent.self = cyclicIntent;
	const request = {
		requestId: "req-injection",
		status: "expired",
		deviceId: injection,
		capability: injection,
		requested: { custom: true },
		scope: cyclicScope,
		intent: cyclicIntent,
		stopWhen: injection,
		answeredBy: injection,
		createdAt: "not-a-date",
		expiresAt: {},
	};

	const view = permissionHistoryView(request);
	assert.ok(view.capability.includes(injection));
	assert.ok(view.deviceId.includes(injection));
	assert.match(view.scope, /<img src=x onerror/);
	assert.match(view.scope, /alert\(1\)/);
	assert.match(view.scope, /\/tmp\/work/);
	assert.match(view.scope, /循环引用/);
	assert.match(view.intentWhat, /读取日志/);
	assert.ok(!view.requestedLabel.includes("[object Object]"));
	assert.ok(!view.scope.includes("[object Object]"));

	const row = permissionHistoryRow(request);
	const nodes = flattenElementNodes(row);
	const types = new Set(nodes.map((node) => node.type));
	for (const forbiddenType of ["img", "script", "a", "iframe", "svg"]) {
		assert.equal(types.has(forbiddenType), false, "不应生成 " + forbiddenType + " 元素");
	}
	for (const node of nodes) {
		assert.equal(node.props.dangerouslySetInnerHTML, undefined);
	}
	const strings = renderedStrings(row);
	assert.ok(strings.some((text) => text.includes(injection)), "注入文本应按原文本展示");
	assert.equal(strings.some((text) => text.includes("[object Object]")), false);
});

test("终态历史限条数、按 requestId 去重，且不会与 pending 重复", async () => {
	const { permissionHistoryRequests } = await loadClientModule();
	const pending = [
		{ requestId: "pending-1", status: "pending" },
		{ requestId: "pending-2", status: "pending" },
	];
	const requests = [
		{ requestId: "pending-1", status: "pending" },
		{ requestId: "pending-2", status: "delivered" },
		{ requestId: "still-pending", status: "pending" },
		{ requestId: "duplicate", status: "answered" },
		{ requestId: "duplicate", status: "delivered" },
	];
	for (let index = 0; index < 30; index += 1) {
		requests.push({ requestId: "req-" + String(index), status: "answered", decision: "grant" });
	}
	const history = permissionHistoryRequests(requests, pending);
	assert.equal(history.length, 20);
	assert.ok(history.every((request) => request.status !== "pending"));
	assert.ok(history.every((request) => request.requestId !== "pending-1"));
	assert.ok(history.every((request) => request.requestId !== "pending-2"));
	assert.ok(history.every((request) => request.requestId !== "still-pending"));
	assert.equal(history.filter((request) => request.requestId === "duplicate").length, 1);

	// 非数组/畸形输入不抛错，也不会进入历史。
	assert.deepEqual(permissionHistoryRequests(null), []);
	assert.deepEqual(permissionHistoryRequests([null, 1, "text", { status: null }]), []);
});

test("只有终态历史时面板显示，完全无数据或历史为空时保持隐藏", async () => {
	const { permissionPanelState } = await loadClientModule();
	const base = {
		pending: [],
		grants: [],
		history: [],
		historyError: "",
		showLoadHint: false,
		actionError: "",
	};

	// 无 pending、无 grants、无历史：不渲染空面板。
	assert.equal(permissionPanelState(base).visible, false);
	assert.equal(permissionPanelState().visible, false);

	const terminalHistory = [
		{
			requestId: "r-denied",
			status: "denied",
			decision: "deny",
			deviceId: "client1",
			capability: "dsh.tool.bash",
			createdAt: 1766000000000,
		},
		{
			requestId: "r-expired",
			status: "expired",
			deviceId: "client2",
			capability: "dsh.tool.exec",
			createdAt: 1766000000000,
		},
	];

	// 只有终态历史：面板必须显示，历史区有内容。
	const onlyHistory = permissionPanelState({ ...base, history: terminalHistory });
	assert.equal(onlyHistory.visible, true);
	assert.equal(onlyHistory.historyRows.length, 2);
	assert.equal(onlyHistory.showHistoryHint, false);

	// 模拟 History 异步加载：加载前隐藏，加载完成后因状态更新重新渲染为可见。
	assert.equal(permissionPanelState({ ...base }).visible, false);
	assert.equal(permissionPanelState({ ...base, history: terminalHistory }).visible, true);

	// 历史里只有 pending（或空数组）不算终态历史，仍隐藏。
	const pendingOnly = permissionPanelState({
		...base,
		history: [{ requestId: "r-pending", status: "pending" }],
	});
	assert.equal(pendingOnly.visible, false);
	assert.equal(pendingOnly.historyRows.length, 0);

	// 历史加载失败但没有历史数据时不单独撑出空面板。
	const historyErrorOnly = permissionPanelState({
		...base,
		historyError: "暂时无法刷新权限请求历史，正在重试。",
	});
	assert.equal(historyErrorOnly.visible, false);
	assert.equal(historyErrorOnly.showHistoryHint, false);

	// 已有历史数据时保留列表，并显示非阻塞刷新失败提示。
	const historyErrorWithData = permissionPanelState({
		...base,
		history: [{ requestId: "r-old", status: "expired" }],
		historyError: "暂时无法刷新权限请求历史，正在重试。",
	});
	assert.equal(historyErrorWithData.visible, true);
	assert.equal(historyErrorWithData.showHistoryHint, true);

	// 原有 pending/grants 以及加载/提交错误的显示行为保持不变。
	assert.equal(permissionPanelState({
		...base,
		pending: [{ requestId: "p1", status: "pending" }],
	}).visible, true);
	assert.equal(permissionPanelState({
		...base,
		grants: [{ grantId: "g1", state: "active" }],
	}).visible, true);
	assert.equal(permissionPanelState({ ...base, showLoadHint: true }).visible, true);
	assert.equal(permissionPanelState({ ...base, actionError: "提交失败" }).visible, true);

	// pending 与历史重复时，历史行会被过滤，但面板仍由 pending 撑起。
	const duplicate = permissionPanelState({
		...base,
		pending: [{ requestId: "same", status: "pending" }],
		history: [
			{ requestId: "same", status: "answered", decision: "grant" },
			{ requestId: "other", status: "expired" },
		],
	});
	assert.equal(duplicate.visible, true);
	assert.deepEqual(duplicate.historyRows.map((request) => request.requestId), ["other"]);
});

test("permissionStreamSnapshot turns pushed SSE payloads into panel state", async () => {
	const { permissionStreamSnapshot } = await loadClientModule();
	const snapshot = permissionStreamSnapshot({
		pending: [{ requestId: "p1" }, "ignored", null],
		grants: [{ grantId: "g1" }],
		requests: [{ requestId: "r1", status: "granted" }],
	});
	assert.deepEqual(snapshot, {
		pending: [{ requestId: "p1" }],
		grants: [{ grantId: "g1" }],
		requests: [{ requestId: "r1", status: "granted" }],
	});

	// 畸形推送不更新状态；缺失字段按空列表处理。
	assert.equal(permissionStreamSnapshot(null), null);
	assert.equal(permissionStreamSnapshot([]), null);
	assert.equal(permissionStreamSnapshot("bad"), null);
	assert.deepEqual(permissionStreamSnapshot({}), { pending: [], grants: [], requests: [] });
});

test("权限 helper 在 en 字典下输出英文标签，缺键回退不渲染原始 key", async () => {
	const { permissionText, permissionLabel, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");

	const cyclic = { name: "loop" };
	cyclic.self = cyclic;
	const cyclicText = permissionText(cyclic, en);
	assert.match(cyclicText, /loop/);
	assert.match(cyclicText, /\[circular reference\]/);
	assert.equal(permissionText(() => {}, en), "[function]");
	assert.equal(permissionText(undefined, en), "");

	const labels = {
		grant: "permission.decision.grant",
		deny: "permission.decision.deny",
	};
	assert.equal(permissionLabel("grant", labels, en), "Grant");
	assert.equal(permissionLabel("mystery", labels, en), "mystery");
	assert.equal(permissionLabel("", labels, en), "Unknown");
	assert.equal(en("missing.key"), "—");
});

test("终态历史在 en 字典下展示英文标签且不生成危险元素", async () => {
	const { permissionHistoryRow, permissionHistoryView, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");
	const request = {
		requestId: "req-history-en",
		status: "denied",
		decision: "deny",
		deviceId: "client1",
		taskId: "task-9",
		capability: "dsh.tool.bash",
		requested: "paragraph",
		scope: { command: "systemctl restart api" },
		stopWhen: "完成部署后",
		intent: { what: "重启服务" },
		createdAt: 1766000000000,
		answeredAt: 1766000001000,
		answeredBy: "owner",
	};

	const view = permissionHistoryView(request, en);
	assert.equal(view.statusLabel, "Denied");
	assert.equal(view.decisionLabel, "Deny");
	assert.equal(view.requestedLabel, "Paragraph");

	const row = permissionHistoryRow(request, en);
	const nodes = flattenElementNodes(row);
	assert.equal(nodes.filter((node) => node.type === "button").length, 0, "终态历史不能有回答按钮");
	for (const node of nodes) {
		const props = node.props || {};
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onClick"), false);
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onAnswer"), false);
		assert.equal(Object.prototype.hasOwnProperty.call(props, "onRevoke"), false);
		assert.equal(props.dangerouslySetInnerHTML, undefined);
	}
	const strings = renderedStrings(row);
	for (const expected of [
		"Denied",
		"Decision: Deny",
		"dsh.tool.bash",
		"client1",
		"task-9",
		"systemctl restart api",
		"完成部署后",
		"重启服务",
		"owner",
		"Purpose",
	]) {
		assert.ok(strings.some((text) => text.includes(expected)), "英文历史行应展示 " + expected);
	}
	for (const chinese of ["已拒绝", "决定：", "申请目的", "设备", "任务"]) {
		assert.equal(strings.some((text) => text.includes(chinese)), false, "英文历史行不应出现 " + chinese);
	}
});

test("pending request cards offer the task-scoped grant in both languages", async () => {
	const { PendingRequestCard, __i18nTest } = await loadClientModule();
	const request = {
		requestId: "req-task",
		taskId: "task-1",
		deviceId: "client1",
		capability: "fs.read",
		requested: "task",
		scope: { paths: ["/srv/outside/report.md"] },
		intent: { what: "Read an outside report", why: "compare it with the task output" },
		createdAt: 1766000000000,
		expiresAt: 1766000600000,
	};
	const render = (locale) => PendingRequestCard({
		request,
		onAnswer: async () => {},
		t: __i18nTest.translateFor(locale),
	});
	const en = render("en");
	const enLabels = renderedStrings(en);
	assert.ok(enLabels.includes("This task"));
	const enTaskButtons = flattenElementNodes(en).filter(
		(node) => node.type === "button" && node.props?.children === "This task",
	);
	assert.ok(enTaskButtons.length > 0, "the task grant action must be available");

	const zh = render("zh");
	const zhLabels = renderedStrings(zh);
	assert.ok(zhLabels.includes("本任务"));
	const zhTaskButtons = flattenElementNodes(zh).filter(
		(node) => node.type === "button" && node.props?.children === "本任务",
	);
	assert.ok(zhTaskButtons.length > 0, "the Chinese task grant action must be available");
});

test("workspace-add defaults derive a safe parent or classified search directory and mode", async () => {
	const { permissionWorkspaceTarget } = await loadClientModule();
	assert.deepEqual(
		permissionWorkspaceTarget({ capability: "fs.write", scope: { paths: ["/srv/outside/report.md"] } }),
		{ paths: ["/srv/outside/report.md"], defaultRoot: "/srv/outside", defaultMode: "rw" },
	);
	assert.deepEqual(
		permissionWorkspaceTarget({ capability: "fs.read", scope: { paths: ["C:\\data\\file.txt"] } }),
		{ paths: ["C:\\data\\file.txt"], defaultRoot: "C:\\data", defaultMode: "ro" },
	);
	assert.deepEqual(
		permissionWorkspaceTarget({
			capability: "fs.read",
			scope: {
				paths: ["/srv/outside/reports"],
				pathKinds: { "/srv/outside/reports": "directory" },
			},
		}),
		{
			paths: ["/srv/outside/reports"],
			defaultRoot: "/srv/outside/reports",
			defaultMode: "ro",
		},
	);
	assert.equal(
		permissionWorkspaceTarget({ capability: "fs.read", scope: { paths: ["C:\\file.txt"] } }).defaultRoot,
		"C:\\",
	);
	assert.equal(
		permissionWorkspaceTarget({ capability: "fs.read", scope: { paths: ["/file.txt"] } }).defaultRoot,
		"/",
	);
	assert.equal(
		permissionWorkspaceTarget({ capability: "fs.write", scope: { paths: ["relative/file.txt"] } }),
		null,
	);
	assert.equal(permissionWorkspaceTarget({ capability: "bash", scope: { paths: ["/srv/outside/report.md"] } }), null);
	assert.equal(permissionWorkspaceTarget({ capability: "fs.write", scope: { paths: [] } }), null);
});

test("pending request cards offer adding a file request to a workspace when one exists", async () => {
	const { PendingRequestCard, __i18nTest } = await loadClientModule();
	const request = {
		requestId: "req-workspace",
		taskId: "task-1",
		deviceId: "client1",
		capability: "fs.write",
		requested: "task",
		scope: { paths: ["/srv/outside/report.md"] },
		intent: { what: "Write the report", why: "publish it with the task" },
		createdAt: 1766000000000,
		expiresAt: 1766000600000,
	};
	const render = (workspaces) => PendingRequestCard({
		request,
		onAnswer: async () => {},
		workspaces,
		t: __i18nTest.translateFor("en"),
	});
	const withWorkspace = flattenElementNodes(render([{ workspaceId: "ws-1", name: "acme", rootCount: 2 }]));
	assert.ok(
		withWorkspace.some((node) => node.type === "button" && node.props?.children === "Add to workspace"),
		"the workspace action must be offered when a workspace exists",
	);
	const withoutWorkspace = flattenElementNodes(render([]));
	assert.equal(
		withoutWorkspace.some((node) => node.type === "button" && node.props?.children === "Add to workspace"),
		false,
		"the workspace action must not be offered when there is no workspace",
	);

	const { permissionWorkspaceOptions, __i18nTest: i18n } = await loadClientModule();
	assert.deepEqual(
		permissionWorkspaceOptions([
			{ workspaceId: "ws-1", name: "acme" },
			{ workspaceId: "ws-2", name: "beta" },
		], true, i18n.translateFor("en")),
		[
			{ id: "ws-1", label: "acme" },
			{ id: "ws-2", label: "beta" },
			{ id: "__new_workspace__", label: "＋ New workspace" },
		],
	);
	assert.deepEqual(
		permissionWorkspaceOptions([{ workspaceId: "ws-1", name: "acme" }], false, i18n.translateFor("en")),
		[{ id: "ws-1", label: "acme" }],
	);
});

test("pending request cards offer cancelling the request when the panel provides it", async () => {
	const { PendingRequestCard, __i18nTest } = await loadClientModule();
	const request = {
		requestId: "req-cancel",
		taskId: "task-1",
		deviceId: "client1",
		capability: "fs.read",
		requested: "single",
		scope: { paths: ["/srv/outside/report.md"] },
		intent: { what: "Read the report", why: "check it" },
		createdAt: 1766000000000,
		expiresAt: 1766000600000,
	};
	const render = (onCancel) => PendingRequestCard({
		request,
		onAnswer: async () => {},
		onCancel,
		t: __i18nTest.translateFor("en"),
	});
	const withCancel = flattenElementNodes(render(async () => {}));
	assert.ok(
		withCancel.some((node) => node.type === "button" && node.props?.children === "Cancel request"),
		"the cancel action must be offered when the panel provides it",
	);
	const withoutCancel = flattenElementNodes(render(undefined));
	assert.equal(
		withoutCancel.some((node) => node.type === "button" && node.props?.children === "Cancel request"),
		false,
		"the cancel action must be hidden when no handler is provided",
	);
	// The cancel button must not remove the existing approve/deny actions.
	for (const label of ["Once", "Deny"]) {
		assert.ok(withCancel.some((node) => node.type === "button" && node.props?.children === label), label);
	}
});

test("pending request cards can create a first workspace when none exists", async () => {
	const { PendingRequestCard, __i18nTest } = await loadClientModule();
	const request = {
		requestId: "req-first-workspace",
		taskId: "task-1",
		deviceId: "client1",
		capability: "fs.write",
		requested: "task",
		scope: { paths: ["/srv/outside/report.md"] },
		intent: { what: "Write the report", why: "publish it with the task" },
		createdAt: 1766000000000,
		expiresAt: 1766000600000,
	};
	const render = (onCreateWorkspace) => PendingRequestCard({
		request,
		onAnswer: async () => {},
		workspaces: [],
		onCreateWorkspace,
		t: __i18nTest.translateFor("en"),
	});
	const withCreate = flattenElementNodes(render(async () => ({ workspaceId: "ws-new", name: "fresh" })));
	assert.ok(
		withCreate.some((node) => node.type === "button" && node.props?.children === "Add to workspace"),
		"the workspace action must be offered when the panel can create a first workspace",
	);
	const withoutCreate = flattenElementNodes(render(undefined));
	assert.equal(
		withoutCreate.some((node) => node.type === "button" && node.props?.children === "Add to workspace"),
		false,
		"the workspace action must stay hidden when neither a workspace nor a create callback exists",
	);
});

test("权限面板在 en/zh 字典下渲染对应文案", async () => {
	const { PermissionsPanel, __i18nTest } = await loadClientModule();
	const enStrings = renderedStrings(PermissionsPanel({
		sessionId: "session-1",
		inPanel: true,
		t: __i18nTest.translateFor("en"),
	}));
	assert.ok(enStrings.includes("Device permission requests"));
	assert.ok(enStrings.includes("No authorization requests"));
	for (const chinese of ["设备权限申请", "暂无授权请求"]) {
		assert.equal(enStrings.includes(chinese), false, "英文权限面板不应出现 " + chinese);
	}

	const zhStrings = renderedStrings(PermissionsPanel({
		sessionId: "session-1",
		inPanel: true,
		t: __i18nTest.translateFor("zh"),
	}));
	assert.ok(zhStrings.includes("设备权限申请"));
	assert.ok(zhStrings.includes("暂无授权请求"));
});
