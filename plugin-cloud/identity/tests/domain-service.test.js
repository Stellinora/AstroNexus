import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SqliteDomainStore } from "@astronexus/dsh-domain/identity/sqlite-store.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";

import { apply } from "../lib/index.js";

function makeSession(id, header = {}) {
	const session = {
		id,
		header: { id, createdAt: 10_000, ...header },
		events: [],
		planState: undefined,
		get seq() {
			return this.events.length;
		},
		append(type, data) {
			this.events.push({ type, data });
		},
	};
	return session;
}

function createHost(options = {}) {
	const services = new Map();
	const sections = new Map();
	const guards = [];
	const tools = {};
	const listeners = new Map();
	const commandsMap = new Map();
	const routes = [];
	const disposers = [];
	const state = { live: false };
	let definition;
	const now = typeof options.now === "function"
		? options.now
		: () => (options.now === undefined ? 10_000 : options.now);
	const clock = typeof options.config?.now === "function" ? options.config.now : now;
	const dbPath = options.dbPath ??
		join(mkdtempSync(join(tmpdir(), "astronexus-identity-domain-")), "memory.db");
	const agents = {
		byId: new Map(),
		get(id) {
			return this.byId.get(id);
		},
		turnBoundaryOf() {
			return { openTurnStartSeq: state.live ? 1 : null };
		},
	};
	const projectionHandle = {
		stateOf(session, key) {
			if (key === "plan") return session.planState;
			if (!definition) throw new Error("mode projection is not registered");
			let value = definition.init(session.header, 0);
			for (const event of session.events) value = definition.apply(value, event);
			return value;
		},
		dispose() {
			return Promise.resolve();
		},
	};
	const commands = {
		register(command) {
			commandsMap.set(command.name, command);
			return () => commandsMap.delete(command.name);
		},
		async execute(agent, line) {
			if (options.commandsAvailable === false) return undefined;
			if (line === "/plan") {
				agent.session.planState = {
					active: true,
					wanted: null,
					running: null,
					entered: true,
				};
				return { commandId: "plan-on", result: { kind: "success", text: "Plan mode on." } };
			}
			if (line === "/plan off") {
				agent.session.planState = {
					active: false,
					wanted: null,
					running: null,
					entered: true,
				};
				return { commandId: "plan-off", result: { kind: "success", text: "Plan mode off." } };
			}
			return undefined;
		},
	};
	const emit = (name, ...args) => {
		for (const listener of listeners.get(name) ?? []) listener(...args);
	};
	const sessionController = {
		requests: [],
		async create(request) {
			this.requests.push({ ...request });
			if (options.controllerCreate) return options.controllerCreate(request);
			const id = typeof request.sessionId === "string" && request.sessionId !== ""
				? request.sessionId
				: `session-mock-${this.requests.length}`;
			const workspace = request.workspaceId !== undefined && options.workspaceRegistry
				? options.workspaceRegistry.get(request.workspaceId)
				: undefined;
			const session = makeSession(id, {
				createdAt: clock(),
				cwd: request.cwd ?? workspace?.path ?? "/workspace",
				...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
			});
			const agent = { id, session };
			agents.byId.set(id, agent);
			emit("session/created", session);
			return {
				sessionId: id,
				...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
			};
		},
	};
	const permissionPresets = {
		names: options.permissionPresetNames ?? ["read-only"],
		calls: [],
		setPreset(request) {
			this.calls.push(request);
			return { currentValue: request.preset };
		},
		set(session, preset) {
			const request = { sessionId: session.id, preset };
			this.calls.push(request);
			return { currentValue: preset };
		},
	};
	const approval = {
		policies: [],
		setPolicy(agent, policy) {
			this.policies.push({ sessionId: agent.id, policy });
		},
	};
	const webServer = {
		register(registration) {
			routes.push(registration);
			return () => {
				const index = routes.indexOf(registration);
				if (index >= 0) routes.splice(index, 1);
			};
		},
	};
	const ctx = {
		services,
		agents,
		commands,
		webServer,
		workspaceRegistry: options.workspaceRegistry,
		sessionController,
		permissionPresets,
		approval,
		sections,
		guards,
		routes,
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === "function") disposers.push(dispose);
			return dispose;
		},
		provide(name, service) {
			services.set(name, service);
			return () => {
				if (services.get(name) === service) services.delete(name);
			};
		},
		get(name) {
			if (services.has(name)) return services.get(name);
			return ctx[name];
		},
		on(name, listener) {
			const list = listeners.get(name) ?? [];
			list.push(listener);
			listeners.set(name, list);
			return () => {};
		},
		inject(deps, callback) {
			const present = deps.every((dep) => {
				if (dep === "commands") return true;
				if (dep === "webServer") return webServer !== undefined;
				return services.has(dep) || ctx[dep] !== undefined;
			});
			if (present) callback(ctx);
		},
		sessionProjections: {
			stateOf(session, key) {
				return projectionHandle.stateOf(session, key);
			},
			async register(value) {
				definition = value;
				return projectionHandle;
			},
		},
		systemPrompt: {
			section(value) {
				sections.set(value.name, value);
				return () => sections.delete(value.name);
			},
		},
		tools: {
			register(tool) {
				tools[tool.name] = tool;
				return () => {
					if (tools[tool.name] === tool) delete tools[tool.name];
				};
			},
			guard(fn) {
				guards.push(fn);
				return () => {
					const index = guards.indexOf(fn);
					if (index >= 0) guards.splice(index, 1);
				};
			},
		},
	};

	const session = {
		id: "session-1",
	};
	return apply(ctx, { dbPath, ...(options.config ?? {}), now: clock }).then(() => ({
		ctx,
		services,
		agents,
		commands,
		commandsMap,
		sections,
		guards,
		tools,
		listeners,
		routes,
		webServer,
		sessionController,
		permissionPresets,
		approval,
		dbPath,
		clock,
		session,
		definition: () => definition,
		projectionHandle,
		emit,
		createSession(request = {}) {
			return sessionController.create(request);
		},
		identity: services.get("astronexusIdentity"),
		mode: services.get("astronexusMode"),
		domains: services.get("astronexusDomains"),
		state,
		async callRoute(method, path, body, peer) {
			const registration = routes.find((route) => path.startsWith(route.path));
			assert.ok(registration, `route not registered for ${path}`);
			const req = {
				method,
				url: path,
				async *[Symbol.asyncIterator]() {
					if (body !== undefined) yield Buffer.from(JSON.stringify(body));
				},
			};
			const res = {
				statusCode: 0,
				body: "",
				writableEnded: false,
				writeHead(status) {
					this.statusCode = status;
					return this;
				},
				end(chunk) {
					if (chunk !== undefined) {
						this.body += Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk);
					}
					this.writableEnded = true;
				},
				setHeader() {},
				once() {},
				removeListener() {},
			};
			await registration.handler(req, res, peer ?? { principal: { kind: "owner" } });
			return {
				status: res.statusCode,
				body: res.body === "" ? null : JSON.parse(res.body),
				registration,
			};
		},
	}));
}

async function auditEntries(dbPath) {
	const store = new SqliteSessionOpsAuditStore(dbPath);
	try {
		return store.list({ limit: 100 });
	} finally {
		await store.close();
	}
}

function seedBinding(dbPath, input) {
	const store = new SqliteDomainStore(dbPath);
	try {
		return store.bindSession(input);
	} finally {
		store.close();
	}
}

