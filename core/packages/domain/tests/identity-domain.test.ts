import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  defaultDomainDefinition,
  defaultDomainOf,
  findDomain,
  isValidDomainId,
  normalizeDomainConfig,
} from "../identity/config.ts";
import { DomainBindingError } from "../identity/contracts.ts";
import { SqliteDomainStore } from "../identity/sqlite-store.ts";
import {
  canonicalizeWorkspacePath,
  canonicalizeWorkspacePathSync,
  canonicalizeWorkspaceRoots,
  canonicalizeWorkspaceRootsSync,
  isAbsoluteWorkspacePath,
  targetWithinWorkspaceRoots,
  workspacePathWithin,
  workspaceRootsUsable,
} from "../identity/workspace-roots.ts";
import { DEFAULT_DOMAIN_ID, QUARANTINE_DOMAIN_ID, isVisible } from "../scope.ts";

test("owner config synthesizes the default domain and normalizes the identity fields", () => {
  const config = normalizeDomainConfig({
    defaultDomainId: "oss-code",
    domains: [
      {
        id: "oss-code",
        label: "  Open-source code  ",
        description: "  public repositories  ",
        tools: { allow: ["memory_search", "memory_search"], deny: ["memory_forget"] },
        autoMemory: false,
        archived: true,
      },
      { id: "chat-only" },
    ],
  });

  assert.equal(config.defaultDomainId, "oss-code");
  assert.deepEqual(
    config.domains.map((domain) => domain.id),
    ["default", "oss-code", "chat-only"],
  );
  const oss = findDomain(config, "oss-code");
  assert.ok(oss);
  assert.equal(oss.label, "Open-source code");
  assert.equal(oss.description, "public repositories");
  assert.deepEqual(oss.tools, { allow: ["memory_search"], deny: ["memory_forget"] });
  assert.equal(oss.autoMemory, false);
  assert.equal(oss.archived, true);
  assert.deepEqual(
    Object.keys(oss).sort(),
    ["archived", "autoMemory", "description", "id", "label", "tools"],
  );

  const chatOnly = findDomain(config, "chat-only");
  assert.ok(chatOnly);
  assert.equal(chatOnly.label, "chat-only");
  assert.equal(chatOnly.autoMemory, true);
  assert.equal(chatOnly.archived, false);
  assert.deepEqual(chatOnly.tools, { allow: [], deny: [] });
  assert.equal(defaultDomainOf(config).id, "oss-code");

  // The built-in default domain is always present and cannot be overridden by config.
  const synthesized = findDomain(config, DEFAULT_DOMAIN_ID);
  assert.deepEqual(synthesized, defaultDomainDefinition());
});

test("owner config rejects duplicate, reserved, and malformed domain declarations", () => {
  assert.deepEqual(normalizeDomainConfig(undefined).domains.map((domain) => domain.id), [
    DEFAULT_DOMAIN_ID,
  ]);
  assert.equal(normalizeDomainConfig({}).defaultDomainId, DEFAULT_DOMAIN_ID);

  const cases: [unknown, RegExp][] = [
    [{ domains: [{ id: "a" }, { id: "a" }] }, /duplicate domain id/],
    [{ domains: [{ id: "default" }] }, /reserved/],
    [{ domains: [{ id: "quarantine" }] }, /reserved/],
    [{ domains: [{ id: "Bad Space" }] }, /invalid/],
    [{ defaultDomainId: "missing", domains: [{ id: "a" }] }, /not a configured domain/],
    [{ defaultDomainId: "quarantine" }, /quarantine/],
    [{ domains: [{ id: "a", tools: { allow: ["read"], deny: ["read"] } }] }, /both allow and deny/],
    [{ domains: [{ id: "a", autoMemory: "yes" }] }, /boolean/],
    [{ domains: [{ id: "a", archived: 1 }] }, /boolean/],
    [{ domains: "not-an-array" }, /array/],
  ];
  for (const [input, pattern] of cases) {
    assert.throws(() => normalizeDomainConfig(input), pattern);
  }
  assert.equal(isValidDomainId("oss-code"), true);
  assert.equal(isValidDomainId("OSS"), false);
  assert.equal(isValidDomainId(""), false);
});

