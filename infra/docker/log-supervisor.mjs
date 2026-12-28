#!/usr/bin/env node
// B6：容器级 stdout/stderr 脱敏主管。
//
// Docker 的 ENTRYPOINT 是本脚本；它以管道启动真正的入口脚本（默认
// /usr/local/bin/docker-entrypoint.sh），因此入口脚本里的 Node/JS 进程、DSH 以及
// 所有继承 stdout/stderr 的非 Node 子进程输出都会先经过这里。主管负责：
//   - 在启动子进程前把原始捕获文件重置为 0600（重启不保留上一轮 token）；
//   - 逐行脱敏后转发到容器 stdout/stderr，原始命中行追加到 0600 捕获文件；
//   - 把 SIGTERM/SIGINT/SIGHUP/SIGQUIT 转发给子进程组，并保留子进程的退出码/信号；
//   - 子进程启动失败时非零退出，不静默绕过脱敏层。
// 边界：只覆盖继承 stdout/stderr 的输出。子进程主动打开 /proc/1/fd/1、/dev/console
// 或直接写文件/syslog 的输出不经过这里；非 UTF-8/二进制/加密编码无法可靠识别。
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { bootstrapFile, captureHint, redactLine, resetCaptureFile } from "./log-redaction-core.mjs";

const captureFile = bootstrapFile();
const childPath = process.env.DSH_LOG_SUPERVISOR_CHILD || "/usr/local/bin/docker-entrypoint.sh";
const childArgs = process.argv.slice(2);
const targets = { stdout: process.stdout, stderr: process.stderr };
const pending = { stdout: "", stderr: "" };

let child;
let childExit = null;
let finishing = false;
let hinted = false;

for (const stream of Object.values(targets)) {
  // Docker 日志管道关闭后不要让 EPIPE 变成未处理异常；继续消费子进程输出以便它退出。
  stream.on("error", () => {});
}

function writeLine(streamName, text) {
  const target = targets[streamName];
  try {
    const writable = target.write(`${text}\n`);
    if (!writable && child?.[streamName] && !child[streamName].destroyed) {
      child[streamName].pause();
      target.once("drain", () => {
        if (child?.[streamName] && !child[streamName].destroyed) child[streamName].resume();
      });
    }
  } catch {
    // 日志管道已关闭：丢弃转发但仍继续处理输入，避免阻塞子进程。
  }
}

function emitLine(streamName, line) {
  const { found, clean } = redactLine(line);
  if (found) {
    try {
      appendFileSync(captureFile, `${line}\n`, { mode: 0o600, encoding: "utf8" });
    } catch {
      // 捕获文件不可写时仍不把原始内容写进日志。
    }
    if (!hinted) {
      hinted = true;
      writeLine("stderr", captureHint(captureFile).trimEnd());
    }
  }
  writeLine(streamName, clean);
}

function onData(streamName, chunk) {
  pending[streamName] += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  let index;
  while ((index = pending[streamName].indexOf("\n")) !== -1) {
    const line = pending[streamName].slice(0, index).replace(/\r$/, "");
    pending[streamName] = pending[streamName].slice(index + 1);
    emitLine(streamName, line);
  }
}

function flushPending(streamName) {
  if (!pending[streamName]) return;
  const line = pending[streamName].replace(/\r$/, "");
  pending[streamName] = "";
  if (line) emitLine(streamName, line);
}

function signalExitCode(signal) {
  const number = osConstants.signals[signal];
  return typeof number === "number" ? 128 + number : 1;
}

function finish() {
  if (finishing) return;
  finishing = true;
  flushPending("stdout");
  flushPending("stderr");
  if (childExit === null) process.exit(1);
  if (childExit.signal) process.exit(signalExitCode(childExit.signal));
  process.exit(childExit.code ?? 1);
}

try {
  resetCaptureFile(captureFile);
} catch (error) {
  process.stderr.write(`[log-redactor] 无法准备原始日志捕获文件 ${captureFile}: ${error.message}\n`);
  process.exit(1);
}

if (!childPath.startsWith("/")) {
  process.stderr.write(`[log-redactor] 子进程路径必须是绝对路径: ${childPath}\n`);
  process.exit(1);
}

try {
  child = spawn(childPath, childArgs, {
    stdio: ["inherit", "pipe", "pipe"],
    // 独立进程组，便于把信号转发给入口脚本派生出的整棵进程树。
    detached: true,
  });
} catch (error) {
  process.stderr.write(`[log-redactor] 无法启动 ${childPath}: ${error.message}\n`);
  process.exit(127);
}

child.stdout.on("data", (chunk) => onData("stdout", chunk));
child.stderr.on("data", (chunk) => onData("stderr", chunk));
child.stdout.on("end", () => flushPending("stdout"));
child.stderr.on("end", () => flushPending("stderr"));

child.on("error", (error) => {
  const failedToStart = child.pid === undefined;
  process.stderr.write(
    `[log-redactor] ${failedToStart ? "子进程启动失败" : "子进程错误"} ${childPath}: ${error.message}\n`,
  );
  if (failedToStart) process.exit(127);
});

child.on("exit", (code, signal) => {
  childExit = { code, signal };
  // 子进程退出后给管道一点排空时间；若孙进程仍持有 stdout/stderr，不让容器无限挂住。
  setTimeout(finish, 500).unref();
});

child.on("close", () => finish());

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT"]) {
  process.on(signal, () => {
    if (!child || childExit) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // 子进程已经退出。
      }
    }
  });
}
