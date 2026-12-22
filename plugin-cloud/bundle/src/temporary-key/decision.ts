/**
 * Decision layer for single-conversation temporary API keys.
 *
 * This module only decides and describes a request; it never talks to the
 * gateway and never mints or sends a key. The transport side (gateway issue
 * protocol, revocation) is a separate step.
 */
import {
  collectCloudModelWhitelist,
  decideTemporaryApiKey,
  isCloudModelAllowed,
  type TemporaryApiKeyTtl,
} from "@astronexus/dsh-domain/credentials/temporary-api-key.ts";

export const TEMPORARY_API_KEY_ISSUE_REQUEST = "temporary-api-key/issue-request" as const;

export interface TemporaryApiKeyIssueRequest {
  readonly kind: typeof TEMPORARY_API_KEY_ISSUE_REQUEST;
  readonly sessionId: string;
  readonly provider: string;
  readonly model: string;
  readonly ttl: TemporaryApiKeyTtl;
  readonly reason: "no-usable-key";
}

export type TemporaryApiKeyPlan =
  | { readonly issue: true; readonly request: TemporaryApiKeyIssueRequest }
  | {
      readonly issue: false;
      readonly reason:
        | "already-has-usable-key"
        | "whitelist-empty"
        | "model-not-allowed"
        | "missing-session-or-provider";
    };

export interface TemporaryApiKeyPlanInput {
  readonly sessionId: unknown;
  readonly provider: unknown;
  readonly model: unknown;
  readonly providerConfig: unknown;
  readonly hasUsableKey: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Whether the host already has a usable provider key for the selected route.
 * Fail closed: missing config, missing `apiKeyEnv`, or an unset/blank variable
 * all mean "no usable key".
 */
export function hasUsableProviderKey(
  provider: unknown,
  providerConfig: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const route = nonEmptyString(provider);
  if (route === undefined) return false;
  if (!isRecord(providerConfig) || !isRecord(providerConfig.providers)) return false;
  const row = providerConfig.providers[route];
  if (!isRecord(row)) return false;
  const envName = nonEmptyString(row.apiKeyEnv);
  if (envName === undefined) return false;
  const value = env[envName];
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Decide the temporary key outcome for the start of one conversation.
 *
 * Order matters: an existing usable key suppresses issuance entirely; an empty
 * whitelist refuses before any model check; only otherwise does the single
 * conversation decision run, and only for an allowed model.
 */
export function planTemporaryApiKey(input: TemporaryApiKeyPlanInput): TemporaryApiKeyPlan {
  if (input.hasUsableKey) {
    return { issue: false, reason: "already-has-usable-key" };
  }

  const whitelist = collectCloudModelWhitelist(input.providerConfig);
  if (whitelist.size === 0) {
    return { issue: false, reason: "whitelist-empty" };
  }
  if (!isCloudModelAllowed(input.model, input.providerConfig)) {
    return { issue: false, reason: "model-not-allowed" };
  }

  const sessionId = nonEmptyString(input.sessionId);
  const provider = nonEmptyString(input.provider);
  const model = nonEmptyString(input.model);
  if (sessionId === undefined || provider === undefined || model === undefined) {
    return { issue: false, reason: "missing-session-or-provider" };
  }

  const decision = decideTemporaryApiKey(input.hasUsableKey);
  if (!decision.issue) {
    return { issue: false, reason: "already-has-usable-key" };
  }
  return {
    issue: true,
    request: {
      kind: TEMPORARY_API_KEY_ISSUE_REQUEST,
      sessionId,
      provider,
      model,
      ttl: decision.ttl,
      reason: "no-usable-key",
    },
  };
}
