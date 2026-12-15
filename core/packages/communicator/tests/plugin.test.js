import assert from "node:assert/strict";
import { test } from "node:test";

import { apply } from "@astronexus/dsh-plugin-communicator";

/**
 * A stand-in for the two services. That is the whole point of this plugin: it owns no transport
 * and no storage, so a fake gateway plus a fake trust root is a complete test of it.
 */
function boot({ resolution, answer } = {}) {
  const tools = new Map();
  const asked = [];
  const disposers = [];
  const ctx = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
        return () => {};
      },
    },
    astronexusGateway: {
      tasks: {},
      agents: {},
      leaseTtlMs: 1000,
      staleAfterMs: 1000,
      inbound: true,
      async request(request) {
        asked.push(request);
        return answer?.(request) ?? { ok: true, value: { exists: true }, summary: "ok", taskId: "t1" };
      },
    },
    astronexusWorkspaces: {
      async resolve(reference, options) {
        return resolution?.(reference, options) ?? {
          ok: true,
          intent: "read",
          root: { device: "examplePc", path: "/srv/acme-api", name: "api", role: "primary", mode: "rw" },
          workspaceId: "ws-1",
          workspaceName: "acme",
          ambiguous: false,
          candidates: ["api (examplePc:/srv/acme-api)"],
        };
      },
      async list() {
        return [];
      },
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === "function") disposers.push(disposer);
    },
    get(service) {
      return this[service];
    },
  };
  apply(ctx, {});
  return { tools, asked, ctx };
}

test("registers the device tools, each with an output schema and renderer", () => {
  const { tools } = boot();
  assert.deepEqual([...tools.keys()].sort(), ["device_exec", "device_list", "device_probe", "device_read"]);
  for (const tool of tools.values()) {
    assert.ok(tool.parameters, "parameters missing");
    assert.ok(tool.output?.schema, "output.schema missing");
    assert.equal(typeof tool.output?.render, "function", "output.render missing");
  }
});

test("device_probe asks the device that owns the directory", async () => {
  const { tools, asked } = boot();
  const answer = await tools.get("device_probe").execute({ workspace: "acme", name: "api" });
  assert.equal(answer.ok, true);
  assert.equal(answer.target, "examplePc:/srv/acme-api");
  assert.deepEqual(answer.value, { exists: true });
  assert.equal(asked.length, 1);
  // The address is the workspace's declaration, and the device is the one that owns it.
  assert.equal(asked[0].agentId, "examplePc");
  assert.deepEqual(asked[0].root, { device: "examplePc", path: "/srv/acme-api" });
  assert.equal(asked[0].op, "probe");
});

test("a target the trust root cannot resolve never reaches a device", async () => {
  const { tools, asked } = boot({
    resolution: () => ({ ok: false, intent: "read", reason: "nothing matched the filters", candidates: [] }),
  });
  const answer = await tools.get("device_probe").execute({ workspace: "acme", name: "nope" });
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, "no-root");
  assert.match(answer.detail, /nothing matched/);
  // Nothing was asked: no device round trip for a directory this workspace never declared.
  assert.equal(asked.length, 0);
});

test("a failing trust root is reported as no-root, not thrown at the model", async () => {
  const { tools } = boot({
    resolution: () => {
      throw new Error('no workspace matches "ghost"');
    },
  });
  const answer = await tools.get("device_probe").execute({ workspace: "ghost" });
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, "no-root");
  assert.match(answer.detail, /no workspace matches/);
});

test("device reasons are passed through unchanged", async () => {
  for (const reason of ["offline", "denied", "unsupported", "device-error", "timeout"]) {
    const { tools } = boot({
      answer: () => ({ ok: false, reason, error: `because ${reason}` }),
    });
    const answer = await tools.get("device_list").execute({ workspace: "acme" });
    assert.equal(answer.ok, false);
    assert.equal(answer.reason, reason);
    assert.equal(answer.detail, `because ${reason}`);
    assert.equal(answer.target, "examplePc:/srv/acme-api");
  }
});

test("device_list forwards path and depth, and drops them when absent", async () => {
  const { tools, asked } = boot();
  await tools.get("device_list").execute({ workspace: "acme", path: "src", depth: 2 });
  assert.deepEqual(asked[0].args, { path: "src", depth: 2 });
  await tools.get("device_list").execute({ workspace: "acme" });
  assert.deepEqual(asked[1].args, {});
  assert.equal(asked[1].op, "list");
});

test("an ambiguous pick still answers, and says so", async () => {
  const { tools } = boot({
    resolution: () => ({
      ok: true,
      intent: "read",
      root: { device: "examplePc", path: "/srv/acme-api", role: "primary", mode: "rw" },
      workspaceId: "ws-1",
      workspaceName: "acme",
      ambiguous: true,
      candidates: ["api (examplePc:/srv/acme-api)", "api (pc:/srv/acme-api)"],
    }),
  });
  const answer = await tools.get("device_probe").execute({ workspace: "acme", name: "api" });
  assert.equal(answer.ok, true);
  // The rule is deterministic, so the answer is usable — but the caller deserves to know.
  assert.match(answer.detail, /ambiguous: .*examplePc/);
});

