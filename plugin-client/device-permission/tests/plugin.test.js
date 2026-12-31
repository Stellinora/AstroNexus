import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { apply } from "../index.js";

const SECRET = "device-permission-test-secret";
const INTENT = {
  what: "在 /srv/acme-api 使用需要额外权限的 shell",
  why: "跑数据库迁移并读回结果",
  how: ["npm run migrate"],
  risk: "会改 schema 文件，可用 git 回滚",
  fallback: "不批就只列出将执行的命令",
};

function send(res, status, body) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * A stand-in for the runner's per-task loopback bridge. It records every request and enforces
 * the same bearer-secret check the real bridge does; a wrong secret never reaches the handler.
 */
async function fakeBridge(handler) {
  const calls = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        let body;
        try {
          body = chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          body = undefined;
        }
        const action = String(req.url ?? "").split("?")[0].replace(/^\//, "");
        calls.push({
          action,
          body,
          method: req.method,
          authorization: req.headers.authorization,
        });
        if (req.headers.authorization !== `Bearer ${SECRET}`) {
          send(res, 401, { error: { message: "bridge secret required" } });
          return;
        }
        try {
          const planned = await handler(action, body, calls);
          if (planned && typeof planned === "object" && "statusCode" in planned) {
            send(res, planned.statusCode, planned.body);
            return;
          }
          send(res, 200, planned ?? {});
        } catch (error) {
          send(res, 500, { error: { message: String(error?.message ?? error) } });
        }
      })();
    });
    req.on("error", () => {});
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    calls,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A loopback URL with nothing listening on it, for the unreachable-cloud tests. */
async function closedBridgeUrl() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

function mountPlugin({ url, secret, config = {} } = {}) {
  const tools = new Map();
  const listeners = new Map();
  const ctx = {
    effect(fn) {
      fn();
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
        return () => {};
      },
    },
    on(event, handler) {
      listeners.set(event, handler);
      return () => {};
    },
  };
  apply(ctx, {
    ...(url === undefined ? {} : { bridgeUrl: url, bridgeSecret: secret }),
    ...config,
  });
  return { tools, listeners };
}

function toolExec(callId = "call-1") {
  return { callId, signal: new AbortController().signal };
}

function assemblePrompt(listeners, context, presentation = {
  sections: [],
  contexts: [],
  variables: {},
}) {
  const handler = listeners.get("system-prompt/assemble");
  assert.equal(typeof handler, "function", "the plugin must register a prompt assembly hook");
  return handler(presentation, context, async () => presentation);
}

function requestApproval(listeners, request) {
  const handler = listeners.get("approval/request");
  assert.equal(typeof handler, "function", "the plugin must register an approval answerer");
  return handler(request, async () => "unavailable");
}

test("permission_ask sends the subject over the bridge and returns a granted paragraph", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "pending", requestId: "req-1", expiresAt: 1234 };
    }
    if (action === "permission.wait") {
      return {
        status: "granted",
        requestId: "req-1",
        kind: "paragraph",
        grantId: "grant-1",
        stopWhen: "迁移跑完且测试通过",
      };
    }
    return { statusCode: 404, body: { error: { message: "unknown action" } } };
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET, config: { askWaitMs: 5_000 } });
    const result = await tools.get("permission_ask").execute(
      {
        capability: "dsh.tool.bash",
        scope: { cwd: "/srv/acme-api" },
        intent: INTENT,
        requested: "paragraph",
        stopWhen: "迁移跑完且测试通过",
      },
      toolExec("call-1"),
    );

    assert.equal(result.status, "granted");
    assert.equal(result.kind, "paragraph");
    assert.equal(result.grantId, "grant-1");
    assert.equal(result.stopWhen, "迁移跑完且测试通过");
    assert.match(result.message, /permission_end/);
    assert.equal(result.capability, "dsh.tool.bash");
    assert.equal(result.requested, "paragraph");
    assert.equal(JSON.stringify(result).includes(SECRET), false, "the bridge secret must not leak");

    assert.deepEqual(
      bridge.calls.map((entry) => entry.action),
      ["permission.authorize", "permission.wait"],
    );
    for (const call of bridge.calls) {
      assert.equal(call.method, "POST");
      assert.equal(call.authorization, `Bearer ${SECRET}`);
    }
    const authorize = bridge.calls[0].body;
    assert.equal(authorize.capability, "dsh.tool.bash");
    assert.deepEqual(authorize.scope, { cwd: "/srv/acme-api" });
    assert.deepEqual(authorize.intent, INTENT);
    assert.equal(authorize.requested, "paragraph");
    assert.equal(authorize.stopWhen, "迁移跑完且测试通过");
    assert.equal(authorize.callId, "call-1");
    assert.equal(authorize.clientRequestId, "ask:call-1");
    assert.equal("taskId" in authorize, false, "the bridge adds task context, never the worker");
    assert.equal("leaseId" in authorize, false);
    const wait = bridge.calls[1].body;
    assert.equal(wait.requestId, "req-1");
    assert.equal(typeof wait.waitMs, "number");
  } finally {
    await bridge.close();
  }
});

