import type { Visibility } from "../scope.ts";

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

export interface Episode {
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
  /** Why the turn ended (completed/aborted/error with compact detail); null for legacy rows. */
  readonly endReason?: string | null;
  /** Mechanical tool call outcomes for the turn; empty for legacy rows. */
  readonly toolOutcomes?: readonly EpisodeToolOutcome[];
}

export interface EpisodeInput {
  readonly sessionId: string;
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

/** Reader scope for `recentUnreflected`; omitted scope means no filtering. */
export interface EpisodeScope {
  readonly projectId?: string | null;
}

export interface EpisodeStore {
  record(input: EpisodeInput): Promise<Episode>;
  /**
   * Episodes awaiting reflection, oldest first.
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
  markReflected(episodeIds: readonly number[]): Promise<void>;
  /** Record one failed distillation attempt without consuming the episode. */
  markAttempt(episodeIds: readonly number[]): Promise<void>;
  /** Unreflected episodes that already hit the attempt cap and will not be retried. */
  countAbandoned(maxAttempts?: number): Promise<number>;
  /**
   * Drop reflected transcripts older than the cutoff. Unreflected episodes are never touched:
   * they are still the only copy of something the reflection pipeline has not consumed yet.
   * @param olderThanMs - retention window; a non-positive window disables pruning.
   * @param now - cloud time.
   * @returns how many rows were removed.
   */
  pruneReflected(olderThanMs: number, now?: number): Promise<number>;
  /** Export every episode (optionally scoped to one project) as JSONL, oldest first. */
  exportJsonl(query?: { readonly projectId?: string | null }): AsyncIterable<string>;
  close(): Promise<void>;
}
