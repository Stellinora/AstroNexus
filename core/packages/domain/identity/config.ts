import {
  DOMAIN_BINDING_SOURCES,
  RESERVED_DEFAULT_DOMAIN_ID,
  RESERVED_QUARANTINE_DOMAIN_ID,
} from "./contracts.ts";
import type {
  DomainBindingSource,
  DomainConfig,
  DomainDefinition,
} from "./contracts.ts";
import { DEFAULT_DOMAIN_ID, normalizeDomainId } from "../scope.ts";
import { toolOwnership } from "../policy/tool-ownership.ts";

const DOMAIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const MAX_DOMAIN_ID_LENGTH = 64;
const MAX_LABEL_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2_000;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_TOOLS = 512;

const SOURCE_SET = new Set<string>(DOMAIN_BINDING_SOURCES);

/**
 * Fields that used to live on identity domains and now have another owner. They must not be
 * silently ignored: skipping a security field would change which files/tools a deployment can
 * reach without telling the owner.
 */
const FIELDS_MOVED_TO_WORKSPACE = ["permissionPreset", "approvalPolicy", "workspaceRoots"] as const;
/** Fields removed with the DSH-agent-preset / per-domain-mode design. */
const FIELDS_REMOVED_WITH_MODES = ["defaultMode", "allowedModes", "agentPreset"] as const;

/** True for a syntactically valid id, including the reserved built-ins. */
export function isValidDomainId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_DOMAIN_ID_LENGTH &&
    DOMAIN_ID_PATTERN.test(value)
  );
}

/** `default` is synthesized and `quarantine` is a binding state; neither may be declared. */
export function isReservedDomainId(value: string): boolean {
  return value === RESERVED_DEFAULT_DOMAIN_ID || value === RESERVED_QUARANTINE_DOMAIN_ID;
}

/** Normalize one binding source; unknown stored values never become a trusted source. */
export function normalizeDomainBindingSource(value: unknown): DomainBindingSource {
  return typeof value === "string" && SOURCE_SET.has(value)
    ? (value as DomainBindingSource)
    : "unknown";
}

export function defaultDomainDefinition(): DomainDefinition {
  return Object.freeze({
    id: RESERVED_DEFAULT_DOMAIN_ID,
    label: "Default",
    description: "",
    tools: Object.freeze({ allow: Object.freeze([]), deny: Object.freeze([]) }),
    autoMemory: true,
    archived: false,
  });
}

/**
 * Normalize and validate the owner's `astronexus-identity` domain config.
 *
 * Security fields are owner-only and immutable at runtime; this function is the single
 * validation boundary. Invalid config throws instead of being silently downgraded. The built-in
 * `default` domain is always synthesized and `default`/`quarantine` may not be declared.
 */
export function normalizeDomainConfig(raw: unknown): DomainConfig {
  if (raw === undefined || raw === null) {
    return finalizeConfig(DEFAULT_DOMAIN_ID, []);
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("astronexus-identity domain config must be an object");
  }
  const source = raw as Record<string, unknown>;
  const defaultDomainId = normalizeDomainId(source.defaultDomainId, DEFAULT_DOMAIN_ID);
  if (!isValidDomainId(defaultDomainId)) {
    throw new Error(`invalid defaultDomainId: ${defaultDomainId}`);
  }
  if (defaultDomainId === RESERVED_QUARANTINE_DOMAIN_ID) {
    throw new Error("defaultDomainId cannot be quarantine");
  }
  const rawDomains = source.domains;
  if (rawDomains !== undefined && !Array.isArray(rawDomains)) {
    throw new Error("domains must be an array");
  }
  const domains: DomainDefinition[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of (rawDomains ?? []).entries()) {
    const domain = normalizeDomainDefinition(entry, index);
    if (seen.has(domain.id)) throw new Error(`duplicate domain id: ${domain.id}`);
    seen.add(domain.id);
    domains.push(domain);
  }
  return finalizeConfig(defaultDomainId, domains);
}

function finalizeConfig(defaultDomainId: string, declared: readonly DomainDefinition[]): DomainConfig {
  const domains = [defaultDomainDefinition(), ...declared];
  if (
    defaultDomainId !== RESERVED_DEFAULT_DOMAIN_ID &&
    !declared.some((domain) => domain.id === defaultDomainId)
  ) {
    throw new Error(`defaultDomainId is not a configured domain: ${defaultDomainId}`);
  }
  return Object.freeze({ defaultDomainId, domains: Object.freeze(domains) });
}

