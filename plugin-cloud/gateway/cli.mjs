#!/usr/bin/env node
/**
 * Local device-identity management CLI.
 *
 * This opens the same SQLite device store the gateway uses and performs one operator action. It
 * is deliberately not a network service and adds no authentication path of its own: it is meant
 * to be run by someone who can already open the database file. Use the owner-authenticated
 * `/_astronexus/devices/*` API when the gateway is running remotely.
 *
 * Secrets:
 *   - `pair` prints the raw pairing code once, to stdout, because it can never be recovered from
 *     the store. Do not paste it into logs or config.
 *   - `list`, `routes`, `render`, `sync`, `doctor`, `rename`, `revoke` and `rotate` never print
 *     raw tokens, token hashes, or code hashes; `render`/`sync` emit only provider/tool
 *     deployment rows from the safe directory and route mapping.
 *   - `rotate` only sets the rotation marker; the gateway hands the new raw token to the device on
 *     its next successful authentication.
 *
 * Usage:
 *   node cli.mjs [--db PATH] [--json] list
 *   node cli.mjs [--db PATH] [--json] pair [--label L] [--kind device|dsh]
 *                                            [--allow a,b] [--agent ID] [--ttl-ms N]
 *   node cli.mjs [--db PATH] [--json] rename <agentId> <label>
 *                                      | rename --agent ID --label L
 *   node cli.mjs [--db PATH] [--json] revoke <agentId> [reason]
 *                                      | revoke --agent ID [--reason R]
 *   node cli.mjs [--db PATH] [--json] rotate <agentId> | rotate --agent ID
 *   node cli.mjs [--db PATH] [--json] routes
 *   node cli.mjs [--db PATH] [--json] route <agentId> [--provider NAME] [--tool NAME]
 *                                            [--requires a,b] [--enable|--disable]
 *                                            [--primary|--no-primary] [--clear]
 *   node cli.mjs [--db PATH] render [--requires a,b] [--timeout-ms N] [--poll-ms N]
 *   node cli.mjs [--db PATH] [--json] sync
 *   node cli.mjs [--db PATH] [--json] doctor
 *   node cli.mjs [--db PATH] [--json] experience list [--project ID]
 *                                               [--lifecycle A[,B]] [--limit N]
 *   node cli.mjs [--db PATH] experience export [--project ID]
 *   node cli.mjs [--db PATH] [--json] experience forget <experienceId> [--reason R]
 *   node cli.mjs [--db PATH] [--json] memory list [--project ID]
 *                                               [--lifecycle A[,B]] [--limit N]
 *   node cli.mjs [--db PATH] memory export [--project ID]
 *   node cli.mjs [--db PATH] [--json] memory forget <memoryId> [--reason R]
 *
 * Without `--db`, the store is `$DSH_HOME/memory/memory.db` (or `~/.dsh/memory/memory.db`).
 *
 * The official cloud image mounts a managed device-route overlay at
 * `$DSH_HOME/device-routes.patch.yml`. `route` updates that overlay atomically when it is
 * present, `sync` writes it explicitly, and `doctor` checks the route table against it.
 *
 * @module @astronexus/dsh-plugin-gateway/cli
 */
import { DeviceStoreError, SqliteDeviceStore, defaultDeviceStorePath } from "@astronexus/dsh-domain/executor/device-store.ts";
import {
  DeviceRouteError,
  deviceRouteCandidates,
  renderDeviceRouteYaml,
  resolveDeviceRoutes,
} from "@astronexus/dsh-domain/executor/device-routes.ts";
import { SqliteExperienceStore } from "@astronexus/dsh-domain/experience/sqlite-store.ts";
import { SqliteMemoryStore } from "@astronexus/dsh-domain/memory/sqlite-store.ts";
import { deploymentRouteConfig, syncManagedRouteOverlay } from "./route-overlay.js";

