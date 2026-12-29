/**
 * Model tools for owner-controlled client-agent updates.
 *
 * These tools are the tool-first replacement for the 0.2.5 owner update UI/CLI. They deliberately
 * sit on top of the existing gateway stores instead of carrying their own state:
 *
 *   - the verified release catalog, update jobs, and append-only audit come from SqliteUpdateStore;
 *   - device identity/capabilities come from SqliteDeviceStore;
 *   - every job validation (official catalog target, auto-capable device, no downgrade, active-job
 *     drain, audit) is the same code the owner HTTP route uses.
 *
 * Mutating tools are gated by a `tools/pre-execute` ask, like the workspace trust-root tools. The
 * DSH approval seam turns that ask into an owner approval box; without an answerer or an agent the
 * seam fails closed, so the tool body never runs. As defense in depth the mutating bodies also
 * require a root owner session: subagent/fork/rewind/side children cannot queue or cancel updates
 * even if a caller invokes `execute` directly.
 *
 * @module @astronexus/dsh-plugin-gateway/client-update-tools
 */
import { updateJobAction } from "@astronexus/dsh-domain/executor/update-types.ts";

/** Hard bounds for model-facing output and accepted input. */
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_TEXT = 500;
const MAX_FIELD_NAME = 80;

const RELEASE_FIELDS = [
  "version",
  "tag",
  "channel",
  "packageName",
  "packageSha256",
  "packageSize",
  "manifestSha256",
  "dshCompatibility",
  "dshValidated",
  "dshNode",
  "minimumClientVersion",
  "requiresUpdater",
  "sourceRepository",
  "sourceCommit",
  "sourceRef",
  "signingKeyId",
  "verifiedAt",
];

const JOB_FIELDS = [
  "jobId",
  "agentId",
  "targetVersion",
  "fromVersion",
  "state",
  "action",
  "createdAt",
  "updatedAt",
  "offeredAt",
  "acceptedAt",
  "expiresAt",
  "terminalAt",
  "lastResult",
  "reason",
  "tag",
  "dshCompatibility",
  "minimumClientVersion",
  "requiresUpdater",
  "releaseManifestSha256",
  "requestedBy",
];

const AUDIT_FIELDS = [
  "id",
  "at",
  "actor",
  "actorRole",
  "deviceId",
  "jobId",
  "fromState",
  "toState",
  "outcome",
  "reason",
];

const nullable = (schema) => ({ oneOf: [schema, { type: "null" }] });
const NULLABLE_STRING = nullable({ type: "string" });
const NULLABLE_INTEGER = nullable({ type: "integer" });

/** One bounded string; values the store returns are safe but may be long owner text. */
function bounded(value, max = MAX_TEXT) {
  if (typeof value !== "string") return null;
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** JSON Schema for the safe release view exposed to the model (no URLs, manifest text, or secrets). */
const RELEASE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: RELEASE_FIELDS,
  properties: {
    version: { type: "string" },
    tag: { type: "string" },
    channel: { type: "string" },
    packageName: { type: "string" },
    packageSha256: { type: "string" },
    packageSize: { type: "integer" },
    manifestSha256: { type: "string" },
    dshCompatibility: { type: "string" },
    dshValidated: NULLABLE_STRING,
    dshNode: NULLABLE_STRING,
    minimumClientVersion: { type: "string" },
    requiresUpdater: { type: "boolean" },
    sourceRepository: { type: "string" },
    sourceCommit: { type: "string" },
    sourceRef: { type: "string" },
    signingKeyId: { type: "string" },
    verifiedAt: { type: "integer" },
  },
};

/** JSON Schema for one safe update job (never a report token or token hash). */
const JOB_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: JOB_FIELDS,
  properties: {
    jobId: { type: "string" },
    agentId: { type: "string" },
    targetVersion: { type: "string" },
    fromVersion: NULLABLE_STRING,
    state: { type: "string" },
    action: { type: "string" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
    offeredAt: NULLABLE_INTEGER,
    acceptedAt: NULLABLE_INTEGER,
    expiresAt: { type: "integer" },
    terminalAt: NULLABLE_INTEGER,
    lastResult: NULLABLE_STRING,
    reason: NULLABLE_STRING,
    tag: NULLABLE_STRING,
    dshCompatibility: NULLABLE_STRING,
    minimumClientVersion: NULLABLE_STRING,
    requiresUpdater: { type: "boolean" },
    releaseManifestSha256: NULLABLE_STRING,
    requestedBy: NULLABLE_STRING,
  },
};

