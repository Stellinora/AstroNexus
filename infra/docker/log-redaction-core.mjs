// B6：共享的日志脱敏规则与 0600 原始捕获文件辅助函数。
// log-redactor.mjs（Node --import 预加载）与 log-supervisor.mjs（容器 stdout/stderr 主管）
// 共用同一份规则，避免两条路径的匹配范围漂移。
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_BOOTSTRAP_FILE = "/tmp/astronexus-owner-bootstrap-url";

export function bootstrapFile() {
  return process.env.DSH_OWNER_BOOTSTRAP_FILE || DEFAULT_BOOTSTRAP_FILE;
}

// 匹配范围（有意的保守边界，避免误伤普通日志）：
//   - URL query/fragment：`?token=`、`&token=`、`#token=`、`access_token`、`api_key`、`secret`；
//   - JSON 字符串键值：`"token"`/`"accessToken"`/`"api_key"`/`"secret"`/`"password"` 等；
//   - HTTP 头与日志：`Authorization: Bearer <value>`（任意 `Bearer <value>`）；
//   - 键值对：`token=...`、`api_key=...`、`secret=...`、`password=...`；
//   - 常见密钥前缀：`sk-`、`ghp_`、`github_pat_`、`xox[baprs]-`、`AIza`。
// 值已经替换为 `<redacted>` 时不再匹配，使预加载与主管两层可以幂等叠加。
export const REDACTIONS = [
  // URL query/fragment 中的一次性 token 与常见凭据参数。
  {
    pattern: /([?#&](?:access_)?token=)([A-Za-z0-9._~%+=-]+)/gi,
    replace: (_match, prefix) => `${prefix}<redacted>`,
  },
  {
    pattern: /([?#&](?:api[_-]?key|secret|password)=)([A-Za-z0-9._~%+=-]+)/gi,
    replace: (_match, prefix) => `${prefix}<redacted>`,
  },
  // JSON 字符串键值（token/accessToken/deviceToken/api_key/secret/password 等）。
  {
    pattern:
      /("(?:[A-Za-z0-9_-]*?(?:token|api[_-]?key|secret|password))"\s*:\s*")((?!<redacted>)(?:[^"\\]|\\.)*)(")/gi,
    replace: (_match, prefix, _value, suffix) => `${prefix}<redacted>${suffix}`,
  },
  // HTTP Authorization 头与日志中的 Bearer 凭据。
  {
    pattern: /\b(Bearer\s+)([A-Za-z0-9._~%+/-]+=*)/gi,
    replace: (_match, prefix) => `${prefix}<redacted>`,
  },
  // 普通 key=value 日志（token=、access_token=、api_key=、secret=、password=）。
  {
    pattern:
      /(\b(?:access_?token|token|api[_-]?key|secret|password)\s*=\s*)(?!<redacted>)([^\s"'&,;]+)/gi,
    replace: (_match, prefix) => `${prefix}<redacted>`,
  },
  // 常见 provider/平台密钥前缀，保留前缀便于定位来源。
  {
    pattern: /\b(sk-|ghp_|github_pat_|xox[baprs]-|AIza)([A-Za-z0-9_-]{8,})/g,
    replace: (_match, prefix) => `${prefix}<redacted>`,
  },
];

export function redactLine(line) {
  let found = false;
  let clean = line;
  for (const { pattern, replace } of REDACTIONS) {
    clean = clean.replace(pattern, (...args) => {
      found = true;
      return replace(...args);
    });
  }
  return { found, clean };
}

// 只创建/收紧权限，不截断；重启时的截断由 supervisor 或 entrypoint 负责。这样 DSH
// 子进程即使清洗掉 DSH_* 环境变量，也不会把已经捕获的 owner 引导链接清空。
export function ensureCaptureFile(file = bootstrapFile()) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (!existsSync(file)) writeFileSync(file, "", { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

export function resetCaptureFile(file = bootstrapFile()) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, "", { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

export function captureHint(file = bootstrapFile()) {
  return (
    `[log-redactor] owner 引导链接中的一次性 token 已隐藏；完整内容只在容器内 ${file}（0600），` +
    `请在受控主机上执行 docker exec <容器名> cat ${file} 读取。\n`
  );
}
