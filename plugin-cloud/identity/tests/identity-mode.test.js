import assert from "node:assert/strict";
import test from "node:test";

import { apply } from "../lib/index.js";

function makeSession(id = "session-1", header = {}) {
	const session = {
		id,
		header: {
			id,
			createdAt: 1_700_000_000_000,
			cwd: "/workspace",
			...header,
		},
		events: [],
		append(type, data) {
			this.events.push({ type, data });
		},
	};
	return session;
}

function createHost(options = {}) {
	const { planAvailable = true } = options;
	const services = new Map();
	const sections = new Map();
	const guards = [];
	const listeners = new Map();
	const commands = new Map();
	const disposers = [];
	let definition;
	const agents = {
		open: false,
		byId: new Map(),
		turnBoundaryOf() {
			return { openTurnStartSeq: this.open ? 1 : null };
		},
		get(id) {
			return this.byId.get(id);
		},
	};
	const workspaceService = {
		defaultWorkspaceId: () => options.defaultWorkspaceId ?? "ws-1",
		sessionWorkspace(sessionId) {
			if (options.workspaceBinding === null) return undefined;
			if (typeof options.workspaceBinding === "function") return options.workspaceBinding(sessionId);
			if (options.workspaceBinding !== undefined) return options.workspaceBinding;
			return {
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
			if (options.workspaceDefinition === null) return undefined;
			if (typeof options.workspaceDefinition === "function") return options.workspaceDefinition(workspaceId);
			if (options.workspaceDefinition !== undefined) return options.workspaceDefinition;
			return {
				version: 2,
				workspaceId,
				name: workspaceId,
				archived: false,
				cloudRoots: ["/workspace"],
				roots: [],
				tools: { allow: [], deny: [] },
				permissionPreset: null,
				approvalPolicy: null,
			};
		},
		ownerBindSession(sessionId, workspaceId) {
			return {
				sessionId,
				workspaceId: workspaceId ?? options.defaultWorkspaceId ?? "ws-1",
				source: "owner",
			};
		},
		validateSessionCwd(workspaceId, cwd) {
			return typeof options.validateSessionCwd === "function"
				? options.validateSessionCwd(workspaceId, cwd)
				: { ok: true };
		},
		workspaceToolDecision(workspaceId, toolName) {
			return typeof options.workspaceToolDecision === "function"
				? options.workspaceToolDecision(workspaceId, toolName)
				: { allowed: true };
		},
	};
	services.set("astronexusWorkspaces", workspaceService);
	const ctx = {
		services,
		sections,
		guards,
		listeners,
		commands,
		agents,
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
			if (name === "planMode") return planMode;
			return services.get(name);
		},
		on(name, listener) {
			const list = listeners.get(name) ?? [];
			list.push(listener);
			listeners.set(name, list);
			return () => {};
		},
		inject(deps, callback) {
			if (deps.includes("commands")) callback(ctx);
		},
		commands: {
			register(command) {
				commands.set(command.name, command);
				return () => commands.delete(command.name);
			},
			async execute(agent, line) {
				if (!planAvailable) return undefined;
				if (line === "/plan") {
					agent.session.planState = { active: true, wanted: null, running: null, entered: true };
					return { commandId: "plan-on", result: { kind: "success", text: "Plan mode on." } };
				}
				if (line === "/plan off") {
					agent.session.planState = { active: false, wanted: null, running: null, entered: true };
					return { commandId: "plan-off", result: { kind: "success", text: "Plan mode off." } };
				}
				return undefined;
			},
		},
		sessionProjections: {
			stateOf(session, key) {
				return key === "plan" ? session.planState : undefined;
			},
			async register(value) {
				definition = value;
				return {
					stateOf(session, key) {
						if (key === "plan") return session.planState;
						let state = value.init(session.header, 0);
						for (const event of session.events) state = value.apply(state, event);
						return state;
					},
					dispose() {
						return Promise.resolve();
					},
				};
			},
		},
		systemPrompt: {
			section(value) {
				sections.set(value.name, value);
				return () => sections.delete(value.name);
			},
		},
		tools: {
			guard(fn) {
				guards.push(fn);
				return () => {
					const index = guards.indexOf(fn);
					if (index >= 0) guards.splice(index, 1);
				};
			},
		},
	};
	return {
		ctx,
		agents,
		commands,
		sections,
		guards,
		listeners,
		services,
		definition: () => definition,
		workspaceService,
	};
}

