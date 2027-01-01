/**
 * Owner-only session data operations for the cloud's authoritative conversation store (B3).
 *
 * The only cloud session source is DSH 0.3's native session storage, read through
 * `sessionQuery`/`sessionPersistence` (JSONL or SQLite) rather than a self-built table. This
 * plugin adds no model tools and never edits a session log directly:
 *
 *   - `list`    — read-only inventory (id, title, timestamps, live/persisted, archived);
 *   - `export`  — a lossless JSON document read through DSH's live-preferred session query; a live
 *                 session is flushed through DSH's own durability barrier first;
 *   - `archive`/`unarchive` — DSH's native workspace registry archive flag, reversible, with the
 *                 registry's active-session refusal; the API never stops running work;
 *   - `delete`  — DSH's native session-controller delete: removes one inactive stored session and
 *                 its exclusive artifacts through the authoritative persistence service. A live
 *                 session is refused with 409; the operation is audited;
 *   - `audit`   — the append-only audit rows for the operations above.
 *
 * Every route requires the owner principal (`peer.principal.kind === "owner"`), matching the
 * permission owner API. The route is registered with the web server's required auth, so a device
 * bearer token cannot reach it. Body mutations require `confirm` to equal `sessionId`.
 *
 * Retention default: retain every conversation. This plugin never auto-prunes; archive is a
 * reversible retention state, and deletion is an explicit owner request for an inactive session
 * through DSH 0.3's session controller, never by touching artifacts or backend indexes directly.
 *
 * @module @astronexus/dsh-plugin-session-ops
 */
import { homedir } from "node:os";
import { join } from "node:path";

import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";
import { serializeSessionExport } from "@astronexus/dsh-domain/session-ops/export.ts";

import {
  HttpError,
  methodNotAllowed,
  optionalTextField,
  optionalQueryField,
  queryField,
  queryLimit,
  readJson,
  recordOf,
  sendJson,
  splitRoute,
  textField,
} from "./http.js";

/** Stable Loader identity. */
const name = "astronexus-session-ops";

/** No hard service dependency: webServer and DSH session services are all optional reads. */
const inject = [];

const OWNER_PATH = "/_astronexus/sessions";
const OWNER_ACTOR = "owner";
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;

const SESSION_QUERY_SERVICE = "sessionQuery";
const SESSION_PERSISTENCE_SERVICE = "sessionPersistence";
const SESSIONS_SERVICE = "sessions";
const SESSION_CONTROLLER_SERVICE = "sessionController";
const WORKSPACE_REGISTRY_SERVICE = "workspaceRegistry";

/**
 * @param ctx - plugin context.
 * @param config - `{ dbPath?, now?, maxBodyBytes?, debug? }`. The audit table lives in the same
 *   `memory.db` the B6/B7 backup snapshots with SQLite's online backup API.
 */
function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = config.dbPath || join(home, "memory", "memory.db");
  const clock = typeof config.now === "function" ? config.now : () => Date.now();
  const maxBodyBytes = positiveNumber(config.maxBodyBytes, MAX_BODY_BYTES);
  const debug = config.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-session-ops]", ...args);
  };

  let auditStore;
  const audit = () => {
    if (auditStore === undefined) {
      auditStore = new SqliteSessionOpsAuditStore(dbPath, { now: clock });
    }
    return auditStore;
  };
  const recordAudit = (entry) => {
    try {
      const bindingDetail =
        typeof entry?.sessionId === "string" && entry.sessionId !== ""
          ? sessionBindingDetail(ctx, entry.sessionId)
          : undefined;
      const detail =
        bindingDetail !== undefined
          ? { ...bindingDetail, ...(entry.detail ?? {}) }
          : entry.detail;
      audit().record({
        ...entry,
        ...(detail === undefined ? {} : { detail }),
      });
    } catch (error) {
      // The operation has already happened; an audit failure must be visible but must not
      // rewrite the response into a misleading failure. The debug log names no conversation text.
      log("audit write failed:", error instanceof Error ? error.message : String(error));
    }
  };

  const installOwnerRoutes = (host) => {
    const webServer = host?.webServer ?? readService(ctx, "webServer");
    if (!webServer || typeof webServer.register !== "function") return;
    const handler = createOwnerHandler({
      ctx,
      clock,
      maxBodyBytes,
      listAudit: (options) => audit().list(options),
      recordAudit,
      log,
    });
    const dispose = webServer.register({
      kind: "prefix",
      path: OWNER_PATH,
      // Explicit: the web server's default is required, and a device token must never pass.
      auth: "required",
      handler,
    });
    if (typeof dispose === "function") effect(host, () => dispose);
  };

  effect(ctx, () => () => {
    if (auditStore !== undefined) auditStore.close().catch(() => {});
  });

  // `ctx.inject` is how DSH 0.3 declares optional dependencies; minimal test hosts may omit it.
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], installOwnerRoutes);
  } else {
    installOwnerRoutes(ctx);
  }
}

