/**
 * Client Gateway: the single owner-authenticated door for independent Web and
 * Android clients.
 *
 * The plugin opens a separate HTTP listener, keeps a DSH owner session private,
 * and relays only configured `/api/*` methods, `/_astronexus/*` owner routes,
 * SSE, file routes and allowlisted `/api/remote.mux` streams. It does not serve
 * the DSH Web UI and does not accept device-token or executor traffic.
 *
 * @module @astronexus/dsh-plugin-client-gateway
 */

import { startGateway } from "./lib/server.js";
import { installManagementRoutes } from "./lib/management.js";

/** Stable Loader identity. */
export const name = "astronexus-client-gateway";

/**
 * The gateway needs the DSH Web listener because its owner session is obtained
 * through the Web entry URL. A headless profile must not activate it.
 */
export const inject = ["webServer"];

/**
 * Start the listener and capture the DSH launch token when WebApp announces its
 * entry URL. The token is kept inside the upstream session and is never exposed
 * to a client.
 *
 * @param ctx - DSH plugin context.
 * @param config - gateway row configuration; see CONTRACT.md.
 */
export async function apply(ctx, config = {}) {
  const debug = config?.debug === true;
  const log = (...args) => {
    if (debug) console.error("[astronexus-client-gateway]", ...args);
  };
  // Register the entry-url listener before awaiting the listener startup: DSH Web
  // may announce its launch URL while this plugin is still binding, and a missed
  // event would leave the gateway without an upstream owner session.
  let gateway;
  let pendingEntry;
  if (typeof ctx.on === "function") {
    ctx.on("webserver/entry-url", (baseUrl, entries) => {
      if (gateway === undefined) {
        pendingEntry = { baseUrl, entries };
        return;
      }
      gateway.captureLaunchToken(baseUrl, entries);
    });
  }

  gateway = await startGateway(config, { log });
  if (pendingEntry !== undefined) {
    gateway.captureLaunchToken(pendingEntry.baseUrl, pendingEntry.entries);
    pendingEntry = undefined;
  }

  // The Web UI already has a DSH owner session, so pairing and client-session
  // management can be served same-origin on the DSH Web listener instead of
  // asking the browser for the deployment owner secret. These routes share the
  // Gateway's TokenStore and AuditLog.
  installManagementRoutes(ctx, {
    config: gateway.config,
    tokenStore: gateway.tokenStore,
    audit: gateway.audit,
    gatewayPort: gateway.port,
    pushRegistry: gateway.pushRegistry,
    pushStreams: gateway.pushStreams,
    log,
  });

  if (typeof ctx.provide === "function") {
    // Never expose the resolved config: it contains the token signing secret,
    // owner secret and the private upstream session. The push facade accepts
    // owner-visible event candidates and never exposes registry tokens.
    ctx.provide("astronexusClientGateway", {
      host: gateway.host,
      port: gateway.port,
      close: gateway.close,
      push: {
        enqueue: (event) => gateway.pushOutbox.enqueue(event),
        flush: (options) => gateway.pushOutbox.flush(options),
        observerStatus: () => gateway.pushObserver.status(),
        streamStatus: () => ({
          sessions: gateway.pushStreams.activeSessions(),
          count: gateway.pushStreams.countAll(),
          maxStreamsPerSession: gateway.pushStreams.maxStreamsPerSession,
        }),
        sessionStreamCount: (sessionId) => gateway.pushStreams.count(sessionId),
      },
    });
  }

  if (typeof ctx.effect === "function") {
    ctx.effect(() => () => gateway.close());
  }
}
