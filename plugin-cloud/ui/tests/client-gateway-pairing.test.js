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
			assert.ok(module.__gatewayPairingTest, "client.js did not export __gatewayPairingTest");
			assert.ok(Object.isFrozen(module.__gatewayPairingTest), "gateway test helpers must be read-only");
			return module;
		})();
	}
	return modulePromise;
}

test("gateway pairing view exposes only display metadata", async () => {
	const module = await loadClientModule();
	const { gatewayPairingView, gatewayPairingViews } = module.__gatewayPairingTest;
	const pairing = {
		id: "agp_abc",
		code: "ABCD-EFGH-JKMN-PQRS-TVWX",
		qrPayload: "astronexus://pair?code=ABCD&gateway=https%3A%2F%2Fgateway.example.com",
		label: "My phone",
		scopes: ["chat", "devices:read"],
		status: "active",
		createdAt: 1766000000000,
		expiresAt: 1766000300000,
		expiresIn: 300,
		createdBy: { kind: "owner", auth: "dsh-owner-session", principal: "owner" },
		codeHash: "SECRET-HASH",
	};
	const view = gatewayPairingView(pairing);
	assert.equal(view.id, "agp_abc");
	assert.equal(view.code, pairing.code);
	assert.equal(view.qrPayload, pairing.qrPayload);
	assert.equal(view.label, "My phone");
	assert.equal(Object.hasOwn(view, "scopesLabel"), false);
	assert.equal(view.statusLabel, "有效");
	assert.equal(view.createdByLabel, "Web UI 登录");
	assert.equal(view.canRevoke, true);
	const serialized = JSON.stringify(view);
	assert.equal(serialized.includes("SECRET-HASH"), false);
	assert.equal(serialized.includes("codeHash"), false);

	const used = gatewayPairingView({ ...pairing, status: "used" });
	assert.equal(used.statusLabel, "已使用");
	assert.equal(used.canRevoke, false);

	const revoked = gatewayPairingView({ ...pairing, status: "revoked" });
	assert.equal(revoked.statusLabel, "已撤销");
	assert.equal(revoked.canRevoke, false);

	const rows = gatewayPairingViews([pairing, { ...pairing, id: "agp_2", status: "expired" }]);
	assert.equal(rows.length, 2);
	assert.equal(rows[1].statusLabel, "已过期");
});

test("gateway session view exposes only display metadata", async () => {
	const module = await loadClientModule();
	const { gatewaySessionView, gatewaySessionViews } = module.__gatewayPairingTest;
	const session = {
		id: "ags_abc",
		label: "Android",
		scopes: ["chat"],
		status: "active",
		createdAt: 1766000000000,
		lastUsedAt: 1766000100000,
		expiresAt: 1766000300000,
		creator: { kind: "pairing", auth: "pairing-code", pairingId: "agp_abc" },
		accessToken: "SECRET-TOKEN",
		refreshToken: "SECRET-REFRESH",
	};
	const view = gatewaySessionView(session);
	assert.equal(view.id, "ags_abc");
	assert.equal(view.label, "Android");
	assert.equal(Object.hasOwn(view, "scopesLabel"), false);
	assert.equal(view.statusLabel, "有效");
	assert.equal(view.creatorLabel, "配对码");
	assert.equal(view.canRevoke, true);
	const serialized = JSON.stringify(view);
	for (const secret of ["SECRET-TOKEN", "SECRET-REFRESH", "accessToken", "refreshToken"]) {
		assert.equal(serialized.includes(secret), false);
	}
	const rows = gatewaySessionViews([session, { ...session, id: "ags_2", status: "revoked" }]);
	assert.equal(rows.length, 2);
	assert.equal(rows[1].statusLabel, "已撤销");
});

test("gateway request helpers validate labels and ids", async () => {
	const module = await loadClientModule();
	const {
		GATEWAY_PAIRING_LABEL_MAX,
		gatewayPairingCreateRequest,
		gatewayPairingRevokeRequest,
		gatewaySessionRevokeRequest,
	} = module.__gatewayPairingTest;
	assert.deepEqual(gatewayPairingCreateRequest({ label: "  Phone  " }), { label: "Phone" });
	assert.deepEqual(gatewayPairingCreateRequest({ label: "   " }), {});
	assert.deepEqual(gatewayPairingCreateRequest({}), {});
	assert.throws(
		() => gatewayPairingCreateRequest({ label: "x".repeat(GATEWAY_PAIRING_LABEL_MAX + 1) }),
		/最多 64 个字符/,
	);
	assert.deepEqual(gatewayPairingRevokeRequest(" agp_abc "), { id: "agp_abc" });
	assert.throws(() => gatewayPairingRevokeRequest("   "), /缺少配对码标识/);
	assert.deepEqual(gatewaySessionRevokeRequest("ags_abc", false), { id: "ags_abc" });
	assert.deepEqual(gatewaySessionRevokeRequest("", true), { all: true });
	assert.throws(() => gatewaySessionRevokeRequest("   ", false), /缺少客户端会话标识/);
});

test("gateway pairing strings exist in both Web UI dictionaries", async () => {
	const module = await loadClientModule();
	const { dictionaries } = module.__i18nTest;
	const zh = Object.keys(dictionaries.zh).filter((key) => key.startsWith("gateway."));
	const en = Object.keys(dictionaries.en).filter((key) => key.startsWith("gateway."));
	assert.deepEqual(zh.sort(), en.sort());
	assert.ok(zh.includes("gateway.title"));
	assert.ok(zh.includes("gateway.pair.onceHint"));
	assert.ok(zh.includes("gateway.sessions.revokeAll"));
	for (const key of [
		"gateway.defaultScopes",
		"gateway.scopes.none",
		"gateway.pairCodes.scopes",
		"gateway.sessions.scopes",
	]) {
		assert.equal(zh.includes(key), false);
		assert.equal(en.includes(key), false);
	}
});

test("Gateway pairing remains available as an AstroNexus workspace tab", async () => {
	const module = await loadClientModule();
	const zh = module.__i18nTest.translateFor("zh");
	const gateway = module.__workspaceTest.workspaceTabContent("gateway", zh);
	assert.equal(gateway.type, module.__gatewayPairingTest.GatewayPairingSection);
	assert.equal(gateway.props.t, zh);
	assert.equal(module.__i18nTest.translateFor("zh")("workspace.tab.gateway"), "Gateway 配对");
	assert.equal(module.__i18nTest.translateFor("en")("workspace.tab.gateway"), "Gateway pairing");
});
