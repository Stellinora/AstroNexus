import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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
	const workspaceBindings = new Map();
	const defaultWorkspace = {
		version: 2,
		workspaceId: "ws-1",
		name: "ws-1",
		archived: false,
		cloudRoots: ["/workspace"],
		roots: [],
		tools: { allow: [], deny: [] },
		permissionPreset: null,
		approvalPolicy: null,
		network: "allow",
		keyIssue: "allow",
	};
	const definitionOf = (workspaceId) => {
		if (options.workspaceDefinition === null) return undefined;
		if (typeof options.workspaceDefinition === "function") {
			return options.workspaceDefinition(workspaceId);
		}
		if (options.workspaceDefinition !== undefined) return options.workspaceDefinition;
		const defaultIds = new Set(
			["ws-1", options.workspaceId, options.defaultWorkspaceId].filter((value) => typeof value === "string"),
		);
		if (!defaultIds.has(workspaceId)) return undefined;
		return { ...defaultWorkspace, workspaceId, name: workspaceId };
	};
	const workspaceService = {
		defaultWorkspaceId() {
			return options.defaultWorkspaceId ?? options.workspaceId ?? "ws-1";
		},
		sessionWorkspace(sessionId) {
			if (options.workspaceBinding === null) return undefined;
			if (typeof options.workspaceBinding === "function") return options.workspaceBinding(sessionId);
			if (options.workspaceBinding !== undefined) return options.workspaceBinding;
			return workspaceBindings.get(sessionId) ?? {
				sessionId,
				workspaceId: options.workspaceId ?? "ws-1",
				source: "owner",
				parentSessionId: null,
				scheduleId: null,
				createdAt: 0,
				updatedAt: 0,
			};
		},
		workspaceDefinition(workspaceId) {
			return definitionOf(workspaceId);
		},
		ownerBindSession(sessionId, workspaceId) {
			const resolved = workspaceId ?? workspaceService.defaultWorkspaceId();
			const workspace = definitionOf(resolved);
			if (!workspace) {
				throw Object.assign(new Error(`unknown big workspace: ${resolved}`), { code: "WORKSPACE_UNKNOWN" });
			}
			if (workspace.archived) {
				throw Object.assign(new Error(`big workspace is archived: ${resolved}`), { code: "WORKSPACE_ARCHIVED" });
			}
			const existing = workspaceBindings.get(sessionId);
			if (existing !== undefined) {
				if (existing.workspaceId !== resolved) {
					throw Object.assign(new Error("workspace binding conflict"), { code: "WORKSPACE_BINDING_CONFLICT" });
				}
				return existing;
			}
			const binding = {
				sessionId,
				workspaceId: resolved,
				source: "owner",
				parentSessionId: null,
				scheduleId: null,
				createdAt: 0,
				updatedAt: 0,
			};
			workspaceBindings.set(sessionId, binding);
			return binding;
		},
		validateSessionCwd(workspaceId, cwd) {
			if (typeof options.validateSessionCwd === "function") {
				return options.validateSessionCwd(workspaceId, cwd);
			}
			return { ok: true };
		},
		workspaceToolDecision(workspaceId, toolName) {
			if (typeof options.workspaceToolDecision === "function") {
				return options.workspaceToolDecision(workspaceId, toolName);
			}
			return { allowed: true };
		},
	};
	services.set("astronexusWorkspaces", workspaceService);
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
		workspaceService,
		workspaceBindings,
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
					tools: { deny: ["memory_search"] },
					autoMemory: false,
				},
			],
		},
	});
	assert.equal(host.domains.defaultDomainId, "oss-code");
	assert.deepEqual(host.domains.config.domains.map((domain) => domain.id), ["default", "oss-code"]);
	assert.equal(host.domains.getDomain("oss-code").autoMemory, false);
	assert.deepEqual(host.domains.getDomain("oss-code").tools, { allow: [], deny: ["memory_search"] });
	assert.deepEqual(host.domains.listDomains().map((domain) => domain.id), ["default", "oss-code"]);
	assert.equal(host.domains.supportsSessionDomainInheritance, true);
	assert.equal(host.domains.getDomain("missing"), undefined);
	assert.equal(host.domains.sessionDomain("missing-session"), undefined);
	assert.equal(host.domains.scheduleDomain("missing-schedule"), undefined);

	await assert.rejects(
		createHost({ config: { domains: [{ id: "bad", workspaceRoots: ["/srv/a"] }] } }),
		/moved to the big-workspace definition/,
	);
	await assert.rejects(
		createHost({ config: { domains: [{ id: "bad", allowedModes: ["chat"], defaultMode: "plan" }] } }),
		/obsolete identity-domain fields/,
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
			domains: [{ id: "oss-code" }],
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
			domains: [{ id: "oss-code" }],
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
				{ id: "closed-core" },
				{ id: "oss-code" },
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
			domains: [{ id: "oss-code" }],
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

test("a child /mode cannot loosen the ancestor ceiling", async () => {
	const host = await createHost({
		now: 10_000,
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

test("identity-domain tool policies apply only to tools on the identity axis", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "secrets",
					tools: {
						allow: ["memory_search", "memory_remember"],
						deny: ["memory_list"],
					},
				},
				{
					id: "allow-only",
					tools: { allow: ["memory_remember"], deny: [] },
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
	const guard = host.guards[0];

	// Workspace tools are governed by the workspace axis, not by identity-domain tool lists.
	assert.equal(guard({ agent: secretAgent, name: "bash" }), undefined);
	assert.equal(guard({ agent: secretAgent, name: "read" }), undefined);
	assert.equal(guard({ agent: secretAgent, name: "grep" }), undefined);
	assert.equal(guard({ agent: secretAgent, name: "device_delegate" }), undefined);
	// Identity tools use allow/deny, deny wins, and a non-empty allow list is a whitelist.
	assert.equal(guard({ agent: secretAgent, name: "memory_search" }), undefined);
	assert.equal(guard({ agent: secretAgent, name: "memory_list" }).info.code, "DOMAIN_TOOL_DENIED");
	assert.equal(guard({ agent: secretAgent, name: "memory_stats" }).info.code, "DOMAIN_TOOL_NOT_ALLOWED");
	// An operation that carries both axes is subject to both policy sets.
	assert.equal(guard({ agent: secretAgent, name: "schedule_create" }).info.code, "DOMAIN_TOOL_NOT_ALLOWED");

	// An allow entry cannot bypass a chat/plan restriction, while workspace tools still follow
	// the mode guard independently of the identity-domain allow list.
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
	assert.equal(guard({ agent: allowedAgent, name: "memory_remember" }).info.code, "MODE_DENIED");
	assert.equal(guard({ agent: allowedAgent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(guard({ agent: allowedAgent, name: "read" }), undefined);

	// A quarantined identity domain fails closed before tool allow/deny is consulted.
	const quarantined = makeSession("quarantine-session", {
		createdAt: 20_000,
		isSeeded: true,
	});
	const quarantinedAgent = { id: quarantined.id, session: quarantined };
	host.agents.byId.set(quarantined.id, quarantinedAgent);
	host.emit("session/created", quarantined);
	assert.equal(guard({ agent: quarantinedAgent, name: "read" }).info.code, "DOMAIN_UNRESOLVED");
});

test("identity snapshot and mode view expose read-only domain information", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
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
	assert.equal(identity.workspaceId, "ws-1");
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
	assert.equal("allowedModes" in view, false);
	assert.equal("defaultMode" in view.domain, false);
	assert.equal(view.readOnly, true);

	const quarantined = definition.wire.view({
		mode: "build",
		sessionId: "q",
		domainId: "quarantine",
	});
	assert.equal(quarantined.domainId, "quarantine");
	assert.equal(quarantined.domain, null);
	assert.deepEqual(quarantined.modes, ["plan", "chat", "build"]);
	assert.equal("allowedModes" in quarantined, false);
	assert.equal(quarantined.readOnly, false);
});

test("owner domain routes require auth, create pre-bound sessions, apply defaults and audit", async () => {
	const host = await createHost({
		now: 10_000,
		workspaceDefinition: {
			version: 2,
			workspaceId: "ws-1",
			name: "ws-1",
			archived: false,
			cloudRoots: ["/workspace"],
			roots: [],
			tools: { allow: [], deny: [] },
			permissionPreset: "read-only",
			approvalPolicy: "ask",
		},
		config: {
			domains: [
				{
					id: "oss-code",
					label: "Open-source code",
				},
				{
					id: "archived",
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
	assert.equal(created.body.workspaceId, "ws-1");
	assert.equal(created.body.mode, "build");
	assert.equal("agentPreset" in created.body, false);
	assert.equal(host.sessionController.requests.at(-1).sessionId, created.body.sessionId);
	assert.equal(host.sessionController.requests.at(-1).agentPreset, undefined);
	const binding = host.domains.sessionDomain(created.body.sessionId);
	assert.equal(binding.domainId, "oss-code");
	assert.equal(binding.source, "owner");
	const workspaceBinding = host.workspaceService.sessionWorkspace(created.body.sessionId);
	assert.equal(workspaceBinding.workspaceId, "ws-1");
	const agent = host.agents.get(created.body.sessionId);
	assert.equal(host.mode.get(agent).mode, "build");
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
	assert.equal(createdAudit.detail.workspaceId, "ws-1");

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

test("owner can create, edit and archive identity domains, and definitions persist", async () => {
	const config = {
		domains: [
			{
				id: "oss-code",
				label: "Open-source code",
				tools: { allow: ["memory_search"], deny: [] },
				autoMemory: false,
			},
		],
	};
	const host = await createHost({ config });
	const created = await host.callRoute("POST", "/_astronexus/domains/create", {
		id: "research",
		label: "Research",
		description: "Long-running research",
		tools: { allow: ["memory_search"], deny: [] },
		autoMemory: false,
	});
	assert.equal(created.status, 200);
	assert.equal(created.body.ok, true);
	assert.equal(created.body.domain.id, "research");
	assert.equal(host.domains.getDomain("research").label, "Research");
	assert.equal(host.domains.getDomain("research").autoMemory, false);

	let list = await host.callRoute("GET", "/_astronexus/domains");
	assert.deepEqual(list.body.domains.map((domain) => domain.id), ["default", "oss-code", "research"]);
	const duplicate = await host.callRoute("POST", "/_astronexus/domains/create", {
		id: "research",
		label: "Research",
	});
	assert.equal(duplicate.status, 409);

	const updated = await host.callRoute("POST", "/_astronexus/domains/update", {
		id: "research",
		label: "Research v2",
		description: "Updated",
		tools: { allow: [], deny: ["memory_search"] },
		autoMemory: true,
	});
	assert.equal(updated.status, 200);
	assert.equal(host.domains.getDomain("research").label, "Research v2");
	assert.deepEqual(host.domains.getDomain("research").tools, {
		allow: [],
		deny: ["memory_search"],
	});
	assert.equal(host.domains.getDomain("research").autoMemory, true);

	const configUpdated = await host.callRoute("POST", "/_astronexus/domains/update", {
		id: "oss-code",
		label: "Open-source",
		description: "Edited config domain",
		tools: { allow: [], deny: ["memory_search"] },
		autoMemory: true,
	});
	assert.equal(configUpdated.status, 200);
	assert.equal(host.domains.getDomain("oss-code").label, "Open-source");

	const defaultUpdate = await host.callRoute("POST", "/_astronexus/domains/update", {
		id: "default",
		label: "Changed",
	});
	assert.equal(defaultUpdate.status, 409);
	const defaultArchive = await host.callRoute("POST", "/_astronexus/domains/archive", {
		id: "default",
		archived: true,
	});
	assert.equal(defaultArchive.status, 409);

	const archived = await host.callRoute("POST", "/_astronexus/domains/archive", {
		id: "research",
		archived: true,
	});
	assert.equal(archived.status, 200);
	assert.equal(host.domains.getDomain("research").archived, true);
	const archivedSession = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "research",
	});
	assert.equal(archivedSession.status, 409);
	const unarchived = await host.callRoute("POST", "/_astronexus/domains/archive", {
		id: "research",
		archived: false,
	});
	assert.equal(unarchived.status, 200);
	assert.equal(host.domains.getDomain("research").archived, false);

	const unknown = await host.callRoute("POST", "/_astronexus/domains/update", {
		id: "missing",
		label: "Missing",
	});
	assert.equal(unknown.status, 400);
	const extra = await host.callRoute("POST", "/_astronexus/domains/update", {
		id: "research",
		label: "Research v2",
		permissionPreset: "read-only",
	});
	assert.equal(extra.status, 400);
	const denied = await host.callRoute(
		"POST",
		"/_astronexus/domains/archive",
		{ id: "research", archived: true },
		{ principal: { kind: "device" } },
	);
	assert.equal(denied.status, 403);

	const entries = await auditEntries(host.dbPath);
	for (const action of ["domain.create", "domain.update", "domain.archive"]) {
		assert.ok(entries.some((entry) => entry.action === action && entry.outcome === "ok"), action);
	}
	assert.ok(entries.some((entry) => entry.action === "domain.create" && entry.outcome === "error"));

	const reopened = await createHost({ dbPath: host.dbPath, config });
	assert.equal(reopened.domains.getDomain("research").label, "Research v2");
	assert.equal(reopened.domains.getDomain("oss-code").label, "Open-source");
	assert.deepEqual(reopened.domains.listDomains().map((domain) => domain.id), [
		"default",
		"oss-code",
		"research",
	]);
});

test("owner session creation uses the default big workspace and rejects unknown/archived workspaces", async () => {
	const host = await createHost({ now: 10_000 });
	const created = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		cwd: "/workspace/project",
	});
	assert.equal(created.status, 200);
	assert.equal(created.body.workspaceId, "ws-1");
	assert.equal(host.workspaceService.sessionWorkspace(created.body.sessionId).workspaceId, "ws-1");
	assert.equal(host.sessionController.requests.at(-1).cwd, "/workspace/project");

	const unknown = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		workspaceId: "no-such-workspace",
		cwd: "/workspace/project",
	});
	assert.equal(unknown.status, 400);
	assert.equal(unknown.body.error.code, "WORKSPACE_UNKNOWN");

	const archivedHost = await createHost({
		now: 10_000,
		workspaceDefinition: (workspaceId) => ({
			version: 2,
			workspaceId,
			name: workspaceId,
			archived: workspaceId === "ws-archived",
			cloudRoots: ["/workspace"],
			roots: [],
			tools: { allow: [], deny: [] },
			permissionPreset: null,
			approvalPolicy: null,
		}),
	});
	const archived = await archivedHost.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		workspaceId: "ws-archived",
		cwd: "/workspace/project",
	});
	assert.equal(archived.status, 409);
	assert.equal(archived.body.error.code, "WORKSPACE_ARCHIVED");
});

test("owner session creation validates the workspace cwd and maps the DSH workspace request separately", async () => {
	const workspaces = new Map([["dsh-1", { id: "dsh-1", path: "/workspace/dsh" }]]);
	const host = await createHost({
		now: 10_000,
		workspaceRegistry: { get: (id) => workspaces.get(id) },
		validateSessionCwd: (_workspaceId, cwd) => (typeof cwd === "string" && cwd.startsWith("/workspace")
			? { ok: true }
			: { ok: false, code: "WORKSPACE_CWD_DENIED", reason: "outside big workspace cloudRoots" }),
	});
	const denied = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		cwd: "/outside/project",
	});
	assert.equal(denied.status, 403);
	assert.equal(denied.body.error.code, "WORKSPACE_CWD_DENIED");

	const withDshWorkspace = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		workspaceId: "ws-1",
		dshWorkspaceId: "dsh-1",
	});
	assert.equal(withDshWorkspace.status, 200);
	assert.equal(withDshWorkspace.body.workspaceId, "ws-1");
	assert.equal(host.sessionController.requests.at(-1).workspaceId, "dsh-1");
	assert.equal(host.agents.get(withDshWorkspace.body.sessionId).session.header.cwd, "/workspace/dsh");

	const conflict = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		cwd: "/workspace/project",
		dshWorkspaceId: "dsh-1",
	});
	assert.equal(conflict.status, 400);
	assert.equal(conflict.body.error.code, "INVALID_BODY");
});

