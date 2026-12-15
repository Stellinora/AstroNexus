/**
 * The permission plugin: where a grant is asked for, answered, and checked.
 *
 * One store decides what "granted" means (permission/store.ts); this plugin is the surface over
 * it — three model-facing tools plus a service other plugins read. Nothing else may invent its
 * own rule for "is this allowed".
 *
 * The person is the only one who answers. `permission_request` only records what is being asked
 * for and the intent behind it; `permission_answer` records the person's reply. The model may
 * call both, but it cannot grant itself anything without a request that names what and why.
 *
 * @module @astronexus/dsh-plugin-permission
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { SqlitePermissionStore } from "@astronexus/dsh-domain/permission/store.ts";
import { PERMISSION_SERVICE } from "@astronexus/dsh-domain/executor/services.ts";

/** Stable Loader identity. */
const name = "astronexus-permission";

/**
 * Only `tools`. The next-user-message expiry listens on `session/event`, an event, not a
 * service — and the headless profile has no `sessions` service, so injecting it would make this
 * plugin silently never activate there (learned the hard way).
 */
const inject = ["tools"];

const KIND = ["permanent", "single", "paragraph"];

/**
 * @param ctx - plugin context carrying `tools` and `sessions`.
 * @param config - `{ dbPath?, singleMaxAgeMs? }`.
 */