/** JSON Schema for one append-only audit row. */
const AUDIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: AUDIT_FIELDS,
  properties: {
    id: { type: "integer" },
    at: { type: "integer" },
    actor: { type: "string" },
    actorRole: { type: "string" },
    deviceId: NULLABLE_STRING,
    jobId: NULLABLE_STRING,
    fromState: NULLABLE_STRING,
    toState: NULLABLE_STRING,
    outcome: { type: "string" },
    reason: NULLABLE_STRING,
  },
};

/** Safe release view: metadata and hashes only, never a URL/command/profile/manifest body. */
function safeRelease(release) {
  return {
    version: release.version,
    tag: release.tag,
    channel: release.channel,
    packageName: release.packageName,
    packageSha256: release.packageSha256,
    packageSize: release.packageSize,
    manifestSha256: release.manifestSha256,
    dshCompatibility: release.dshCompatibility,
    dshValidated: release.dshValidated,
    dshNode: release.dshNode,
    minimumClientVersion: release.minimumClientVersion,
    requiresUpdater: release.requiresUpdater,
    sourceRepository: release.sourceRepository,
    sourceCommit: release.sourceCommit,
    sourceRef: release.sourceRef,
    signingKeyId: release.signingKeyId,
    verifiedAt: release.verifiedAt,
  };
}

/** Safe job view; the store's job already omits the report token, and this bounds its text fields. */
function safeJob(job) {
  return {
    jobId: job.jobId,
    agentId: job.agentId,
    targetVersion: job.targetVersion,
    fromVersion: job.fromVersion,
    state: job.state,
    action: updateJobAction(job.state),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    offeredAt: job.offeredAt,
    acceptedAt: job.acceptedAt,
    expiresAt: job.expiresAt,
    terminalAt: job.terminalAt,
    lastResult: bounded(job.lastResult),
    reason: bounded(job.reason),
    tag: job.tag,
    dshCompatibility: job.dshCompatibility,
    minimumClientVersion: job.minimumClientVersion,
    requiresUpdater: job.requiresUpdater,
    releaseManifestSha256: job.releaseManifestSha256,
    requestedBy: bounded(job.requestedBy),
  };
}

/** Safe audit view; no report token or hash exists in the audit table. */
function safeAudit(row) {
  return {
    id: row.id,
    at: row.at,
    actor: bounded(row.actor),
    actorRole: row.actorRole,
    deviceId: row.deviceId,
    jobId: row.jobId,
    fromState: row.fromState,
    toState: row.toState,
    outcome: row.outcome,
    reason: bounded(row.reason),
  };
}

/** Reject unexpected input fields before any store mutation; no URL/command/profile/sha256/manifest. */
function onlyFields(args, allowed, toolName) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error(`${toolName} expects an object argument`);
  }
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      const shown = key.length > MAX_FIELD_NAME ? `${key.slice(0, MAX_FIELD_NAME)}…` : key;
      throw new Error(
        `unexpected field "${shown}" for ${toolName}; it accepts only ${allowed.join(", ")}`,
      );
    }
  }
}

function requiredText(args, field, max = MAX_TEXT) {
  const value = args[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Error(`${field} is too long`);
  return trimmed;
}

function optionalText(args, field, max = MAX_TEXT) {
  if (args[field] === undefined) return undefined;
  if (typeof args[field] !== "string") throw new Error(`${field} must be a string`);
  const trimmed = args[field].trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > max) throw new Error(`${field} is too long`);
  return trimmed;
}