/** The owner-authenticated HTTP route. */
function createOwnerHandler({ ctx, clock, maxBodyBytes, listAudit, recordAudit, log }) {
  async function exportRoute(res, route) {
    const sessionId = queryField(route.query, "sessionId");
    let text;
    let document;
    try {
      ({ text, document } = await readSessionExport(ctx, sessionId, clock));
    } catch (error) {
      const mapped = mapSessionReadError(error, sessionId);
      recordAudit({
        actor: OWNER_ACTOR,
        action: "export",
        sessionId,
        outcome: mapped.outcome,
        reason: mapped.error.message,
      });
      throw mapped.error;
    }
    recordAudit({
      actor: OWNER_ACTOR,
      action: "export",
      sessionId,
      outcome: "ok",
      detail: {
        format: document.format,
        eventCount: document.eventCount,
        inheritedEventCount: document.inheritedEventCount,
        sha256: document.sha256,
        bytes: Buffer.byteLength(text),
      },
    });
    const filename = exportFilename(sessionId, clock());
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(text),
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, no-store",
    });
    res.end(text);
  }

  async function mutationRoute(req, res, route, action) {
    const input = recordOf(await readJson(req, maxBodyBytes));
    const sessionId = textField(input, "sessionId");
    const confirm = textField(input, "confirm");
    if (confirm !== sessionId) {
      recordAudit({
        actor: OWNER_ACTOR,
        action,
        sessionId,
        outcome: "denied",
        reason: "confirmation mismatch",
      });
      throw new HttpError(
        400,
        "confirm must equal sessionId for this destructive or retention operation",
        "SESSION_CONFIRMATION_REQUIRED",
      );
    }
    if (input.stopActivity === true) {
      recordAudit({
        actor: OWNER_ACTOR,
        action,
        sessionId,
        outcome: "denied",
        reason: "stopActivity is not allowed",
      });
      throw new HttpError(
        400,
        "this API never stops active sessions; archive inactive conversations only",
        "SESSION_STOP_NOT_ALLOWED",
      );
    }
    const reason = optionalTextField(input, "reason");
    if (action === "delete") {
      const controller = readService(ctx, SESSION_CONTROLLER_SERVICE);
      if (controller === undefined || typeof controller.delete !== "function") {
        recordAudit({
          actor: OWNER_ACTOR,
          action,
          sessionId,
          outcome: "error",
          reason: "session controller unavailable",
        });
        throw new HttpError(503, "session delete service is unavailable", "SESSION_OPS_UNAVAILABLE");
      }
      const abort = new AbortController();
      const onClose = () => abort.abort();
      res.once?.("close", onClose);
      try {
        await controller.delete({ sessionId }, abort.signal);
      } catch (error) {
        const mapped = mapDeleteError(error, sessionId);
        recordAudit({
          actor: OWNER_ACTOR,
          action,
          sessionId,
          outcome: mapped.outcome,
          reason: reason ?? mapped.error.message,
          ...(mapped.detail === undefined ? {} : { detail: mapped.detail }),
        });
        throw mapped.error;
      } finally {
        res.removeListener?.("close", onClose);
      }
      recordAudit({
        actor: OWNER_ACTOR,
        action,
        sessionId,
        outcome: "ok",
        ...(reason === undefined ? {} : { reason }),
      });
      sendJson(res, 200, { ok: true, deleted: true });
      return;
    }

    const registry = readService(ctx, WORKSPACE_REGISTRY_SERVICE);
    if (
      registry === undefined ||
      typeof registry.archiveSession !== "function" ||
      typeof registry.unarchiveSession !== "function"
    ) {
      recordAudit({
        actor: OWNER_ACTOR,
        action,
        sessionId,
        outcome: "error",
        reason: "workspace registry unavailable",
      });
      throw new HttpError(503, "session archive service is unavailable", "SESSION_OPS_UNAVAILABLE");
    }
    try {
      if (action === "archive") {
        await registry.archiveSession(sessionId);
      } else {
        await registry.unarchiveSession(sessionId);
      }
    } catch (error) {
      const mapped = mapArchiveError(error);
      recordAudit({
        actor: OWNER_ACTOR,
        action,
        sessionId,
        outcome: mapped.outcome,
        reason: reason ?? mapped.error.message,
        ...(mapped.detail === undefined ? {} : { detail: mapped.detail }),
      });
      throw mapped.error;
    }
    recordAudit({
      actor: OWNER_ACTOR,
      action,
      sessionId,
      outcome: "ok",
      ...(reason === undefined ? {} : { reason }),
    });
    sendJson(res, 200, {
      ok: true,
      sessionId,
      action,
      archived: action === "archive",
    });
  }

  return async (req, res, peer) => {
    try {
      if (peer?.principal?.kind !== "owner") {
        sendJson(res, 403, { ok: false, error: { message: "owner access required" } });
        return;
      }
      const route = splitRoute(req.url, OWNER_PATH);
      if (route === undefined || route.tail === "" || route.tail.includes("/")) {
        sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
        return;
      }
      const method = String(req.method ?? "GET").toUpperCase();
      switch (route.tail) {
        case "list": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const domainId = optionalQueryField(route.query, "domainId");
          const workspaceId = optionalQueryField(route.query, "workspaceId");
          const sessions = await listSessions(ctx, { domainId, workspaceId, log });
          sendJson(res, 200, { ok: true, sessions });
          return;
        }
        case "audit": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          const sessionId = route.query.get("sessionId");
          const limit = queryLimit(route.query, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
          const entries = listAudit({
            ...(sessionId === null || sessionId.trim() === "" ? {} : { sessionId }),
            limit,
          });
          sendJson(res, 200, { ok: true, entries });
          return;
        }
        case "export": {
          if (method !== "GET") return methodNotAllowed(res, "GET");
          await exportRoute(res, route);
          return;
        }
        case "archive":
        case "unarchive":
        case "delete": {
          if (method !== "POST") return methodNotAllowed(res, "POST");
          await mutationRoute(req, res, route, route.tail);
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: { message: "unknown route" } });
      }
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, {
          ok: false,
          error: {
            message: error.message,
            ...(typeof error.code === "string" ? { code: error.code } : {}),
          },
        });
        return;
      }
      if (typeof log === "function") {
        log("session ops route failed:", error instanceof Error ? (error.stack ?? error.message) : String(error));
      }
      // Do not echo unexpected errors: they may contain conversation content or store details.
      sendJson(res, 500, { ok: false, error: { message: "internal error" } });
    }
  };
}