test("domain owner config is normalized; invalid security fields fail activation", async () => {
	const host = await createHost({
		config: {
			defaultDomainId: "oss-code",
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
					defaultMode: "chat",
					allowedModes: ["chat"],
					tools: { deny: ["bash"] },
					autoMemory: false,
				},
			],
		},
	});
	assert.equal(host.domains.defaultDomainId, "oss-code");
	assert.deepEqual(host.domains.config.domains.map((domain) => domain.id), ["default", "oss-code"]);
	assert.equal(host.domains.getDomain("oss-code").autoMemory, false);
	assert.deepEqual(host.domains.getDomain("oss-code").tools, { allow: [], deny: ["bash"] });
	assert.deepEqual(host.domains.listDomains().map((domain) => domain.id), ["default", "oss-code"]);
	assert.equal(host.domains.supportsSessionDomainInheritance, true);
	assert.equal(host.domains.getDomain("missing"), undefined);
	assert.equal(host.domains.sessionDomain("missing-session"), undefined);
	assert.equal(host.domains.scheduleDomain("missing-schedule"), undefined);

	await assert.rejects(
		createHost({ config: { domains: [{ id: "bad", allowedModes: ["deploy"] }] } }),
		/unknown mode/,
	);
	await assert.rejects(
		createHost({ config: { domains: [{ id: "bad", allowedModes: ["chat"], defaultMode: "plan" }] } }),
		/allowedModes/,
	);
	await assert.rejects(
		createHost({ config: { domains: [{ id: "bad", autoMemory: "yes" }] } }),
		/boolean/,
	);
	await assert.rejects(
		createHost({
			config: { domains: [{ id: "bad", tools: { allow: ["read"], deny: ["read"] } }] },
		}),
		/both allow and deny/,
	);
});

test("ordinary new sessions bind the default domain; pre-bound ids keep their domain", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			defaultDomainId: "oss-code",
			domains: [{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] }],
		},
	});
	const ordinary = makeSession("ordinary", { createdAt: 20_000 });
	host.emit("session/created", ordinary);
	const ordinaryBinding = host.domains.sessionDomain("ordinary");
	assert.equal(ordinaryBinding.domainId, "oss-code");
	assert.equal(ordinaryBinding.source, "owner");

	seedBinding(host.dbPath, {
		sessionId: "pre-bound",
		domainId: "default",
		source: "owner",
	});
	const preBound = makeSession("pre-bound", { createdAt: 20_000 });
	host.emit("session/created", preBound);
	assert.equal(host.domains.sessionDomain("pre-bound").domainId, "default");
});

test("legacy sessions before domain_enabled_at lazy-bind the configured default", async () => {
	const dir = mkdtempSync(join(tmpdir(), "astronexus-identity-legacy-"));
	const dbPath = join(dir, "memory.db");
	const seed = new SqliteDomainStore(dbPath);
	seed.setMeta("domain_enabled_at", "5000");
	seed.close();
	const host = await createHost({
		dbPath,
		now: 10_000,
		config: {
			defaultDomainId: "oss-code",
			domains: [{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] }],
		},
	});
	const legacy = makeSession("legacy", { createdAt: 1_000 });
	legacy.events.push({ type: "user/message", data: {} });
	host.emit("session/created", legacy);
	const binding = host.domains.sessionDomain("legacy");
	assert.equal(binding.domainId, "oss-code");
	assert.equal(binding.source, "legacy");

	// A legacy session already live at activation never gets session/created; first read
	// lazy-binds it to the configured default.
	const liveLegacy = makeSession("legacy-live", { createdAt: 1_000 });
	host.agents.byId.set(liveLegacy.id, { id: liveLegacy.id, session: liveLegacy });
	const lazy = host.domains.sessionDomain("legacy-live");
	assert.equal(lazy.domainId, "oss-code");
	assert.equal(lazy.source, "legacy");
	const legacyFork = host.domains.inheritFork("legacy-fork-child", "legacy-live");
	assert.equal(legacyFork.domainId, "oss-code");
	assert.equal(legacyFork.source, "fork");
});

test("subagents inherit a trusted parent domain; missing/seeded bindings quarantine", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{ id: "closed-core", defaultMode: "build", allowedModes: ["build"] },
				{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] },
			],
		},
	});
	seedBinding(host.dbPath, {
		sessionId: "parent",
		domainId: "closed-core",
		source: "owner",
	});
	const parent = makeSession("parent", { createdAt: 20_000 });
	host.emit("session/created", parent);
	const child = makeSession("child", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: "parent",
	});
	host.emit("session/created", child);
	const inherited = host.domains.sessionDomain("child");
	assert.equal(inherited.domainId, "closed-core");
	assert.equal(inherited.source, "subagent");
	assert.equal(inherited.parentSessionId, "parent");

	const missingParent = makeSession("missing-parent", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: "ghost",
	});
	host.emit("session/created", missingParent);
	assert.equal(host.domains.sessionDomain("missing-parent").domainId, "quarantine");

	const seeded = makeSession("seeded", { createdAt: 20_000, isSeeded: true });
	host.emit("session/created", seeded);
	assert.equal(host.domains.sessionDomain("seeded").domainId, "quarantine");

	const fork = host.domains.inheritFork("fork-child", "parent");
	assert.equal(fork.domainId, "closed-core");
	assert.equal(fork.source, "fork");
	assert.throws(
		() => host.domains.inheritFork("fork-missing", "ghost"),
		(error) => error.code === "DOMAIN_BINDING_NOT_FOUND",
	);
});

test("schedule seams capture the actor domain and fail closed without a mapping", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] }],
		},
	});
	seedBinding(host.dbPath, {
		sessionId: "actor",
		domainId: "oss-code",
		source: "owner",
	});
	const schedule = host.domains.bindSchedule("schedule-1", "actor");
	assert.equal(schedule.domainId, "oss-code");
	assert.equal(schedule.actorSessionId, "actor");
	assert.equal(host.domains.scheduleDomain("schedule-1").domainId, "oss-code");
	// Re-binding the same schedule/domain is idempotent; a cross-domain edit fails closed.
	assert.equal(host.domains.bindSchedule("schedule-1", "actor").domainId, "oss-code");
	assert.throws(
		() => host.domains.bindSchedule("schedule-1", "actor", "default"),
		(error) => error.code === "DOMAIN_BINDING_CONFLICT",
	);
	const child = host.domains.inheritSchedule("scheduled-session", "schedule-1");
	assert.equal(child.domainId, "oss-code");
	assert.equal(child.source, "schedule");
	assert.equal(child.scheduleId, "schedule-1");
	assert.throws(
		() => host.domains.inheritSchedule("scheduled-missing", "no-such-schedule"),
		(error) => error.code === "DOMAIN_BINDING_NOT_FOUND",
	);
	assert.throws(
		() => host.domains.bindSchedule("schedule-2", "no-such-actor"),
		(error) => error.code === "DOMAIN_BINDING_NOT_FOUND",
	);
	assert.equal(host.domains.bindSchedule("schedule-3", null, "default").domainId, "default");
	const objectForm = host.domains.bindSchedule({
		scheduleId: "schedule-object",
		domainId: "oss-code",
		actorSessionId: "actor",
	});
	assert.equal(objectForm.domainId, "oss-code");
	assert.equal(objectForm.actorSessionId, "actor");
});

