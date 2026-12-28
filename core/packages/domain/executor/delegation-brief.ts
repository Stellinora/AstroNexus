/**
 * The bounded memory brief that prefixes a whole-task delegation.
 *
 * Executors have no memory access by design, so the only context they get is the objective the
 * cloud sends. The `device_delegate`/device-provider seam uses this helper so a device sees a
 * floor of knowledge and experience, with the same bounds and the same project/visibility rules.
 *
 * Only the memory service's text is used. The helper never reads provider config, a gateway,
 * device credentials, or any other service, so a secret cannot be introduced by the brief.
 *
 * @module @astronexus/dsh-domain/executor/delegation-brief
 */
import { EXPERIENCE_HEADER, selectExperienceForInjection } from "../experience/inject.ts";
import type { ExperienceHit, ExperienceSearchQuery } from "../experience/contracts.ts";
import type { BootRequest, BootSnapshot } from "../memory/contracts.ts";

/**
 * The narrow slice of the memory handle a brief needs. The real `MemoryService` satisfies it;
 * tests and older hosts may omit either read method.
 */
export interface DelegationMemory {
  /** Deployment-scoped project, used when the caller does not name one. */
  readonly projectId?: string | null;
  boot?(request?: BootRequest): BootSnapshot;
  searchSync?(query: ExperienceSearchQuery): readonly ExperienceHit[];
}

const MEMORY_TOKEN_BUDGET = 300;
const KNOWLEDGE_MAX_CHARS = 600;
const MEMORY_SEARCH_LIMIT = 10;
const EXPERIENCE_MAX_ITEMS = 2;
const EXPERIENCE_MAX_CHARS = 300;

/**
 * Credential-shaped spans that must not be copied from memory into a task objective.
 *
 * Memory text is cloud-authored data, but it can still contain a pasted token or key. The brief
 * is one more egress path, so common credential shapes are redacted before the objective leaves
 * the cloud. This is defence in depth, not a guarantee about arbitrary secret formats; the
 * memory ingestion policy remains the primary boundary.
 */
const CREDENTIAL_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|passwd|authorization|cookie|token)(\s*[:=]\s*)(Bearer\s+[^\s,;]+|"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1$2[redacted]",
  ],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g, "[redacted]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
];

/** Remove common credential shapes from one memory text before it travels in an objective. */
function redactCredentialText(text: string): string {
  let redacted = text;
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

/**
 * Normalise memory text into at most `maxChars` unique, non-empty lines.
 *
 * Boot returns recent active memory rather than objective-relevant memory, so blank lines,
 * repeated facts and stray whitespace are noise in a brief. A shared `seen` set also lets the
 * caller avoid repeating the same line in both the knowledge and experience blocks.
 */
function normalizeMemoryLines(text: string, maxChars: number, seen: Set<string>): string[] {
  const lines: string[] = [];
  let total = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line === "" || seen.has(line)) continue;
    const separator = lines.length === 0 ? 0 : 1;
    const remaining = maxChars - total - separator;
    if (remaining <= 0) break;
    const clipped = line.length > remaining ? line.slice(0, remaining).trimEnd() : line;
    if (clipped === "" || seen.has(clipped)) continue;
    seen.add(clipped);
    lines.push(clipped);
    total += separator + clipped.length;
  }
  return lines;
}

/**
 * Prefix a delegation objective with the memory the executor cannot reach on its own.
 *
 * The model's objective is always kept verbatim first; memory is a floor, never a replacement.
 * A missing or failing memory service degrades to the objective exactly as the model wrote it.
 *
 * @param memory - the cloud memory handle, when composed.
 * @param objective - the model's own brief.
 * @param projectId - explicit deployment scope; falls back to the memory service's own scope.
 * @param domainId - trusted identity domain of the origin session; omitted lets the memory
 *   service apply its configured default domain.
 * @returns the objective, optionally prefixed with a bounded context block.
 */
export function buildDelegationBrief(
  memory: DelegationMemory | null | undefined,
  objective: string,
  projectId?: string | null,
  domainId?: string | null,
): string {
  if (!memory || typeof memory.boot !== "function") return objective;
  // An explicit caller scope wins; otherwise the memory plugin's deployment project applies.
  // The memory service applies its own project/visibility filter to both reads below.
  const scope = projectId ?? memory.projectId ?? null;
  const domain = typeof domainId === "string" && domainId.trim() !== "" ? domainId.trim() : undefined;
  const parts: string[] = [];
  const seen = new Set<string>();
  try {
    const knowledge = memory.boot({
      tokenBudget: MEMORY_TOKEN_BUDGET,
      projectId: scope,
      ...(domain === undefined ? {} : { domainId: domain }),
    });
    if (knowledge && typeof knowledge.text === "string" && knowledge.text.trim() !== "") {
      const lines = normalizeMemoryLines(
        redactCredentialText(knowledge.text),
        KNOWLEDGE_MAX_CHARS,
        seen,
      );
      if (lines.length > 0) parts.push(lines.join("\n"));
    }
  } catch {
    // A brief is an optimisation: never fail a delegation because memory is unhappy.
  }
  try {
    const hits =
      typeof memory.searchSync === "function"
        ? memory.searchSync({
            situation: objective,
            limit: MEMORY_SEARCH_LIMIT,
            ...(scope ? { projectId: scope } : {}),
            ...(domain === undefined ? {} : { domainId: domain }),
          })
        : [];
    const picked = selectExperienceForInjection(hits, {
      maxItems: EXPERIENCE_MAX_ITEMS,
      maxChars: EXPERIENCE_MAX_CHARS,
    });
    if (picked.text.trim() !== "") {
      const lines = normalizeMemoryLines(
        redactCredentialText(picked.text),
        EXPERIENCE_MAX_CHARS,
        seen,
      ).filter((line) => line !== EXPERIENCE_HEADER);
      if (lines.length > 0) parts.push([EXPERIENCE_HEADER, ...lines].join("\n"));
    }
  } catch {
    // Same: degrade to no experience rather than no task.
  }
  // Nothing relevant: keep the objective exactly as the model wrote it.
  if (parts.length === 0) return objective;
  return [
    objective,
    "",
    "---",
    "来自云端记忆（执行器无权访问，仅此一次性上下文）：",
    parts.join("\n"),
  ].join("\n");
}