/**
 * Read one complete logical log through DSH's live-preferred session query. A currently live
 * session is flushed through the session store's own durability barrier before the read, exactly
 * as DSH's native export route does.
 */
async function readSessionExport(ctx, sessionId, clock) {
  const query = readService(ctx, SESSION_QUERY_SERVICE);
  if (query === undefined || typeof query.readSession !== "function") {
    throw new HttpError(503, "session query service is unavailable", "SESSION_OPS_UNAVAILABLE");
  }
  const sessions = readService(ctx, SESSIONS_SERVICE);
  const live =
    typeof sessions?.get === "function" ? sessions.get(sessionId) : undefined;
  if (live !== undefined && typeof sessions.flush === "function") {
    await sessions.flush(live);
  }
  let snapshot;
  try {
    snapshot = await query.readSession(sessionId);
  } catch (error) {
    throw error;
  }
  // DSH 0.3's SessionLogSnapshot names the header `session` (see the vendored
  // session-query contract). `header` was an invented test shape, not a host contract.
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    snapshot.session === null ||
    typeof snapshot.session !== "object" ||
    Array.isArray(snapshot.session) ||
    !Array.isArray(snapshot.events)
  ) {
    throw new HttpError(500, "session read returned an invalid snapshot", "SESSION_EXPORT_FAILED");
  }
  const inheritedEventCount = Number(snapshot.inheritedEventCount ?? 0);
  let text;
  let document;
  try {
    text = serializeSessionExport(
      {
        session: snapshot.session,
        inheritedEventCount,
        events: snapshot.events,
      },
      clock(),
    );
    document = JSON.parse(text);
  } catch {
    throw new HttpError(500, "session export could not be serialized", "SESSION_EXPORT_FAILED");
  }
  return { text, document };
}

