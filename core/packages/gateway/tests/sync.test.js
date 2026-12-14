import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { SqliteSessionStore } from "@astronexus/dsh-domain/session/store.ts";
import { apply } from "@astronexus/dsh-plugin-gateway";

const TOKEN = "sync-token";

/** The real handler over real HTTP, with the gateway's own token map. */
async function harness() {
  const sessions = new SqliteSessionStore(":memory:", { now: () => 1_000_000 });
  const disposers = [];
  const routes = [];
  const ctx = {
    astronexus: {
      tasks: { close: async () => {} },
      agents: { get: () => undefined },
      leaseTtlMs: 1000,
      sessions,
    },
    webServer: {
      register(registration) {
        routes.push(registration);
        return () => {};
      },
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
  };
  apply(ctx, { tokens: { [TOKEN]: "wsl" }, syncPath: "/_sync", path: "/_tasks", dbPath: ":memory:" });
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const route = routes.find((candidate) => path.startsWith(candidate.path));
    if (route) return void route.handler(req, res);
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, body, token = TOKEN) => {
    const response = await fetch(`${origin}/_sync/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const close = async () => {
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    sessions.close();
  };
  return { call, close };
}

test("append and pull round trip a conversation over the wire", async () => {
  const h = await harness();
  try {
    const appended = await h.call("append", {
      sessionId: "s1",
      title: "端口排查",
      turns: [
        { seq: 1, at: 1000, role: "user", content: { text: "3080 被谁占了" } },
        {
          seq: 2,
          at: 1001,
          role: "assistant",
          content: { text: "是 cloud-up 起的容器" },
          context: { workspaceId: "ws-acme", workspaceAlias: "api", tools: ["shell"] },
        },
      ],
    });
    assert.equal(appended.status, 200);
    assert.deepEqual(appended.body.result.accepted, ["wsl:1", "wsl:2"]);
    assert.equal(appended.body.result.head.title, "端口排查");

    const pulled = await h.call("pull", { sessionId: "s1", sinceCursor: 0 });
    assert.equal(pulled.body.result.turns.length, 2);
    // 生产这一轮的机器被记进了上下文，即使客户端没写 device
    assert.equal(pulled.body.result.turns[1].context.device, "wsl");
    assert.equal(pulled.body.result.turns[1].context.workspaceAlias, "api");
  } finally {
    await h.close();
  }
});

test("a retry is idempotent", async () => {
  const h = await harness();
  try {
    const first = { sessionId: "s1", turns: [{ seq: 1, at: 1, role: "user", content: "hi" }] };
    await h.call("append", first);
    const retry = await h.call("append", first);
    assert.deepEqual(retry.body.result.accepted, []);
    assert.deepEqual(retry.body.result.duplicates, ["wsl:1"]);
    const pulled = await h.call("pull", { sessionId: "s1" });
    assert.equal(pulled.body.result.turns.length, 1);
  } finally {
    await h.close();
  }
});

test("an unknown token is refused and a broken turn is explained", async () => {
  const h = await harness();
  try {
    const unauthorized = await h.call("append", { sessionId: "s1", turns: [] }, "nope");
    assert.equal(unauthorized.status, 401);

    const badRole = await h.call("append", {
      sessionId: "s1",
      turns: [{ seq: 1, at: 1, role: "system", content: "x" }],
    });
    assert.equal(badRole.status, 400);
    assert.match(badRole.body.error.message, /role must be user, assistant or tool/);

    const badSeq = await h.call("append", { sessionId: "s1", turns: [{ seq: 0, at: 1, role: "user" }] });
    assert.equal(badSeq.status, 400);
  } finally {
    await h.close();
  }
});

test("list shows the sessions the cloud holds", async () => {
  const h = await harness();
  try {
    await h.call("append", { sessionId: "s1", turns: [{ seq: 1, at: 1, role: "user", content: "a" }] });
    const listed = await h.call("list", {});
    assert.equal(listed.body.result.sessions.length, 1);
    assert.equal(listed.body.result.sessions[0].sessionId, "s1");
  } finally {
    await h.close();
  }
});

test("an explicit turnId names the turn, and two machines cannot collide on a seq", async () => {
  const h = await harness();
  try {
    await h.call("append", {
      sessionId: "s1",
      turns: [{ turnId: "examplePc:7", seq: 7, at: 1, role: "user", content: "from examplePc" }],
    });
    // 另一台机器也用 seq 7，但默认 turnId 带自己的设备名，不会撞车
    const other = await h.call("append", {
      sessionId: "s1",
      turns: [{ seq: 7, at: 2, role: "user", content: "from wsl" }],
    });
    assert.deepEqual(other.body.result.accepted, ["wsl:7"]);
    const pulled = await h.call("pull", { sessionId: "s1" });
    assert.deepEqual(pulled.body.result.turns.map((t) => t.turnId), ["examplePc:7", "wsl:7"]);
  } finally {
    await h.close();
  }
});
