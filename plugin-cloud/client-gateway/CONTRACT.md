# Client Gateway contract (Cloud 0.3.0-alpha.1)

This package is the separate-listener front door for independent `client-ui` and Android.
It is not mounted by the current Docker image or profile; the wiring steps are at the end.

## Listener surface

| Surface | Behavior |
| --- | --- |
| `POST /client/auth/login` | Exchange a DSH launch token or the configured owner bootstrap secret for gateway tokens. |
| `POST /client/auth/refresh` | Rotate the gateway refresh token and issue a new access token. |
| `POST /client/auth/logout` | Revoke one session, or every session with `{ "all": true }`. |
| `GET /client/auth/me` | Return the authenticated owner and token expiry. |
| `/api/<endpoint>` | Relay an allowlisted DSH Web RPC method or exact file route. |
| `/_astronexus/<route>` | Relay an allowlisted owner route (including SSE and exports). |
| `WS /api/remote.mux` | Relay the DSH Remote mux, enforcing the RPC allowlist on every `open` frame. |

Everything else is `404`. The gateway never serves the DSH Web UI and never forwards an
unauthenticated request.

## Configuration

Required fields fail activation when missing or malformed. `allowedOrigins: []` is valid and
means "native bearer clients only".

```yaml
- id: astronexus-client-gateway
  name: '@astronexus/dsh-plugin-client-gateway'
  config:
    bind:
      host: 0.0.0.0
      port: 3090
    upstream:
      protocol: http          # http | https
      host: 127.0.0.1
      port: 3080
      # Optional fail-closed bootstrap. Prefer the env field.
      launchTokenEnv: CLIENT_GATEWAY_DSH_LAUNCH_TOKEN
      # The cloud image writes the signed entry URL here after the Web listener starts.
      launchTokenFile: /tmp/astronexus-owner-bootstrap-url
      # ownerCookieEnv: CLIENT_GATEWAY_DSH_OWNER_COOKIE
      # rejectUnauthorized: true
      # caFile: /etc/ssl/private/dsh-ca.pem
    ownerAuth:
      secretEnv: CLIENT_GATEWAY_OWNER_SECRET
      allowLaunchToken: true  # default false
    token:
      signingSecretEnv: CLIENT_GATEWAY_TOKEN_SECRET
      accessTtlSeconds: 900
      refreshTtlSeconds: 2592000
    cookies:
      secure: true
      sameSite: Strict        # Strict | Lax | None; None requires secure: true
    allowedHosts:
      - gateway.example.com
      - 127.0.0.1:3090
    allowedOrigins:
      - https://client.example.com
    rpcAllowlist:
      - session/list
      - session/uploadFileBinary
      - file
      - $events
      - $events/result
    ownerRouteAllowlist:
      - sessions/*
      - devices/*
      - tasks/*
      - memory/*
      - permissions/*
      - domains/*
      - brand
      - brand/asset/*
    rateLimit:
      windowMs: 60000
      maxRequests: 600
      authWindowMs: 60000
      authMaxRequests: 20
      wsMaxConnections: 32
    ws:
      maxFrameBytes: 8388608
      maxMessageBytes: 8388608
    audit:
      path: /var/lib/astronexus/client-gateway/audit.jsonl
    state:
      path: /var/lib/astronexus/client-gateway/state.json
```

### Environment fallbacks

The row can omit these values in favor of process environment:

| Config | Environment |
| --- | --- |
| `bind.host` / `bind.port` | `CLIENT_GATEWAY_HOST` / `CLIENT_GATEWAY_PORT` |
| `upstream.host` / `port` / `protocol` | `CLIENT_GATEWAY_UPSTREAM_HOST` / `_PORT` / `_PROTOCOL` |
| `allowedHosts` / `allowedOrigins` | `CLIENT_GATEWAY_ALLOWED_HOSTS` / `_ORIGINS` (comma-separated) |
| `rpcAllowlist` / `ownerRouteAllowlist` | `CLIENT_GATEWAY_RPC_ALLOWLIST` / `_OWNER_ROUTE_ALLOWLIST` (comma-separated) |
| `ownerAuth.secret` | `CLIENT_GATEWAY_OWNER_SECRET` |
| `token.signingSecret` | `CLIENT_GATEWAY_TOKEN_SECRET` |
| `upstream.launchToken` | `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN` |
| `upstream.launchTokenFile` | `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN_FILE` |
| `upstream.ownerCookie` | `CLIENT_GATEWAY_DSH_OWNER_COOKIE` |
| `audit.path` / `state.path` | `CLIENT_GATEWAY_AUDIT_PATH` / `_STATE_PATH` |

