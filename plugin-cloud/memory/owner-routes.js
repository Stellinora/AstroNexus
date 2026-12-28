/**
 * Owner-only HTTP routes for memory/experience/episode export and soft delete.
 *
 * Routes are registered on the cloud web server with required authentication; the handler
 * additionally requires the owner principal. Device tokens and anonymous callers are refused.
 *
 * @module @astronexus/dsh-plugin-memory/owner-routes
 */
import { MAX_BODY_BYTES } from "@astronexus/dsh-domain/executor/protocol.ts";

export const MEMORY_OWNER_PATH = "/_astronexus/memory";
const DEFAULT_EXPORT_LIMIT = 50;
const MAX_EXPORT_LIMIT = 500;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_BACKFILL_LIMIT = 100;
const MAX_FORGET_REASON_CHARS = 500;
const OWNER_ACTOR = "owner";

class RouteError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function splitRoute(url) {
  const raw = typeof url === "string" ? url : "";
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const search = queryAt === -1 ? "" : raw.slice(queryAt + 1);
  if (pathname === MEMORY_OWNER_PATH) return { tail: "", query: new URLSearchParams(search) };
  if (!pathname.startsWith(`${MEMORY_OWNER_PATH}/`)) return undefined;
  return { tail: pathname.slice(MEMORY_OWNER_PATH.length + 1), query: new URLSearchParams(search) };
}

function queryLimit(query) {
  const raw = query.get("limit");
  if (raw === null) return DEFAULT_EXPORT_LIMIT;
  const value = raw.trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new RouteError(400, `limit must be an integer between 1 and ${MAX_EXPORT_LIMIT}`, "INVALID_QUERY");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_EXPORT_LIMIT) {
    throw new RouteError(400, `limit must be an integer between 1 and ${MAX_EXPORT_LIMIT}`, "INVALID_QUERY");
  }
  return parsed;
}

function queryListLimit(query) {
  const raw = query.get("limit");
  if (raw === null) return DEFAULT_LIST_LIMIT;
  const value = raw.trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new RouteError(
      400,
      `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      "INVALID_QUERY",
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_LIST_LIMIT) {
    throw new RouteError(
      400,
      `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
      "INVALID_QUERY",
    );
  }
  return parsed;
}

function queryBeforeId(query) {
  const raw = query.get("beforeId");
  if (raw === null) return undefined;
  const value = raw.trim();
  if (!/^[0-9]+$/.test(value)) {
    throw new RouteError(400, "beforeId must be a positive integer", "INVALID_QUERY");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new RouteError(400, "beforeId must be a positive integer", "INVALID_QUERY");
  }
  return parsed;
}

function queryProjectId(query) {
  const raw = query.get("projectId");
  if (raw === null) return undefined;
  const value = raw.trim();
  return value === "" ? undefined : value;
}

function queryAllDomains(query) {
  const raw = query.get("allDomains");
  if (raw === null) return false;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new RouteError(400, "allDomains must be true/false or 1/0", "INVALID_QUERY");
}

function queryDomainScope(query) {
  const raw = query.get("domainId");
  const domainId = raw === null || raw.trim() === "" ? undefined : raw.trim();
  const allDomains = queryAllDomains(query);
  if (allDomains && domainId !== undefined) {
    throw new RouteError(400, "domainId and allDomains cannot be combined", "INVALID_QUERY");
  }
  return {
    ...(domainId === undefined ? {} : { domainId }),
    ...(allDomains ? { allDomains: true } : {}),
  };
}

function bodyAllDomains(input) {
  const value = input.allDomains;
  if (value === undefined || value === null) return false;
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  throw new RouteError(400, "allDomains must be a boolean", "INVALID_BODY");
}

function bodyDomainScope(input) {
  const raw = input.domainId;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new RouteError(400, "domainId must be a non-empty string", "INVALID_BODY");
    }
  }
  const domainId = raw === undefined || raw === null ? undefined : raw.trim();
  const allDomains = bodyAllDomains(input);
  if (allDomains && domainId !== undefined) {
    throw new RouteError(400, "domainId and allDomains cannot be combined", "INVALID_BODY");
  }
  return {
    ...(domainId === undefined ? {} : { domainId }),
    ...(allDomains ? { allDomains: true } : {}),
  };
}

