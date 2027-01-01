import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

import { INTENT_LIMITS, SqlitePermissionStore } from "../permission/store.ts";
import type {
  AnswerDecision,
  AnswerInput,
  AuthorizeInput,
  AuthorizeResult,
  Grant,
  GrantIntent,
  GrantKind,
  WaitResult,
} from "../permission/store.ts";

const T0 = 1_000_000;
const REQUEST_TTL_MS = 60_000;
const SINGLE_TTL_MS = 120_000;
const HUMAN = { actor: "owner@example", approvalId: "approval-human-1" } as const;
const INTENT: GrantIntent = {
  what: "在 example-pc 上跑 shell",
  why: "跑数据库迁移并读回结果",
  how: ["npm run migrate"],
  risk: "会改 schema 文件，可用 git 回滚",
  fallback: "只列出将执行的命令",
};
const DEFAULT_SCOPE = { cwd: "/srv/acme-api", host: "example-pc" };

function memoryStore() {
  let now = T0;
  const store = new SqlitePermissionStore(":memory:", {
    now: () => now,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

interface AuthorizeOverrides {
  readonly taskId?: string;
  readonly leaseId?: string;
  readonly clientRequestId?: string;
  readonly callId?: string;
  readonly sessionId?: string;
  readonly deviceId?: string;
  readonly capability?: string;
  readonly workspaceId?: string;
  readonly domainId?: string;
  /** `null` omits scope; omitting the property uses DEFAULT_SCOPE. */
  readonly scope?: Record<string, unknown> | null;
  readonly intent?: GrantIntent;
  readonly requested?: GrantKind;
  readonly stopWhen?: string;
  readonly expiresAt?: number;
}

function subject(overrides: AuthorizeOverrides = {}): AuthorizeInput {
  return {
    taskId: overrides.taskId ?? "task-1",
    leaseId: overrides.leaseId ?? "lease-1",
    clientRequestId: overrides.clientRequestId ?? "client-1",
    callId: overrides.callId ?? "call-1",
    sessionId: overrides.sessionId ?? "session-1",
    deviceId: overrides.deviceId ?? "example-pc",
    capability: overrides.capability ?? "dsh.tool.bash",
    ...(overrides.scope === null ? {} : { scope: overrides.scope ?? DEFAULT_SCOPE }),
    intent: overrides.intent ?? INTENT,
    requested: overrides.requested ?? "permanent",
    ...(overrides.workspaceId === undefined ? {} : { workspaceId: overrides.workspaceId }),
    ...(overrides.domainId === undefined ? {} : { domainId: overrides.domainId }),
    ...(overrides.stopWhen === undefined ? {} : { stopWhen: overrides.stopWhen }),
    ...(overrides.expiresAt === undefined ? {} : { expiresAt: overrides.expiresAt }),
  };
}

function authorize(store: SqlitePermissionStore, overrides: AuthorizeOverrides = {}): AuthorizeResult {
  return store.authorize(subject(overrides));
}

interface AnswerOverrides {
  readonly decision?: AnswerDecision;
  readonly kind?: GrantKind;
  readonly stopWhen?: string;
  readonly actor?: string;
  readonly approvalId?: string;
}

function answer(
  store: SqlitePermissionStore,
  requestId: string,
  overrides: AnswerOverrides = {},
): Grant | undefined {
  const decision = overrides.decision ?? "grant";
  const kind = overrides.kind ?? (decision === "grant" ? "permanent" : undefined);
  const input: AnswerInput = {
    requestId,
    decision,
    actor: overrides.actor ?? HUMAN.actor,
    approvalId: overrides.approvalId ?? HUMAN.approvalId,
    ...(decision === "deny" || kind === undefined ? {} : { kind }),
    ...(overrides.stopWhen === undefined ? {} : { stopWhen: overrides.stopWhen }),
  };
  return store.answer(input);
}

function wait(
  store: SqlitePermissionStore,
  requestId: string,
  taskId = "task-1",
  leaseId = "lease-1",
): WaitResult {
  return store.wait({ requestId, taskId, leaseId });
}

interface WorkerSpec {
  readonly op: "authorize" | "answer" | "wait";
  readonly args: unknown;
}

interface WorkerOutcome {
  readonly type: "result";
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

/** Run store operations on separate connections in separate threads, released by one barrier. */
async function runWorkers(
  specs: readonly WorkerSpec[],
  dbPath: string,
  now = T0,
): Promise<WorkerOutcome[]> {
  const barrier = new SharedArrayBuffer(4);
  const gate = new Int32Array(barrier);
  const jobs = specs.map((spec) => {
    const worker = new Worker(new URL("./permission-store.worker.mjs", import.meta.url), {
      workerData: { dbPath, now, op: spec.op, args: spec.args, barrier },
    });
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let resolveResult: (outcome: WorkerOutcome) => void = () => {};
    const result = new Promise<WorkerOutcome>((resolve) => {
      resolveResult = resolve;
    });
    worker.on("message", (message: unknown) => {
      const msg = message as { type?: string; ok?: boolean; result?: unknown; error?: string };
      if (msg.type === "ready") {
        resolveReady();
        return;
      }
      if (msg.type === "result") {
        resolveResult({
          type: "result",
          ok: msg.ok === true,
          ...(msg.result === undefined ? {} : { result: msg.result }),
          ...(msg.error === undefined ? {} : { error: msg.error }),
        });
      }
    });
    worker.on("error", (error) => {
      resolveReady();
      resolveResult({ type: "result", ok: false, error: String(error) });
    });
    worker.on("exit", (code) => {
      if (code !== 0) {
        resolveReady();
        resolveResult({ type: "result", ok: false, error: `worker exited ${code}` });
      }
    });
    return { worker, ready, result };
  });
  await Promise.all(jobs.map((job) => job.ready));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  const outcomes = await Promise.all(jobs.map((job) => job.result));
  await Promise.all(jobs.map((job) => job.worker.terminate()));
  return outcomes;
}

test("authorize records a task-scoped pending request and is idempotent per lease/clientRequestId", () => {
  const { store } = memoryStore();
  try {
    const first = authorize(store);
    assert.equal(first.status, "pending");
    assert.ok(first.requestId);
    const request = store.getRequest(first.requestId!)!;
    assert.equal(request.status, "pending");
    assert.equal(request.sessionId, "session-1");
    assert.equal(request.deviceId, "example-pc");
    assert.equal(request.capability, "dsh.tool.bash");
    assert.deepEqual(request.scope, DEFAULT_SCOPE);
    assert.equal(request.intent.what, INTENT.what);
    assert.equal(request.intent.fallback, INTENT.fallback);
    assert.equal(request.requested, "permanent");
    assert.equal(request.taskId, "task-1");
    assert.equal(request.leaseId, "lease-1");
    assert.equal(request.clientRequestId, "client-1");
    assert.equal(request.callId, "call-1");
    assert.equal(request.expiresAt, T0 + REQUEST_TTL_MS);
    assert.equal(request.decision, null);
    assert.equal(request.answeredBy, null);
    assert.equal(request.approvalId, null);
    assert.equal(store.pending("session-1").length, 1);

    // The same device retry gets the same pending, with no second prompt.
    const again = authorize(store);
    assert.equal(again.status, "pending");
    assert.equal(again.requestId, first.requestId);
    assert.equal(store.pending().length, 1);

    // A new lease or a new client request id is a new request, not a reuse.
    const otherLease = authorize(store, { leaseId: "lease-2" });
    assert.equal(otherLease.status, "pending");
    assert.notEqual(otherLease.requestId, first.requestId);
    const otherClient = authorize(store, { clientRequestId: "client-2" });
    assert.equal(otherClient.status, "pending");
    assert.notEqual(otherClient.requestId, first.requestId);
    assert.equal(store.pending().length, 3);

    // The request deadline can only shorten the store TTL.
    const capped = authorize(store, { clientRequestId: "capped", expiresAt: T0 + 1_000 });
    assert.equal(capped.expiresAt, T0 + 1_000);

    // A paragraph request needs a stopWhen suggestion; an intent still needs what and why.
    assert.throws(() => authorize(store, { requested: "paragraph", clientRequestId: "p" }), /stopWhen/);
    assert.throws(
      () => authorize(store, { clientRequestId: "bad-intent", intent: { what: "shell", why: "" } }),
      /intent/,
    );
  } finally {
    store.close();
  }
});

test("permanent grants are isolated by origin session, device, capability and canonical scope", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store);
    const grant = answer(store, request.requestId!, { kind: "permanent" })!;
    assert.equal(grant.kind, "permanent");
    assert.equal(grant.grantedBy, HUMAN.actor);
    assert.equal(grant.approvalId, HUMAN.approvalId);
    assert.equal(grant.expiresAt, null);
    assert.equal(grant.requestId, request.requestId);

    // If the original authorize response was lost and the device retries with the same key, the
    // matching permanent grant allows it and the answered request is recorded as delivered.
    const retried = authorize(store);
    assert.equal(retried.status, "granted");
    assert.equal(retried.grantId, grant.grantId);
    assert.equal(store.getRequest(request.requestId!)!.status, "delivered");

    // Same key, same scope (including a differently ordered copy of the JSON) -> granted.
    const reordered = authorize(store, {
      clientRequestId: "client-2",
      scope: { host: "example-pc", cwd: "/srv/acme-api" },
    });
    assert.equal(reordered.status, "granted");
    assert.equal(reordered.grantId, grant.grantId);
    assert.equal(reordered.kind, "permanent");

    // Every part of the key except scope mismatch.
    for (const [index, override] of [
      { sessionId: "session-2" },
      { deviceId: "desktop" },
      { capability: "net.fetch" },
      { scope: { cwd: "/srv/other", host: "example-pc" } },
      { scope: { cwd: "/srv/acme-api" } },
    ].entries()) {
      const result = authorize(store, { ...override, clientRequestId: `isolated-${index}` });
      assert.equal(result.status, "pending", `override ${JSON.stringify(override)} must not be granted`);
    }

    // Once the origin conversation is closed the permanent grant stops matching.
    store.closeSession("session-1");
    assert.equal(authorize(store, { clientRequestId: "after-close" }).status, "pending");
  } finally {
    store.close();
  }
});

test("absent scope and empty object scope are different keys", () => {
  const noScope = memoryStore();
  try {
    const request = authorize(noScope.store, { scope: null });
    answer(noScope.store, request.requestId!, { kind: "permanent" });
    assert.equal(authorize(noScope.store, { scope: null, clientRequestId: "same" }).status, "granted");
    assert.equal(authorize(noScope.store, { scope: {}, clientRequestId: "empty" }).status, "pending");
  } finally {
    noScope.store.close();
  }

  const emptyScope = memoryStore();
  try {
    const request = authorize(emptyScope.store, { scope: {} });
    answer(emptyScope.store, request.requestId!, { kind: "permanent" });
    assert.equal(authorize(emptyScope.store, { scope: {}, clientRequestId: "same" }).status, "granted");
    assert.equal(authorize(emptyScope.store, { scope: null, clientRequestId: "absent" }).status, "pending");
  } finally {
    emptyScope.store.close();
  }
});

test("intent fields are strictly typed and bounded without coercion", () => {
  const { store } = memoryStore();
  try {
    const attempt = (intent: unknown) =>
      store.authorize({
        ...subject({ clientRequestId: "bad-intent" }),
        intent: intent as unknown as GrantIntent,
      });
    const badIntents: unknown[] = [
      null,
      [],
      "text",
      { what: {}, why: "y" },
      { what: ["x"], why: "y" },
      { what: "x", why: 42 },
      { what: "x", why: "y", how: "x" },
      { what: "x", why: "y", how: ["ok", 7] },
      { what: "x", why: "y", how: [, "sparse"] },
      { what: "x", why: "y", risk: 1 },
      { what: "x", why: "y", fallback: [] },
      { what: "", why: "y" },
      { what: "   ", why: "y" },
      { what: "x", why: " " },
      { what: "x", why: "y", risk: " " },
      { what: "x", why: "y", fallback: " " },
      { what: "x", why: "y", how: [" "] },
      { what: "x".repeat(INTENT_LIMITS.text + 1), why: "y" },
      { what: "x", why: "y".repeat(INTENT_LIMITS.text + 1) },
      { what: "x", why: "y", risk: "r".repeat(INTENT_LIMITS.text + 1) },
      { what: "x", why: "y", fallback: "f".repeat(INTENT_LIMITS.text + 1) },
      {
        what: "x",
        why: "y",
        how: Array.from({ length: INTENT_LIMITS.howItems + 1 }, () => "step"),
      },
      { what: "x", why: "y", how: ["s".repeat(INTENT_LIMITS.howItem + 1)] },
    ];
    for (const [index, intent] of badIntents.entries()) {
      assert.throws(() => attempt(intent), /intent/, `malformed intent case ${index}`);
    }
    assert.equal(store.pending("session-1").length, 0, "rejected intents must not create requests");

    const ok = store.authorize({
      ...subject({ clientRequestId: "good-intent" }),
      intent: {
        what: "ask",
        why: "because",
        how: ["one", "two"],
        risk: "risk",
        fallback: "fallback",
        extra: { ignored: true },
      } as unknown as GrantIntent,
    });
    const stored = store.getRequest(ok.requestId!)!;
    assert.deepEqual(stored.intent, {
      what: "ask",
      why: "because",
      how: ["one", "two"],
      risk: "risk",
      fallback: "fallback",
    });
    assert.equal(Object.hasOwn(stored.intent, "extra"), false);

    const emptyHow = store.authorize({
      ...subject({ clientRequestId: "empty-how-intent" }),
      intent: { what: "ask", why: "because", how: [] } as unknown as GrantIntent,
    });
    assert.deepEqual(store.getRequest(emptyHow.requestId!)!.intent, {
      what: "ask",
      why: "because",
      how: [],
    });
  } finally {
    store.close();
  }
});

test("scope canonicalization preserves own __proto__ keys and different scopes never collide", () => {
  const { store } = memoryStore();
  try {
    const baseScope = JSON.parse('{"cwd":"/srv"}') as Record<string, unknown>;
    const baseRequest = authorize(store, { clientRequestId: "proto-base", scope: baseScope });
    const baseGrant = answer(store, baseRequest.requestId!, { kind: "permanent" })!;

    // A JSON body can carry an own "__proto__" key. It is a different scope, not a free ride on
    // the base grant, and it must not pollute any object prototype.
    const craftedScope = JSON.parse('{"cwd":"/srv","__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    const craftedRequest = authorize(store, {
      clientRequestId: "proto-crafted",
      scope: craftedScope,
    });
    assert.equal(craftedRequest.status, "pending");
    const storedCrafted = store.getRequest(craftedRequest.requestId!)!;
    assert.equal(Object.hasOwn(storedCrafted.scope!, "__proto__"), true);
    assert.equal(Object.getPrototypeOf(storedCrafted.scope), Object.prototype);
    assert.deepEqual((storedCrafted.scope as Record<string, unknown>)["__proto__"], {
      polluted: true,
    });
    assert.equal(({} as { polluted?: unknown }).polluted, undefined);

    const craftedGrant = answer(store, craftedRequest.requestId!, { kind: "permanent" })!;
    assert.notEqual(craftedGrant.grantId, baseGrant.grantId);
    const craftedReordered = JSON.parse('{"__proto__":{"polluted":true},"cwd":"/srv"}') as Record<
      string,
      unknown
    >;
    const matchedCrafted = authorize(store, {
      clientRequestId: "proto-match-crafted",
      scope: craftedReordered,
    });
    assert.equal(matchedCrafted.status, "granted");
    assert.equal(matchedCrafted.grantId, craftedGrant.grantId);

    const matchedBase = authorize(store, {
      clientRequestId: "proto-match-base",
      scope: JSON.parse('{"cwd":"/srv"}'),
    });
    assert.equal(matchedBase.grantId, baseGrant.grantId);

    const otherProto = JSON.parse('{"cwd":"/srv","__proto__":{"polluted":false}}') as Record<
      string,
      unknown
    >;
    assert.equal(
      authorize(store, { clientRequestId: "proto-other", scope: otherProto }).status,
      "pending",
    );

    const storedGrant = store.getGrant(craftedGrant.grantId)!;
    assert.equal(Object.hasOwn(storedGrant.scope!, "__proto__"), true);
    assert.deepEqual((storedGrant.scope as Record<string, unknown>)["__proto__"], {
      polluted: true,
    });
    assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  } finally {
    store.close();
  }
});