Explicit `*Env` fields name the variable to read. Secret values must be at least 32 bytes for
the token signing secret and at least 16 bytes for the owner bootstrap secret.

### Allowlist grammar

- Entries are relative to the relayed prefix (`session/list` for `/api/session/list`,
  `devices/*` for `/_astronexus/devices/*`).
- `*` matches any run of characters. An entry with no literal character (`*`, `**`) is
  rejected; the gateway cannot be configured into an open proxy by a typo.
- `executor`, `executor/*`, `device`, `device/*`, `device-token*` and `device-protocol*`
  are denied even when a configured pattern would match them.
- `/api/remote.mux` is accepted only as a WebSocket upgrade. Its `open` frames use the same
  RPC allowlist; `$events/result` is not a valid stream endpoint.
- `allowedHosts` entries are bare `host[:port]`; a port-less entry matches that hostname on
  any port. `allowedOrigins` entries are exact `http(s)` origins.

## Auth contract

### `POST /client/auth/login`

Request (`Content-Type: application/json`), exactly one field:

```json
{ "launchToken": "<DSH launch token>" }
```

or

```json
{ "ownerSecret": "<configured bootstrap secret>" }
```

Success `200`:

```json
{
  "ok": true,
  "tokenType": "Bearer",
  "accessToken": "<compact HMAC token>",
  "refreshToken": "agw_rt_<opaque>",
  "expiresIn": 900,
  "refreshExpiresIn": 2592000,
  "csrfToken": "<double-submit token>",
  "owner": { "id": "owner" }
}
```

The response also sets:

- `astronexus_gw_access`: HttpOnly access-token cookie.
- `astronexus_gw_refresh`: HttpOnly refresh-token cookie.
- `astronexus_gw_csrf`: readable double-submit CSRF cookie.

All three use `Path=/`, the configured `SameSite`, and `Secure` when configured. Android may
ignore the cookies and use the body tokens as bearer credentials.

### `POST /client/auth/refresh`

Request body `{ "refreshToken": "..." }`, or omit it and use the refresh cookie. The body form
needs no CSRF; the cookie form requires an allowed `Origin` and
`x-astronexus-csrf` matching the CSRF cookie. The refresh token is rotated; the consumed token
is rejected.

### `POST /client/auth/logout`

Requires a valid access token or refresh token. Optional body:

```json
{ "refreshToken": "...", "all": false }
```

The cookie form requires an allowed `Origin` and matching CSRF. `all: true` increments the
gateway epoch and revokes every refresh token and access token. The response clears the three
cookies and returns `{ "ok": true, "revoked": true }`.

### `GET /client/auth/me`

Bearer or cookie access. Response:

```json
{
  "ok": true,
  "owner": { "id": "owner" },
  "auth": "bearer",
  "expiresAt": 1798512088000,
  "scopes": ["owner"]
}
```

### Token model

- Access: compact `HS256` token (`iss=astronexus-client-gateway`, `aud=astronexus-client`,
  `sub=owner`, `typ=access`), 15-minute default, revocable by `jti`.
- Refresh: opaque `agw_rt_` token, 30-day default, stored only as a SHA-256 hash. Rotation
  revokes the old hash.
- Revocations and the global epoch are persisted in `state.path` (mode `0600`), so they survive
  a gateway restart.
- Rotating `token.signingSecret` invalidates existing access signatures and, through the state
  fingerprint, discards every refresh token.
- The gateway token is unrelated to the DSH owner cookie. The gateway never signs it, returns
  it to a client, logs it, or forwards it to any client.

## DSH owner session

The gateway needs a DSH owner session for upstream calls. It obtains it as follows:

