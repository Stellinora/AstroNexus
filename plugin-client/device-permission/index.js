/**
 * Device-side permission plugin: the worker's half of the cloud permission channel.
 *
 * The worker has no device token and no authority to decide its own extra permissions. The
 * runner starts one loopback-only HTTP bridge per task (docs/36 §4.4) and passes its URL and a
 * per-task secret through the child environment. This plugin only speaks to that bridge:
 *
 *   - `permission_ask` / `permission_wait` / `permission_cancel` / `permission_end` are explicit
 *     model tools over the five bridge actions;
 *   - `system-prompt/assemble` fetches `permission.context` for every prompt assembly and injects
 *     the effective paragraph obligations (grantId, capability, stopWhen, intent) into the
 *     worker's model context, so the model can see and end them with `permission_end`;
 *   - `approval/request` is the DSH 0.3 tool-approval seam. When the bridge is configured, this
 *     plugin is the answerer: a call that needs extra permission (for example the built-in bash
 *     sandbox escalation) becomes a cloud `permission.authorize` / `permission.wait` round trip.
 *
 * There is deliberately no local grant store or cache. Every extra permission is a live cloud
 * question; when the bridge is absent or the cloud is unreachable the plugin throws or returns
 * the fail-closed approval outcome. The bridge adds the task/lease context and holds the device
 * token, so nothing here can name another task, session, device, or URL.
 *
 * @module @astronexus/dsh-plugin-device-permission
 */
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { fileAccessForTool, readRootsForTask, targetsOutsideRoots } from "./file-access.js";

/** Stable Loader identity. */
const name = "astronexus-device-permission";

/**
 * Registering tools is the only hard service dependency. The approval answerer is an event
 * listener, so a composition without an approval service stays valid and fails closed there.
 */
const inject = ["tools"];

const BRIDGE_URL_ENV = "ASTRO_PERMISSION_BRIDGE_URL";
const BRIDGE_SECRET_ENV = "ASTRO_PERMISSION_BRIDGE_SECRET";
const READ_ONLY_ROOT_ENV = "ASTRO_TASK_READ_ONLY_ROOT";
const ACTIONS = new Set([
  "permission.authorize",
  "permission.wait",
  "permission.context",
  "permission.end",
  "permission.cancel",
]);
const CONTEXT_NAME = "astronexus-device-permission";
const TEXT_BLOCK = "text";
const KINDS = ["permanent", "single", "paragraph", "task"];
const STATUSES = [
  "granted",
  "pending",
  "denied",
  "consumed",
  "expired",
  "cancelled",
  "revoked",
  "error",
];
const BRIDGE_CALL_TIMEOUT_MS = 15_000;
const WAIT_CHUNK_MS = 60_000;
const DEFAULT_ASK_WAIT_MS = 60_000;
const DEFAULT_CONTEXT_TIMEOUT_MS = 5_000;

// The worker's cwd is the task workspace. The same path rules as the client-agent apply:
// reads outside it (or the platform temp area) need a cloud owner decision, and DSH write
// escalations carry their target paths in the permission request.
const FILE_READ_ROOTS = readRootsForTask(process.cwd(), []);

function normalizedReadOnlyRoot(value) {
  if (typeof value !== "string" || value.trim() === "") return "";
  const raw = value.trim();
  if (!isAbsolute(raw)) return "";
  try {
    return realpathSync(raw);
  } catch {
    return resolve(raw);
  }
}

function executionCwd(ctx, exec, fallback) {
  try {
    const service = typeof ctx?.get === "function" ? ctx.get("workingDirectory") : undefined;
    const cwd = service && typeof service.get === "function" ? service.get(exec?.agent?.session) : undefined;
    if (typeof cwd === "string" && cwd !== "") return cwd;
  } catch {
    // fall through to the worker's task root
  }
  return fallback;
}

/**
 * @param ctx - plugin context.
 * @param config - optional overrides (`bridgeUrl`, `bridgeSecret`, `askWaitMs`,
 *   `approvalWaitMs`, `contextTimeoutMs`, `approvalRequested`, `approvalScope`,
 *   `approvalCapability`). Production reads the bridge URL/secret from the environment the runner
 *   injects; the config overrides exist for embedding and tests.
 */