test("scope rejects non-finite numbers and never conflates them with null", () => {
  const { store } = memoryStore();
  try {
    const nullRequest = authorize(store, {
      clientRequestId: "null-number",
      scope: { threshold: null },
    });
    answer(store, nullRequest.requestId!, { kind: "permanent" });
    assert.equal(
      authorize(store, { clientRequestId: "null-number-again", scope: { threshold: null } }).status,
      "granted",
    );

    for (const [index, threshold] of [
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
      Number.parseFloat("1e400"),
    ].entries()) {
      assert.throws(
        () =>
          authorize(store, {
            clientRequestId: `bad-number-${index}`,
            scope: { threshold },
          }),
        /scope/,
      );
    }
    assert.equal(store.pending("session-1").length, 0, "rejected scopes must not create requests");

    assert.equal(
      authorize(store, { clientRequestId: "zero-number", scope: { threshold: 0 } }).status,
      "pending",
    );
    assert.equal(
      authorize(store, { clientRequestId: "one-number", scope: { threshold: 1 } }).status,
      "pending",
    );

    // -0 and 0 are distinct canonical keys (JSON.stringify alone would conflate them).
    const negativeZero = authorize(store, {
      clientRequestId: "negative-zero",
      scope: { threshold: -0 },
    });
    const negativeGrant = answer(store, negativeZero.requestId!, { kind: "permanent" })!;
    assert.equal(
      authorize(store, { clientRequestId: "positive-zero", scope: { threshold: 0 } }).status,
      "pending",
    );
    assert.equal(
      authorize(store, { clientRequestId: "negative-zero-match", scope: { threshold: -0 } }).status,
      "granted",
    );
    assert.equal(
      Object.is((store.getGrant(negativeGrant.grantId)!.scope as Record<string, unknown>).threshold, -0),
      true,
    );
  } finally {
    store.close();
  }
});

test("scope canonicalizes nested containers and rejects non-JSON-safe values", () => {
  const { store } = memoryStore();
  try {
    const scope = { a: { y: 2, x: 1 }, arr: [{ b: 2, a: 1 }, null, true, "s", -12.5] };
    const request = authorize(store, { clientRequestId: "nested-1", scope });
    const grant = answer(store, request.requestId!, { kind: "permanent" })!;
    assert.equal(
      authorize(store, {
        clientRequestId: "nested-2",
        scope: {
          arr: [{ a: 1, b: 2 }, null, true, "s", -12.5],
          a: { x: 1, y: 2 },
        },
      }).status,
      "granted",
    );
    assert.equal(
      authorize(store, {
        clientRequestId: "nested-3",
        scope: {
          a: { x: 1, y: 2 },
          arr: [null, { a: 1, b: 2 }, true, "s", -12.5],
        },
      }).status,
      "pending",
    );
    assert.deepEqual(store.getGrant(grant.grantId)!.scope, {
      a: { x: 1, y: 2 },
      arr: [{ a: 1, b: 2 }, null, true, "s", -12.5],
    });

    const invalidScopes: unknown[] = [
      { a: undefined },
      { a: () => 1 },
      { a: Symbol("value") },
      { [Symbol("key")]: 1 },
      { a: 1n },
      { a: Number.NaN },
      { a: Number.POSITIVE_INFINITY },
      { a: Number.NEGATIVE_INFINITY },
      { a: new Date(0) },
      { a: [1, , 3] },
    ];
    for (const [index, invalid] of invalidScopes.entries()) {
      assert.throws(
        () =>
          authorize(store, {
            clientRequestId: `invalid-scope-${index}`,
            scope: invalid as Record<string, unknown>,
          }),
        /scope/,
        `invalid scope case ${index}`,
      );
    }

    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    assert.throws(
      () => authorize(store, { clientRequestId: "cyclic-scope", scope: cycle }),
      /scope/,
    );
    assert.throws(
      () =>
        store.authorize({
          ...subject({ clientRequestId: "array-root-scope" }),
          scope: [] as unknown as Record<string, unknown>,
        }),
      /scope/,
    );
  } finally {
    store.close();
  }
});