test("a non-object value from a device still fits the output schema", async () => {
  const { tools } = boot({ answer: () => ({ ok: true, value: ["a", "b"], summary: "ok", taskId: "t1" }) });
  const answer = await tools.get("device_probe").execute({ workspace: "acme" });
  assert.deepEqual(answer.value, { value: ["a", "b"] });
});

test("both tools declare the output shape DSH requires (schema + render)", () => {
  const { tools } = boot();
  for (const tool of tools.values()) {
    // Activation fails without `render`; this is the assertion that makes that a test failure
    // instead of a "1 entry did not activate" line in a container log.
    assert.equal(typeof tool.output?.schema, "object", `${tool.name} needs output.schema`);
    assert.equal(typeof tool.output?.render, "function", `${tool.name} needs output.render`);
    const blocks = tool.output.render({}, { ok: false, reason: "offline", target: "examplePc:/srv/x" });
    assert.deepEqual(blocks, [{ type: "text", text: "examplePc:/srv/x: offline" }]);
  }
});

test("render keeps the answer readable, not a JSON dump", () => {
  const { tools } = boot();
  const probe = tools.get("device_probe").output.render({}, {
    ok: true,
    target: "examplePc:/srv/acme-api",
    value: { exists: true, isDirectory: true, readable: true, writable: false, realpath: "/srv/acme-api" },
  });
  assert.match(probe[0].text, /exists, directory, read-only/);

  const list = tools.get("device_list").output.render({}, {
    ok: true,
    target: "examplePc:/srv/acme-api",
    value: { entries: [{ name: "src", type: "directory" }, { name: "README.md", type: "file" }], truncated: true },
  });
  assert.match(list[0].text, /2 entries \(truncated\): src, README\.md/);
});

test("device_read asks for the file, and keeps the default fs.read capability", async () => {
  const { tools, asked } = boot();
  await tools.get("device_read").execute({ workspace: "acme", name: "api", path: "README.md" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].op, "read");
  assert.deepEqual(asked[0].args, { path: "README.md" });
  assert.equal(asked[0].capability, undefined, "默认能力仍是 fs.read，不必显式传");
});

test("device_exec declares the stronger capability so routing can exclude ungranted devices", async () => {
  const { tools, asked } = boot();
  await tools.get("device_exec").execute({ workspace: "acme", name: "api", command: "npm test" });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].op, "exec");
  assert.equal(asked[0].capability, "shell", "执行命令必须按 shell 路由");
  assert.deepEqual(asked[0].args, { command: "npm test" });
});

test("a device refusal is surfaced with its reason, not hidden", async () => {
  const { tools } = boot({
    answer: () => ({ ok: false, reason: "denied", error: "denied: outside this device's roots" }),
  });
  const result = await tools.get("device_read").execute({ workspace: "acme", name: "api", path: "x" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "denied");
  assert.match(result.detail, /outside this device/);
});

test("device_exec asks for a grant before running a command", async () => {
  const tools = new Map();
  const asked = [];
  let grant;
  const consumed = [];
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool); return () => {}; } },
    astronexusGateway: {
      async request(request) {
        asked.push(request);
        return { ok: true, value: { exitCode: 0 }, summary: "ok", taskId: "t1" };
      },
    },
    astronexusWorkspaces: {
      async resolve() {
        return { ok: true, intent: "read", root: { device: "examplePc", path: "/srv/acme-api", name: "api", role: "primary", mode: "rw" }, workspaceId: "ws-1", workspaceName: "acme", ambiguous: false, candidates: [] };
      },
      async list() { return []; },
    },
    // 权限服务是可选依赖：这里给出一个"没有授权"的检查器
    astronexusPermissions: {
      check: () => grant ?? { allowed: false, reason: "none" },
      consume: (id) => consumed.push(id),
    },
    effect(fn) { return fn(); },
    get(service) { return this[service]; },
  };
  apply(ctx, {});
  const tool = tools.get("device_exec");

  const refused = await tool.execute({ workspace: "acme", name: "api", command: "npm test" }, { agent: { id: "s1" } });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "needs-approval");
  assert.match(refused.detail, /permission_request/);
  assert.equal(asked.length, 0, "没有授权就不该有设备请求");

  // 授予单次后放行，并在用完后消耗掉
  grant = { allowed: true, reason: "granted", grantId: "g1", kind: "single" };
  const allowed = await tool.execute({ workspace: "acme", name: "api", command: "npm test" }, { agent: { id: "s1" } });
  assert.equal(allowed.ok, true);
  assert.equal(asked.length, 1);
  assert.deepEqual(consumed, ["g1"], "单次授予用过即消耗");

  // 没有会话上下文时不拦（例如测试/编辑器直调），按静态 allow 走
  grant = undefined;
  const noSession = await tool.execute({ workspace: "acme", name: "api", command: "npm test" }, {});
  assert.equal(noSession.ok, true);
});
