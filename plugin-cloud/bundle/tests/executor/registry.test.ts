import assert from "node:assert/strict";
import { test } from "node:test";

import { AgentRegistry, descriptorFromConfig } from "@astronexus/dsh-domain/executor/registry.ts";

test("config defaults fill in a usable descriptor", () => {
  const descriptor = descriptorFromConfig(
    { agentId: "pc", declared: ["shell"] },
    { leaseTtlMs: 90_000 },
  );
  assert.equal(descriptor.kind, "dsh");
  assert.equal(descriptor.label, "pc");
  assert.equal(descriptor.maxConcurrency, 1);
  assert.equal(descriptor.leaseTtlMs, 90_000);
  assert.equal(descriptor.online, true);
  assert.equal(descriptor.lastSeenAt, null);
  assert.deepEqual(descriptor.allow, []);
});

test("effective capabilities are declared intersected with the deployment allow list", () => {
  const registry = new AgentRegistry([
    { agentId: "phone", kind: "device", declared: ["notify", "shell", "shizuku"], allow: ["notify", "shizuku"] },
  ]);
  assert.deepEqual(registry.effective("phone"), ["notify", "shizuku"]);
  assert.deepEqual(registry.effective("missing"), []);
});

test("routing skips offline executors and unsatisfied requirements", () => {
  const registry = new AgentRegistry([
    { agentId: "pc", declared: ["shell", "fs.write"] },
    { agentId: "phone", kind: "device", declared: ["notify"], maxConcurrency: 1, online: true },
  ]);
  assert.deepEqual(
    registry.candidates(["shell"]).map((agent) => agent.agentId),
    ["pc"],
  );
  assert.deepEqual(
    registry.candidates([]).map((agent) => agent.agentId),
    ["pc", "phone"],
  );
  assert.equal(registry.candidates(["shell", "notify"]).length, 0);

  registry.markOffline("pc");
  assert.deepEqual(
    registry.candidates(["shell"]).map((agent) => agent.agentId),
    [],
  );
  assert.equal(registry.list().find((agent) => agent.agentId === "pc")?.online, false);
});

test("a device starts offline until it announces itself, while a dsh machine starts online", () => {
  const registry = new AgentRegistry([
    { agentId: "pc" },
    { agentId: "phone", kind: "device", declared: ["notify"] },
  ]);
  assert.equal(registry.get("pc")?.online, true);
  assert.equal(registry.get("phone")?.online, false);
  // Routing therefore never hands work to a phone nobody has heard from.
  assert.deepEqual(
    registry.candidates([]).map((agent) => agent.agentId),
    ["pc"],
  );

  registry.markSeen("phone", 1000);
  assert.deepEqual(
    registry.candidates([]).map((agent) => agent.agentId),
    ["pc", "phone"],
  );
});

test("expireStale flips a silent executor offline and leaves fresh ones alone", () => {
  const registry = new AgentRegistry([{ agentId: "phone", kind: "device", declared: ["notify"] }]);
  registry.markSeen("phone", 10_000);
  assert.deepEqual(registry.expireStale(12_000, 5_000), []);
  assert.equal(registry.get("phone")?.online, true);

  const flipped = registry.expireStale(16_000, 5_000);
  assert.deepEqual(flipped.map((agent) => agent.agentId), ["phone"]);
  assert.equal(registry.get("phone")?.online, false);
  // Already offline: not reported twice.
  assert.deepEqual(registry.expireStale(40_000, 5_000), []);
  // A zero window disables the sweep entirely.
  assert.deepEqual(registry.expireStale(99_999, 0), []);
});

test("markSeen records reachability and a timestamp", () => {
  const registry = new AgentRegistry([{ agentId: "phone", kind: "device" }], {
    onlineByDefault: false,
  });
  assert.equal(registry.get("phone")?.online, false);

  registry.markSeen("phone", 1234);
  const seen = registry.get("phone");
  assert.equal(seen?.online, true);
  assert.equal(seen?.lastSeenAt, 1234);
  assert.equal(registry.markSeen("unknown", 1), undefined);
});