const USAGE = `Usage: node cli.mjs [--db PATH] [--json] <command> [args]

Commands:
  list
  pair   [--label L] [--kind device|dsh] [--allow a,b] [--agent ID] [--ttl-ms N]
         (kind defaults to dsh, matching the current worker runner)
  rename <agentId> <label> | --agent ID --label L
  revoke <agentId> [reason] | --agent ID [--reason R]
  rotate <agentId> | --agent ID
  routes
  route  <agentId> [--provider NAME] [--tool NAME] [--requires a,b]
                   [--enable|--disable] [--primary|--no-primary] [--clear]
  render [--requires a,b] [--timeout-ms N] [--poll-ms N]
  sync
  doctor
  experience list [--project ID] [--lifecycle A[,B]] [--limit N]
  experience export [--project ID]
  experience forget <experienceId> [--reason R]
  memory list [--project ID] [--lifecycle A[,B]] [--limit N]
  memory export [--project ID]
  memory forget <memoryId> [--reason R]

The store defaults to $DSH_HOME/memory/memory.db. \`pair\` prints the raw code once;
the other commands never print tokens or hashes. \`rotate\` only sets the marker: the
gateway returns the new token to the device on its next successful authentication.
Routes start unconfigured and are not advertised or generated until explicitly enabled with
\`route <agentId> --enable\`. \`render\` prints a deployment patch overlay: one provider/tool
pair per active, explicitly enabled device; it never prints credentials. The official Docker
entrypoint manages $DSH_HOME/device-routes.patch.yml and passes it to DSH as a --patch overlay:
\`route\` updates it automatically, \`sync\` rewrites it on demand, and \`doctor\` verifies that
the enabled routes and the applied overlay agree.`;

const VALUE_FLAGS = new Set([
  "--db",
  "--label",
  "--kind",
  "--allow",
  "--agent",
  "--ttl-ms",
  "--expires-in-ms",
  "--reason",
  "--provider",
  "--tool",
  "--requires",
  "--timeout-ms",
  "--poll-ms",
  "--project",
  "--lifecycle",
  "--limit",
]);
const BOOL_FLAGS = new Set([
  "--json",
  "--help",
  "-h",
  "--enable",
  "--disable",
  "--primary",
  "--no-primary",
  "--clear",
]);

/** Parse flags anywhere in argv. Unknown or value-less flags are usage errors. */
function parseArgs(argv) {
  const options = {};
  const positional = [];
  let command;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (BOOL_FLAGS.has(name)) {
        if (equals !== -1) throw new UsageError(`--${name} does not take a value`);
        options[name.slice(2)] = true;
        continue;
      }
      if (!VALUE_FLAGS.has(name)) throw new UsageError(`unknown option: ${name}`);
      let value;
      if (equals === -1) {
        value = argv[index + 1];
        index += 1;
        if (value === undefined) throw new UsageError(`${name} needs a value`);
      } else {
        value = arg.slice(equals + 1);
      }
      options[name.slice(2)] = value;
      continue;
    }
    if (command === undefined) command = arg;
    else positional.push(arg);
  }
  return { command, options, positional };
}

class UsageError extends Error {}

function positiveMillis(value, field) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new UsageError(`${field} must be a positive number`);
  return number;
}

function csv(value) {
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const EXPERIENCE_LIFECYCLES = ["active", "deprecated", "archived", "soft_deleted"];
const MEMORY_LIFECYCLES = ["active", "decayed", "archived", "soft_deleted"];

function positiveInteger(value, field) {
  if (value === undefined) return undefined;
  if (!/^[0-9]+$/.test(value)) throw new UsageError(`${field} must be a positive integer`);
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new UsageError(`${field} must be a positive integer`);
  }
  return number;
}

function lifecycleList(value, allowed, field) {
  if (value === undefined) return undefined;
  const values = csv(value);
  if (values.length === 0 || values.some((item) => !allowed.includes(item))) {
    throw new UsageError(`${field} must be one of: ${allowed.join(", ")}`);
  }
  return values;
}

function projectOption(options) {
  if (options.project === undefined) return undefined;
  const project = String(options.project).trim();
  if (project === "") throw new UsageError("--project needs a non-empty value");
  return project;
}

