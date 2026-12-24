import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ProtocolError,
  bearerToken,
  parseEnrollRequest,
  parseEvent,
  parseHello,
  parseLog,
  parsePull,
  parseReport,
} from "@astronexus/dsh-domain/executor/protocol.ts";

test("bearer tokens are parsed strictly", () => {
  assert.equal(bearerToken("Bearer abc.123"), "abc.123");
  assert.equal(bearerToken("bearer abc"), "abc");
  assert.equal(bearerToken("Basic abc"), undefined);
  assert.equal(bearerToken("Bearer"), undefined);
  assert.equal(bearerToken(undefined), undefined);
});

test("hello defaults the kind to device and validates concurrency", () => {
  const hello = parseHello({
    agentId: "phone",
    declared: ["notify", "clipboard"],
    maxConcurrency: 1,
  });
  assert.equal(hello.kind, "device");
  assert.deepEqual(hello.declared, ["notify", "clipboard"]);
  assert.equal(hello.maxConcurrency, 1);

  assert.throws(() => parseHello({ agentId: "" }), ProtocolError);
  assert.throws(() => parseHello({ agentId: "x", kind: "tablet" }), /expected dsh or device/);
  assert.throws(() => parseHello({ agentId: "x", maxConcurrency: 0 }), /positive integer/);
});

test("pull, report, event, and log frames are validated field by field", () => {
  assert.deepEqual(parsePull({}), { capacity: 1 });
  assert.deepEqual(parsePull({ capacity: 3 }), { capacity: 3 });

  const report = parseReport({
    taskId: "t1",
    leaseId: "l1",
    outcome: { kind: "done", summary: "ok", exitCode: 0 },
  });
  assert.deepEqual(report.outcome, { kind: "done", summary: "ok", exitCode: 0 });

  const event = parseEvent({
    taskId: "t1",
    leaseId: "l1",
    seq: 2,
    at: 10,
    kind: "tool-call",
    payload: { title: "read" },
  });
  assert.equal(event.kind, "tool-call");
  assert.equal(event.payload.title, "read");

  const log = parseLog({ taskId: "t1", leaseId: "l1", at: 5, kind: "progress", text: "在看代码" });
  assert.equal(log.text, "在看代码");
});

test("unknown enum values and malformed outcomes are rejected", () => {
  assert.throws(
    () => parseEvent({ taskId: "t", leaseId: "l", seq: 1, at: 1, kind: "explode" }),
    /unknown kind explode/,
  );
  assert.throws(
    () => parseLog({ taskId: "t", leaseId: "l", at: 1, kind: "gossip", text: "x" }),
    /unknown kind gossip/,
  );
  assert.throws(
    () => parseReport({ taskId: "t", leaseId: "l", outcome: { kind: "maybe" } }),
    /unknown kind maybe/,
  );
  assert.throws(() => parseEvent({ taskId: "t", leaseId: "l", seq: -1, at: 1, kind: "log" }), /non-negative/);
});

test("a failed outcome without retryable defaults to not retryable", () => {
  const report = parseReport({
    taskId: "t",
    leaseId: "l",
    outcome: { kind: "failed", error: "boom" },
  });
  assert.deepEqual(report.outcome, { kind: "failed", error: "boom", retryable: false });
});

test("localSessionId rides all outcome kinds and is omitted when absent", () => {
  for (const shape of [
    { kind: "done", summary: "ok" },
    { kind: "failed", error: "boom", retryable: false },
    { kind: "cancelled", reason: "stop" },
  ]) {
    const report = parseReport({
      taskId: "t",
      leaseId: "l",
      outcome: { ...shape, localSessionId: "session-local-1" },
    });
    assert.equal(report.outcome.localSessionId, "session-local-1");
  }
  const plain = parseReport({ taskId: "t", leaseId: "l", outcome: { kind: "done", summary: "ok" } });
  assert.equal("localSessionId" in plain.outcome, false);
  assert.throws(
    () =>
      parseReport({
        taskId: "t",
        leaseId: "l",
        outcome: { kind: "done", summary: "ok", localSessionId: 7 },
      }),
    /localSessionId/,
  );
});

test("hello may omit the self-claimed agentId; the token supplies identity", () => {
  const hello = parseHello({ kind: "device", declared: ["notify"] });
  assert.equal(hello.agentId, undefined);
  assert.equal(hello.kind, "device");
  assert.deepEqual(hello.declared, ["notify"]);
  // A present but empty id is still malformed, not silently treated as absent.
  assert.throws(() => parseHello({ agentId: "" }), ProtocolError);
});

test("enroll requests are strict about fields and sizes", () => {
  const parsed = parseEnrollRequest({
    code: "one-time-code",
    kind: "device",
    declared: ["notify", "shell"],
    maxConcurrency: 2,
    leaseTtlMs: 60_000,
    version: "1.2.3",
  });
  assert.deepEqual(parsed, {
    code: "one-time-code",
    kind: "device",
    declared: ["notify", "shell"],
    maxConcurrency: 2,
    leaseTtlMs: 60_000,
    version: "1.2.3",
  });
  assert.throws(() => parseEnrollRequest({}), /code/);
  assert.throws(() => parseEnrollRequest({ code: "x", agentId: "evil" }), /unexpected field/);
  assert.throws(() => parseEnrollRequest({ code: "x", allow: ["shell"] }), /unexpected field/);
  assert.throws(() => parseEnrollRequest({ code: "x", declared: ["a", 2] }), /declared\[1\]/);
  assert.throws(() => parseEnrollRequest({ code: "x", declared: ["a".repeat(129)] }), /at most 128/);
  assert.throws(() => parseEnrollRequest({ code: "x", declared: Array(65).fill("a") }), /at most 64/);
  assert.throws(() => parseEnrollRequest({ code: "x", maxConcurrency: 0 }), /positive integer/);
  assert.throws(() => parseEnrollRequest({ code: "x", leaseTtlMs: 1e12 }), /positive integer/);
  assert.throws(() => parseEnrollRequest({ code: "x", kind: "tablet" }), /expected dsh or device/);
});
