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
			assert.ok(module.__sessionDeleteTest, "client.js did not export __sessionDeleteTest");
			assert.ok(Object.isFrozen(module.__sessionDeleteTest), "session delete test surface must be read-only");
			assert.ok(module.__i18nTest, "client.js did not export __i18nTest");
			return Object.freeze({ ...module.__sessionDeleteTest, __i18nTest: module.__i18nTest });
		})();
	}
	return modulePromise;
}

test("会话删除菜单贡献使用 session target、order 700 和中文危险项", async () => {
	const { createSessionDeleteContribution } = await loadClientModule();
	const contribution = createSessionDeleteContribution({
		confirm: () => true,
		refresh: async () => {},
	});
	assert.equal(contribution.id, "astronexus.delete-session");
	assert.equal(contribution.target, "session");
	assert.equal(contribution.order, 700);

	const actions = contribution.resolve({ sessionId: "session-1", displayTitle: "发布准备" });
	assert.equal(actions.length, 1);
	const action = actions[0];
	assert.equal(action.label, "删除");
	assert.equal(action.danger, true);
	assert.equal(action.separatorBefore, true);
	assert.equal(typeof action.failureLabel, "string");
	assert.ok(action.failureLabel.length > 0);
	assert.equal(typeof action.run, "function");
	assert.deepEqual(contribution.resolve({}), []);
	assert.deepEqual(contribution.resolve(null), []);
});

test("确认后按 sessionId 与 confirm 调用删除接口并刷新会话列表", async () => {
	const { createSessionDeleteContribution } = await loadClientModule();
	const originalFetch = globalThis.fetch;
	const requests = [];
	let confirmText = "";
	let refreshed = null;
	globalThis.fetch = async (url, options) => {
		requests.push({ url, options });
		return {
			ok: true,
			status: 200,
			async json() {
				return { ok: true, deleted: true };
			},
		};
	};
	try {
		const contribution = createSessionDeleteContribution({
			confirm: (text) => {
				confirmText = text;
				return true;
			},
			refresh: async (sessionId) => {
				refreshed = sessionId;
			},
		});
		const action = contribution.resolve({ sessionId: "session-1", displayTitle: "发布准备" })[0];
		await action.run();

		assert.equal(requests.length, 1);
		assert.equal(requests[0].url, "/_astronexus/sessions/delete");
		assert.equal(requests[0].options.method, "POST");
		assert.equal(requests[0].options.credentials, "same-origin");
		assert.equal(requests[0].options.cache, "no-store");
		assert.equal(requests[0].options.headers["Content-Type"], "application/json");
		assert.deepEqual(JSON.parse(requests[0].options.body), {
			sessionId: "session-1",
			confirm: "session-1",
		});
		assert.match(confirmText, /发布准备/);
		assert.equal(refreshed, "session-1");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("取消确认不发请求，活跃会话失败时抛错且不刷新", async () => {
	const { createSessionDeleteContribution } = await loadClientModule();
	const originalFetch = globalThis.fetch;
	const requests = [];
	let refreshed = false;
	globalThis.fetch = async (url, options) => {
		requests.push({ url, options });
		return {
			ok: false,
			status: 409,
			async json() {
				return { ok: false, error: { message: "session is active; stop its work in the Web UI before deleting" } };
			},
		};
	};
	try {
		const cancelled = createSessionDeleteContribution({
			confirm: () => false,
			refresh: async () => {
				refreshed = true;
			},
		});
		await cancelled.resolve({ sessionId: "session-1", displayTitle: "发布准备" })[0].run();
		assert.equal(requests.length, 0);
		assert.equal(refreshed, false);

		const confirmed = createSessionDeleteContribution({
			confirm: () => true,
			refresh: async () => {
				refreshed = true;
			},
		});
		await assert.rejects(
			confirmed.resolve({ sessionId: "session-1", displayTitle: "发布准备" })[0].run(),
			/停止/,
		);
		assert.equal(requests.length, 1);
		assert.equal(refreshed, false);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("会话删除菜单、确认文案与错误提示在 en 字典下使用英文", async () => {
	const { createSessionDeleteContribution, deleteSessionRequest, __i18nTest } = await loadClientModule();
	const en = __i18nTest.translateFor("en");
	let confirmText = "";
	const contribution = createSessionDeleteContribution({
		t: en,
		confirm: (text) => {
			confirmText = text;
			return false;
		},
		refresh: async () => {},
	});
	const action = contribution.resolve({ sessionId: "session-1", displayTitle: "Release prep" })[0];
	assert.equal(action.label, "Delete");
	assert.equal(action.failureLabel, "Failed to delete session");
	await action.run();
	assert.match(confirmText, /Delete session “Release prep”\?/);
	assert.match(confirmText, /cannot be undone/i);
	assert.equal(/[\u4e00-\u9fff]/.test(confirmText), false);

	await assert.rejects(deleteSessionRequest("", en), /Session ID is missing/);
});
