import type { ExperienceEvent, ExperienceHit } from "./contracts.ts";

export interface ExperienceInjectionOptions {
  readonly maxItems?: number;
  readonly maxChars?: number;
  readonly minConfidence?: number;
  /** Minimum search score; defaults to 0 so existing unscored callers keep every hit. */
  readonly minScore?: number;
  readonly excludeIds?: ReadonlySet<string>;
}

export interface ExperienceInjection {
  readonly items: readonly ExperienceEvent[];
  readonly text: string;
}

export const EXPERIENCE_HEADER = "Known experience (use only if relevant):";

export function selectExperienceForInjection(
  hits: readonly ExperienceHit[],
  options: ExperienceInjectionOptions = {},
): ExperienceInjection {
  const maxItems = options.maxItems ?? 2;
  const maxChars = options.maxChars ?? 400;
  const minConfidence = options.minConfidence ?? 0.3;
  const minScore = options.minScore ?? 0;
  const excludeIds = options.excludeIds ?? new Set<string>();

  const items: ExperienceEvent[] = [];
  const lines: string[] = [];
  const seenIds = new Set<string>();
  const seenLines = new Set<string>();

  for (const hit of hits) {
    if (items.length >= maxItems) break;
    const experience = hit.experience;
    if (typeof hit.score === "number" && Number.isFinite(hit.score) && hit.score < minScore) {
      continue;
    }
    if (experience.lifecycle !== "active") continue;
    if (experience.confidence < minConfidence) continue;
    if (excludeIds.has(experience.experienceId)) continue;
    if (seenIds.has(experience.experienceId)) continue;

    const line = formatLine(experience);
    const lineKey = line.replace(/\s+/g, " ").trim();
    if (seenLines.has(lineKey)) continue;
    const candidate = [EXPERIENCE_HEADER, ...lines, line].join("\n");
    if (candidate.length > maxChars) continue;

    items.push(experience);
    lines.push(line);
    seenIds.add(experience.experienceId);
    seenLines.add(lineKey);
  }

  if (items.length === 0) return { items: [], text: "" };
  return { items, text: [EXPERIENCE_HEADER, ...lines].join("\n") };
}

function formatLine(experience: ExperienceEvent): string {
  const action = experience.action ? `; action: ${experience.action}` : "";
  return `- When ${experience.situation} → ${experience.lesson}${action} (confidence ${experience.confidence.toFixed(2)})`;
}