async function host(options = {}) {
	const state = createHost(options);
	await apply(state.ctx, { dbPath: ":memory:", ...(options.config ?? {}) });
	const session = makeSession("session-1", options.header ?? {});
	const agent = { id: session.id, session };
	state.agents.byId.set(session.id, agent);
	return { ...state, session, agent, identity: state.services.get("astronexusIdentity"), mode: state.services.get("astronexusMode") };
}

test("identity is an immutable frozen session snapshot and mode changes do not alter it", async () => {
	const { identity, mode, session, agent, agents } = await host({
		// The deployment-level workspaceId is legacy/ignored; the snapshot must use the
		// session's immutable workspace binding instead.
		config: { identityId: "id-1", ownerId: "alice", tenantId: "acme", workspaceId: "deployment-label" },
		header: { origin: "side", parentSession: "session-0", agentPreset: "standard" },
	});
	// A side conversation has a trusted parent; register it so its mode is known.
	const parentSession = makeSession("session-0", { createdAt: 1_700_000_000_000 });
	agents.byId.set(parentSession.id, { id: parentSession.id, session: parentSession });
	const before = identity.get(session);
	assert.equal(before.identityId, "id-1");
	assert.equal(before.ownerId, "alice");
	assert.equal(before.tenantId, "acme");
	assert.equal(before.workspaceId, "ws-1");
	assert.equal(before.sessionId, "session-1");
	assert.equal(before.cwd, "/workspace");
	assert.equal(before.origin, "side");
	assert.equal(before.parentSession, "session-0");
	assert.equal(before.agentPreset, "standard");
	assert.ok(Object.isFrozen(before));

	assert.equal(mode.set(agent, "chat"), "committed");
	const after = identity.get(session);
	assert.equal(after.identityId, before.identityId);
	assert.equal(after.ownerId, before.ownerId);
	assert.equal(after.tenantId, before.tenantId);
	assert.equal(after.workspaceId, before.workspaceId);
	assert.equal(after.sessionId, before.sessionId);
	assert.equal(after.cwd, before.cwd);
	assert.equal(after.origin, before.origin);
});

test("mode defaults to build and persists chat/build through the astronexus/mode event", async () => {
	const { mode, session, agent } = await host();
	assert.equal(mode.get(agent).mode, "build");
	assert.equal(mode.set(agent, "chat"), "committed");
	assert.deepEqual(session.events.at(-1), { type: "astronexus/mode", data: { mode: "chat" } });
	assert.equal(mode.get(agent).mode, "chat");
	assert.equal(mode.set(agent, "build"), "committed");
	assert.deepEqual(session.events.at(-1), { type: "astronexus/mode", data: { mode: "build" } });
	assert.equal(mode.get(agent).mode, "build");
});

test("an open turn queues a mode switch and pre-step commits it", async () => {
	const { mode, agents, session, agent, listeners } = await host();
	agents.open = true;
	assert.equal(mode.set(agent, "chat"), "queued");
	assert.equal(session.events.length, 0);
	assert.equal(mode.get(agent).pending, "chat");
	assert.equal(mode.get(agent).committed, "build");
	const preStep = listeners.get("agent/pre-step")[0];
	const decision = await preStep({ agent, signal: { aborted: false } }, async () => ({ kind: "continue" }));
	assert.equal(decision.kind, "continue");
	assert.deepEqual(session.events.at(-1), { type: "astronexus/mode", data: { mode: "chat" } });
	assert.equal(mode.get(agent).pending, null);
	assert.equal(mode.get(agent).mode, "chat");
});

