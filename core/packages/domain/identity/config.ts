import {
  APPROVAL_POLICIES,
  DOMAIN_BINDING_SOURCES,
  DOMAIN_MODES,
  RESERVED_DEFAULT_DOMAIN_ID,
  RESERVED_QUARANTINE_DOMAIN_ID,
} from "./contracts.ts";
import type {
  ApprovalPolicy,
  DomainBindingSource,
  DomainConfig,
  DomainDefinition,
  DomainMode,
} from "./contracts.ts";
import { DEFAULT_DOMAIN_ID, normalizeDomainId } from "../scope.ts";

const DOMAIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const MAX_DOMAIN_ID_LENGTH = 64;
const MAX_LABEL_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2_000;
const MAX_PRESET_LENGTH = 128;
const MAX_WORKSPACE_ROOT_LENGTH = 4_096;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_WORKSPACE_ROOTS = 128;
const MAX_TOOLS = 512;

const MODE_SET = new Set<string>(DOMAIN_MODES);
const APPROVAL_SET = new Set<string>(APPROVAL_POLICIES);
const SOURCE_SET = new Set<string>(DOMAIN_BINDING_SOURCES);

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
    defaultMode: "build",
    allowedModes: Object.freeze([...DOMAIN_MODES]),
    agentPreset: null,
    permissionPreset: null,
    approvalPolicy: null,
    workspaceRoots: Object.freeze([]),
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

function normalizeDomainDefinition(raw: unknown, index: number): DomainDefinition {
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

  const allowedModes = normalizeModes(source.allowedModes, `domains[${index}].allowedModes`);
  const defaultMode = normalizeDefaultMode(source.defaultMode, allowedModes, index);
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
    defaultMode,
    allowedModes,
    agentPreset: normalizeNullablePreset(source.agentPreset, `domains[${index}].agentPreset`),
    permissionPreset: normalizeNullablePreset(
      source.permissionPreset,
      `domains[${index}].permissionPreset`,
    ),
    approvalPolicy: normalizeApprovalPolicy(source.approvalPolicy, index),
    workspaceRoots: normalizeStringList(
      source.workspaceRoots,
      `domains[${index}].workspaceRoots`,
      MAX_WORKSPACE_ROOTS,
      MAX_WORKSPACE_ROOT_LENGTH,
    ),
    tools,
    autoMemory: normalizeBoolean(source.autoMemory, true, `domains[${index}].autoMemory`),
    archived: normalizeBoolean(source.archived, false, `domains[${index}].archived`),
  });
}

function normalizeModes(value: unknown, field: string): readonly DomainMode[] {
  if (value === undefined) return Object.freeze([...DOMAIN_MODES]);
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${field} must be a non-empty array`);
  }
  const modes: DomainMode[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || !MODE_SET.has(entry)) {
      throw new Error(`${field} contains an unknown mode: ${String(entry)}`);
    }
    if (seen.has(entry)) continue;
    seen.add(entry);
    modes.push(entry as DomainMode);
  }
  return Object.freeze(modes);
}

function normalizeDefaultMode(
  value: unknown,
  allowedModes: readonly DomainMode[],
  index: number,
): DomainMode {
  if (value === undefined || value === null || value === "") {
    return allowedModes.includes("build") ? "build" : (allowedModes[0] as DomainMode);
  }
  if (typeof value !== "string" || !MODE_SET.has(value)) {
    throw new Error(`domains[${index}].defaultMode is invalid: ${String(value)}`);
  }
  if (!allowedModes.includes(value as DomainMode)) {
    throw new Error(`domains[${index}].defaultMode must be in allowedModes: ${value}`);
  }
  return value as DomainMode;
}

function normalizeApprovalPolicy(value: unknown, index: number): ApprovalPolicy | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !APPROVAL_SET.has(value)) {
    throw new Error(`domains[${index}].approvalPolicy is invalid: ${String(value)}`);
  }
  return value as ApprovalPolicy;
}

function normalizeNullablePreset(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed.length > MAX_PRESET_LENGTH) throw new Error(`${field} is too long`);
  return trimmed;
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
