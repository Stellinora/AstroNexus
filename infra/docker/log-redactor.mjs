// B6：Node/JS 进程内的 stdout/stderr 脱敏预加载器。
//
// DSH 0.3 启动时会把带一次性启动令牌的 owner 引导 URL（`?token=...`）打印到 stdout/stderr。
// entrypoint 以 NODE_OPTIONS=--import 预加载本模块，在 Node 进程内改写 stdout/stderr，把
// 凭据值替换为 <redacted> 后再写日志；被脱敏的原始行追加到容器内 0600 文件（默认
// /tmp/astronexus-owner-bootstrap-url，不进入卷/备份），由受控主机上的 owner 通过
// `docker exec <容器名> cat <文件>` 读取完整引导链接。
//
// 进程无关的兜底由 log-supervisor.mjs 提供：它包住整个容器入口，拦截所有继承
// stdout/stderr 的 Node 与非 Node 子进程输出。本预加载器保留为进程内纵深防御，覆盖
// 未经过主管的 Node 进程以及主管启动前/旁路的 Node 输出。
//
// 本模块只追加，不截断捕获文件；重启时的截断由 supervisor 或 entrypoint 负责。DSH
// 子进程会清洗掉 DSH_* 环境变量，若在这里按环境变量判断“首个进程”就会误清空已经
// 捕获的 owner 引导链接。
//
// 匹配范围与边界见 log-redaction-core.mjs。文件/syslog 直写、历史日志、非 UTF-8/加密
// 编码不在覆盖范围内；这些路径靠容器权限、卷访问控制与日志存储隔离。
import { appendFileSync, writeSync } from "node:fs";
import { bootstrapFile, captureHint, ensureCaptureFile, redactLine } from "./log-redaction-core.mjs";

const captureFile = bootstrapFile();
ensureCaptureFile(captureFile);

const originalWrite = {
  stdout: process.stdout.write.bind(process.stdout),
  stderr: process.stderr.write.bind(process.stderr),
};
const pending = { stdout: "", stderr: "" };
let hinted = false;

function emitLine(line, streamName) {
  const { found, clean } = redactLine(line);
  if (!found) {
    originalWrite[streamName](`${line}\n`);
    return;
  }
  appendFileSync(captureFile, `${line}\n`, { mode: 0o600, encoding: "utf8" });
  originalWrite[streamName](`${clean}\n`);
  if (!hinted) {
    hinted = true;
    originalWrite.stderr(captureHint(captureFile));
  }
}

function filterWrite(streamName, chunk, encoding, callback) {
  const cb = typeof encoding === "function" ? encoding : callback;
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  pending[streamName] += text;
  let index;
  while ((index = pending[streamName].indexOf("\n")) !== -1) {
    const line = pending[streamName].slice(0, index).replace(/\r$/, "");
    pending[streamName] = pending[streamName].slice(index + 1);
    emitLine(line, streamName);
  }
  if (typeof cb === "function") process.nextTick(cb);
  return true;
}

process.stdout.write = (chunk, encoding, callback) =>
  filterWrite("stdout", chunk, encoding, callback);
process.stderr.write = (chunk, encoding, callback) =>
  filterWrite("stderr", chunk, encoding, callback);

// 进程退出时把未以换行结束的残余内容同步写出，避免最后一行或半行引导 URL 绕过过滤。
process.on("exit", () => {
  for (const [name, fd] of [
    ["stdout", 1],
    ["stderr", 2],
  ]) {
    if (!pending[name]) continue;
    const line = pending[name].replace(/\r$/, "");
    pending[name] = "";
    const { found, clean } = redactLine(line);
    if (found) {
      try {
        appendFileSync(captureFile, `${line}\n`, { mode: 0o600, encoding: "utf8" });
      } catch {
        // 捕获文件不可写时仍不把原始 token 写进日志。
      }
    }
    try {
      writeSync(fd, `${found ? clean : line}\n`);
    } catch {
      // fd 已关闭（如管道断开）时放弃最后半行。
    }
  }
});
