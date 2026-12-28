export type Visibility = "private" | "project" | "global";

/** Built-in domain for legacy rows and sessions without an explicit owner binding. */
export const DEFAULT_DOMAIN_ID = "default";
/** Binding state for sessions without a trusted binding; never a normal data domain. */
export const QUARANTINE_DOMAIN_ID = "quarantine";

/** A stored row or binding always carries a concrete domain id; there is no NULL wildcard. */
export interface DomainScoped {
  readonly domainId: string;
}

/**
 * A query's domain selection. Omitting it means the store's configured default domain, never
 * "every domain". `allDomains` is an explicit owner-only widening that callers must authorize.
 */
export interface DomainQuery {
  readonly domainId?: string;
  readonly allDomains?: boolean;
}

export interface ScopedVisibility extends DomainScoped {
  readonly projectId: string | null;
  readonly visibility: Visibility;
}

/** Validate and trim a domain id. Omitted values fall back to the store's default domain. */
export function normalizeDomainId(
  value: unknown,
  fallback: string = DEFAULT_DOMAIN_ID,
): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new Error("domainId must be a string");
  const trimmed = value.trim();
  if (trimmed === "") throw new Error("domainId must be a non-empty string");
  return trimmed;
}

/**
 * Resolve a query's domain selection.
 * @returns `domainId: null` only for an explicit `allDomains: true`; otherwise a concrete id.
 */
export function resolveDomainQuery(
  query: DomainQuery | undefined,
  fallback: string = DEFAULT_DOMAIN_ID,
): { readonly domainId: string | null; readonly allDomains: boolean } {
  if (query?.allDomains === true) return { domainId: null, allDomains: true };
  return { domainId: normalizeDomainId(query?.domainId, fallback), allDomains: false };
}

/** Project/visibility scope only; used by an explicit all-domains owner read. */
export function isProjectVisible(
  scope: Pick<ScopedVisibility, "projectId" | "visibility">,
  projectId: string | null | undefined,
): boolean {
  if (scope.visibility === "global") return true;
  if (scope.projectId === null) return true;
  return projectId != null && scope.projectId === projectId;
}

/**
 * Domain-first visibility. A row is readable only when its domain matches exactly; a domain
 * mismatch fails closed before project/visibility is considered. `visibility=global` is global
 * only within the same domain.
 */
export function isVisible(
  scope: ScopedVisibility,
  projectId: string | null | undefined,
  domainId: string = DEFAULT_DOMAIN_ID,
): boolean {
  if (scope.domainId !== domainId) return false;
  return isProjectVisible(scope, projectId);
}
