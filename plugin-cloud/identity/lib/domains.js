/**
 * Identity-domain runtime: owner config, the plugin-owned SQLite binding store, and the
 * `astronexusDomains` service.
 *
 * Domain bindings are plugin data in the shared `memory.db` (same path/config as the memory,
 * permission and session-ops plugins). They are never DSH session events. A binding is
 * insert-only; only a quarantined session may be resolved by the owner, exactly once.
 *
 * Session binding rules (all decided from immutable SessionHeader metadata, never from model or
 * tool input):
 *   - an existing binding (owner pre-bound, schedule pre-bound, fork patch pre-bound) is kept;
 *   - a session created before `domain_enabled_at` is legacy and lazily binds the configured
 *     default domain;
 *   - a child with a trusted `parentSession` inherits the parent's real domain (subagent/fork),
 *     and fails closed to quarantine when the parent is missing, unbound or quarantined;
 *   - a seeded or non-ordinary session without a trusted binding is quarantined;
 *   - an ordinary new session binds the configured default domain.
 */
import {
  DomainBindingError,
  RESERVED_QUARANTINE_DOMAIN_ID,
} from "@astronexus/dsh-domain/identity/contracts.ts";
import {
  normalizeDomainConfig,
  normalizeDomainDefinition,
} from "@astronexus/dsh-domain/identity/config.ts";
import { DOMAIN_ENABLED_AT_META_KEY } from "@astronexus/dsh-domain/identity/schema.ts";
import { SqliteDomainStore } from "@astronexus/dsh-domain/identity/sqlite-store.ts";

const QUARANTINE = RESERVED_QUARANTINE_DOMAIN_ID;

/** Read the session id from either a Session or a bare header/id object. */
export function sessionIdOf(session) {
  if (typeof session === "string") return session;
  if (session && typeof session.id === "string") return session.id;
  const header = session && session.header;
  return header && typeof header.id === "string" ? header.id : "";
}

/** Normalize the owner config; invalid security fields throw and fail plugin activation. */
export function normalizeIdentityDomainConfig(raw) {
  if (raw === undefined || raw === null) return normalizeDomainConfig(undefined);
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("astronexus-identity config must be an object");
  }
  return normalizeDomainConfig({
    ...(raw.defaultDomainId === undefined ? {} : { defaultDomainId: raw.defaultDomainId }),
    ...(raw.domains === undefined ? {} : { domains: raw.domains }),
  });
}

/**
 * Create the domain runtime.
 * @param {object} options
 * @param {object} options.config - normalized `DomainConfig`.
 * @param {string} options.dbPath - shared memory.db path.
 * @param {() => number} [options.now] - clock.
 * @param {(sessionId: string) => object | undefined} [options.resolveLiveSession] - live lookup
 *   used only to lazily bind a legacy parent before inheriting.
 * @param {(error: unknown) => void} [options.log] - debug logger.
 */
