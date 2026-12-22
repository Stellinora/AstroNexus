// B6：生产日志不得包含凭据。DSH 0.3 启动时会把带一次性启动令牌的 owner 引导 URL
// （`?token=...`）打印到 stdout/stderr。entrypoint 以 NODE_OPTIONS=--import 预加载本模块，
// 进程内改写 stdout/stderr，把 token 值替换为 <redacted> 后再写日志；原始行只追加到容器内
// 0600 文件（默认 /tmp/astronexus-owner-bootstrap-url，不进入卷/备份），由受控主机上的
// owner 通过 `docker exec <容器名> cat <文件>` 读取完整引导链接。
import { appendFileSync, chmodSync, mkdirSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const bootstrapFile =
  process.env.DSH_OWNER_BOOTSTRAP_FILE || "/tmp/astronexus-owner-bootstrap-url";
const TOKEN_PARAM = /([?&]token=)([A-Za-z0-9._~%+-]+)/gi;

// 只有首个 Node 进程（entrypoint 启动的 dsh）重建捕获文件；DSH 派生的 Node 子进程继承
// DSH_LOG_REDACTOR_READY 后只追加，不会截断已经捕获的引导链接。
if (!process.env.DSH_LOG_REDACTOR_READY) {
  mkdirSync(dirname(bootstrapFile), { recursive: true, mode: 0o700 });
  writeFileSync(bootstrapFile, "", { mode: 0o600 });
  chmodSync(bootstrapFile, 0o600);
  process.env.DSH_LOG_REDACTOR_READY = "1";
}

let hinted = false;
const originalWrite = {
  stdout: process.stdout.write.bind(process.stdout),
  stderr: process.stderr.write.bind(process.stderr),
};
const pending = { stdout: "", stderr: "" };

function redact(line) {
  let found = false;
  const clean = line.replace(TOKEN_PARAM, (_match, prefix) => {
    found = true;
    return `${prefix}<redacted>`;
  });
  return { found, clean };
}

function emitLine(line, streamName) {
  const { found, clean } = redact(line);
  if (!found) {
    originalWrite[streamName](`${line}\n`);
    return;
  }
  appendFileSync(bootstrapFile, `${line}\n`, { mode: 0o600, encoding: "utf8" });
  originalWrite[streamName](`${clean}\n`);
  if (!hinted) {
    hinted = true;
    originalWrite.stderr(
      `[log-redactor] owner 引导链接中的一次性 token 已隐藏；完整内容只在容器内 ${bootstrapFile}（0600），` +
        `请在受控主机上执行 docker exec <容器名> cat ${bootstrapFile} 读取。\n`,
    );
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
    const { found, clean } = redact(line);
    if (found) {
      try {
        appendFileSync(bootstrapFile, `${line}\n`, { mode: 0o600, encoding: "utf8" });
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