test("the mode guard blocks mutating tools in chat/plan but allows read-only tools and exit_plan_mode", async () => {
	const { mode, guards, agent } = await host();
	const guard = guards[0];
	assert.equal(guard({ agent, name: "bash" }), undefined);
	assert.equal(mode.set(agent, "chat"), "committed");
	assert.equal(guard({ agent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(guard({ agent, name: "write" }).info.code, "MODE_WRITE_TARGET_DENIED");
	assert.equal(guard({ agent, name: "run_code" }).info.code, "MODE_DENIED");
	assert.equal(guard({ agent, name: "device_delegate" }).info.code, "MODE_DENIED");
	// Deliverables and temporary files stay writable in chat/plan; everything else is denied.
	assert.equal(guard({ agent, name: "write", arguments: { file_path: "/workspace/report.md" } }), undefined);
	assert.equal(guard({ agent, name: "edit", arguments: { file_path: "notes.md" } }), undefined);
	assert.equal(guard({ agent, name: "write", arguments: { file_path: "/etc/passwd" } }).info.code, "MODE_WRITE_TARGET_DENIED");
	assert.equal(guard({ agent, name: "write", arguments: { file_path: "/workspace/../etc/passwd" } }).info.code, "MODE_WRITE_TARGET_DENIED");
	assert.equal(
		guard({
			agent,
			name: "apply_patch",
			arguments: { input: "*** Begin Patch\n*** Add File: /workspace/report.md\n+hello\n*** End Patch" },
		}),
		undefined,
	);
	assert.equal(
		guard({
			agent,
			name: "apply_patch",
			arguments: { input: "*** Begin Patch\n*** Add File: /etc/passwd\n+hello\n*** End Patch" },
		}).info.code,
		"MODE_WRITE_TARGET_DENIED",
	);
	assert.equal(guard({ agent, name: "read" }), undefined);
	assert.equal(guard({ agent, name: "web_search" }), undefined);
	assert.equal(guard({ agent, name: "memory_search" }), undefined);
	assert.equal(guard({ agent, name: "exit_plan_mode" }), undefined);
});

test("plan mode is delegated to /plan and keeps the same read-only guard", async () => {
	const { mode, guards, commands, session, agent } = await host();
	const command = commands.get("mode");
	const result = await command.handler({ agent, rawInput: "plan", attachments: [] });
	assert.equal(result.kind, "success");
	assert.equal(session.planState.active, true);
	assert.equal(mode.get(agent).mode, "plan");
	assert.equal(guards[0]({ agent, name: "bash" }).info.code, "MODE_DENIED");
	assert.equal(guards[0]({ agent, name: "read" }), undefined);
	assert.equal(guards[0]({ agent, name: "write", arguments: { file_path: "/workspace/plan.md" } }), undefined);
	assert.equal(guards[0]({ agent, name: "write", arguments: { file_path: "/etc/passwd" } }).info.code, "MODE_WRITE_TARGET_DENIED");
});

test("the /mode command validates input, reports the current mode, and exits plan for chat/build", async () => {
	const { mode, commands, session, agent } = await host();
	session.planState = { active: true, wanted: null, running: null, entered: true };
	const command = commands.get("mode");
	const current = await command.handler({ agent, rawInput: "", attachments: [] });
	assert.match(current.text, /Current mode: plan/);
	const invalid = await command.handler({ agent, rawInput: "nope", attachments: [] });
	assert.equal(invalid.kind, "error");
	const attachments = await command.handler({ agent, rawInput: "chat", attachments: [{ id: "x" }] });
	assert.equal(attachments.kind, "error");
	const chat = await command.handler({ agent, rawInput: "chat", attachments: [] });
	assert.equal(chat.kind, "success");
	assert.equal(session.planState.active, false);
	assert.equal(mode.get(agent).mode, "chat");
	assert.deepEqual(session.events.at(-1), { type: "astronexus/mode", data: { mode: "chat" } });
});

test("prompt policy/status sections reflect chat and plan, and build has no policy", async () => {
	const { sections, mode, session, agent } = await host();
	const policy = sections.get("astronexus:mode:policy");
	const status = sections.get("astronexus:mode:status");
	assert.equal(policy.text({ agent }), "");
	assert.match(status.text({ agent }), /build/);
	assert.equal(mode.set(agent, "chat"), "committed");
	assert.match(policy.text({ agent }), /deliverables/);
	assert.match(policy.text({ agent }), /temporary areas/);
	assert.match(status.text({ agent }), /chat/);
	session.planState = { active: true, wanted: null, running: null, entered: true };
	assert.match(policy.text({ agent }), /mode plan/);
	assert.match(policy.text({ agent }), /deliverables/);
	assert.match(status.text({ agent }), /plan/);
});

test("the /identity command reports the immutable snapshot without changing it", async () => {
	const { commands, agent, identity, session } = await host({
		config: { identityId: "id-1", ownerId: "alice", tenantId: "acme", workspaceId: "deployment-label" },
	});
	const command = commands.get("identity");
	assert.ok(command, "identity command missing");
	const before = identity.get(session);
	const result = command.handler({ agent });
	assert.equal(result.kind, "success");
	assert.match(result.text, /identityId: id-1/);
	assert.match(result.text, /ownerId: alice/);
	assert.match(result.text, /tenantId: acme/);
	assert.match(result.text, /workspaceId: ws-1/);
	assert.deepEqual(identity.get(session), before);
});

test("invalid mode events fail closed through the projection", async () => {
	const { definition } = await host();
	assert.throws(
		() => definition().apply({ mode: "build" }, { type: "astronexus/mode", data: { mode: "unknown" } }),
		(error) => error.code === "MODE_STATE_UNAVAILABLE",
	);
});

test("plan mode is unavailable when the /plan command is absent", async () => {
	const { commands, agent } = await host({ planAvailable: false });
	const result = await commands.get("mode").handler({ agent, rawInput: "plan", attachments: [] });
	assert.equal(result.kind, "error");
	assert.match(result.text, /unavailable/);
});

test("the guard requires both identity and workspace bindings for every tool", async () => {
	const unbound = await host({ workspaceBinding: null });
	for (const name of ["read", "memory_search", "ask_user_question"]) {
		assert.equal(unbound.guards[0]({ agent: unbound.agent, name }).info.code, "WORKSPACE_UNRESOLVED");
	}
	const quarantinedWorkspace = await host({
		workspaceBinding: {
			sessionId: "session-1",
			workspaceId: "quarantine",
			source: "quarantine",
		},
	});
	assert.equal(
		quarantinedWorkspace.guards[0]({ agent: quarantinedWorkspace.agent, name: "read" }).info.code,
		"WORKSPACE_UNRESOLVED",
	);
	const missingDomain = await host({
		header: { origin: "side", createdAt: Date.now() + 60_000 },
	});
	assert.equal(
		missingDomain.guards[0]({ agent: missingDomain.agent, name: "read" }).info.code,
		"DOMAIN_UNRESOLVED",
	);
	const unavailableService = await host();
	unavailableService.services.delete("astronexusWorkspaces");
	assert.equal(
		unavailableService.guards[0]({ agent: unavailableService.agent, name: "read" }).info.code,
		"WORKSPACE_UNAVAILABLE",
	);
});

test("workspace policy applies only to workspace-owned tools", async () => {
	const cwdDenied = await host({
		validateSessionCwd: () => ({ ok: false, code: "WORKSPACE_CWD_DENIED", reason: "outside roots" }),
	});
	assert.equal(
		cwdDenied.guards[0]({ agent: cwdDenied.agent, name: "read" }).info.code,
		"WORKSPACE_CWD_DENIED",
	);
	assert.equal(cwdDenied.guards[0]({ agent: cwdDenied.agent, name: "memory_search" }), undefined);

	const readDenied = await host({
		workspaceToolDecision: (_workspaceId, name) => (name === "read"
			? { allowed: false, code: "WORKSPACE_TOOL_DENIED", reason: "read is not in the workspace allow list" }
			: { allowed: true }),
	});
	assert.equal(
		readDenied.guards[0]({ agent: readDenied.agent, name: "read" }).info.code,
		"WORKSPACE_TOOL_DENIED",
	);
	assert.equal(readDenied.guards[0]({ agent: readDenied.agent, name: "memory_search" }), undefined);

	const archived = await host({
		workspaceDefinition: {
			version: 2,
			workspaceId: "ws-1",
			name: "ws-1",
			archived: true,
			cloudRoots: ["/workspace"],
			roots: [],
			tools: { allow: [], deny: [] },
		},
	});
	assert.equal(
		archived.guards[0]({ agent: archived.agent, name: "memory_search" }).info.code,
		"WORKSPACE_ARCHIVED",
	);
});

test("unknown tools are denied; identity tool policies no longer restrict workspace tools", async () => {
	const unknown = await host();
	assert.equal(
		unknown.guards[0]({ agent: unknown.agent, name: "new_unclassified_tool" }).info.code,
		"TOOL_OWNERSHIP_UNCLASSIFIED",
	);

	const restricted = await host({
		config: {
			defaultDomainId: "limited",
			domains: [{ id: "limited", tools: { allow: ["memory_search"], deny: ["memory_list"] } }],
		},
	});
	assert.equal(restricted.guards[0]({ agent: restricted.agent, name: "read" }), undefined);
	assert.equal(restricted.guards[0]({ agent: restricted.agent, name: "memory_list" }).info.code, "DOMAIN_TOOL_DENIED");
	assert.equal(restricted.guards[0]({ agent: restricted.agent, name: "memory_search" }), undefined);
	assert.equal(
		restricted.guards[0]({ agent: restricted.agent, name: "memory_stats" }).info.code,
		"DOMAIN_TOOL_NOT_ALLOWED",
	);
});