function oneLine(value, max = 80) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function printExperience(event, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(event, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${event.experienceId}  ${event.lifecycle}  confidence=${event.confidence.toFixed(2)}` +
      `  project=${event.projectId ?? "-"}  ${oneLine(event.situation || event.lesson)}` +
      `  lesson=${oneLine(event.lesson)}\n`,
  );
}

function printMemory(event, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(event, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${event.memoryId}  ${event.lifecycle}  kind=${event.kind}` +
      `  project=${event.projectId ?? "-"}  ${oneLine(event.searchText)}\n`,
  );
}

/**
 * Operator listing: unlike the context-scoped store list (which hides project-scoped rows
 * unless that project is supplied), the CLI lists every head event and filters exactly by
 * project when asked. Head detection mirrors the store's `NOT EXISTS` supersedes clause.
 */
async function listHeadEvents(iterable, { lifecycles, projectId, limit }) {
  const events = [];
  for await (const line of iterable) {
    const text = String(line).trim();
    if (text !== "") events.push(JSON.parse(text));
  }
  const superseded = new Set(
    events.map((event) => event.supersedesId).filter((value) => value !== null && value !== undefined),
  );
  return events
    .filter((event) => !superseded.has(event.eventId))
    .filter((event) => lifecycles === undefined || lifecycles.includes(event.lifecycle))
    .filter((event) => projectId === undefined || event.projectId === projectId)
    .sort(
      (left, right) =>
        (right.eventTime ?? right.ingestedAt) - (left.eventTime ?? left.ingestedAt) ||
        right.eventId - left.eventId,
    )
    .slice(0, limit ?? 50);
}

async function runExperience(action, args, options, dbPath) {
  const json = options.json === true;
  const store = new SqliteExperienceStore(dbPath);
  try {
    switch (action) {
      case "list": {
        if (args.length > 0) throw new UsageError("experience list takes no positional arguments");
        const lifecycle = lifecycleList(options.lifecycle, EXPERIENCE_LIFECYCLES, "--lifecycle");
        const limit = positiveInteger(options.limit, "--limit");
        const projectId = projectOption(options);
        const events = await listHeadEvents(
          store.exportJsonl(projectId === undefined ? undefined : { projectId }),
          { lifecycles: lifecycle ?? ["active"], projectId, limit },
        );
        if (json) process.stdout.write(`${JSON.stringify(events, null, 2)}\n`);
        else if (events.length === 0) process.stdout.write("no experiences\n");
        else for (const event of events) printExperience(event, false);
        return 0;
      }
      case "export": {
        if (args.length > 0) throw new UsageError("experience export takes no positional arguments");
        const projectId = projectOption(options);
        for await (const line of store.exportJsonl(projectId === undefined ? undefined : { projectId })) {
          process.stdout.write(line);
        }
        return 0;
      }
      case "forget": {
        if (args.length !== 1) throw new UsageError("experience forget needs exactly one experienceId");
        const experienceId = args[0];
        const reason = options.reason === undefined ? undefined : String(options.reason).trim();
        const current = await store.get(experienceId);
        if (current === undefined) throw new Error(`experience not found: ${experienceId}`);
        if (current.lifecycle === "soft_deleted") {
          throw new Error(`experience already deleted: ${experienceId}`);
        }
        const event = await store.transition(
          experienceId,
          "soft_deleted",
          reason === undefined || reason === "" ? {} : { reason },
        );
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                ok: true,
                experienceId: event.experienceId,
                eventId: event.eventId,
                lifecycle: event.lifecycle,
                ...(event.reason === null ? {} : { reason: event.reason }),
              },
              null,
              2,
            )}\n`,
          );
        } else {
          process.stdout.write(
            `forgotten experience ${event.experienceId} -> ${event.lifecycle} (event ${event.eventId})` +
              `${event.reason === null ? "" : ` reason=${event.reason}`}\n`,
          );
        }
        return 0;
      }
      default:
        throw new UsageError(`unknown experience command: ${action ?? "(missing)"}`);
    }
  } finally {
    await store.close();
  }
}

async function runMemory(action, args, options, dbPath) {
  const json = options.json === true;
  const store = new SqliteMemoryStore(dbPath);
  try {
    switch (action) {
      case "list": {
        if (args.length > 0) throw new UsageError("memory list takes no positional arguments");
        const lifecycles = lifecycleList(options.lifecycle, MEMORY_LIFECYCLES, "--lifecycle");
        const limit = positiveInteger(options.limit, "--limit");
        const projectId = projectOption(options);
        const events = await listHeadEvents(
          store.exportJsonl(projectId === undefined ? undefined : { projectId }),
          { lifecycles: lifecycles ?? ["active"], projectId, limit },
        );
        if (json) process.stdout.write(`${JSON.stringify(events, null, 2)}\n`);
        else if (events.length === 0) process.stdout.write("no memories\n");
        else for (const event of events) printMemory(event, false);
        return 0;
      }
      case "export": {
        if (args.length > 0) throw new UsageError("memory export takes no positional arguments");
        const projectId = projectOption(options);
        for await (const line of store.exportJsonl(projectId === undefined ? undefined : { projectId })) {
          process.stdout.write(line);
        }
        return 0;
      }
      case "forget": {
        if (args.length !== 1) throw new UsageError("memory forget needs exactly one memoryId");
        const memoryId = args[0];
        const current = await store.get(memoryId);
        if (current === undefined) throw new Error(`memory not found: ${memoryId}`);
        if (current.lifecycle === "soft_deleted") {
          throw new Error(`memory already deleted: ${memoryId}`);
        }
        const event = await store.transition(memoryId, "soft_deleted");
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                ok: true,
                memoryId: event.memoryId,
                eventId: event.eventId,
                lifecycle: event.lifecycle,
              },
              null,
              2,
            )}\n`,
          );
        } else {
          process.stdout.write(
            `forgotten memory ${event.memoryId} -> ${event.lifecycle} (event ${event.eventId})\n`,
          );
        }
        return 0;
      }
      default:
        throw new UsageError(`unknown memory command: ${action ?? "(missing)"}`);
    }
  } finally {
    await store.close();
  }
}