test("owner session creation rejects removed agentPreset and requires a workspace service", async () => {
	const host = await createHost({ now: 10_000 });
	const rejected = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		cwd: "/workspace/project",
		agentPreset: "standard",
	});
	assert.equal(rejected.status, 400);
	assert.equal(rejected.body.error.code, "INVALID_BODY");

	host.services.delete("astronexusWorkspaces");
	const unavailable = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
		cwd: "/workspace/project",
	});
	assert.equal(unavailable.status, 503);
	assert.equal(unavailable.body.error.code, "WORKSPACE_UNAVAILABLE");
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

test("owner session creation preflights workspace permission defaults", async () => {
	const host = await createHost({
		now: 10_000,
		workspaceDefinition: {
			version: 2,
			workspaceId: "ws-1",
			name: "ws-1",
			archived: false,
			cloudRoots: ["/workspace"],
			roots: [],
			tools: { allow: [], deny: [] },
			permissionPreset: "not-configured",
			approvalPolicy: null,
		},
	});
	const response = await host.callRoute("POST", "/_astronexus/domains/sessions", {
		domainId: "default",
	});
	assert.equal(response.status, 400);
	assert.equal(response.body.error.code, "WORKSPACE_PERMISSION_PRESET_UNKNOWN");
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
					tools: { deny: ["memory_search"] },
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
					tools: { deny: ["memory_search"] },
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
	assert.deepEqual(domain.tools, { allow: [], deny: ["memory_search"] });
	assert.equal(domain.autoMemory, false);
	for (const removed of [
		"defaultMode",
		"allowedModes",
		"agentPreset",
		"permissionPreset",
		"approvalPolicy",
		"workspaceRoots",
	]) {
		assert.equal(removed in domain, false, `${removed} must not be returned`);
	}
});

