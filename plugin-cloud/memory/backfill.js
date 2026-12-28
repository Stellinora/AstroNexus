/**
 * Historical session backfill for the memory plugin.
 *
 * Reads DSH session history through the host's read-only session services (`sessionQuery`
 * preferred, `sessionPersistence` fallback), replays each session's events through a fresh
 * in-memory event pipeline, and records episodes/facts with the same idempotency keys as live
 * capture. Live buffers are never touched.
 */
import { createMemoryEventPipeline } from "./pipeline.js";

export const DEFAULT_BACKFILL_LIMIT = 20;
export const MAX_BACKFILL_LIMIT = 100;

function unavailable() {
  const error = new Error("session query/persistence service is unavailable");
  error.code = "BACKFILL_UNAVAILABLE";
  error.status = 503;
  return error;
}

function recordHeader(record) {
  if (!record || typeof record !== "object") return {};
  if (record.header && typeof record.header === "object") return record.header;
  if (record.session && typeof record.session === "object") return record.session;
  if (Array.isArray(record.events) === false && typeof record.id === "string") return record;
  return {};
}

function recordId(record) {
  const header = recordHeader(record);
  const id =
    (typeof header.id === "string" && header.id) ||
    (typeof record?.sessionId === "string" && record.sessionId) ||
    (typeof record?.id === "string" && record.id) ||
    "";
  return id;
}

function recordCreatedAt(record) {
  const header = recordHeader(record);
  const value = Number(header.createdAt ?? header.updatedAt ?? record?.createdAt);
  return Number.isFinite(value) ? value : null;
}

async function collectEvents(source) {
  if (!source) return [];
  const collected = [];
  if (Array.isArray(source)) return source;
  if (typeof source[Symbol.asyncIterator] === "function") {
    for await (const item of source) {
      if (Array.isArray(item)) collected.push(...item);
      else if (item && Array.isArray(item.events)) collected.push(...item.events);
      else collected.push(item);
    }
    return collected;
  }
  if (Array.isArray(source.events)) return source.events;
  return [];
}

async function listSessionRecords({ sessionQuery, sessionPersistence }) {
  if (sessionQuery && typeof sessionQuery.listSessions === "function") {
    const records = await sessionQuery.listSessions();
    return Array.isArray(records) ? records : [];
  }
  if (sessionPersistence && typeof sessionPersistence.list === "function") {
    const snapshots = await sessionPersistence.list();
    const list = Array.isArray(snapshots) ? snapshots : [];
    return list.map((snapshot) =>
      snapshot?.header
        ? { ...snapshot, live: false, persisted: true }
        : {
            header: snapshot?.session ?? snapshot?.header ?? snapshot,
            live: false,
            persisted: true,
            formatStatus: snapshot?.formatStatus,
          },
    );
  }
  throw unavailable();
}

async function readSessionEvents(id, { sessionQuery, sessionPersistence }) {
  if (sessionQuery && typeof sessionQuery.readSession === "function") {
    const snapshot = await sessionQuery.readSession(id);
    if (
      snapshot === null ||
      typeof snapshot !== "object" ||
      !Array.isArray(snapshot.events)
    ) {
      throw new Error(`session "${id}" read returned an invalid snapshot`);
    }
    return snapshot.events;
  }
  if (sessionPersistence && typeof sessionPersistence.open === "function") {
    const handle = await sessionPersistence.open(id, "read");
    try {
      const raw = typeof handle?.read === "function" ? await handle.read() : handle;
      return await collectEvents(raw);
    } finally {
      if (handle && typeof handle.close === "function") {
        try {
          await handle.close();
        } catch {
          // The read result is already in hand; a close failure must not hide it.
        }
      }
    }
  }
  throw unavailable();
}

async function loadKnownEpisodeKeys(episodes, domainQuery) {
  const known = new Set();
  const forgotten = new Set();
  if (!episodes || typeof episodes.exportJsonl !== "function") return { known, forgotten };
  try {
    for await (const line of episodes.exportJsonl({
      includeForgotten: true,
      ...(domainQuery ?? {}),
    })) {
      const text = String(line).trim();
      if (text === "") continue;
      try {
        const row = JSON.parse(text);
        if (row && row.sessionId !== undefined && row.turn !== undefined) {
          const key = `${row.sessionId}:${row.turn}`;
          known.add(key);
          if (row.lifecycle === "soft_deleted" || row.forgottenAt != null) {
            forgotten.add(key);
          }
        }
      } catch {
        // Ignore malformed export lines; unique storage still protects against duplicates.
      }
    }
  } catch {
    // Counting may fall back to attempts if the export surface is unavailable.
  }
  return { known, forgotten };
}

/**
 * Backfill memory from persisted DSH sessions.
 *
 * `sessions` counts sessions whose events were replayed, `episodes`/`facts` count only newly
 * created rows, `skipped` counts empty or unreadable sessions, and `errors` counts read or store
 * failures. Re-running is safe: existing episodes and facts are not replaced.
 *
 * @param {object} options
 * @param {object} [options.sessionQuery] DSH session query service (preferred).
 * @param {object} [options.sessionPersistence] DSH session persistence service (fallback).
 * @param {string[]} [options.sessionIds] restrict to these session ids.
 * @param {number} [options.limit] newest N sessions to consider (default 20).
 * @param {number} [options.sinceMs] only sessions created at/after this epoch-ms timestamp.
 * @param {object} options.store memory store.
 * @param {object} options.episodes episode store.
 * @param {string|null} [options.projectId]
 * @param {string} [options.visibility]
 * @param {string} [options.domainId] only backfill sessions bound to this domain.
 * @param {boolean} [options.allDomains] backfill every resolvable domain (owner-only widening).
 * @param {(sessionId: string) => string|undefined} [options.resolveSessionDomain] trusted
 *   per-session domain resolver; undefined means the session must be skipped.
 * @param {(domainId: string) => boolean} [options.isAutoMemoryEnabled] skip domains that
 *   disable automatic memory capture.
 * @param {string} [options.defaultDomainId] fallback domain when no resolver is supplied.
 * @param {number} [options.maxMessageChars]
 * @param {number} [options.minMessageChars]
 * @param {() => void} [options.refresh]
 */
