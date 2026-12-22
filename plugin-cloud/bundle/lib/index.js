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

export const name = "astronexus-temporary-key";

/** No hard dependency on DSH services: sessions and emit are read optionally. */
export const inject = [];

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
}