/** A deliberately narrow view: no token bytes, hashes, or store internals. */
function cliDeviceView(device) {
  const tokens = { active: 0, pending: 0, revoked: 0 };
  for (const token of device.tokens) tokens[token.state] += 1;
  return {
    agentId: device.agentId,
    label: device.label,
    kind: device.kind,
    status: device.status,
    source: device.source,
    declared: [...device.declared],
    allow: [...device.allow],
    maxConcurrency: device.maxConcurrency,
    leaseTtlMs: device.leaseTtlMs,
    version: device.version,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
    lastSeenAt: device.lastSeenAt,
    revokedAt: device.revokedAt,
    revokeReason: device.revokeReason,
    rotationRequestedAt: device.rotationRequestedAt,
    rotationPending: device.rotationPending,
    tokenCounts: tokens,
  };
}

function printDevice(device, json, route = undefined) {
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ...cliDeviceView(device),
          ...(route === undefined ? {} : { route: cliRouteView(route) }),
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const counts = { active: 0, pending: 0, revoked: 0 };
  for (const token of device.tokens) counts[token.state] += 1;
  const rotation = device.rotationPending
    ? "pending"
    : device.rotationRequestedAt === null
      ? "-"
      : `requested@${device.rotationRequestedAt}`;
  process.stdout.write(
    `${device.agentId}\t${device.status}\t${device.source}\t${device.kind}\t${device.label}` +
      `\tdeclared=[${device.declared.join(",")}]\tallow=[${device.allow.join(",")}]` +
      `\ttokens=${counts.active}/${counts.pending}/${counts.revoked}` +
      `\trotation=${rotation}\tversion=${device.version ?? "-"}` +
      `${route === undefined ? "" : `\troute=${route.toolName}${route.advertised ? "" : `(${route.enablement})`}`}\n`,
  );
}