export function normalizeDomainDefinition(raw: unknown, index: number): DomainDefinition {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`domains[${index}] must be an object`);
  }
  const source = raw as Record<string, unknown>;
  const rawId = typeof source.id === "string" ? source.id.trim() : source.id;
  if (!isValidDomainId(rawId)) {
    throw new Error(`domains[${index}].id is invalid: ${String(source.id)}`);
  }
  if (isReservedDomainId(rawId)) {
    throw new Error(`domain id is reserved: ${rawId}`);
  }

  rejectRemovedDomainFields(source, index);
  const tools = normalizeTools(source.tools, index);
  return Object.freeze({
    id: rawId,
    label: normalizeOptionalText(source.label, rawId, MAX_LABEL_LENGTH, `domains[${index}].label`),
    description: normalizeOptionalText(
      source.description,
      "",
      MAX_DESCRIPTION_LENGTH,
      `domains[${index}].description`,
    ),
    tools,
    autoMemory: normalizeBoolean(source.autoMemory, true, `domains[${index}].autoMemory`),
    archived: normalizeBoolean(source.archived, false, `domains[${index}].archived`),
  });
}

function presentFieldNames(
  source: Record<string, unknown>,
  fields: readonly string[],
): string[] {
  return fields.filter((field) => Object.prototype.hasOwnProperty.call(source, field));
}

/**
 * Old identity-domain fields have two destinations:
 *   - workspace capability fields move to the big workspace (astronexus-workspace);
 *   - mode / agent-preset fields are removed (modes are session-scoped, the agent preset is a
 *     product default; roles are a later feature).
 * Refuse them loudly so a deployment cannot boot with a silently dropped security policy.
 */
function rejectRemovedDomainFields(source: Record<string, unknown>, index: number): void {
  const moved = presentFieldNames(source, FIELDS_MOVED_TO_WORKSPACE);
  const removed = presentFieldNames(source, FIELDS_REMOVED_WITH_MODES);
  if (moved.length === 0 && removed.length === 0) return;
  const details: string[] = [];
  if (moved.length > 0) {
    details.push(
      `moved to the big-workspace definition (astronexus-workspace): ${moved.join(", ")}; migrate these values before upgrading`,
    );
  }
  if (removed.length > 0) {
    details.push(
      `removed (modes are session-scoped and DSH agent presets are product defaults): ${removed.join(", ")}`,
    );
  }
  throw new Error(`domains[${index}] contains obsolete identity-domain fields; ${details.join("; ")}.`);
}

function normalizeOptionalText(
  value: unknown,
  fallback: string,
  maxLength: number,
  field: string,
): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  if (trimmed.length > maxLength) throw new Error(`${field} is too long`);
  return trimmed;
}

function normalizeBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean`);
  return value;
}

function normalizeStringList(
  value: unknown,
  field: string,
  maxItems: number,
  maxLength: number,
): readonly string[] {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.length > maxItems) throw new Error(`${field} has too many items`);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") throw new Error(`${field} must contain strings`);
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    if (trimmed.length > maxLength) throw new Error(`${field} contains an item that is too long`);
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return Object.freeze(result);
}

function normalizeTools(value: unknown, index: number): DomainDefinition["tools"] {
  if (value === undefined || value === null) {
    return Object.freeze({ allow: Object.freeze([]), deny: Object.freeze([]) });
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`domains[${index}].tools must be an object`);
  }
  const source = value as Record<string, unknown>;
  const allow = normalizeStringList(
    source.allow,
    `domains[${index}].tools.allow`,
    MAX_TOOLS,
    MAX_TOOL_NAME_LENGTH,
  );
  const deny = normalizeStringList(
    source.deny,
    `domains[${index}].tools.deny`,
    MAX_TOOLS,
    MAX_TOOL_NAME_LENGTH,
  );
  const overlap = allow.find((tool) => deny.includes(tool));
  if (overlap !== undefined) {
    throw new Error(`domains[${index}].tools lists ${overlap} in both allow and deny`);
  }
  for (const tool of [...allow, ...deny]) {
    const ownership = toolOwnership(tool);
    if (ownership === "workspace" || ownership === "shared") {
      throw new Error(
        `domains[${index}].tools names "${tool}", which is ${ownership === "workspace"
          ? "a big-workspace capability; move it to the astronexus-workspace definition"
          : "a shared tool governed by session mode and DSH policy, not by an identity domain"}`,
      );
    }
  }
  return Object.freeze({ allow, deny });
}

/** Find one domain by id, including the synthesized `default` domain. */
export function findDomain(config: DomainConfig, domainId: string): DomainDefinition | undefined {
  return config.domains.find((domain) => domain.id === domainId);
}

/** The configured default domain definition. */
export function defaultDomainOf(config: DomainConfig): DomainDefinition {
  const domain = findDomain(config, config.defaultDomainId);
  if (domain === undefined) {
    throw new Error(`defaultDomainId is not a configured domain: ${config.defaultDomainId}`);
  }
  return domain;
}
