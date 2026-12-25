import { randomUUID } from "node:crypto";

import { computeConfidence } from "./confidence.ts";
import { looseMatchScore } from "../search/lexical.ts";
import { isVisible } from "../scope.ts";
import type {
  ExperienceDraft,
  ExperienceEvent,
  ExperienceFeedbackInput,
  ExperienceFeedbackResult,
  ExperienceHit,
  ExperienceLifecycle,
  ExperienceListQuery,
  ExperienceMaintenanceOptions,
  ExperienceMaintenanceResult,
  ExperienceSearchQuery,
  ExperienceStore,
  ExperienceTransitionOptions,
  ExperienceVisibility,
} from "./contracts.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

interface StoredExperience {
  eventId: number;
  experienceId: string;
  supersedesId: number | null;
  situation: string;
  action: string;
  outcome: string;
  lesson: string;
  conditions: string[];
  tags: string[];
  baseConfidence: number;
  lifecycle: ExperienceLifecycle;
  reason: string | null;
  projectId: string | null;
  visibility: ExperienceVisibility;
  sourceRefs: string[];
  eventTime: number;
  ingestedAt: number;
  externalId: string | null;
}

export interface FakeExperienceStoreOptions {
  readonly now?: () => number;
}

export class FakeExperienceStore implements ExperienceStore {
  readonly #events: StoredExperience[] = [];
  readonly #feedback = new Map<string, { success: number; failure: number }>();
  readonly #hits = new Map<string, { count: number; last: number }>();
  readonly #lastChange = new Map<string, number>();
  readonly #promotedAt = new Map<string, number>();
  readonly #now: () => number;
  #nextId = 1;

  constructor(options: FakeExperienceStoreOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
  }

  async remember(
    draft: ExperienceDraft,
  ): Promise<{ experience: ExperienceEvent; created: boolean }> {
    if (draft.externalId) {
      const existing = this.#events.find((event) => event.externalId === draft.externalId);
      if (existing) return { experience: this.#view(existing), created: false };
    }
    if (!draft.experienceId) {
      const key = normalizeSituation(draft.situation);
      const existing = this.#heads().find(
        (event) =>
          event.lifecycle === "active" &&
          event.projectId === (draft.projectId ?? null) &&
          key !== "" &&
          normalizeSituation(event.situation) === key,
      );
      if (existing) {
        existing.sourceRefs = normalizeList([...existing.sourceRefs, ...(draft.sourceRefs ?? [])]);
        existing.tags = normalizeList([...existing.tags, ...(draft.tags ?? [])]);
        existing.conditions = normalizeList([...existing.conditions, ...(draft.conditions ?? [])]);
        existing.eventTime = Math.max(existing.eventTime, draft.eventTime ?? this.#now());
        return { experience: this.#view(existing), created: false };
      }
    }
    const experienceId = draft.experienceId ?? randomUUID();
    let supersedesId: number | null = null;
    if (draft.experienceId) {
      const head = this.#head(draft.experienceId);
      if (!head) throw new Error(`experience not found: ${draft.experienceId}`);
      supersedesId = head.eventId;
    }
    const event = this.#append({
      experienceId,
      supersedesId,
      situation: draft.situation.trim(),
      action: (draft.action ?? "").trim(),
      outcome: (draft.outcome ?? "").trim(),
      lesson: draft.lesson.trim(),
      conditions: normalizeList(draft.conditions),
      tags: normalizeList(draft.tags),
      baseConfidence: clamp(draft.baseConfidence ?? 0.6),
      lifecycle: "active",
      reason: null,
      projectId: draft.projectId ?? null,
      visibility: draft.visibility ?? "private",
      sourceRefs: [...(draft.sourceRefs ?? [])],
      eventTime: draft.eventTime ?? this.#now(),
      externalId: draft.externalId ?? null,
    });
    return { experience: this.#view(event), created: true };
  }

  async search(query: ExperienceSearchQuery): Promise<readonly ExperienceHit[]> {
    return this.#search(query);
  }

  searchSync(query: ExperienceSearchQuery): readonly ExperienceHit[] {
    return this.#search(query);
  }

  #search(query: ExperienceSearchQuery): readonly ExperienceHit[] {
    const needle = query.situation.trim().toLowerCase();
    const tags = normalizeList(query.tags);
    const limit = query.limit ?? 10;
    const hits: ExperienceHit[] = [];
    for (const event of this.#heads()) {
      if (!query.includeDeprecated && event.lifecycle !== "active") continue;
      if (!isVisible(event, query.projectId ?? null)) continue;
      if (!tags.every((tag) => event.tags.includes(tag))) continue;
      const haystack = `${event.situation}\n${event.lesson}\n${event.tags.join(" ")}`.toLowerCase();
      const matchScore = looseMatchScore(haystack, needle);
      if (needle !== "" && matchScore === 0) continue;
      const view = this.#view(event);
      const tagScore = tags.length === 0 ? 0 : tags.length / Math.max(1, event.tags.length);
      hits.push({
        experience: view,
        score: (needle === "" ? 1 : matchScore) + tagScore + view.confidence,
      });
    }
    hits.sort((left, right) => right.score - left.score);
    const at = this.#now();
    return hits.slice(0, limit).map((hit) => {
      const stats = this.#hits.get(hit.experience.experienceId) ?? { count: 0, last: 0 };
      stats.count += 1;
      stats.last = at;
      this.#hits.set(hit.experience.experienceId, stats);
      return {
        experience: { ...hit.experience, hitCount: stats.count, lastHitAt: at },
        score: hit.score,
      };
    });
  }