/** Recompute the shared mapping from this CLI's durable view (no live registry here). */
function storeRoutes(store) {
  return resolveDeviceRoutes(
    deviceRouteCandidates(store.listDevices(Date.now()), store.listRouteOverrides()),
  );
}

/** Safe route view: names, requirements and state; never credentials or runtime secrets. */
function cliRouteView(route) {
  return {
    agentId: route.agentId,
    label: route.label,
    status: route.status,
    primary: route.primary,
    enabled: route.enabled,
    enablement: route.enablement,
    advertised: route.advertised,
    providerName: route.providerName,
    toolName: route.toolName,
    requires: [...route.requires],
    providerRowId: route.providerRowId,
    toolRowId: route.toolRowId,
  };
}

function printRoute(route, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(cliRouteView(route), null, 2)}\n`);
    return;
  }
  process.stdout.write(
    `${route.primary ? "primary" : "secondary"}\t${route.agentId}\t${route.status}` +
      `\t${route.enablement}\tprovider=${route.providerName}` +
      `\ttool=${route.toolName}\trequires=[${route.requires.join(",")}]\n`,
  );
}

function routeOverrideView(record) {
  return {
    agentId: record.agentId,
    providerName: record.providerName,
    toolName: record.toolName,
    requires: record.requires === null ? null : [...record.requires],
    enabled: record.enabled,
    primary: record.primary,
    updatedAt: record.updatedAt,
  };
}

/**
 * Keep a managed overlay current after an explicit route mutation. A missing overlay or a
 * legacy hand-edited deployment patch is left alone; `doctor` reports both.
 */
function syncManagedRouteOverlayAfterMutation(store) {
  try {
    syncManagedRouteOverlay(storeRoutes(store), { env: process.env, onlyIfExists: true });
  } catch (error) {
    throw new Error(
      `device route overlay sync failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Compare the durable route table with the deployment overlay DSH will actually mount.
 * This is deliberately a deployment diagnostic, not an enablement shortcut: paired devices stay
 * unconfigured until an operator explicitly enables their route.
 */
