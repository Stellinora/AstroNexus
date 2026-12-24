/**
 * 任务级临时模型 API key 的内存注册表。
 *
 * 只驻留内存，不写 credentials、不写 profile、不落盘；每个任务一个 sessionId，
 * 任务结束（成功/失败/取消）立即注销。设备侧 llm-pi-ai 的 0002 补丁会在
 * `resolveApiKey(provider, profile, sessionId)` 时优先查询
 * `ctx.get('astronexusGateway').temporaryKeys.resolveForSession(sessionId, provider)`。
 */
export function createTemporaryKeyRegistry({ now = Date.now } = {}) {
  const entries = new Map();

  function resolveForSession(sessionId, provider) {
    if (typeof sessionId !== "string" || sessionId === "") return undefined;
    const entry = entries.get(sessionId);
    if (entry === undefined) return undefined;
    if (typeof entry.expiresAt === "number" && Number.isFinite(entry.expiresAt) && entry.expiresAt <= now()) {
      entries.delete(sessionId);
      return undefined;
    }
    if (
      typeof entry.provider === "string" && entry.provider !== ""
      && typeof provider === "string" && provider !== ""
      && entry.provider !== provider
    ) {
      return undefined;
    }
    return {
      apiKey: entry.apiKey,
      ...(entry.keyId === undefined ? {} : { keyId: entry.keyId }),
      ...(entry.expiresAt === undefined ? {} : { expiresAt: entry.expiresAt }),
      ...(entry.provider === undefined ? {} : { provider: entry.provider }),
    };
  }

  function register(sessionId, entry) {
    if (typeof sessionId !== "string" || sessionId === "") return () => {};
    if (entry === null || typeof entry !== "object" || typeof entry.apiKey !== "string" || entry.apiKey === "") {
      return () => {};
    }
    const record = { ...entry };
    entries.set(sessionId, record);
    return () => {
      if (entries.get(sessionId) === record) entries.delete(sessionId);
    };
  }

  function clear() {
    entries.clear();
  }

  return {
    register,
    clear,
    resolveForSession,
    service: { temporaryKeys: { resolveForSession } },
  };
}
