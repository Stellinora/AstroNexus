/**
 * 记录本次运行中见过的原始秘密（配对码、新旧 device token），在文本离开插件前统一替换。
 *
 * 这不是安全边界，而是防线：配置、日志和状态接口都不应主动携带这些值；如果云端错误
 * 消息或第三方异常里意外带回了它们，redact() 会把已知值擦掉。
 */
export function createRedactor() {
  /** @type {Set<string>} */
  const secrets = new Set();

  return {
    /** 记住一个原始秘密；空值忽略。 */
    remember(value) {
      if (typeof value === "string" && value !== "") secrets.add(value);
    },
    /** 擦除所有已知秘密；最长优先，避免短值先替换后破坏长值。 */
    redact(value) {
      let text = String(value ?? "");
      for (const secret of [...secrets].sort((left, right) => right.length - left.length)) {
        if (secret === "") continue;
        text = text.split(secret).join("[redacted]");
      }
      return text;
    },
  };
}