test("permission_ask accepts task as a requested and returned grant", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "pending", requestId: "req-task", expiresAt: 1234 };
    }
    if (action === "permission.wait") {
      return { status: "granted", requestId: "req-task", kind: "task", grantId: "grant-task" };
    }
    return {};
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET, config: { askWaitMs: 1_000 } });
    const result = await tools.get("permission_ask").execute(
      { capability: "fs.read", intent: INTENT, requested: "task" },
      toolExec("call-task"),
    );
    assert.equal(result.status, "granted");
    assert.equal(result.kind, "task");
    assert.equal(result.grantId, "grant-task");
    assert.match(result.message, /task grant/);
    assert.equal(bridge.calls[0].body.requested, "task");
  } finally {
    await bridge.close();
  }
});

test("permission_ask returns denied and does not turn it into permission", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") return { status: "pending", requestId: "req-deny" };
    if (action === "permission.wait") return { status: "denied", requestId: "req-deny" };
    return {};
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET, config: { askWaitMs: 1_000 } });
    const result = await tools.get("permission_ask").execute(
      {
        capability: "net.fetch",
        intent: INTENT,
        requested: "permanent",
      },
      toolExec("call-deny"),
    );
    assert.equal(result.status, "denied");
    assert.match(result.message, /denied/);
    assert.equal("grantId" in result, false);
    assert.equal(result.capability, "net.fetch");
  } finally {
    await bridge.close();
  }
});

test("permission_ask returns pending when the wait limit is reached", async () => {
  const bridge = await fakeBridge(async (action) => {
    if (action === "permission.authorize") return { status: "pending", requestId: "req-pending" };
    if (action === "permission.wait") {
      // Make the wait observable but short; the tool's own deadline ends the loop.
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { status: "pending", requestId: "req-pending", expiresAt: 9_999 };
    }
    return {};
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET, config: { askWaitMs: 40 } });
    const result = await tools.get("permission_ask").execute(
      { capability: "dsh.fs.write", intent: INTENT, requested: "single" },
      toolExec("call-pending"),
    );
    assert.equal(result.status, "pending");
    assert.equal(result.requestId, "req-pending");
    assert.match(result.message, /Do not assume permission/);
    assert.equal("grantId" in result, false);
    assert.ok(bridge.calls.some((call) => call.action === "permission.wait"));
  } finally {
    await bridge.close();
  }
});

test("permission_ask fails closed when the bridge is unreachable", async () => {
  const url = await closedBridgeUrl();
  const { tools } = mountPlugin({ url, secret: SECRET, config: { askWaitMs: 100 } });
  await assert.rejects(
    () =>
      tools.get("permission_ask").execute(
        { capability: "dsh.tool.bash", intent: INTENT, requested: "single" },
        toolExec("call-down"),
      ),
    (error) => {
      assert.equal(typeof error.message, "string");
      assert.equal(error.message.includes(SECRET), false, "the bridge secret must not leak in errors");
      return true;
    },
  );
});

test("paragraph obligations are injected from permission.context and disappear when ended", async () => {
  let grants = [
    {
      grantId: "grant-1",
      capability: "dsh.tool.bash",
      scope: { cwd: "/srv/acme-api" },
      stopWhen: "迁移跑完且测试通过",
      intent: INTENT,
    },
  ];
  const bridge = await fakeBridge((action) => {
    if (action === "permission.context") return { grants };
    return {};
  });
  try {
    const { listeners } = mountPlugin({
      url: bridge.url,
      secret: SECRET,
      config: { contextTimeoutMs: 500 },
    });
    const context = { session: { id: "cloud-session-1" } };
    const first = await assemblePrompt(listeners, context);
    const injected = first.contexts.find((entry) => entry.name === "astronexus-device-permission");
    assert.ok(injected, "the paragraph obligation must be part of the assembled prompt");
    assert.equal(injected.interpolate, false);
    assert.match(injected.text, /grant-1/);
    assert.match(injected.text, /dsh\.tool\.bash/);
    assert.match(injected.text, /迁移跑完且测试通过/);
    assert.match(injected.text, /跑数据库迁移并读回结果/);
    assert.match(injected.text, /permission_end/);

    // Simulate the cloud having ended/revoked the grant: the next assembly must not inject it.
    grants = [];
    const second = await assemblePrompt(listeners, context);
    assert.equal(
      second.contexts.some((entry) => entry.name === "astronexus-device-permission"),
      false,
    );
    assert.equal(second.contexts.length, 0);
    assert.ok(bridge.calls.every((call) => call.action === "permission.context"));
    assert.ok(bridge.calls.every((call) => Object.keys(call.body ?? {}).length === 0));
  } finally {
    await bridge.close();
  }
});

