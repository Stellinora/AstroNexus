import { randomUUID } from "node:crypto";

import { buildBootSnapshot, effectiveAccessScore } from "./boot.ts";
import { emptyKindCounts, emptyLifecycleCounts } from "./counts.ts";
import type {
  BootRequest,
  BootSnapshot,
  CorrectInput,
  CorrectResult,
  IngestInput,
  IngestResult,
  ListQuery,
  MaintenanceOptions,
  MaintenanceResult,
  MemoryEvent,
  MemoryKind,
  MemoryLifecycle,
  MemoryStats,
  MemoryStore,
  RetrieveQuery,
  RetrievalHit,
} from "./contracts.ts";
import { planMaintenance } from "./maintenance.ts";
import { matchQuery } from "../search/lexical.ts";
import {
  DEFAULT_DOMAIN_ID,
  isProjectVisible,
  isVisible,
  normalizeDomainId,
  resolveDomainQuery,
} from "../scope.ts";
import type { DomainQuery } from "../scope.ts";

export interface FakeStoreOptions {
  readonly now?: () => number;
  readonly defaultDomainId?: string;
}

export class FakeMemoryStore implements MemoryStore {
  readonly #events: MemoryEvent[] = [];
  readonly #access = new Map<string, { count: number; last: number }>();
  readonly #reflected = new Set<number>();
  readonly #now: () => number;
  readonly #defaultDomainId: string;
  #nextId = 1;

  constructor(options: FakeStoreOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#defaultDomainId = normalizeDomainId(options.defaultDomainId, DEFAULT_DOMAIN_ID);
  }