export function createDomainRuntime({
  config,
  dbPath,
  now = () => Date.now(),
  resolveLiveSession,
  log = () => {},
}) {
  if (!config || !Array.isArray(config.domains)) {
    throw new Error("astronexus-identity domain config is not normalized");
  }
  const known = new Set(config.domains.map((domain) => domain.id));
  const store = new SqliteDomainStore(dbPath, {
    now,
    isKnownDomain: (domainId) => known.has(domainId),
  });
  const activeDomains = [...config.domains];
  const activeConfig = {
    defaultDomainId: config.defaultDomainId,
    domains: activeDomains,
  };
  let persistedDefinitions = [];
  try {
    persistedDefinitions = typeof store.listDomainDefinitions === "function"
      ? store.listDomainDefinitions()
      : [];
  } catch (error) {
    log(`persisted identity domains could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const [index, raw] of persistedDefinitions.entries()) {
    if (raw && raw.id === "default") continue;
    try {
      const normalized = normalizeDomainDefinition(raw, index);
      if (normalized.id === activeConfig.defaultDomainId && normalized.archived === true) {
        log(`ignoring archived persisted default domain ${normalized.id}`);
        continue;
      }
      const existing = activeDomains.findIndex((domain) => domain.id === normalized.id);
      if (existing >= 0) activeDomains[existing] = normalized;
      else activeDomains.push(normalized);
      known.add(normalized.id);
    } catch (error) {
      log(`persisted identity domain ${String(raw && raw.id)} is invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let enabledAt = Number(store.getMeta(DOMAIN_ENABLED_AT_META_KEY));
  if (!Number.isFinite(enabledAt)) {
    const raw = store.getMeta(DOMAIN_ENABLED_AT_META_KEY);
    if (raw !== undefined) {
      // A corrupt timestamp cannot distinguish legacy from new sessions. Fail activation
      // instead of guessing and possibly admitting a new session to the default domain.
      store.close();
      throw new Error("astronexus-identity domain_enabled_at is corrupt");
    }
    enabledAt = now();
    store.setMeta(DOMAIN_ENABLED_AT_META_KEY, String(enabledAt));
  }

  const getDomain = (domainId) => activeConfig.domains.find((domain) => domain.id === domainId);
  const getSession = (sessionId) => store.getSession(sessionId);
  const isQuarantine = (binding) => binding !== undefined && binding.domainId === QUARANTINE;

  function bindLegacy(sessionId) {
    return store.bindSession({
      sessionId,
      domainId: activeConfig.defaultDomainId,
      source: "legacy",
    });
  }

  function bindOrdinary(sessionId) {
    // The built-in source vocabulary has no `default`/`ordinary` value. `owner` records that
    // the owner-configured default assigned this binding; the domain id is the default domain.
    return store.bindSession({
      sessionId,
      domainId: activeConfig.defaultDomainId,
      source: "owner",
    });
  }

  function quarantine(sessionId, parentSessionId) {
    return store.quarantineSession({
      sessionId,
      source: "quarantine",
      parentSessionId: parentSessionId ?? null,
    });
  }

  /**
   * Ensure one session has a trusted binding, creating it when absent.
   * @param {object} session - DSH Session or an object with `id`/`header`.
   * @param {Set<string>} [visiting] - cycle guard for parent resolution.
   */
  function ensureBinding(session, visiting = new Set()) {
    const sessionId = sessionIdOf(session);
    if (sessionId === "") throw new Error("session id is required for a domain binding");
    const existing = store.getSession(sessionId);
    if (existing !== undefined) return existing;

    const header = session && session.header && typeof session.header === "object"
      ? session.header
      : session;
    const createdAt = Number(header && header.createdAt);
    if (Number.isFinite(createdAt) && createdAt < enabledAt) {
      return bindLegacy(sessionId);
    }

    if (visiting.has(sessionId)) {
      throw new DomainBindingError(
        `session ${sessionId} has a cyclic parentSession chain`,
        "DOMAIN_BINDING_CONFLICT",
      );
    }
    visiting.add(sessionId);

    const parentSessionId = header && typeof header.parentSession === "string" &&
        header.parentSession.trim() !== ""
      ? header.parentSession.trim()
      : null;
    const origin = header && typeof header.origin === "string" ? header.origin : undefined;
    const seeded = header && header.isSeeded === true;

    if (parentSessionId !== null) {
      let parent = store.getSession(parentSessionId);
      if (parent === undefined) {
        const liveParent = typeof resolveLiveSession === "function"
          ? resolveLiveSession(parentSessionId)
          : undefined;
        if (liveParent) {
          try {
            parent = ensureBinding(liveParent, visiting);
          } catch (error) {
            log(`parent binding failed for ${parentSessionId}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      if (parent === undefined || isQuarantine(parent)) {
        // No trusted parent domain: the child must not be admitted to the default domain.
        return quarantine(sessionId, parentSessionId);
      }
      return store.bindSession({
        sessionId,
        domainId: parent.domainId,
        source: origin === "subagent" ? "subagent" : "fork",
        parentSessionId,
      });
    }

    // A seeded fork, subagent, side conversation or rewind child has no trusted binding when
    // its parent link is absent after domain enablement. Quarantine it instead of defaulting.
    if (seeded || origin !== undefined) {
      return quarantine(sessionId, null);
    }

    return bindOrdinary(sessionId);
  }

  /** Resolve a live session's binding to its configured domain definition. */
  function domainForSession(session) {
    const binding = ensureBinding(session);
    if (binding === undefined || binding.domainId === QUARANTINE) return undefined;
    return getDomain(binding.domainId);
  }

  function requireActorDomain(actorSessionId) {
    if (typeof actorSessionId !== "string" || actorSessionId.trim() === "") {
      throw new DomainBindingError(
        "bindSchedule requires an actorSessionId or an explicit domainId",
        "DOMAIN_BINDING_NOT_FOUND",
      );
    }
    const actorId = actorSessionId.trim();
    let binding = store.getSession(actorId);
    if (binding === undefined && typeof resolveLiveSession === "function") {
      const live = resolveLiveSession(actorId);
      if (live) binding = ensureBinding(live);
    }
    if (binding === undefined) {
      throw new DomainBindingError(
        `actor session ${actorId} has no domain binding`,
        "DOMAIN_BINDING_NOT_FOUND",
      );
    }
    if (binding.domainId === QUARANTINE) {
      throw new DomainBindingError(
        `actor session ${actorId} is quarantined`,
        "DOMAIN_BINDING_CONFLICT",
      );
    }
    return binding.domainId;
  }

  /**
   * Bind a schedule. Accepts the core object form and the schedule-patch positional form:
   *   bindSchedule({ scheduleId, domainId, actorSessionId? })
   *   bindSchedule(scheduleId, actorSessionId?, domainId?)
   * Omitting `domainId` captures the actor session's current trusted domain; a missing,
   * unbound or quarantined actor fails closed. A provided domain must match the actor's domain.
   */
  function bindSchedule(inputOrScheduleId, actorSessionId, domainId) {
    if (typeof inputOrScheduleId === "string") {
      const scheduleId = inputOrScheduleId;
      const actor = actorSessionId === undefined ? null : actorSessionId;
      let resolved = domainId;
      if (resolved === undefined) {
        resolved = requireActorDomain(actor);
      } else if (actor !== null) {
        const actorDomain = requireActorDomain(actor);
        if (actorDomain !== resolved) {
          throw new DomainBindingError(
            `schedule domain ${resolved} does not match actor session domain ${actorDomain}`,
            "DOMAIN_BINDING_CONFLICT",
          );
        }
      }
      return store.bindSchedule({
        scheduleId,
        domainId: resolved,
        actorSessionId: actor,
      });
    }
    if (inputOrScheduleId !== null && typeof inputOrScheduleId === "object") {
      const scheduleId = inputOrScheduleId.scheduleId;
      const actor = inputOrScheduleId.actorSessionId ?? null;
      let resolved = inputOrScheduleId.domainId;
      if (resolved === undefined) {
        resolved = requireActorDomain(actor);
      } else if (actor !== null) {
        const actorDomain = requireActorDomain(actor);
        if (actorDomain !== resolved) {
          throw new DomainBindingError(
            `schedule domain ${resolved} does not match actor session domain ${actorDomain}`,
            "DOMAIN_BINDING_CONFLICT",
          );
        }
      }
      return store.bindSchedule({
        scheduleId,
        domainId: resolved,
        actorSessionId: actor,
      });
    }
    throw new Error("bindSchedule requires a scheduleId or input object");
  }

  /** Schedule seam: bind the session to the schedule's real domain; missing mapping fails closed. */
  function inheritSchedule(sessionId, scheduleId) {
    if (typeof scheduleId !== "string" || scheduleId.trim() === "") {
      throw new DomainBindingError(
        "inheritSchedule requires a scheduleId",
        "DOMAIN_BINDING_NOT_FOUND",
      );
    }
    const schedule = store.getSchedule(scheduleId);
    if (schedule === undefined) {
      throw new DomainBindingError(
        `schedule ${scheduleId} has no domain binding`,
        "DOMAIN_BINDING_NOT_FOUND",
      );
    }
    if (schedule.domainId === QUARANTINE) {
      throw new DomainBindingError(
        `schedule ${scheduleId} is quarantined`,
        "DOMAIN_BINDING_CONFLICT",
      );
    }
    return store.bindSession({
      sessionId,
      domainId: schedule.domainId,
      source: "schedule",
      scheduleId,
    });
  }

  function createDomain(definition) {
    const normalized = normalizeDomainDefinition(definition, 0);
    if (known.has(normalized.id)) {
      throw new DomainBindingError(`domain already exists: ${normalized.id}`, "DOMAIN_CONFLICT");
    }
    store.upsertDomainDefinition(normalized);
    activeConfig.domains.push(normalized);
    known.add(normalized.id);
    return normalized;
  }

  function updateDomain(definition) {
    if (definition && typeof definition === "object" && definition.id === "default") {
      throw new DomainBindingError("the built-in default domain is read-only", "DOMAIN_CONFLICT");
    }
    const normalized = normalizeDomainDefinition(definition, 0);
    const index = activeConfig.domains.findIndex((domain) => domain.id === normalized.id);
    if (index < 0) {
      throw new DomainBindingError(`unknown domain: ${normalized.id}`, "DOMAIN_UNKNOWN");
    }
    if (normalized.id === activeConfig.defaultDomainId && normalized.archived === true) {
      throw new DomainBindingError("the configured default domain cannot be archived", "DOMAIN_CONFLICT");
    }
    store.upsertDomainDefinition(normalized);
    activeConfig.domains[index] = normalized;
    return normalized;
  }

  function archiveDomain(domainId, archived) {
    if (typeof domainId !== "string" || domainId.trim() === "") {
      throw new Error("domainId is required");
    }
    if (typeof archived !== "boolean") {
      throw new Error("archived must be a boolean");
    }
    const id = domainId.trim();
    if (id === "default") {
      throw new DomainBindingError("the built-in default domain is read-only", "DOMAIN_CONFLICT");
    }
    if (id === activeConfig.defaultDomainId && archived === true) {
      throw new DomainBindingError("the configured default domain cannot be archived", "DOMAIN_CONFLICT");
    }
    const index = activeConfig.domains.findIndex((domain) => domain.id === id);
    if (index < 0) {
      throw new DomainBindingError(`unknown domain: ${id}`, "DOMAIN_UNKNOWN");
    }
    const current = activeConfig.domains[index];
    if (current.archived === archived) return current;
    const normalized = normalizeDomainDefinition({ ...current, archived }, 0);
    store.upsertDomainDefinition(normalized);
    activeConfig.domains[index] = normalized;
    return normalized;
  }

  const service = {
    defaultDomainId: activeConfig.defaultDomainId,
    config: activeConfig,
    // The service exposes the schedule/fork seams the DSH patches call. A patch should also
    // check `typeof service.inheritSchedule === "function"` when it needs a hard capability.
    supportsSessionDomainInheritance: true,
    listDomains: () => activeConfig.domains,
    getDomain: (domainId) => getDomain(domainId),
    sessionDomain: (sessionId) => {
      const existing = store.getSession(sessionId);
      if (existing !== undefined) return existing;
      // A legacy session that was already live when this plugin activated never receives a
      // `session/created` callback. Lazy-bind it to the configured default on first read so
      // memory/reflect consumers can resolve it; post-enable sessions are never defaulted here.
      if (typeof resolveLiveSession === "function") {
        const live = resolveLiveSession(sessionId);
        const header = live && live.header;
        const createdAt = Number(header && header.createdAt);
        if (live && Number.isFinite(createdAt) && createdAt < enabledAt) {
          return ensureBinding(live);
        }
      }
      return undefined;
    },
    scheduleDomain: (scheduleId) => store.getSchedule(scheduleId),
    inheritFork: (childSessionId, sourceSessionId) => {
      // A legacy source session that was live at activation may not have a row yet; bind it
      // to the configured default before inheriting. New sources must already have a trusted
      // binding (or quarantine, which the store rejects).
      if (store.getSession(sourceSessionId) === undefined &&
          typeof resolveLiveSession === "function") {
        const live = resolveLiveSession(sourceSessionId);
        const header = live && live.header;
        const createdAt = Number(header && header.createdAt);
        if (live && Number.isFinite(createdAt) && createdAt < enabledAt) {
          ensureBinding(live);
        }
      }
      return store.inheritFork(childSessionId, sourceSessionId);
    },
    bindSchedule,
    inheritSchedule,
  };

  return {
    config: activeConfig,
    defaultDomainId: activeConfig.defaultDomainId,
    enabledAt,
    store,
    service,
    getDomain,
    getSession,
    ensureBinding,
    domainForSession,
    listDomains: () => activeConfig.domains,
    createDomain,
    updateDomain,
    archiveDomain,
    bindOwnerSession: (sessionId, domainId) =>
      store.bindSession({ sessionId, domainId, source: "owner" }),
    resolveQuarantine: (sessionId, domainId) =>
      store.resolveQuarantine({ sessionId, domainId, source: "resolve" }),
    close: () => store.close(),
  };
}