test("subagent effective mode is capped by the ancestor chain and queued parent switches", async () => {
	const host = await createHost({ now: 10_000 });
	const parent = await host.createSession({ cwd: "/work" });
	const parentAgent = host.agents.get(parent.sessionId);
	assert.equal(host.mode.set(parentAgent, "chat"), "committed");

	const child = makeSession("child", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: parent.sessionId,
	});
	const childAgent = { id: child.id, session: child };
	host.agents.byId.set(child.id, childAgent);
	host.emit("session/created", child);
	assert.equal(host.domains.sessionDomain("child").domainId, "default");
	assert.equal(host.mode.get(childAgent).mode, "chat");
	assert.equal(host.mode.get(childAgent).committed, "chat");
	assert.equal(host.mode.get(childAgent).stored, "build");
	assert.equal(host.guards[0]({ agent: childAgent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(host.guards[0]({ agent: childAgent, name: "read" }), undefined);
	assert.equal(host.guards[0]({ agent: childAgent, name: "subagent" }).info.code, "MODE_DENIED");

	// A queued parent switch caps the child immediately even before it commits.
	const parent2 = await host.createSession({ cwd: "/work" });
	const parent2Agent = host.agents.get(parent2.sessionId);
	host.state.live = true;
	assert.equal(host.mode.set(parent2Agent, "chat"), "queued");
	const child2 = makeSession("child-2", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: parent2.sessionId,
	});
	const child2Agent = { id: child2.id, session: child2 };
	host.agents.byId.set(child2.id, child2Agent);
	host.emit("session/created", child2);
	assert.equal(host.mode.get(child2Agent).mode, "chat");
	assert.equal(host.guards[0]({ agent: child2Agent, name: "write" }).info.code, "MODE_WRITE_TARGET_DENIED");
	host.state.live = false;
});

test("a child /mode cannot loosen the ancestor ceiling; allowedModes is enforced", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{ id: "chat-only", defaultMode: "chat", allowedModes: ["chat"] },
				{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] },
			],
		},
	});
	const parent = await host.createSession({ cwd: "/work" });
	const parentAgent = host.agents.get(parent.sessionId);
	host.mode.set(parentAgent, "chat");
	const child = makeSession("child", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: parent.sessionId,
	});
	const childAgent = { id: child.id, session: child };
	host.agents.byId.set(child.id, childAgent);
	host.emit("session/created", child);
	const modeCommand = host.commandsMap.get("mode");
	const build = await modeCommand.handler({ agent: childAgent, rawInput: "build", attachments: [] });
	assert.equal(build.kind, "error");
	assert.match(build.text, /less restrictive/);
	const plan = await modeCommand.handler({ agent: childAgent, rawInput: "plan", attachments: [] });
	assert.equal(plan.kind, "success");
	assert.equal(host.mode.get(childAgent).mode, "plan");

	// Domain allowedModes is a server-side whitelist, not just a UI hint.
	seedBinding(host.dbPath, {
		sessionId: "chat-only-session",
		domainId: "chat-only",
		source: "owner",
	});
	const restricted = makeSession("chat-only-session", { createdAt: 20_000 });
	const restrictedAgent = { id: restricted.id, session: restricted };
	host.agents.byId.set(restricted.id, restrictedAgent);
	host.emit("session/created", restricted);
	assert.equal(
		host.guards[0]({ agent: restrictedAgent, name: "bash" }).info.code,
		"MODE_NOT_ALLOWED",
	);
	const deniedBuild = await modeCommand.handler({
		agent: restrictedAgent,
		rawInput: "build",
		attachments: [],
	});
	assert.equal(deniedBuild.kind, "error");
	assert.match(deniedBuild.text, /not allowed/);
	const allowedChat = await modeCommand.handler({
		agent: restrictedAgent,
		rawInput: "chat",
		attachments: [],
	});
	assert.equal(allowedChat.kind, "success");
	assert.equal(host.mode.get(restrictedAgent).mode, "chat");
});

test("missing ancestor mode state fails closed for mutating tools but not read-only tools", async () => {
	const host = await createHost({ now: 10_000 });
	seedBinding(host.dbPath, {
		sessionId: "orphan-child",
		domainId: "default",
		source: "owner",
	});
	const orphan = makeSession("orphan-child", {
		createdAt: 20_000,
		origin: "subagent",
		parentSession: "missing-parent",
	});
	const orphanAgent = { id: orphan.id, session: orphan };
	host.agents.byId.set(orphan.id, orphanAgent);
	host.emit("session/created", orphan);
	assert.equal(host.mode.get(orphanAgent).ancestorUnknown, true);
	assert.equal(
		host.guards[0]({ agent: orphanAgent, name: "bash" }).info.code,
		"MODE_ANCESTOR_UNAVAILABLE",
	);
	assert.equal(host.guards[0]({ agent: orphanAgent, name: "read" }), undefined);
	const modeCommand = host.commandsMap.get("mode");
	const denied = await modeCommand.handler({
		agent: orphanAgent,
		rawInput: "chat",
		attachments: [],
	});
	assert.equal(denied.kind, "error");
	assert.match(denied.text, /ancestor/i);
});