1. DSH Web's `webserver/entry-url` event contributes a signed `dsh web` entry whose URL carries
   the process-scoped launch token. The plugin listens for this event and keeps the token
   privately.
2. It sends `GET /?token=<launchToken>` to the configured upstream with the upstream `Host`
   authority.
3. DSH answers `303` with `Set-Cookie: dsh-auth-<hash>=...`. The gateway parses and holds that
   Cookie privately. It never uses the `/connect` v2 API credential: closing that credential's
   `/api/remote.mux` socket revokes it, which is unsuitable for a long-lived relay.
4. The held Cookie is sent as the upstream `Cookie` header. A client's Cookie, Authorization,
   Origin and CSRF headers are never forwarded.
5. On upstream `401`, GET/HEAD requests re-exchange the retained launch token and retry once.
   Body-carrying requests (RPC POST, uploads) are not retried.

Fail-closed bootstrap: if the event cannot be observed, configure
`upstream.launchToken`/`upstream.launchTokenEnv` or `upstream.ownerCookie`/
`upstream.ownerCookieEnv`. With no usable bootstrap the login, relay and mux answer `503`.

## Relay contract

- Request path is the original `/api/<endpoint>` or `/_astronexus/<route>` plus its query.
  Paths containing `..`, `//`, backslashes, NUL or encoded separators are rejected.
- Request bodies stream upstream. File uploads are not buffered or resized.
- Upstream request headers: `Host` becomes the upstream authority; `Cookie` becomes the
  private DSH owner Cookie. Client `Authorization`, `Cookie`, `Origin`, `Referer`,
  `Sec-Fetch-*`, `X-Forwarded-*`, `Proxy-*` and `x-astronexus-csrf` are stripped.
- Upstream response: `Set-Cookie`, `WWW-Authenticate`, hop-by-hop and upstream CORS headers are
  stripped. Status, content type, content disposition and body/stream are preserved.
- SSE (`text/event-stream`) is flushed immediately, with `Cache-Control: no-cache,
  no-transform` and `X-Accel-Buffering: no`.
- File routes use the same allowlist: `/api/file` (`file`), `/api/session/uploadFileBinary`
  (`session/uploadFileBinary`), and exports such as `/_astronexus/sessions/export`
  (`sessions/*`).
- Upstream `401` after the retry becomes `502 gateway/upstream-unauthorized`; no upstream body
  or Cookie is returned. Unexpected failures become safe `5xx` envelopes.

### WebSocket mux

- Only `GET /api/remote.mux` with `Upgrade: websocket`, version 13 and a valid 16-byte key.
- Cookie-authenticated upgrades require an allowed `Origin`; bearer upgrades may omit it.
- The gateway opens the upstream mux with the private Cookie, offers no extensions or
  subprotocol, and verifies `Sec-WebSocket-Accept`.
- Client text frames are parsed and forwarded unchanged after policy checks:
  - `open`: endpoint must match `rpcAllowlist`; `$events/result` is refused.
  - `item` / `end` / `cancel`: must reference a stream opened on this socket.
  - Fragmented messages are reassembled before validation. Binary frames are refused.
  - Oversized frames/messages close with `1009`; policy failures close with `1008`.
- Upstream frames pass through unchanged. No client `Authorization`/`Cookie`/`Origin` is sent
  upstream.

## Browser and Android policy

- Every request must pass the `Host` allowlist.
- If an `Origin` is present it must exactly match `allowedOrigins`; `null` and wildcards are
  rejected.
- Cookie-authenticated unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) and cookie mux
  upgrades require an allowed `Origin`; unsafe cookie requests also require the CSRF header.
- Bearer requests are not CSRF-protected and may omit `Origin`; an attached `Origin` still
  has to be allowed.
- CORS preflight is answered only for an allowed origin and advertises
  `Authorization`, `Content-Type` and `x-astronexus-csrf`.
- Allowed-origin responses expose `Content-Disposition`, `Content-Type`,
  `Content-Length` and `Retry-After` so file exports and rate-limit retries are readable.
