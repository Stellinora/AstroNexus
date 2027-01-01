import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  normalizeWorkspaceDefinition,
  normalizeWorkspaceName,
  workspacePolicyOf,
} from "../workspace/config.ts";
import { WorkspaceBindingError } from "../workspace/contracts.ts";
import { SqliteWorkspaceStore } from "../workspace/sqlite-store.ts";

test("workspace v1 stays readable and v2 requires explicit cloud roots", () => {
  const legacy = normalizeWorkspaceDefinition({
    version: 1,
    workspaceId: "legacy",
    name: "Legacy",
    roots: [{ device: "pc", path: "D:\\code\\app", role: "primary", mode: "rw" }],
  });
  assert.equal(legacy.version, 1);
  assert.deepEqual(legacy.cloudRoots, []);
  assert.deepEqual(legacy.roots, [
    { device: "pc", path: "D:\\code\\app", role: "primary", mode: "rw" },
  ]);
  assert.deepEqual(legacy.tools, { allow: [], deny: [] });
  assert.equal(legacy.permissionPreset, null);
  assert.equal(legacy.approvalPolicy, null);
  assert.equal(legacy.network, "allow");
  assert.equal(legacy.keyIssue, "allow");
  assert.equal(legacy.archived, false);

  assert.throws(
    () => normalizeWorkspaceDefinition({ version: 2, workspaceId: "v2", name: "V2" }),
    /cloudRoots/,
  );

  const current = normalizeWorkspaceDefinition({
    version: 2,
    workspaceId: "ws-current",
    name: "Current",
    tenant: "acme",
    preset: "legacy-preset",
    cloudRoots: ["/workspace", " /workspace ", "/srv/extra"],
    roots: [{ device: "pc", path: "/srv/app", role: "primary", mode: "rw", name: "api" }],
    tools: { allow: ["read"], deny: ["bash"] },
    permissionPreset: "workspace-write",
    approvalPolicy: "ask",
    network: "deny",
    keyIssue: "ask",
    archived: true,
  });
  assert.equal(current.version, 2);
  assert.deepEqual(current.cloudRoots, ["/workspace", "/srv/extra"]);
  assert.equal(current.preset, "legacy-preset");
  assert.deepEqual(workspacePolicyOf(current), {
    permissionPreset: "workspace-write",
    approvalPolicy: "ask",
    tools: { allow: ["read"], deny: ["bash"] },
    network: "deny",
    keyIssue: "ask",
  });
  assert.equal(current.archived, true);
});

test("workspace config rejects malformed boundaries instead of silently widening them", () => {
  const bad: [unknown, RegExp][] = [
    [{ version: 2, workspaceId: "v2", name: "V2", cloudRoots: ["relative/path"] }, /absolute/],
    [{ version: 1, workspaceId: "cloud", name: "Bad", roots: [{ device: "cloud", path: "/srv", role: "primary", mode: "rw" }] }, /cloud/],
    [{ version: 1, workspaceId: "dup", name: "Dup", roots: [
      { device: "pc", path: "/srv/a", role: "primary", mode: "rw", name: "api" },
      { device: "pc", path: "/srv/b", role: "primary", mode: "rw", name: "api" },
    ] }, /more than once/],
    [{ version: 2, workspaceId: "v2", name: "V2", cloudRoots: ["/workspace"], tools: { allow: ["read"], deny: ["read"] } }, /both allow and deny/],
    [{ version: 2, workspaceId: "v2", name: "V2", cloudRoots: ["/workspace"], approvalPolicy: "maybe" }, /approvalPolicy/],
    [{ version: 3, workspaceId: "v3", name: "V3", cloudRoots: ["/workspace"] }, /version/],
    [{ version: 1, workspaceId: "quarantine", name: "Q" }, /reserved/],
  ];
  for (const [input, pattern] of bad) {
    assert.throws(() => normalizeWorkspaceDefinition(input), pattern);
  }
  assert.throws(() => normalizeWorkspaceName("../escape"), /single path segment/);
});

test("workspace bindings are immutable, fail closed and resolve quarantine exactly once", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-workspace-store-"));
  const path = join(dir, "memory.db");
  const known = (workspaceId: string) => workspaceId === "ws-a" || workspaceId === "ws-b";
  try {
    const store = new SqliteWorkspaceStore(path, { now: () => 1_000, isKnownWorkspace: known });
    const first = store.bindSession({
      sessionId: "s1",
      workspaceId: "ws-a",
      source: "owner",
    });
    assert.equal(first.workspaceId, "ws-a");
    assert.equal(store.bindSession({
      sessionId: "s1",
      workspaceId: "ws-a",
      source: "owner",
    }).workspaceId, "ws-a");
    assert.throws(
      () => store.bindSession({ sessionId: "s1", workspaceId: "ws-b", source: "owner" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_BINDING_CONFLICT",
    );
    assert.throws(
      () => store.bindSession({ sessionId: "s1", workspaceId: "missing", source: "owner" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_UNKNOWN",
    );

    const quarantined = store.quarantineSession({ sessionId: "s2" });
    assert.equal(quarantined.workspaceId, "quarantine");
    assert.equal(store.quarantineSession({ sessionId: "s2" }).workspaceId, "quarantine");
    const resolved = store.resolveQuarantine({ sessionId: "s2", workspaceId: "ws-b" });
    assert.equal(resolved.workspaceId, "ws-b");
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "s2", workspaceId: "ws-a" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_BINDING_CONFLICT",
    );
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "missing", workspaceId: "ws-a" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_BINDING_NOT_FOUND",
    );
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "s3", workspaceId: "ws-a" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_BINDING_NOT_FOUND",
    );
    assert.throws(
      () => store.bindSession({ sessionId: "s4", workspaceId: "quarantine", source: "owner" }),
      /binding state/,
    );

    const child = store.inheritFork("child-1", "s1");
    assert.equal(child.workspaceId, "ws-a");
    assert.equal(child.source, "fork");
    assert.equal(child.parentSessionId, "s1");
    assert.throws(() => store.inheritFork("child-2", "missing"), /no workspace binding/);

    const schedule = store.bindSchedule({ scheduleId: "sch-1", workspaceId: "ws-a", actorSessionId: "s1" });
    assert.equal(schedule.workspaceId, "ws-a");
    assert.equal(store.bindSchedule({ scheduleId: "sch-1", workspaceId: "ws-a", actorSessionId: "s1" }).workspaceId, "ws-a");
    assert.throws(
      () => store.bindSchedule({ scheduleId: "sch-1", workspaceId: "ws-b" }),
      (error: unknown) => error instanceof WorkspaceBindingError &&
        error.code === "WORKSPACE_BINDING_CONFLICT",
    );

    store.setLegacyWorkspace("oss-code", "ws-a");
    assert.equal(store.getLegacyWorkspace("oss-code"), "ws-a");
    assert.deepEqual(store.legacyWorkspaces(), [{ domainId: "oss-code", workspaceId: "ws-a" }]);
    assert.equal(store.countSessionBindings("ws-a"), 2);
    assert.equal(store.countScheduleBindings("ws-a"), 1);
    assert.deepEqual([...store.listWorkspaceIds()].sort(), ["ws-a", "ws-b"]);

    store.setMeta("workspace_enabled_at", "1234");
    assert.equal(store.getMeta("workspace_enabled_at"), "1234");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