test("a human answer must carry an actor and approvalId; deny is audited; replays are idempotent", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store);
    assert.throws(
      () =>
        store.answer({
          requestId: request.requestId!,
          decision: "grant",
          kind: "permanent",
          actor: "   ",
          approvalId: "approval-1",
        }),
      /actor/,
    );
    assert.throws(
      () =>
        store.answer({
          requestId: request.requestId!,
          decision: "grant",
          kind: "permanent",
          actor: HUMAN.actor,
          approvalId: "  ",
        }),
      /approvalId/,
    );
    // A rejected answer leaves the request pending.
    assert.equal(store.getRequest(request.requestId!)!.status, "pending");

    assert.equal(
      answer(store, request.requestId!, { decision: "deny" }),
      undefined,
      "deny creates no grant",
    );
    const denied = store.getRequest(request.requestId!)!;
    assert.equal(denied.status, "answered");
    assert.equal(denied.decision, "deny");
    assert.equal(denied.answeredBy, HUMAN.actor);
    assert.equal(denied.approvalId, HUMAN.approvalId);
    assert.equal(denied.answeredAt, T0);
    assert.equal(store.pending("session-1").length, 0);
    assert.equal(store.grants("session-1", { includeInactive: true }).length, 0);

    // Same decision is idempotent; a different decision is a conflict.
    assert.equal(answer(store, request.requestId!, { decision: "deny" }), undefined);
    assert.throws(() => answer(store, request.requestId! ), /different/);

    const delivered = wait(store, request.requestId!);
    assert.equal(delivered.status, "denied");
    assert.equal(store.getRequest(request.requestId!)!.status, "delivered");
    assert.ok(store.getRequest(request.requestId!)!.deliveredAt !== null);
  } finally {
    store.close();
  }
});

test("task grants match only the task that requested and received them", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, {
      taskId: "task-1",
      leaseId: "lease-1",
      clientRequestId: "task-grant",
      capability: "cap.task",
      requested: "task",
    });
    assert.equal(request.status, "pending");
    const grant = answer(store, request.requestId!, { kind: "task" });
    assert.equal(grant?.kind, "task");
    assert.equal(grant?.stopWhen, undefined);
    assert.equal(grant?.expiresAt, null);

    const sameTask = authorize(store, {
      taskId: "task-1",
      leaseId: "lease-1",
      clientRequestId: "task-next",
      capability: "cap.task",
    });
    assert.equal(sameTask.status, "granted");
    assert.equal(sameTask.kind, "task");
    assert.equal(sameTask.grantId, grant!.grantId);

    const otherTask = authorize(store, {
      taskId: "task-2",
      leaseId: "lease-2",
      clientRequestId: "task-other",
      capability: "cap.task",
    });
    assert.equal(otherTask.status, "pending");
    assert.notEqual(otherTask.requestId, request.requestId);
  } finally {
    store.close();
  }
});

test("the answer may be narrower or wider; paragraph requires a human-confirmed stopWhen and replays agree", () => {
  const { store } = memoryStore();
  try {
    // Asked for permanent, granted single: narrower.
    const narrowRequest = authorize(store, { clientRequestId: "narrow", capability: "cap.narrow" });
    const single = answer(store, narrowRequest.requestId!, { kind: "single" })!;
    assert.equal(single.kind, "single");
    assert.equal(single.expiresAt, T0 + SINGLE_TTL_MS);

    // Asked for permanent, granted paragraph: wider (allowed), but stopWhen must be supplied by the person.
    const wideRequest = authorize(store, { clientRequestId: "wide", capability: "cap.wide" });
    assert.throws(
      () => answer(store, wideRequest.requestId!, { kind: "paragraph" }),
      /stopWhen/,
    );
    assert.equal(store.getRequest(wideRequest.requestId!)!.status, "pending", "failed answer rolled back");
    const paragraph = answer(store, wideRequest.requestId!, {
      kind: "paragraph",
      stopWhen: "人确认的结束条件",
    })!;
    assert.equal(paragraph.stopWhen, "人确认的结束条件");
    // Replaying the same paragraph answer returns the same grant...
    const replay = answer(store, wideRequest.requestId!, {
      kind: "paragraph",
      stopWhen: "人确认的结束条件",
    })!;
    assert.equal(replay.grantId, paragraph.grantId);
    // ...but a different stopWhen is a conflicting answer.
    assert.throws(
      () =>
        answer(store, wideRequest.requestId!, { kind: "paragraph", stopWhen: "另一个条件" }),
      /different/,
    );

    // A suggested stopWhen on the request does not substitute for the human confirmation.
    const suggestedRequest = authorize(store, {
      clientRequestId: "suggested",
      capability: "cap.suggested",
      requested: "paragraph",
      stopWhen: "设备建议的条件",
    });
    assert.throws(
      () => answer(store, suggestedRequest.requestId!, { kind: "paragraph" }),
      /stopWhen/,
    );
    const confirmed = answer(store, suggestedRequest.requestId!, {
      kind: "paragraph",
      stopWhen: "人改写的条件",
    })!;
    assert.equal(confirmed.stopWhen, "人改写的条件");

    // Replaying a grant answer with a different kind conflicts.
    const replayRequest = authorize(store, {
      clientRequestId: "replay-kind",
      capability: "cap.replay",
    });
    const granted = answer(store, replayRequest.requestId!, { kind: "permanent" })!;
    const repeated = answer(store, replayRequest.requestId!, { kind: "permanent" })!;
    assert.equal(repeated.grantId, granted.grantId);
    assert.throws(
      () => answer(store, replayRequest.requestId!, { kind: "single" }),
      /different/,
    );
  } finally {
    store.close();
  }
});

test("single is handed out only by wait, is consumed atomically, and a replay sees consumed", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, { requested: "single" });
    const grant = answer(store, request.requestId!, { kind: "single" })!;

    // An unclaimed single must not let a fresh authorize through.
    const otherAction = authorize(store, { clientRequestId: "next-action" });
    assert.equal(otherAction.status, "pending");

    const first = wait(store, request.requestId!);
    assert.equal(first.status, "granted");
    assert.equal(first.kind, "single");
    assert.equal(first.grantId, grant.grantId);
    assert.equal(store.getRequest(request.requestId!)!.status, "delivered");
    assert.equal(store.getRequest(request.requestId!)!.deliveredAt, T0);
    assert.equal(store.getGrant(grant.grantId)!.usedAt, T0);

    // A lost response, retried, can only see consumed.
    const retry = wait(store, request.requestId!);
    assert.equal(retry.status, "consumed");
    assert.equal(retry.kind, "single");
    assert.equal(store.getGrant(grant.grantId)!.usedAt, T0);

    // authorize with the original idempotency key also reports consumed, never granted again.
    const replayAuthorize = authorize(store, { requested: "single" });
    assert.equal(replayAuthorize.status, "consumed");
    assert.equal(replayAuthorize.grantId, grant.grantId);

    // A new action needs a new human decision.
    const newRequest = authorize(store, {
      requested: "single",
      clientRequestId: "next-action-2",
    });
    assert.equal(newRequest.status, "pending");
    assert.notEqual(newRequest.requestId, request.requestId);

    // A stale lease cannot retrieve the request.
    assert.throws(
      () => store.wait({ requestId: request.requestId!, taskId: "task-1", leaseId: "lease-old" }),
      /task\/lease/,
    );
  } finally {
    store.close();
  }
});

test("an unclaimed single expires on its TTL and on the next user message", () => {
  const ttl = memoryStore();
  try {
    const request = authorize(ttl.store, { requested: "single" });
    const grant = answer(ttl.store, request.requestId!, { kind: "single" })!;
    ttl.advance(SINGLE_TTL_MS);
    assert.equal(wait(ttl.store, request.requestId!).status, "expired");
    assert.equal(ttl.store.getRequest(request.requestId!)!.status, "expired");
    assert.equal(ttl.store.getGrant(grant.grantId)!.usedAt, null);
    // A fresh action is not granted by the expired single.
    assert.equal(authorize(ttl.store, { clientRequestId: "after-ttl" }).status, "pending");
  } finally {
    ttl.store.close();
  }

  const message = memoryStore();
  try {
    const request = authorize(message.store, { requested: "single" });
    const grant = answer(message.store, request.requestId!, { kind: "single" })!;
    assert.equal(message.store.onUserMessage("session-1"), 1);
    assert.equal(message.store.getRequest(request.requestId!)!.status, "expired");
    assert.equal(wait(message.store, request.requestId!).status, "expired");
    assert.equal(message.store.getGrant(grant.grantId)!.revokeReason, "next user message");
    assert.equal(message.store.getGrant(grant.grantId)!.usedAt, null);
    // Another session's message does not touch this request (already expired) or a fresh one.
    const other = authorize(message.store, { clientRequestId: "other-single", requested: "single" });
    answer(message.store, other.requestId!, { kind: "single" });
    assert.equal(message.store.onUserMessage("session-2"), 0);
    assert.equal(message.store.getRequest(other.requestId!)!.status, "answered");
    assert.equal(wait(message.store, other.requestId!).status, "granted");
    assert.equal(message.store.onUserMessage("session-1"), 0, "a consumed single is not ended again");
  } finally {
    message.store.close();
  }
});