test("domain tools.deny and tools.allow are additive and never grant; quarantine blocks tools", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "secrets",
					defaultMode: "build",
					allowedModes: ["plan", "chat", "build"],
					tools: { allow: ["bash"], deny: ["device_delegate", "schedule_create"] },
				},
				{
					id: "allow-only",
					defaultMode: "chat",
					allowedModes: ["chat", "build"],
					tools: { allow: ["bash"], deny: [] },
				},
			],
		},
	});
	seedBinding(host.dbPath, {
		sessionId: "secret-session",
		domainId: "secrets",
		source: "owner",
	});
	const secret = makeSession("secret-session", { createdAt: 20_000 });
	const secretAgent = { id: secret.id, session: secret };
	host.agents.byId.set(secret.id, secretAgent);
	host.emit("session/created", secret);
	assert.equal(
		host.guards[0]({ agent: secretAgent, name: "device_delegate" }).info.code,
		"DOMAIN_TOOL_DENIED",
	);
	assert.equal(
		host.guards[0]({ agent: secretAgent, name: "schedule_create" }).info.code,
		"DOMAIN_TOOL_DENIED",
	);
	assert.equal(host.guards[0]({ agent: secretAgent, name: "bash" }), undefined);
	// A non-empty allow list is a whitelist: an unlisted read-only tool is denied too.
	assert.equal(
		host.guards[0]({ agent: secretAgent, name: "read" }).info.code,
		"DOMAIN_TOOL_NOT_ALLOWED",
	);
	assert.equal(
		host.guards[0]({ agent: secretAgent, name: "grep" }).info.code,
		"DOMAIN_TOOL_NOT_ALLOWED",
	);

	// An allow entry cannot bypass a mode restriction.
	seedBinding(host.dbPath, {
		sessionId: "allow-session",
		domainId: "allow-only",
		source: "owner",
	});
	const allowed = makeSession("allow-session", { createdAt: 20_000 });
	const allowedAgent = { id: allowed.id, session: allowed };
	host.agents.byId.set(allowed.id, allowedAgent);
	host.emit("session/created", allowed);
	host.mode.set(allowedAgent, "chat");
	assert.equal(host.guards[0]({ agent: allowedAgent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(
		host.guards[0]({ agent: allowedAgent, name: "read" }).info.code,
		"DOMAIN_TOOL_NOT_ALLOWED",
	);

	const quarantined = makeSession("quarantine-session", {
		createdAt: 20_000,
		isSeeded: true,
	});
	const quarantinedAgent = { id: quarantined.id, session: quarantined };
	host.agents.byId.set(quarantined.id, quarantinedAgent);
	host.emit("session/created", quarantined);
	assert.equal(
		host.guards[0]({ agent: quarantinedAgent, name: "read" }).info.code,
		"DOMAIN_UNRESOLVED",
	);
});

test("domain tools.allow whitelist composes with deny and mode; no permission is granted", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "scoped",
					defaultMode: "build",
					allowedModes: ["plan", "chat", "build"],
					tools: { allow: ["read", "bash"], deny: ["device_delegate"] },
				},
			],
		},
	});
	seedBinding(host.dbPath, {
		sessionId: "scoped-session",
		domainId: "scoped",
		source: "owner",
	});
	const scoped = makeSession("scoped-session", { createdAt: 20_000 });
	const scopedAgent = { id: scoped.id, session: scoped };
	host.agents.byId.set(scoped.id, scopedAgent);
	host.emit("session/created", scoped);
	const guard = host.guards[0];

	// Listed tools proceed to DSH's own permission/approval authority: the guard returns
	// undefined (no decision), never an explicit grant.
	assert.equal(guard({ agent: scopedAgent, name: "read" }), undefined);
	assert.equal(guard({ agent: scopedAgent, name: "bash" }), undefined);
	// Unlisted tools are denied even when the operation mode would allow them.
	assert.equal(guard({ agent: scopedAgent, name: "grep" }).info.code, "DOMAIN_TOOL_NOT_ALLOWED");
	assert.equal(guard({ agent: scopedAgent, name: "write" }).info.code, "DOMAIN_TOOL_NOT_ALLOWED");
	// Deny is evaluated first: a denied tool reports DOMAIN_TOOL_DENIED, not the allow-list code.
	assert.equal(
		guard({ agent: scopedAgent, name: "device_delegate" }).info.code,
		"DOMAIN_TOOL_DENIED",
	);
	// A non-empty allow list is still a whitelist when the tool name is missing.
	assert.equal(guard({ agent: scopedAgent }).info.code, "DOMAIN_TOOL_NOT_ALLOWED");

	// An allow entry cannot bypass a chat/plan restriction.
	host.mode.set(scopedAgent, "chat");
	assert.equal(guard({ agent: scopedAgent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(guard({ agent: scopedAgent, name: "read" }), undefined);

	// Quarantined sessions fail closed before either allow or deny is consulted.
	const quarantined = makeSession("quarantined-allow", {
		createdAt: 20_000,
		isSeeded: true,
	});
	const quarantinedAgent = { id: quarantined.id, session: quarantined };
	host.agents.byId.set(quarantined.id, quarantinedAgent);
	host.emit("session/created", quarantined);
	assert.equal(
		guard({ agent: quarantinedAgent, name: "read" }).info.code,
		"DOMAIN_UNRESOLVED",
	);
});

test("identity snapshot and mode view expose read-only domain information", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
					defaultMode: "chat",
					allowedModes: ["chat", "build"],
					autoMemory: false,
				},
			],
		},
	});
	seedBinding(host.dbPath, {
		sessionId: "bound",
		domainId: "oss-code",
		source: "owner",
	});
	const bound = makeSession("bound", { createdAt: 20_000 });
	host.emit("session/created", bound);
	const identity = host.identity.get(bound);
	assert.equal(identity.domainId, "oss-code");
	assert.ok(Object.isFrozen(identity));
	const identityCommand = host.commandsMap.get("identity");
	const text = identityCommand.handler({ agent: { id: bound.id, session: bound } });
	assert.match(text.text, /domainId: oss-code/);

	const definition = host.definition();
	const view = definition.wire.view({ mode: "chat", sessionId: "bound", domainId: "oss-code" });
	assert.equal(view.domainId, "oss-code");
	assert.equal(view.domain.id, "oss-code");
	assert.equal(view.domain.label, "Open-source code");
	assert.equal(view.domain.autoMemory, false);
	assert.deepEqual(view.modes, ["plan", "chat", "build"]);
	assert.deepEqual(view.allowedModes, ["chat", "build"]);
	assert.equal(view.readOnly, true);

	const quarantined = definition.wire.view({
		mode: "build",
		sessionId: "q",
		domainId: "quarantine",
	});
	assert.equal(quarantined.domainId, "quarantine");
	assert.equal(quarantined.domain, null);
	assert.deepEqual(quarantined.modes, ["plan", "chat", "build"]);
	assert.deepEqual(quarantined.allowedModes, []);
	assert.equal(quarantined.readOnly, true);
});

test("owner domain routes require auth, create pre-bound sessions, apply defaults and audit", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
					defaultMode: "chat",
					allowedModes: ["chat", "build"],
					agentPreset: "standard",
					permissionPreset: "read-only",
					approvalPolicy: "ask",
				},
				{
					id: "archived",
					defaultMode: "build",
					allowedModes: ["build"],
					archived: true,
				},
			],
		},
	});
	const route = host.routes.find((value) => value.path === "/_astronexus/domains");
	assert.ok(route);
	assert.equal(route.auth, "required");

	const forbidden = await host.callRoute("GET", "/_astronexus/domains", undefined, {
		principal: { kind: "device" },
	});
	assert.equal(forbidden.status, 403);

	const list = await host.callRoute("GET", "/_astronexus/domains");
	assert.equal(list.status, 200);
	assert.equal(list.body.ok, true);
	assert.equal(list.body.defaultDomainId, "default");
	assert.equal(list.body.supportsSessionDomainInheritance, true);
	assert.deepEqual(list.body.domains.map((domain) => domain.id), ["default", "oss-code", "archived"]);

	const created = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "oss-code",
		cwd: "/work",
		reason: "owner test",
	});
	assert.equal(created.status, 200);
	assert.equal(created.body.ok, true);
	assert.equal(created.body.domainId, "oss-code");
	assert.match(created.body.sessionId, /^session-/);
	assert.equal(created.body.mode, "chat");
	assert.equal(created.body.agentPreset, "standard");
	assert.equal(host.sessionController.requests.at(-1).sessionId, created.body.sessionId);
	assert.equal(host.sessionController.requests.at(-1).agentPreset, "standard");
	const binding = host.domains.sessionDomain(created.body.sessionId);
	assert.equal(binding.domainId, "oss-code");
	assert.equal(binding.source, "owner");
	const agent = host.agents.get(created.body.sessionId);
	assert.equal(host.mode.get(agent).mode, "chat");
	assert.deepEqual(host.permissionPresets.calls.at(-1), {
		sessionId: created.body.sessionId,
		preset: "read-only",
	});
	assert.deepEqual(host.approval.policies.at(-1), {
		sessionId: created.body.sessionId,
		policy: "ask",
	});
	let entries = await auditEntries(host.dbPath);
	const createdAudit = entries.find((entry) => entry.action === "domain.session.create");
	assert.ok(createdAudit);
	assert.equal(createdAudit.outcome, "ok");
	assert.equal(createdAudit.sessionId, created.body.sessionId);
	assert.equal(createdAudit.detail.domainId, "oss-code");

	const unknown = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "no-such-domain",
	});
	assert.equal(unknown.status, 400);
	assert.equal(unknown.body.error.code, "DOMAIN_UNKNOWN");
	const archived = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "archived",
	});
	assert.equal(archived.status, 409);
	assert.equal(archived.body.error.code, "DOMAIN_ARCHIVED");
	const denied = await host.callRoute(
		"POST",
		"/_astronexus/domains/sessions",
		{ domainId: "oss-code" },
		{ principal: { kind: "device" } },
	);
	assert.equal(denied.status, 403);
	entries = await auditEntries(host.dbPath);
	assert.ok(entries.some((entry) => entry.action === "domain.session.create" && entry.outcome === "denied"));
});