  async list(query: ExperienceListQuery = {}): Promise<readonly ExperienceEvent[]> {
    const lifecycles = query.lifecycle ?? ["active"];
    const tags = normalizeList(query.tags);
    const limit = query.limit ?? 50;
    return this.#heads()
      .filter((event) => lifecycles.includes(event.lifecycle))
      .filter((event) => isVisible(event, query.projectId ?? null))
      .filter((event) => tags.every((tag) => event.tags.includes(tag)))
      .sort((left, right) => right.eventTime - left.eventTime)
      .slice(0, limit)
      .map((event) => this.#view(event));
  }

  async feedback(input: ExperienceFeedbackInput): Promise<ExperienceFeedbackResult> {
    const head = this.#head(input.experienceId);
    if (!head) throw new Error(`experience not found: ${input.experienceId}`);
    const current = this.#feedback.get(input.experienceId) ?? { success: 0, failure: 0 };
    if (input.success) current.success += 1;
    else current.failure += 1;
    this.#feedback.set(input.experienceId, current);
    const confidence = computeConfidence(head.baseConfidence, current.success, current.failure);
    return {
      experienceId: input.experienceId,
      successCount: current.success,
      failureCount: current.failure,
      confidence,
      lifecycle: head.lifecycle,
    };
  }

  async transition(
    experienceId: string,
    to: ExperienceLifecycle,
    options: ExperienceTransitionOptions = {},
  ): Promise<ExperienceEvent> {
    const head = this.#head(experienceId);
    if (!head) throw new Error(`experience not found: ${experienceId}`);
    if (head.lifecycle === to) return this.#view(head);
    const event = this.#append({
      ...head,
      supersedesId: head.eventId,
      lifecycle: to,
      reason: normalizeReason(options.reason),
    });
    return this.#view(event);
  }

  async maintenance(
    options: ExperienceMaintenanceOptions = {},
  ): Promise<ExperienceMaintenanceResult> {
    const now = options.now ?? this.#now();
    const minFeedback = options.minFeedback ?? 5;
    const minConfidence = options.minConfidence ?? 0.3;
    const archiveAfterMs = options.archiveAfterMs ?? 180 * DAY_MS;
    const decayAfterMs = options.decayAfterMs ?? 30 * DAY_MS;
    const decayStep = options.decayStep ?? 0.05;
    const decayFloor = options.decayFloor ?? 0.05;
    const decayMinFeedback = options.decayMinFeedback ?? 3;
    const promotionHits = options.promotionHits ?? 5;
    const promotionStep = options.promotionStep ?? 0.05;
    const promotionCap = options.promotionCap ?? 0.95;
    let deprecated = 0;
    let archived = 0;
    let decayed = 0;
    let promoted = 0;

    for (const head of this.#heads()) {
      const counts = this.#feedback.get(head.experienceId) ?? { success: 0, failure: 0 };
      const total = counts.success + counts.failure;
      const confidence = computeConfidence(head.baseConfidence, counts.success, counts.failure);
      if (head.lifecycle === "active" && total >= minFeedback && confidence < minConfidence) {
        await this.transition(head.experienceId, "deprecated");
        deprecated += 1;
        continue;
      }
      if (head.lifecycle === "deprecated" && now - head.eventTime > archiveAfterMs) {
        await this.transition(head.experienceId, "archived");
        archived += 1;
        continue;
      }
      if (head.lifecycle !== "active") continue;

      const hits = this.#hits.get(head.experienceId) ?? { count: 0, last: 0 };
      const lastActivity = hits.count > 0 && hits.last > 0 ? hits.last : head.eventTime;
      const lastChangedAt = this.#lastChange.get(head.experienceId) ?? 0;
      if (
        total < decayMinFeedback &&
        now - lastActivity > decayAfterMs &&
        now - lastChangedAt > decayAfterMs
      ) {
        const next = Math.max(decayFloor, head.baseConfidence - decayStep);
        if (next < head.baseConfidence) {
          head.baseConfidence = next;
          this.#lastChange.set(head.experienceId, now);
          decayed += 1;
          continue;
        }
      }
      const promotedAt = this.#promotedAt.get(head.experienceId) ?? 0;
      if (
        hits.count >= promotionHits &&
        counts.success > counts.failure &&
        hits.count - promotedAt >= promotionHits
      ) {
        const next = Math.min(promotionCap, head.baseConfidence + promotionStep);
        if (next > head.baseConfidence) {
          head.baseConfidence = next;
          this.#lastChange.set(head.experienceId, now);
          this.#promotedAt.set(head.experienceId, hits.count);
          promoted += 1;
        }
      }
    }
    return { deprecated, archived, decayed, promoted };
  }

  async close(): Promise<void> {}

  async *exportJsonl(): AsyncIterable<string> {
    for (const event of this.#events) {
      yield `${JSON.stringify(this.#view(event))}\n`;
    }
  }

  #view(event: StoredExperience): ExperienceEvent {
    const counts = this.#feedback.get(event.experienceId) ?? { success: 0, failure: 0 };
    return {
      ...event,
      confidence: computeConfidence(event.baseConfidence, counts.success, counts.failure),
      successCount: counts.success,
      failureCount: counts.failure,
      hitCount: this.#hits.get(event.experienceId)?.count ?? 0,
      lastHitAt: (this.#hits.get(event.experienceId)?.last ?? 0) || null,
    };
  }

  #append(input: Omit<StoredExperience, "eventId" | "ingestedAt">): StoredExperience {
    const event: StoredExperience = {
      ...input,
      eventId: this.#nextId,
      ingestedAt: this.#now(),
    };
    this.#nextId += 1;
    this.#events.push(event);
    return event;
  }

  #head(experienceId: string): StoredExperience | undefined {
    const superseded = new Set(
      this.#events
        .filter((event) => event.supersedesId !== null)
        .map((event) => event.supersedesId as number),
    );
    let latest: StoredExperience | undefined;
    for (const event of this.#events) {
      if (event.experienceId !== experienceId || superseded.has(event.eventId)) continue;
      if (!latest || event.eventId > latest.eventId) latest = event;
    }
    return latest;
  }

  #heads(): StoredExperience[] {
    const superseded = new Set(
      this.#events
        .filter((event) => event.supersedesId !== null)
        .map((event) => event.supersedesId as number),
    );
    return this.#events.filter((event) => !superseded.has(event.eventId));
  }
}

function normalizeList(values: readonly string[] | undefined): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeReason(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function normalizeSituation(situation: string): string {
  return situation
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}