test("paragraph obligations appear in context, end is device-scoped, and end removes them", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, {
      requested: "paragraph",
      stopWhen: "设备建议的停止条件",
      clientRequestId: "para-1",
    });
    const grant = answer(store, request.requestId!, {
      kind: "paragraph",
      stopWhen: "迁移完成",
    })!;
    // authorize on the same subject reuses the standing paragraph grant.
    const allowed = authorize(store, { clientRequestId: "para-2" });
    assert.equal(allowed.status, "granted");
    assert.equal(allowed.kind, "paragraph");
    assert.equal(allowed.stopWhen, "迁移完成");
    assert.equal(allowed.grantId, grant.grantId);

    // A permanent grant is not an obligation (different capability, so it does not mask the
    // paragraph check below).
    const permanentRequest = authorize(store, {
      clientRequestId: "para-perm",
      capability: "dsh.fs.write",
    });
    answer(store, permanentRequest.requestId!, { kind: "permanent" });

    const context = store.context({ sessionId: "session-1", deviceId: "example-pc" });
    assert.equal(context.length, 1);
    assert.equal(context[0]!.grantId, grant.grantId);
    assert.equal(context[0]!.capability, "dsh.tool.bash");
    assert.equal(context[0]!.stopWhen, "迁移完成");
    assert.deepEqual(context[0]!.scope, DEFAULT_SCOPE);
    assert.equal(context[0]!.intent.what, INTENT.what);
    assert.equal(context[0]!.intent.why, INTENT.why);
    assert.equal(store.context({ sessionId: "session-1", deviceId: "desktop" }).length, 0);
    assert.equal(store.context({ sessionId: "session-2", deviceId: "example-pc" }).length, 0);

    // The device may only end a paragraph of its own session/device.
    assert.throws(
      () => store.end({ grantId: grant.grantId, sessionId: "session-1", deviceId: "desktop" }),
      /session\/device/,
    );
    assert.throws(
      () => store.end({ grantId: grant.grantId, sessionId: "session-2", deviceId: "example-pc" }),
      /session\/device/,
    );
    const permanent = store.grants("session-1").find((item) => item.kind === "permanent")!;
    assert.throws(
      () => store.end({ grantId: permanent.grantId, sessionId: "session-1", deviceId: "example-pc" }),
      /paragraph/,
    );

    const ended = store.end({
      grantId: grant.grantId,
      sessionId: "session-1",
      deviceId: "example-pc",
      reason: "迁移完成",
    });
    assert.equal(ended.revokedAt, T0);
    assert.equal(ended.revokedBy, "device");
    assert.equal(ended.revokeReason, "device: 迁移完成");
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 0);
    assert.equal(authorize(store, { clientRequestId: "para-after-end" }).status, "pending");

    // A human revocation also removes the obligation and records the actor.
    const second = authorize(store, {
      requested: "paragraph",
      stopWhen: "建议",
      clientRequestId: "para-3",
    });
    const secondGrant = answer(store, second.requestId!, {
      kind: "paragraph",
      stopWhen: "人确认",
    })!;
    const revoked = store.revoke({ grantId: secondGrant.grantId, actor: "owner", reason: "人工撤销" })!;
    assert.equal(revoked.revokedAt, T0);
    assert.equal(revoked.revokedBy, "owner");
    assert.equal(revoked.revokeReason, "人工撤销");
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 0);
  } finally {
    store.close();
  }
});

test("cancel stops pending and answered-but-undelivered requests, but not delivered ones", () => {
  const { store } = memoryStore();
  try {
    const pendingRequest = authorize(store, { clientRequestId: "cancel-pending" });
    const cancelled = store.cancel({
      requestId: pendingRequest.requestId!,
      taskId: "task-1",
      leaseId: "lease-1",
    });
    assert.equal(cancelled.status, "cancelled");
    assert.throws(() => answer(store, pendingRequest.requestId!), /cancelled/);
    assert.equal(wait(store, pendingRequest.requestId!).status, "cancelled");

    const answeredRequest = authorize(store, { clientRequestId: "cancel-answered" });
    const grant = answer(store, answeredRequest.requestId!, { kind: "permanent" })!;
    assert.equal(store.getRequest(answeredRequest.requestId!)!.status, "answered");
    const cancelledAnswered = store.cancel({
      requestId: answeredRequest.requestId!,
      taskId: "task-1",
      leaseId: "lease-1",
    });
    assert.equal(cancelledAnswered.status, "cancelled");
    const revoked = store.getGrant(grant.grantId)!;
    assert.equal(revoked.revokedAt, T0);
    assert.equal(revoked.revokedBy, "device");
    assert.equal(revoked.revokeReason, "request cancelled");
    assert.equal(authorize(store, { clientRequestId: "cancel-after" }).status, "pending");

    const deliveredRequest = authorize(store, { clientRequestId: "cancel-delivered", requested: "single" });
    const deliveredGrant = answer(store, deliveredRequest.requestId!, { kind: "single" })!;
    assert.equal(wait(store, deliveredRequest.requestId!).status, "granted");
    const afterDelivery = store.cancel({
      requestId: deliveredRequest.requestId!,
      taskId: "task-1",
      leaseId: "lease-1",
    });
    assert.equal(afterDelivery.status, "delivered");
    assert.equal(store.getGrant(deliveredGrant.grantId)!.revokedAt, null);

    assert.throws(
      () =>
        store.cancel({
          requestId: deliveredRequest.requestId!,
          taskId: "task-2",
          leaseId: "lease-1",
        }),
      /task\/lease/,
    );
    assert.throws(
      () =>
        store.cancel({
          requestId: "req_missing",
          taskId: "task-1",
          leaseId: "lease-1",
        }),
      /not found/,
    );
  } finally {
    store.close();
  }
});

test("pending requests expire lazily on TTL; wait, answer and idempotent authorize all see expired", () => {
  const { store, advance } = memoryStore();
  try {
    const request = authorize(store);
    assert.equal(store.pending("session-1").length, 1);
    advance(REQUEST_TTL_MS);
    // Any read that sweeps reflects the expiry, and pending() hides it.
    assert.equal(store.pending("session-1").length, 0);
    const expired = store.getRequest(request.requestId!)!;
    assert.equal(expired.status, "expired");
    assert.equal(expired.answeredAt, null);
    assert.equal(expired.decision, null);
    assert.equal(wait(store, request.requestId!).status, "expired");
    assert.throws(() => answer(store, request.requestId!), /expired/);
    const replay = authorize(store);
    assert.equal(replay.status, "expired");
    assert.equal(replay.requestId, request.requestId);

    // Explicit sweep also transitions due pending rows.
    const second = authorize(store, { clientRequestId: "expire-2" });
    assert.equal(second.status, "pending");
    advance(REQUEST_TTL_MS);
    assert.equal(store.expire(), 1);
    assert.equal(store.getRequest(second.requestId!)!.status, "expired");
    assert.equal(store.expire(), 0);
  } finally {
    store.close();
  }
});

test("a task deadline shorter than the TTL expires the request early", () => {
  const { store, advance } = memoryStore();
  try {
    const request = authorize(store, { clientRequestId: "deadline", expiresAt: T0 + 1_000 });
    assert.equal(request.status, "pending");
    assert.equal(request.expiresAt, T0 + 1_000);
    advance(1_000);
    assert.equal(wait(store, request.requestId!).status, "expired");
    assert.equal(store.getRequest(request.requestId!)!.status, "expired");
  } finally {
    store.close();
  }
});

test("closeSession revokes standing grants and cancels undelivered requests", () => {
  const { store } = memoryStore();
  try {
    const permanentRequest = authorize(store, { clientRequestId: "close-perm" });
    const permanentGrant = answer(store, permanentRequest.requestId!, { kind: "permanent" })!;
    const paragraphRequest = authorize(store, {
      clientRequestId: "close-para",
      capability: "cap.para",
      requested: "paragraph",
      stopWhen: "建议",
    });
    const paragraphGrant = answer(store, paragraphRequest.requestId!, {
      kind: "paragraph",
      stopWhen: "确认",
    })!;
    const pendingRequest = authorize(store, {
      clientRequestId: "close-pending",
      capability: "cap.pending",
    });
    const answeredRequest = authorize(store, {
      clientRequestId: "close-answered",
      capability: "cap.answered",
    });
    const answeredGrant = answer(store, answeredRequest.requestId!, { kind: "permanent" })!;

    // A different conversation's grant must survive.
    const otherRequest = authorize(store, { clientRequestId: "close-other", sessionId: "session-2" });
    const otherGrant = answer(store, otherRequest.requestId!, { kind: "permanent" })!;

    const result = store.closeSession("session-1");
    assert.equal(result.revokedGrants, 3);
    // All four requests were still undelivered at close time (pending or answered).
    assert.equal(result.cancelledRequests, 4);
    assert.equal(store.getRequest(pendingRequest.requestId!)!.status, "cancelled");
    assert.equal(store.getRequest(answeredRequest.requestId!)!.status, "cancelled");
    assert.equal(store.getRequest(permanentRequest.requestId!)!.status, "cancelled");
    assert.equal(store.getRequest(paragraphRequest.requestId!)!.status, "cancelled");
    for (const grant of [permanentGrant, paragraphGrant, answeredGrant]) {
      assert.equal(store.getGrant(grant.grantId)!.revokeReason, "session closed");
      assert.equal(store.getGrant(grant.grantId)!.revokedBy, "session");
    }
    assert.equal(store.grants("session-1").length, 0);
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 0);
    assert.equal(store.pending("session-1").length, 0);
    // New work in the closed conversation requires a new human answer.
    assert.equal(authorize(store, { clientRequestId: "close-after" }).status, "pending");
    // The other conversation is untouched.
    assert.equal(store.getGrant(otherGrant.grantId)!.revokedAt, null);
    assert.equal(authorize(store, { sessionId: "session-2", clientRequestId: "other-use" }).status, "granted");
  } finally {
    store.close();
  }
});

