/**
 * Host side of the AstroNexus bundle.
 *
 * Conversation-start hook for temporary API keys: only a new conversation's
 * first `request/header` (`reason: "initial"`) is considered. The decision is
 * pure and fail-closed; this module only records a structured issue request.
 * Actually issuing/revoking keys through the gateway is a later step.
 */
import {
  hasUsableProviderKey,
  planTemporaryApiKey,
  TEMPORARY_API_KEY_ISSUE_REQUEST,
} from "../src/temporary-key/decision.ts";
import {
  collectCloudModelWhitelist,
  isCloudModelAllowed,
} from "@astronexus/dsh-domain/credentials/temporary-api-key.ts";

export const name = "astronexus-temporary-key";

/**
 * Tools and llm are needed for the model_list/model_select tools. Session
 * events and emit remain optional so the temporary-key hook still runs on
 * hosts without them.
 */
export const inject = ["tools", "llm"];

const DEFAULT_CLOUD_PROVIDER = "opencode-go";
const TEXT_BLOCK = "text";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function configuredProviders(providerConfig) {
  if (!isRecord(providerConfig) || !isRecord(providerConfig.providers)) return [];
  return Object.keys(providerConfig.providers);
}

function whitelistForProvider(providerConfig, provider) {
  if (!isRecord(providerConfig) || !isRecord(providerConfig.providers)) return new Set();
  const row = providerConfig.providers[provider];
  if (!isRecord(row)) return new Set();
  // Reuse the domain helper so the tool and the temporary-key decision share
  // exactly one definition of the cloud model whitelist.
  return collectCloudModelWhitelist({ providers: { [provider]: row } });
}

function objectSchema(properties, required) {
  return { type: "object", properties, required, additionalProperties: false };
}

function renderText(value) {
  return [{ type: TEXT_BLOCK, text: JSON.stringify(value, null, 2) }];
}

const modelRefSchema = () =>
  objectSchema({ provider: { type: "string" }, model: { type: "string" } }, ["provider", "model"]);

