import type { DomainQuery, DomainScoped } from "../scope.ts";

export type ExperienceLifecycle = "active" | "deprecated" | "archived" | "soft_deleted";
export type ExperienceVisibility = "private" | "project" | "global";

export interface ExperienceEvent extends DomainScoped {
  readonly eventId: number;
  readonly experienceId: string;
  readonly supersedesId: number | null;
  readonly situation: string;
  readonly action: string;
  readonly outcome: string;
  readonly lesson: string;
  readonly conditions: readonly string[];
  readonly tags: readonly string[];
  readonly baseConfidence: number;
  readonly confidence: number;
  readonly successCount: number;
  readonly failureCount: number;
  /** Number of search hits recorded for this experience. */
  readonly hitCount?: number;
  /** Timestamp of the most recent search hit, or null when never hit. */
  readonly lastHitAt?: number | null;
  readonly lifecycle: ExperienceLifecycle;
  /** Why this version was written; set when an experience is forgotten. */
  readonly reason: string | null;
  readonly projectId: string | null;
  readonly visibility: ExperienceVisibility;
  readonly sourceRefs: readonly string[];
  readonly eventTime: number;
  readonly ingestedAt: number;
  readonly externalId: string | null;
}

export interface ExperienceDraft {
  readonly experienceId?: string;
  /** Defaults to the store's configured default domain. */
  readonly domainId?: string;
  readonly situation: string;
  readonly action?: string;
  readonly outcome?: string;
  readonly lesson: string;
  readonly conditions?: readonly string[];
  readonly tags?: readonly string[];
  readonly baseConfidence?: number;
  readonly projectId?: string | null;
  readonly visibility?: ExperienceVisibility;
  readonly sourceRefs?: readonly string[];
  readonly eventTime?: number;
  readonly externalId?: string | null;
}

export interface ExperienceSearchQuery extends DomainQuery {
  readonly situation: string;
  readonly tags?: readonly string[];
  readonly projectId?: string | null;
  readonly includeDeprecated?: boolean;
  readonly limit?: number;
}

export interface ExperienceHit {
  readonly experience: ExperienceEvent;
  readonly score: number;
}

export interface ExperienceListQuery extends DomainQuery {
  readonly lifecycle?: readonly ExperienceLifecycle[];
  readonly tags?: readonly string[];
  readonly projectId?: string | null;
  readonly limit?: number;
}

export interface ExperienceFeedbackInput {
  readonly experienceId: string;
  /** Defaults to the store's configured default domain. */
  readonly domainId?: string;
  readonly success: boolean;
  readonly sourceRef?: string | null;
}

export interface ExperienceFeedbackResult {
  readonly experienceId: string;
  readonly successCount: number;
  readonly failureCount: number;
  readonly confidence: number;
  readonly lifecycle: ExperienceLifecycle;
}

export interface ExperienceTransitionOptions {
  readonly reason?: string | null;
  readonly domainId?: string;
}

export interface ExperienceMaintenanceOptions {
  /** Maintain one domain at a time; omitted means the store's configured default domain. */
  readonly domainId?: string;
  readonly now?: number;
  readonly minFeedback?: number;
  readonly minConfidence?: number;
  readonly archiveAfterMs?: number;
  /** Active experiences not hit for this long have their base confidence decayed. */
  readonly decayAfterMs?: number;
  /** Base confidence step removed by each decay pass. */
  readonly decayStep?: number;
  /** Lower bound of the decayed base confidence. */
  readonly decayFloor?: number;
  /** Only decay when success + failure feedback is below this count. */
  readonly decayMinFeedback?: number;
  /** Hit count required to promote base confidence. */
  readonly promotionHits?: number;
  /** Base confidence step added by each promotion pass. */
  readonly promotionStep?: number;
  /** Upper bound of the promoted base confidence. */
  readonly promotionCap?: number;
}

export interface ExperienceMaintenanceResult {
  readonly deprecated: number;
  readonly archived: number;
  readonly decayed: number;
  readonly promoted: number;
}

export interface ExperienceStore {
  remember(draft: ExperienceDraft): Promise<{ experience: ExperienceEvent; created: boolean }>;
  search(query: ExperienceSearchQuery): Promise<readonly ExperienceHit[]>;
  searchSync(query: ExperienceSearchQuery): readonly ExperienceHit[];
  list(query?: ExperienceListQuery): Promise<readonly ExperienceEvent[]>;
  feedback(input: ExperienceFeedbackInput): Promise<ExperienceFeedbackResult>;
  transition(
    experienceId: string,
    to: ExperienceLifecycle,
    options?: ExperienceTransitionOptions,
  ): Promise<ExperienceEvent>;
  maintenance(options?: ExperienceMaintenanceOptions): Promise<ExperienceMaintenanceResult>;
  exportJsonl(
    query?: { readonly projectId?: string | null } & DomainQuery,
  ): AsyncIterable<string>;
  close(): Promise<void>;
}