function limitOf(args) {
  if (args.limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return args.limit;
}

/** Read the session header (or a bare session object) without assuming a DSH-only class. */
function headerOf(session) {
  if (session === null || typeof session !== "object") return undefined;
  if (session.header !== null && typeof session.header === "object") return session.header;
  return session;
}

/**
 * Why this execution cannot perform a root-only update operation, or undefined when it can.
 *
 * DSH always gives a tool call its `exec.agent` and `exec.agent.session`; child sessions carry
 * `parentSession`, `origin` (subagent/side/rewind), `isSeeded`, or a positive `delegationDepth`.
 * Missing agent/session metadata is refused rather than guessed.
 * @param exec - tool execution context.
 * @returns a model-facing refusal reason, or undefined for a root session.
 */
export function rootSessionRefusal(exec) {
  const agent = exec && typeof exec === "object" ? exec.agent : undefined;
  if (agent === null || typeof agent !== "object") {
    return "client update tools require the owner root session; no active agent session is available";
  }
  const session = agent.session;
  if (session === null || typeof session !== "object") {
    return "client update tools require the owner root session; the session is unavailable";
  }
  const header = headerOf(session);
  if (header === undefined) {
    return "client update tools require the owner root session; the session header is unavailable";
  }
  const parent = typeof header.parentSession === "string" ? header.parentSession.trim() : "";
  if (parent !== "") {
    return "client update tools require the owner root session; child sessions cannot update or cancel devices";
  }
  if (header.isSeeded === true) {
    return "client update tools require the owner root session; fork/child sessions cannot update or cancel devices";
  }
  if (typeof header.origin === "string" && header.origin !== "") {
    return "client update tools require the owner root session; subagent, side, and rewind sessions cannot update or cancel devices";
  }
  if (Number(header.delegationDepth) > 0) {
    return "client update tools require the owner root session; delegated child sessions cannot update or cancel devices";
  }
  return undefined;
}

function requireRoot(exec) {
  const refusal = rootSessionRefusal(exec);
  if (refusal !== undefined) throw new Error(refusal);
}

function approvalArg(value, fallback) {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 200) : fallback;
}

/**
 * Owner-approval decision for the two mutating update tools.
 *
 * The DSH pipeline resolves `ask` through the approval service: `allowed-once` runs the body,
 * every other outcome (including no answerer or no agent) denies before the body. Read-only
 * update tools are not gated.
 * @param exec - `tools/pre-execute` input.
 * @returns an ask decision for client_update/client_update_cancel, else undefined.
 */
export function clientUpdateApproval(exec) {
  const name = typeof exec?.name === "string" ? exec.name : "";
  const args = exec?.arguments !== null && typeof exec?.arguments === "object" ? exec.arguments : {};
  if (name === "client_update") {
    const agentId = approvalArg(args.agentId, "(device)");
    const targetVersion = approvalArg(args.targetVersion, "(version)");
    return {
      kind: "ask",
      reason: `approve updating client agent on device ${agentId} to ${targetVersion} from the verified official catalog; the device drains new tasks until the job finishes`,
      displayReason: {
        en: `Update client agent on ${agentId} to ${targetVersion}? The device will stop claiming new tasks until the update finishes.`,
        zh: `允许把设备 ${agentId} 的 client-agent 升级到 ${targetVersion} 吗？升级完成前该设备会暂停领取新任务。`,
      },
    };
  }
  if (name === "client_update_cancel") {
    const jobId = approvalArg(args.jobId, "(job)");
    const reason = approvalArg(args.reason, "");
    const suffix = reason === "" ? "" : ` with reason "${reason}"`;
    return {
      kind: "ask",
      reason: `approve cancelling update job ${jobId}${suffix}`,
      displayReason: {
        en: `Cancel update job ${jobId}${suffix}? Only jobs not yet accepted by the device can be cancelled.`,
        zh: `允许取消升级任务 ${jobId}${reason === "" ? "" : `（原因：${reason}）`} 吗？只有设备尚未接受的任务可以取消。`,
      },
    };
  }
  return undefined;
}

/**
 * Build the five model tool definitions. The caller supplies the same stores the owner route uses.
 * @param options - gateway stores and clock.
 * @returns tool definitions ready for `ctx.tools.register`.
 */