test("owner session creation enforces domain workspaceRoots for cwd and workspace references", async () => {
	const workspaces = new Map([
		["ws-ok", { id: "ws-ok", path: "/srv/allowed/ws" }],
		["ws-out", { id: "ws-out", path: "/srv/outside/ws" }],
	]);
	const host = await createHost({
		now: 10_000,
		workspaceRegistry: { get: (id) => workspaces.get(id) },
		config: {
			domains: [
				{
					id: "scoped",
					defaultMode: "build",
					allowedModes: ["build"],
					workspaceRoots: ["/srv/allowed"],
				},
				{
					id: "bad-roots",
					defaultMode: "build",
					allowedModes: ["build"],
					workspaceRoots: ["relative/root"],
				},
			],
		},
	});

	const allowedCwd = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		cwd: "/srv/allowed/project",
	});
	assert.equal(allowedCwd.status, 200);
	assert.equal(host.sessionController.requests.at(-1).cwd, "/srv/allowed/project");
	assert.equal(
		host.agents.get(allowedCwd.body.sessionId).session.header.cwd,
		"/srv/allowed/project",
	);

	const deniedCwd = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		cwd: "/srv/outside/project",
	});
	assert.equal(deniedCwd.status, 403);
	assert.equal(deniedCwd.body.error.code, "DOMAIN_WORKSPACE_ROOT_DENIED");

	// DSH's default directory is not visible to this route, so a restricted domain cannot let
	// session creation pick it implicitly.
	const missingTarget = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
	});
	assert.equal(missingTarget.status, 400);
	assert.equal(missingTarget.body.error.code, "DOMAIN_WORKSPACE_ROOT_REQUIRED");

	const allowedWorkspace = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		workspaceId: "ws-ok",
	});
	assert.equal(allowedWorkspace.status, 200);
	assert.equal(host.sessionController.requests.at(-1).workspaceId, "ws-ok");
	assert.equal(
		host.agents.get(allowedWorkspace.body.sessionId).session.header.cwd,
		"/srv/allowed/ws",
	);

	const deniedWorkspace = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		workspaceId: "ws-out",
	});
	assert.equal(deniedWorkspace.status, 403);
	assert.equal(deniedWorkspace.body.error.code, "DOMAIN_WORKSPACE_ROOT_DENIED");

	const missingWorkspace = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		workspaceId: "ws-missing",
	});
	assert.equal(missingWorkspace.status, 409);
	assert.equal(missingWorkspace.body.error.code, "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE");

	// A root entry that is not an absolute path is not silently ignored: the whole policy is
	// unusable and the request fails closed.
	const badRoots = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "bad-roots",
		cwd: "/srv/allowed/project",
	});
	assert.equal(badRoots.status, 403);
	assert.equal(badRoots.body.error.code, "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE");

	// Denied requests must not reach DSH's session controller (only the two allowed ones did).
	assert.equal(host.sessionController.requests.length, 2);
	const entries = await auditEntries(host.dbPath);
	assert.ok(
		entries.some(
			(entry) =>
				entry.action === "domain.session.create"
				&& entry.outcome === "denied"
				&& entry.detail.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		),
	);
	assert.ok(
		entries.some(
			(entry) =>
				entry.action === "domain.session.create"
				&& entry.outcome === "denied"
				&& entry.detail.code === "DOMAIN_WORKSPACE_ROOT_REQUIRED",
		),
	);
});

test("owner workspaceRoots fail closed when a workspace reference cannot be resolved", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "scoped",
					defaultMode: "build",
					allowedModes: ["build"],
					workspaceRoots: ["/srv/allowed"],
				},
			],
		},
	});
	const response = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "scoped",
		workspaceId: "ws-1",
	});
	assert.equal(response.status, 503);
	assert.equal(response.body.error.code, "DOMAIN_WORKSPACE_ROOT_UNRESOLVABLE");
	assert.equal(host.sessionController.requests.length, 0);
});

