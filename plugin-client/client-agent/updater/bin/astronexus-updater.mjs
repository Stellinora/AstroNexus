#!/usr/bin/env node
/**
 * Standalone AstroNexus updater helper CLI.
 *
 * Commands:
 *   run             long-running request watcher (systemd user service)
 *   once            process the queue once and exit
 *   check           validate local config and print a safe summary
 *   install-service render the systemd user unit (does not run systemctl)
 */
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.js";
import { HELPER_VERSION } from "../lib/constants.js";
import { runHelper, runOnce } from "../lib/runner.js";
import { resolveDshVersion } from "../lib/process.js";
import { createRestartAdapter } from "../lib/restart.js";
import {
  defaultServiceOutputDir,
  serviceTemplateVariables,
  writeServiceUnit,
} from "../lib/service.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = `astronexus-updater ${HELPER_VERSION}

Usage:
  astronexus-updater run --config <path>
  astronexus-updater once --config <path>
  astronexus-updater check --config <path>
  astronexus-updater install-service --config <path> [--output-dir <dir>] [--unit-name <name>]
`;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`unexpected argument: ${token}`);
    const key = token.slice(2);
    if (key === "config" || key === "output-dir" || key === "unit-name") {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`--${key} requires a value`);
      options[key] = value;
      index += 1;
      continue;
    }
    throw new Error(`unknown option: ${token}`);
  }
  return { command, options };
}

function logger() {
  const emit = (level) => (message) => {
    const line = `[astronexus-updater] ${String(message)}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
  return { info: emit("info"), warn: emit("warn"), error: emit("error") };
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (options.help || command === undefined || command === "help") {
    process.stdout.write(USAGE);
    return;
  }
  if (options.config === undefined) throw new Error("--config <path> is required");
  const configPath = resolve(options.config);
  const config = await loadConfig(configPath);
  const log = logger();

  if (command === "check") {
    let dshVersion = null;
    try {
      dshVersion = await resolveDshVersion({ dshBin: config.dshBin, timeoutMs: config.commandTimeoutMs });
    } catch (error) {
      log.warn(error?.message ?? String(error));
    }
    process.stdout.write(
      `${JSON.stringify(
        {
          helperVersion: HELPER_VERSION,
          dshVersion,
          restartAdapter: config.restart.adapter,
          profile: config.profile,
          pinnedKeyCount: config.trustedKeys.size,
          manualOnly: config.manualOnly === true,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (command === "install-service") {
    await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
    const templatePath = join(HERE, "..", "service", "astronexus-updater.service.in");
    const helperEntry = resolve(HERE, "astronexus-updater.mjs");
    const variables = serviceTemplateVariables({
      nodeBin: process.execPath,
      helperEntry,
      configPath,
      stateDir: config.stateDir,
    });
    const outputDir = options["output-dir"] === undefined
      ? defaultServiceOutputDir()
      : resolve(options["output-dir"]);
    const unitName = options["unit-name"] ?? "astronexus-updater.service";
    const target = await writeServiceUnit({
      templatePath,
      outputDir,
      unitName,
      variables,
    });
    process.stdout.write(
      `Wrote ${target}\nNext (as the local user):\n  systemctl --user daemon-reload\n  systemctl --user enable --now ${unitName}\n`,
    );
    return;
  }

  const restartAdapter = createRestartAdapter(config.restart);
  const deps = {
    restartAdapter,
    fetchImpl: globalThis.fetch,
    logger: log,
  };
  if (command === "once") {
    await runOnce({ config, deps, logger: log });
    return;
  }
  if (command === "run") {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await runHelper({ config, deps, signal: controller.signal, logger: log });
    return;
  }
  throw new Error(`unknown command: ${command}`);
}

main().catch((error) => {
  process.stderr.write(`[astronexus-updater] ${error?.message ?? String(error)}\n`);
  process.exitCode = 1;
});
