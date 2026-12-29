import { homedir } from "node:os";
import { join } from "node:path";

import { SqliteEpisodeStore } from "@astronexus/dsh-domain/episode/sqlite-store.ts";
import { selectExperienceForInjection } from "@astronexus/dsh-domain/experience/inject.ts";
import { SqliteExperienceStore } from "@astronexus/dsh-domain/experience/sqlite-store.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";
import { MEMORY_SERVICE } from "@astronexus/dsh-domain/executor/services.ts";
import {
  DEFAULT_DOMAIN_ID,
  QUARANTINE_DOMAIN_ID,
  normalizeDomainId,
} from "@astronexus/dsh-domain/scope.ts";
import { SqliteSessionOpsAuditStore } from "@astronexus/dsh-domain/session-ops/audit-store.ts";

import { backfillSessions } from "./backfill.js";
import { MAX_MEMORY_TEXT_CHARS, isQuestionLike } from "./filters.js";
import { installMemoryOwnerRoutes } from "./owner-routes.js";
import {
  createMemoryEventPipeline,
  extractText,
  isHumanUserMessage,
} from "./pipeline.js";

export const name = "astronexus-memory";
export const inject = ["systemPrompt", "tools"];

const TEXT_BLOCK = "text";
const DOMAIN_SERVICE = "astronexusDomains";
const IDENTITY_SERVICE = "astronexusIdentity";
/** Fallback resolver for callers that mount the tool factories directly in tests. */
const identityProject = (value, fallback) =>
  value === undefined || value === null || value === "" ? fallback : String(value);
/** Safe fallback only when no domain/identity service is composed (legacy profiles/tests). */
const fallbackToolDomain = () => DEFAULT_DOMAIN_ID;
const KINDS = ["fact", "preference", "decision", "workflow", "blocker", "reflection"];
const EXPERIENCE_LIFECYCLES = ["active", "deprecated", "archived", "soft_deleted"];
const MAX_EPISODE_FORGET_REASON_CHARS = 500;

function readOptionalService(ctx, name) {
  if (ctx === null || ctx === undefined) return undefined;
  try {
    if (typeof ctx.get === "function") {
      const found = ctx.get(name);
      if (found !== undefined && found !== null) return found;
    }
  } catch {
    // Fall through to property-style hosts.
  }
  try {
    return ctx[name];
  } catch {
    return undefined;
  }
}

/**
 * Resolve a session's trusted identity domain.
 *
 * The domain is derived from the identity plugin's binding store (or its frozen identity
 * snapshot when only that service is composed). It is never accepted from a model/tool argument.
 * A session with no trusted binding (or a quarantined one) resolves to `undefined` so callers fail
 * closed. Only when neither service is composed do we fall back to the configured/default domain
 * for legacy profiles and tests.
 */
function createDomainAccess(ctx, fallbackDefault) {
  const fallback =
    typeof fallbackDefault === "string" && fallbackDefault.trim() !== ""
      ? fallbackDefault.trim()
      : DEFAULT_DOMAIN_ID;
  const domainService = () => readOptionalService(ctx, DOMAIN_SERVICE);
  const identityService = () => readOptionalService(ctx, IDENTITY_SERVICE);
  const hasDomainLayer = () => domainService() !== undefined || identityService() !== undefined;
  const defaultDomainId = () => {
    const service = domainService();
    const candidate =
      service && typeof service.defaultDomainId === "string"
        ? service.defaultDomainId.trim()
        : "";
    return candidate !== "" ? candidate : fallback;
  };
  const resolveSession = (sessionId, sessionLike) => {
    const domain = domainService();
    const identity = identityService();
    if (domain === undefined && identity === undefined) return fallback;
    if (typeof sessionId !== "string" || sessionId.trim() === "") return undefined;
    if (domain !== undefined) {
      let binding;
      try {
        binding =
          typeof domain.sessionDomain === "function"
            ? domain.sessionDomain(sessionId)
            : undefined;
      } catch {
        return undefined;
      }
      const id =
        binding && typeof binding.domainId === "string" ? binding.domainId.trim() : "";
      if (id === "" || id === QUARANTINE_DOMAIN_ID) return undefined;
      return id;
    }
    let snapshot;
    try {
      snapshot =
        typeof identity.get === "function"
          ? identity.get(sessionLike ?? { id: sessionId })
          : undefined;
    } catch {
      return undefined;
    }
    const id =
      snapshot && typeof snapshot.domainId === "string" ? snapshot.domainId.trim() : "";
    if (id === "" || id === QUARANTINE_DOMAIN_ID) return undefined;
    return id;
  };
  const isAutoMemoryEnabled = (domainId) => {
    const service = domainService();
    if (service === undefined) return true;
    let definition;
    try {
      definition =
        typeof service.getDomain === "function" ? service.getDomain(domainId) : undefined;
    } catch {
      return false;
    }
    return definition !== undefined && definition.autoMemory === true;
  };
  return { defaultDomainId, hasDomainLayer, resolveSession, isAutoMemoryEnabled };
}

function sessionOfAssembly(assembly) {
  if (assembly === null || typeof assembly !== "object") return undefined;
  if (assembly.session && typeof assembly.session === "object") return assembly.session;
  if (
    assembly.agent &&
    typeof assembly.agent === "object" &&
    assembly.agent.session &&
    typeof assembly.agent.session === "object"
  ) {
    return assembly.agent.session;
  }
  return undefined;
}

