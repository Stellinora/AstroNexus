import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply, inject } from "@astronexus/dsh-plugin-session-ops";

const OWNER_PATH = "/_astronexus/sessions";
const OWNER_PEER = { principal: { kind: "owner" } };
const DEVICE_PEER = { principal: { kind: "device", deviceId: "example-pc" } };

const SESSIONS = new Map([
  [
    "session-a",
    {
      header: { id: "session-a", version: 4, createdAt: 100, cwd: "/work/a", isSeeded: false },
      inheritedEventCount: 1,
      events: [
        { seq: 0, type: "turn/start", time: 101, data: { turn: 1 } },
        { seq: 1, type: "user/message", time: 102, data: { role: "user", content: [{ type: "text", text: "hi" }] } },
      ],
    },
  ],
  [
    "session-b",
    {
      header: { id: "session-b", version: 4, createdAt: 200, cwd: "/work/b", isSeeded: false },
      inheritedEventCount: 0,
      events: [{ seq: 0, type: "turn/start", time: 201, data: { turn: 1 } }],
    },
  ],
  [
    "session-live",
    {
      header: { id: "session-live", version: 4, createdAt: 300, cwd: "/work/live", isSeeded: false },
      inheritedEventCount: 0,
      events: [{ seq: 0, type: "turn/start", time: 301, data: { turn: 1 } }],
    },
  ],
]);

function canonicalChecksum(snapshot) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        session: snapshot.header,
        inheritedEventCount: snapshot.inheritedEventCount,
        events: snapshot.events,
      }),
      "utf8",
    )
    .digest("hex");
}

function pickRoute(routes, path) {
  let best;
  for (const route of routes) {
    if (route.kind === "exact") {
      if (path === route.path) return route;
      continue;
    }
    if (path === route.path || path.startsWith(`${route.path}/`)) {
      if (best === undefined || route.path.length > best.path.length) best = route;
    }
  }
  return best;
}

