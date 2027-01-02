/**
 * Local host restart adapters.
 *
 * Linux systemd user units are the first supported adapter. A local "command" adapter
 * exists for deployments with another supervisor, and the "detached" adapter stops the
 * host by PID and starts a new one as a detached process for on-demand self-updates
 * without any external service manager. Every adapter uses fixed argv with no shell.
 * Windows/Desktop are intentionally manual-only in this MVP.
 */
import { spawn } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEFAULT_DETACHED_START_GRACE_MS,
  DEFAULT_DETACHED_START_TIMEOUT_MS,
  DEFAULT_DETACHED_STOP_TIMEOUT_MS,
} from "./constants.js";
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
 * @param {{ adapter: string, unit?: string, systemctlBin?: string, stopArgv?: string[], startArgv?: string[], hostPidFile?: string }} config
 * @param {{ platform?: string, runCommand?: Function, spawnImpl?: Function, killImpl?: Function, delayImpl?: Function }} [options]
 */
export function createRestartAdapter(
  config,
  {
    platform = process.platform,
    runCommand = defaultRunCommand,
    spawnImpl = spawn,
    killImpl = process.kill.bind(process),
    delayImpl = delay,
  } = {},
) {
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
  if (config.adapter === "detached") {
    const startArgv = config.startArgv;
    if (!Array.isArray(startArgv) || startArgv.length === 0) {
      throw updaterError("restart-invalid", "detached restart adapter requires startArgv");
    }
    const executable = assertSafeExecutable(startArgv[0]);
    const hostPidFile = config.hostPidFile;
    if (typeof hostPidFile !== "string" || hostPidFile === "" || !isAbsolute(hostPidFile) || hostPidFile.includes("\0")) {
      throw updaterError("restart-invalid", "detached restart adapter requires an absolute hostPidFile");
    }
    const readHostPid = () => {
      let info;
      try {
        info = lstatSync(hostPidFile);
      } catch (error) {
        throw updaterError("restart-host-pid-missing", "host pid file is missing", error);
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        throw updaterError("restart-host-pid-invalid", "host pid file must be a regular file");
      }
      if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
        throw updaterError("restart-host-pid-insecure", "host pid file must be private");
      }
      let text;
      try {
        text = readFileSync(hostPidFile, "utf8").trim();
      } catch (error) {
        throw updaterError("restart-host-pid-invalid", "host pid file could not be read", error);
      }
      if (!/^[1-9]\d*$/.test(text)) {
        throw updaterError("restart-host-pid-invalid", "host pid file does not contain a positive integer");
      }
      const pid = Number(text);
      if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
        throw updaterError("restart-host-pid-invalid", "host pid is not a usable target");
      }
      return pid;
    };
    const isAlive = (pid) => {
      try {
        killImpl(pid, 0);
        return true;
      } catch (error) {
        if (error?.code === "ESRCH") return false;
        throw updaterError("restart-stop-failed", `could not check host process ${pid}`, error);
      }
    };
    const waitForExit = async (pid, attempts) => {
      for (let index = 0; index < attempts; index += 1) {
        if (!isAlive(pid)) return true;
        await delayImpl(50);
      }
      return !isAlive(pid);
    };
    const stop = async () => {
      const pid = readHostPid();
      try {
        killImpl(pid, "SIGTERM");
      } catch (error) {
        if (error?.code === "ESRCH") return;
        throw updaterError("restart-stop-failed", `could not stop host process ${pid}`, error);
      }
      const stopAttempts = Math.max(1, Math.ceil(DEFAULT_DETACHED_STOP_TIMEOUT_MS / 50));
      if (await waitForExit(pid, stopAttempts)) return;
      try {
        killImpl(pid, "SIGKILL");
      } catch (error) {
        if (error?.code !== "ESRCH") {
          throw updaterError("restart-stop-failed", `could not kill host process ${pid}`, error);
        }
      }
      if (await waitForExit(pid, Math.max(1, Math.ceil(1_000 / 50)))) return;
      throw updaterError("restart-stop-timeout", `host process ${pid} did not exit`);
    };
    const start = async () => {
      let child;
      try {
        child = spawnImpl(executable, startArgv.slice(1), {
          detached: true,
          stdio: "ignore",
          shell: false,
          windowsHide: true,
          env: process.env,
          cwd: process.cwd(),
        });
      } catch (error) {
        throw updaterError("restart-start-failed", "could not start the detached host", error);
      }
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error === undefined) resolve();
          else reject(error);
        };
        const timer = setTimeout(() => {
          try {
            child.kill?.("SIGTERM");
          } catch {
            // Best effort; the helper still reports the start failure.
          }
          finish(updaterError("restart-start-timeout", "detached host did not report a spawn event"));
        }, DEFAULT_DETACHED_START_TIMEOUT_MS);
        timer.unref?.();
        if (typeof child.once !== "function") {
          finish();
          return;
        }
        child.once("error", (error) => {
          finish(updaterError("restart-start-failed", "could not start the detached host", error));
        });
        child.once("spawn", () => finish());
      });
      await delayImpl(DEFAULT_DETACHED_START_GRACE_MS);
      const exited =
        typeof child.exitCode === "number"
        || (typeof child.signalCode === "string" && child.signalCode !== "");
      if (exited) {
        throw updaterError(
          "restart-start-failed",
          `detached host exited during startup (${child.signalCode ?? child.exitCode})`,
        );
      }
      child.unref?.();
    };
    return { kind: "detached", startArgv: [...startArgv], hostPidFile, stop, start };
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