function runDoctor(store, json) {
  const routes = storeRoutes(store);
  const devices = store.listDevices(Date.now());
  const config = deploymentRouteConfig(process.env);
  const advertised = routes.filter((route) => route.advertised);
  const expected = renderDeviceRouteYaml(routes);
  const problems = [];
  const warnings = [];
  const hints = [];
  let overlayState;

  if (config.legacyManual && config.overlayText !== undefined) {
    overlayState = "conflict";
    problems.push(
      `both legacy route rows in ${config.rootPatchPath} and managed overlay ${config.overlayPath} exist; ` +
        "remove the route rows from cordis.patch.yml (keep other settings or use []) and restart",
    );
  } else if (config.legacyManual) {
    overlayState = "legacy-manual";
    warnings.push(
      `manual/legacy route rows found in ${config.rootPatchPath}; keeping that overlay. ` +
        "To move to the managed path, remove the route rows (keep other settings or use []) and restart",
    );
    const root = config.rootPatchText ?? "";
    for (const route of routes) {
      const present = root.includes(route.providerRowId);
      if (route.advertised && !present) {
        problems.push(
          `enabled route ${route.agentId} is missing its legacy provider row ${route.providerRowId}; ` +
            "run render and apply it to cordis.patch.yml",
        );
      }
      if (!route.advertised && present) {
        problems.push(
          `legacy overlay still contains provider row ${route.providerRowId} for device ${route.agentId}; ` +
            "re-render after disabling/revoking it so a disabled route is not advertised",
        );
      }
    }
  } else if (config.overlayText !== undefined) {
    if (config.overlayText === expected) {
      overlayState = "ok";
    } else {
      overlayState = "stale";
      problems.push(
        `managed overlay ${config.overlayPath} does not match the current route table; ` +
          "run `node /opt/astronexus/gateway/cli.mjs sync` (online deployments normally sync automatically) or restart dsh",
      );
    }
  } else {
    overlayState = "missing";
    if (advertised.length > 0) {
      problems.push(
        `managed overlay ${config.overlayPath} is missing while ${advertised.length} route(s) are enabled; ` +
          "run sync or restart dsh (the official Docker entrypoint creates it)",
      );
    } else {
      warnings.push(
        `managed overlay ${config.overlayPath} is missing; the official Docker entrypoint creates it`,
      );
    }
  }

  const unconfigured = routes.filter(
    (route) => route.status === "active" && route.enablement === "unconfigured",
  );
  if (devices.length === 0) {
    hints.push(
      "no paired devices yet; pair a device first (default kind=dsh), then explicitly enable its delegation route",
    );
  } else if (unconfigured.length > 0) {
    hints.push(
      `paired active devices without an enabled delegation route: ${unconfigured
        .map((route) => `${route.agentId}${route.label === route.agentId ? "" : ` (${route.label})`}`)
        .join(", ")}; routes stay unconfigured by default. Enable only the devices you authorize: route <agentId> --enable`,
    );
  }
  if (advertised.length === 0) {
    hints.push("no device tools are currently advertised to the model (device_delegate is absent)");
  }

  const ok = problems.length === 0;
  const report = {
    ok,
    overlay: {
      path: config.overlayPath,
      state: overlayState,
      rootPatchPath: config.rootPatchPath,
      legacyManual: config.legacyManual,
    },
    devices: {
      total: devices.length,
      active: devices.filter((device) => device.status === "active").length,
    },
    advertised: advertised.map(cliRouteView),
    routes: routes.map(cliRouteView),
    problems,
    warnings,
    hints,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`device delegation doctor: ${ok ? "ok" : "failed"}\n`);
    process.stdout.write(`managed overlay: ${config.overlayPath} (${overlayState})\n`);
    process.stdout.write(
      advertised.length === 0
        ? "enabled device tools: (none)\n"
        : `enabled device tools: ${advertised
            .map((route) => `${route.toolName} -> ${route.agentId}`)
            .join(", ")}\n`,
    );
    for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
    for (const problem of problems) process.stdout.write(`problem: ${problem}\n`);
    for (const hint of hints) process.stdout.write(`hint: ${hint}\n`);
  }
  return ok ? 0 : 1;
}