test("a prompt assembly without a cloud reachable injects no fabricated obligation", async () => {
  const url = await closedBridgeUrl();
  const { listeners } = mountPlugin({
    url,
    secret: SECRET,
    config: { contextTimeoutMs: 100 },
  });
  const presentation = { sections: [], contexts: [], variables: {} };
  const result = await assemblePrompt(listeners, { session: { id: "cloud-session-1" } }, presentation);
  assert.equal(result.contexts.length, 0);
});

test("permission_end and permission_cancel call the bridge and report the outcome", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.end") return { ok: true, revokedAt: 555 };
    if (action === "permission.cancel") return { ok: true };
    return {};
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET });
    const ended = await tools.get("permission_end").execute(
      { grantId: "grant-1", reason: "迁移跑完且测试通过" },
      toolExec("call-end"),
    );
    assert.deepEqual(ended, {
      ok: true,
      grantId: "grant-1",
      revokedAt: 555,
      message: "The paragraph permission was ended; it will not be injected into later context.",
    });
    const cancelled = await tools.get("permission_cancel").execute(
      { requestId: "req-cancel" },
      toolExec("call-cancel"),
    );
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.requestId, "req-cancel");
    assert.deepEqual(
      bridge.calls.map((entry) => [entry.action, entry.body]),
      [
        ["permission.end", { grantId: "grant-1", reason: "迁移跑完且测试通过" }],
        ["permission.cancel", { requestId: "req-cancel" }],
      ],
    );
  } finally {
    await bridge.close();
  }
});

test("permission_wait continues a pending request and reports granted", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.wait") {
      return { status: "granted", requestId: "req-wait", kind: "single", grantId: "grant-wait" };
    }
    return {};
  });
  try {
    const { tools } = mountPlugin({ url: bridge.url, secret: SECRET, config: { askWaitMs: 1_000 } });
    const result = await tools.get("permission_wait").execute(
      { requestId: "req-wait" },
      toolExec("call-wait"),
    );
    assert.equal(result.status, "granted");
    assert.equal(result.kind, "single");
    assert.equal(result.grantId, "grant-wait");
    assert.equal(bridge.calls[0].action, "permission.wait");
    assert.equal(bridge.calls[0].body.requestId, "req-wait");
  } finally {
    await bridge.close();
  }
});

test("the DSH tool approval answerer turns a built-in-tool approval into a cloud request", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "pending", requestId: "req-approval", expiresAt: 4_000 };
    }
    if (action === "permission.wait") {
      return { status: "granted", requestId: "req-approval", kind: "single", grantId: "grant-approval" };
    }
    return {};
  });
  try {
    const { listeners } = mountPlugin({
      url: bridge.url,
      secret: SECRET,
      config: {
        approvalWaitMs: 1_000,
        approvalRequested: "single",
        approvalScope: () => ({ cwd: "/srv/acme-api" }),
      },
    });
    const outcome = await requestApproval(listeners, {
      toolName: "bash",
      callId: "call-approval",
      reason: "需要提升沙箱权限执行迁移",
      signal: new AbortController().signal,
    });
    assert.equal(outcome, "allowed-once");

    const authorize = bridge.calls[0].body;
    assert.equal(bridge.calls[0].action, "permission.authorize");
    assert.equal(authorize.capability, "bash");
    assert.deepEqual(authorize.scope, { cwd: "/srv/acme-api" });
    assert.equal(authorize.requested, "single");
    assert.equal(authorize.callId, "call-approval");
    assert.equal(authorize.clientRequestId, "approval:call-approval");
    assert.match(authorize.intent.why, /沙箱权限/);
    assert.equal(bridge.calls[1].action, "permission.wait");
    assert.equal(bridge.calls[1].body.requestId, "req-approval");
  } finally {
    await bridge.close();
  }
});