test("obsolete identity-domain fields are rejected with migration guidance", () => {
  const movedCases: [string, unknown][] = [
    ["permissionPreset", "read-only"],
    ["approvalPolicy", "ask"],
    ["workspaceRoots", ["/srv/a"]],
  ];
  for (const [field, value] of movedCases) {
    assert.throws(
      () => normalizeDomainConfig({ domains: [{ id: "a", [field]: value }] }),
      (error: Error) => {
        assert.match(error.message, /obsolete identity-domain fields/);
        assert.match(error.message, new RegExp(field));
        assert.match(error.message, /moved to the big-workspace definition/);
        assert.match(error.message, /astronexus-workspace/);
        return true;
      },
    );
  }
  const removedCases: [string, unknown][] = [
    ["defaultMode", "build"],
    ["allowedModes", ["build"]],
    ["agentPreset", "standard"],
  ];
  for (const [field, value] of removedCases) {
    assert.throws(
      () => normalizeDomainConfig({ domains: [{ id: "a", [field]: value }] }),
      (error: Error) => {
        assert.match(error.message, /obsolete identity-domain fields/);
        assert.match(error.message, new RegExp(field));
        assert.match(error.message, /removed \(modes are session-scoped/);
        assert.match(error.message, /DSH agent presets are product defaults/);
        return true;
      },
    );
  }
  assert.throws(
    () => normalizeDomainConfig({
      domains: [{ id: "a", workspaceRoots: ["/srv/a"], allowedModes: ["chat"] }],
    }),
    /moved to the big-workspace definition.*removed \(modes are session-scoped/,
  );
});

test("identity-domain tool lists only accept identity or dual-axis tools", () => {
  assert.doesNotThrow(() =>
    normalizeDomainConfig({
      domains: [{ id: "a", tools: { allow: ["memory_search", "schedule_create"], deny: [] } }],
    }),
  );
  assert.throws(
    () => normalizeDomainConfig({ domains: [{ id: "a", tools: { deny: ["bash"] } }] }),
    /big-workspace capability/,
  );
  assert.throws(
    () => normalizeDomainConfig({ domains: [{ id: "a", tools: { deny: ["ask_user_question"] } }] }),
    /shared tool/,
  );
});

test("domain store real bindings are insert-only and conflicts fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-domain-"));
  const path = join(dir, "memory.db");
  const known = (domainId: string) => domainId === "default" || domainId === "oss-code";
  try {
    const store = new SqliteDomainStore(path, { now: () => 1_000, isKnownDomain: known });
    const binding = store.bindSession({
      sessionId: "s1",
      domainId: "oss-code",
      source: "owner",
      parentSessionId: "parent-1",
      scheduleId: "schedule-1",
    });
    assert.equal(binding.sessionId, "s1");
    assert.equal(binding.domainId, "oss-code");
    assert.equal(binding.source, "owner");
    assert.equal(binding.parentSessionId, "parent-1");
    assert.equal(binding.scheduleId, "schedule-1");
    assert.equal(binding.createdAt, 1_000);
    assert.equal(binding.updatedAt, 1_000);

    // Replaying the same binding is idempotent; changing the domain is a conflict.
    const replay = store.bindSession({ sessionId: "s1", domainId: "oss-code", source: "owner" });
    assert.equal(replay.createdAt, binding.createdAt);
    assert.throws(
      () => store.bindSession({ sessionId: "s1", domainId: "default", source: "owner" }),
      DomainBindingError,
    );
    assert.throws(() => store.quarantineSession({ sessionId: "s1" }), DomainBindingError);

    // Unknown owner domains fail closed, but a syntactically valid one is accepted without a
    // configured predicate (the provider decides whether to pass one).
    assert.throws(
      () => store.bindSession({ sessionId: "s2", domainId: "closed-core", source: "owner" }),
      /not configured/,
    );
    const unconfigured = new SqliteDomainStore(":memory:");
    assert.equal(
      unconfigured.bindSession({ sessionId: "s3", domainId: "closed-core", source: "owner" })
        .domainId,
      "closed-core",
    );
    unconfigured.close();
    store.close();

    const reopened = new SqliteDomainStore(path, { now: () => 2_000, isKnownDomain: known });
    assert.equal(reopened.getSession("s1")?.domainId, "oss-code");
    assert.equal(reopened.getSession("s1")?.createdAt, 1_000);
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("domain definition rows round-trip and update in place", () => {
  const store = new SqliteDomainStore(":memory:", { now: () => 1_000 });
  try {
    const created = store.upsertDomainDefinition({
      id: "research",
      label: "Research",
      description: "Long-running research",
      tools: { allow: ["memory_search"], deny: [] },
      autoMemory: false,
      archived: false,
    });
    assert.equal(created.id, "research");
    assert.equal(created.label, "Research");
    assert.equal(created.autoMemory, false);
    assert.deepEqual(created.tools, { allow: ["memory_search"], deny: [] });
    assert.deepEqual(store.listDomainDefinitions().map((domain) => domain.id), ["research"]);

    const updated = store.upsertDomainDefinition(
      {
        ...created,
        label: "Research v2",
        tools: { allow: [], deny: ["memory_search"] },
        autoMemory: true,
        archived: true,
      },
      2_000,
    );
    assert.equal(updated.label, "Research v2");
    assert.equal(updated.autoMemory, true);
    assert.equal(updated.archived, true);
    assert.deepEqual(updated.tools, { allow: [], deny: ["memory_search"] });
    assert.equal(store.listDomainDefinitions().length, 1);
  } finally {
    store.close();
  }
});

test("quarantine is owner-resolvable exactly once and never downgrades a real binding", () => {
  const store = new SqliteDomainStore(":memory:", { now: () => 1_000 });
  try {
    const quarantined = store.quarantineSession({ sessionId: "q1", parentSessionId: "p1" });
    assert.equal(quarantined.domainId, QUARANTINE_DOMAIN_ID);
    assert.equal(quarantined.source, "quarantine");
    assert.equal(store.quarantineSession({ sessionId: "q1" }).domainId, QUARANTINE_DOMAIN_ID);
    assert.throws(
      () => store.bindSession({ sessionId: "q1", domainId: "oss-code", source: "owner" }),
      DomainBindingError,
    );

    const resolved = store.resolveQuarantine({ sessionId: "q1", domainId: "oss-code" });
    assert.equal(resolved.domainId, "oss-code");
    assert.equal(resolved.source, "resolve");
    assert.equal(resolved.parentSessionId, "p1");
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "q1", domainId: "default" }),
      /only once/,
    );
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "missing", domainId: "default" }),
      /no quarantine binding/,
    );
    assert.throws(
      () => store.resolveQuarantine({ sessionId: "q2", domainId: QUARANTINE_DOMAIN_ID }),
      /not a real domain/,
    );
  } finally {
    store.close();
  }
});