function apply(ctx, config = {}) {
  const readOnlyRoot = normalizedReadOnlyRoot(config.readOnlyRoot ?? process.env[READ_ONLY_ROOT_ENV]);
  const bridge = createBridgeClient({
    url: config.bridgeUrl ?? process.env[BRIDGE_URL_ENV],
    secret: config.bridgeSecret ?? process.env[BRIDGE_SECRET_ENV],
  });
  const askWaitMs = nonNegativeNumber(config.askWaitMs, DEFAULT_ASK_WAIT_MS);
  const approvalWaitMs = nonNegativeNumber(config.approvalWaitMs, askWaitMs);
  const contextTimeoutMs = positiveNumber(config.contextTimeoutMs, DEFAULT_CONTEXT_TIMEOUT_MS);
  const approvalRequested = KINDS.includes(config.approvalRequested)
    ? config.approvalRequested
    : "single";
  const approvalScope =
    typeof config.approvalScope === "function"
      ? config.approvalScope
      : () => ({ cwd: process.cwd() });
  const approvalCapability =
    typeof config.approvalCapability === "function"
      ? config.approvalCapability
      : (toolName) => toolName;
  const pendingFileCalls = new Map();
  function fileAccessForApproval(request) {
    const callId = typeof request?.callId === "string" && request.callId !== "" ? request.callId : "";
    if (callId === "") return undefined;
    const access = pendingFileCalls.get(callId);
    if (access !== undefined) pendingFileCalls.delete(callId);
    return access;
  }

  ctx.on("tools/pre-execute", async (exec, next) => {
    const access = fileAccessForTool(exec?.name, exec?.arguments, executionCwd(ctx, exec, process.cwd()));
    const callId = typeof exec?.callId === "string" ? exec.callId : "";
    if (bridge.configured && access !== undefined && callId !== "") {
      pendingFileCalls.set(callId, access);
      if (pendingFileCalls.size > 200) {
        const oldest = pendingFileCalls.keys().next().value;
        if (oldest !== undefined) pendingFileCalls.delete(oldest);
      }
    }
    if (access?.mode === "read") {
      const outside = targetsOutsideRoots(access.targets, FILE_READ_ROOTS);
      if (outside.length > 0) {
        return {
          kind: "ask",
          reason: `Read outside the task workspace requires cloud approval: ${outside.join(", ")}`,
        };
      }
    }
    if (access?.mode === "write" && readOnlyRoot !== "") {
      const outside = targetsOutsideRoots(access.targets, [readOnlyRoot]);
      const inside = access.targets.filter((target) => !outside.includes(target));
      if (inside.length > 0) {
        access.readOnlyRoot = true;
        return {
          kind: "ask",
          reason: `Write inside a read-only workspace root requires cloud approval: ${inside.join(", ")}`,
        };
      }
    }
    return typeof next === "function" ? next() : undefined;
  });

  for (const tool of [
    permissionAskTool(bridge, { waitMs: askWaitMs }),
    permissionWaitTool(bridge, { waitMs: askWaitMs }),
    permissionEndTool(bridge),
    permissionCancelTool(bridge),
  ]) {
    ctx.effect(() => ctx.tools.register(tool));
  }

  // Paragraph obligations are fetched at prompt assembly, not remembered locally. The
  // system-prompt assembly waterfall is async and runs before every model step, so a grant made
  // by an earlier step appears on the next step and disappears after permission_end/revocation.
  ctx.effect(() =>
    ctx.on("system-prompt/assemble", async (assembly, context, next) => {
      const presented = await next();
      if (!bridge.configured) return presented;
      if (context === null || typeof context !== "object" || context.session === undefined) {
        return presented;
      }
      let response;
      try {
        response = await bridge.call("permission.context", {}, {
          signal: context.signal,
          timeoutMs: contextTimeoutMs,
        });
      } catch {
        // The cloud is the only source of grant truth. If it cannot be reached, inject no
        // obligation rather than a stale or locally invented one.
        return presented;
      }
      const text = renderObligations(Array.isArray(response.grants) ? response.grants : []);
      if (text === "") return presented;
      const contexts = Array.isArray(presented.contexts)
        ? presented.contexts.filter((entry) => entry?.name !== CONTEXT_NAME)
        : [];
      return {
        ...presented,
        contexts: [...contexts, { name: CONTEXT_NAME, text, interpolate: false }],
      };
    }),
  );

  // The approval answerer is terminal only when this worker actually has a bridge. Without one,
  // leaving the waterfall untouched preserves the base profile's fail-closed behavior and lets
  // another composition's answerer answer if one exists.
  if (bridge.configured) {
    ctx.effect(() =>
      ctx.on("approval/request", (request) =>
        answerApprovalRequest(bridge, request, {
          waitMs: approvalWaitMs,
          requested: approvalRequested,
          scope: approvalScope,
          capability: approvalCapability,
          fileAccess: fileAccessForApproval,
        }),
      ),
    );
  }
}