function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = String(config.dbPath || join(home, "memory", "memory.db"));
  const store = new SqlitePermissionStore(dbPath, {
    ...(config.singleMaxAgeMs === undefined ? {} : { singleMaxAgeMs: Number(config.singleMaxAgeMs) }),
  });
  ctx.effect(() => () => store.close());

  const service = {
    request: (input) => store.request(input),
    answer: (requestId, answer) => store.answer(requestId, answer),
    check: (query) => store.check(query),
    consume: (grantId) => store.consume(grantId),
    revoke: (grantId, reason) => store.revoke(grantId, reason),
    pending: (sessionId) => store.pending(sessionId),
    grants: (sessionId) => store.grants(sessionId),
  };
  if (typeof ctx.provide === "function") ctx.effect(() => ctx.provide(PERMISSION_SERVICE, service));

  // 下一条用户消息到达：没用掉的单次授予失效。别人（runtime-context 注入）不算"人说的话"。
  ctx.on("session/event", (session, event) => {
    if (event?.type !== "user/message") return;
    const kind = event?.data?.source?.kind;
    if (kind !== undefined && kind !== "user") return;
    const sessionId = String(session?.id ?? "");
    if (sessionId === "") return;
    const ended = store.onUserMessage(sessionId);
    if (config.debug === true && ended > 0) console.error(`[astronexus-permission] ${ended} single grant(s) expired by user message`);
  });

  ctx.tools.register({
    name: "permission_request",
    description:
      "Ask the person for a permission the task needs, naming what it is for. Nothing is granted by this call: " +
      "it records the request (with what/why/how/risk/fallback) and returns its id, which you then present to the " +
      "person in your own words. When they answer, call permission_answer with the decision.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["device", "capability", "requested", "intent"],
      properties: {
        device: { type: "string", description: "Which machine the permission applies to." },
        capability: { type: "string", description: "What is being asked for, e.g. shell or fs.write." },
        requested: { type: "string", enum: KIND, description: "How long to ask for." },
        stopWhen: { type: "string", description: "Required when requested is paragraph: when this permission should end." },
        scope: { type: "object", description: "Optional scope, e.g. which directory or which command." },
        intent: {
          type: "object",
          additionalProperties: false,
          required: ["what", "why"],
          properties: {
            what: { type: "string" },
            why: { type: "string" },
            how: { type: "array", items: { type: "string" } },
            risk: { type: "string" },
            fallback: { type: "string", description: "What you will do if the answer is no." },
          },
        },
      },
    },
    output: { schema: { type: "object" }, render: (_args, value) => [text(String(value?.message ?? ""))] },
    execute: async (args, exec) => {
      const sessionId = sessionOf(exec);
      if (sessionId === undefined) return { ok: false, message: "no session in the tool context; cannot record a request" };
      let request;
      try {
        request = store.request({
          sessionId,
          deviceId: String(args.device),
          capability: String(args.capability),
          requested: String(args.requested),
          ...(args.scope === undefined ? {} : { scope: args.scope }),
          ...(typeof args.stopWhen === "string" ? { stopWhen: args.stopWhen } : {}),
          intent: args.intent,
        });
      } catch (error) {
        // 例如"段落授予没给 stopWhen"：这是请求本身的错，应该作为结果告诉模型
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      return {
        ok: true,
        requestId: request.requestId,
        message:
          `已记录请求 ${request.requestId}（${request.requested}），还没有任何授权。` +
          `请把下面这段给用户看并等他回答：要 ${request.capability} on ${request.device}；` +
          `为什么：${request.intent.why}${request.intent.fallback === undefined ? "" : `；不批的话：${request.intent.fallback}`}。` +
          `用户回答后用 permission_answer 记录。`,
      };
    },
  });

  ctx.tools.register({
    name: "permission_answer",
    description:
      "Record the person's reply to a pending permission request. grant with a kind (or deny). " +
      "A kind may be narrower than what was requested — that is the person's choice.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["requestId", "decision"],
      properties: {
        requestId: { type: "string" },
        decision: { type: "string", enum: ["grant", "deny"] },
        kind: { type: "string", enum: KIND, description: "Required when decision is grant." },
      },
    },
    output: { schema: { type: "object" }, render: (_args, value) => [text(String(value?.message ?? ""))] },
    execute: async (args) => {
      try {
        if (String(args.decision) === "deny") {
          store.answer(String(args.requestId), { deny: true });
          return { ok: true, message: "已记录：不予。" };
        }
        const kind = String(args.kind ?? "");
        if (!KIND.includes(kind)) return { ok: false, message: "grant 需要 kind（permanent / single / paragraph）" };
        const grant = store.answer(String(args.requestId), { kind });
        return {
          ok: true,
          grantId: grant?.grantId,
          kind: grant?.kind,
          message:
            `已记录：${grant?.kind} 授权，范围 ${grant?.capability} @ ${grant?.deviceId}` +
            `${grant?.stopWhen === undefined ? "" : `，应在「${grant.stopWhen}」时结束`}。`,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  });

  ctx.tools.register({
    name: "permission_list",
    description: "List the pending permission requests and the grants in force for this conversation.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    output: { schema: { type: "object" }, render: (_args, value) => [text(String(value?.message ?? ""))] },
    execute: async (_args, exec) => {
      const sessionId = sessionOf(exec);
      if (sessionId === undefined) return { ok: false, message: "no session in the tool context" };
      const pending = store.pending(sessionId);
      const grants = store.grants(sessionId).filter((grant) => grant.revokedAt === null);
      const lines = [
        pending.length === 0 ? "待回答：无" : `待回答：${pending.map((r) => `${r.requestId}（${r.capability}@${r.deviceId}）`).join("、")}`,
        grants.length === 0
          ? "生效中：无"
          : `生效中：${grants.map((g) => `${g.kind} ${g.capability}@${g.deviceId}${g.stopWhen === undefined ? "" : `（到「${g.stopWhen}」）`}`).join("、")}`,
      ];
      return { ok: true, pending, grants, message: lines.join("\n") };
    },
  });
}

/** The live session id a tool call belongs to; DSH sets it on the agent the call runs for. */
function sessionOf(exec) {
  const id = exec?.agent?.id ?? exec?.sessionId;
  return typeof id === "string" && id !== "" ? id : undefined;
}

function text(value) {
  return { type: "text", text: value };
}

export { apply, inject, name };