function mapSessionReadError(error, sessionId) {
  if (error instanceof HttpError) {
    if (error.status === 404) {
      return { error, outcome: "denied" };
    }
    return { error, outcome: "error" };
  }
  if (error?.code === "SESSION_QUERY_SESSION_NOT_FOUND") {
    return {
      error: new HttpError(404, `session "${sessionId}" does not exist`, "SESSION_NOT_FOUND"),
      outcome: "denied",
    };
  }
  return {
    error: new HttpError(500, "session export failed", "SESSION_EXPORT_FAILED"),
    outcome: "error",
  };
}

function mapArchiveError(error) {
  if (error?.name === "WorkspaceActiveSessionError") {
    const kinds = Array.isArray(error.activity)
      ? error.activity
          .map((entry) => (entry && typeof entry.kind === "string" ? entry.kind : ""))
          .filter((kind) => kind !== "")
      : [];
    return {
      error: new HttpError(
        409,
        "session is active; stop its work in the Web UI before archiving",
        "SESSION_ACTIVE",
      ),
      outcome: "conflict",
      ...(kinds.length === 0 ? {} : { detail: { activityKinds: kinds } }),
    };
  }
  if (error?.name === "WorkspaceUnknownSessionError") {
    return {
      error: new HttpError(404, "session does not exist", "SESSION_NOT_FOUND"),
      outcome: "denied",
    };
  }
  return {
    error: new HttpError(500, "session operation failed", "SESSION_OPS_FAILED"),
    outcome: "error",
  };
}

function mapDeleteError(error, sessionId) {
  if (error instanceof HttpError) {
    return { error, outcome: "error" };
  }
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "session/agent-busy" || error?.details?.reason === "SESSION_LIVE") {
    return {
      error: new HttpError(
        409,
        "session is active; stop its work in the Web UI before deleting",
        "SESSION_LIVE",
      ),
      outcome: "conflict",
    };
  }
  if (code === "session/not-found" || error?.name === "SessionPersistenceNotFoundError") {
    return {
      error: new HttpError(404, `session "${sessionId}" does not exist`, "SESSION_NOT_FOUND"),
      outcome: "denied",
    };
  }
  if (
    code === "gateway/internal" &&
    /unavailable|session-persistence/i.test(String(error?.message ?? ""))
  ) {
    return {
      error: new HttpError(503, "session delete service is unavailable", "SESSION_OPS_UNAVAILABLE"),
      outcome: "error",
    };
  }
  return {
    error: new HttpError(500, "session deletion failed", "SESSION_OPS_FAILED"),
    outcome: "error",
  };
}