test("revokeDevice withdraws every unclaimed grant and undelivered request of one device across sessions", () => {
  const { store, advance } = memoryStore();
  try {
    // example-pc, session-1: active permanent, active paragraph, unclaimed single, consumed single.
    const permanentRequest = authorize(store, { clientRequestId: "device-permanent" });
    const permanentGrant = answer(store, permanentRequest.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, permanentRequest.requestId!).status, "granted");

    const paragraphRequest = authorize(store, {
      clientRequestId: "device-paragraph",
      capability: "cap.paragraph",
      requested: "paragraph",
      stopWhen: "建议停止",
    });
    const paragraphGrant = answer(store, paragraphRequest.requestId!, {
      kind: "paragraph",
      stopWhen: "确认停止",
    })!;
    assert.equal(wait(store, paragraphRequest.requestId!).status, "granted");
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 1);

    const singleRequest = authorize(store, {
      clientRequestId: "device-single",
      capability: "cap.single",
      requested: "single",
    });
    const singleGrant = answer(store, singleRequest.requestId!, { kind: "single" })!;

    const consumedRequest = authorize(store, {
      clientRequestId: "device-consumed",
      capability: "cap.consumed",
      requested: "single",
    });
    const consumedGrant = answer(store, consumedRequest.requestId!, { kind: "single" })!;
    assert.equal(wait(store, consumedRequest.requestId!).status, "granted");

    // example-pc, session-2: pending, answered-but-undelivered, and a request already expired.
    const pendingRequest = authorize(store, {
      sessionId: "session-2",
      clientRequestId: "device-pending",
      capability: "cap.pending",
    });
    const answeredRequest = authorize(store, {
      sessionId: "session-2",
      clientRequestId: "device-answered",
      capability: "cap.answered",
    });
    const answeredGrant = answer(store, answeredRequest.requestId!, { kind: "permanent" })!;
    const expiringRequest = authorize(store, {
      sessionId: "session-2",
      clientRequestId: "device-expiring",
      capability: "cap.expiring",
      expiresAt: T0 + 5,
    });

    // desktop has grants in both conversations and its own pending request; none may be touched.
    const otherRequest = authorize(store, { deviceId: "desktop", clientRequestId: "desktop-permanent" });
    const otherGrant = answer(store, otherRequest.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, otherRequest.requestId!).status, "granted");
    const otherPending = authorize(store, {
      deviceId: "desktop",
      clientRequestId: "desktop-pending",
      capability: "cap.desktop-pending",
    });
    const otherSessionRequest = authorize(store, {
      deviceId: "desktop",
      sessionId: "session-2",
      clientRequestId: "desktop-session-2",
    });
    const otherSessionGrant = answer(store, otherSessionRequest.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, otherSessionRequest.requestId!).status, "granted");

    advance(5);
    assert.equal(store.getRequest(expiringRequest.requestId!)!.status, "expired");
    const revokedAt = T0 + 10;
    const result = store.revokeDevice("example-pc", "lost device", revokedAt);
    assert.deepEqual(result, { revokedGrants: 4, cancelledRequests: 3 });

    // Every unused example-pc grant is revoked with audit fields; the consumed single keeps its use.
    for (const grant of [permanentGrant, paragraphGrant, singleGrant, answeredGrant]) {
      const row = store.getGrant(grant.grantId)!;
      assert.equal(row.revokedAt, revokedAt);
      assert.equal(row.revokedBy, "device-revocation");
      assert.equal(row.revokeReason, "lost device");
    }
    const consumed = store.getGrant(consumedGrant.grantId)!;
    assert.equal(consumed.revokedAt, null, "a consumed single is never rewritten into a live or revoked grant");
    assert.equal(consumed.usedAt, T0);
    assert.equal(store.getRequest(consumedRequest.requestId!)!.status, "delivered");

    // Undelivered example-pc requests are cancelled in place with history and cancellation audit.
    for (const request of [singleRequest, pendingRequest, answeredRequest]) {
      const row = store.getRequest(request.requestId!)!;
      assert.equal(row.status, "cancelled");
      assert.equal(row.cancelledAt, revokedAt);
      assert.equal(row.cancelledBy, "device-revocation");
      assert.equal(row.cancelReason, "lost device");
    }
    for (const request of [permanentRequest, paragraphRequest]) {
      assert.equal(store.getRequest(request.requestId!)!.status, "delivered");
    }
    const expired = store.getRequest(expiringRequest.requestId!)!;
    assert.equal(expired.status, "expired");
    assert.equal(expired.cancelledAt, null);
    assert.equal(expired.cancelReason, null);

    // No effective example-pc grant or pending request remains in either conversation.
    assert.equal(
      store.grants("session-1", { includeInactive: true }).filter((grant) => grant.deviceId === "example-pc")
        .every((grant) => grant.revokedAt !== null || grant.usedAt !== null),
      true,
    );
    assert.equal(
      store.grants("session-2", { includeInactive: true }).filter((grant) => grant.deviceId === "example-pc")
        .every((grant) => grant.revokedAt !== null || grant.usedAt !== null),
      true,
    );
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 0);
    assert.equal(store.context({ sessionId: "session-2", deviceId: "example-pc" }).length, 0);
    assert.equal(store.pending().some((request) => request.deviceId === "example-pc"), false);

    // desktop is untouched in both conversations; its standing grant still authorizes.
    assert.equal(store.getGrant(otherGrant.grantId)!.revokedAt, null);
    assert.equal(store.getGrant(otherSessionGrant.grantId)!.revokedAt, null);
    assert.equal(store.getRequest(otherPending.requestId!)!.status, "pending");
    assert.equal(authorize(store, { deviceId: "desktop", clientRequestId: "desktop-after" }).status, "granted");

    // Revocation is idempotent: a second call changes nothing and preserves the first audit.
    assert.deepEqual(store.revokeDevice("example-pc", "lost device", revokedAt + 100), {
      revokedGrants: 0,
      cancelledRequests: 0,
    });
    assert.equal(store.getGrant(permanentGrant.grantId)!.revokedAt, revokedAt);
    assert.equal(store.getGrant(permanentGrant.grantId)!.revokeReason, "lost device");

    // A revoked device needs a fresh human decision; its cancelled request cannot be reused.
    assert.equal(authorize(store, { clientRequestId: "example-pc-after" }).status, "pending");
    assert.equal(
      authorize(store, {
        sessionId: "session-2",
        clientRequestId: "device-pending",
        capability: "cap.pending",
      }).status,
      "cancelled",
    );

    assert.throws(() => store.revokeDevice("", "lost"), /agentId/);
    assert.throws(() => store.revokeDevice("example-pc", " "), /reason/);
    assert.throws(() => store.revokeDevice("example-pc", "lost", Number.NaN), /now/);
  } finally {
    store.close();
  }
});

test("grants() shows effective grants by default and inactive rows only in the audit view", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, { requested: "single" });
    const single = answer(store, request.requestId!, { kind: "single" })!;
    assert.equal(store.grants("session-1").length, 1);
    assert.equal(wait(store, request.requestId!).status, "granted");
    assert.equal(store.grants("session-1").length, 0, "consumed single is not effective");
    const audit = store.grants("session-1", { includeInactive: true });
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.grantId, single.grantId);
    assert.equal(audit[0]!.usedAt, T0);

    const secondRequest = authorize(store, { clientRequestId: "revoke-view" });
    const second = answer(store, secondRequest.requestId!, { kind: "permanent" })!;
    assert.equal(store.grants("session-1").length, 1);
    const revoked = store.revoke({ grantId: second.grantId, actor: "owner", reason: "不需要了" })!;
    assert.equal(revoked.revokedAt, T0);
    assert.equal(revoked.revokedBy, "owner");
    assert.equal(revoked.revokeReason, "不需要了");
    assert.equal(store.grants("session-1").length, 0);
    assert.equal(store.grants("session-1", { includeInactive: true }).length, 2);
    assert.equal(store.revoke({ grantId: "grant_missing", actor: "owner", reason: "x" }), undefined);
    assert.throws(
      () => store.revoke({ grantId: second.grantId, actor: "", reason: "x" }),
      /actor/,
    );
    assert.throws(
      () => store.revoke({ grantId: second.grantId, actor: "owner", reason: " " }),
      /reason/,
    );
  } finally {
    store.close();
  }
});

test("requests() lists pending and terminal history newest first with a bounded, read-only query", () => {
  const { store, advance } = memoryStore();
  try {
    const pendingOld = authorize(store, {
      clientRequestId: "history-pending-old",
      capability: "cap.history-pending-old",
    });
    advance(10);
    const expiredRequest = authorize(store, {
      clientRequestId: "history-expired",
      capability: "cap.history-expired",
      expiresAt: T0 + 15,
    });
    advance(10);
    const deniedRequest = authorize(store, {
      clientRequestId: "history-denied",
      capability: "cap.history-denied",
      requested: "paragraph",
      stopWhen: "设备建议的停止条件",
    });
    answer(store, deniedRequest.requestId!, { decision: "deny" });
    advance(10);
    const cancelledRequest = authorize(store, {
      clientRequestId: "history-cancelled",
      capability: "cap.history-cancelled",
    });
    store.cancel({ requestId: cancelledRequest.requestId!, taskId: "task-1", leaseId: "lease-1" });
    advance(10);
    const deliveredRequest = authorize(store, {
      clientRequestId: "history-delivered",
      capability: "cap.history-delivered",
    });
    const deliveredGrant = answer(store, deliveredRequest.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, deliveredRequest.requestId!).status, "granted");
    advance(10);
    const pendingNew = authorize(store, {
      clientRequestId: "history-pending-new",
      capability: "cap.history-pending-new",
    });
    advance(10);
    const otherSession = authorize(store, {
      clientRequestId: "history-other",
      sessionId: "session-2",
      capability: "cap.history-other",
    });

    const history = store.requests("session-1");
    assert.deepEqual(
      history.map((request) => request.clientRequestId),
      [
        "history-pending-new",
        "history-delivered",
        "history-cancelled",
        "history-denied",
        "history-expired",
        "history-pending-old",
      ],
      "newest first, including every lifecycle status",
    );
    assert.deepEqual(
      history.map((request) => request.status),
      ["pending", "delivered", "cancelled", "answered", "expired", "pending"],
    );
    const denied = history.find((request) => request.requestId === deniedRequest.requestId)!;
    assert.equal(denied.decision, "deny");
    assert.equal(denied.answeredBy, HUMAN.actor);
    assert.equal(denied.answeredAt, T0 + 20);
    assert.equal(denied.stopWhen, "设备建议的停止条件");
    assert.deepEqual(denied.scope, DEFAULT_SCOPE);
    assert.equal(denied.taskId, "task-1");
    assert.equal(denied.deviceId, "example-pc");
    assert.ok(denied.expiresAt !== null);
    const delivered = history.find((request) => request.requestId === deliveredRequest.requestId)!;
    assert.equal(delivered.status, "delivered");
    assert.equal(delivered.decision, "grant");
    assert.equal(typeof delivered.deliveredAt, "number");
    assert.equal(store.getGrant(deliveredGrant.grantId)!.revokedAt, null);

    assert.deepEqual(
      store.requests("session-1", { limit: 2 }).map((request) => request.requestId),
      [pendingNew.requestId, deliveredRequest.requestId],
    );
    assert.deepEqual(
      store.requests("session-1", { limit: 1 }).map((request) => request.requestId),
      [pendingNew.requestId],
    );
    assert.equal(store.requests("session-2")[0]!.requestId, otherSession.requestId);
    // The existing pending/grants read paths keep their exact older/newer and active-only semantics.
    assert.deepEqual(
      store.pending("session-1").map((request) => request.requestId),
      [pendingOld.requestId, pendingNew.requestId],
    );
    assert.equal(store.grants("session-1").length, 1);
    assert.equal(store.getRequest(expiredRequest.requestId!)!.status, "expired");
    for (const limit of [0, -1, 1.5, 501, Number.NaN]) {
      assert.throws(() => store.requests("session-1", { limit }), /limit/);
    }
    assert.throws(() => store.requests("  "), /sessionId/);
    assert.deepEqual(store.sessions(), ["session-1", "session-2"]);
  } finally {
    store.close();
  }
});