test("writes inside a read-only task root ask for cloud approval with fs.write", async () => {
  const tree = mkdtempSync(join(tmpdir(), "astronexus-device-readonly-"));
  const target = realpathSync(tree);
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "granted", kind: "single", grantId: "grant-readonly-write" };
    }
    return {};
  });
  try {
    const { listeners } = mountPlugin({
      url: bridge.url,
      secret: SECRET,
      config: { readOnlyRoot: target },
    });
    const preExecute = listeners.get("tools/pre-execute");
    const writePath = join(target, "report.md");
    const inside = await preExecute(
      { callId: "write-ro-inside", name: "write", arguments: { file_path: writePath } },
      async () => ({ kind: "allow" }),
    );
    assert.equal(inside.kind, "ask");
    assert.match(inside.reason, /read-only workspace root requires cloud approval/);

    const outcome = await requestApproval(listeners, {
      toolName: "write",
      callId: "write-ro-inside",
      reason: inside.reason,
      signal: new AbortController().signal,
    });
    assert.equal(outcome, "allowed-once");
    const authorize = bridge.calls.find((call) => call.action === "permission.authorize").body;
    assert.equal(authorize.capability, "fs.write");
    assert.deepEqual(authorize.scope, { paths: [writePath] });
    assert.match(authorize.intent.what, /read-only workspace root/);

    const outside = await preExecute(
      { callId: "write-ro-outside", name: "write", arguments: { file_path: join(target, "..", "elsewhere.md") } },
      async () => ({ kind: "allow" }),
    );
    assert.deepEqual(outside, { kind: "allow" });
  } finally {
    await bridge.close();
    rmSync(tree, { recursive: true, force: true });
  }
});

test("outside file reads ask for cloud approval with fs.read and target paths", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "granted", kind: "single", grantId: "grant-file-read" };
    }
    return {};
  });
  try {
    const { listeners } = mountPlugin({ url: bridge.url, secret: SECRET });
    const preExecute = listeners.get("tools/pre-execute");
    assert.equal(typeof preExecute, "function");

    const inside = await preExecute(
      { callId: "read-inside", name: "read", arguments: { file_path: join(process.cwd(), "package.json") } },
      async () => ({ kind: "allow" }),
    );
    assert.deepEqual(inside, { kind: "allow" });

    const ask = await preExecute(
      { callId: "read-outside", name: "read", arguments: { file_path: "/etc/passwd" } },
      async () => ({ kind: "allow" }),
    );
    assert.equal(ask.kind, "ask");
    assert.match(ask.reason, /Read outside the task workspace/);

    const outcome = await requestApproval(listeners, {
      toolName: "read",
      callId: "read-outside",
      reason: ask.reason,
      signal: new AbortController().signal,
    });
    assert.equal(outcome, "allowed-once");
    const authorize = bridge.calls.find((call) => call.action === "permission.authorize").body;
    assert.equal(authorize.capability, "fs.read");
    assert.deepEqual(authorize.scope, { paths: ["/etc/passwd"] });
    assert.match(authorize.intent.what, /Read outside the task workspace/);
  } finally {
    await bridge.close();
  }
});

test("outside directory searches ask with the search directory classified", async () => {
  const outsideDirectory = realpathSync(resolve("/"));
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "granted", kind: "single", grantId: "grant-file-search" };
    }
    return {};
  });
  try {
    const { listeners } = mountPlugin({ url: bridge.url, secret: SECRET });
    const preExecute = listeners.get("tools/pre-execute");
    const ask = await preExecute(
      {
        callId: "search-outside",
        name: "glob",
        arguments: { pattern: "**/*", path: outsideDirectory },
      },
      async () => ({ kind: "allow" }),
    );
    assert.equal(ask.kind, "ask");
    assert.match(ask.reason, /Read outside the task workspace/);
    const outcome = await requestApproval(listeners, {
      toolName: "glob",
      callId: "search-outside",
      reason: ask.reason,
      signal: new AbortController().signal,
    });
    assert.equal(outcome, "allowed-once");
    const authorize = bridge.calls.find((call) => call.action === "permission.authorize").body;
    assert.equal(authorize.capability, "fs.read");
    assert.deepEqual(authorize.scope, {
      paths: [outsideDirectory],
      pathKinds: { [outsideDirectory]: "directory" },
    });
  } finally {
    await bridge.close();
  }
});