export async function backfillSessions({
  sessionQuery,
  sessionPersistence,
  sessionIds,
  limit = DEFAULT_BACKFILL_LIMIT,
  sinceMs,
  store,
  episodes,
  projectId = null,
  visibility,
  domainId,
  allDomains = false,
  resolveSessionDomain,
  isAutoMemoryEnabled,
  defaultDomainId = "default",
  maxMessageChars = 4000,
  minMessageChars = 8,
  refresh = () => {},
} = {}) {
  const canRead =
    typeof sessionQuery?.readSession === "function" ||
    typeof sessionPersistence?.open === "function";
  if (!canRead) throw unavailable();

  const effectiveLimit =
    Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_BACKFILL_LIMIT;
  const normalizeDomain = (value) => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed === "" || trimmed === "quarantine" ? undefined : trimmed;
  };
  const fallbackDefaultDomainId = normalizeDomain(defaultDomainId) ?? "default";
  const filterDomainId = normalizeDomain(domainId);
  const widenAllDomains = allDomains === true;
  const targetDomainId = widenAllDomains
    ? undefined
    : (filterDomainId ?? fallbackDefaultDomainId);
  const domainResolver =
    typeof resolveSessionDomain === "function" ? resolveSessionDomain : undefined;
  const autoMemoryCheck =
    typeof isAutoMemoryEnabled === "function" ? isAutoMemoryEnabled : undefined;
  const records = await listSessionRecords({ sessionQuery, sessionPersistence });
  const wanted = Array.isArray(sessionIds) ? new Set(sessionIds) : null;
  const candidates = [];
  for (const record of records) {
    const id = recordId(record);
    if (id === "") continue;
    if (wanted !== null && !wanted.has(id)) continue;
    const createdAt = recordCreatedAt(record);
    if (Number.isFinite(sinceMs) && createdAt !== null && createdAt < sinceMs) continue;
    let resolvedDomain;
    if (domainResolver !== undefined) {
      try {
        resolvedDomain = normalizeDomain(domainResolver(id));
      } catch {
        resolvedDomain = undefined;
      }
    } else {
      resolvedDomain = targetDomainId ?? fallbackDefaultDomainId;
    }
    // Fail closed: a session with no trusted domain is never replayed into a default bucket.
    if (resolvedDomain === undefined) continue;
    if (!widenAllDomains && resolvedDomain !== targetDomainId) continue;
    if (autoMemoryCheck !== undefined) {
      let enabled = false;
      try {
        enabled = autoMemoryCheck(resolvedDomain) === true;
      } catch {
        enabled = false;
      }
      if (!enabled) continue;
    }
    candidates.push({ id, createdAt, domainId: resolvedDomain });
  }
  candidates.sort((left, right) => {
    if (left.createdAt === null && right.createdAt === null) return 0;
    if (left.createdAt === null) return 1;
    if (right.createdAt === null) return -1;
    return right.createdAt - left.createdAt;
  });
  const selected = candidates.slice(0, effectiveLimit);

  const { known: knownEpisodes, forgotten: forgottenTurns } = await loadKnownEpisodeKeys(
    episodes,
    widenAllDomains ? { allDomains: true } : { domainId: targetDomainId },
  );
  const stats = { sessions: 0, episodes: 0, facts: 0, skipped: 0, errors: 0 };
  const pipelineConfig = {
    projectId,
    visibility: visibility ?? (projectId ? "project" : "private"),
    maxMessageChars,
    minMessageChars,
  };

  for (const target of selected) {
    let events;
    try {
      events = await readSessionEvents(target.id, { sessionQuery, sessionPersistence });
    } catch {
      stats.skipped += 1;
      stats.errors += 1;
      continue;
    }
    if (events.length === 0) {
      stats.skipped += 1;
      continue;
    }
    stats.sessions += 1;

    // Fresh buffers per session: a replay can never interleave with the live session feed or
    // with another historical session.
    const pipeline = createMemoryEventPipeline({
      stores: { store, episodes },
      config: { ...pipelineConfig, domainId: target.domainId, forgottenTurns },
      refresh,
    });
    for (const event of events) {
      let effects;
      try {
        effects = pipeline.handle({ id: target.id }, event);
      } catch {
        stats.errors += 1;
        continue;
      }
      for (const episode of effects.episodes) {
        try {
          await episode.result;
          if (!knownEpisodes.has(episode.key)) {
            knownEpisodes.add(episode.key);
            stats.episodes += 1;
          }
        } catch {
          stats.errors += 1;
        }
      }
      for (const fact of effects.facts) {
        try {
          const result = await fact.result;
          if (result && result.created) stats.facts += 1;
        } catch {
          stats.errors += 1;
        }
      }
    }
  }
  return stats;
}
