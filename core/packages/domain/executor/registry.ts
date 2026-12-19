import type {
  AgentCapability,
  AgentDescriptor,
  AgentId,
  AgentKind,
} from "./contracts.ts";
import { effectiveCapabilities, satisfies } from "./capabilities.ts";

/** One executor as it appears in deployment config. Everything beyond `agentId` has a default. */
export interface AgentConfig {
  readonly agentId: AgentId;
  readonly kind?: AgentKind;
  readonly label?: string;
  readonly declared?: readonly AgentCapability[];
  readonly allow?: readonly AgentCapability[];
  readonly maxConcurrency?: number;
  readonly leaseTtlMs?: number;
  readonly projectId?: string | null;
  readonly version?: string;
  /** Override the kind-derived default; mostly useful in tests and single-machine setups. */
  readonly online?: boolean;
  /**
   * The deployment vouches for this executor, so delegating its high-risk capabilities does not
   * need a human. `requires` is a routing hint, never a security boundary: what an executor *can*
   * do is `effective`, and that is what the approval gate reads.
   */
  readonly trusted?: boolean;
}

export interface AgentRegistryOptions {
  readonly leaseTtlMs?: number;
  readonly now?: () => number;
  /**
   * Force the initial reachability of every configured executor. When omitted the kind decides:
   * `dsh` starts online because the cloud drives it outbound, `device` starts offline because a
   * phone must announce itself before it can be handed work.
   */
  readonly onlineByDefault?: boolean;
}

/** What a registry subscription is told: which executor and what kind of change happened. */
export interface AgentRegistryChange {
  readonly agentId: AgentId;
  readonly reason: "added" | "removed" | "updated" | "renamed" | "online" | "offline";
}

/** Build one descriptor from config, applying the documented defaults. */
export function descriptorFromConfig(
  input: AgentConfig,
  options: AgentRegistryOptions = {},
): AgentDescriptor {
  const kind = input.kind ?? "dsh";
  return {
    agentId: input.agentId,
    kind,
    label: input.label ?? input.agentId,
    declared: [...(input.declared ?? [])],
    allow: [...(input.allow ?? [])],
    maxConcurrency: Math.max(1, Math.floor(input.maxConcurrency ?? 1)),
    leaseTtlMs: input.leaseTtlMs ?? options.leaseTtlMs ?? 5 * 60 * 1000,
    projectId: input.projectId ?? null,
    ...(input.version === undefined ? {} : { version: input.version }),
    trusted: input.trusted === true,
    online: input.online ?? options.onlineByDefault ?? kind === "dsh",
    lastSeenAt: null,
  };
}

interface Entry {
  descriptor: AgentDescriptor;
  online: boolean;
  lastSeenAt: number | null;
  /**
   * What the executor reported at its last `hello`, if it reports one. Kept beside the frozen
   * config so a deploy can tell which device is running which runner build without editing the
   * config of every machine.
   */
  version: string | undefined;
}

/**
 * In-memory view of the deployment's executors: frozen config plus the mutable reachability
 * fact that a transport updates. Task state lives in the store; this is only who is reachable.
 */
export class AgentRegistry {
  readonly #entries = new Map<AgentId, Entry>();
  readonly #now: () => number;
  readonly #options: AgentRegistryOptions;
  readonly #listeners = new Set<(change: AgentRegistryChange) => void>();