function scopeQuery(scope) {
  if (scope.allDomains === true) return { allDomains: true };
  if (scope.domainId !== undefined) return { domainId: scope.domainId };
  return {};
}

function defaultDomainOf(value) {
  if (typeof value === "function") {
    const resolved = value();
    if (typeof resolved === "string" && resolved.trim() !== "") return resolved.trim();
    return "default";
  }
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "default";
}

function isCrossDomainScope(scope, defaultDomainId) {
  if (scope.allDomains === true) return true;
  return scope.domainId !== undefined && scope.domainId !== defaultDomainId;
}

function queryIncludeForgotten(query) {
  const raw = query.get("includeForgotten");
  if (raw === null) return false;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new RouteError(
    400,
    "includeForgotten must be true/false or 1/0",
    "INVALID_QUERY",
  );
}

async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new RouteError(413, "payload too large", "PAYLOAD_TOO_LARGE");
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RouteError(400, "invalid json", "INVALID_JSON");
  }
}

function recordOf(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RouteError(400, "body must be a JSON object", "INVALID_BODY");
  }
  return value;
}

function backfillOptions(input) {
  const options = {};
  const scope = bodyDomainScope(input);
  if (scope.domainId !== undefined) options.domainId = scope.domainId;
  if (scope.allDomains === true) options.allDomains = true;
  if (input.limit !== undefined) {
    const limit = input.limit;
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_BACKFILL_LIMIT
    ) {
      throw new RouteError(
        400,
        `limit must be an integer between 1 and ${MAX_BACKFILL_LIMIT}`,
        "INVALID_BODY",
      );
    }
    options.limit = limit;
  }
  if (input.sinceMs !== undefined) {
    const sinceMs = input.sinceMs;
    if (typeof sinceMs !== "number" || !Number.isFinite(sinceMs) || sinceMs < 0) {
      throw new RouteError(400, "sinceMs must be a non-negative number", "INVALID_BODY");
    }
    options.sinceMs = sinceMs;
  }
  if (input.sessionIds !== undefined) {
    const values = input.sessionIds;
    if (!Array.isArray(values)) {
      throw new RouteError(400, "sessionIds must be an array of non-empty strings", "INVALID_BODY");
    }
    const ids = [];
    for (const value of values) {
      if (typeof value !== "string" || value.trim() === "") {
        throw new RouteError(
          400,
          "sessionIds must be an array of non-empty strings",
          "INVALID_BODY",
        );
      }
      ids.push(value.trim());
    }
    if (ids.length > MAX_BACKFILL_LIMIT) {
      throw new RouteError(
        400,
        `sessionIds must contain at most ${MAX_BACKFILL_LIMIT} ids`,
        "INVALID_BODY",
      );
    }
    options.sessionIds = [...new Set(ids)];
  }
  return options;
}

function requiredText(input, field) {
  const value = input[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new RouteError(400, `${field} is required`, "INVALID_BODY");
  }
  return value.trim();
}

function requiredEpisodeId(input) {
  const value = input.episodeId;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new RouteError(400, "episodeId must be a positive integer", "INVALID_BODY");
  }
  return value;
}

function optionalText(input, field) {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new RouteError(400, `${field} must be a non-empty string`, "INVALID_BODY");
  }
  return value.trim();
}

async function collectJsonl(iterable, limit) {
  const lines = [];
  for await (const line of iterable) {
    const text = String(line).trim();
    if (text === "") continue;
    lines.push(text);
    if (lines.length >= limit) break;
  }
  return lines;
}

