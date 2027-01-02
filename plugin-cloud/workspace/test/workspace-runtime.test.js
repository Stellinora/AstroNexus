import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { normalizeWorkspaceDefinition } from "@astronexus/dsh-domain/workspace/config.ts";
import { workspaceTargetRef } from "@astronexus/dsh-domain/executor/workspace-target.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";

import { apply } from "../index.js";

function request(method, url, body) {
  return {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
}

function response() {
  let captured;
  return {
    res: {
      writableEnded: false,
      writeHead(status, headers) {
        captured = { status, headers, body: "" };
      },
      setHeader() {},
      end(body) {
        if (captured) captured.body = body === undefined ? "" : String(body);
        this.writableEnded = true;
      },
    },
    captured: () => captured,
  };
}

function createHost({
  now = () => 1_000,
  defaultWorkspaceId,
  bootstrapDefaultWorkspace,
  bootstrapCloudRoot,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-workspace-runtime-"));
  const storeRoot = join(dir, "workspaces");
  const cloudRoot = join(dir, "cloud");
  mkdirSync(storeRoot, { recursive: true });
  mkdirSync(cloudRoot, { recursive: true });
  const dbPath = join(dir, "memory.db");
  const hooks = {};
  const routes = [];
  const provided = new Map();
  const agents = new Map();
  const disposers = [];
  const webServer = {
    register(options) {
      routes.push(options);
      return () => {};
    },
  };
  const ctx = {
    tools: { register: () => () => {} },
    commands: { register: () => () => {} },
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
      return dispose;
    },
    provide: (name, value) => {
      provided.set(name, value);
    },
    on: (name, listener) => {
      (hooks[name] ||= []).push(listener);
      return () => {};
    },
    inject: (names, callback) => {
      if (names.includes("webServer")) callback({ webServer });
    },
    agents: { get: (id) => agents.get(id) },
    get: (name) => {
      if (name === "agents") return ctx.agents;
      if (name === "webServer") return webServer;
      return ctx[name];
    },
  };
  const config = {
    storeRoot,
    dbPath,
    now,
    ...(defaultWorkspaceId === undefined ? {} : { defaultWorkspaceId }),
    ...(bootstrapDefaultWorkspace === undefined ? {} : { bootstrapDefaultWorkspace }),
    ...(bootstrapCloudRoot === undefined ? {} : { bootstrapCloudRoot }),
  };
  const putWorkspace = (raw) => {
    const definition = normalizeWorkspaceDefinition(raw);
    const workspaceDir = join(storeRoot, definition.workspaceId);
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(join(workspaceDir, "workspace.json"), `${JSON.stringify(raw, null, 2)}\n`);
    return definition;
  };
  const dispose = () => {
    for (const disposer of disposers.reverse()) {
      try {
        disposer();
      } catch {
        // cleanup must not hide the test result
      }
    }
    rmSync(dir, { recursive: true, force: true });
  };
  return {
    dir,
    storeRoot,
    cloudRoot,
    dbPath,
    ctx,
    agents,
    hooks,
    routes,
    provided,
    config,
    putWorkspace,
    dispose,
  };
}

function session(id, cwd, extra = {}) {
  return {
    id,
    header: {
      id,
      createdAt: 2_000,
      cwd,
      ...extra,
    },
  };
}

function baseWorkspace(host, id, name, rootPath) {
  return {
    version: 2,
    workspaceId: id,
    name,
    cloudRoots: [host.cloudRoot],
    roots: [{ device: "pc", path: rootPath, role: "primary", mode: "rw", name: "api" }],
    tools: { allow: ["read", "write"], deny: ["bash"] },
    permissionPreset: "workspace-write",
    approvalPolicy: "ask",
    network: "deny",
    keyIssue: "ask",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

test("workspace runtime binds new sessions, rejects out-of-root cwd, and handles legacy/fork/schedule/quarantine", async (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-test" });
  t.after(() => host.dispose());
  host.putWorkspace(baseWorkspace(host, "ws-test", "Test", "/srv/app"));
  host.putWorkspace(baseWorkspace(host, "ws-other", "Other", "/srv/other"));
  apply(host.ctx, host.config);
  const service = host.provided.get("astronexusWorkspaces");
  assert.ok(service);
  const created = host.hooks["session/created"]?.[0];
  assert.equal(typeof created, "function");

  assert.equal(service.defaultWorkspaceId(), "ws-test");
  const definition = service.workspaceDefinition("ws-test");
  assert.equal(definition.version, 2);
  assert.deepEqual(definition.cloudRoots, [host.cloudRoot]);
  assert.equal(definition.permissionPreset, "workspace-write");
  assert.equal(definition.approvalPolicy, "ask");
  assert.equal(definition.network, "deny");
  assert.equal(definition.keyIssue, "ask");
  assert.equal(service.workspacePolicy("ws-test").permissionPreset, "workspace-write");
  assert.deepEqual(service.workspaceToolDecision("ws-test", "read"), { allowed: true });
  assert.equal(service.workspaceToolDecision("ws-test", "bash").allowed, false);
  assert.equal(service.workspaceToolDecision("ws-test", "web_fetch").allowed, false);
  assert.equal(service.validateSessionCwd("ws-test", join(host.cloudRoot, "project")).ok, true);
  assert.equal(service.validateSessionCwd("ws-test", join(host.dir, "outside")).code, "WORKSPACE_CWD_OUTSIDE");
  assert.equal(service.workspaceDefinition("quarantine"), undefined);

  // Ordinary new session inside the cloud root binds to the default workspace.
  const s1 = session("s-new", join(host.cloudRoot, "project"));
  host.agents.set(s1.id, s1);
  created(s1);
  assert.equal(service.sessionWorkspace("s-new").workspaceId, "ws-test");
  assert.equal(service.sessionWorkspace("s-new").source, "owner");

  // An out-of-root session never gets a real binding and vetoes creation.
  const bad = session("s-outside", join(host.dir, "outside"));
  host.agents.set(bad.id, bad);
  assert.throws(
    () => created(bad),
    (error) => error.code === "WORKSPACE_CWD_OUTSIDE",
  );
  assert.equal(service.sessionWorkspace("s-outside"), undefined);

  // The owner pre-bind path uses the same immutable store.
  const owned = service.ownerBindSession("s-owned");
  assert.equal(owned.workspaceId, "ws-test");
  assert.equal(service.ownerBindSession("s-owned", "ws-test").workspaceId, "ws-test");

  // Subagent/fork inheritance from the parent session.
  const sub = session("s-sub", join(host.cloudRoot, "project"), {
    parentSession: "s-new",
    origin: "subagent",
  });
  host.agents.set(sub.id, sub);
  created(sub);
  assert.equal(service.sessionWorkspace("s-sub").workspaceId, "ws-test");
  assert.equal(service.sessionWorkspace("s-sub").source, "subagent");
  assert.equal(service.sessionWorkspace("s-sub").parentSessionId, "s-new");

  const forked = service.inheritFork("s-fork", "s-new");
  assert.equal(forked.source, "fork");
  const forkSession = session("s-fork", join(host.cloudRoot, "project"), { isSeeded: true });
  host.agents.set(forkSession.id, forkSession);
  created(forkSession);
  assert.equal(service.sessionWorkspace("s-fork").workspaceId, "ws-test");

  // A missing parent is quarantined, then owner-resolved once.
  const orphan = session("s-orphan", join(host.cloudRoot, "project"), {
    parentSession: "missing-parent",
  });
  host.agents.set(orphan.id, orphan);
  created(orphan);
  assert.equal(service.sessionWorkspace("s-orphan").workspaceId, "quarantine");
  const resolved = service.ownerResolveQuarantine("s-orphan", "ws-other");
  assert.equal(resolved.workspaceId, "ws-other");
  assert.equal(service.sessionWorkspace("s-orphan").workspaceId, "ws-other");

  // Schedule seam: actor binding is captured, and schedule-created sessions pre-bind.
  const schedule = service.bindSchedule("sch-1", "s-new");
  assert.equal(schedule.workspaceId, "ws-test");
  assert.equal(service.scheduleWorkspace("sch-1").workspaceId, "ws-test");
  const scheduleSession = session("s-schedule", join(host.cloudRoot, "project"));
  service.inheritSchedule(scheduleSession.id, "sch-1");
  host.agents.set(scheduleSession.id, scheduleSession);
  created(scheduleSession);
  assert.equal(service.sessionWorkspace("s-schedule").workspaceId, "ws-test");
  assert.equal(service.sessionWorkspace("s-schedule").source, "schedule");

  // A legacy session without a row is lazily bound to the default workspace.
  const legacy = session("s-legacy", join(host.cloudRoot, "project"), { createdAt: 500 });
  host.agents.set(legacy.id, legacy);
  assert.equal(service.sessionWorkspace("s-legacy").workspaceId, "ws-test");
  assert.equal(service.sessionWorkspace("s-legacy").source, "legacy");

  // A legacy session outside the default roots is quarantined rather than admitted.
  const legacyBad = session("s-legacy-bad", join(host.dir, "outside"), { createdAt: 500 });
  host.agents.set(legacyBad.id, legacyBad);
  assert.equal(service.sessionWorkspace("s-legacy-bad").workspaceId, "quarantine");

  // primaryRoot can be scoped to a workspace; permanent target refs cannot cross a session's workspace.
  assert.equal(
    (await service.primaryRoot("pc", { workspaceId: "ws-test" })).path,
    "/srv/app",
  );
  assert.equal(
    (await service.primaryRoot("pc")).path,
    "/srv/other",
  );
  const crossTarget = workspaceTargetRef({ workspaceId: "ws-other", device: "pc", path: "/srv/other" });
  assert.equal((await service.resolveTarget(crossTarget, { originSessionId: "s-new" })).ok, false);
  assert.equal((await service.resolveTarget(crossTarget, {})).ok, true);
  const ownTarget = workspaceTargetRef({ workspaceId: "ws-test", device: "pc", path: "/srv/app" });
  assert.equal((await service.resolveTarget(ownTarget, { originSessionId: "s-new" })).ok, true);
});

test("workspace owner API requires owner auth, validates v2 creation, and audits mutations", async (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-test" });
  t.after(() => host.dispose());
  host.putWorkspace(baseWorkspace(host, "ws-test", "Test", "/srv/app"));
  host.config.bootstrapCloudRoot = host.cloudRoot;
  apply(host.ctx, host.config);
  const service = host.provided.get("astronexusWorkspaces");
  const route = host.routes.find((entry) => entry.path === "/_astronexus/workspaces");
  assert.ok(route);
  assert.equal(route.auth, "required");
  const invoke = async (method, path, body, peer) => {
    const { res, captured } = response();
    await route.handler(request(method, path, body), res, peer);
    const result = captured();
    return { status: result?.status, json: result?.body ? JSON.parse(result.body) : undefined };
  };
  const owner = { principal: { kind: "owner" } };
  const device = { principal: { kind: "device" } };

  assert.equal((await invoke("GET", "/_astronexus/workspaces", undefined, device)).status, 403);
  const listed = await invoke("GET", "/_astronexus/workspaces", undefined, owner);
  assert.equal(listed.status, 200);
  assert.equal(listed.json.defaultWorkspaceId, "ws-test");
  assert.equal(listed.json.supportsSessionWorkspaceInheritance, true);
  assert.equal(listed.json.cloudRootBase, host.cloudRoot);
  assert.equal(listed.json.workspaces.some((entry) => entry.workspaceId === "ws-test"), true);

  const missingCloudRoots = await invoke(
    "POST",
    "/_astronexus/workspaces",
    { name: "NoRoots" },
    owner,
  );
  assert.equal(missingCloudRoots.status, 400);
  assert.equal(missingCloudRoots.json.error.code, "WORKSPACE_CLOUD_ROOTS_REQUIRED");

  const created = await invoke(
    "POST",
    "/_astronexus/workspaces",
    {
      name: "Created",
      cloudRoots: [host.cloudRoot],
      roots: [{ device: "pc", path: "/srv/created", role: "primary", mode: "rw", name: "api" }],
      permissionPreset: "read-only",
    },
    owner,
  );
  assert.equal(created.status, 200);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.workspace.created, true);
  assert.equal(created.json.workspace.version, 2);
  assert.equal(
    readFileSync(
      join(host.storeRoot, created.json.workspace.workspaceId, "workspace.json"),
      "utf8",
    ).includes("\"cloudRoots\""),
    true,
  );

  const rootAdded = await invoke(
    "POST",
    "/_astronexus/workspaces/roots",
    { workspaceId: "ws-test", device: "pc", path: "/srv/added", name: "added", mode: "ro" },
    owner,
  );
  assert.equal(rootAdded.status, 200);
  assert.equal(rootAdded.json.rootCount, 2);
  const rootRemoved = await invoke(
    "POST",
    "/_astronexus/workspaces/roots/remove",
    { workspaceId: "ws-test", name: "added" },
    owner,
  );
  assert.equal(rootRemoved.status, 200);
  assert.equal(rootRemoved.json.rootCount, 1);

  const edited = await invoke(
    "POST",
    "/_astronexus/workspaces/edit",
    { workspaceId: "ws-test", permissionPreset: "read-only", network: "allow" },
    owner,
  );
  assert.equal(edited.status, 200);
  assert.equal(edited.json.workspace.permissionPreset, "read-only");
  assert.equal(edited.json.workspace.network, "allow");
  assert.equal(edited.json.workspace.version, 2);

  const orphan = session("orphan-route", join(host.cloudRoot, "project"), {
    parentSession: "missing-parent",
  });
  host.agents.set(orphan.id, orphan);
  host.hooks["session/created"][0](orphan);
  assert.equal(service.sessionWorkspace("orphan-route").workspaceId, "quarantine");
  const resolved = await invoke(
    "POST",
    "/_astronexus/workspaces/resolve",
    { sessionId: "orphan-route", workspaceId: "ws-test" },
    owner,
  );
  assert.equal(resolved.status, 200);
  assert.equal(resolved.json.binding.workspaceId, "ws-test");

  const archived = await invoke(
    "POST",
    "/_astronexus/workspaces/archive",
    { workspaceId: "ws-test" },
    owner,
  );
  assert.equal(archived.status, 200);
  assert.equal(archived.json.workspace.archived, true);
  assert.throws(
    () => service.ownerBindSession("after-archive", "ws-test"),
    (error) => error.code === "WORKSPACE_ARCHIVED",
  );

  const audit = new SqliteSessionOpsAuditStore(host.dbPath);
  const rows = audit.list({ limit: 100 }).filter((row) => row.action === "workspace.create");
  await audit.close();
  assert.equal(rows.some((row) => row.outcome === "ok"), true);
});

test("owner manual cloud roots must exist as directories inside the bootstrap cloud root", async (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-test" });
  t.after(() => host.dispose());
  host.config.bootstrapCloudRoot = host.cloudRoot;
  host.putWorkspace(baseWorkspace(host, "ws-test", "Test", "/srv/app"));
  apply(host.ctx, host.config);
  const route = host.routes.find((entry) => entry.path === "/_astronexus/workspaces");
  const invoke = async (body) => {
    const { res, captured } = response();
    await route.handler(request("POST", "/_astronexus/workspaces", body), res, { principal: { kind: "owner" } });
    const result = captured();
    return { status: result?.status, json: result?.body ? JSON.parse(result.body) : undefined };
  };

  const outside = mkdtempSync(join(tmpdir(), "astronexus-workspace-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const outsideResult = await invoke({ name: "Outside", cloudRoots: [outside] });
  assert.equal(outsideResult.status, 400);
  assert.equal(outsideResult.json.error.code, "WORKSPACE_CLOUD_ROOT_OUTSIDE");

  const missingResult = await invoke({
    name: "Missing",
    cloudRoots: [join(host.cloudRoot, "missing")],
  });
  assert.equal(missingResult.status, 400);
  assert.equal(missingResult.json.error.code, "WORKSPACE_CLOUD_ROOT_MISSING");

  const notDirectory = join(host.cloudRoot, "file.txt");
  writeFileSync(notDirectory, "not a directory");
  const fileResult = await invoke({ name: "File", cloudRoots: [notDirectory] });
  assert.equal(fileResult.status, 400);
  assert.equal(fileResult.json.error.code, "WORKSPACE_CLOUD_ROOT_NOT_DIRECTORY");

  const inside = join(host.cloudRoot, "inside");
  mkdirSync(inside, { recursive: true });
  const insideResult = await invoke({ name: "Inside", cloudRoots: [inside] });
  assert.equal(insideResult.status, 200);
  assert.deepEqual(insideResult.json.workspace.cloudRoots, [inside]);
});

test("default workspace resolves from a sole workspace and fails closed when absent", (t) => {
  const sole = createHost();
  t.after(() => sole.dispose());
  sole.putWorkspace(baseWorkspace(sole, "ws-only", "Only", "/srv/only"));
  apply(sole.ctx, sole.config);
  assert.equal(sole.provided.get("astronexusWorkspaces").defaultWorkspaceId(), "ws-only");

  const missing = createHost({ defaultWorkspaceId: "ws-missing" });
  t.after(() => missing.dispose());
  apply(missing.ctx, missing.config);
  assert.throws(
    () => missing.provided.get("astronexusWorkspaces").defaultWorkspaceId(),
    (error) => error.code === "WORKSPACE_DEFAULT_UNAVAILABLE",
  );
});

test("fresh deployment can bootstrap one minimal default workspace", (t) => {
  const host = createHost({ bootstrapDefaultWorkspace: true });
  t.after(() => host.dispose());
  host.config.bootstrapCloudRoot = host.cloudRoot;
  apply(host.ctx, host.config);
  const service = host.provided.get("astronexusWorkspaces");
  const workspaces = service.ownerListWorkspaces();
  assert.equal(workspaces.length, 1);
  const bootstrapped = workspaces[0];
  assert.equal(bootstrapped.name, "default");
  assert.equal(bootstrapped.version, 2);
  assert.deepEqual(bootstrapped.cloudRoots, [host.cloudRoot]);
  assert.deepEqual(bootstrapped.roots, []);
  assert.deepEqual(bootstrapped.tools, { allow: [], deny: [] });
  assert.equal(service.defaultWorkspaceId(), bootstrapped.workspaceId);

  const created = host.hooks["session/created"]?.[0];
  const sessionId = "s-fresh";
  const s = session(sessionId, join(host.cloudRoot, "project"));
  host.agents.set(sessionId, s);
  created(s);
  assert.equal(service.sessionWorkspace(sessionId).workspaceId, bootstrapped.workspaceId);
});

test("bootstrap is skipped when a workspace or explicit default already exists", (t) => {
  const existing = createHost({ bootstrapDefaultWorkspace: true });
  t.after(() => existing.dispose());
  existing.config.bootstrapCloudRoot = existing.cloudRoot;
  existing.putWorkspace(baseWorkspace(existing, "ws-existing", "Existing", "/srv/existing"));
  apply(existing.ctx, existing.config);
  const existingService = existing.provided.get("astronexusWorkspaces");
  assert.deepEqual(
    existingService.ownerListWorkspaces().map((workspace) => workspace.workspaceId),
    ["ws-existing"],
  );

  const explicit = createHost({
    bootstrapDefaultWorkspace: true,
    defaultWorkspaceId: "ws-missing",
  });
  t.after(() => explicit.dispose());
  explicit.config.bootstrapCloudRoot = explicit.cloudRoot;
  apply(explicit.ctx, explicit.config);
  const explicitService = explicit.provided.get("astronexusWorkspaces");
  assert.equal(explicitService.ownerListWorkspaces().length, 0);
  assert.throws(
    () => explicitService.defaultWorkspaceId(),
    (error) => error.code === "WORKSPACE_DEFAULT_UNAVAILABLE",
  );
});

test("agent/created applies the workspace permission preset and approval policy", (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-policy" });
  t.after(() => host.dispose());
  host.putWorkspace(baseWorkspace(host, "ws-policy", "Policy", "/srv/policy"));
  const presetCalls = [];
  const approvalCalls = [];
  host.ctx.permissionPresets = {
    names: ["workspace-write"],
    set(session, preset) {
      presetCalls.push({ sessionId: session.id, preset });
    },
  };
  host.ctx.approval = {
    setPolicy(agent, policy) {
      approvalCalls.push({ sessionId: agent.session.id, policy });
    },
  };
  apply(host.ctx, host.config);
  const created = host.hooks["agent/created"]?.[0];
  assert.equal(typeof created, "function");
  const agent = {
    id: "s-agent",
    session: { id: "s-agent", header: { id: "s-agent", createdAt: 2_000, cwd: join(host.cloudRoot, "project") } },
  };
  host.agents.set("s-agent", agent);
  created({ agent });
  assert.deepEqual(presetCalls, [{ sessionId: "s-agent", preset: "workspace-write" }]);
  assert.deepEqual(approvalCalls, [{ sessionId: "s-agent", policy: "ask" }]);
});

test("legacy schedules without a workspace binding are migrated once", async (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-test" });
  t.after(() => host.dispose());
  host.putWorkspace(baseWorkspace(host, "ws-test", "Test", "/srv/app"));
  const domainBindings = new Map();
  const domains = {
    defaultDomainId: "default",
    scheduleDomain(scheduleId) {
      return domainBindings.get(scheduleId);
    },
    bindSchedule(input) {
      domainBindings.set(input.scheduleId, { scheduleId: input.scheduleId, domainId: input.domainId });
      return domainBindings.get(input.scheduleId);
    },
  };
  host.ctx.astronexusDomains = domains;
  apply(host.ctx, host.config);
  const service = host.provided.get("astronexusWorkspaces");
  const scheduleService = {
    async list() {
      return {
        items: [{ id: "sched-legacy", createdAt: "1970-01-01T00:00:00.000Z" }],
        total: 1,
        shown: 1,
        limit: 500,
        offset: 0,
      };
    },
  };
  assert.equal(await service.migrateLegacySchedules(scheduleService), 1);
  assert.equal(domainBindings.get("sched-legacy").domainId, "default");
  assert.equal(service.scheduleWorkspace("sched-legacy").workspaceId, "ws-test");
  assert.equal(await service.migrateLegacySchedules(scheduleService), 0);
});

test("owner create auto-creates the cloud directory under the bootstrap root", async (t) => {
  const host = createHost({ defaultWorkspaceId: "ws-test" });
  t.after(() => host.dispose());
  host.config.bootstrapCloudRoot = host.cloudRoot;
  host.putWorkspace(baseWorkspace(host, "ws-test", "Test", "/srv/app"));
  apply(host.ctx, host.config);
  const route = host.routes.find((entry) => entry.path === "/_astronexus/workspaces");
  const invoke = async (body) => {
    const { res, captured } = response();
    await route.handler(request("POST", "/_astronexus/workspaces", body), res, { principal: { kind: "owner" } });
    const result = captured();
    return { status: result?.status, json: result?.body ? JSON.parse(result.body) : undefined };
  };

  const created = await invoke({ name: "Auto Root", cloudRootMode: "auto" });
  assert.equal(created.status, 200);
  assert.equal(created.json.workspace.version, 2);
  const expected = join(host.cloudRoot, "Auto Root");
  assert.deepEqual(created.json.workspace.cloudRoots, [expected]);
  assert.equal(existsSync(expected), true);

  const invalid = await invoke({ name: "Bad Mode", cloudRootMode: "somewhere" });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, "WORKSPACE_CLOUD_ROOT_MODE");
});