test("schedule bindings, fork inheritance, and meta round-trip", () => {
  const store = new SqliteDomainStore(":memory:", { now: () => 1_000 });
  try {
    store.bindSession({ sessionId: "parent", domainId: "oss-code", source: "owner" });
    const child = store.inheritFork("child", "parent");
    assert.equal(child.domainId, "oss-code");
    assert.equal(child.source, "fork");
    assert.equal(child.parentSessionId, "parent");
    assert.equal(store.inheritFork("child", "parent").domainId, "oss-code");
    assert.throws(() => store.inheritFork("child-2", "missing"), /no domain binding/);

    store.quarantineSession({ sessionId: "q-parent" });
    assert.throws(() => store.inheritFork("child-3", "q-parent"), /quarantined/);

    const schedule = store.bindSchedule({
      scheduleId: "sch-1",
      domainId: "oss-code",
      actorSessionId: "parent",
    });
    assert.equal(schedule.domainId, "oss-code");
    assert.equal(schedule.actorSessionId, "parent");
    assert.equal(store.getSchedule("sch-1")?.domainId, "oss-code");
    assert.throws(
      () => store.bindSchedule({ scheduleId: "sch-1", domainId: "default" }),
      DomainBindingError,
    );
    assert.throws(
      () => store.bindSchedule({ scheduleId: "sch-2", domainId: QUARANTINE_DOMAIN_ID }),
      /not a real domain/,
    );

    assert.equal(store.getMeta("domain_enabled_at"), undefined);
    store.setMeta("domain_enabled_at", "1234");
    assert.equal(store.getMeta("domain_enabled_at"), "1234");
    store.setMeta("domain_enabled_at", "5678");
    assert.equal(store.getMeta("domain_enabled_at"), "5678");
  } finally {
    store.close();
  }
});

