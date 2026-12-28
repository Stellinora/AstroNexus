import type { DomainQuery, DomainScoped, Visibility } from "../scope.ts";

/**
 * Provenance of a user-role message / episode. Synthetic user messages (goal, schedule, injected
 * system context, tool results) are recorded with their real source instead of being mistaken for
 * direct human input. Missing provenance from older logs is `unknown`, never `human`.
 */
export type EpisodeSource =
  | "human"
  | "goal"
  | "schedule"
  | "system"
  | "tool-result"
  | "unknown";

/** A forgotten episode keeps its row as a content-free tombstone. */
export type EpisodeLifecycle = "active" | "soft_deleted";

export const EPISODE_SOURCES: readonly EpisodeSource[] = [
  "human",
  "goal",
  "schedule",
  "system",
  "tool-result",
  "unknown",
];

const EPISODE_SOURCE_SET = new Set<string>(EPISODE_SOURCES);

/** Normalize a stored or caller-supplied value; absent/unrecognized values become `unknown`. */
export function normalizeEpisodeSource(value: unknown): EpisodeSource {
  return typeof value === "string" && EPISODE_SOURCE_SET.has(value)
    ? (value as EpisodeSource)
    : "unknown";
}

/** Episode scope defaults: `project` + projectId null is visible everywhere (legacy behavior). */
export const DEFAULT_EPISODE_VISIBILITY: Visibility = "project";

export function normalizeEpisodeVisibility(value: unknown): Visibility {
  return value === "private" || value === "project" || value === "global"
    ? value
    : DEFAULT_EPISODE_VISIBILITY;
}

export function normalizeEpisodeProjectId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export interface EpisodeMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly seq: number;
  /** Provenance for user-role messages; omitted on legacy rows (read as `unknown`). */
  readonly source?: EpisodeSource;
}

export interface EpisodeToolOutcome {
  readonly tool: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly code?: string;
  readonly exitCode?: number;
}

export interface Episode extends DomainScoped {
  readonly episodeId: number;
  readonly sessionId: string;
  readonly turn: number;
  readonly transcript: readonly EpisodeMessage[];
  /** Provenance of the user message that drove this turn; legacy rows are `unknown`. */
  readonly source: EpisodeSource;
  /** Owning project; null for unscoped/legacy episodes (visible to every scope). */
  readonly projectId: string | null;
  /** Scope visibility; legacy/unscoped rows default to `project`. */
  readonly visibility: Visibility;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly reflectedAt: number | null;
  /** Reflexion attempts already spent on this episode; unreflected episodes stop being retried at the cap. */
  readonly attempts: number;
  /** `soft_deleted` tombstones retain metadata but their transcript has been purged. */
  readonly lifecycle: EpisodeLifecycle;
  /** When the owner forgot this episode, or null while active. */
  readonly forgottenAt: number | null;
  /** Owner-supplied forget reason, or null. */
  readonly forgottenReason: string | null;
  /** Why the turn ended (completed/aborted/error with compact detail); null for legacy rows. */
  readonly endReason?: string | null;
  /** Mechanical tool call outcomes for the turn; empty for legacy rows. */
  readonly toolOutcomes?: readonly EpisodeToolOutcome[];
}

export interface EpisodeInput {
  readonly sessionId: string;
  /** Defaults to the store's configured default domain. */
  readonly domainId?: string;
  readonly turn: number;
  readonly transcript: readonly EpisodeMessage[];
  /** Defaults to `unknown` when the caller cannot establish provenance. */
  readonly source?: EpisodeSource;
  /** Defaults to null. Unscoped episodes stay visible to every reader scope. */
  readonly projectId?: string | null;
  /** Defaults to `project`; `global` is visible to every scope. */
  readonly visibility?: Visibility;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly endReason?: string | null;
  readonly toolOutcomes?: readonly EpisodeToolOutcome[];
}

/**
 * Reader scope for `recentUnreflected`. Omitted domain means the configured default domain;
 * omitted projectId keeps the legacy project-agnostic read.
 */