/** Read-only inventory: only DSH's own session query/persistence and workspace archive set. */
async function listSessions(ctx, options = {}) {
  const domainIdFilter = optionalTextValue(options.domainId);
  const workspaceIdFilter = optionalTextValue(options.workspaceId);
  const log = typeof options.log === "function" ? options.log : () => {};
  const domainService = readService(ctx, "astronexusDomains");
  const identityService =
    domainService === undefined ? readService(ctx, "astronexusIdentity") : undefined;
  const fallbackDomainId =
    domainService !== undefined
      && typeof domainService.defaultDomainId === "string"
      && domainService.defaultDomainId.trim() !== ""
      ? domainService.defaultDomainId.trim()
      : "default";
  const query = readService(ctx, SESSION_QUERY_SERVICE);
  const registry = readService(ctx, WORKSPACE_REGISTRY_SERVICE);
  const workspaceService = readService(ctx, "astronexusWorkspaces");
  const archived = archivedSessionIds(registry);
  let records;
  if (query !== undefined && typeof query.listSessions === "function") {
    try {
      records = await query.listSessions();
    } catch (error) {
      log("session query list failed:", error instanceof Error ? error.message : String(error));
    }
  }
  if (!Array.isArray(records)) {
    const persistence = readService(ctx, SESSION_PERSISTENCE_SERVICE);
    if (persistence === undefined || typeof persistence.list !== "function") {
      throw new HttpError(503, "session store is unavailable", "SESSION_OPS_UNAVAILABLE");
    }
    let snapshots;
    try {
      snapshots = await persistence.list();
    } catch (error) {
      log("session persistence list failed:", error instanceof Error ? error.message : String(error));
      throw new HttpError(503, "session store listing failed", "SESSION_OPS_UNAVAILABLE");
    }
    records = (Array.isArray(snapshots) ? snapshots : []).map((snapshot) => ({
      header: snapshot?.header,
      live: false,
      persisted: true,
      formatStatus: snapshot?.formatStatus,
    }));
    const sessions = readService(ctx, SESSIONS_SERVICE);
    let live = [];
    try {
      live = typeof sessions?.list === "function" ? sessions.list() : [];
    } catch (error) {
      log("live session list failed:", error instanceof Error ? error.message : String(error));
    }
    for (const session of Array.isArray(live) ? live : []) {
      const header = session?.header;
      const id = typeof header?.id === "string" ? header.id : session?.id;
      if (typeof id !== "string") continue;
      const existing = records.find((record) => record?.header?.id === id);
      if (existing !== undefined) {
        existing.live = true;
        existing.persisted = true;
      } else {
        records.push({ header, live: true, persisted: false, formatStatus: "current" });
      }
    }
  }

  const ids = (Array.isArray(records) ? records : [])
    .map((record) => (typeof record?.header?.id === "string" ? record.header.id : ""))
    .filter((id) => id !== "");
  const titles = new Map();
  if (query !== undefined && typeof query.readTitleSnapshots === "function" && ids.length > 0) {
    try {
      const results = await query.readTitleSnapshots(ids);
      if (Array.isArray(results)) {
        for (let index = 0; index < results.length; index += 1) {
          const result = results[index];
          if (result?.status !== "fulfilled") continue;
          // SessionTitleObservation.value.title is a SessionTitleSnapshot object whose
          // `.title` is the text; a bare string is not part of the 0.3 contract.
          const titleSnapshot = result.value?.title;
          if (
            titleSnapshot !== null &&
            typeof titleSnapshot === "object" &&
            typeof titleSnapshot.title === "string" &&
            titleSnapshot.title.trim() !== ""
          ) {
            const resultId =
              typeof result.sessionId === "string" && result.sessionId !== ""
                ? result.sessionId
                : ids[index];
            if (typeof resultId === "string" && resultId !== "") {
              titles.set(resultId, titleSnapshot.title);
            }
          }
        }
      }
    } catch {
      // Titles are an inventory convenience; a title failure must not hide the session list.
    }
  }

  return (Array.isArray(records) ? records : [])
    .map((record) => {
      const header = record?.header ?? {};
      const sessionId = typeof header.id === "string" ? header.id : "";
      const workspaceId = resolveSessionWorkspaceId(workspaceService, sessionId);
      let domainId;
      if (domainService !== undefined) {
        let binding;
        try {
          binding =
            typeof domainService.sessionDomain === "function"
              ? domainService.sessionDomain(sessionId)
              : undefined;
        } catch {
          binding = undefined;
        }
        domainId =
          binding && typeof binding.domainId === "string" ? binding.domainId : null;
      } else if (identityService !== undefined) {
        let snapshot;
        try {
          snapshot =
            typeof identityService.get === "function"
              ? identityService.get({ id: sessionId, header })
              : undefined;
        } catch {
          snapshot = undefined;
        }
        domainId =
          snapshot && typeof snapshot.domainId === "string" ? snapshot.domainId : null;
      } else if (domainIdFilter !== undefined) {
        domainId = fallbackDomainId;
      }
      return {
        sessionId,
        title: titles.get(sessionId) ?? null,
        createdAt: Number.isFinite(header.createdAt) ? header.createdAt : null,
        cwd: typeof header.cwd === "string" ? header.cwd : null,
        archived: archived.has(sessionId),
        live: record?.live === true,
        persisted: record?.persisted !== false,
        formatStatus: typeof record?.formatStatus === "string" ? record.formatStatus : null,
        workspaceId: workspaceId ?? null,
        ...(domainId === undefined ? {} : { domainId }),
      };
    })
    .filter((entry) => entry.sessionId !== "")
    .filter(
      (entry) =>
        domainIdFilter === undefined ||
        (entry.domainId ?? (domainService === undefined ? fallbackDomainId : null)) ===
          domainIdFilter,
    )
    .filter(
      (entry) =>
        workspaceIdFilter === undefined || entry.workspaceId === workspaceIdFilter,
    );
}

