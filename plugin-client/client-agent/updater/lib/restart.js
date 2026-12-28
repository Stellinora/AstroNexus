/**
 * Local host restart adapters.
 *
 * Linux systemd user units are the first supported adapter. A local "command" adapter
 * exists for deployments with another supervisor, but it is still fixed argv with no shell.
 * Windows/Desktop are intentionally manual-only in this MVP.
 */
import { updaterError } from "./errors.js";
import { assertSafeExecutable, runCommand as defaultRunCommand } from "./process.js";

const UNIT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.@-]*\.service$/;

export function validateUnitName(unit) {
  if (typeof unit !== "string" || !UNIT_NAME.test(unit)) {
    throw updaterError("unit-invalid", "systemd unit name is invalid");
  }
  return unit;
}

/**
 * @param {{ adapter: string, unit?: string, systemctlBin?: string, stopArgv?: string[], startArgv?: string[] }} config
 * @param {{ platform?: string, runCommand?: Function }} [options]
 */
export function createRestartAdapter(config, { platform = process.platform, runCommand = defaultRunCommand } = {}) {
  if (platform !== "linux" && config.adapter !== "unsupported") {
    return createUnsupportedAdapter(`restart adapter ${config.adapter} is manual-only on ${platform}`);
  }
  if (config.adapter === "systemd-user") {
    const unit = validateUnitName(config.unit);
    const systemctlBin = assertSafeExecutable(config.systemctlBin ?? "systemctl", { allowBareName: true });
    const run = async (action) => {
      await runCommand({
        file: systemctlBin,
        args: ["--user", action, unit],
        allowBareName: true,
      });
    };
    return {
      kind: "systemd-user",
      unit,
      async stop() {
        await run("stop");
      },
      async start() {
        await run("start");
      },
      async isActive() {
        try {
          await run("is-active");
          return true;
        } catch {
          return false;
        }
      },
    };
  }
  if (config.adapter === "command") {
    const stopArgv = config.stopArgv;
    const startArgv = config.startArgv;
    if (!Array.isArray(stopArgv) || stopArgv.length === 0 || !Array.isArray(startArgv) || startArgv.length === 0) {
      throw updaterError("restart-invalid", "command restart adapter requires stopArgv and startArgv");
    }
    const run = async (argv) => {
      assertSafeExecutable(argv[0]);
      await runCommand({ file: argv[0], args: argv.slice(1) });
    };
    return {
      kind: "command",
      async stop() {
        await run(stopArgv);
      },
      async start() {
        await run(startArgv);
      },
    };
  }
  return createUnsupportedAdapter(config.reason ?? "manual-only");
}

export function createUnsupportedAdapter(reason = "manual-only") {
  const fail = () => {
    throw updaterError("restart-unsupported", `automatic host restart is unavailable: ${reason}`);
  };
  return {
    kind: "unsupported",
    reason,
    async stop() {
      fail();
    },
    async start() {
      fail();
    },
  };
}