export interface EpisodeScope extends DomainQuery {
  readonly projectId?: string | null;
}

export interface EpisodeForgetOptions extends DomainQuery {
  readonly reason?: string | null;
}

export interface EpisodeForgetResult {
  readonly episode: Episode;
  /** True when the episode was already forgotten; the first tombstone is left untouched. */
  readonly alreadyForgotten: boolean;
}

/** Filters for an owner-facing episode list page. */
export interface EpisodeListQuery extends DomainQuery {
  /** Maximum rows in this page; defaults to 50. */
  readonly limit?: number;
  /** Return only rows with an id smaller than this cursor. */
  readonly beforeId?: number;
  /** Restrict to one project; omitted or null returns every project. */
  readonly projectId?: string | null;
  /** Include forgotten tombstones. Defaults to false so ordinary reads stay active-only. */
  readonly includeForgotten?: boolean;
}

export interface EpisodeListPage {
  readonly episodes: readonly Episode[];
  /** Pass as `beforeId` to read the next (older) page, or null when there is no more. */
  readonly nextBeforeId: number | null;
}

export interface EpisodeStore {
  record(input: EpisodeInput): Promise<Episode>;
  /** Read one episode, including a forgotten tombstone. */
  get(episodeId: number, options?: DomainQuery): Promise<Episode | undefined>;
  /**
   * Episodes awaiting reflection, oldest first. Forgotten episodes are never returned.
   * @param limit maximum rows to return.
   * @param maxAttempts episodes with this many failed attempts are skipped, so one unusable
   * transcript cannot block the queue forever.
   * @param scope optional reader scope; matches `isVisible` (global, unscoped, or same project).
   */
  recentUnreflected(
    limit?: number,
    maxAttempts?: number,
    scope?: EpisodeScope,
  ): Promise<readonly Episode[]>;
  markReflected(episodeIds: readonly number[], options?: DomainQuery): Promise<void>;
  /** Record one failed distillation attempt without consuming the episode. */
  markAttempt(episodeIds: readonly number[], options?: DomainQuery): Promise<void>;
  /** Unreflected, unforgotten episodes that already hit the attempt cap and will not be retried. */
  countAbandoned(maxAttempts?: number, options?: DomainQuery): Promise<number>;
  /**
   * Newest-first page for the owner UI. Forgotten tombstones are omitted unless requested;
   * `nextBeforeId` is the cursor for the following older page.
   */
  list(query?: EpisodeListQuery): Promise<EpisodeListPage>;
  /**
   * Forget one episode: keep its metadata row as a tombstone and purge its transcript, tool
   * outcomes and end reason. Repeating the call is a no-op that reports `alreadyForgotten`.
   * Missing ids throw. The stored reason is trimmed and bounded; a later repeat cannot rewrite it.
   */
  forget(episodeId: number, options?: EpisodeForgetOptions): Promise<EpisodeForgetResult>;
  /** Return the subset of ids that still exist and are not forgotten. */
  unforgottenIds(
    episodeIds: readonly number[],
    options?: DomainQuery,
  ): Promise<readonly number[]>;
  /**
   * Drop reflected transcripts older than the cutoff. Unreflected episodes are never touched:
   * they are still the only copy of something the reflection pipeline has not consumed yet.
   * Forgotten tombstones are never pruned: they carry no content and prevent a later session
   * backfill from recreating the episode.
   * @param olderThanMs - retention window; a non-positive window disables pruning.
   * @param now - cloud time.
   * @returns how many rows were removed.
   */
  pruneReflected(olderThanMs: number, now?: number, options?: DomainQuery): Promise<number>;
  /**
   * Export episodes (optionally scoped to one project) as JSONL, oldest first. Forgotten
   * tombstones are omitted unless `includeForgotten` is set; they then export with empty
   * transcripts and their forget metadata.
   */
  exportJsonl(query?: {
    readonly projectId?: string | null;
    readonly includeForgotten?: boolean;
  } & DomainQuery): AsyncIterable<string>;
  close(): Promise<void>;
}
