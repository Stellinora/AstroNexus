/**
 * Device delegation routes: one `subagent` provider and one model-facing tool per device.
 *
 * DSH's native `tool-subagent` is bound to a single provider at composition time; the model
 * cannot pick a provider by device id or by required capability. Multi-device routing is
 * therefore a deployment shape, not a runtime lookup: every device gets its own provider row
 * and its own tool row, and the model picks the tool that names the target machine.
 *
 * This module is the single mapping between a device and those names. The gateway roster, the
 * owner API/CLI views, and the deployment-config generator all call it, so a device cannot be
 * advertised under one tool name and deployed under another.
 *
 * Naming rules:
 *
 *   - the primary device keeps the historical provider `device` and tool `device_delegate`;
 *   - every other device gets provider `device-<segment>` and tool `device_delegate_<segment>`,
 *     where `<segment>` is a deterministic, lowercase, ASCII projection of its agentId;
 *   - provider names and tool names are unique across the whole directory, and no device tool
 *     may shadow the local `subagent`/`subagent_fork` tools.
 *
 * Routes are advertised conservatively: a device is **unconfigured** until an operator explicitly
 * enables its route (owner API/CLI). Neither pairing nor a static import makes a tool name visible
 * to the model, because the gateway cannot know that a deployment actually mounted the matching
 * provider/tool rows. Explicitly disabled is a separate state from the default and can be shown in
 * owner/CLI views.
 *
 * The primary is the earliest device by `(createdAt, agentId)` unless an explicit route override
 * marks another device primary. Revoked devices stay in the ordering on purpose: revoking the
 * primary must not silently rename every surviving tool. Operators can move the primary with an
 * explicit override after regenerating deployment config.
 *
 * This module is pure (apart from reading the capability intersection helper): it never opens a
 * store, never talks HTTP, and never imports DSH.
 *
 * @module @astronexus/dsh-domain/executor/device-routes
 */
import type { AgentCapability } from "./contracts.ts";
import { effectiveCapabilities, satisfies } from "./capabilities.ts";

/** Provider name kept by the primary device for backwards compatibility. */
export const PRIMARY_DEVICE_PROVIDER = "device";

/** Tool name kept by the primary device for backwards compatibility. */
export const PRIMARY_DEVICE_TOOL = "device_delegate";

/** The bundle's old static primary tool row. Generated config disables it to avoid a duplicate. */
export const BUNDLE_PRIMARY_TOOL_ROW_ID = "tool-subagent-device";

/** Row-id prefixes. The suffix is the device's route segment. */
export const PROVIDER_ROW_PREFIX = "astronexus-device-provider-";
export const TOOL_ROW_PREFIX = "tool-subagent-device-";

/** Local delegation tools a device tool must never shadow. */
export const RESERVED_DEVICE_TOOL_NAMES: readonly string[] = ["subagent", "subagent_fork"];

/** Provider and tool names are plain identifiers; keep them safe for config and logs. */
const ROUTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type DeviceRouteStatus = "active" | "revoked";

/**
 * Whether the route is advertised/generated:
 *   - `unconfigured`: no explicit `enabled` override (the conservative default; not advertised);
 *   - `enabled`: explicitly enabled by an operator (the only state that enters the roster/render);
 *   - `disabled`: explicitly disabled (not advertised, distinct from the default).
 */
export type DeviceEnablement = "unconfigured" | "enabled" | "disabled";

/** Explicit route fields an operator may pin for one device. `null` means "use the default". */
export interface DeviceRouteOverride {
  readonly providerName: string | null;
  readonly toolName: string | null;
  readonly requires: readonly AgentCapability[] | null;
  /** `null` is the conservative unconfigured default and never advertises the route. */
  readonly enabled: boolean | null;
  readonly primary: boolean | null;
}

/** Patch-shaped input for route overrides. Omitted fields keep their current value. */
export interface DeviceRouteOverrideInput {
  readonly providerName?: string | null;
  readonly toolName?: string | null;
  readonly requires?: readonly AgentCapability[] | null;
  readonly enabled?: boolean | null;
  readonly primary?: boolean | null;
}

/** The minimal device shape the mapping needs. Store records and directory entries both fit. */
export interface DeviceRouteSource {
  readonly agentId: string;
  readonly label: string;
  readonly status: DeviceRouteStatus;
  readonly createdAt: number;
  readonly declared: readonly AgentCapability[];
  readonly allow: readonly AgentCapability[];
}

/** A persisted override row. Extra fields (timestamps) are ignored by the mapping. */
export interface DeviceRouteOverrideRecord extends DeviceRouteOverride {
  readonly agentId: string;
}