export function createOwnerHandler({
  store,
  experience,
  episodes,
  backfill,
  audit,
  defaultDomainId,
}) {
  const recordAudit = (entry) => {
    if (typeof audit !== "function") return;
    try {
      audit(entry);
    } catch {
      // The forget has already been decided; an audit failure must not rewrite the response.
    }
  };

  async function exportRoute(res, kind, iterable, projectId, limit, scope, crossDomain) {
    const lines = await collectJsonl(iterable, limit);
    if (crossDomain) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: `${kind}.export`,
        outcome: "ok",
        detail: {
          ...(projectId === undefined ? {} : { projectId }),
          ...scopeQuery(scope),
          lines: lines.length,
          limit,
        },
      });
    }
    sendJson(res, 200, {
      ok: true,
      kind,
      ...(projectId === undefined ? {} : { projectId }),
      ...(scope.allDomains === true
        ? { allDomains: true }
        : scope.domainId === undefined
          ? {}
          : { domainId: scope.domainId }),
      lines: lines.length,
      jsonl: lines.join("\n"),
    });
  }

  async function forgetMemory(req, res) {
    const input = recordOf(await readJson(req));
    const memoryId = requiredText(input, "memoryId");
    // Memory events have no reason column; accept and validate the optional field for API symmetry.
    optionalText(input, "reason");
    const scope = bodyDomainScope(input);
    const defaultDomain = defaultDomainOf(defaultDomainId);
    const crossDomain = isCrossDomainScope(scope, defaultDomain);
    const current = await store.get(memoryId, {
      ...(scope.allDomains === true ? { allDomains: true } : { domainId: scope.domainId ?? defaultDomain }),
    });
    if (current === undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "memory.forget",
        outcome: "denied",
        reason: `memory not found: ${memoryId}`,
        detail: { memoryId, ...scopeQuery(scope), crossDomain },
      });
      throw new RouteError(404, `memory not found: ${memoryId}`, "MEMORY_NOT_FOUND");
    }
    if (current.lifecycle === "soft_deleted") {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "memory.forget",
        outcome: "conflict",
        reason: `memory already deleted: ${memoryId}`,
        detail: {
          memoryId,
          domainId: current.domainId,
          ...scopeQuery(scope),
          crossDomain,
        },
      });
      throw new RouteError(409, `memory already deleted: ${memoryId}`, "MEMORY_ALREADY_DELETED");
    }
    const event = await store.transition(memoryId, "soft_deleted", {
      domainId: current.domainId,
    });
    recordAudit({
      actor: OWNER_ACTOR,
      action: "memory.forget",
      outcome: "ok",
      detail: {
        memoryId,
        domainId: current.domainId,
        ...scopeQuery(scope),
        crossDomain,
      },
    });
    sendJson(res, 200, {
      ok: true,
      memoryId: event.memoryId,
      eventId: event.eventId,
      lifecycle: event.lifecycle,
    });
  }

  async function forgetExperience(req, res) {
    const input = recordOf(await readJson(req));
    const experienceId = requiredText(input, "experienceId");
    const reason = optionalText(input, "reason");
    const scope = bodyDomainScope(input);
    const defaultDomain = defaultDomainOf(defaultDomainId);
    const crossDomain = isCrossDomainScope(scope, defaultDomain);
    const current = await experience.get(experienceId, {
      ...(scope.allDomains === true ? { allDomains: true } : { domainId: scope.domainId ?? defaultDomain }),
    });
    if (current === undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "experience.forget",
        outcome: "denied",
        reason: `experience not found: ${experienceId}`,
        detail: { experienceId, ...scopeQuery(scope), crossDomain },
      });
      throw new RouteError(404, `experience not found: ${experienceId}`, "EXPERIENCE_NOT_FOUND");
    }
    if (current.lifecycle === "soft_deleted") {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "experience.forget",
        outcome: "conflict",
        reason: `experience already deleted: ${experienceId}`,
        detail: {
          experienceId,
          domainId: current.domainId,
          ...scopeQuery(scope),
          crossDomain,
        },
      });
      throw new RouteError(409, `experience already deleted: ${experienceId}`, "EXPERIENCE_ALREADY_DELETED");
    }
    const event = await experience.transition(
      experienceId,
      "soft_deleted",
      { domainId: current.domainId, ...(reason === undefined ? {} : { reason }) },
    );
    recordAudit({
      actor: OWNER_ACTOR,
      action: "experience.forget",
      outcome: "ok",
      detail: {
        experienceId,
        domainId: current.domainId,
        ...scopeQuery(scope),
        crossDomain,
      },
    });
    sendJson(res, 200, {
      ok: true,
      experienceId: event.experienceId,
      eventId: event.eventId,
      lifecycle: event.lifecycle,
      ...(event.reason === null || event.reason === undefined ? {} : { reason: event.reason }),
    });
  }

  async function forgetEpisode(req, res) {
    const input = recordOf(await readJson(req));
    const episodeId = requiredEpisodeId(input);
    const reason = optionalText(input, "reason");
    const scope = bodyDomainScope(input);
    const defaultDomain = defaultDomainOf(defaultDomainId);
    const crossDomain = isCrossDomainScope(scope, defaultDomain);
    if (reason !== undefined && reason.length > MAX_FORGET_REASON_CHARS) {
      throw new RouteError(
        400,
        `reason must be at most ${MAX_FORGET_REASON_CHARS} characters`,
        "INVALID_BODY",
      );
    }
    const current = await episodes.get(episodeId, {
      ...(scope.allDomains === true ? { allDomains: true } : { domainId: scope.domainId ?? defaultDomain }),
    });
    if (current === undefined) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "episode.forget",
        outcome: "denied",
        reason: `episode not found: ${episodeId}`,
        detail: { episodeId, ...scopeQuery(scope), crossDomain },
      });
      throw new RouteError(404, `episode not found: ${episodeId}`, "EPISODE_NOT_FOUND");
    }
    if (current.lifecycle === "soft_deleted") {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "episode.forget",
        sessionId: current.sessionId,
        outcome: "conflict",
        reason: `episode already deleted: ${episodeId}`,
        detail: { episodeId, domainId: current.domainId, ...scopeQuery(scope), crossDomain },
      });
      throw new RouteError(
        409,
        `episode already deleted: ${episodeId}`,
        "EPISODE_ALREADY_DELETED",
      );
    }
    let result;
    try {
      result = await episodes.forget(episodeId, {
        domainId: current.domainId,
        ...(reason === undefined ? {} : { reason }),
      });
    } catch (error) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "episode.forget",
        sessionId: current.sessionId,
        outcome: "error",
        reason: error instanceof Error ? error.message : "episode forget failed",
        detail: { episodeId, domainId: current.domainId, ...scopeQuery(scope), crossDomain },
      });
      throw error;
    }
    if (result.alreadyForgotten) {
      recordAudit({
        actor: OWNER_ACTOR,
        action: "episode.forget",
        sessionId: current.sessionId,
        outcome: "conflict",
        reason: `episode already deleted: ${episodeId}`,
        detail: { episodeId, domainId: current.domainId, ...scopeQuery(scope), crossDomain },
      });
      throw new RouteError(
        409,
        `episode already deleted: ${episodeId}`,
        "EPISODE_ALREADY_DELETED",
      );
    }
    recordAudit({
      actor: OWNER_ACTOR,
      action: "episode.forget",
      sessionId: current.sessionId,
      outcome: "ok",
      ...(reason === undefined ? {} : { reason }),
      detail: {
        episodeId,
        domainId: current.domainId,
        ...scopeQuery(scope),
        crossDomain,
        turn: current.turn,
        reflected: current.reflectedAt !== null,
        transcriptMessages: current.transcript.length,
        transcriptBytes: Buffer.byteLength(JSON.stringify(current.transcript)),
      },
    });
    const episode = result.episode;
    sendJson(res, 200, {
      ok: true,
      episodeId: episode.episodeId,
      lifecycle: episode.lifecycle,
      forgottenAt: episode.forgottenAt,
      ...(episode.forgottenReason === null ? {} : { reason: episode.forgottenReason }),
    });
  }

  return async (req, res, peer) => {
    try {
      if (peer?.principal?.kind !== "owner") {
        sendJson(res, 403, { ok: false, error: { message: "owner access required", code: "FORBIDDEN" } });
        return;
      }
      const route = splitRoute(req.url);
      if (route === undefined || route.tail === "") {
        sendJson(res, 404, { ok: false, error: { message: "unknown route", code: "NOT_FOUND" } });
        return;
      }
      const method = String(req.method ?? "GET").toUpperCase();
      switch (route.tail) {
        case "export":
        case "experience/export":
        case "episode/export": {
          if (method !== "GET") {
            res.setHeader?.("allow", "GET");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          const limit = queryLimit(route.query);
          const projectId = queryProjectId(route.query);
          const scope = queryDomainScope(route.query);
          const defaultDomain = defaultDomainOf(defaultDomainId);
          const crossDomain = isCrossDomainScope(scope, defaultDomain);
          const query = {
            ...(projectId === undefined ? {} : { projectId }),
            ...(scope.allDomains === true
              ? { allDomains: true }
              : { domainId: scope.domainId ?? defaultDomain }),
          };
          const includeForgotten =
            route.tail === "episode/export" ? queryIncludeForgotten(route.query) : false;
          if (route.tail === "export") {
            await exportRoute(
              res,
              "memory",
              store.exportJsonl(query),
              projectId,
              limit,
              scope,
              crossDomain,
            );
          } else if (route.tail === "experience/export") {
            await exportRoute(
              res,
              "experience",
              experience.exportJsonl(query),
              projectId,
              limit,
              scope,
              crossDomain,
            );
          } else {
            const episodeQuery = {
              ...(projectId === undefined ? {} : { projectId }),
              ...(includeForgotten ? { includeForgotten: true } : {}),
              ...(scope.allDomains === true
                ? { allDomains: true }
                : { domainId: scope.domainId ?? defaultDomain }),
            };
            await exportRoute(
              res,
              "episode",
              episodes.exportJsonl(episodeQuery),
              projectId,
              limit,
              scope,
              crossDomain,
            );
          }
          return;
        }
        case "episode/list": {
          if (method !== "GET") {
            res.setHeader?.("allow", "GET");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          const limit = queryListLimit(route.query);
          const beforeId = queryBeforeId(route.query);
          const projectId = queryProjectId(route.query);
          const includeForgotten = queryIncludeForgotten(route.query);
          const scope = queryDomainScope(route.query);
          const defaultDomain = defaultDomainOf(defaultDomainId);
          const page = await episodes.list({
            limit,
            ...(beforeId === undefined ? {} : { beforeId }),
            ...(projectId === undefined ? {} : { projectId }),
            ...(includeForgotten ? { includeForgotten: true } : {}),
            ...(scope.allDomains === true
              ? { allDomains: true }
              : { domainId: scope.domainId ?? defaultDomain }),
          });
          sendJson(res, 200, {
            ok: true,
            episodes: page.episodes,
            nextBeforeId: page.nextBeforeId,
          });
          return;
        }
        case "forget": {
          if (method !== "POST") {
            res.setHeader?.("allow", "POST");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          await forgetMemory(req, res);
          return;
        }
        case "experience/forget": {
          if (method !== "POST") {
            res.setHeader?.("allow", "POST");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          await forgetExperience(req, res);
          return;
        }
        case "episode/forget": {
          if (method !== "POST") {
            res.setHeader?.("allow", "POST");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          await forgetEpisode(req, res);
          return;
        }
        case "backfill": {
          if (method !== "POST") {
            res.setHeader?.("allow", "POST");
            sendJson(res, 405, { ok: false, error: { message: "method not allowed", code: "METHOD_NOT_ALLOWED" } });
            return;
          }
          const input = recordOf(await readJson(req));
          const options = backfillOptions(input);
          if (typeof backfill !== "function") {
            throw new RouteError(503, "session backfill is unavailable", "BACKFILL_UNAVAILABLE");
          }
          let stats;
          try {
            stats = await backfill(options);
          } catch (error) {
            if (error?.code === "BACKFILL_UNAVAILABLE") {
              throw new RouteError(
                503,
                "session query/persistence service is unavailable",
                "BACKFILL_UNAVAILABLE",
              );
            }
            throw error;
          }
          sendJson(res, 200, { ok: true, ...stats });
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: { message: "unknown route", code: "NOT_FOUND" } });
      }
    } catch (error) {
      if (error instanceof RouteError) {
        sendJson(res, error.status, { ok: false, error: { message: error.message, code: error.code } });
        return;
      }
      sendJson(res, 500, { ok: false, error: { message: "internal error", code: "INTERNAL_ERROR" } });
    }
  };
}

export function installMemoryOwnerRoutes(
  ctx,
  { store, experience, episodes, backfill, audit, defaultDomainId },
) {
  const install = (host) => {
    const webServer =
      host?.webServer ??
      (typeof ctx.get === "function" ? ctx.get("webServer") : undefined);
    if (!webServer || typeof webServer.register !== "function") return;
    const handler = createOwnerHandler({
      store,
      experience,
      episodes,
      backfill,
      audit,
      defaultDomainId,
    });
    const dispose = webServer.register({
      kind: "prefix",
      path: MEMORY_OWNER_PATH,
      auth: "required",
      handler,
    });
    if (typeof dispose === "function") {
      if (typeof host?.effect === "function") host.effect(() => dispose);
      else if (typeof ctx.effect === "function") ctx.effect(() => dispose);
      else dispose();
    }
  };
  if (typeof ctx.inject === "function") ctx.inject(["webServer"], install);
  else install(ctx);
}