export function clientUpdateTools({ updateStore, deviceStore, clock }) {
  const now = () => (typeof clock === "function" ? clock() : Date.now());

  return [
    {
      name: "client_release_list",
      description:
        "List the verified official client-agent release catalog. Read-only and does not need owner approval. Only versions from this catalog can be installed by client_update; URLs, commands, profiles, hashes, and manifests are never accepted from the model.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          limit: {
            type: "integer",
            description: `Maximum releases to return, 1-${MAX_LIMIT}. Defaults to ${DEFAULT_LIMIT}.`,
          },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["releases", "refreshedAt", "total", "truncated"],
          properties: {
            releases: { type: "array", items: RELEASE_SCHEMA },
            refreshedAt: NULLABLE_INTEGER,
            total: { type: "integer" },
            truncated: { type: "boolean" },
          },
        },
        render: (_args, value) => [
          {
            type: "text",
            text:
              value.releases.length === 0
                ? "The verified client-agent release catalog is empty; an owner must refresh it before any update can be queued."
                : `Verified client-agent releases: ${value.releases.map((release) => release.version).join(", ")}${value.truncated ? " (truncated)" : ""}`,
          },
        ],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        onlyFields(args, ["limit"], "client_release_list");
        const limit = limitOf(args);
        const releases = updateStore.listReleases();
        const page = releases.slice(0, limit).map(safeRelease);
        return {
          releases: page,
          refreshedAt: updateStore.catalogRefreshedAt(),
          total: releases.length,
          truncated: releases.length > page.length,
        };
      },
    },
    {
      name: "client_update_status",
      description:
        "Show safe client-agent update job status. Read-only and does not need owner approval. Filter by jobId or agentId, or list recent jobs; no report token or secret is returned.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          jobId: { type: "string", description: "Show one update job by id." },
          agentId: { type: "string", description: "Show jobs for one device, newest first." },
          limit: {
            type: "integer",
            description: `Maximum jobs to return, 1-${MAX_LIMIT}. Defaults to ${DEFAULT_LIMIT}.`,
          },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["jobs", "job", "count", "truncated", "found"],
          properties: {
            jobs: { type: "array", items: JOB_SCHEMA },
            job: nullable(JOB_SCHEMA),
            count: { type: "integer" },
            truncated: { type: "boolean" },
            found: { type: "boolean" },
          },
        },
        render: (_args, value) => [
          {
            type: "text",
            text:
              value.jobs.length === 0
                ? "No client-agent update jobs matched."
                : `Client-agent update jobs: ${value.jobs.map((job) => `${job.jobId} ${job.agentId} ${job.state}`).join("; ")}${value.truncated ? " (truncated)" : ""}`,
          },
        ],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        onlyFields(args, ["jobId", "agentId", "limit"], "client_update_status");
        const jobId = optionalText(args, "jobId", 200);
        const agentId = optionalText(args, "agentId", 200);
        if (jobId !== undefined && agentId !== undefined) {
          throw new Error("pass either jobId or agentId, not both");
        }
        const limit = limitOf(args);
        const time = now();
        if (jobId !== undefined) {
          const job = updateStore.getJob(jobId, time);
          const jobs = job === undefined ? [] : [safeJob(job)];
          return {
            jobs,
            job: jobs[0] ?? null,
            count: jobs.length,
            truncated: false,
            found: job !== undefined,
          };
        }
        if (agentId !== undefined) {
          const found = updateStore.listJobs(time, { agentId, limit: limit + 1 });
          const page = found.slice(0, limit).map(safeJob);
          return {
            jobs: page,
            job: page[0] ?? null,
            count: page.length,
            truncated: found.length > page.length,
            found: page.length > 0,
          };
        }
        const found = updateStore.listJobs(time, { limit: limit + 1 });
        const page = found.slice(0, limit).map(safeJob);
        return {
          jobs: page,
          job: null,
          count: page.length,
          truncated: found.length > page.length,
          found: page.length > 0,
        };
      },
    },
    {
      name: "client_update_audit",
      description:
        "Show the append-only client-agent update audit. Read-only and does not need owner approval. Filter by agentId or jobId; refusals and transitions are included. No report token or secret is returned.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          agentId: { type: "string", description: "Show audit rows for one device." },
          jobId: { type: "string", description: "Show audit rows for one update job." },
          limit: {
            type: "integer",
            description: `Maximum audit rows to return, 1-${MAX_LIMIT}. Defaults to ${DEFAULT_LIMIT}.`,
          },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["audit", "count", "truncated"],
          properties: {
            audit: { type: "array", items: AUDIT_SCHEMA },
            count: { type: "integer" },
            truncated: { type: "boolean" },
          },
        },
        render: (_args, value) => [
          {
            type: "text",
            text:
              value.audit.length === 0
                ? "No client-agent update audit rows matched."
                : `Client-agent update audit: ${value.audit.length} row(s), newest first${value.truncated ? " (truncated)" : ""}`,
          },
        ],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        onlyFields(args, ["agentId", "jobId", "limit"], "client_update_audit");
        const agentId = optionalText(args, "agentId", 200);
        const jobId = optionalText(args, "jobId", 200);
        const limit = limitOf(args);
        const found = updateStore.listAudit({
          ...(agentId === undefined ? {} : { agentId }),
          ...(jobId === undefined ? {} : { jobId }),
          limit: limit + 1,
        });
        const page = found.slice(0, limit).map(safeAudit);
        return {
          audit: page,
          count: page.length,
          truncated: found.length > page.length,
        };
      },
    },
    {
      name: "client_update",
      description:
        "Queue a client-agent update from the verified official release catalog. The owner must approve this in the approval box; the model cannot self-approve and a headless/no-answerer host refuses. Requires the owner root session and an auto-updatable device. Only agentId and targetVersion are accepted; URL, command, profile, sha256, and manifest fields are rejected. The existing update backend validates the target and drains new task claims while the job is active; a running task lease delays the offer.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["agentId", "targetVersion"],
        properties: {
          agentId: { type: "string", description: "Device id to update." },
          targetVersion: {
            type: "string",
            description: "Exact stable version from client_release_list; no URL or manifest.",
          },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["job"],
          properties: { job: JOB_SCHEMA },
        },
        render: (_args, value) => [
          {
            type: "text",
            text: `Queued client update ${value.job.jobId} for ${value.job.agentId}: ${value.job.fromVersion ?? "unknown"} -> ${value.job.targetVersion} (${value.job.state})`,
          },
        ],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        onlyFields(args, ["agentId", "targetVersion"], "client_update");
        requireRoot(exec);
        const agentId = requiredText(args, "agentId", 200);
        const targetVersion = requiredText(args, "targetVersion", 100);
        const time = now();
        const device = deviceStore.getDevice(agentId, time);
        if (device === undefined) throw new Error("device not found");
        const job = updateStore.requestUpdate({
          actor: "owner",
          device: {
            agentId: device.agentId,
            kind: device.kind,
            status: device.status,
            version: device.version,
            dshVersion: device.dshVersion,
            declared: device.declared,
          },
          targetVersion,
          now: time,
        });
        return { job: safeJob(job) };
      },
    },
    {
      name: "client_update_cancel",
      description:
        "Cancel a client-agent update job that the device has not yet accepted. The owner must approve this in the approval box; the model cannot self-approve and a headless/no-answerer host refuses. Requires the owner root session. Only jobId and an optional reason are accepted; accepted/terminal jobs are refused and the attempt is audited.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["jobId"],
        properties: {
          jobId: { type: "string", description: "Update job id to cancel." },
          reason: { type: "string", description: "Optional owner-facing cancellation reason." },
        },
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["job"],
          properties: { job: JOB_SCHEMA },
        },
        render: (_args, value) => [
          {
            type: "text",
            text: `Client update job ${value.job.jobId} is now ${value.job.state}`,
          },
        ],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        onlyFields(args, ["jobId", "reason"], "client_update_cancel");
        requireRoot(exec);
        const jobId = requiredText(args, "jobId", 200);
        const reason = optionalText(args, "reason", MAX_TEXT) ?? "owner cancelled update";
        const job = updateStore.cancel(jobId, "owner", reason, now());
        return { job: safeJob(job) };
      },
    },
  ];
}