export interface DeviceRouteCandidate {
  readonly agentId: string;
  readonly label: string;
  readonly status: DeviceRouteStatus;
  readonly createdAt: number;
  readonly effective: readonly AgentCapability[];
  /** Capabilities the device itself declared at hello; empty means "not reported". */
  readonly declared: readonly AgentCapability[];
  /** Deployment allow list; empty means "allow everything declared". */
  readonly allow: readonly AgentCapability[];
  readonly online: boolean;
  readonly override?: DeviceRouteOverride;
}

export interface DeviceToolRoute {
  readonly agentId: string;
  readonly label: string;
  readonly status: DeviceRouteStatus;
  readonly createdAt: number;
  readonly primary: boolean;
  /** Effective advertisement state; `enabled` requires an explicit operator override. */
  readonly enabled: boolean;
  readonly enablement: DeviceEnablement;
  readonly providerName: string;
  readonly toolName: string;
  readonly requires: readonly AgentCapability[];
  readonly online: boolean;
  readonly effective: readonly AgentCapability[];
  readonly declared: readonly AgentCapability[];
  readonly allow: readonly AgentCapability[];
  readonly providerRowId: string;
  readonly toolRowId: string;
  /** True only when this route is active, enabled, and therefore deployable/advertisable. */
  readonly advertised: boolean;
}

export type DeviceRouteErrorCode =
  | "duplicate-agent"
  | "multiple-primary"
  | "primary-name-mismatch"
  | "invalid-name"
  | "reserved-tool"
  | "duplicate-provider"
  | "duplicate-tool"
  | "duplicate-row";

/** Safe, actionable failure for a route mapping that must not be generated or advertised. */
export class DeviceRouteError extends Error {
  readonly code: DeviceRouteErrorCode;

  constructor(code: DeviceRouteErrorCode, message: string) {
    super(message);
    this.name = "DeviceRouteError";
    this.code = code;
  }
}

export interface DeviceRouteRuntime {
  /** Runtime reachability; defaults to offline (the CLI has no connection state). */
  readonly online?: (agentId: string) => boolean;
  /** Runtime effective capabilities; defaults to declared ∩ allow from the durable rows. */
  readonly effective?: (device: DeviceRouteSource) => readonly AgentCapability[];
}

export interface DeviceRouteConfigOptions {
  /** Provider row timeout; keeps the current deployment's 5-minute default. */
  readonly timeoutMs?: number;
  /** Provider row poll interval; keeps the current deployment's 200 ms default. */
  readonly pollMs?: number;
  /** Replace every route's `requires` list (useful when migrating a hand-written config). */
  readonly requires?: readonly AgentCapability[];
}

export interface DeviceRouteConfigRow {
  readonly id: string;
  readonly name: string;
  readonly config: Readonly<Record<string, unknown>>;
}

/**
 * Deterministic ASCII segment for an agentId. Non-ASCII-only ids fall back to a stable hash so
 * they still get unique-looking names; the uniqueness check remains the final authority.
 */
export function deviceRouteSegment(agentId: string): string {
  const base = String(agentId)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base !== "") return base.slice(0, 48).replace(/-+$/g, "");
  return `d-${stableHash(String(agentId))}`;
}

/**
 * Build the directory candidates the resolver expects. `overrides` are keyed by agentId.
 * @param devices - durable device rows.
 * @param overrides - explicit route overrides.
 * @param runtime - optional live online/effective hooks.
 * @returns candidates in the same order as `devices`.
 */
export function deviceRouteCandidates(
  devices: readonly DeviceRouteSource[],
  overrides: readonly DeviceRouteOverrideRecord[],
  runtime: DeviceRouteRuntime = {},
): readonly DeviceRouteCandidate[] {
  const byAgent = new Map<string, DeviceRouteOverrideRecord>();
  for (const override of overrides) byAgent.set(override.agentId, override);
  return devices.map((device) => {
    const override = byAgent.get(device.agentId);
    return {
      agentId: device.agentId,
      label: device.label,
      status: device.status,
      createdAt: device.createdAt,
      effective: runtime.effective
        ? runtime.effective(device)
        : effectiveCapabilities(device.declared, device.allow),
      declared: [...device.declared],
      allow: [...device.allow],
      online: runtime.online ? runtime.online(device.agentId) : false,
      ...(override === undefined
        ? {}
        : {
            override: {
              providerName: override.providerName,
              toolName: override.toolName,
              requires: override.requires,
              enabled: override.enabled,
              primary: override.primary,
            },
          }),
    };
  });
}

/**
 * Resolve one unique provider/tool name per device and validate the mapping.
 *
 * @param candidates - directory candidates (revoked devices included, so names stay stable).
 * @returns routes sorted by `(createdAt, agentId)`.
 * @throws DeviceRouteError when names collide, a name is reserved, or primary is ambiguous.
 */