  constructor(configs: readonly AgentConfig[], options: AgentRegistryOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#options = options;
    for (const config of configs) {
      const descriptor = descriptorFromConfig(config, options);
      this.#entries.set(descriptor.agentId, {
        descriptor,
        online: descriptor.online,
        lastSeenAt: descriptor.lastSeenAt,
        version: descriptor.version,
      });
    }
  }

  /**
   * Be told after this registry changes reachability or identity for an executor. This is the
   * low-level event an offline waiter subscribes to through the gateway's device directory, so
   * it does not have to poll the roster. Listener errors are contained: they cannot block a
   * `hello`, a lease expiry or an owner mutation.
   * @param listener - called synchronously after the change with the executor and reason.
   * @returns disposer that removes exactly this listener.
   */
  onChange(listener: (change: AgentRegistryChange) => void): () => void {
    if (typeof listener !== "function") throw new TypeError("registry listener must be a function");
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emit(agentId: AgentId, reason: AgentRegistryChange["reason"]): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener({ agentId, reason });
      } catch {
        // One observer must never turn a reachability update into a failed handshake.
      }
    }
  }

  get size(): number {
    return this.#entries.size;
  }

  list(): readonly AgentDescriptor[] {
    return [...this.#entries.values()].map((entry) => this.#project(entry));
  }

  get(agentId: AgentId): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    return entry ? this.#project(entry) : undefined;
  }

  /**
   * Insert or replace one executor at runtime (a new pairing, a re-authored static import, or a
   * store reconciliation). An existing entry keeps its reachability and `lastSeenAt` unless the
   * caller passes `online`; a missing `version` in the config does not erase the one already
   * reported. The configuration is otherwise the full source of truth for that descriptor.
   * @param config - executor configuration.
   * @returns the projected descriptor.
   */
  upsert(config: AgentConfig): AgentDescriptor {
    const existing = this.#entries.get(config.agentId);
    const descriptor = descriptorFromConfig(config, this.#options);
    const online = config.online ?? existing?.online ?? descriptor.online;
    const lastSeenAt = existing?.lastSeenAt ?? descriptor.lastSeenAt;
    const version = config.version ?? existing?.version;
    const entry: Entry = { descriptor, online, lastSeenAt, version };
    this.#entries.set(config.agentId, entry);
    const projected = this.#project(entry);
    this.#emit(config.agentId, existing === undefined ? "added" : "updated");
    return projected;
  }

  /**
   * Remove an executor so it is no longer listed or routable. Used when a device is revoked; the
   * durable audit row stays in the device store.
   * @param agentId - which executor.
   * @returns the descriptor as it was just before removal, or undefined.
   */
  remove(agentId: AgentId): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    this.#entries.delete(agentId);
    const projected = this.#project(entry);
    this.#emit(agentId, "removed");
    return projected;
  }

  /**
   * Change the display label without touching reachability or identity.
   * @param agentId - which executor.
   * @param label - new display label.
   * @returns the updated descriptor, or undefined when the executor is unknown.
   */
  rename(agentId: AgentId, label: string): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    entry.descriptor = { ...entry.descriptor, label };
    const projected = this.#project(entry);
    this.#emit(agentId, "renamed");
    return projected;
  }

  /**
   * Replace the capabilities a device reported at hello. The deployment's `allow` is separate and
   * is never derived from the device; the effective set remains `declared ∩ allow`.
   * @param agentId - which executor.
   * @param declared - capabilities the device claims.
   * @returns the updated descriptor, or undefined when the executor is unknown.
   */
  setDeclared(agentId: AgentId, declared: readonly AgentCapability[]): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    entry.descriptor = { ...entry.descriptor, declared: [...declared] };
    const projected = this.#project(entry);
    this.#emit(agentId, "updated");
    return projected;
  }

  /**
   * Replace the deployment allow list. This is operator data; a device hello must never feed its
   * body into this method.
   * @param agentId - which executor.
   * @param allow - deployment allow list.
   * @returns the updated descriptor, or undefined when the executor is unknown.
   */
  setAllow(agentId: AgentId, allow: readonly AgentCapability[]): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    entry.descriptor = { ...entry.descriptor, allow: [...allow] };
    const projected = this.#project(entry);
    this.#emit(agentId, "updated");
    return projected;
  }

  /**
   * Update the concurrency / lease limits persisted for an executor.
   * @param agentId - which executor.
   * @param limits - either limit; an omitted field stays as it was.
   * @returns the updated descriptor, or undefined when the executor is unknown.
   */
  setLimits(
    agentId: AgentId,
    limits: { readonly maxConcurrency?: number; readonly leaseTtlMs?: number },
  ): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    entry.descriptor = {
      ...entry.descriptor,
      ...(limits.maxConcurrency === undefined
        ? {}
        : { maxConcurrency: Math.max(1, Math.floor(limits.maxConcurrency)) }),
      ...(limits.leaseTtlMs === undefined ? {} : { leaseTtlMs: limits.leaseTtlMs }),
    };
    const projected = this.#project(entry);
    this.#emit(agentId, "updated");
    return projected;
  }

  /** Capabilities the deployment actually granted this executor (declared ∩ allow). */
  effective(agentId: AgentId): readonly AgentCapability[] {
    const entry = this.#entries.get(agentId);
    return entry
      ? effectiveCapabilities(entry.descriptor.declared, entry.descriptor.allow)
      : [];
  }

  /** Executors a task with these requirements could run on right now. */
  candidates(requires: readonly AgentCapability[]): readonly AgentDescriptor[] {
    const result: AgentDescriptor[] = [];
    for (const entry of this.#entries.values()) {
      if (!entry.online) continue;
      if (!satisfies(this.effective(entry.descriptor.agentId), requires)) continue;
      result.push(this.#project(entry));
    }
    return result;
  }

  /**
   * A transport saw this executor; it may receive work again.
   * @param agentId - which executor.
   * @param at - cloud time of the handshake.
   * @param version - the build the executor reported, when it reports one. Absent means "no news",
   *   not "no version": an older runner should not erase what a newer one already told us.
   */
  markSeen(agentId: AgentId, at = this.#now(), version?: string): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    entry.online = true;
    entry.lastSeenAt = at;
    if (version !== undefined) entry.version = version;
    const projected = this.#project(entry);
    this.#emit(agentId, "online");
    return projected;
  }

  /**
   * Flip executors whose last handshake is older than the window. A phone that was suspended,
   * or whose network died, otherwise stays "online" forever and keeps receiving work that can
   * only be reaped later.
   * @param now - cloud time.
   * @param windowMs - how long a handshake stays credible.
   * @returns the descriptors that were flipped offline.
   */
  expireStale(now: number, windowMs: number): readonly AgentDescriptor[] {
    if (windowMs <= 0) return [];
    const flipped: AgentDescriptor[] = [];
    for (const entry of this.#entries.values()) {
      if (!entry.online || entry.lastSeenAt === null) continue;
      if (now - entry.lastSeenAt <= windowMs) continue;
      entry.online = false;
      flipped.push(this.#project(entry));
      this.#emit(entry.descriptor.agentId, "offline");
    }
    return flipped;
  }

  /** A transport lost this executor; it stops being a routing candidate. */
  markOffline(agentId: AgentId): AgentDescriptor | undefined {
    const entry = this.#entries.get(agentId);
    if (!entry) return undefined;
    const wasOnline = entry.online;
    entry.online = false;
    const projected = this.#project(entry);
    if (wasOnline) this.#emit(agentId, "offline");
    return projected;
  }

  #project(entry: Entry): AgentDescriptor {
    return {
      ...entry.descriptor,
      online: entry.online,
      lastSeenAt: entry.lastSeenAt,
      // `exactOptionalPropertyTypes` forbids writing `version: undefined`, so spread it only
      // when there is something to say.
      ...(entry.version === undefined ? {} : { version: entry.version }),
    };
  }
}
