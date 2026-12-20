/**
 * Managed device-route deployment overlay.
 *
 * DSH binds one subagent provider and one tool row per device at composition time, while the
 * device route table is runtime state in the device store. The official cloud image therefore
 * keeps a generated `--patch` overlay under `$DSH_HOME` and passes it to every non-worker
 * profile. The entrypoint creates it at boot; the gateway and the CLI update it when an
 * operator explicitly enables, disables, revokes, or re-prioritizes a device route. DSH watches
 * `--patch` overlays, so a route change takes effect without editing the operator-owned
 * `cordis.patch.yml` or restarting the process.
 *
 * Authorization is unchanged: routes remain `unconfigured` by default and only an explicit
 * `enabled: true` override produces provider/tool rows. This module only keeps the generated
 * deployment shape in sync with that table; it never enables a route on its own.
 *
 * The rendered YAML contains no device tokens, hashes, or pairing codes. Writes are atomic
 * (temporary sibling + rename) so HMR never reads a half-written patch.
 *
 * @module @astronexus/dsh-plugin-gateway/route-overlay
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { renderDeviceRouteYaml } from "@astronexus/dsh-domain/executor/device-routes.ts";

/** File name of the generated overlay inside the Harness home. */
export const MANAGED_ROUTE_OVERLAY_FILENAME = "device-routes.patch.yml";

/** Resolve the Harness home the same way the gateway/CLI store does. */
export function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), ".dsh");
}

/**
 * Path of the managed route overlay. `ASTRO_DEVICE_ROUTE_OVERLAY` exists for isolated
 * deployments/tests; the official image uses the default under `$DSH_HOME`.
 */
export function deviceRouteOverlayPath(env = process.env) {
  const explicit = env.ASTRO_DEVICE_ROUTE_OVERLAY;
  if (typeof explicit === "string" && explicit !== "") return resolve(explicit);
  return join(dshHome(env), MANAGED_ROUTE_OVERLAY_FILENAME);
}

/** Path of the operator-owned home deployment patch. */
export function deploymentPatchPath(env = process.env) {
  return join(dshHome(env), "cordis.patch.yml");
}

/** Read a UTF-8 file, returning undefined when it does not exist. */
export function readTextIfExists(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Whether a deployment patch still carries route rows from the old hand-edited `render`
 * workflow (or a hand-written provider/tool pair). Such a deployment predates the managed
 * overlay; generating a second copy would insert duplicate provider/tool rows, so it keeps its
 * existing manual behavior until the operator removes those rows.
 */
export function hasLegacyRouteRows(text) {
  if (typeof text !== "string") return false;
  const active = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  return /(?:^|\n)[ \t]*-[ \t]+id:[ \t]+(?:tool-subagent-device(?:-[A-Za-z0-9._-]+)?|astronexus-device-provider-[A-Za-z0-9._-]+)[ \t]*(?=\n|$)/.test(
    active,
  );
}

/**
 * Read the deployment files that decide how device routes are materialized.
 * @param options - optional env/path overrides (used by tests and embedded hosts).
 * @returns paths, contents, and whether the operator still uses the legacy manual overlay.
 */
export function deploymentRouteConfig(options = {}) {
  const env = options.env ?? process.env;
  const rootPatchPath = options.deploymentPatchPath ?? deploymentPatchPath(env);
  const overlayPath = options.overlayPath ?? deviceRouteOverlayPath(env);
  const rootPatchText = readTextIfExists(rootPatchPath);
  const overlayText = readTextIfExists(overlayPath);
  return {
    rootPatchPath,
    overlayPath,
    rootPatchText,
    overlayText,
    legacyManual: hasLegacyRouteRows(rootPatchText),
  };
}

function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporary, text, { encoding: "utf8", mode: 0o644 });
    chmodSync(temporary, 0o644);
    renameSync(temporary, path);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Keep the original write error.
    }
    throw error;
  }
}

/**
 * Bring the managed overlay in line with the resolved route table.
 *
 * By default this only updates an overlay that already exists. That keeps ad-hoc hosts and
 * tests from gaining unexpected files while the official image (whose entrypoint always creates
 * the file) gets live updates. Explicit `sync` passes `onlyIfExists: false`.
 *
 * @param routes - resolved routes from the shared device-route mapping.
 * @param options - env/path overrides, render options, and the `onlyIfExists` switch.
 * @returns what happened, including the paths involved (never device credentials).
 */
export function syncManagedRouteOverlay(routes, options = {}) {
  const config = deploymentRouteConfig(options);
  if (config.legacyManual) {
    return { ...config, written: false, reason: "legacy-manual" };
  }
  if (options.onlyIfExists !== false && config.overlayText === undefined) {
    return { ...config, written: false, reason: "missing" };
  }
  const text = renderDeviceRouteYaml(routes, options.renderOptions ?? {});
  if (config.overlayText === text) {
    return { ...config, written: false, reason: "current", text };
  }
  atomicWrite(config.overlayPath, text);
  return { ...config, written: true, reason: "updated", text };
}