export function resolveDeviceRoutes(
  candidates: readonly DeviceRouteCandidate[],
): readonly DeviceToolRoute[] {
  const sorted = [...candidates].sort(
    (left, right) => left.createdAt - right.createdAt || left.agentId.localeCompare(right.agentId),
  );
  const seen = new Set<string>();
  for (const candidate of sorted) {
    if (seen.has(candidate.agentId)) {
      throw new DeviceRouteError(
        "duplicate-agent",
        `device route mapping received agentId ${candidate.agentId} more than once`,
      );
    }
    seen.add(candidate.agentId);
  }

  const explicitPrimary = sorted.filter((candidate) => candidate.override?.primary === true);
  if (explicitPrimary.length > 1) {
    throw new DeviceRouteError(
      "multiple-primary",
      `only one device can be the primary route; marked: ${explicitPrimary
        .map((candidate) => candidate.agentId)
        .join(", ")}`,
    );
  }
  const primaryId = explicitPrimary.length > 0
    ? explicitPrimary[0]!.agentId
    : sorted.find((candidate) => candidate.override?.primary !== false)?.agentId;

  const routes = sorted.map((candidate): DeviceToolRoute => {
    const override = candidate.override;
    const primary = candidate.agentId === primaryId;
    const segment = deviceRouteSegment(candidate.agentId);
    const providerName = primary
      ? PRIMARY_DEVICE_PROVIDER
      : (override?.providerName ?? `device-${segment}`);
    const toolName = primary
      ? PRIMARY_DEVICE_TOOL
      : (override?.toolName ?? `device_delegate_${segment.replace(/-/g, "_")}`);

    if (primary) {
      if (
        (override?.providerName !== null &&
          override?.providerName !== undefined &&
          override.providerName !== PRIMARY_DEVICE_PROVIDER) ||
        (override?.toolName !== null &&
          override?.toolName !== undefined &&
          override.toolName !== PRIMARY_DEVICE_TOOL)
      ) {
        throw new DeviceRouteError(
          "primary-name-mismatch",
          `primary device ${candidate.agentId} must keep provider ${PRIMARY_DEVICE_PROVIDER} and tool ${PRIMARY_DEVICE_TOOL}`,
        );
      }
    }

    const enablement: DeviceEnablement =
      override?.enabled === true ? "enabled" : override?.enabled === false ? "disabled" : "unconfigured";
    const enabled = enablement === "enabled";
    return {
      agentId: candidate.agentId,
      label: candidate.label,
      status: candidate.status,
      createdAt: candidate.createdAt,
      primary,
      enabled,
      enablement,
      providerName,
      toolName,
      requires: [...(override?.requires ?? [])],
      online: candidate.status === "active" && candidate.online,
      effective: [...candidate.effective],
      declared: [...candidate.declared],
      allow: [...candidate.allow],
      providerRowId: `${PROVIDER_ROW_PREFIX}${segment}`,
      toolRowId: `${TOOL_ROW_PREFIX}${segment}`,
      advertised: candidate.status === "active" && enabled,
    };
  });

  validateRoutes(routes);
  return routes;
}

function validateRoutes(routes: readonly DeviceToolRoute[]): void {
  const providerNames = new Set<string>();
  const toolNames = new Set<string>();
  const rowIds = new Set<string>();
  for (const route of routes) {
    if (!ROUTE_NAME.test(route.providerName)) {
      throw new DeviceRouteError(
        "invalid-name",
        `device ${route.agentId} has an invalid provider name: ${JSON.stringify(route.providerName)}`,
      );
    }
    if (!ROUTE_NAME.test(route.toolName)) {
      throw new DeviceRouteError(
        "invalid-name",
        `device ${route.agentId} has an invalid tool name: ${JSON.stringify(route.toolName)}`,
      );
    }
    if (RESERVED_DEVICE_TOOL_NAMES.includes(route.toolName)) {
      throw new DeviceRouteError(
        "reserved-tool",
        `device ${route.agentId} cannot shadow the local tool ${route.toolName}`,
      );
    }
    if (providerNames.has(route.providerName)) {
      throw new DeviceRouteError(
        "duplicate-provider",
        `duplicate device provider name: ${route.providerName}`,
      );
    }
    providerNames.add(route.providerName);
    if (toolNames.has(route.toolName)) {
      throw new DeviceRouteError(
        "duplicate-tool",
        `duplicate device tool name: ${route.toolName}`,
      );
    }
    toolNames.add(route.toolName);
    if (rowIds.has(route.providerRowId) || rowIds.has(route.toolRowId)) {
      throw new DeviceRouteError(
        "duplicate-row",
        `device ${route.agentId} maps to a duplicate deployment row id`,
      );
    }
    rowIds.add(route.providerRowId);
    rowIds.add(route.toolRowId);
  }
}