/** Read one session's immutable big-workspace id when the workspace service is composed. */
function resolveSessionWorkspaceId(workspaceService, sessionId) {
  if (
    workspaceService === undefined
    || workspaceService === null
    || typeof workspaceService.sessionWorkspace !== "function"
  ) {
    return undefined;
  }
  try {
    const binding = workspaceService.sessionWorkspace(sessionId);
    return binding !== null && typeof binding === "object" && typeof binding.workspaceId === "string"
      ? binding.workspaceId
      : null;
  } catch {
    return null;
  }
}

/**
 * Binding metadata for session-ops audit rows. It is advisory (the audit row itself is the
 * record); a missing service or binding simply omits that axis instead of breaking an operation.
 */
function sessionBindingDetail(ctx, sessionId) {
  const detail = {};
  const workspaceId = resolveSessionWorkspaceId(
    readService(ctx, "astronexusWorkspaces"),
    sessionId,
  );
  if (workspaceId !== undefined) detail.workspaceId = workspaceId;

  const domainService = readService(ctx, "astronexusDomains");
  if (domainService !== undefined && typeof domainService.sessionDomain === "function") {
    try {
      const binding = domainService.sessionDomain(sessionId);
      if (binding !== null && typeof binding === "object" && typeof binding.domainId === "string") {
        detail.domainId = binding.domainId;
      }
    } catch {
      // Omit the advisory axis when the service fails.
    }
    return detail;
  }
  const identity = readService(ctx, "astronexusIdentity");
  if (identity !== undefined && typeof identity.get === "function") {
    try {
      const snapshot = identity.get({ id: sessionId });
      if (snapshot !== null && typeof snapshot === "object" && typeof snapshot.domainId === "string") {
        detail.domainId = snapshot.domainId;
      }
    } catch {
      // Omit the advisory axis when the snapshot fails.
    }
  }
  return detail;
}

function optionalTextValue(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function archivedSessionIds(registry) {
  try {
    const ids = registry?.archivedSessionIds;
    if (!Array.isArray(ids)) return new Set();
    return new Set(ids.filter((id) => typeof id === "string"));
  } catch {
    return new Set();
  }
}

function exportFilename(sessionId, at) {
  const stamp = new Date(at).toISOString().replace(/[:.]/g, "-");
  const safe = String(sessionId).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return `session-${safe}-${stamp}.json`;
}

function readService(host, serviceName) {
  if (host === null || host === undefined) return undefined;
  try {
    if (typeof host.get === "function") {
      const found = host.get(serviceName);
      if (found !== undefined && found !== null) return found;
    }
  } catch {
    // Fall through to property-style hosts.
  }
  try {
    return host[serviceName];
  } catch {
    return undefined;
  }
}

/** Run an effect on hosts that support it; execute now on minimal hosts without `effect`. */
function effect(host, fn) {
  if (host && typeof host.effect === "function") {
    host.effect(fn);
    return;
  }
  fn();
}

function positiveNumber(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

export { apply, inject, name };