- For a cross-site independent Web client, use `cookies.sameSite: None` with
  `cookies.secure: true`; otherwise the browser will not send the gateway cookies.

## Rate limits, audit and errors

- General budget per socket address per `windowMs`; a stricter budget for login/refresh per
  `authWindowMs`; concurrent mux sockets per address capped by `wsMaxConnections`.
  Exceeding any returns `429` with `Retry-After` where applicable.
- Audit is JSONL at `audit.path`: `auth.*`, `relay.forward`, `relay.denied`, `relay.error`,
  `request.denied`, `request.error`, `rate.limit`, `ws.open`, `ws.close`, `ws.denied`.
  Entries contain decision metadata only; tokens, cookies, owner secrets and launch tokens are
  never written.
- Errors use `{ "ok": false, "error": { "code": "gateway/...", "message": "..." } }` with a
  safe message. No stack, upstream Cookie or secret is included.

## Known gaps and deferred work

- No owner pairing page/QR, client list, per-client identity, per-client scopes or elevation;
  those are alpha.2/alpha.3.
- All independent clients share the gateway's single DSH owner session/Peer. DSH Device Hub
  sees the gateway as one browser login. `$events` streams from different clients are separate
  DSH event clients, but any connected owner client can answer a forwarded waterfall.
- A DSH Web logout or Device Hub revocation of the gateway's browser login does not by itself
  revoke gateway clients: while the retained launch token is valid the gateway can exchange it
  again. Revoke gateway sessions with `/client/auth/logout` (`all: true`), rotate the token
  signing secret, or remove the launch token/bootstrap and restart.
- Launch-token capture depends on `webserver/entry-url` being emitted. DSH WebApp emits it when
  `printUrl` or `openBrowser` is enabled (both default true) and after the Loader settles. A
  plugin that activates after that emission, or a WebApp with both disabled, needs the
  configured bootstrap token/Cookie.
- DSH 0.3.0-rc.4 exposes no public service to read the launch token or obtain an owner Cookie
  for another listener. The gateway uses the supported root token exchange; it does not read
  DSH's private credential store.
- The DSH Cookie is authority-bound and expires (default 30 days). After a DSH restart the
  launch token changes: capture the new entry URL or update the bootstrap configuration.
- No stable API translation layer; clients receive native DSH RPC/mux semantics.
- No TLS termination in the gateway. Run it behind TLS or on a trusted network; set
  `cookies.secure` for HTTPS.
- Rate-limit counters are in-memory and reset on restart.
- Rate limits key on the TCP peer address (`req.socket.remoteAddress`). Behind a reverse
  proxy all clients may share the proxy address; use proxy-level limits or add trusted
  forwarding-address support later.
- Runtime audit write failures are logged but do not fail an already-decided request; the
  audit directory is created and checked at activation.

## Minimal wiring for the follow-up

This package is intentionally not wired into Docker, profiles or release metadata.

1. Add `plugin-cloud/client-gateway` to the workspace install (root or the web profile) so
   `@astronexus/dsh-plugin-client-gateway` resolves. In the image, copy the directory, symlink
   `/opt/astronexus/node_modules/@astronexus/dsh-plugin-client-gateway -> ../../client-gateway`,
   and run `dsh plugin --profile astronexus-web add /opt/astronexus/client-gateway`.
2. Add one row to the Web profile (for example `plugin-cloud/web-bundle/cordis.patch.yml`):
   `id: astronexus-client-gateway`, `name: '@astronexus/dsh-plugin-client-gateway'`, with the
   config above. Mount it only in the Web profile: `inject = ["webServer"]` keeps it off
   headless and worker profiles. Place it after the DSH WebApp/auth-token rows so the
   `webserver/entry-url` listener sees the signed entry.
3. Expose the gateway port (for example `3090`) in the image/container and route it through
   the deployment's TLS proxy. The upstream DSH port remains `3080`.
4. Provide secrets through the environment names above; never put the DSH launch token,
   owner secret or token signing secret in the patch file.
5. Add `plugin-cloud/client-gateway/tests/*.test.js` to the root test/CI command. Run
   `pnpm run typecheck`, `pnpm run guard` and the targeted tests after wiring.