test("mutating domain tools ask the owner and fail closed without an answerer or on denial", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [{ id: "oss-code" }],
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

test("domain_session_create binds both axes, supports workspace inheritance/selection and never switches the actor", async () => {
	const host = await createHost({
		now: 10_000,
		workspaceDefinition: (workspaceId) => ({
			version: 2,
			workspaceId,
			name: workspaceId,
			archived: false,
			cloudRoots: ["/allowed"],
			roots: [],
			tools: { allow: [], deny: [] },
			permissionPreset: workspaceId === "ws-1" ? "read-only" : null,
			approvalPolicy: workspaceId === "ws-1" ? "ask" : null,
		}),
		validateSessionCwd: (_workspaceId, cwd) => (
			typeof cwd === "string" && (cwd === "/allowed" || cwd.startsWith("/allowed/"))
				? { ok: true }
				: { ok: false, code: "WORKSPACE_CWD_DENIED", reason: "outside big workspace cloudRoots" }
		),
		config: {
			domains: [{ id: "scoped" }, { id: "archived", archived: true }],
		},
	});
	const actorSession = makeSession("actor", { createdAt: 20_000, cwd: "/allowed/actor" });
	const actorAgent = attachSession(host, actorSession);
	assert.equal(host.domains.sessionDomain("actor").domainId, "default");

	// No workspaceId: the new session inherits the calling session's big workspace.
	const created = await host.tools.domain_session_create.execute(
		{ domainId: "scoped", cwd: "/allowed/project" },
		{ agent: actorAgent },
	);
	assert.match(created.sessionId, /^session-/);
	assert.notEqual(created.sessionId, actorSession.id);
	assert.equal(created.domainId, "scoped");
	assert.equal(created.workspaceId, "ws-1");
	assert.equal(created.mode, "build");
	assert.equal("agentPreset" in created, false);
	const binding = host.domains.sessionDomain(created.sessionId);
	assert.equal(binding.domainId, "scoped");
	assert.equal(binding.source, "owner");
	assert.equal(host.workspaceService.sessionWorkspace(created.sessionId).workspaceId, "ws-1");
	const createdAgent = host.agents.get(created.sessionId);
	assert.equal(host.mode.get(createdAgent).mode, "build");
	assert.deepEqual(host.permissionPresets.calls.at(-1), {
		sessionId: created.sessionId,
		preset: "read-only",
	});
	assert.deepEqual(host.approval.policies.at(-1), {
		sessionId: created.sessionId,
		policy: "ask",
	});

	// The actor keeps both of its original bindings; no tool argument can rebind it.
	assert.equal(host.domains.sessionDomain("actor").domainId, "default");
	assert.equal(host.workspaceService.sessionWorkspace("actor").workspaceId, "ws-1");

	// An explicit big-workspace selection is honored and pre-bound on all three ids.
	const selected = await host.tools.domain_session_create.execute(
		{ domainId: "scoped", workspaceId: "ws-2", cwd: "/allowed/other" },
		{ agent: actorAgent },
	);
	assert.equal(selected.domainId, "scoped");
	assert.equal(selected.workspaceId, "ws-2");
	assert.equal(selected.mode, "build");
	assert.equal(host.workspaceService.sessionWorkspace(selected.sessionId).workspaceId, "ws-2");

	await assert.rejects(
		host.tools.domain_session_create.execute(
			{ domainId: "scoped", cwd: "/outside/project" },
			{ agent: actorAgent },
		),
		(error) => error.code === "WORKSPACE_CWD_DENIED",
	);
	await assert.rejects(
		host.tools.domain_session_create.execute({ domainId: "missing" }, { agent: actorAgent }),
		(error) => error.code === "DOMAIN_UNKNOWN",
	);
	await assert.rejects(
		host.tools.domain_session_create.execute({ domainId: "archived" }, { agent: actorAgent }),
		(error) => error.code === "DOMAIN_ARCHIVED",
	);

	// Only the two valid calls reached DSH's session controller.
	assert.equal(host.sessionController.requests.length, 2);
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
				&& entry.detail.code === "WORKSPACE_CWD_DENIED"
				&& entry.detail.actorSessionId === "actor",
		),
	);
});

test("domain_resolve resolves another quarantine session once and never the current session", async () => {
	const host = await createHost({
		now: 10_000,
		config: {
			domains: [{ id: "closed-core" }],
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