test("reading request history neither consumes nor delivers a single grant", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, {
      clientRequestId: "history-single",
      capability: "cap.history-single",
      requested: "single",
    });
    const grant = answer(store, request.requestId!, { kind: "single" })!;
    const history = store.requests("session-1");
    assert.equal(history.length, 1);
    assert.equal(history[0]!.status, "answered");
    assert.equal(store.getGrant(grant.grantId)!.usedAt, null, "history must not consume");

    assert.equal(wait(store, request.requestId!).status, "granted");
    assert.equal(store.getGrant(grant.grantId)!.usedAt, T0);
    assert.equal(store.requests("session-1")[0]!.status, "delivered");
    assert.equal(wait(store, request.requestId!).status, "consumed");
  } finally {
    store.close();
  }
});

test("permanent grant uses are recorded per authorize and retries do not double count", () => {
  const { store, advance } = memoryStore();
  try {
    const request = authorize(store);
    const grant = answer(store, request.requestId!, { kind: "permanent" })!;
    assert.equal(store.usage("session-1").length, 0, "the answer is a decision, not a use");
    assert.equal(wait(store, request.requestId!).status, "granted");

    let uses = store.usage("session-1");
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.grantId, grant.grantId);
    assert.equal(uses[0]!.requestId, request.requestId);
    assert.equal(uses[0]!.kind, "permanent");
    assert.equal(uses[0]!.source, "wait");
    assert.equal(uses[0]!.taskId, "task-1");
    assert.equal(uses[0]!.leaseId, "lease-1");
    assert.equal(uses[0]!.clientRequestId, "client-1");
    assert.equal(uses[0]!.callId, "call-1");
    assert.deepEqual(uses[0]!.scope, DEFAULT_SCOPE);
    assert.equal(uses[0]!.grantedBy, HUMAN.actor);
    assert.equal(uses[0]!.approvalId, HUMAN.approvalId);
    assert.equal(uses[0]!.usedAt, T0);

    advance(10);
    assert.equal(
      authorize(store, { clientRequestId: "client-2", callId: "call-2" }).status,
      "granted",
    );
    uses = store.usage("session-1");
    assert.equal(uses.length, 2);
    assert.equal(uses[0]!.requestId, null, "a direct standing-grant match has no request");
    assert.equal(uses[0]!.source, "authorize");
    assert.equal(uses[0]!.clientRequestId, "client-2");
    assert.equal(uses[0]!.callId, "call-2");
    assert.equal(uses[0]!.usedAt, T0 + 10);

    // Replaying the same authorize key is the same use, even when the response was lost.
    assert.equal(
      authorize(store, { clientRequestId: "client-2", callId: "call-2" }).status,
      "granted",
    );
    assert.equal(store.usage("session-1").length, 2);

    // A new key is a new use.
    assert.equal(authorize(store, { clientRequestId: "client-3" }).status, "granted");
    assert.equal(store.usage("session-1").length, 3);

    // Uses never consume a standing grant or write the lifecycle `used_at` column.
    assert.equal(store.getGrant(grant.grantId)!.usedAt, null);
    assert.equal(store.grants("session-1").length, 1);
  } finally {
    store.close();
  }
});

test("paragraph uses are recorded on authorize while context and end are not uses", () => {
  const { store, advance } = memoryStore();
  try {
    const request = authorize(store, { requested: "paragraph", stopWhen: "迁移完成" });
    const grant = answer(store, request.requestId!, { kind: "paragraph", stopWhen: "迁移完成" })!;
    assert.equal(wait(store, request.requestId!).status, "granted");
    assert.equal(store.usage("session-1").length, 1);

    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 1);
    assert.equal(store.context({ sessionId: "session-1", deviceId: "example-pc" }).length, 1);
    assert.equal(store.usage("session-1").length, 1, "context is an obligation read, not a use");

    advance(10);
    assert.equal(authorize(store, { clientRequestId: "client-2" }).status, "granted");
    const uses = store.usage("session-1");
    assert.equal(uses.length, 2);
    assert.equal(uses[0]!.kind, "paragraph");
    assert.equal(uses[0]!.stopWhen, "迁移完成");
    assert.equal(uses[0]!.requestId, null);

    store.end({
      grantId: grant.grantId,
      sessionId: "session-1",
      deviceId: "example-pc",
      reason: "迁移完成",
    });
    assert.equal(store.usage("session-1").length, 2, "end is lifecycle, not a use");
  } finally {
    store.close();
  }
});

test("single consumption records exactly one use and replays do not add", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, { requested: "single" });
    const grant = answer(store, request.requestId!, { kind: "single" })!;
    assert.equal(store.usage("session-1").length, 0, "creating the grant is not a use");

    assert.equal(wait(store, request.requestId!).status, "granted");
    assert.equal(wait(store, request.requestId!).status, "consumed");
    assert.equal(authorize(store, { requested: "single" }).status, "consumed");

    const uses = store.usage("session-1");
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.kind, "single");
    assert.equal(uses[0]!.source, "wait");
    assert.equal(uses[0]!.grantId, grant.grantId);
    assert.equal(uses[0]!.requestId, request.requestId);
    assert.equal(uses[0]!.usedAt, T0);
  } finally {
    store.close();
  }
});

test("deny, expiry, cancel, revoke and lifecycle operations do not record uses", () => {
  const { store, advance } = memoryStore();
  try {
    const denied = authorize(store, { clientRequestId: "deny-1" });
    answer(store, denied.requestId!, { decision: "deny" });
    assert.equal(wait(store, denied.requestId!).status, "denied");

    const expired = authorize(store, { clientRequestId: "expire-1" });
    advance(REQUEST_TTL_MS + 1);
    assert.equal(wait(store, expired.requestId!).status, "expired");

    const cancelled = authorize(store, { clientRequestId: "cancel-1" });
    store.cancel({ requestId: cancelled.requestId!, taskId: "task-1", leaseId: "lease-1" });
    assert.equal(wait(store, cancelled.requestId!).status, "cancelled");

    const answered = authorize(store, {
      clientRequestId: "answered-1",
      capability: "cap.answer-only",
    });
    answer(store, answered.requestId!, { kind: "permanent" });

    const revokedRequest = authorize(store, { clientRequestId: "revoke-1" });
    const revokedGrant = answer(store, revokedRequest.requestId!, { kind: "permanent" })!;
    store.revoke({ grantId: revokedGrant.grantId, actor: "owner", reason: "test" });

    const closed = authorize(store, {
      clientRequestId: "close-1",
      sessionId: "session-2",
      deviceId: "other-pc",
    });
    answer(store, closed.requestId!, { kind: "permanent" });
    store.closeSession("session-2");

    const deviceRequest = authorize(store, {
      clientRequestId: "device-1",
      sessionId: "session-3",
      deviceId: "device-2",
    });
    answer(store, deviceRequest.requestId!, { kind: "single" });
    store.revokeDevice("device-2", "revoked");

    store.onUserMessage("session-1");
    store.expire();
    assert.equal(store.usage("session-1").length, 0);
    assert.equal(store.usage("session-2").length, 0);
    assert.equal(store.usage("session-3").length, 0);

    // Read paths are side-effect free.
    store.requests("session-1");
    store.pending("session-1");
    store.grants("session-1", { includeInactive: true });
    store.usage("session-1");
    assert.equal(store.usage("session-1").length, 0);
  } finally {
    store.close();
  }
});

test("an authorize replay after delivery does not add a second use", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store);
    const grant = answer(store, request.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, request.requestId!).status, "granted");
    assert.equal(store.usage("session-1").length, 1);

    assert.equal(authorize(store).status, "granted");
    assert.equal(store.usage("session-1").length, 1);
    assert.equal(store.getGrant(grant.grantId)!.usedAt, null);
  } finally {
    store.close();
  }
});

test("usage() is newest-first, bounded, filterable and read-only", () => {
  const { store, advance } = memoryStore();
  try {
    const request = authorize(store);
    const grant = answer(store, request.requestId!, { kind: "permanent" })!;
    assert.equal(wait(store, request.requestId!).status, "granted");
    advance(5);
    assert.equal(authorize(store, { clientRequestId: "client-2" }).status, "granted");
    advance(5);
    assert.equal(
      authorize(store, { clientRequestId: "client-3", taskId: "task-2", leaseId: "lease-2" }).status,
      "granted",
    );

    const all = store.usage("session-1");
    assert.deepEqual(
      all.map((row) => row.clientRequestId),
      ["client-3", "client-2", "client-1"],
    );
    assert.equal(store.usage("session-1", { limit: 1 }).length, 1);
    assert.equal(store.usage("session-1", { limit: 1 })[0]!.clientRequestId, "client-3");
    assert.equal(store.usage("session-1", { grantId: grant.grantId }).length, 3);
    assert.equal(store.usage("session-1", { deviceId: "example-pc" }).length, 3);
    assert.equal(store.usage("session-1", { deviceId: "other-pc" }).length, 0);
    assert.equal(store.usage("session-2").length, 0);
    assert.throws(() => store.usage("session-1", { limit: 0 }), /limit/);
    assert.throws(() => store.usage("session-1", { limit: 501 }), /limit/);

    // Reading the ledger changes nothing.
    assert.equal(store.usage("session-1").length, 3);
    assert.equal(store.getGrant(grant.grantId)!.usedAt, null);
    assert.equal(store.grants("session-1").length, 1);
  } finally {
    store.close();
  }
});