test("owner workspaceRoots canonicalize symlinks before allowing a session directory", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-domain-roots-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	symlinkSync(outside, join(root, "link"), "dir");
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		const escaped = await host.callRoute("POST", "/_astronexus/domains/sessions", {
			domainId: "scoped",
			cwd: join(root, "link", "project"),
		});
		assert.equal(escaped.status, 403);
		assert.equal(escaped.body.error.code, "DOMAIN_WORKSPACE_ROOT_DENIED");
		const inside = await host.callRoute("POST", "/_astronexus/domains/sessions", {
			domainId: "scoped",
			cwd: join(root, "project"),
		});
		assert.equal(inside.status, 200);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("native ordinary new sessions enforce workspaceRoots and fail closed on missing cwd", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-native-roots-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				defaultDomainId: "scoped",
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		const allowed = await host.createSession({ cwd: join(root, "project") });
		assert.equal(host.domains.sessionDomain(allowed.sessionId).domainId, "scoped");
		assert.equal(host.agents.get(allowed.sessionId).session.header.cwd, join(root, "project"));

		await assert.rejects(
			host.createSession({ cwd: join(outside, "project") }),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);
		assert.equal(host.sessionController.requests.at(-1).cwd, join(outside, "project"));

		// A native ordinary session without a cwd cannot be admitted to a restricted domain.
		assert.throws(
			() => host.emit("session/created", makeSession("native-missing-cwd", { createdAt: 20_000 })),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_REQUIRED",
		);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("native fork, schedule and subagent sessions enforce inherited domain workspaceRoots", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-native-inherited-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		seedBinding(host.dbPath, {
			sessionId: "parent",
			domainId: "scoped",
			source: "owner",
		});
		host.emit(
			"session/created",
			makeSession("parent", { createdAt: 20_000, cwd: join(root, "project") }),
		);

		// Ordinary fork: the DSH patch pre-binds the child and its header has no parent link.
		host.domains.inheritFork("fork-allowed", "parent");
		host.emit(
			"session/created",
			makeSession("fork-allowed", { createdAt: 20_000, cwd: join(root, "project") }),
		);
		assert.equal(host.domains.sessionDomain("fork-allowed").source, "fork");

		host.domains.inheritFork("fork-denied", "parent");
		assert.throws(
			() =>
				host.emit(
					"session/created",
					makeSession("fork-denied", { createdAt: 20_000, cwd: join(outside, "project") }),
				),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);

		// Schedule `new`/`new_once`: the schedule patch pre-binds the reserved session id.
		host.domains.bindSchedule("schedule-1", "parent");
		host.domains.inheritSchedule("schedule-allowed", "schedule-1");
		host.emit(
			"session/created",
			makeSession("schedule-allowed", { createdAt: 20_000, cwd: join(root, "project") }),
		);
		assert.equal(host.domains.sessionDomain("schedule-allowed").source, "schedule");

		host.domains.inheritSchedule("schedule-denied", "schedule-1");
		assert.throws(
			() =>
				host.emit(
					"session/created",
					makeSession("schedule-denied", { createdAt: 20_000, cwd: join(outside, "project") }),
				),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);

		// Subagents inherit through SessionHeader.parentSession.
		host.emit(
			"session/created",
			makeSession("subagent-allowed", {
				createdAt: 20_000,
				cwd: join(root, "project"),
				origin: "subagent",
				parentSession: "parent",
			}),
		);
		assert.equal(host.domains.sessionDomain("subagent-allowed").source, "subagent");

		assert.throws(
			() =>
				host.emit(
					"session/created",
					makeSession("subagent-denied", {
						createdAt: 20_000,
						cwd: join(outside, "project"),
						origin: "subagent",
						parentSession: "parent",
					}),
				),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);

		// Missing cwd on an inherited restricted domain fails closed too.
		host.domains.inheritFork("fork-missing-cwd", "parent");
		assert.throws(
			() =>
				host.emit(
					"session/created",
					makeSession("fork-missing-cwd", { createdAt: 20_000 }),
				),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_REQUIRED",
		);

		// The unrestricted default domain is unaffected, including a session without a cwd.
		host.emit("session/created", makeSession("default-session", { createdAt: 20_000 }));
		assert.equal(host.domains.sessionDomain("default-session").domainId, "default");
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("native workspaceRoots canonicalize symlinks before admitting a session", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-native-symlink-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	symlinkSync(outside, join(root, "link"), "dir");
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				defaultDomainId: "scoped",
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		assert.throws(
			() =>
				host.emit(
					"session/created",
					makeSession("symlink-escape", {
						createdAt: 20_000,
						cwd: join(root, "link", "project"),
					}),
				),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);
		host.emit(
			"session/created",
			makeSession("symlink-inside", { createdAt: 20_000, cwd: join(root, "project") }),
		);
		assert.equal(host.domains.sessionDomain("symlink-inside").domainId, "scoped");
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("an existing restricted-domain session outside its roots is blocked from every tool", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-native-guard-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		seedBinding(host.dbPath, {
			sessionId: "restored-outside",
			domainId: "scoped",
			source: "owner",
		});
		const restored = makeSession("restored-outside", {
			createdAt: 20_000,
			cwd: join(outside, "project"),
		});
		const restoredAgent = { id: restored.id, session: restored };
		host.agents.byId.set(restored.id, restoredAgent);
		// Simulate a session that was already live/restored before the creation hook could veto.
		assert.equal(
			host.guards[0]({ agent: restoredAgent, name: "read" }).info.code,
			"DOMAIN_WORKSPACE_ROOT_DENIED",
		);
		assert.equal(
			host.guards[0]({ agent: restoredAgent, name: "bash" }).info.code,
			"DOMAIN_WORKSPACE_ROOT_DENIED",
		);

		seedBinding(host.dbPath, {
			sessionId: "restored-inside",
			domainId: "scoped",
			source: "owner",
		});
		const inside = makeSession("restored-inside", {
			createdAt: 20_000,
			cwd: join(root, "project"),
		});
		const insideAgent = { id: inside.id, session: inside };
		host.agents.byId.set(inside.id, insideAgent);
		assert.equal(host.guards[0]({ agent: insideAgent, name: "read" }), undefined);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("owner quarantine resolution into a restricted domain stays subject to workspaceRoots", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-resolve-roots-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				domains: [
					{
						id: "scoped",
						defaultMode: "build",
						allowedModes: ["build"],
						workspaceRoots: [root],
					},
				],
			},
		});
		for (const [sessionId, cwd] of [
			["resolved-outside", join(outside, "project")],
			["resolved-inside", join(root, "project")],
		]) {
			const session = makeSession(sessionId, {
				createdAt: 20_000,
				isSeeded: true,
				cwd,
			});
			host.emit("session/created", session);
			assert.equal(host.domains.sessionDomain(sessionId).domainId, "quarantine");
			const response = await host.callRoute("POST", "/_astronexus/domains/resolve", {
				sessionId,
				domainId: "scoped",
			});
			assert.equal(response.status, 200);
			const agent = { id: sessionId, session };
			host.agents.byId.set(sessionId, agent);
			if (sessionId === "resolved-outside") {
				assert.equal(
					host.guards[0]({ agent, name: "read" }).info.code,
					"DOMAIN_WORKSPACE_ROOT_DENIED",
				);
			} else {
				assert.equal(host.guards[0]({ agent, name: "read" }), undefined);
			}
		}
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("owner route verifies the returned session id and rejects a mismatch", async () => {
	const host = await createHost({
		now: 10_000,
		controllerCreate(request) {
			return { sessionId: "session-different", agentPreset: undefined, request };
		},
	});
	const response = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
	});
	assert.equal(response.status, 409);
	assert.equal(response.body.error.code, "SESSION_ID_MISMATCH");
	// The requested id was durably pre-bound before DSH was called; the mismatch is refused
	// and audited. No session exists under the pre-bound id.
	const preBound = host.domains.sessionDomain(host.sessionController.requests.at(-1).sessionId);
	assert.equal(preBound.domainId, "default");
	assert.equal(preBound.source, "owner");
});

test("owner session creation applies a plan default through the plan command", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{ id: "plan-domain", defaultMode: "plan", allowedModes: ["plan", "chat", "build"] },
			],
		},
	});
	const response = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "plan-domain",
	});
	assert.equal(response.status, 200);
	assert.equal(response.body.mode, "plan");
	const agent = host.agents.get(response.body.sessionId);
	assert.equal(agent.session.planState.active, true);
	assert.equal(host.mode.get(agent).mode, "plan");
});

test("owner quarantine resolution is single-transition and audited", async () => {
	const host = await createHost({ now: 10_000 });
	const quarantined = makeSession("quarantined", { createdAt: 20_000, isSeeded: true });
	host.emit("session/created", quarantined);
	assert.equal(host.domains.sessionDomain("quarantined").domainId, "quarantine");

	const forbidden = await host.callRoute(
		"POST",
		"/_astronexus/domains/resolve",
		{ sessionId: "quarantined", domainId: "default" },
		{ principal: { kind: "device" } },
	);
	assert.equal(forbidden.status, 403);

	const resolved = await host.callRoute("POST", "/_astronexus/domains/resolve", {
		sessionId: "quarantined",
		domainId: "default",
		reason: "owner resolved",
	});
	assert.equal(resolved.status, 200);
	assert.equal(resolved.body.ok, true);
	assert.equal(resolved.body.domainId, "default");
	const binding = host.domains.sessionDomain("quarantined");
	assert.equal(binding.domainId, "default");
	assert.equal(binding.source, "resolve");

	const second = await host.callRoute("POST", "/_astronexus/domains/resolve", {
		sessionId: "quarantined",
		domainId: "default",
	});
	assert.equal(second.status, 409);
	assert.equal(second.body.error.code, "DOMAIN_BINDING_CONFLICT");
	const missing = await host.callRoute("POST", "/_astronexus/domains/resolve", {
		sessionId: "missing",
		domainId: "default",
	});
	assert.equal(missing.status, 404);
	assert.equal(missing.body.error.code, "DOMAIN_BINDING_NOT_FOUND");
	const entries = await auditEntries(host.dbPath);
	assert.ok(entries.some((entry) => entry.action === "domain.resolve" && entry.outcome === "ok"));
	assert.ok(entries.some((entry) => entry.action === "domain.resolve" && entry.outcome === "conflict"));
});

function attachSession(host, session) {
	const agent = { id: session.id, session };
	host.agents.byId.set(session.id, agent);
	host.emit("session/created", session);
	return agent;
}

/**
 * Simulate the DSH approval pipeline around a mutating tool. `ask` requires an answerer;
 * without one the call fails closed before the tool body runs, and a deny does the same.
 */
