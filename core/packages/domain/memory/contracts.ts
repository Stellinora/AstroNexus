import type { Visibility } from "../scope.ts";

export type MemoryKind =
  | "fact"
  | "preference"
  | "decision"
  | "workflow"
  | "blocker"
  | "reflection";

export type MemoryLifecycle = "active" | "decayed" | "archived" | "soft_deleted";

export interface MemoryEvent {
  readonly eventId: number;
  readonly memoryId: string;
  readonly supersedesId: number | null;
  readonly kind: MemoryKind;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly searchText: string;
  readonly eventTime: number;
  readonly ingestedAt: number;
  readonly lifecycle: MemoryLifecycle;
  readonly projectId: string | null;
  readonly visibility: Visibility;
  readonly sourceRef: string | null;
  readonly externalId: string | null;
}

export interface IngestInput {
  readonly memoryId?: string;
  readonly kind: MemoryKind;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly searchText?: string;
  readonly eventTime?: number;
  readonly sourceRef?: string | null;
  readonly externalId?: string | null;
  readonly projectId?: string | null;
  readonly visibility?: Visibility;
}

export interface IngestResult {
  readonly event: MemoryEvent;
  readonly created: boolean;
}

export interface CorrectInput {
  readonly memoryId: string;
  readonly kind?: MemoryKind;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly searchText?: string;
  readonly sourceRef?: string | null;
  readonly externalId?: string | null;
  readonly projectId?: string | null;
  readonly visibility?: Visibility;
}

export interface CorrectResult {
  readonly event: MemoryEvent;
  readonly previousEventId: number | null;
}

export interface RetrieveQuery {
  readonly text: string;
  readonly kind?: MemoryKind;
  readonly sourceRefPrefix?: string;
  readonly projectId?: string | null;
  readonly limit?: number;
}

export interface RetrievalHit {
  readonly event: MemoryEvent;
  readonly score: number;
}

export interface ListQuery {
  readonly kind?: MemoryKind;
  readonly lifecycles?: readonly MemoryLifecycle[];
  readonly projectId?: string | null;
  readonly limit?: number;
}

export interface BootRequest {
  readonly tokenBudget?: number;
  readonly maxItems?: number;
  readonly kinds?: readonly MemoryKind[];
  readonly projectId?: string | null;
  /**
   * When true and projectId is set, boot only injects memories belonging to that project
   * (or global-scoped memories); legacy unscoped private memories are hidden.
   */
  readonly scopeStrict?: boolean;
}

export interface BootItem {
  readonly memoryId: string;
  readonly kind: MemoryKind;
  readonly text: string;
  readonly sourceRef: string | null;
}

export interface BootSnapshot {
  readonly items: readonly BootItem[];
  readonly text: string;
  readonly tokenEstimate: number;
}

export interface MemoryStore {
  ingest(input: IngestInput): Promise<IngestResult>;
  correct(input: CorrectInput): Promise<CorrectResult>;
  transition(memoryId: string, to: MemoryLifecycle): Promise<MemoryEvent>;
  retrieve(query: RetrieveQuery): Promise<readonly RetrievalHit[]>;
  list(query?: ListQuery): Promise<readonly MemoryEvent[]>;
  recentUnreflected(limit?: number): Promise<readonly MemoryEvent[]>;
  markReflected(eventIds: readonly number[]): Promise<void>;
  maintenance(options?: MaintenanceOptions): Promise<MaintenanceResult>;
  stats(): Promise<MemoryStats>;
  boot(request?: BootRequest): BootSnapshot;
  exportJsonl(query?: { readonly projectId?: string | null }): AsyncIterable<string>;
  close(): Promise<void>;
}

export interface MaintenanceOptions {
  readonly now?: number;
  /** Inactivity window after which an active memory decays; falls back to eventTime. */
  readonly decayAfterMs?: number;
  readonly archiveAfterMs?: number;
  /** Recent accesses within this window protect an active memory from decay. */
  readonly accessGraceMs?: number;
  /** Frequent access count protects an active memory from decay. */
  readonly highAccessCount?: number;
}

export interface MaintenanceResult {
  readonly archivedDuplicates: number;
  readonly decayed: number;
  readonly archived: number;
}

export interface MemoryStats {
  readonly totalEvents: number;
  readonly active: number;
  readonly byKind: Readonly<Record<MemoryKind, number>>;
  readonly byLifecycle: Readonly<Record<MemoryLifecycle, number>>;
}