test("permission_usage is append-only at the database boundary", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const store = new SqlitePermissionStore(path, { now: () => T0, requestTtlMs: REQUEST_TTL_MS });
  try {
    const request = authorize(store);
    answer(store, request.requestId!, { kind: "permanent" });
    assert.equal(wait(store, request.requestId!).status, "granted");
    const [usage] = store.usage("session-1");
    assert.ok(usage);

    const raw = new DatabaseSync(path);
    try {
      raw.exec("PRAGMA busy_timeout = 5000;");
      assert.throws(
        () =>
          raw
            .prepare("UPDATE permission_usage SET source = 'tampered' WHERE usage_id = ?")
            .run(usage.usageId),
        /append-only/,
      );
      assert.throws(
        () => raw.prepare("DELETE FROM permission_usage WHERE usage_id = ?").run(usage.usageId),
        /append-only/,
      );
    } finally {
      raw.close();
    }
    assert.equal(store.usage("session-1").length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent human answers have exactly one winner over real SQLite connections", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const setup = new SqlitePermissionStore(path, {
    now: () => T0,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  try {
    const request = setup.authorize(subject());
    const specs: WorkerSpec[] = [
      {
        op: "answer",
        args: {
          requestId: request.requestId!,
          decision: "grant",
          kind: "permanent",
          actor: "human-a",
          approvalId: "approval-a",
        },
      },
      {
        op: "answer",
        args: { requestId: request.requestId!, decision: "deny", actor: "human-b", approvalId: "approval-b" },
      },
      {
        op: "answer",
        args: {
          requestId: request.requestId!,
          decision: "grant",
          kind: "single",
          actor: "human-c",
          approvalId: "approval-c",
        },
      },
    ];
    const outcomes = await runWorkers(specs, path);
    const winners = outcomes.filter((outcome) => outcome.ok);
    assert.equal(winners.length, 1, `expected one winner, got ${JSON.stringify(outcomes)}`);
    const winnerIndex = outcomes.findIndex((outcome) => outcome.ok);
    const winnerSpec = specs[winnerIndex]!;
    const winnerArgs = winnerSpec.args as {
      readonly decision: AnswerDecision;
      readonly kind?: GrantKind;
      readonly actor: string;
      readonly approvalId: string;
    };
    const current = setup.getRequest(request.requestId!)!;
    assert.equal(current.status, "answered");
    assert.equal(current.decision, winnerArgs.decision);
    assert.equal(current.answeredBy, winnerArgs.actor);
    assert.equal(current.approvalId, winnerArgs.approvalId);
    const grants = setup.grants("session-1", { includeInactive: true });
    if (winnerArgs.decision === "deny") {
      assert.equal(grants.length, 0);
    } else {
      assert.equal(grants.length, 1);
      assert.equal(grants[0]!.kind, winnerArgs.kind);
      assert.equal(grants[0]!.grantedBy, winnerArgs.actor);
    }
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent single waiters: exactly one takes the grant, the rest see consumed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const setup = new SqlitePermissionStore(path, {
    now: () => T0,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  try {
    const request = setup.authorize(subject({ requested: "single" }));
    const grant = answer(setup, request.requestId!, { kind: "single" })!;
    const specs: WorkerSpec[] = [
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
    ];
    const outcomes = await runWorkers(specs, path);
    assert.ok(outcomes.every((outcome) => outcome.ok), JSON.stringify(outcomes));
    const results = outcomes.map((outcome) => outcome.result as WaitResult);
    assert.equal(results.filter((result) => result.status === "granted").length, 1);
    assert.equal(results.filter((result) => result.status === "consumed").length, 2);
    assert.equal(setup.getGrant(grant.grantId)!.usedAt, T0);
    assert.equal(setup.getRequest(request.requestId!)!.status, "delivered");
    assert.equal(setup.getRequest(request.requestId!)!.deliveredAt, T0);
    assert.equal(setup.usage("session-1").length, 1);
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent authorize calls with the same idempotency key create one pending request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const setup = new SqlitePermissionStore(path, {
    now: () => T0,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  try {
    const args = subject();
    const specs: WorkerSpec[] = [
      { op: "authorize", args },
      { op: "authorize", args },
      { op: "authorize", args },
    ];
    const outcomes = await runWorkers(specs, path);
    assert.ok(outcomes.every((outcome) => outcome.ok), JSON.stringify(outcomes));
    const results = outcomes.map((outcome) => outcome.result as AuthorizeResult);
    assert.ok(results.every((result) => result.status === "pending"));
    assert.equal(new Set(results.map((result) => result.requestId)).size, 1);
    assert.equal(setup.pending("session-1").length, 1);
    assert.equal(setup.grants("session-1", { includeInactive: true }).length, 0);
    assert.equal(setup.usage("session-1").length, 0, "a pending request is not a use");
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent waiters for an answered permanent request record one use", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const setup = new SqlitePermissionStore(path, {
    now: () => T0,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  try {
    const request = setup.authorize(subject());
    answer(setup, request.requestId!, { kind: "permanent" });
    const specs: WorkerSpec[] = [
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
      { op: "wait", args: { requestId: request.requestId!, taskId: "task-1", leaseId: "lease-1" } },
    ];
    const outcomes = await runWorkers(specs, path);
    assert.ok(outcomes.every((outcome) => outcome.ok), JSON.stringify(outcomes));
    const results = outcomes.map((outcome) => outcome.result as WaitResult);
    assert.ok(results.every((result) => result.status === "granted"));
    assert.equal(setup.getRequest(request.requestId!)!.status, "delivered");
    const uses = setup.usage("session-1");
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.requestId, request.requestId);
    assert.equal(uses[0]!.source, "wait");
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent standing-grant authorizes with one key record one use", async () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-"));
  const path = join(dir, "memory.db");
  const setup = new SqlitePermissionStore(path, {
    now: () => T0,
    requestTtlMs: REQUEST_TTL_MS,
    singleMaxAgeMs: SINGLE_TTL_MS,
  });
  try {
    const request = setup.authorize(subject());
    answer(setup, request.requestId!, { kind: "permanent" });
    const args = subject({ clientRequestId: "race-standing" });
    const specs: WorkerSpec[] = [
      { op: "authorize", args },
      { op: "authorize", args },
      { op: "authorize", args },
    ];
    const outcomes = await runWorkers(specs, path);
    assert.ok(outcomes.every((outcome) => outcome.ok), JSON.stringify(outcomes));
    const results = outcomes.map((outcome) => outcome.result as AuthorizeResult);
    assert.ok(results.every((result) => result.status === "granted"));
    const uses = setup.usage("session-1");
    assert.equal(uses.length, 1);
    assert.equal(uses[0]!.clientRequestId, "race-standing");
    assert.equal(uses[0]!.source, "authorize");
  } finally {
    setup.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a v1 database migrates without user_version, keeps rows readable, and does not honor legacy grants", () => {
  const dir = mkdtempSync(join(tmpdir(), "astronexus-permission-migrate-"));
  const path = join(dir, "memory.db");
  const old = new DatabaseSync(path);
  // Exact v1 permission schema (plus an unrelated table in the same shared memory.db).
  old.exec(`
    CREATE TABLE permission_request (
      request_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      capability TEXT NOT NULL,
      scope_json TEXT,
      intent_json TEXT NOT NULL,
      requested TEXT NOT NULL,
      stop_when TEXT,
      created_at INTEGER NOT NULL,
      answered_at INTEGER,
      decision TEXT
    );
    CREATE TABLE permission_grant (
      grant_id TEXT PRIMARY KEY,
      request_id TEXT,
      session_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      capability TEXT NOT NULL,
      scope_json TEXT,
      kind TEXT NOT NULL,
      stop_when TEXT,
      created_at INTEGER NOT NULL,
      used_at INTEGER,
      revoked_at INTEGER,
      revoke_reason TEXT
    );
    CREATE TABLE task (
      task_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      objective TEXT NOT NULL,
      state TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE permission_project_policy (
      project_id TEXT NOT NULL,
      permission TEXT NOT NULL,
      policy TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL,
      PRIMARY KEY (project_id, permission)
    );
  `);
  const intent = JSON.stringify({ what: "旧请求", why: "旧模型记录" });
  old.exec(`
    INSERT INTO permission_request
      (request_id, session_id, device_id, capability, scope_json, intent_json, requested, stop_when, created_at)
    VALUES ('req_old_pending', 's1', 'example-pc', 'shell', NULL,
            '${intent}', 'single', NULL, 500);
    INSERT INTO permission_request
      (request_id, session_id, device_id, capability, scope_json, intent_json, requested, stop_when, created_at, answered_at, decision)
    VALUES ('req_old_answered', 's1', 'example-pc', 'shell', '{"cwd":"/srv/x"}',
            '${intent}', 'permanent', NULL, 500, 700, 'grant');
    INSERT INTO permission_grant
      (grant_id, request_id, session_id, device_id, capability, scope_json, kind, stop_when, created_at)
    VALUES ('grant_old', 'req_old_answered', 's1', 'example-pc', 'shell', '{"cwd":"/srv/x"}', 'permanent', NULL, 700);
    INSERT INTO task (task_id, agent_id, objective, state, created_at, updated_at)
    VALUES ('old-task', 'example-pc', '仍在这里', 'pending', 500, 500);
    INSERT INTO permission_project_policy (project_id, permission, policy, updated_at, updated_by)
    VALUES ('proj-legacy', 'key.issue', 'deny', 500, 'owner');
  `);
  old.close();

  const store = new SqlitePermissionStore(path, { now: () => T0, requestTtlMs: REQUEST_TTL_MS });
  try {
    // No global schema counter was touched; the shared task table is intact.
    const raw = new DatabaseSync(path);
    const version = raw.prepare("PRAGMA user_version").get() as unknown as { user_version: number };
    assert.equal(version.user_version, 0);
    const taskRow = raw.prepare("SELECT objective FROM task WHERE task_id = 'old-task'").get() as unknown as {
      objective: string;
    };
    assert.equal(taskRow.objective, "仍在这里");
    const usageTable = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'permission_usage'")
      .get();
    assert.ok(usageTable, "opening a v1 file creates the usage ledger");
    const hasColumn = (table: string, column: string) =>
      (raw.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).some(
        (entry) => entry.name === column,
      );
    assert.equal(hasColumn("permission_request", "workspace_id"), true);
    assert.equal(hasColumn("permission_request", "domain_id"), true);
    assert.equal(hasColumn("permission_grant", "workspace_id"), true);
    assert.equal(hasColumn("permission_grant", "domain_id"), true);
    assert.equal(hasColumn("permission_usage", "workspace_id"), true);
    const legacyProjectPolicy = raw
      .prepare("SELECT policy FROM permission_project_policy WHERE project_id = 'proj-legacy'")
      .get() as unknown as { policy: string };
    assert.equal(
      legacyProjectPolicy.policy,
      "deny",
      "legacy project rows are preserved untouched and no code path reads them",
    );
    const usageTriggers = raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'permission_usage' ORDER BY name",
      )
      .all() as unknown as { name: string }[];
    assert.deepEqual(
      usageTriggers.map((trigger) => trigger.name),
      ["permission_usage_no_delete", "permission_usage_no_update"],
    );
    raw.close();

    // Old pending request: readable, but inert (no task, no TTL, old model-facing path retired).
    const oldPending = store.getRequest("req_old_pending")!;
    assert.equal(oldPending.status, "expired");
    assert.equal(oldPending.taskId, null);
    assert.equal(oldPending.workspaceId, null);
    assert.equal(oldPending.domainId, "default");
    assert.equal(oldPending.intent.what, "旧请求");
    assert.equal(store.pending("s1").length, 0);
    assert.throws(
      () => answer(store, "req_old_pending"),
      /legacy|expired/,
    );

    // Old answered request and grant are readable, but the grant has no human provenance.
    const oldAnswered = store.getRequest("req_old_answered")!;
    assert.equal(oldAnswered.status, "answered");
    assert.equal(oldAnswered.decision, "grant");
    assert.equal(oldAnswered.workspaceId, null);
    const oldGrant = store.getGrant("grant_old")!;
    assert.equal(oldGrant.kind, "permanent");
    assert.equal(oldGrant.workspaceId, null);
    assert.equal(oldGrant.domainId, "default");
    assert.equal(oldGrant.grantedBy, null);
    assert.equal(oldGrant.approvalId, null);
    assert.equal(store.grants("s1").length, 0, "legacy grant is not effective in the new channel");
    assert.equal(store.grants("s1", { includeInactive: true }).length, 1);
    assert.equal(store.context({ sessionId: "s1", deviceId: "example-pc" }).length, 0);

    // The legacy permanent grant does not satisfy a new authorize; a new pending is created.
    const fresh = authorize(store, {
      taskId: "task-new",
      leaseId: "lease-new",
      sessionId: "s1",
      deviceId: "example-pc",
      capability: "shell",
      scope: { cwd: "/srv/x" },
      clientRequestId: "migration-fresh",
    });
    assert.equal(fresh.status, "pending");
    assert.notEqual(fresh.requestId, "req_old_answered");
    assert.equal(store.pending("s1").length, 1, "the old answered request is not pending");

    // The new channel works end to end on the migrated file.
    const grant = answer(store, fresh.requestId!, { kind: "permanent" })!;
    assert.equal(grant.grantedBy, HUMAN.actor);
    assert.equal(
      authorize(store, {
        taskId: "task-new",
        leaseId: "lease-new",
        sessionId: "s1",
        deviceId: "example-pc",
        capability: "shell",
        scope: { cwd: "/srv/x" },
        clientRequestId: "migration-after",
      }).status,
      "granted",
    );
    const migratedUses = store.usage("s1");
    assert.equal(migratedUses.length, 1);
    assert.equal(migratedUses[0]!.clientRequestId, "migration-after");
    assert.equal(migratedUses[0]!.requestId, null);

    // Reopening must be a no-op migration (no ALTER error, no status rewrite).
    store.close();
    const reopened = new SqlitePermissionStore(path, { now: () => T0, requestTtlMs: REQUEST_TTL_MS });
    try {
      assert.equal(reopened.getRequest("req_old_pending")!.status, "expired");
      assert.equal(reopened.getRequest("req_old_answered")!.status, "answered");
      assert.equal(reopened.getGrant("grant_old")!.grantedBy, null);
      const newGrant = reopened.getGrant(grant.grantId)!;
      assert.equal(newGrant.grantedBy, HUMAN.actor);
      assert.equal(reopened.getGrant(grant.grantId)!.revokedAt, null);
      assert.equal(reopened.usage("s1").length, 1, "the ledger survives a reopen");

      // Device revocation on the migrated file also keeps v1 grants fail-closed.
      const cleanup = reopened.revokeDevice("example-pc", "device revoked", T0 + 10);
      assert.equal(cleanup.revokedGrants, 2, "the legacy and new grants of example-pc are withdrawn");
      assert.equal(cleanup.cancelledRequests, 2, "the two answered-but-undelivered requests are cancelled");
      assert.equal(reopened.getGrant("grant_old")!.revokedBy, "device-revocation");
      assert.equal(reopened.getGrant("grant_old")!.revokeReason, "device revoked");
      assert.equal(reopened.grants("s1").length, 0, "legacy grant stays inert after device revocation");
      assert.equal(reopened.usage("s1").length, 1, "device revocation keeps use history");
      assert.equal(
        authorize(reopened, {
          taskId: "task-new",
          leaseId: "lease-new",
          sessionId: "s1",
          deviceId: "example-pc",
          capability: "shell",
          scope: { cwd: "/srv/x" },
          clientRequestId: "migration-revoked",
        }).status,
        "pending",
        "a revoked device needs a fresh human decision",
      );
    } finally {
      reopened.close();
    }
  } finally {
    try {
      store.close();
    } catch {
      // The store is closed explicitly before reopening; closing it twice must not mask failures.
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("permission rows carry the immutable workspace and identity axes", () => {
  const { store } = memoryStore();
  try {
    const started = authorize(store, {
      workspaceId: "ws-1",
      domainId: "oss",
    });
    assert.equal(started.status, "pending");
    const request = store.getRequest(started.requestId!)!;
    assert.equal(request.workspaceId, "ws-1");
    assert.equal(request.domainId, "oss");

    const grant = answer(store, started.requestId!, { kind: "permanent" })!;
    assert.equal(grant.workspaceId, "ws-1");
    assert.equal(grant.domainId, "oss");
    const delivered = store.wait({
      requestId: started.requestId!,
      taskId: "task-1",
      leaseId: "lease-1",
      domainId: "oss",
      workspaceId: "ws-1",
    });
    assert.equal(delivered.status, "granted");

    const used = authorize(store, {
      workspaceId: "ws-1",
      domainId: "oss",
      clientRequestId: "client-2",
    });
    assert.equal(used.status, "granted");

    const uses = store.usage("session-1", { workspaceId: "ws-1", domainId: "oss" });
    assert.equal(uses.length, 2);
    for (const use of uses) {
      assert.equal(use.workspaceId, "ws-1");
      assert.equal(use.domainId, "oss");
    }
    assert.equal(store.usage("session-1", { workspaceId: "ws-2", domainId: "oss" }).length, 0);
    assert.equal(store.usage("session-1", { workspaceId: "ws-1", domainId: "closed" }).length, 0);
    assert.equal(store.usage("session-1", { workspaceId: "ws-1", domainId: "oss" }).length, 2);
    assert.throws(
      () => store.usage("session-1", { workspaceId: " " }),
      /workspaceId is required/,
    );
  } finally {
    store.close();
  }
});

test("ownerCancel withdraws a pending request with audit fields but leaves answered requests alone", () => {
  const { store } = memoryStore();
  try {
    const request = authorize(store, {
      taskId: "task-owner-cancel",
      leaseId: "lease-owner-cancel",
      sessionId: "s1",
      deviceId: "example-pc",
      capability: "shell",
      scope: { cwd: "/srv/acme-api" },
      clientRequestId: "owner-cancel-1",
    });
    assert.equal(request.status, "pending");
    const cancelled = store.ownerCancel({
      requestId: request.requestId!,
      actor: "owner",
      reason: "stale request",
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.cancelledBy, "owner");
    assert.equal(cancelled.cancelReason, "stale request");
    assert.equal(typeof cancelled.cancelledAt, "number");
    assert.equal(authorize(store, {
      taskId: "task-owner-cancel",
      leaseId: "lease-owner-cancel",
      sessionId: "s1",
      deviceId: "example-pc",
      capability: "shell",
      scope: { cwd: "/srv/acme-api" },
      clientRequestId: "owner-cancel-1",
    }).status, "cancelled");
    assert.throws(
      () => store.ownerCancel({ requestId: request.requestId!, actor: "owner", reason: "again" }),
      /already cancelled/,
    );

    const answered = authorize(store, {
      taskId: "task-owner-cancel-2",
      leaseId: "lease-owner-cancel-2",
      sessionId: "s1",
      deviceId: "example-pc",
      capability: "shell",
      scope: { cwd: "/srv/acme-api" },
      clientRequestId: "owner-cancel-2",
    });
    store.answer({
      requestId: answered.requestId!,
      decision: "grant",
      kind: "single",
      ...HUMAN,
    });
    assert.throws(
      () => store.ownerCancel({ requestId: answered.requestId!, actor: "owner", reason: "too late" }),
      /already answered/,
    );
    assert.throws(
      () => store.ownerCancel({ requestId: "missing", actor: "owner", reason: "x" }),
      /permission request not found/,
    );
  } finally {
    store.close();
  }
});

test("closeTask revokes task grants and undelivered requests while keeping delivered wider grants", () => {
  const { store } = memoryStore();
  try {
    const taskRequest = authorize(store, {
      taskId: "task-close",
      leaseId: "lease-close",
      clientRequestId: "close-task",
      capability: "cap.task",
      requested: "task",
    });
    const taskGrant = answer(store, taskRequest.requestId!, { kind: "task" })!;
    assert.equal(wait(store, taskRequest.requestId!, "task-close", "lease-close").status, "granted");

    const permanentRequest = authorize(store, {
      taskId: "task-close",
      leaseId: "lease-close",
      clientRequestId: "close-permanent",
      capability: "cap.permanent",
      requested: "permanent",
    });
    const permanentGrant = answer(store, permanentRequest.requestId!, { kind: "permanent" })!;
    assert.equal(
      wait(store, permanentRequest.requestId!, "task-close", "lease-close").status,
      "granted",
    );

    const pending = authorize(store, {
      taskId: "task-close",
      leaseId: "lease-close",
      clientRequestId: "close-pending",
      capability: "cap.pending",
    });
    const answeredOnly = authorize(store, {
      taskId: "task-close",
      leaseId: "lease-close",
      clientRequestId: "close-answered",
      capability: "cap.answered",
    });
    const answeredGrant = answer(store, answeredOnly.requestId!, { kind: "permanent" })!;

    const result = store.closeTask("task-close", "task ended");
    assert.deepEqual(result, { revokedGrants: 2, cancelledRequests: 2 });

    // The delivered task grant is revoked even though its request was already delivered.
    assert.equal(store.getGrant(taskGrant.grantId)!.revokedBy, "task");
    assert.equal(store.getGrant(taskGrant.grantId)!.revokeReason, "task ended");
    assert.equal(store.getRequest(taskRequest.requestId!)!.status, "delivered");
    // A wider grant the owner explicitly delivered for the same task survives.
    assert.equal(store.getGrant(permanentGrant.grantId)!.revokedAt, null);
    assert.equal(store.getGrant(permanentGrant.grantId)!.revokeReason, null);
    // Undelivered requests are cancelled and their not-yet-delivered grants revoked.
    assert.equal(store.getRequest(pending.requestId!)!.status, "cancelled");
    assert.equal(store.getRequest(pending.requestId!)!.cancelledBy, "task");
    assert.equal(store.getRequest(answeredOnly.requestId!)!.status, "cancelled");
    assert.equal(store.getGrant(answeredGrant.grantId)!.revokedBy, "task");

    assert.deepEqual(store.closeTask("task-close", "task ended"), {
      revokedGrants: 0,
      cancelledRequests: 0,
    });
  } finally {
    store.close();
  }
});