async function callWithOwnerApproval(host, name, args, exec, answer) {
	const preExecute = host.listeners.get("tools/pre-execute")?.[0];
	assert.equal(typeof preExecute, "function", "tools/pre-execute hook is missing");
	const decision = await preExecute(
		{ name, arguments: args, agent: exec.agent },
		async () => ({ kind: "allow" }),
	);
	if (decision && decision.kind === "ask") {
		if (answer === undefined) throw new Error("NO_ANSWERER");
		if (answer !== "allow") throw new Error("OWNER_DENIED");
	}
	return host.tools[name].execute(args, exec);
}

test("cloud file reads and file searches outside the session workspace ask the owner", async () => {
	const host = await createHost({ now: 10_000 });
	const session = makeSession("read-guard-actor", {
		createdAt: 20_000,
		cwd: "/workspace",
	});
	const agent = attachSession(host, session);
	const preExecute = host.listeners.get("tools/pre-execute")?.[0];
	assert.equal(typeof preExecute, "function", "tools/pre-execute hook is missing");
	const next = async () => ({ kind: "allow" });

	const inside = await preExecute(
		{ name: "read", arguments: { file_path: "/workspace/notes.md" }, agent },
		next,
	);
	assert.equal(inside.kind, "allow");
	const relative = await preExecute(
		{ name: "read", arguments: { file_path: "notes.md" }, agent },
		next,
	);
	assert.equal(relative.kind, "allow");
	const temporary = await preExecute(
		{ name: "read_image", arguments: { file_path: join(tmpdir(), "shot.png") }, agent },
		next,
	);
	assert.equal(temporary.kind, "allow");
	const searchDefault = await preExecute(
		{ name: "glob", arguments: { pattern: "**/*.ts" }, agent },
		next,
	);
	assert.equal(searchDefault.kind, "allow");
	const searchInside = await preExecute(
		{ name: "grep", arguments: { pattern: "secret", path: "/workspace/src" }, agent },
		next,
	);
	assert.equal(searchInside.kind, "allow");

	const outside = await preExecute(
		{ name: "read", arguments: { file_path: "/etc/passwd" }, agent },
		next,
	);
	assert.equal(outside.kind, "ask");
	assert.match(outside.reason, /\/etc\/passwd/);
	assert.match(outside.displayReason.en, /\/etc\/passwd/);
	assert.match(outside.displayReason.zh, /\/etc\/passwd/);
	const searchOutside = await preExecute(
		{ name: "grep", arguments: { pattern: "secret", path: "/etc" }, agent },
		next,
	);
	assert.equal(searchOutside.kind, "ask");
	assert.match(searchOutside.reason, /\/etc/);
	const write = await preExecute(
		{ name: "write", arguments: { file_path: "/etc/passwd" }, agent },
		next,
	);
	assert.equal(write.kind, "allow");
});

test("identity registers domain_list, domain_session_create and domain_resolve", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
					defaultMode: "chat",
					allowedModes: ["chat", "build"],
					tools: { deny: ["bash"] },
					autoMemory: false,
				},
			],
		},
	});
	assert.deepEqual(Object.keys(host.tools).sort(), [
		"domain_list",
		"domain_resolve",
		"domain_session_create",
	]);
});

test("domain_list is read-only, reports the current domain and policy without approval", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			defaultDomainId: "oss-code",
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
					defaultMode: "chat",
					allowedModes: ["chat", "build"],
					agentPreset: "standard",
					permissionPreset: "read-only",
					approvalPolicy: "ask",
					workspaceRoots: ["/srv/allowed"],
					tools: { deny: ["bash"] },
					autoMemory: false,
				},
			],
		},
	});
	const session = makeSession("list-actor", {
		createdAt: 20_000,
		cwd: "/srv/allowed/project",
	});
	const agent = attachSession(host, session);
	const preExecute = host.listeners.get("tools/pre-execute")?.[0];
	const decision = await preExecute(
		{ name: "domain_list", arguments: {}, agent },
		async () => ({ kind: "allow" }),
	);
	assert.equal(decision.kind, "allow");
	const listed = await host.tools.domain_list.execute({}, { agent });
	assert.equal(listed.currentDomainId, "oss-code");
	assert.equal(listed.defaultDomainId, "oss-code");
	assert.equal(listed.supportsSessionDomainInheritance, true);
	const domain = listed.domains.find((entry) => entry.id === "oss-code");
	assert.equal(domain.label, "Open-source code");
	assert.deepEqual(domain.allowedModes, ["chat", "build"]);
	assert.deepEqual(domain.workspaceRoots, ["/srv/allowed"]);
	assert.deepEqual(domain.tools, { allow: [], deny: ["bash"] });
	assert.equal(domain.autoMemory, false);
	assert.equal(domain.agentPreset, "standard");
	assert.equal(domain.permissionPreset, "read-only");
	assert.equal(domain.approvalPolicy, "ask");
});

test("mutating domain tools ask the owner and fail closed without an answerer or on denial", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [{ id: "oss-code", defaultMode: "build", allowedModes: ["build"] }],
		},
	});
	const session = makeSession("approval-actor", { createdAt: 20_000 });
	const agent = attachSession(host, session);
	const exec = { agent };
	const preExecute = host.listeners.get("tools/pre-execute")?.[0];

	const createAsk = await preExecute(
		{ name: "domain_session_create", arguments: { domainId: "oss-code", cwd: "/work" }, agent },
		async () => ({ kind: "allow" }),
	);
	assert.equal(createAsk.kind, "ask");
	assert.match(createAsk.reason, /oss-code/);
	assert.match(createAsk.reason, /\/work/);
	assert.match(createAsk.displayReason.en, /oss-code/);
	assert.match(createAsk.displayReason.zh, /oss-code/);

	const resolveAsk = await preExecute(
		{ name: "domain_resolve", arguments: { sessionId: "q-1", domainId: "oss-code" }, agent },
		async () => ({ kind: "allow" }),
	);
	assert.equal(resolveAsk.kind, "ask");
	assert.match(resolveAsk.reason, /q-1/);
	assert.match(resolveAsk.displayReason.zh, /q-1/);

	// No answerer (headless) and an owner denial both stop before the tool body.
	const requestsBefore = host.sessionController.requests.length;
	await assert.rejects(
		callWithOwnerApproval(host, "domain_session_create", { domainId: "oss-code" }, exec, undefined),
		/NO_ANSWERER/,
	);
	assert.equal(host.sessionController.requests.length, requestsBefore);
	await assert.rejects(
		callWithOwnerApproval(host, "domain_session_create", { domainId: "oss-code" }, exec, "deny"),
		/OWNER_DENIED/,
	);
	assert.equal(host.sessionController.requests.length, requestsBefore);

	// With an owner answer the same call proceeds through the shared owner logic.
	const created = await callWithOwnerApproval(
		host,
		"domain_session_create",
		{ domainId: "oss-code" },
		exec,
		"allow",
	);
	assert.equal(created.domainId, "oss-code");
	assert.match(created.sessionId, /^session-/);
	assert.equal(host.sessionController.requests.length, requestsBefore + 1);
});