test("scope visibility is domain-first and global never crosses domains", () => {
  const global = { domainId: "oss-code", projectId: null, visibility: "global" as const };
  assert.equal(isVisible(global, null, "oss-code"), true);
  assert.equal(isVisible(global, "p1", "oss-code"), true);
  assert.equal(isVisible(global, null, DEFAULT_DOMAIN_ID), false);
  assert.equal(isVisible(global, null), false);

  const project = { domainId: "oss-code", projectId: "p1", visibility: "project" as const };
  assert.equal(isVisible(project, "p1", "oss-code"), true);
  assert.equal(isVisible(project, "p2", "oss-code"), false);
  assert.equal(isVisible(project, "p1", "closed-core"), false);
});

test("workspace root policy uses absolute path containment and fails closed on unusable entries", () => {
  assert.equal(workspacePathWithin("/srv/a", "/srv/a"), true);
  assert.equal(workspacePathWithin("/srv/a", "/srv/a/project"), true);
  assert.equal(workspacePathWithin("/srv/a", "/srv/ab"), false);
  assert.equal(workspacePathWithin("/srv/a", "/srv/a/../b"), false);
  assert.equal(workspacePathWithin("/srv/a", "relative"), false);
  assert.equal(workspacePathWithin("relative", "/srv/a"), false);

  // Windows drive paths are compared with Windows rules and case-insensitively.
  assert.equal(workspacePathWithin("D:\\code", "D:\\code\\acme"), true);
  assert.equal(workspacePathWithin("D:\\code", "d:\\code\\acme"), true);
  assert.equal(workspacePathWithin("D:\\code", "D:\\codex"), false);
  assert.equal(workspacePathWithin("/srv/a", "D:\\code"), false);
  assert.equal(isAbsoluteWorkspacePath("\\\\server\\share"), true);

  assert.equal(targetWithinWorkspaceRoots(["/srv/a", "/srv/b"], "/srv/b/c"), true);
  assert.equal(targetWithinWorkspaceRoots(["/srv/a"], "/srv/c"), false);
  // One uninterpretable entry (here a workspace id rather than a path) makes the whole list
  // unusable, so a valid sibling root cannot silently admit a target.
  assert.equal(targetWithinWorkspaceRoots(["/srv/a", "workspace-id"], "/srv/a/c"), false);
  assert.equal(workspaceRootsUsable(["/srv/a"]), true);
  assert.equal(workspaceRootsUsable(["/srv/a", "relative"]), false);
});

test("workspace path canonicalization resolves symlinks and reattaches missing tails", async () => {
  const base = mkdtempSync(join(tmpdir(), "astronexus-workspace-roots-"));
  const root = join(base, "allowed");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  symlinkSync(outside, join(root, "link"), "dir");
  try {
    const canonicalRoot = await canonicalizeWorkspacePath(root);
    const canonicalOutside = await canonicalizeWorkspacePath(outside);
    assert.ok(canonicalRoot);
    assert.ok(canonicalOutside);
    assert.equal(await canonicalizeWorkspacePath(join(root, "project")), join(canonicalRoot, "project"));
    assert.equal(
      await canonicalizeWorkspacePath(join(root, "link", "project")),
      join(canonicalOutside, "project"),
    );
    assert.equal(
      canonicalizeWorkspacePathSync(join(root, "link", "project")),
      join(canonicalOutside, "project"),
    );
    assert.equal(await canonicalizeWorkspacePath("relative"), undefined);
    assert.equal(canonicalizeWorkspacePathSync("relative"), undefined);
    assert.deepEqual(await canonicalizeWorkspaceRoots([root]), [canonicalRoot]);
    assert.deepEqual(canonicalizeWorkspaceRootsSync([root]), [canonicalRoot]);
    assert.equal(await canonicalizeWorkspaceRoots([root, "relative"]), undefined);
    assert.equal(canonicalizeWorkspaceRootsSync([root, "relative"]), undefined);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