function modelListTool(providerConfig) {
  return {
    name: "model_list",
    description:
      "List cloud models available to this conversation as provider/model pairs. Call this before model_select to get valid model ids.",
    parameters: {
      type: "object",
      properties: {
        provider: {
          type: "string",
          description: "Optional provider route; omit to list every configured cloud provider.",
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          items: {
            type: "array",
            items: objectSchema({ provider: { type: "string" }, model: { type: "string" } }, [
              "provider",
              "model",
            ]),
          },
        },
        ["items"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args = {}) => {
      const requestedProvider = nonEmptyString(args?.provider);
      const providers = configuredProviders(providerConfig);
      if (requestedProvider !== undefined && !providers.includes(requestedProvider)) {
        throw new Error(
          `Unknown cloud provider "${requestedProvider}". Available providers: ${
            providers.join(", ") || "(none)"
          }. Call model_list without a provider to see available models.`,
        );
      }
      const selectedProviders =
        requestedProvider === undefined ? providers : [requestedProvider];
      const items = [];
      for (const provider of selectedProviders) {
        const models = [...whitelistForProvider(providerConfig, provider)].sort();
        for (const model of models) items.push({ provider, model });
      }
      if (items.length === 0) {
        throw new Error(
          "No cloud models are configured for this deployment; model_select cannot switch models.",
        );
      }
      return { items };
    },
  };
}

function modelSelectTool(ctx, providerConfig) {
  return {
    name: "model_select",
    description:
      "Switch the current conversation to a cloud model. Use model_list first to find valid provider/model ids. The selection applies from the next model step and does not change the global default model.",
    parameters: {
      type: "object",
      properties: {
        model: {
          type: "string",
          description: "Model id from model_list.",
        },
        provider: {
          type: "string",
          description: `Optional provider route; defaults to "${DEFAULT_CLOUD_PROVIDER}".`,
        },
      },
      required: ["model"],
      additionalProperties: false,
    },
    output: {
      schema: objectSchema(
        {
          selected: modelRefSchema(),
          current: modelRefSchema(),
          message: { type: "string" },
        },
        ["selected", "current", "message"],
      ),
      render: (_args, value) => renderText(value),
    },
    execute: async (args = {}, exec = {}) => {
      const model = nonEmptyString(args?.model);
      const provider = nonEmptyString(args?.provider) ?? DEFAULT_CLOUD_PROVIDER;
      if (model === undefined) {
        throw new Error('model_select requires a non-empty "model" id. Call model_list first.');
      }
      const providers = configuredProviders(providerConfig);
      if (!providers.includes(provider)) {
        throw new Error(
          `Cannot switch model: provider "${provider}" is not configured for this deployment. Available providers: ${
            providers.join(", ") || "(none)"
          }. Call model_list to see available provider/model pairs.`,
        );
      }
      if (!isCloudModelAllowed(model, { providers: { [provider]: providerConfig.providers[provider] } })) {
        const available = [...whitelistForProvider(providerConfig, provider)].sort();
        throw new Error(
          `Cannot switch model: "${provider}/${model}" is not in the cloud model whitelist. Available ${provider} models: ${
            available.join(", ") || "(none)"
          }. Call model_list to confirm the exact id.`,
        );
      }
      const llm = ctx?.llm;
      if (
        !llm ||
        typeof llm.isModelInCatalog !== "function" ||
        typeof llm.resolveCallConfig !== "function"
      ) {
        throw new Error("Cannot switch model: the llm service is unavailable in this host.");
      }
      const inCatalog = await llm.isModelInCatalog(provider, model);
      if (!inCatalog) {
        throw new Error(
          `Cannot switch model: "${provider}/${model}" is not advertised by the provider catalog. Call model_list to see available models.`,
        );
      }
      const selected = { provider, model };
      await llm.resolveCallConfig(selected);

      const modelApi = exec?.agent?.model;
      if (!modelApi || typeof modelApi.select !== "function") {
        throw new Error(
          "Cannot switch model: no active conversation agent is available (exec.agent.model.select is missing).",
        );
      }
      modelApi.select(selected);
      const currentRaw =
        typeof modelApi.current === "function" ? modelApi.current() : selected;
      const current = {
        provider: nonEmptyString(currentRaw?.provider) ?? provider,
        model: nonEmptyString(currentRaw?.model) ?? model,
      };
      return {
        selected: { ...selected },
        current,
        message: `Selected ${provider}/${model} for this conversation. The switch takes effect on the next model step and does not change the global default model.`,
      };
    },
  };
}

export function apply(ctx, config = {}) {
  const providerConfig = config?.temporaryApiKey ?? {};
  const seenSessions = new Set();

  const recordRefusal = (sessionId, reason, provider, model) => {
    try {
      console.info(
        "[astronexus-temporary-key] not issuing",
        JSON.stringify({ sessionId, reason, provider, model }),
      );
    } catch {
      // Logging must never destabilize the session feed.
    }
  };

  const recordRequest = (request) => {
    try {
      if (typeof config?.onIssueRequest === "function") {
        config.onIssueRequest(request);
      }
    } catch {
      // A callback failure must not destabilize the session feed.
    }
    try {
      if (typeof ctx?.emit === "function") {
        ctx.emit(TEMPORARY_API_KEY_ISSUE_REQUEST, request);
      }
    } catch {
      // The event may not be declared on this host; the structured log still stands.
    }
    try {
      console.info("[astronexus-temporary-key] issue request", JSON.stringify(request));
    } catch {
      // Logging must never destabilize the session feed.
    }
  };

  const onSessionEvent = (session, event) => {
    try {
      // Only the first request of a conversation is "conversation start".
      if (!event || event.type !== "request/header") return;
      if (event.data?.reason !== "initial") return;
      const sessionId = typeof session?.id === "string" ? session.id : "";
      if (sessionId === "" || seenSessions.has(sessionId)) return;
      seenSessions.add(sessionId);

      const call = event.data?.header?.config;
      const provider = call?.provider;
      const model = call?.model;
      const hasUsableKey = hasUsableProviderKey(provider, providerConfig);
      const plan = planTemporaryApiKey({
        sessionId,
        provider,
        model,
        providerConfig,
        hasUsableKey,
      });
      if (plan.issue) {
        recordRequest(plan.request);
      } else {
        recordRefusal(sessionId, plan.reason, provider, model);
      }
    } catch {
      // Fail closed: a malformed event or config never issues a key.
    }
  };

  if (ctx && typeof ctx.on === "function") {
    const register = () => ctx.on("session/event", onSessionEvent);
    try {
      if (typeof ctx.effect === "function") {
        ctx.effect(register);
      } else {
        register();
      }
    } catch {
      // Hosts without session events still run the bundle's other duties.
    }
  }

  // Model-selection tools: registered only when the tools service is mounted.
  // Injection ensures they exist on the cloud host; this guard keeps the
  // temporary-key hook working in lightweight test hosts.
  if (ctx && typeof ctx.tools?.register === "function") {
    const registerTool = (tool) => {
      try {
        if (typeof ctx.effect === "function") {
          ctx.effect(() => ctx.tools.register(tool));
        } else {
          ctx.tools.register(tool);
        }
      } catch {
        // Tool registration must never destabilize the temporary-key hook.
      }
    };
    registerTool(modelListTool(providerConfig));
    registerTool(modelSelectTool(ctx, providerConfig));
  }
}