test("domain_session_create binds a new session, enforces workspaceRoots and never switches the actor", async () => {
	const base = mkdtempSync(join(tmpdir(), "astronexus-domain-tool-roots-"));
	const root = join(base, "allowed");
	const outside = join(base, "outside");
	mkdirSync(root);
	mkdirSync(outside);
	try {
		const host = await createHost({
			now: 10_000,
			config: {
				domains: [
					{
						id: "scoped",
						defaultMode: "chat",
						allowedModes: ["chat", "build"],
						agentPreset: "standard",
						permissionPreset: "read-only",
						approvalPolicy: "ask",
						workspaceRoots: [root],
					},
					{ id: "archived", defaultMode: "build", allowedModes: ["build"], archived: true },
				],
			},
		});
		const actorSession = makeSession("actor", { createdAt: 20_000 });
		const actorAgent = attachSession(host, actorSession);
		const actorBindingBefore = host.domains.sessionDomain("actor");
		assert.equal(actorBindingBefore.domainId, "default");

		const created = await host.tools.domain_session_create.execute(
			{ domainId: "scoped", cwd: join(root, "project") },
			{ agent: actorAgent },
		);
		assert.match(created.sessionId, /^session-/);
		assert.notEqual(created.sessionId, actorSession.id);
		assert.equal(created.domainId, "scoped");
		assert.equal(created.mode, "chat");
		assert.equal(created.agentPreset, "standard");
		const binding = host.domains.sessionDomain(created.sessionId);
		assert.equal(binding.domainId, "scoped");
		assert.equal(binding.source, "owner");
		const createdAgent = host.agents.get(created.sessionId);
		assert.equal(host.mode.get(createdAgent).mode, "chat");
		assert.deepEqual(host.permissionPresets.calls.at(-1), {
			sessionId: created.sessionId,
			preset: "read-only",
		});
		assert.deepEqual(host.approval.policies.at(-1), {
			sessionId: created.sessionId,
			policy: "ask",
		});

		// The actor keeps its original domain; no tool argument can rebind it.
		assert.equal(host.domains.sessionDomain("actor").domainId, "default");
		assert.equal(host.mode.get(actorAgent).domainId, "default");

		await assert.rejects(
			host.tools.domain_session_create.execute(
				{ domainId: "scoped", cwd: join(outside, "project") },
				{ agent: actorAgent },
			),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_DENIED",
		);
		await assert.rejects(
			host.tools.domain_session_create.execute({ domainId: "scoped" }, { agent: actorAgent }),
			(error) => error.code === "DOMAIN_WORKSPACE_ROOT_REQUIRED",
		);
		await assert.rejects(
			host.tools.domain_session_create.execute(
				{ domainId: "scoped", cwd: join(root, "project"), agentPreset: "other" },
				{ agent: actorAgent },
			),
			(error) => error.code === "DOMAIN_AGENT_PRESET_MISMATCH",
		);
		await assert.rejects(
			host.tools.domain_session_create.execute({ domainId: "missing" }, { agent: actorAgent }),
			(error) => error.code === "DOMAIN_UNKNOWN",
		);
		await assert.rejects(
			host.tools.domain_session_create.execute({ domainId: "archived" }, { agent: actorAgent }),
			(error) => error.code === "DOMAIN_ARCHIVED",
		);

		// Only the one valid call reached DSH's session controller.
		assert.equal(host.sessionController.requests.length, 1);
		const entries = await auditEntries(host.dbPath);
		const toolAudit = entries.find(
			(entry) => entry.action === "domain.session.create" && entry.outcome === "ok",
		);
		assert.ok(toolAudit);
		assert.equal(toolAudit.actor, "owner");
		assert.equal(toolAudit.detail.via, "tool");
		assert.equal(toolAudit.detail.actorSessionId, "actor");
		assert.ok(
			entries.some(
				(entry) =>
					entry.action === "domain.session.create"
					&& entry.outcome === "denied"
					&& entry.detail.code === "DOMAIN_WORKSPACE_ROOT_DENIED"
					&& entry.detail.actorSessionId === "actor",
			),
		);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("domain_resolve resolves another quarantine session once and never the current session", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [{ id: "closed-core", defaultMode: "build", allowedModes: ["build"] }],
		},
	});
	const actorSession = makeSession("resolve-actor", { createdAt: 20_000 });
	const actorAgent = attachSession(host, actorSession);
	assert.equal(host.domains.sessionDomain("resolve-actor").domainId, "default");

	const quarantined = makeSession("quarantined", { createdAt: 20_000, isSeeded: true });
	attachSession(host, quarantined);
	assert.equal(host.domains.sessionDomain("quarantined").domainId, "quarantine");

	const resolved = await host.tools.domain_resolve.execute(
		{ sessionId: "quarantined", domainId: "closed-core", reason: "owner resolved via tool" },
		{ agent: actorAgent },
	);
	assert.equal(resolved.sessionId, "quarantined");
	assert.equal(resolved.domainId, "closed-core");
	assert.equal(resolved.source, "resolve");
	assert.equal(host.domains.sessionDomain("quarantined").domainId, "closed-core");
	assert.equal(host.domains.sessionDomain("resolve-actor").domainId, "default");

	await assert.rejects(
		host.tools.domain_resolve.execute(
			{ sessionId: "quarantined", domainId: "closed-core" },
			{ agent: actorAgent },
		),
		(error) => error.code === "DOMAIN_BINDING_CONFLICT",
	);
	await assert.rejects(
		host.tools.domain_resolve.execute(
			{ sessionId: "missing", domainId: "closed-core" },
			{ agent: actorAgent },
		),
		(error) => error.code === "DOMAIN_BINDING_NOT_FOUND",
	);
	await assert.rejects(
		host.tools.domain_resolve.execute(
			{ sessionId: "resolve-actor", domainId: "closed-core" },
			{ agent: actorAgent },
		),
		/cannot change the current session's domain/,
	);

	const entries = await auditEntries(host.dbPath);
	const audit = entries.find(
		(entry) => entry.action === "domain.resolve" && entry.outcome === "ok",
	);
	assert.ok(audit);
	assert.equal(audit.sessionId, "quarantined");
	assert.equal(audit.actor, "owner");
	assert.equal(audit.detail.via, "tool");
	assert.equal(audit.detail.actorSessionId, "resolve-actor");
});

test("0.2.5 mutating tool names are denied in chat/plan while read-only tools remain allowed", async () => {
	const host = await createHost({ now: 10_000 });
	const session = makeSession("guard-actor", { createdAt: 20_000 });
	const agent = attachSession(host, session);
	const guard = host.guards[0];
	const mutating = [
		"domain_session_create",
		"domain_resolve",
		"episode_forget",
		"client_update",
		"client_update_cancel",
	];
	const readOnly = [
		"domain_list",
		"client_release_list",
		"client_update_status",
		"client_update_audit",
		"permission_usage_list",
	];
	// Build mode permits the tools; the domain/mode guard is the only gate here.
	for (const name of mutating) assert.equal(guard({ agent, name }), undefined);

	const command = host.commandsMap.get("mode");
	const chat = await command.handler({ agent, rawInput: "chat", attachments: [] });
	assert.equal(chat.kind, "success");
	for (const name of mutating) {
		assert.equal(guard({ agent, name }).info.code, "MODE_DENIED", name);
	}
	for (const name of readOnly) assert.equal(guard({ agent, name }), undefined, name);

	const plan = await command.handler({ agent, rawInput: "plan", attachments: [] });
	assert.equal(plan.kind, "success");
	for (const name of mutating) {
		assert.equal(guard({ agent, name }).info.code, "MODE_DENIED", name);
	}
	for (const name of readOnly) assert.equal(guard({ agent, name }), undefined, name);
});
