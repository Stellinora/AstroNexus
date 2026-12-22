/**
 * Pure policy helpers for temporary API key issuance.
 *
 * The cloud model whitelist is derived strictly from the cloud provider
 * configuration (`providers.<name>.models`). Anything missing, malformed, or
 * empty yields an empty whitelist: callers must fail closed and refuse the
 * model rather than assuming the cloud can serve it.
 */

export const SINGLE_CONVERSATION = "SINGLE_CONVERSATION" as const;

export type TemporaryApiKeyTtl = typeof SINGLE_CONVERSATION;

export interface TemporaryApiKeyDecision {
  issue: boolean;
  ttl: TemporaryApiKeyTtl;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extract the set of model ids the cloud provider configuration can serve.
 * Missing or malformed configuration produces an empty set (fail closed).
 */
export function collectCloudModelWhitelist(providerConfig: unknown): ReadonlySet<string> {
  const allowed = new Set<string>();
  if (!isRecord(providerConfig) || !isRecord(providerConfig.providers)) {
    return allowed;
  }

  for (const provider of Object.values(providerConfig.providers)) {
    if (!isRecord(provider) || !Array.isArray(provider.models)) {
      continue;
    }
    for (const model of provider.models) {
      const id = typeof model === "string" ? model : isRecord(model) && typeof model.id === "string" ? model.id : undefined;
      const trimmed = id?.trim();
      if (trimmed) {
        allowed.add(trimmed);
      }
    }
  }
  return allowed;
}

/**
 * Check whether a model id is in the cloud provider whitelist.
 * Fail closed: unavailable/empty config or a blank/unknown id returns false.
 */
export function isCloudModelAllowed(modelId: unknown, providerConfig: unknown): boolean {
  if (typeof modelId !== "string") {
    return false;
  }
  const trimmed = modelId.trim();
  if (!trimmed) {
    return false;
  }
  return collectCloudModelWhitelist(providerConfig).has(trimmed);
}

/**
 * Decide whether a new conversation needs a temporary API key.
 * Only a conversation with no usable key gets one; the TTL is always
 * single-conversation.
 */
export function decideTemporaryApiKey(hasUsableKey: boolean): TemporaryApiKeyDecision {
  return {
    issue: !hasUsableKey,
    ttl: SINGLE_CONVERSATION,
  };
}