function sessionIdOfAssembly(assembly) {
  const session = sessionOfAssembly(assembly);
  if (session && typeof session.id === "string") return session.id;
  if (assembly && assembly.agent && typeof assembly.agent.id === "string") {
    return assembly.agent.id;
  }
  return "";
}

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  const dbPath = config.dbPath || join(home, "memory", "memory.db");
  const tokenBudget = config.bootTokenBudget ?? 800;
  const maxMessageChars = config.maxMessageChars ?? 4000;
  const minMessageChars = config.minMessageChars ?? 8;
  const autoInjectExperience = config.autoInjectExperience !== false;
  const experienceMaxItems = config.experienceMaxItems ?? 2;
  const experienceMaxChars = config.experienceMaxChars ?? 400;
  const experienceMinConfidence = config.experienceMinConfidence ?? 0.3;
  const projectId = config.projectId ?? null;
  const defaultVisibility = config.visibility ?? (projectId ? "project" : "private");
  // When a deployment serves one project, boot injection must not pull in legacy unscoped
  // private memories (projectId === null). Global-scoped memories stay shared. This mirrors
  // isVisible() instead of changing its shared semantics for experience/retrieval. Set
  // `scopeStrict: false` only to restore the legacy loose boot scope.
  const scopeStrict = config.scopeStrict ?? projectId !== null;
  const experienceReinjectAfterTurns = Math.max(
    0,
    Number(config.experienceReinjectAfterTurns ?? 0),
  );
  // The model may name a project, but only from this deployment's list: otherwise a tool
  // argument would be a cross-project read/write primitive.
  const allowedProjects = new Set(
    [projectId, ...(Array.isArray(config.allowedProjects) ? config.allowedProjects : [])]
      .filter((value) => typeof value === "string" && value !== ""),
  );
  const resolveProjectId = (value, fallback) => {
    if (value === undefined || value === null || value === "") return fallback;
    const requested = String(value);
    if (requested === fallback || allowedProjects.has(requested)) return requested;
    throw new Error(
      `projectId "${requested}" is outside this deployment; allowed: ${
        [...allowedProjects].join(", ") || "(none)"
      }`,
    );
  };

  // The store default only matters for legacy-row migration and omitted domain ids. When the
  // identity plugin is composed its configured default wins; otherwise `config.defaultDomainId`
  // (or the built-in `default`) keeps legacy profiles working without silently widening scope.
  const initialDefaultDomainId = normalizeDomainId(
    config.defaultDomainId ?? config.domainId,
    readOptionalService(ctx, DOMAIN_SERVICE)?.defaultDomainId ?? DEFAULT_DOMAIN_ID,
  );
  const domainAccess = createDomainAccess(ctx, initialDefaultDomainId);
  const resolveToolDomain = (exec) => {
    const agent = exec && exec.agent ? exec.agent : undefined;
    const session = agent && agent.session ? agent.session : undefined;
    const sessionId =
      session && typeof session.id === "string"
        ? session.id
        : agent && typeof agent.id === "string"
          ? agent.id
          : "";
    const domainId = domainAccess.resolveSession(sessionId, session ?? agent);
    if (domainId === undefined) {
      throw new Error(
        "No trusted identity domain is bound to this session; memory access is blocked until the session is bound to a domain.",
      );
    }
    return domainId;
  };
  const captureDomain = (session) => {
    const sessionId = session && typeof session.id === "string" ? session.id : "";
    const domainId = domainAccess.resolveSession(sessionId, session);
    if (domainId === undefined) return undefined;
    if (!domainAccess.isAutoMemoryEnabled(domainId)) return undefined;
    return domainId;
  };

  const store = new SqliteMemoryStore(dbPath, { defaultDomainId: initialDefaultDomainId });
  const experience = new SqliteExperienceStore(dbPath, {
    defaultDomainId: initialDefaultDomainId,
  });
  const episodes = new SqliteEpisodeStore(dbPath, { defaultDomainId: initialDefaultDomainId });
  let auditStore;
  const recordAudit = (entry) => {
    try {
      if (auditStore === undefined) auditStore = new SqliteSessionOpsAuditStore(dbPath);
      auditStore.record(entry);
    } catch (error) {
      // The operation has already been decided; audit failure must not change its response.
      if (config.debug === true) {
        console.error(
          "[astronexus-memory] audit write failed:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  };

  // Read-mostly handle for sibling plugins (device-provider builds delegation briefs from it).
  // One store instance, so the single-writer rule still holds.
  const memoryService = {
    store,
    experience,
    episodes,
    projectId,
    get defaultDomainId() {
      return domainAccess.defaultDomainId();
    },
    boot: (request = {}) => {
      const next = { ...request };
      if (next.domainId === undefined && next.allDomains !== true) {
        next.domainId = domainAccess.defaultDomainId();
      }
      return store.boot(next);
    },
    searchSync: (query = {}) => {
      const next = { ...query };
      if (next.domainId === undefined && next.allDomains !== true) {
        next.domainId = domainAccess.defaultDomainId();
      }
      return experience.searchSync(next);
    },
  };
  ctx.effect(() => ctx.provide(MEMORY_SERVICE, memoryService));
  // Optional owner-only HTTP surface; absent webServer leaves the plugin unchanged.
  // One boot snapshot per domain: a write in one domain must never evict or leak another's text.
  const bootCache = new Map();
  const snapshotFor = (domainId) => {
    let snapshot = bootCache.get(domainId);
    if (snapshot === undefined) {
      snapshot = store.boot({ tokenBudget, projectId, scopeStrict, domainId });
      bootCache.set(domainId, snapshot);
    }
    return snapshot;
  };
  const refresh = (domainId) => {
    if (typeof domainId === "string" && domainId !== "") bootCache.delete(domainId);
    else bootCache.clear();
  };

  const buffers = new Map();
  const pipeline = createMemoryEventPipeline({
    buffers,
    stores: { store, episodes },
    config: {
      projectId,
      visibility: defaultVisibility,
      maxMessageChars,
      minMessageChars,
      defaultDomainId: initialDefaultDomainId,
      resolveDomain: (session) => captureDomain(session),
    },
    refresh,
  });
  const situations = new Map();
  const injectedExperience = new Map();

  ctx.effect(() =>
    ctx.systemPrompt.context({
      name: "astronexus-memory",
      order: 1200,
      text: (assembly) => {
        const session = sessionOfAssembly(assembly);
        const domainId = domainAccess.resolveSession(sessionIdOfAssembly(assembly), session);
        if (domainId === undefined) return "";
        return snapshotFor(domainId).text;
      },
      required: true,
    }),
  );

  ctx.effect(() =>
    ctx.systemPrompt.context({
      name: "astronexus-experience",
      order: 1210,
      text: (assembly) => {
        if (!autoInjectExperience) return "";
        // 0.3's AssembleContext carries the receiving Session, not the Agent; Agent id === SessionId,
        // so keying experience on the Session id still matches the agent/pre-step situation key.
        const agentId = assembly?.session?.id;
        if (!agentId) return "";
        const domainId = domainAccess.resolveSession(agentId, sessionOfAssembly(assembly));
        if (domainId === undefined) return "";
        const situation = situations.get(agentId);
        if (!situation) return "";
        const state = injectedExperience.get(agentId);
        if (state && state.turn === situation.turn) return state.text;

        const exclude = new Set();
        if (state) {
          for (const [experienceId, lastTurn] of state.lastTurns) {
            if (
              experienceReinjectAfterTurns <= 0 ||
              situation.turn - lastTurn < experienceReinjectAfterTurns
            ) {
              exclude.add(experienceId);
            }
          }
        }

        const hits = experience.searchSync({
          situation: situation.text,
          limit: 10,
          ...(projectId ? { projectId } : {}),
          domainId,
        });
        const selected = selectExperienceForInjection(hits, {
          maxItems: experienceMaxItems,
          maxChars: experienceMaxChars,
          minConfidence: experienceMinConfidence,
          excludeIds: exclude,
        });
        const lastTurns = new Map(state ? state.lastTurns : []);
        for (const item of selected.items) lastTurns.set(item.experienceId, situation.turn);
        injectedExperience.set(agentId, {
          turn: situation.turn,
          text: selected.text,
          lastTurns,
        });
        return selected.text;
      },
      required: true,
    }),
  );

  ctx.effect(() =>
    ctx.on("agent/pre-step", async (payload, next) => {
      const decision = await next();
      if (decision && decision.kind === "enter") {
        const text = lastUserText(decision.messages);
        if (text !== "") {
          situations.set(payload.agent.id, { text, turn: payload.turn });
        }
      }
      return decision;
    }),
  );

  ctx.effect(() =>
    ctx.on("agent/disposed", ({ agent }) => {
      situations.delete(agent.id);
      injectedExperience.delete(agent.id);
    }),
  );

  ctx.effect(() =>
    ctx.on("session/event", (session, event) => {
      try {
        const effects = pipeline.handle(session, event);
        for (const episode of effects.episodes) episode.result.catch(() => {});
        for (const fact of effects.facts) fact.result.catch(() => {});
      } catch {
        // A malformed event must never break the session feed.
      }
    }),
  );

  ctx.effect(() =>
    ctx.tools.register(
      memorySearchTool(store, projectId, resolveProjectId, resolveToolDomain),
    ),
  );
  ctx.effect(() =>
    ctx.tools.register(
      memoryRememberTool(
        store,
        refresh,
        { projectId, visibility: defaultVisibility },
        resolveProjectId,
        resolveToolDomain,
      ),
    ),
  );
  ctx.effect(() =>
    ctx.tools.register(
      memoryCorrectTool(store, refresh, projectId, resolveProjectId, resolveToolDomain),
    ),
  );
  ctx.effect(() =>
    ctx.tools.register(memoryListTool(store, projectId, resolveProjectId, resolveToolDomain)),
  );
  ctx.effect(() =>
    ctx.tools.register(memoryForgetTool(store, refresh, resolveToolDomain)),
  );
  // Episode transcripts are owner-only data. The model may ask to forget one, but the call only
  // reaches the store after the owner answers the DSH approval box; a headless host with no
  // answerer refuses the ask and never executes the body. Without a pre-execute hook there is no
  // approval path at all, so the destructive tool is not registered on such a host.
  if (typeof ctx.on === "function") {
    ctx.effect(() =>
      ctx.on("tools/pre-execute", async (exec, next) => {
        const decision = episodeForgetApproval(exec);
        return decision === undefined ? next() : decision;
      }),
    );
    ctx.effect(() =>
      ctx.tools.register(episodeForgetTool(episodes, resolveToolDomain, recordAudit)),
    );
  }
  ctx.effect(() => ctx.tools.register(memoryExportTool(store, resolveToolDomain)));
  ctx.effect(() => ctx.tools.register(memoryStatsTool(store, resolveToolDomain)));
  ctx.effect(() =>
    ctx.tools.register(
      experienceSearchTool(experience, projectId, resolveProjectId, resolveToolDomain),
    ),
  );
  ctx.effect(() =>
    ctx.tools.register(
      experienceRememberTool(
        experience,
        { projectId, visibility: defaultVisibility },
        resolveProjectId,
        resolveToolDomain,
      ),
    ),
  );
  ctx.effect(() =>
    ctx.tools.register(experienceFeedbackTool(experience, resolveToolDomain)),
  );
  ctx.effect(() => ctx.tools.register(experienceForgetTool(experience, resolveToolDomain)));
  ctx.effect(() =>
    ctx.tools.register(
      experienceListTool(experience, projectId, resolveProjectId, resolveToolDomain),
    ),
  );
  ctx.effect(() => ctx.tools.register(experienceExportTool(experience, resolveToolDomain)));

  ctx.effect(() => () => {
    store.close().catch(() => {});
    experience.close().catch(() => {});
    episodes.close().catch(() => {});
    if (auditStore !== undefined) auditStore.close().catch(() => {});
  });

  // Owner HTTP route uses this closure to read DSH session history and replay it through a fresh
  // pipeline. Live buffers above are never shared with the backfill.
  installMemoryOwnerRoutes(ctx, {
    store,
    experience,
    episodes,
    audit: recordAudit,
    defaultDomainId: () => domainAccess.defaultDomainId(),
    backfill: (options = {}) =>
      backfillSessions({
        ...options,
        sessionQuery: typeof ctx.get === "function" ? ctx.get("sessionQuery") : undefined,
        sessionPersistence:
          typeof ctx.get === "function" ? ctx.get("sessionPersistence") : undefined,
        store,
        episodes,
        projectId,
        visibility: defaultVisibility,
        maxMessageChars,
        minMessageChars,
        refresh,
        defaultDomainId: domainAccess.defaultDomainId(),
        resolveSessionDomain: (sessionId) => domainAccess.resolveSession(sessionId),
        isAutoMemoryEnabled: (domainId) => domainAccess.isAutoMemoryEnabled(domainId),
      }),
  });
}

function memorySearchTool(
  store,
  defaultProjectId = null,
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "memory_search",
    description: "Search knowledge (facts, preferences, decisions) in long-term memory.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search text." },
        kind: { type: "string", enum: KINDS, description: "Restrict to one kind." },
        projectId: { type: "string", description: "Project scope; must be one this deployment serves. Defaults to the deployment project." },
        limit: { type: "number", description: "Maximum hits, default 10." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    output: {
      schema: hitsSchema(
        ["memoryId", "kind", "text", "sourceRef", "score"],
        ["memoryId", "kind", "text", "sourceRef", "score"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const projectId = resolveProject(args.projectId, defaultProjectId);
      const hits = await store.retrieve({
        text: String(args.query ?? ""),
        domainId,
        ...(args.kind ? { kind: args.kind } : {}),
        ...(projectId ? { projectId } : {}),
        ...(args.limit ? { limit: Number(args.limit) } : {}),
      });
      return {
        hits: hits.map((hit) => ({
          memoryId: hit.event.memoryId,
          kind: hit.event.kind,
          text: hit.event.searchText,
          sourceRef: hit.event.sourceRef ?? "",
          score: hit.score,
        })),
      };
    },
  };
}

function memoryRememberTool(
  store,
  refresh,
  defaults = {},
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "memory_remember",
    description:
      "Store an explicit declarative knowledge item (fact, preference, decision, workflow, blocker). Questions and chit-chat are rejected; rewrite them as statements.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
        kind: { type: "string", enum: KINDS },
        sourceRef: { type: "string" },
        projectId: { type: "string", description: "Project scope; must be one this deployment serves. Defaults to the deployment project." },
        visibility: { type: "string", enum: ["private", "project", "global"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        { memoryId: { type: "string" }, eventId: { type: "number" } },
        ["memoryId", "eventId"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const text = String(args.text ?? "").trim();
      if (text === "") throw new Error("memory_remember requires non-empty text");
      if (text.length > MAX_MEMORY_TEXT_CHARS) {
        throw new Error(
          `memory_remember rejects text longer than ${MAX_MEMORY_TEXT_CHARS} characters (got ${text.length}); store a concise declarative statement instead`,
        );
      }
      if (isQuestionLike(text)) {
        throw new Error(
          "memory_remember rejects questions; rewrite the knowledge as a declarative statement (state what is true instead of asking whether it is)",
        );
      }
      const projectId = resolveProject(args.projectId, defaults.projectId ?? null);
      const visibility = args.visibility ?? defaults.visibility ?? "private";
      const sourceRef = explicitOrToolSourceRef(args.sourceRef, exec);
      const result = await store.ingest({
        domainId,
        kind: args.kind ?? "fact",
        payload: { text },
        searchText: text,
        ...(sourceRef === undefined ? {} : { sourceRef }),
        projectId,
        visibility,
      });
      if (result.created) refresh(domainId);
      return { memoryId: result.event.memoryId, eventId: result.event.eventId };
    },
  };
}

function memoryCorrectTool(
  store,
  refresh,
  defaultProjectId = null,
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "memory_correct",
    description: "Replace a knowledge item with a corrected version; history is retained.",
    parameters: {
      type: "object",
      properties: {
        memoryId: { type: "string" },
        text: { type: "string" },
        kind: { type: "string", enum: KINDS },
        projectId: { type: "string" },
        visibility: { type: "string", enum: ["private", "project", "global"] },
      },
      required: ["memoryId", "text"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          memoryId: { type: "string" },
          eventId: { type: "number" },
          previousEventId: { type: "number" },
        },
        ["memoryId", "eventId", "previousEventId"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const text = String(args.text ?? "").trim();
      if (text === "") throw new Error("memory_correct requires non-empty text");
      const projectId = resolveProject(args.projectId, defaultProjectId);
      const result = await store.correct({
        domainId,
        memoryId: String(args.memoryId),
        payload: { text },
        searchText: text,
        ...(args.kind ? { kind: args.kind } : {}),
        ...(projectId ? { projectId } : {}),
        ...(args.visibility ? { visibility: args.visibility } : {}),
      });
      refresh(domainId);
      return {
        memoryId: result.event.memoryId,
        eventId: result.event.eventId,
        previousEventId: result.previousEventId ?? 0,
      };
    },
  };
}

function memoryListTool(
  store,
  defaultProjectId = null,
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "memory_list",
    description: "List knowledge entries, newest first.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: KINDS },
        includeInactive: { type: "boolean" },
        projectId: { type: "string" },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
    output: {
      schema: itemsSchema(
        {
          memoryId: { type: "string" },
          kind: { type: "string" },
          text: { type: "string" },
          lifecycle: { type: "string" },
          sourceRef: { type: "string" },
          eventTime: { type: "number" },
        },
        ["memoryId", "kind", "text", "lifecycle", "sourceRef", "eventTime"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const projectId = resolveProject(args.projectId, defaultProjectId);
      const events = await store.list({
        domainId,
        ...(args.kind ? { kind: args.kind } : {}),
        ...(args.includeInactive
          ? { lifecycles: ["active", "decayed", "archived", "soft_deleted"] }
          : {}),
        ...(projectId ? { projectId } : {}),
        ...(args.limit ? { limit: Number(args.limit) } : {}),
      });
      return {
        items: events.map((event) => ({
          memoryId: event.memoryId,
          kind: event.kind,
          text: event.searchText,
          lifecycle: event.lifecycle,
          sourceRef: event.sourceRef ?? "",
          eventTime: event.eventTime,
        })),
      };
    },
  };
}

function memoryForgetTool(store, refresh, resolveDomain = fallbackToolDomain) {
  return {
    name: "memory_forget",
    description: "Soft-delete a knowledge item. History is retained.",
    parameters: {
      type: "object",
      properties: { memoryId: { type: "string" } },
      required: ["memoryId"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          memoryId: { type: "string" },
          eventId: { type: "number" },
          lifecycle: { type: "string" },
        },
        ["memoryId", "eventId", "lifecycle"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const event = await store.transition(String(args.memoryId), "soft_deleted", {
        domainId,
      });
      refresh(domainId);
      return {
        memoryId: event.memoryId,
        eventId: event.eventId,
        lifecycle: event.lifecycle,
      };
    },
  };
}

function episodeForgetTool(episodes, resolveDomain = fallbackToolDomain, audit = () => {}) {
  return {
    name: "episode_forget",
    description:
      "Forget one conversation episode in the current session's trusted identity domain. The owner must approve this call in the approval box; without an answerer it fails closed. The transcript is permanently deleted and only a content-free tombstone remains.",
    parameters: {
      type: "object",
      properties: {
        episodeId: {
          type: "integer",
          minimum: 1,
          description: "Episode id to forget.",
        },
        reason: {
          type: "string",
          description: `Optional owner-facing reason (at most ${MAX_EPISODE_FORGET_REASON_CHARS} characters).`,
        },
      },
      required: ["episodeId"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          episodeId: { type: "number" },
          lifecycle: { type: "string" },
          forgottenAt: { type: "number" },
          reason: { type: "string" },
        },
        ["episodeId", "lifecycle", "forgottenAt", "reason"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const sessionId = toolSessionId(exec);
      const record = (outcome, reason, detail, auditSessionId = sessionId) =>
        audit({
          actor: "owner",
          action: "episode.forget",
          ...(auditSessionId === "" ? {} : { sessionId: auditSessionId }),
          outcome,
          reason,
          detail,
        });
      const input = args !== null && typeof args === "object" ? args : {};
      if (
        Object.prototype.hasOwnProperty.call(input, "domainId") ||
        Object.prototype.hasOwnProperty.call(input, "allDomains")
      ) {
        const message =
          "episode_forget does not accept a domain override; the session's trusted identity domain is used.";
        record("denied", message, { episodeId: input.episodeId });
        throw new Error(message);
      }
      const episodeId = input.episodeId;
      if (!Number.isSafeInteger(episodeId) || episodeId < 1) {
        const message = "episode_forget requires a positive integer episodeId";
        record("denied", message, { episodeId });
        throw new Error(message);
      }
      let reason;
      try {
        reason = parseEpisodeForgetReason(input.reason);
      } catch (error) {
        const message = errorMessage(error);
        record("denied", message, { episodeId });
        throw error;
      }
      let domainId;
      try {
        domainId = resolveDomain(exec);
      } catch (error) {
        const message = errorMessage(error);
        record("denied", message, { episodeId });
        throw error;
      }
      const current = await episodes.get(episodeId, { domainId });
      if (current === undefined) {
        const message = `episode not found: ${episodeId}`;
        record("denied", message, { episodeId, domainId, crossDomain: false });
        throw new Error(message);
      }
      if (current.lifecycle === "soft_deleted") {
        const message = `episode already deleted: ${episodeId}`;
        record(
          "conflict",
          message,
          { episodeId, domainId, crossDomain: false },
          current.sessionId,
        );
        throw new Error(message);
      }
      let result;
      try {
        result = await episodes.forget(episodeId, {
          domainId,
          ...(reason === undefined ? {} : { reason }),
        });
      } catch (error) {
        record(
          "error",
          errorMessage(error),
          { episodeId, domainId, crossDomain: false },
          current.sessionId,
        );
        throw error;
      }
      if (result.alreadyForgotten) {
        const message = `episode already deleted: ${episodeId}`;
        record(
          "conflict",
          message,
          { episodeId, domainId, crossDomain: false },
          current.sessionId,
        );
        throw new Error(message);
      }
      const episode = result.episode;
      record(
        "ok",
        reason ?? "",
        {
          episodeId,
          domainId,
          crossDomain: false,
          turn: current.turn,
          reflected: current.reflectedAt !== null,
          transcriptMessages: current.transcript.length,
          transcriptBytes: Buffer.byteLength(JSON.stringify(current.transcript)),
        },
        current.sessionId,
      );
      return {
        episodeId: episode.episodeId,
        lifecycle: episode.lifecycle,
        forgottenAt: episode.forgottenAt ?? 0,
        reason: episode.forgottenReason ?? "",
      };
    },
  };
}

function memoryExportTool(store, resolveDomain = fallbackToolDomain) {
  return {
    name: "memory_export",
    description: "Export the complete memory history as JSONL.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number" },
        projectId: {
          type: "string",
          description: "Only export records belonging to this project.",
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        { lines: { type: "number" }, jsonl: { type: "string" } },
        ["lines", "jsonl"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const limit = Math.min(Math.max(Number(args.limit ?? 50), 1), 500);
      const projectId =
        typeof args.projectId === "string" && args.projectId.trim() !== ""
          ? args.projectId
          : undefined;
      const lines = [];
      for await (const line of store.exportJsonl(
        { domainId, ...(projectId === undefined ? {} : { projectId }) },
      )) {
        lines.push(line.trim());
        if (lines.length >= limit) break;
      }
      return { lines: lines.length, jsonl: lines.join("\n") };
    },
  };
}

function memoryStatsTool(store, resolveDomain = fallbackToolDomain) {
  return {
    name: "memory_stats",
    description: "Show knowledge counts by kind and lifecycle.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: {
      schema: objectSchema(
        {
          totalEvents: { type: "number" },
          active: { type: "number" },
          byKind: countObject(KINDS),
          byLifecycle: countObject(["active", "decayed", "archived", "soft_deleted"]),
        },
        ["totalEvents", "active", "byKind", "byLifecycle"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (_args, exec) => store.stats({ domainId: resolveDomain(exec) }),
  };
}

function experienceSearchTool(
  store,
  defaultProjectId = null,
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "experience_search",
    description:
      "Search the experience layer for past situations, actions, outcomes, and lessons.",
    parameters: {
      type: "object",
      properties: {
        situation: { type: "string", description: "Current situation or problem." },
        tags: { type: "array", items: { type: "string" } },
        projectId: { type: "string", description: "Project scope; must be one this deployment serves. Defaults to the deployment project." },
        includeDeprecated: { type: "boolean" },
        limit: { type: "number" },
      },
      required: ["situation"],
      additionalProperties: false,
    },
    output: {
      schema: itemsSchema(experienceFields(), experienceRequired()),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const projectId = resolveProject(args.projectId, defaultProjectId);
      const hits = await store.search({
        situation: String(args.situation ?? ""),
        domainId,
        ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
        ...(projectId ? { projectId } : {}),
        ...(args.includeDeprecated ? { includeDeprecated: true } : {}),
        ...(args.limit ? { limit: Number(args.limit) } : {}),
      });
      return { items: hits.map((hit) => experienceView(hit.experience, hit.score)) };
    },
  };
}

function experienceRememberTool(
  store,
  defaults = {},
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "experience_remember",
    description:
      "Store or revise an experience: the situation, what was done, the outcome, and the lesson.",
    parameters: {
      type: "object",
      properties: {
        experienceId: { type: "string", description: "Revise this experience instead of creating one." },
        situation: { type: "string" },
        action: { type: "string" },
        outcome: { type: "string" },
        lesson: { type: "string" },
        conditions: { type: "array", items: { type: "string" } },
        tags: { type: "array", items: { type: "string" } },
        baseConfidence: { type: "number" },
        projectId: { type: "string", description: "Project scope; must be one this deployment serves. Defaults to the deployment project." },
        visibility: { type: "string", enum: ["private", "project", "global"] },
        sourceRefs: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Optional provenance references; at most 20 non-empty strings.",
        },
      },
      required: ["situation", "lesson"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        { experienceId: { type: "string" }, eventId: { type: "number" }, created: { type: "boolean" } },
        ["experienceId", "eventId", "created"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const projectId = resolveProject(args.projectId, defaults.projectId ?? null);
      const visibility = args.visibility ?? defaults.visibility ?? "private";
      const explicitRefs = parseSourceRefs(args.sourceRefs);
      const sourceRef = toolWriteSourceRef(exec);
      const sourceRefs =
        explicitRefs !== undefined && explicitRefs.length > 0
          ? explicitRefs
          : sourceRef === undefined
            ? undefined
            : [sourceRef];
      const result = await store.remember({
        domainId,
        situation: String(args.situation ?? ""),
        lesson: String(args.lesson ?? ""),
        ...(args.experienceId ? { experienceId: String(args.experienceId) } : {}),
        ...(args.action ? { action: String(args.action) } : {}),
        ...(args.outcome ? { outcome: String(args.outcome) } : {}),
        ...(Array.isArray(args.conditions) ? { conditions: args.conditions.map(String) } : {}),
        ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
        ...(typeof args.baseConfidence === "number" ? { baseConfidence: args.baseConfidence } : {}),
        projectId,
        visibility,
        ...(sourceRefs === undefined ? {} : { sourceRefs }),
      });
      return {
        experienceId: result.experience.experienceId,
        eventId: result.experience.eventId,
        created: result.created,
      };
    },
  };
}

function experienceFeedbackTool(store, resolveDomain = fallbackToolDomain) {
  return {
    name: "experience_feedback",
    description: "Record whether an applied experience worked; confidence moves with the result.",
    parameters: {
      type: "object",
      properties: {
        experienceId: { type: "string" },
        success: { type: "boolean" },
        sourceRef: { type: "string" },
      },
      required: ["experienceId", "success"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          experienceId: { type: "string" },
          successCount: { type: "number" },
          failureCount: { type: "number" },
          confidence: { type: "number" },
          lifecycle: { type: "string" },
        },
        ["experienceId", "successCount", "failureCount", "confidence", "lifecycle"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const sourceRef = explicitOrToolSourceRef(args.sourceRef, exec);
      return store.feedback({
        domainId,
        experienceId: String(args.experienceId),
        success: args.success === true,
        ...(sourceRef === undefined ? {} : { sourceRef }),
      });
    },
  };
}

function experienceForgetTool(store, resolveDomain = fallbackToolDomain) {
  return {
    name: "experience_forget",
    description: "Soft-delete an experience. History is retained.",
    parameters: {
      type: "object",
      properties: {
        experienceId: { type: "string" },
        reason: { type: "string", description: "Optional reason for forgetting." },
      },
      required: ["experienceId"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          experienceId: { type: "string" },
          eventId: { type: "number" },
          lifecycle: { type: "string" },
          reason: { type: "string" },
        },
        ["experienceId", "eventId", "lifecycle", "reason"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const reason =
        args.reason === undefined || args.reason === null
          ? undefined
          : String(args.reason);
      const event = await store.transition(
        String(args.experienceId),
        "soft_deleted",
        { domainId, ...(reason === undefined ? {} : { reason }) },
      );
      return {
        experienceId: event.experienceId,
        eventId: event.eventId,
        lifecycle: event.lifecycle,
        reason: event.reason ?? "",
      };
    },
  };
}

function experienceListTool(
  store,
  defaultProjectId = null,
  resolveProject = identityProject,
  resolveDomain = fallbackToolDomain,
) {
  return {
    name: "experience_list",
    description: "List experience entries, optionally by lifecycle and tags.",
    parameters: {
      type: "object",
      properties: {
        lifecycle: { type: "array", items: { type: "string", enum: EXPERIENCE_LIFECYCLES } },
        tags: { type: "array", items: { type: "string" } },
        projectId: { type: "string", description: "Project scope; must be one this deployment serves. Defaults to the deployment project." },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
    output: {
      schema: itemsSchema(experienceFields(), experienceRequired()),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const projectId = resolveProject(args.projectId, defaultProjectId);
      const events = await store.list({
        domainId,
        ...(Array.isArray(args.lifecycle) ? { lifecycle: args.lifecycle.map(String) } : {}),
        ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
        ...(projectId ? { projectId } : {}),
        ...(args.limit ? { limit: Number(args.limit) } : {}),
      });
      return { items: events.map((event) => experienceView(event, 0)) };
    },
  };
}

function experienceExportTool(store, resolveDomain = fallbackToolDomain) {
  return {
    name: "experience_export",
    description: "Export the complete experience history as JSONL.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "number" },
        projectId: {
          type: "string",
          description: "Only export records belonging to this project.",
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        { lines: { type: "number" }, jsonl: { type: "string" } },
        ["lines", "jsonl"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args, exec) => {
      const domainId = resolveDomain(exec);
      const limit = Math.min(Math.max(Number(args.limit ?? 50), 1), 500);
      const projectId =
        typeof args.projectId === "string" && args.projectId.trim() !== ""
          ? args.projectId
          : undefined;
      const lines = [];
      for await (const line of store.exportJsonl(
        { domainId, ...(projectId === undefined ? {} : { projectId }) },
      )) {
        lines.push(line.trim());
        if (lines.length >= limit) break;
      }
      return { lines: lines.length, jsonl: lines.join("\n") };
    },
  };
}

function experienceFields() {
  return {
    experienceId: { type: "string" },
    situation: { type: "string" },
    action: { type: "string" },
    outcome: { type: "string" },
    lesson: { type: "string" },
    conditions: { type: "array", items: { type: "string" } },
    tags: { type: "array", items: { type: "string" } },
    confidence: { type: "number" },
    successCount: { type: "number" },
    failureCount: { type: "number" },
    lifecycle: { type: "string" },
    reason: { type: "string" },
    sourceRefs: { type: "array", items: { type: "string" } },
    score: { type: "number" },
  };
}

function experienceRequired() {
  return [
    "experienceId",
    "situation",
    "action",
    "outcome",
    "lesson",
    "conditions",
    "tags",
    "confidence",
    "successCount",
    "failureCount",
    "lifecycle",
    "reason",
    "sourceRefs",
    "score",
  ];
}

function experienceView(event, score) {
  return {
    experienceId: event.experienceId,
    situation: event.situation,
    action: event.action,
    outcome: event.outcome,
    lesson: event.lesson,
    conditions: [...event.conditions],
    tags: [...event.tags],
    confidence: event.confidence,
    successCount: event.successCount,
    failureCount: event.failureCount,
    lifecycle: event.lifecycle,
    reason: event.reason ?? "",
    sourceRefs: [...(event.sourceRefs ?? [])],
    score,
  };
}

function renderText(value) {
  return [{ type: TEXT_BLOCK, text: JSON.stringify(value, null, 2) }];
}

/**
 * Provenance for an explicit memory/experience write made through a model tool.
 *
 * Automatic ingest already records `<sessionId>:<eventSeq>` in `sourceRef`. Explicit tool writes
 * used to leave attribution to the caller (optional and often absent), so a remembered fact could
 * not be traced back to the cloud conversation that asked for it. DSH's tool execution context
 * carries the calling agent (its id is the cloud session id) and the tool call id; use those as
 * the fallback, keeping the `<sessionId>:` prefix so existing session-prefix retrieval works.
 * An explicit source is preserved. Worker profiles do not mount this plugin, so these refs never
 * name a device execution session.
 */
function parseSourceRefs(input) {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new Error("sourceRefs must be an array of strings");
  if (input.length > 20) throw new Error("sourceRefs accepts at most 20 entries");
  return input.map((item) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error("sourceRefs entries must be non-empty strings");
    }
    return item;
  });
}

function toolWriteSourceRef(exec) {
  const sessionId = typeof exec?.agent?.id === "string" ? exec.agent.id.trim() : "";
  if (sessionId === "") return undefined;
  const callId = typeof exec?.callId === "string" ? exec.callId.trim() : "";
  return callId === "" ? `${sessionId}:tool` : `${sessionId}:tool:${callId}`;
}

function explicitOrToolSourceRef(explicit, exec) {
  const supplied =
    explicit === undefined || explicit === null || String(explicit).trim() === ""
      ? undefined
      : String(explicit);
  return supplied ?? toolWriteSourceRef(exec);
}

function toolSessionId(exec) {
  const agent = exec && exec.agent ? exec.agent : undefined;
  const session = agent && agent.session ? agent.session : undefined;
  if (session && typeof session.id === "string" && session.id.trim() !== "") {
    return session.id.trim();
  }
  if (agent && typeof agent.id === "string" && agent.id.trim() !== "") {
    return agent.id.trim();
  }
  return "";
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function approvalArg(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.trim() !== ""
    ? value.trim().slice(0, 500)
    : fallback;
}

/**
 * Owner approval for the one destructive episode tool. The DSH approval pipeline turns this
 * `ask` into the owner approval box. With no answerer (headless), the pipeline refuses the
 * call, so the tool body never runs. Read-only memory tools return undefined and proceed.
 */
function episodeForgetApproval(exec) {
  const name = typeof exec?.name === "string" ? exec.name : "";
  if (name !== "episode_forget") return undefined;
  const args =
    exec?.arguments !== null && typeof exec?.arguments === "object" ? exec.arguments : {};
  const episodeId = approvalArg(args.episodeId, "(episode)");
  const reason = approvalArg(args.reason, "");
  const suffix = reason === "" ? "" : ` (${reason})`;
  return {
    kind: "ask",
    reason: `approve forgetting episode ${episodeId}${suffix}`,
    displayReason: {
      en: `Forget episode ${episodeId}? Its transcript will be permanently deleted; only a content-free tombstone remains.${reason === "" ? "" : ` Reason: ${reason}`}`,
      zh: `要遗忘片段 ${episodeId} 吗？其对话记录将被永久删除，只保留不含内容的墓碑。${reason === "" ? "" : `原因：${reason}`}`,
    },
  };
}

function parseEpisodeForgetReason(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error("reason must be a string");
  const text = value.trim();
  if (text === "") throw new Error("reason must be a non-empty string when provided");
  if (text.length > MAX_EPISODE_FORGET_REASON_CHARS) {
    throw new Error(
      `reason must be at most ${MAX_EPISODE_FORGET_REASON_CHARS} characters`,
    );
  }
  return text;
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user") continue;
    if (!isHumanUserMessage(message)) continue;
    const text = extractText(message)
      .replace(/\s+/g, " ")
      .trim();
    if (text !== "") return text;
  }
  return "";
}

function objectSchema(properties, required) {
  return { type: "object", properties, required, additionalProperties: false };
}

function itemsSchema(itemProperties, itemRequired) {
  return objectSchema(
    {
      items: {
        type: "array",
        items: objectSchema(itemProperties, itemRequired),
      },
    },
    ["items"],
  );
}

function hitsSchema(fields, required) {
  return objectSchema(
    {
      hits: {
        type: "array",
        items: objectSchema(
          Object.fromEntries(fields.map((field) => [field, { type: field === "score" ? "number" : "string" }])),
          required,
        ),
      },
    },
    ["hits"],
  );
}

function countObject(keys) {
  return {
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, { type: "number" }])),
    required: [...keys],
    additionalProperties: false,
  };
}