test("outside write escalations carry fs.write and the target path", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") {
      return { status: "granted", kind: "single", grantId: "grant-file-write" };
    }
    return {};
  });
  try {
    const { listeners } = mountPlugin({ url: bridge.url, secret: SECRET });
    const preExecute = listeners.get("tools/pre-execute");
    const allowed = await preExecute(
      {
        callId: "write-outside",
        name: "write",
        arguments: {
          file_path: "/etc/astronexus-write-test.txt",
          sandbox_permissions: "danger-full-access",
          justification: "publish the report outside the workspace",
        },
      },
      async () => ({ kind: "allow" }),
    );
    assert.deepEqual(allowed, { kind: "allow" });

    const outcome = await requestApproval(listeners, {
      toolName: "write",
      callId: "write-outside",
      reason: "escalate sandbox to danger-full-access: publish the report outside the workspace",
      signal: new AbortController().signal,
    });
    assert.equal(outcome, "allowed-once");
    const authorize = bridge.calls.find((call) => call.action === "permission.authorize").body;
    assert.equal(authorize.capability, "fs.write");
    assert.deepEqual(authorize.scope, { paths: ["/etc/astronexus-write-test.txt"] });
    assert.match(authorize.intent.what, /Write outside the task workspace/);
  } finally {
    await bridge.close();
  }
});

test("the approval answerer rejects a denial and fails closed on an unreachable cloud", async () => {
  const bridge = await fakeBridge((action) => {
    if (action === "permission.authorize") return { status: "pending", requestId: "req-denied" };
    if (action === "permission.wait") return { status: "denied", requestId: "req-denied" };
    return {};
  });
  try {
    const { listeners } = mountPlugin({ url: bridge.url, secret: SECRET, config: { approvalWaitMs: 500 } });
    const request = {
      toolName: "bash",
      callId: "call-denied",
      reason: "需要额外权限",
      signal: new AbortController().signal,
    };
    assert.equal(await requestApproval(listeners, request), "rejected");
  } finally {
    await bridge.close();
  }

  const unreachable = mountPlugin({
    url: await closedBridgeUrl(),
    secret: SECRET,
    config: { approvalWaitMs: 100 },
  });
  const outcome = await requestApproval(unreachable.listeners, {
    toolName: "bash",
    callId: "call-unreachable",
    reason: "需要额外权限",
    signal: new AbortController().signal,
  });
  assert.equal(outcome, "unavailable");
});

test("the plugin reads the bridge URL and per-task secret from the worker environment", async (t) => {
  const previousUrl = process.env.ASTRO_PERMISSION_BRIDGE_URL;
  const previousSecret = process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
  const bridge = await fakeBridge((action) => {
    if (action === "permission.end") return { ok: true, revokedAt: 777 };
    return {};
  });
  t.after(async () => {
    if (previousUrl === undefined) delete process.env.ASTRO_PERMISSION_BRIDGE_URL;
    else process.env.ASTRO_PERMISSION_BRIDGE_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
    else process.env.ASTRO_PERMISSION_BRIDGE_SECRET = previousSecret;
    await bridge.close();
  });
  process.env.ASTRO_PERMISSION_BRIDGE_URL = bridge.url;
  process.env.ASTRO_PERMISSION_BRIDGE_SECRET = SECRET;
  const { tools } = mountPlugin({ config: {} });
  const ended = await tools.get("permission_end").execute(
    { grantId: "grant-env" },
    toolExec("call-env"),
  );
  assert.equal(ended.ok, true);
  assert.equal(ended.revokedAt, 777);
  assert.equal(bridge.calls[0].authorization, `Bearer ${SECRET}`);
});

test("without a bridge the plugin leaves approval requests to the base composition", async (t) => {
  const previousUrl = process.env.ASTRO_PERMISSION_BRIDGE_URL;
  const previousSecret = process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
  t.after(() => {
    if (previousUrl === undefined) delete process.env.ASTRO_PERMISSION_BRIDGE_URL;
    else process.env.ASTRO_PERMISSION_BRIDGE_URL = previousUrl;
    if (previousSecret === undefined) delete process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
    else process.env.ASTRO_PERMISSION_BRIDGE_SECRET = previousSecret;
  });
  delete process.env.ASTRO_PERMISSION_BRIDGE_URL;
  delete process.env.ASTRO_PERMISSION_BRIDGE_SECRET;
  const { tools, listeners } = mountPlugin({ config: {} });
  assert.deepEqual(
    [...tools.keys()].sort(),
    ["permission_ask", "permission_cancel", "permission_end", "permission_wait"],
  );
  assert.equal(listeners.has("approval/request"), false);
  await assert.rejects(
    () =>
      tools.get("permission_ask").execute(
        { capability: "dsh.tool.bash", intent: INTENT, requested: "single" },
        toolExec("call-no-bridge"),
      ),
    /not configured/,
  );
});