/**
 * The copy-paste deployment rows: one provider row and one tool row per advertised device.
 * Inactive/disabled/revoked routes produce nothing.
 * @param routes - resolved routes.
 * @param options - provider row defaults.
 * @returns ordered config rows (provider first, then its tool).
 */
export function planDeviceRouteRows(
  routes: readonly DeviceToolRoute[],
  options: DeviceRouteConfigOptions = {},
): readonly DeviceRouteConfigRow[] {
  const timeoutMs = options.timeoutMs ?? 300_000;
  const pollMs = options.pollMs ?? 200;
  const rows: DeviceRouteConfigRow[] = [];
  for (const route of routes) {
    if (!route.advertised) continue;
    rows.push({
      id: route.providerRowId,
      name: "@astronexus/dsh-plugin-device-provider",
      config: {
        agentId: route.agentId,
        providerName: route.providerName,
        label: route.agentId,
        requires: [...(options.requires ?? route.requires)],
        timeoutMs,
        pollMs,
      },
    });
    rows.push({
      id: route.toolRowId,
      name: "@deepseek-ai/dsh-tool-subagent",
      config: {
        provider: route.providerName,
        toolName: route.toolName,
        maxDepth: "provider-managed",
        // Expose provider/model/reasoning_effort on the device tool so a delegation can name
        // the model the target runs; the provider forwards the route and drops the effort.
        modelSelection: true,
      },
    });
  }
  return rows;
}

/**
 * Render a deployment cordis patch overlay. It disables the bundle's static primary tool row,
 * because the generated primary tool row would otherwise mount the same `device_delegate` name
 * twice. The official image manages this output as `$DSH_HOME/device-routes.patch.yml` and
 * passes it as a `--patch` overlay, but the text is also suitable for a hand-applied legacy
 * overlay. The output contains no tokens, hashes, or device runtime state.
 * @param routes - resolved routes.
 * @param options - provider row defaults.
 * @returns YAML text, newline terminated.
 */
export function renderDeviceRouteYaml(
  routes: readonly DeviceToolRoute[],
  options: DeviceRouteConfigOptions = {},
): string {
  const rows = planDeviceRouteRows(routes, options);
  const lines: string[] = [
    "# Generated from the device directory by the gateway CLI (render/sync).",
    "# The official image manages this as $DSH_HOME/device-routes.patch.yml; do not hand-edit",
    "# provider/tool pairs — change routes with the gateway CLI/owner API and let sync update it.",
    "# The bundle's static primary tool row is disabled so every device tool has one owner.",
    `- id: ${BUNDLE_PRIMARY_TOOL_ROW_ID}`,
    "  disabled: true",
  ];
  if (rows.length === 0) {
    lines.push("# No active, enabled device route currently needs generated rows.");
    return `${lines.join("\n")}\n`;
  }
  lines.push("- insert:");
  for (const row of rows) {
    lines.push(`    - id: ${yamlScalar(row.id)}`);
    lines.push(`      name: '${row.name}'`);
    lines.push("      config:");
    for (const [key, value] of Object.entries(row.config)) {
      lines.push(`        ${key}: ${yamlValue(value)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Human-readable list of the device tools a model can currently select. Used by preflight
 * diagnostics so a failed delegation names a working alternative instead of a dead end.
 * @param routes - resolved routes.
 * @param requires - capabilities the task asked for; matching tools are preferred.
 * @returns a comma-separated list, or a short none-sentence.
 */
export function formatOnlineDeviceTools(
  routes: readonly DeviceToolRoute[],
  requires: readonly AgentCapability[] = [],
): string {
  const online = routes.filter(
    (route) => route.status === "active" && route.enabled && route.online,
  );
  const matching = online.filter((route) => satisfies(route.effective, requires));
  const shown = matching.length > 0 ? matching : online;
  if (shown.length === 0) return "(no online device tools)";
  return shown
    .map(
      (route) =>
        `${route.toolName} → ${route.agentId}${route.label === route.agentId ? "" : ` (${route.label})`}`,
    )
    .join(", ");
}

function stableHash(text: string): string {
  let hash = 2_166_136_261;
  for (const character of text) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function yamlValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => yamlValue(item)).join(", ")}]`;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    const plain = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(value);
    if (plain && !/^(?:true|false|null|yes|no|on|off|~)$/i.test(value)) return value;
    return JSON.stringify(value);
  }
  return JSON.stringify(value);
}

function yamlScalar(value: string): string {
  return yamlValue(value);
}