  async ingest(input: IngestInput): Promise<IngestResult> {
    const domainId = this.#domainFor(input.domainId);
    if (input.externalId) {
      const existing = this.#events.find((event) => event.externalId === input.externalId);
      if (existing) {
        if (existing.domainId !== domainId) {
          throw new Error(`externalId belongs to another domain: ${input.externalId}`);
        }
        return { event: existing, created: false };
      }
    }
    if (
      input.memoryId &&
      this.#events.some(
        (event) => event.memoryId === input.memoryId && event.domainId !== domainId,
      )
    ) {
      throw new Error(`memoryId belongs to another domain: ${input.memoryId}`);
    }
    const event = this.#append({
      memoryId: input.memoryId ?? randomUUID(),
      domainId,
      supersedesId: null,
      kind: input.kind,
      payload: input.payload,
      searchText: input.searchText ?? JSON.stringify(input.payload),
      eventTime: input.eventTime ?? this.#now(),
      lifecycle: "active",
      projectId: input.projectId ?? null,
      visibility: input.visibility ?? "private",
      sourceRef: input.sourceRef ?? null,
      externalId: input.externalId ?? null,
    });
    return { event, created: true };
  }

  async correct(input: CorrectInput): Promise<CorrectResult> {
    const domainId = this.#domainFor(input.domainId);
    const current = this.#head(input.memoryId, domainId);
    if (!current) throw new Error(`memory not found: ${input.memoryId}`);
    if (input.externalId) {
      const existing = this.#events.find((event) => event.externalId === input.externalId);
      if (existing && existing.domainId !== current.domainId) {
        throw new Error(`externalId belongs to another domain: ${input.externalId}`);
      }
    }
    const event = this.#append({
      memoryId: input.memoryId,
      domainId: current.domainId,
      supersedesId: current.eventId,
      kind: input.kind ?? current.kind,
      payload: input.payload ?? current.payload,
      searchText: input.searchText ?? current.searchText,
      eventTime: this.#now(),
      lifecycle: "active",
      projectId: input.projectId !== undefined ? input.projectId : current.projectId,
      visibility: input.visibility ?? current.visibility,
      sourceRef: input.sourceRef ?? current.sourceRef,
      externalId: input.externalId ?? null,
    });
    return { event, previousEventId: current.eventId };
  }

  async transition(
    memoryId: string,
    to: MemoryLifecycle,
    options: { readonly domainId?: string } = {},
  ): Promise<MemoryEvent> {
    const domainId = this.#domainFor(options.domainId);
    const current = this.#head(memoryId, domainId);
    if (!current) throw new Error(`memory not found: ${memoryId}`);
    if (current.lifecycle === to) return current;
    return this.#append({
      memoryId,
      domainId: current.domainId,
      supersedesId: current.eventId,
      kind: current.kind,
      payload: current.payload,
      searchText: current.searchText,
      eventTime: this.#now(),
      lifecycle: to,
      projectId: current.projectId,
      visibility: current.visibility,
      sourceRef: current.sourceRef,
      externalId: null,
    });
  }

  async retrieve(query: RetrieveQuery): Promise<readonly RetrievalHit[]> {
    const limit = query.limit ?? 10;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    const hits: RetrievalHit[] = [];
    for (const event of this.#heads()) {
      if (event.lifecycle !== "active") continue;
      if (!matchesDomainVisibility(event, query, selection, this.#defaultDomainId)) continue;
      if (query.kind && event.kind !== query.kind) continue;
      if (query.sourceRefPrefix && !(event.sourceRef ?? "").startsWith(query.sourceRefPrefix)) continue;
      const score = matchQuery(event.searchText, query.text);
      if (score === 0) continue;
      hits.push({ event, score });
    }
    hits.sort((left, right) => right.score - left.score || right.event.eventTime - left.event.eventTime);
    const result = hits.slice(0, limit);
    for (const hit of result) this.#recordAccess(hit.event.memoryId);
    return result;
  }

  boot(request: BootRequest = {}): BootSnapshot {
    const now = this.#now();
    const domainId = this.#domainFor(request.domainId);
    const scores = new Map(
      [...this.#access].map(
        ([memoryId, value]) =>
          [memoryId, effectiveAccessScore(value.count, value.last, now)] as const,
      ),
    );
    return buildBootSnapshot(this.#heads(), { ...request, domainId }, scores);
  }

  async list(query: ListQuery = {}): Promise<readonly MemoryEvent[]> {
    const lifecycles = query.lifecycles ?? ["active"];
    const limit = query.limit ?? 50;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    return this.#heads()
      .filter((event) => lifecycles.includes(event.lifecycle))
      .filter((event) => matchesDomainVisibility(event, query, selection, this.#defaultDomainId))
      .filter((event) => (query.kind ? event.kind === query.kind : true))
      .sort((left, right) => right.eventTime - left.eventTime)
      .slice(0, limit);
  }

  async maintenance(options: MaintenanceOptions = {}): Promise<MaintenanceResult> {
    const domainId = this.#domainFor(options.domainId);
    const heads = this.#heads().filter((event) => event.domainId === domainId);
    const plan = planMaintenance(heads, options, this.#access);
    for (const action of plan.actions) {
      await this.transition(action.memoryId, action.to, { domainId });
    }
    return plan.result;
  }

  async recentUnreflected(
    limit = 50,
    options?: DomainQuery,
  ): Promise<readonly MemoryEvent[]> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    return this.#events
      .filter((event) => selection.allDomains || event.domainId === selection.domainId)
      .filter((event) => !this.#reflected.has(event.eventId))
      .filter((event) => event.sourceRef !== null)
      .filter((event) => !(event.sourceRef ?? "").startsWith("reflection:"))
      .filter((event) => event.kind === "fact" || event.kind === "reflection")
      .slice(0, limit);
  }

  async markReflected(eventIds: readonly number[], options?: DomainQuery): Promise<void> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    for (const eventId of eventIds) {
      const event = this.#events.find((candidate) => candidate.eventId === eventId);
      if (event === undefined) continue;
      if (!selection.allDomains && event.domainId !== selection.domainId) continue;
      this.#reflected.add(eventId);
    }
  }

  async stats(options?: DomainQuery): Promise<MemoryStats> {
    const selection = resolveDomainQuery(options, this.#defaultDomainId);
    const inDomain = (event: MemoryEvent): boolean =>
      selection.allDomains || event.domainId === selection.domainId;
    const heads = this.#heads().filter(inDomain);
    const byKind = emptyKindCounts();
    const byLifecycle = emptyLifecycleCounts();
    for (const event of heads) {
      byKind[event.kind] += 1;
      byLifecycle[event.lifecycle] += 1;
    }
    return {
      totalEvents: this.#events.filter(inDomain).length,
      active: byLifecycle.active,
      byKind,
      byLifecycle,
    };
  }

  async *exportJsonl(
    query?: { readonly projectId?: string | null } & DomainQuery,
  ): AsyncIterable<string> {
    const projectId = query?.projectId;
    const selection = resolveDomainQuery(query, this.#defaultDomainId);
    for (const event of this.#events) {
      if (!selection.allDomains && event.domainId !== selection.domainId) continue;
      if (projectId !== undefined && projectId !== null && event.projectId !== projectId) continue;
      yield `${JSON.stringify(event)}\n`;
    }
  }

  async close(): Promise<void> {}

  #recordAccess(memoryId: string): void {
    const current = this.#access.get(memoryId);
    this.#access.set(memoryId, {
      count: (current?.count ?? 0) + 1,
      last: this.#now(),
    });
  }

  #append(input: Omit<MemoryEvent, "eventId" | "ingestedAt">): MemoryEvent {
    const event: MemoryEvent = {
      ...input,
      eventId: this.#nextId,
      ingestedAt: this.#now(),
    };
    this.#nextId += 1;
    this.#events.push(event);
    return event;
  }

  #head(memoryId: string, domainId: string | null): MemoryEvent | undefined {
    const superseded = new Set(
      this.#events
        .filter((event) => event.supersedesId !== null)
        .map((event) => event.supersedesId as number),
    );
    let latest: MemoryEvent | undefined;
    for (const event of this.#events) {
      if (event.memoryId !== memoryId || superseded.has(event.eventId)) continue;
      if (domainId !== null && event.domainId !== domainId) continue;
      if (!latest || event.eventId > latest.eventId) latest = event;
    }
    return latest;
  }

  #heads(): MemoryEvent[] {
    const superseded = new Set(
      this.#events
        .filter((event) => event.supersedesId !== null)
        .map((event) => event.supersedesId as number),
    );
    return this.#events.filter((event) => !superseded.has(event.eventId));
  }

  #domainFor(value: string | undefined): string {
    return normalizeDomainId(value, this.#defaultDomainId);
  }
}

function matchesDomainVisibility(
  event: MemoryEvent,
  query: { readonly projectId?: string | null },
  selection: { readonly domainId: string | null; readonly allDomains: boolean },
  defaultDomainId: string,
): boolean {
  if (selection.allDomains) return isProjectVisible(event, query.projectId ?? null);
  return isVisible(event, query.projectId ?? null, selection.domainId ?? defaultDomainId);
}
