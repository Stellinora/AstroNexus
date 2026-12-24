import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { SqliteExperienceStore } from "@astronexus/dsh-domain/experience/sqlite-store.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";

const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));

function runs(dbPath) {
  return (...args) =>
    spawnSync(process.execPath, [CLI, "--db", dbPath, ...args], { encoding: "utf8" });
}

function json(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

async function seed(dir) {
  const dbPath = join(dir, "memory.db");
  const experience = new SqliteExperienceStore(dbPath);
  const activeP1 = await experience.remember({
    situation: "deploy fails",
    lesson: "check the image tag",
    projectId: "p1",
    visibility: "project",
    tags: ["deploy"],
  });
  const activeP2 = await experience.remember({
    situation: "other project",
    lesson: "other lesson",
    projectId: "p2",
    visibility: "project",
  });
  const deleted = await experience.remember({
    situation: "old setup",
    lesson: "old lesson",
    projectId: "p1",
    visibility: "project",
  });
  await experience.transition(deleted.experience.experienceId, "soft_deleted", { reason: "stale" });
  await experience.close();

  const memory = new SqliteMemoryStore(dbPath);
  const m1 = await memory.ingest({
    kind: "fact",
    payload: { text: "build uses pnpm" },
    searchText: "build uses pnpm",
    projectId: "p1",
    visibility: "project",
  });
  const m2 = await memory.ingest({
    kind: "fact",
    payload: { text: "other fact" },
    searchText: "other fact",
    projectId: "p2",
    visibility: "project",
  });
  const m3 = await memory.ingest({
    kind: "fact",
    payload: { text: "stale fact" },
    searchText: "stale fact",
    projectId: "p1",
    visibility: "project",
  });
  await memory.transition(m3.event.memoryId, "soft_deleted");
  await memory.close();

  return {
    dbPath,
    experience: {
      p1: activeP1.experience.experienceId,
      p2: activeP2.experience.experienceId,
      deleted: deleted.experience.experienceId,
    },
    memory: { p1: m1.event.memoryId, p2: m2.event.memoryId, deleted: m3.event.memoryId },
  };
}

test("gateway CLI lists, exports, and forgets experiences from memory.db", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-cli-experience-"));
  try {
    const { dbPath, experience } = await seed(dir);
    const run = runs(dbPath);

    const all = json(run("--json", "experience", "list"));
    assert.deepEqual(
      all.map((event) => event.experienceId).sort(),
      [experience.p1, experience.p2].sort(),
    );

    const project = json(run("--json", "experience", "list", "--project", "p1"));
    assert.deepEqual(project.map((event) => event.experienceId), [experience.p1]);

    const deleted = json(run("--json", "experience", "list", "--lifecycle", "soft_deleted"));
    assert.deepEqual(deleted.map((event) => event.experienceId), [experience.deleted]);
    assert.equal(deleted[0].reason, "stale");

    const limited = json(run("--json", "experience", "list", "--limit", "1"));
    assert.equal(limited.length, 1);

    const exported = run("experience", "export", "--project", "p1");
    assert.equal(exported.status, 0, exported.stderr);
    const exportedIds = new Set(
      exported.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).experienceId),
    );
    assert.deepEqual(exportedIds, new Set([experience.p1, experience.deleted]));

    const forgotten = json(
      run("--json", "experience", "forget", experience.p1, "--reason", "no longer true"),
    );
    assert.equal(forgotten.ok, true);
    assert.equal(forgotten.lifecycle, "soft_deleted");
    assert.equal(forgotten.reason, "no longer true");

    const deletedAfter = json(run("--json", "experience", "list", "--lifecycle", "soft_deleted"));
    assert.deepEqual(
      deletedAfter.map((event) => event.experienceId).sort(),
      [experience.p1, experience.deleted].sort(),
    );

    const again = run("experience", "forget", experience.p1);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already deleted/);

    const missing = run("experience", "forget", "no-such-id");
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /not found/);

    const invalid = run("experience", "list", "--lifecycle", "nope");
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /--lifecycle must be one of/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway CLI lists, exports, and forgets memories from memory.db", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-cli-memory-"));
  try {
    const { dbPath, memory } = await seed(dir);
    const run = runs(dbPath);

    const active = json(run("--json", "memory", "list"));
    assert.deepEqual(
      active.map((event) => event.memoryId).sort(),
      [memory.p1, memory.p2].sort(),
    );

    const project = json(run("--json", "memory", "list", "--project", "p1"));
    assert.deepEqual(project.map((event) => event.memoryId), [memory.p1]);

    const deleted = json(run("--json", "memory", "list", "--lifecycle", "soft_deleted"));
    assert.deepEqual(deleted.map((event) => event.memoryId), [memory.deleted]);

    const exported = run("memory", "export", "--project", "p1");
    assert.equal(exported.status, 0, exported.stderr);
    const exportedIds = new Set(
      exported.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).memoryId),
    );
    assert.deepEqual(exportedIds, new Set([memory.p1, memory.deleted]));

    const forgotten = json(run("--json", "memory", "forget", memory.p1));
    assert.equal(forgotten.ok, true);
    assert.equal(forgotten.lifecycle, "soft_deleted");

    const again = run("memory", "forget", memory.p1);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already deleted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