/**
 * A tiny client for the runner's five-action bridge. The bridge URL is loopback and the secret is
 * scoped to this one worker process; neither the secret nor the device token ever appears in an
 * error message built here.
 */
function createBridgeClient({ url, secret }) {
  const base = typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
  const token = typeof secret === "string" ? secret : "";
  const configured = base !== "" && token !== "";

  async function call(action, body = {}, options = {}) {
    if (!configured) {
      throw new Error("permission bridge is not configured; extra permissions are unavailable");
    }
    if (!ACTIONS.has(action)) throw new Error(`unsupported permission action: ${action}`);
    const signals = [];
    if (options.signal !== undefined) signals.push(options.signal);
    if (options.timeoutMs !== undefined) signals.push(AbortSignal.timeout(options.timeoutMs));
    const signal =
      signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    let response;
    try {
      response = await fetch(`${base}/${action}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body ?? {}),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "network error";
      throw new Error(`permission bridge ${action} is unreachable: ${message}`);
    }
    const text = await response.text().catch(() => "");
    let payload;
    try {
      payload = text === "" ? {} : JSON.parse(text);
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const message =
        typeof payload?.error?.message === "string" && payload.error.message !== ""
          ? payload.error.message
          : text.slice(0, 200) || `HTTP ${response.status}`;
      throw new Error(`permission bridge ${action} failed: HTTP ${response.status} ${message}`);
    }
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error(`permission bridge ${action} returned an invalid response`);
    }
    return payload;
  }

  return { configured, call };
}

/** Drive repeated `permission.wait` polls up to the wait limit; pending is not a decision. */
async function awaitDecision(bridge, initial, { waitMs, signal }) {
  let current = initial;
  const deadline = Date.now() + waitMs;
  while (current.status === "pending") {
    const requestId =
      typeof current.requestId === "string" && current.requestId !== "" ? current.requestId : undefined;
    if (requestId === undefined) break;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const slice = Math.max(1, Math.min(remaining, WAIT_CHUNK_MS));
    current = await bridge.call(
      "permission.wait",
      { requestId, waitMs: slice },
      { signal, timeoutMs: slice + BRIDGE_CALL_TIMEOUT_MS },
    );
  }
  return current;
}

function permissionAskTool(bridge, { waitMs }) {
  return {
    name: "permission_ask",
    description:
      "Ask the cloud user for extra permission beyond your base tools. Use only when the task genuinely needs a capability or scope you do not already hold. The request is answered by the human through the cloud. This tool waits for a decision up to a bounded time and returns an explicit status; pending, denied, expired, cancelled, consumed, or revoked is NOT permission, so never proceed as if the action were allowed. When status is granted, the result includes the grantId and the kind; a task grant lasts only for the current cloud task, and a paragraph grant also includes the human-confirmed stopWhen. A paragraph grant creates an obligation shown in runtime context; call permission_end when that stopWhen is reached.",
    parameters: {
      type: "object",
      properties: {
        capability: {
          type: "string",
          description:
            "Device-defined capability string, e.g. dsh.tool.bash, dsh.fs.write, or net.fetch. The cloud stores it; the device decides what it gates.",
        },
        scope: {
          type: "object",
          properties: {},
          additionalProperties: true,
          description:
            "Optional JSON object narrowing the request (for example {cwd: '/srv/acme-api'}); matched exactly by the cloud.",
        },
        intent: {
          type: "object",
          properties: {
            what: { type: "string", description: "What is being requested, in your words." },
            why: { type: "string", description: "Why the current task needs it." },
            how: { type: "array", items: { type: "string" }, description: "How it will be used." },
            risk: { type: "string", description: "What it could change and whether that is reversible." },
            fallback: { type: "string", description: "What you will do if it is not granted." },
          },
          required: ["what", "why"],
          additionalProperties: false,
          description: "The human reviews this intent, not just the capability name.",
        },
        requested: {
          type: "string",
          enum: KINDS,
          description:
            "Kind you want: permanent (until the cloud conversation ends), single (one use), paragraph (until the human-confirmed stopWhen), or task (until the current cloud task ends). The human may choose a different kind.",
        },
        stopWhen: {
          type: "string",
          description:
            "For a paragraph request, your suggested natural-language stop condition. The human must confirm or replace it when granting a paragraph.",
        },
      },
      required: ["capability", "intent", "requested"],
      additionalProperties: false,
    },
    output: { schema: RESULT_SCHEMA, render: renderResult },
    execute: async (args, exec) => {
      const input = objectArg(args);
      const capability = textArg(input.capability, "capability");
      const requested = input.requested;
      if (!KINDS.includes(requested)) {
        throw new Error("requested must be permanent, single, paragraph, or task");
      }
      const intent = objectArg(input.intent, "intent");
      const callId =
        typeof exec?.callId === "string" && exec.callId !== "" ? exec.callId : undefined;
      let result = await bridge.call(
        "permission.authorize",
        {
          clientRequestId: `ask:${callId ?? randomUUID()}`,
          capability,
          intent,
          requested,
          ...(callId === undefined ? {} : { callId }),
          ...(input.scope === undefined || input.scope === null
            ? {}
            : { scope: objectArg(input.scope, "scope") }),
          ...(input.stopWhen === undefined || input.stopWhen === null
            ? {}
            : { stopWhen: textArg(input.stopWhen, "stopWhen") }),
        },
        { signal: exec?.signal, timeoutMs: BRIDGE_CALL_TIMEOUT_MS },
      );
      if (result.status === "pending") {
        result = await awaitDecision(bridge, result, { waitMs, signal: exec?.signal });
      }
      return askResult(result, { capability, requested });
    },
  };
}

function permissionWaitTool(bridge, { waitMs }) {
  return {
    name: "permission_wait",
    description:
      "Continue waiting for a pending permission request created by permission_ask. Returns the current explicit status; pending is not permission. Use the requestId from permission_ask. If the wait limit is reached, the result is still pending.",
    parameters: {
      type: "object",
      properties: {
        requestId: {
          type: "string",
          description: "The requestId returned by permission_ask.",
        },
      },
      required: ["requestId"],
      additionalProperties: false,
    },
    output: { schema: RESULT_SCHEMA, render: renderResult },
    execute: async (args, exec) => {
      const input = objectArg(args);
      const requestId = textArg(input.requestId, "requestId");
      const result = await awaitDecision(
        bridge,
        { status: "pending", requestId },
        { waitMs, signal: exec?.signal },
      );
      return askResult(result, {});
    },
  };
}

function permissionEndTool(bridge) {
  return {
    name: "permission_end",
    description:
      "Report that you reached the stopWhen condition of a paragraph permission grant. Pass the grantId from the runtime-context obligation and a short reason. The cloud revokes the paragraph grant; it will no longer be injected into later context. Not calling this leaves the permission active.",
    parameters: {
      type: "object",
      properties: {
        grantId: {
          type: "string",
          description: "The grantId of the paragraph grant whose stopWhen you reached.",
        },
        reason: {
          type: "string",
          description: "Short explanation of why the stop condition is now met.",
        },
      },
      required: ["grantId"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          ok: { type: "boolean" },
          grantId: { type: "string" },
          revokedAt: { type: "number" },
          message: { type: "string" },
        },
        ["ok", "grantId", "message"],
      ),
      render: renderResult,
    },
    execute: async (args, exec) => {
      const input = objectArg(args);
      const grantId = textArg(input.grantId, "grantId");
      const result = await bridge.call(
        "permission.end",
        {
          grantId,
          ...(input.reason === undefined || input.reason === null
            ? {}
            : { reason: textArg(input.reason, "reason") }),
        },
        { signal: exec?.signal, timeoutMs: BRIDGE_CALL_TIMEOUT_MS },
      );
      const ok = result.ok === true;
      return {
        ok,
        grantId,
        ...(typeof result.revokedAt === "number" && Number.isFinite(result.revokedAt)
          ? { revokedAt: result.revokedAt }
          : {}),
        message: ok
          ? "The paragraph permission was ended; it will not be injected into later context."
          : "The permission service did not confirm that the paragraph grant was ended.",
      };
    },
  };
}

function permissionCancelTool(bridge) {
  return {
    name: "permission_cancel",
    description:
      "Abandon a pending permission request you no longer need. This cancels the request without granting anything and does not affect other grants.",
    parameters: {
      type: "object",
      properties: {
        requestId: {
          type: "string",
          description: "The requestId returned by permission_ask.",
        },
      },
      required: ["requestId"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          ok: { type: "boolean" },
          requestId: { type: "string" },
          message: { type: "string" },
        },
        ["ok", "requestId", "message"],
      ),
      render: renderResult,
    },
    execute: async (args, exec) => {
      const input = objectArg(args);
      const requestId = textArg(input.requestId, "requestId");
      const result = await bridge.call(
        "permission.cancel",
        { requestId },
        { signal: exec?.signal, timeoutMs: BRIDGE_CALL_TIMEOUT_MS },
      );
      const ok = result.ok === true;
      return {
        ok,
        requestId,
        message: ok
          ? "The pending permission request was cancelled."
          : "The permission service did not confirm the cancellation.",
      };
    },
  };
}

/**
 * Translate a DSH 0.3 approval request into one cloud permission request. The approval seam is
 * one-shot only; it never stores a grant. Permanent/paragraph/single/task kinds remain cloud
 * decisions, and a paragraph grant is injected through `permission.context` on the next model step.
 */
async function answerApprovalRequest(bridge, request, options) {
  const toolName =
    typeof request?.toolName === "string" && request.toolName !== "" ? request.toolName : "unknown";
  const callId =
    typeof request?.callId === "string" && request.callId !== "" ? request.callId : undefined;
  const reason =
    typeof request?.reason === "string" ? request.reason.trim().slice(0, 1000) : "";
  const access = typeof options.fileAccess === "function" ? options.fileAccess(request) : undefined;
  const capability =
    access !== undefined
      ? access.mode === "read" ? "fs.read" : "fs.write"
      : String(options.capability(toolName));
  const body = {
    clientRequestId: `approval:${callId ?? randomUUID()}`,
    capability,
    scope: access !== undefined
      ? { paths: access.targets, ...(access.pathKinds === undefined ? {} : { pathKinds: access.pathKinds }) }
      : options.scope(),
    intent: {
      what: access !== undefined
        ? access.readOnlyRoot === true
          ? `Write inside a read-only workspace root: ${access.targets.join(", ")}`
          : `${access.mode === "read" ? "Read" : "Write"} outside the task workspace: ${access.targets.join(", ")}`
        : `Use the built-in tool "${toolName}" with extra permission.`,
      why: reason || `The built-in tool "${toolName}" requested approval before running.`,
      how: [`Run the "${toolName}" tool call through the tool approval channel.`],
      risk: "This allows the tool call beyond the worker's base permissions for this request.",
      fallback: "The tool call stays denied and can be skipped or retried after the human answers.",
    },
    requested: options.requested,
    ...(callId === undefined ? {} : { callId }),
  };
  let result;
  try {
    result = await bridge.call("permission.authorize", body, {
      signal: request?.signal,
      timeoutMs: BRIDGE_CALL_TIMEOUT_MS,
    });
    if (result.status === "pending") {
      result = await awaitDecision(bridge, result, {
        waitMs: options.waitMs,
        signal: request?.signal,
      });
    }
  } catch {
    return request?.signal?.aborted === true ? "cancelled" : "unavailable";
  }
  if (request?.signal?.aborted === true) return "cancelled";
  switch (result.status) {
    case "granted":
      return "allowed-once";
    case "denied":
      return "rejected";
    case "cancelled":
      return "cancelled";
    case "expired":
    case "consumed":
    case "revoked":
      return "cancelled";
    case "pending":
      // The wait limit is not a refusal, but this one-shot tool call cannot proceed. The cloud
      // pending row survives for its TTL; the next request/answer starts fresh.
      return "unavailable";
    default:
      return "unavailable";
  }
}

/** The model-facing paragraph obligations for the current origin session/device. */
function renderObligations(grants) {
  const lines = [];
  for (const grant of grants) {
    if (grant === null || typeof grant !== "object" || Array.isArray(grant)) continue;
    const grantId = typeof grant.grantId === "string" ? grant.grantId : "";
    const capability = typeof grant.capability === "string" ? grant.capability : "";
    const stopWhen = typeof grant.stopWhen === "string" ? grant.stopWhen : "";
    if (grantId === "" || capability === "" || stopWhen === "") continue;
    const parts = [
      `- capability: ${capability}`,
      `  grantId: ${grantId}`,
      `  stopWhen: ${stopWhen}`,
    ];
    if (grant.scope !== undefined) {
      let scope;
      try {
        scope = JSON.stringify(grant.scope);
      } catch {
        scope = undefined;
      }
      if (typeof scope === "string") parts.push(`  scope: ${scope}`);
    }
    if (grant.intent !== null && typeof grant.intent === "object" && !Array.isArray(grant.intent)) {
      const what = typeof grant.intent.what === "string" ? grant.intent.what : "";
      const why = typeof grant.intent.why === "string" ? grant.intent.why : "";
      if (what !== "" || why !== "") parts.push(`  intent: ${what} — ${why}`);
    }
    lines.push(parts.join("\n"));
  }
  if (lines.length === 0) return "";
  return [
    "You hold the following paragraph-scoped permissions from the cloud user for this task. They are active only while the cloud still records them; the cloud is the source of truth.",
    ...lines,
    "When the stopWhen condition for a grant is met, call permission_end with that grantId and a short reason. Until then, do not end it. Do not claim or assume any permission not listed here; ask with permission_ask when you need something beyond your base tools.",
  ].join("\n");
}

function askResult(result, { capability, requested }) {
  const source = result !== null && typeof result === "object" && !Array.isArray(result) ? result : {};
  const rawStatus = typeof source.status === "string" ? source.status : "";
  const status = STATUSES.includes(rawStatus) ? rawStatus : "error";
  const requestId = typeof source.requestId === "string" ? source.requestId : undefined;
  const kind = typeof source.kind === "string" && KINDS.includes(source.kind) ? source.kind : undefined;
  const stopWhen = typeof source.stopWhen === "string" ? source.stopWhen : undefined;
  const value = {
    status,
    message: permissionMessage(status, { capability, kind, stopWhen, requestId }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(typeof source.grantId === "string" ? { grantId: source.grantId } : {}),
    ...(kind === undefined ? {} : { kind }),
    ...(stopWhen === undefined || stopWhen === "" ? {} : { stopWhen }),
    ...(typeof source.expiresAt === "number" && Number.isFinite(source.expiresAt)
      ? { expiresAt: source.expiresAt }
      : {}),
    ...(capability === undefined ? {} : { capability }),
    ...(requested === undefined ? {} : { requested }),
  };
  return value;
}

function permissionMessage(status, { capability, kind, stopWhen, requestId }) {
  const subject =
    typeof capability === "string" && capability !== ""
      ? `permission for "${capability}"`
      : "the permission request";
  switch (status) {
    case "granted":
      if (kind === "paragraph") {
        return `Granted ${subject} as a paragraph grant. stopWhen: ${stopWhen ?? "the human-confirmed condition"}. The obligation is active until you call permission_end with its grantId.`;
      }
      if (kind === "permanent") {
        return `Granted ${subject} as a permanent grant for this cloud conversation.`;
      }
      if (kind === "single") {
        return `Granted ${subject} as a single-use grant; it was consumed by this approval, so use it for this action only.`;
      }
      if (kind === "task") {
        return `Granted ${subject} as a task grant for the current cloud task.`;
      }
      return `Granted ${subject}.`;
    case "pending":
      return `The user has not answered ${subject} yet${
        requestId === undefined ? "" : ` (requestId ${requestId})`
      }. Do not assume permission. Call permission_wait to keep waiting, or proceed without the action.`;
    case "denied":
      return `The user denied ${subject}. Do not perform the action.`;
    case "expired":
      return `${subject} expired without a grant. Do not perform the action; ask again if it is still needed.`;
    case "cancelled":
      return `${subject} was cancelled without a grant. Do not perform the action.`;
    case "consumed":
      return `The single-use ${subject} was already consumed. Do not reuse it; ask again if needed.`;
    case "revoked":
      return `${subject} was revoked. Do not perform the action.`;
    default:
      return `${subject} returned an unrecognized status; treat it as not granted.`;
  }
}

function objectArg(value, label = "arguments") {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
}

function textArg(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  return value;
}

function positiveNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function nonNegativeNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function renderResult(_args, value) {
  return [{ type: TEXT_BLOCK, text: JSON.stringify(value, null, 2) }];
}

function objectSchema(properties, required) {
  return { type: "object", properties, required, additionalProperties: false };
}

const RESULT_SCHEMA = objectSchema(
  {
    status: { type: "string", enum: STATUSES },
    message: { type: "string" },
    capability: { type: "string" },
    requested: { type: "string", enum: KINDS },
    requestId: { type: "string" },
    grantId: { type: "string" },
    kind: { type: "string", enum: KINDS },
    stopWhen: { type: "string" },
    expiresAt: { type: "number" },
  },
  ["status", "message"],
);

export { apply, inject, name };