test("registry change subscriptions report reachability and identity updates until disposed", () => {
  const registry = new AgentRegistry([{ agentId: "phone", kind: "device", declared: ["notify"] }]);
  const changes: { agentId: string; reason: string }[] = [];
  const dispose = registry.onChange((change) => changes.push(change));

  registry.markSeen("phone", 1000);
  assert.deepEqual(changes, [{ agentId: "phone", reason: "online" }]);
  changes.length = 0;
  registry.markOffline("phone");
  assert.deepEqual(changes, [{ agentId: "phone", reason: "offline" }]);
  changes.length = 0;
  registry.setDeclared("phone", ["notify", "shell"]);
  assert.deepEqual(changes, [{ agentId: "phone", reason: "updated" }]);
  changes.length = 0;
  dispose();
  changes.length = 0;

  // A throwing observer must not break the mutation or silence the others.
  const disposeBad = registry.onChange(() => {
    throw new Error("observer failed");
  });
  const disposeGood = registry.onChange((change) => changes.push(change));
  registry.markSeen("phone", 2000);
  assert.equal(changes.length, 1);
  disposeBad();
  disposeGood();
  changes.length = 0;
  registry.markOffline("phone");
  assert.deepEqual(changes, []);
});

test("a version reported at hello is kept without erasing the configured one", () => {
  const registry = new AgentRegistry([
    { agentId: "laptop", kind: "device", declared: ["notify"], online: false },
    // A machine whose config already names a build (a pinned deployment) is not clobbered by an
    // older runner that reports nothing.
    { agentId: "pinned", kind: "device", declared: ["notify"], version: "1.0.0", online: false },
  ]);
  assert.equal(registry.get("laptop")?.version, undefined);

  registry.markSeen("laptop", 1000, "2.0.0");
  assert.equal(registry.get("laptop")?.version, "2.0.0");

  // A hello without a version is "no news", not "forget the version".
  registry.markSeen("laptop", 2000);
  assert.equal(registry.get("laptop")?.version, "2.0.0");
  assert.equal(registry.get("laptop")?.lastSeenAt, 2000);

  registry.markSeen("pinned", 3000);
  assert.equal(registry.get("pinned")?.version, "1.0.0");
  registry.markSeen("pinned", 4000, "1.2.0");
  assert.equal(registry.get("pinned")?.version, "1.2.0");
});

test("runtime upsert/remove/rename/setDeclared keep reachability while replacing identity fields", () => {
  const registry = new AgentRegistry([{ agentId: "phone", kind: "device", declared: ["notify"] }]);
  registry.markSeen("phone", 1000);
  assert.equal(registry.get("phone")?.online, true);

  const updated = registry.upsert({
    agentId: "phone",
    kind: "device",
    label: "Phone",
    declared: ["notify", "shell"],
    allow: ["notify"],
    maxConcurrency: 3,
    leaseTtlMs: 1234,
  });
  // No explicit `online` was passed: runtime reachability and lastSeenAt survive a sync.
  assert.equal(updated.online, true);
  assert.equal(updated.lastSeenAt, 1000);
  assert.equal(updated.label, "Phone");
  assert.equal(updated.maxConcurrency, 3);
  assert.equal(updated.leaseTtlMs, 1234);
  assert.deepEqual(registry.effective("phone"), ["notify"]);

  assert.equal(registry.rename("phone", "Renamed")?.label, "Renamed");
  assert.equal(registry.rename("missing", "Nope"), undefined);
  assert.deepEqual(registry.setDeclared("phone", ["shell"])?.declared, ["shell"]);
  assert.deepEqual(registry.setAllow("phone", ["shell"])?.allow, ["shell"]);
  assert.deepEqual(registry.effective("phone"), ["shell"]);
  assert.equal(registry.setLimits("phone", { maxConcurrency: 0 })?.maxConcurrency, 1);
  assert.equal(registry.setDeclared("missing", []), undefined);

  // A new device can be inserted offline and become online only through a transport event.
  const first = registry.upsert({
    agentId: "tablet",
    kind: "device",
    declared: ["notify"],
    online: false,
  });
  assert.equal(first.online, false);
  registry.markSeen("tablet", 2000);
  assert.equal(registry.get("tablet")?.online, true);
  const removed = registry.remove("tablet");
  assert.equal(removed?.agentId, "tablet");
  assert.equal(registry.get("tablet"), undefined);
  assert.equal(registry.remove("tablet"), undefined);
});