async function main(argv) {
  const { command, options, positional } = parseArgs(argv);
  if (options.help === true || command === undefined) {
    (command === undefined && options.help !== true ? process.stderr : process.stdout).write(`${USAGE}\n`);
    return command === undefined && options.help !== true ? 2 : 0;
  }
  const json = options.json === true;
  const dbPath = typeof options.db === "string" && options.db !== "" ? options.db : defaultDeviceStorePath(process.env);
  const store = new SqliteDeviceStore(dbPath);
  try {
    switch (command) {
      case "list": {
        if (positional.length > 0) throw new UsageError("list takes no positional arguments");
        const devices = store.listDevices(Date.now());
        let routes = [];
        try {
          routes = storeRoutes(store);
        } catch {
          // A conflicting route mapping must not break the C1 device list; `routes` reports it.
          routes = [];
        }
        const routeByAgent = new Map(routes.map((route) => [route.agentId, route]));
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              devices.map((device) => ({
                ...cliDeviceView(device),
                ...(routeByAgent.has(device.agentId)
                  ? { route: cliRouteView(routeByAgent.get(device.agentId)) }
                  : {}),
              })),
              null,
              2,
            )}\n`,
          );
        }
        else if (devices.length === 0) process.stdout.write("no devices\n");
        else {
          for (const device of devices) {
            printDevice(device, false, routeByAgent.get(device.agentId));
          }
        }
        return 0;
      }
      case "routes": {
        if (positional.length > 0) throw new UsageError("routes takes no positional arguments");
        const routes = storeRoutes(store);
        if (json) {
          process.stdout.write(`${JSON.stringify(routes.map(cliRouteView), null, 2)}\n`);
        } else if (routes.length === 0) {
          process.stdout.write("no device routes\n");
        } else {
          for (const route of routes) printRoute(route, false);
        }
        return 0;
      }
      case "route": {
        const agentId = options.agent ?? positional[0];
        if (typeof agentId !== "string" || positional.length > 1) {
          throw new UsageError("route needs exactly one agentId");
        }
        const wantsClear = options.clear === true;
        const routeFlags = [
          "provider",
          "tool",
          "requires",
          "enable",
          "disable",
          "primary",
          "no-primary",
        ].filter((flag) => options[flag] !== undefined);
        if (wantsClear) {
          if (routeFlags.length > 0) {
            throw new UsageError("--clear cannot be combined with other route fields");
          }
          store.clearRouteOverride(agentId);
          syncManagedRouteOverlayAfterMutation(store);
          const clearedRoute = storeRoutes(store).find((route) => route.agentId === agentId);
          if (json) {
            process.stdout.write(
              `${JSON.stringify(
                {
                  cleared: true,
                  agentId,
                  route: clearedRoute === undefined ? null : cliRouteView(clearedRoute),
                },
                null,
                2,
              )}\n`,
            );
          } else {
            process.stdout.write(`route override cleared for ${agentId}\n`);
          }
          return 0;
        }
        if (routeFlags.length === 0) throw new UsageError("route needs at least one field or --clear");
        if (options.enable === true && options.disable === true) {
          throw new UsageError("--enable and --disable cannot be combined");
        }
        if (options.primary === true && options["no-primary"] === true) {
          throw new UsageError("--primary and --no-primary cannot be combined");
        }
        const record = store.setRouteOverride(
          agentId,
          {
            ...(options.provider === undefined ? {} : { providerName: options.provider }),
            ...(options.tool === undefined ? {} : { toolName: options.tool }),
            ...(options.requires === undefined ? {} : { requires: csv(options.requires) }),
            ...(options.enable === true ? { enabled: true } : {}),
            ...(options.disable === true ? { enabled: false } : {}),
            ...(options.primary === true ? { primary: true } : {}),
            ...(options["no-primary"] === true ? { primary: false } : {}),
          },
          Date.now(),
        );
        syncManagedRouteOverlayAfterMutation(store);
        const updatedRoute = storeRoutes(store).find((route) => route.agentId === agentId);
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                override: routeOverrideView(record),
                route: updatedRoute === undefined ? null : cliRouteView(updatedRoute),
              },
              null,
              2,
            )}\n`,
          );
        } else if (updatedRoute !== undefined) {
          printRoute(updatedRoute, false);
        } else {
          process.stdout.write(`route override updated for ${agentId}\n`);
        }
        return 0;
      }
      case "render": {
        if (positional.length > 0) throw new UsageError("render takes flags, not positional arguments");
        const requires = options.requires === undefined ? undefined : csv(options.requires);
        const timeoutMs =
          options["timeout-ms"] === undefined
            ? undefined
            : positiveMillis(options["timeout-ms"], "--timeout-ms");
        const pollMs =
          options["poll-ms"] === undefined
            ? undefined
            : positiveMillis(options["poll-ms"], "--poll-ms");
        process.stdout.write(
          renderDeviceRouteYaml(storeRoutes(store), {
            ...(requires === undefined ? {} : { requires }),
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
            ...(pollMs === undefined ? {} : { pollMs }),
          }),
        );
        return 0;
      }
      case "sync": {
        if (positional.length > 0) throw new UsageError("sync takes no positional arguments");
        const result = syncManagedRouteOverlay(storeRoutes(store), {
          env: process.env,
          onlyIfExists: false,
        });
        if (result.reason === "legacy-manual") {
          throw new Error(
            `refusing to write ${result.overlayPath}: ${result.rootPatchPath} still contains legacy ` +
              "device route rows; remove them first so the two overlays cannot both mount provider/tool rows",
          );
        }
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                path: result.overlayPath,
                written: result.written,
                routes: storeRoutes(store).map(cliRouteView),
              },
              null,
              2,
            )}\n`,
          );
        } else {
          process.stdout.write(
            `${result.written ? "wrote" : "already current"}: ${result.overlayPath}\n`,
          );
        }
        return 0;
      }
      case "doctor": {
        if (positional.length > 0) throw new UsageError("doctor takes no positional arguments");
        return runDoctor(store, json);
      }
      case "experience":
        return await runExperience(positional[0], positional.slice(1), options, dbPath);
      case "memory":
        return await runMemory(positional[0], positional.slice(1), options, dbPath);
      case "pair": {
        if (positional.length > 0) throw new UsageError("pair takes flags, not positional arguments");
        const issued = store.createPairingCode(
          {
            ...(options.label === undefined ? {} : { label: options.label }),
            ...(options.kind === undefined ? {} : { kind: options.kind }),
            ...(csv(options.allow) === undefined ? {} : { allow: csv(options.allow) }),
            ...(options.agent === undefined ? {} : { agentId: options.agent }),
            ...(positiveMillis(options["ttl-ms"] ?? options["expires-in-ms"], "--ttl-ms") === undefined
              ? {}
              : { expiresInMs: positiveMillis(options["ttl-ms"] ?? options["expires-in-ms"], "--ttl-ms") }),
          },
          Date.now(),
        );
        if (json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                code: issued.code,
                expiresAt: issued.expiresAt,
                agentId: issued.agentId,
                label: options.label ?? issued.agentId ?? "Paired device",
                kind: issued.kind,
                allow: csv(options.allow) ?? [],
              },
              null,
              2,
            )}\n`,
          );
        } else {
          process.stdout.write(`pairing code: ${issued.code}\n`);
          process.stdout.write(`expires at: ${new Date(issued.expiresAt).toISOString()} (${issued.expiresAt})\n`);
          process.stdout.write(`agent: ${issued.agentId ?? "(new device)"}\n`);
          process.stdout.write("The raw code is shown once and is not stored in plaintext.\n");
        }
        return 0;
      }
      case "rename": {
        const agentId = options.agent ?? positional[0];
        const label = options.label ?? positional[1];
        if (typeof agentId !== "string" || typeof label !== "string") {
          throw new UsageError("rename needs an agentId and a label");
        }
        const device = store.rename(agentId, label);
        if (json) printDevice(device, true);
        else process.stdout.write(`renamed ${device.agentId}: ${device.label}\n`);
        return 0;
      }
      case "revoke": {
        const agentId = options.agent ?? positional[0];
        if (typeof agentId !== "string") throw new UsageError("revoke needs an agentId");
        const reason = options.reason ?? (positional.length > 1 ? positional.slice(1).join(" ") : "revoked via CLI");
        const device = store.revoke(agentId, reason, Date.now());
        if (json) printDevice(device, true);
        else process.stdout.write(`revoked ${device.agentId} at ${device.revokedAt ?? Date.now()}: ${device.revokeReason ?? reason}\n`);
        return 0;
      }
      case "rotate": {
        const agentId = options.agent ?? positional[0];
        if (typeof agentId !== "string") throw new UsageError("rotate needs an agentId");
        const device = store.requestRotation(agentId, Date.now());
        if (json) printDevice(device, true);
        else {
          process.stdout.write(
            `rotation requested for ${device.agentId} at ${device.rotationRequestedAt ?? Date.now()}\n` +
              "The gateway returns the new token to the device on its next successful authentication.\n",
          );
        }
        return 0;
      }
      default:
        throw new UsageError(`unknown command: ${command}`);
    }
  } finally {
    store.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`error: ${error.message}\n\n${USAGE}\n`);
    process.exitCode = 2;
  } else if (error instanceof DeviceRouteError) {
    process.stderr.write(`error: ${error.code}: ${error.message}\n`);
    process.exitCode = 1;
  } else if (error instanceof DeviceStoreError) {
    process.stderr.write(`error: ${error.code}: ${error.message}\n`);
    process.exitCode = 1;
  } else {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