async function harness(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-session-ops-"));
  const dbPath = join(dir, "memory.db");
  const services = new Map();
  const routes = [];
  const disposers = [];
  const tools = [];
  const state = {
    archiveCalls: [],
    unarchiveCalls: [],
    deleteCalls: [],
    flushCalls: [],
    readCalls: [],
    listCalls: 0,
    titleCalls: [],
    active: new Set(),
    archived: new Set(options.archived ?? []),
    live: new Set(options.live ?? []),
    missing: new Set(options.missing ?? []),
    removed: new Set(),
    archives: new Set(options.archived ?? []),
  };
  let now = 1_000_000;
  let currentPeer = OWNER_PEER;
  let server;

  const query = {
    async listSessions() {
      state.listCalls += 1;
      if (options.queryListFails === true) {
        throw new Error("simulated session query listing failure");
      }
      return [...SESSIONS.entries()].map(([id, snapshot]) => ({
        header: structuredClone(snapshot.header),
        live: state.live.has(id),
        persisted: true,
        formatStatus: "current",
      }));
    },
    async readTitleSnapshots(ids) {
      state.titleCalls.push([...ids]);
      return ids.map((id) => ({
        sessionId: id,
        status: "fulfilled",
        value: {
          session: SESSIONS.get(id)?.header ?? { id },
          title: { title: `Title ${id}`, messageSeqs: [], source: { kind: "user" }, eventSeq: 9, updatedAt: 1 },
        },
      }));
    },
    async readSession(id) {
      state.readCalls.push(id);
      if (state.missing.has(id) || !SESSIONS.has(id)) {
        const error = new Error(`session \"${id}\" not found`);
        error.code = "SESSION_QUERY_SESSION_NOT_FOUND";
        throw error;
      }
      const snapshot = SESSIONS.get(id);
      return {
        // Real DSH 0.3 SessionLogSnapshot: the header is `session`, not `header`.
        session: structuredClone(snapshot.header),
        inheritedEventCount: snapshot.inheritedEventCount,
        events: structuredClone(snapshot.events),
      };
    },
  };

  const sessions = {
    get(id) {
      return state.live.has(id) ? { id } : undefined;
    },
    list() {
      if (options.liveListFails === true) {
        throw new Error("simulated live session listing failure");
      }
      return [...state.live].map((id) => ({ id, header: SESSIONS.get(id)?.header }));
    },
    async flush(session) {
      state.flushCalls.push(session.id);
    },
  };

  const sessionController = {
    async delete(request, signal) {
      state.deleteCalls.push(request.sessionId);
      if (state.live.has(request.sessionId)) {
        const error = new Error(`session "${request.sessionId}" is live; stop it before deleting`);
        error.name = "RemoteError";
        error.code = "session/agent-busy";
        error.details = { sessionId: request.sessionId, reason: "SESSION_LIVE" };
        throw error;
      }
      if (!SESSIONS.has(request.sessionId) || state.missing.has(request.sessionId)) {
        const error = new Error(`session "${request.sessionId}" not found`);
        error.name = "RemoteError";
        error.code = "session/not-found";
        error.details = { sessionId: request.sessionId };
        throw error;
      }
      state.removed.add(request.sessionId);
      return { deleted: true };
    },
  };

  const registry = {
    get archivedSessionIds() {
      return [...state.archives];
    },
    async archiveSession(id) {
      state.archiveCalls.push(id);
      if (state.active.has(id)) {
        const error = new Error(`cannot archive session '${id}': the session is active (turn)`);
        error.name = "WorkspaceActiveSessionError";
        error.sessionId = id;
        error.activity = [{ kind: "turn" }];
        throw error;
      }
      if (!SESSIONS.has(id) && !state.live.has(id)) {
        const error = new Error(`cannot archive session '${id}': no such session`);
        error.name = "WorkspaceUnknownSessionError";
        error.sessionId = id;
        throw error;
      }
      state.archives.add(id);
    },
    async unarchiveSession(id) {
      state.unarchiveCalls.push(id);
      state.archives.delete(id);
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

  const ctxBase = {
    get(name) {
      return services.get(name);
    },
    provide(name, value) {
      services.set(name, value);
      return () => services.delete(name);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    tools: {
      register(tool) {
        tools.push(tool);
        return () => {};
      },
    },
  };
  const ctx = options.forbidDirectServiceAccess === true
    ? new Proxy(ctxBase, {
      get(target, property, receiver) {
        if (property === "defaultDomainId") {
          throw new Error('cannot get property "defaultDomainId" without inject');
        }
        return Reflect.get(target, property, receiver);
      },
    })
    : ctxBase;

  services.set("webServer", webServer);
  if (options.query !== false) services.set("sessionQuery", query);
  if (options.persistence !== false) {
    services.set("sessionPersistence", {
      async list() {
        state.listCalls += 1;
        return [...SESSIONS.entries()].map(([id, snapshot]) => ({
          header: structuredClone(snapshot.header),
          formatStatus: "current",
        }));
      },
    });
  }
  services.set("sessions", sessions);
  if (options.sessionController !== false) services.set("sessionController", sessionController);
  services.set("workspaceRegistry", registry);

  apply(ctx, {
    dbPath,
    now: () => now,
    debug: false,
    ...(options.config ?? {}),
  });

  server = createServer((req, res) => {
    const path = String(req.url ?? "").split("?")[0];
    const route = pickRoute(routes, path);
    if (route === undefined) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no route");
      return;
    }
    void Promise.resolve(route.handler(req, res, currentPeer)).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { message: "internal error" } }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  async function call(method, route, body) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}${OWNER_PATH}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, headers: response.headers, text, body: parsed };
  }

  return {
    state,
    tools,
    services,
    routes,
    call,
    setPeer(peer) {
      currentPeer = peer;
    },
    setNow(value) {
      now = value;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      for (const dispose of disposers.reverse()) dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("session-ops registers no model tools and only an owner route", async () => {
  const h = await harness();
  try {
    assert.deepEqual(inject, []);
    assert.equal(h.tools.length, 0, "session operations must not add model tools");
    assert.equal(h.routes.length, 1);
    assert.equal(h.routes[0].path, OWNER_PATH);
    assert.equal(h.routes[0].auth, "required");
  } finally {
    await h.close();
  }
});

test("anonymous and non-owner callers are rejected before any session service is touched", async () => {
  const h = await harness();
  try {
    for (const peer of [undefined, DEVICE_PEER, { principal: { kind: "user" } }]) {
      h.setPeer(peer);
      const list = await h.call("GET", "/list");
      assert.equal(list.status, 403);
      assert.equal(list.body.ok, false);
      const exported = await h.call("GET", "/export?sessionId=session-a");
      assert.equal(exported.status, 403);
      const deleted = await h.call("POST", "/delete", {
        sessionId: "session-a",
        confirm: "session-a",
      });
      assert.equal(deleted.status, 403);
    }
    assert.equal(h.state.listCalls, 0);
    assert.equal(h.state.readCalls.length, 0);
    assert.equal(h.state.archiveCalls.length, 0);
  } finally {
    await h.close();
  }
});

test("list is a read-only inventory from DSH session query and workspace archive state", async () => {
  const h = await harness({ archived: ["session-b"], live: ["session-live"] });
  try {
    const result = await h.call("GET", "/list");
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(h.state.listCalls, 1);
    const byId = new Map(result.body.sessions.map((item) => [item.sessionId, item]));
    assert.deepEqual(byId.get("session-a"), {
      sessionId: "session-a",
      title: "Title session-a",
      createdAt: 100,
      cwd: "/work/a",
      archived: false,
      live: false,
      persisted: true,
      formatStatus: "current",
      workspaceId: null,
    });
    assert.equal(byId.get("session-b").archived, true);
    assert.equal(byId.get("session-live").live, true);
    assert.equal(h.state.archiveCalls.length, 0, "listing must not mutate archive state");
    assert.equal(h.state.readCalls.length, 0, "listing must not open full session logs");
  } finally {
    await h.close();
  }
});

test("list falls back to DSH session persistence when no session query service is composed", async () => {
  const h = await harness({ query: false, live: ["session-live"] });
  try {
    const result = await h.call("GET", "/list");
    assert.equal(result.status, 200);
    const byId = new Map(result.body.sessions.map((item) => [item.sessionId, item]));
    assert.equal(byId.get("session-a").persisted, true);
    assert.equal(byId.get("session-live").live, true);
    assert.equal(byId.get("session-live").persisted, true);
  } finally {
    await h.close();
  }
});

test("export returns the complete logical log, flushes a live session first, and is checksummed", async () => {
  const h = await harness({ live: ["session-live"] });
  try {
    const live = await h.call("GET", "/export?sessionId=session-live");
    assert.equal(live.status, 200);
    assert.match(live.headers.get("content-type"), /application\/json/);
    assert.match(live.headers.get("content-disposition"), /^attachment; filename="session-session-live-/);
    assert.match(live.headers.get("cache-control"), /no-store/);
    assert.deepEqual(h.state.flushCalls, ["session-live"], "a live session must flush before export");
    const document = JSON.parse(live.text);
    const source = SESSIONS.get("session-live");
    assert.equal(document.format, "astronexus-session-export-v1");
    assert.equal(document.sessionId, "session-live");
    assert.equal(document.eventCount, source.events.length);
    assert.equal(document.inheritedEventCount, source.inheritedEventCount);
    assert.deepEqual(document.session, source.header);
    assert.deepEqual(document.events, source.events);
    assert.equal(document.sha256, canonicalChecksum(source));
    assert.equal(document.exportedAt, new Date(1_000_000).toISOString());

    const cold = await h.call("GET", "/export?sessionId=session-a");
    assert.equal(cold.status, 200);
    assert.equal(h.state.flushCalls.includes("session-a"), false, "a cold session has nothing to flush");
    assert.equal(JSON.parse(cold.text).inheritedEventCount, 1);

    const missing = await h.call("GET", "/export?sessionId=does-not-exist");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "SESSION_NOT_FOUND");
  } finally {
    await h.close();
  }
});

test("concurrent exports of one live session produce the same logical snapshot and checksum", async () => {
  const h = await harness({ live: ["session-live"] });
  try {
    const [first, second] = await Promise.all([
      h.call("GET", "/export?sessionId=session-live"),
      h.call("GET", "/export?sessionId=session-live"),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const a = JSON.parse(first.text);
    const b = JSON.parse(second.text);
    assert.equal(a.sha256, b.sha256);
    assert.deepEqual(a.events, b.events);
    assert.deepEqual(a.session, b.session);
    assert.equal(h.state.flushCalls.filter((id) => id === "session-live").length, 2);
  } finally {
    await h.close();
  }
});

test("delete goes through the session controller and is audited as ok", async () => {
  const h = await harness();
  try {
    const result = await h.call("POST", "/delete", {
      sessionId: "session-a",
      confirm: "session-a",
      reason: "test retention",
    });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ok: true, deleted: true });
    assert.deepEqual(h.state.deleteCalls, ["session-a"]);
    assert.equal(h.state.removed.has("session-a"), true);
    assert.equal(h.state.archiveCalls.length, 0);
    assert.equal(h.state.unarchiveCalls.length, 0);

    const audit = await h.call("GET", "/audit?sessionId=session-a");
    assert.equal(audit.status, 200);
    const entry = audit.body.entries.find((item) => item.action === "delete");
    assert.equal(entry.outcome, "ok");
    assert.equal(entry.actor, "owner");
    assert.equal(entry.reason, "test retention");
  } finally {
    await h.close();
  }
});

test("deleting a live session is refused with 409 and audited as conflict", async () => {
  const h = await harness({ live: ["session-live"] });
  try {
    const result = await h.call("POST", "/delete", {
      sessionId: "session-live",
      confirm: "session-live",
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, "SESSION_LIVE");
    assert.deepEqual(h.state.deleteCalls, ["session-live"]);
    const audit = await h.call("GET", "/audit?sessionId=session-live");
    const entry = audit.body.entries.find((item) => item.action === "delete");
    assert.equal(entry.outcome, "conflict");
  } finally {
    await h.close();
  }
});

test("deleting an unknown session returns 404 and is audited as denied", async () => {
  const h = await harness();
  try {
    const result = await h.call("POST", "/delete", {
      sessionId: "does-not-exist",
      confirm: "does-not-exist",
    });
    assert.equal(result.status, 404);
    assert.equal(result.body.error.code, "SESSION_NOT_FOUND");
    const audit = await h.call("GET", "/audit?sessionId=does-not-exist");
    const entry = audit.body.entries.find((item) => item.action === "delete");
    assert.equal(entry.outcome, "denied");
  } finally {
    await h.close();
  }
});

test("delete returns 503 when the session controller is unavailable", async () => {
  const h = await harness({ sessionController: false });
  try {
    const result = await h.call("POST", "/delete", {
      sessionId: "session-a",
      confirm: "session-a",
    });
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, "SESSION_OPS_UNAVAILABLE");
    const audit = await h.call("GET", "/audit?sessionId=session-a");
    const entry = audit.body.entries.find((item) => item.action === "delete");
    assert.equal(entry.outcome, "error");
  } finally {
    await h.close();
  }
});

test("archive requires matching confirmation, rejects active sessions, and is audited", async () => {
  const h = await harness();
  try {
    const wrong = await h.call("POST", "/archive", {
      sessionId: "session-a",
      confirm: "session-b",
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.code, "SESSION_CONFIRMATION_REQUIRED");
    assert.equal(h.state.archiveCalls.length, 0);

    h.state.active.add("session-a");
    const active = await h.call("POST", "/archive", {
      sessionId: "session-a",
      confirm: "session-a",
    });
    assert.equal(active.status, 409);
    assert.equal(active.body.error.code, "SESSION_ACTIVE");
    assert.equal(h.state.archives.has("session-a"), false);

    const stop = await h.call("POST", "/archive", {
      sessionId: "session-a",
      confirm: "session-a",
      stopActivity: true,
    });
    assert.equal(stop.status, 400);
    assert.equal(stop.body.error.code, "SESSION_STOP_NOT_ALLOWED");

    h.state.active.delete("session-a");
    const archived = await h.call("POST", "/archive", {
      sessionId: "session-a",
      confirm: "session-a",
      reason: "owner retention",
    });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.archived, true);
    assert.deepEqual(h.state.archiveCalls, ["session-a", "session-a"]);
    assert.equal(h.state.archives.has("session-a"), true);

    const restored = await h.call("POST", "/unarchive", {
      sessionId: "session-a",
      confirm: "session-a",
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.archived, false);
    assert.equal(h.state.archives.has("session-a"), false);

    const audit = await h.call("GET", "/audit?sessionId=session-a");
    const actions = audit.body.entries
      .filter((entry) => entry.action === "archive" || entry.action === "unarchive")
      .map((entry) => `${entry.action}:${entry.outcome}`);
    assert.deepEqual(actions, [
      "unarchive:ok",
      "archive:ok",
      "archive:denied",
      "archive:conflict",
      "archive:denied",
    ]);
  } finally {
    await h.close();
  }
});

test("audit stays append-only and scoped by session id", async () => {
  const h = await harness();
  try {
    await h.call("GET", "/export?sessionId=session-a");
    await h.call("GET", "/export?sessionId=session-b");
    const all = await h.call("GET", "/audit");
    assert.equal(all.status, 200);
    assert.equal(all.body.entries.length, 2);
    const onlyA = await h.call("GET", "/audit?sessionId=session-a");
    assert.equal(onlyA.body.entries.length, 1);
    assert.equal(onlyA.body.entries[0].sessionId, "session-a");
    assert.equal(onlyA.body.entries[0].action, "export");
    const limited = await h.call("GET", "/audit?limit=1");
    assert.equal(limited.body.entries.length, 1);
  } finally {
    await h.close();
  }
});

test("session list exposes each session's domain and filters by domainId when composed", async () => {
  const h = await harness();
  try {
    h.services.set("astronexusDomains", {
      sessionDomain(sessionId) {
        const domainId =
          sessionId === "session-a"
            ? "oss"
            : sessionId === "session-b"
              ? "closed"
              : undefined;
        if (domainId === undefined) return undefined;
        return {
          sessionId,
          domainId,
          source: "owner",
          parentSessionId: null,
          scheduleId: null,
          createdAt: 1,
          updatedAt: 1,
        };
      },
    });
    const all = await h.call("GET", "/list");
    assert.equal(all.status, 200);
    const byId = new Map(all.body.sessions.map((item) => [item.sessionId, item]));
    assert.equal(byId.get("session-a").domainId, "oss");
    assert.equal(byId.get("session-b").domainId, "closed");
    assert.equal(byId.get("session-live").domainId, null);

    const oss = await h.call("GET", "/list?domainId=oss");
    assert.equal(oss.status, 200);
    assert.deepEqual(oss.body.sessions.map((item) => item.sessionId), ["session-a"]);
    const closed = await h.call("GET", "/list?domainId=closed");
    assert.equal(closed.status, 200);
    assert.deepEqual(closed.body.sessions.map((item) => item.sessionId), ["session-b"]);
    const unknown = await h.call("GET", "/list?domainId=missing");
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.body.sessions, []);
    assert.equal((await h.call("GET", "/list?domainId=")).status, 400);
  } finally {
    await h.close();
  }
});

test("session list exposes big workspace ids, filters both axes, and audits binding metadata", async () => {
  const h = await harness();
  try {
    h.services.set("astronexusDomains", {
      sessionDomain(sessionId) {
        const domainId =
          sessionId === "session-a"
            ? "oss"
            : sessionId === "session-b"
              ? "closed"
              : undefined;
        return domainId === undefined
          ? undefined
          : { sessionId, domainId, source: "owner" };
      },
    });
    h.services.set("astronexusWorkspaces", {
      sessionWorkspace(sessionId) {
        const workspaceId =
          sessionId === "session-a"
            ? "ws-a"
            : sessionId === "session-b"
              ? "ws-b"
              : undefined;
        return workspaceId === undefined
          ? undefined
          : { sessionId, workspaceId, source: "owner" };
      },
    });

    const all = await h.call("GET", "/list");
    assert.equal(all.status, 200);
    const byId = new Map(all.body.sessions.map((item) => [item.sessionId, item]));
    assert.equal(byId.get("session-a").domainId, "oss");
    assert.equal(byId.get("session-a").workspaceId, "ws-a");
    assert.equal(byId.get("session-b").workspaceId, "ws-b");
    assert.equal(byId.get("session-live").workspaceId, null);

    const wsA = await h.call("GET", "/list?workspaceId=ws-a");
    assert.equal(wsA.status, 200);
    assert.deepEqual(wsA.body.sessions.map((item) => item.sessionId), ["session-a"]);
    const both = await h.call("GET", "/list?domainId=closed&workspaceId=ws-b");
    assert.deepEqual(both.body.sessions.map((item) => item.sessionId), ["session-b"]);
    const mismatch = await h.call("GET", "/list?domainId=oss&workspaceId=ws-b");
    assert.deepEqual(mismatch.body.sessions, []);
    assert.equal((await h.call("GET", "/list?workspaceId=")).status, 400);

    const exported = await h.call("GET", "/export?sessionId=session-a");
    assert.equal(exported.status, 200);
    const audit = await h.call("GET", "/audit?sessionId=session-a");
    const entry = audit.body.entries.find((item) => item.action === "export");
    assert.equal(entry.detail.workspaceId, "ws-a");
    assert.equal(entry.detail.domainId, "oss");
    assert.equal(typeof entry.detail.sha256, "string");
  } finally {
    await h.close();
  }
});

test("session list falls back to persistence when sessionQuery listing fails", async () => {
  const h = await harness({ queryListFails: true });
  try {
    const all = await h.call("GET", "/list");
    assert.equal(all.status, 200);
    assert.deepEqual(
      all.body.sessions.map((item) => item.sessionId).sort(),
      ["session-a", "session-b", "session-live"],
    );
  } finally {
    await h.close();
  }
});

test("session list tolerates a live session listing failure", async () => {
  const h = await harness({ query: false, liveListFails: true });
  try {
    const all = await h.call("GET", "/list");
    assert.equal(all.status, 200);
    assert.deepEqual(
      all.body.sessions.map((item) => item.sessionId).sort(),
      ["session-a", "session-b", "session-live"],
    );
  } finally {
    await h.close();
  }
});

test("session list does not read ctx services without inject", async () => {
  const h = await harness({ forbidDirectServiceAccess: true });
  try {
    const all = await h.call("GET", "/list");
    assert.equal(all.status, 200);
    assert.equal(all.body.sessions.length, 3);
  } finally {
    await h.close();
  }
});
