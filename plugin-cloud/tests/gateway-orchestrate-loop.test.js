import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { apply as applyGateway } from "@astronexus/dsh-plugin-gateway";
import { apply as applyOrchestrate } from "@astronexus/dsh-plugin-orchestrate";

const TOKEN = "loop-token";
const PATH = "/_astronexus/loop";

/**
 * The gateway's queue/lease/registry loop still works end to end after D2 retired the old
 * orchestration tools. The retired plugin is mounted too, to prove the model-facing surface is
 * empty: there is no agent_delegate/agent_status/agent_cancel/agent_list any more, and the queue
 * is driven by the native device provider (covered by device-provider tests) rather than by tools.
 */
test("gateway queue loop works with the retired agent_* tools absent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-loop-"));
  const disposers = [];
  const services = new Map();
  const routes = [];
  const ctx = {
    services,
    defs: new Map(),
    specs: [],
    systemPrompt: {
      context(spec) {
        ctx.specs.push(spec);
        return () => {};
      },
    },
    tools: {
      register(definition) {
        ctx.defs.set(definition.name, definition);
        return () => ctx.defs.delete(definition.name);
      },
    },
    webServer: {
      register(registration) {
        routes.push(registration);
        return () => {};
      },
    },
    provide(name, value) {
      services.set(name, value);
      ctx[name] = value;
      return () => {
        services.delete(name);
        delete ctx[name];
      };
    },
    get(name) {
      return services.get(name);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
  };

  const server = createServer((req, res) => {
    const pathname = (req.url ?? "").split("?")[0];
    const route = matchRoute(routes, pathname);
    if (route) {
      void route.handler(req, res);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    applyGateway(ctx, {
      dbPath: join(dir, "memory.db"),
      agents: [
        // A device starts offline; the hello below is what makes it routable.
        { agentId: "phone", kind: "device", declared: ["notify"], allow: ["notify"] },
      ],
      path: PATH,
      tokens: { [TOKEN]: "phone" },
      pullTimeoutMs: 300,
      pollMs: 20,
    });
    applyOrchestrate(ctx, { debug: true });

    // D2: the retired agent_* tools stay absent; the gateway now owns the client-update tools.
    const toolNames = [...ctx.defs.keys()].sort();
    assert.deepEqual(toolNames, [
      "client_release_list",
      "client_update",
      "client_update_audit",
      "client_update_cancel",
      "client_update_status",
    ]);
    assert.equal(toolNames.some((name) => name.startsWith("agent_")), false);

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}${PATH}`;
    const call = async (method, body = {}) => {
      const response = await fetch(`${origin}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify(body),
      });
      return response.json();
    };

    const gateway = ctx.get("astronexusGateway");
    assert.ok(gateway?.tasks);
    assert.ok(gateway?.agents);

    // Before hello the device is not a routing candidate at all.
    assert.deepEqual(gateway.agents.candidates(["notify"]), []);

    const hello = await call("hello", { agentId: "phone", declared: ["notify"] });
    assert.deepEqual(hello.result.granted, ["notify"]);

    // Queueing is now the provider's job; this test drives the same store entry directly to keep
    // the protocol/lease loop covered without re-creating the retired model tools.
    const delegated = await gateway.tasks.submit({
      agentId: "phone",
      objective: "给我发个通知",
      requires: ["notify"],
      origin: "agent",
    });
    assert.equal(delegated.state, "pending");

    const pulled = await call("pull", { capacity: 1 });
    const envelope = pulled.result.tasks[0];
    assert.equal(envelope.taskId, delegated.taskId);
    assert.equal(envelope.objective, "给我发个通知");

    await call("event", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      seq: 1,
      at: Date.now(),
      kind: "progress",
      payload: { text: "已经调用通知接口" },
    });
    const reported = await call("report", {
      taskId: envelope.taskId,
      leaseId: envelope.lease.leaseId,
      outcome: { kind: "done", summary: "通知已发出" },
    });
    assert.equal(reported.result.state, "done");

    const status = await gateway.tasks.get(delegated.taskId);
    assert.equal(status.state, "done");
    assert.equal(status.attempts, 1);
    assert.equal(status.outcome.kind, "done");
    assert.match(status.outcome.summary, /通知已发出/);
    // The progress event became a rolling-log line without the device sending a log frame.
    const log = await gateway.tasks.readLog(delegated.taskId, 5);
    assert.deepEqual(log.map((entry) => `${entry.kind}: ${entry.text}`), [
      "progress: 已经调用通知接口",
    ]);

    const listed = gateway.agents.list();
    assert.equal(listed[0].online, true);
    assert.equal(listed[0].lastSeenAt > 0, true);
  } finally {
    for (const disposer of disposers.reverse()) disposer();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The gateway registers its inbound and owner routes; match the longest prefix. */
function matchRoute(routes, url) {
  const path = String(url ?? "").split("?")[0];
  let best;
  for (const candidate of routes) {
    if (!path.startsWith(candidate.path)) continue;
    if (best === undefined || candidate.path.length > best.path.length) best = candidate;
  }
  return best;
}
