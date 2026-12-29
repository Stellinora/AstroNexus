# Client Gateway contract (Cloud 0.3.0-alpha.5)

This package is the separate-listener front door for independent `client-ui` and Android.
It is not mounted by the current Docker image or profile; the wiring steps are at the end.

## Listener surface

| Surface | Behavior |
| --- | --- |
| `POST /client/auth/login` | Exchange a DSH launch token, the configured owner bootstrap secret, or an owner-created pairing code for gateway tokens. Returns `sessionId` and `scopes`; ownerSecret/launchToken logins are `["owner"]`, pairing logins inherit the code scopes. |
| `POST /client/auth/refresh` | Rotate the gateway refresh token and issue a new access token. Keeps the same session and base scopes; does not accept client-supplied scopes. |
| `POST /client/auth/logout` | Revoke one session (any authenticated session), or every session with `{ "all": true }` (owner only). |
| `GET /client/auth/me` | Return the authenticated owner, token expiry, `sessionId`, effective `scopes` and `elevations`. |
| `POST /client/auth/pairing` | Owner-scope only: create a short-lived, single-use pairing code with optional `scopes`/`label`. Defaults to the configured safe default (`["chat"]`). |
| `GET /client/auth/pairing` | Owner-scope only: list pairing-code metadata (including scopes/label) without the code. |
| `POST /client/auth/pairing/revoke` | Owner-scope only: revoke one pairing code by `id` (also `DELETE /client/auth/pairing/<id>`). |
| `GET /client/auth/sessions` | Admin- or owner-scope: list gateway sessions and metadata (including scopes/label) without tokens. |
| `POST /client/auth/sessions/revoke` | Admin- or owner-scope: revoke one non-owner session by `id`; admin cannot revoke an owner-scoped session. `{ "all": true }` is owner only (also `DELETE /client/auth/sessions/<id>`). |
| `POST /client/auth/sessions/scopes` | Owner-scope only: set a session's base scopes. The change applies immediately to existing access tokens and mux opens. |
| `POST /client/push/register` | Any authenticated gateway session: register or refresh an FCM device token for the current session. No extra scope. |
| `POST /client/push/unregister` | Any authenticated gateway session: remove one subscription by id/token, or all subscriptions for the current session. |
| `GET /client/push/subscriptions` | Any authenticated gateway session: list subscription metadata for the current session without tokens or hashes. |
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
    pairing:
      ttlSeconds: 300
      defaultScopes: [chat]        # non-empty safe scopes; owner and high-risk scopes are rejected
      # Optional exact http(s) origin placed in the QR payload. When omitted,
      # the validated request Host is used with https when cookies.secure is true.
      # gatewayUrl: https://gateway.example.com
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
    push:
      ttlSeconds: 2592000             # subscription TTL; refreshed by register
      maxSubscriptionsPerSession: 8   # active FCM tokens per gateway session
      fcm:
        # Server-side only. The file is a service-account JSON document; its
        # contents are never read from the plugin row, a client or the repo.
        credentialsFile: /run/secrets/fcm-service-account.json
        # projectId: astronexus-firebase   # optional when the file has project_id
    audit:
      path: /var/lib/astronexus/client-gateway/audit.jsonl
    state:
      path: /var/lib/astronexus/client-gateway/state.json
    elevation:
      enabled: false               # alpha.5 has no elevation API; true fails activation
      requestTtlSeconds: 600
      grantTtlSeconds: 900
      maxGrantTtlSeconds: 3600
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
| `pairing.ttlSeconds` / `pairing.gatewayUrl` / `pairing.defaultScopes` | `CLIENT_GATEWAY_PAIRING_TTL_SECONDS` / `CLIENT_GATEWAY_PAIRING_GATEWAY_URL` / `CLIENT_GATEWAY_PAIRING_DEFAULT_SCOPES` |
| `upstream.launchToken` | `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN` |
| `upstream.launchTokenFile` | `CLIENT_GATEWAY_DSH_LAUNCH_TOKEN_FILE` |
| `upstream.ownerCookie` | `CLIENT_GATEWAY_DSH_OWNER_COOKIE` |
| `push.ttlSeconds` / `push.maxSubscriptionsPerSession` | `CLIENT_GATEWAY_PUSH_TTL_SECONDS` / `CLIENT_GATEWAY_PUSH_MAX_SUBSCRIPTIONS_PER_SESSION` |
| `push.fcm.credentialsFile` / `push.fcm.projectId` | `CLIENT_GATEWAY_FCM_CREDENTIALS_FILE` / `CLIENT_GATEWAY_FCM_PROJECT_ID` |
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

## Scopes and enforcement

Scopes are capability labels, not per-session or per-workspace resource ACLs. The catalog and
static mapping live in `lib/scopes.js` and are mirrored into `rpc-manifest.json`
(`scopes`, `rpc.scopes`, `rpc.ownerOnly`, `ownerRoutes.scopes`). A request is admitted only when
the deployment allowlist matches **and** the code scope map grants one of the required scopes.
`owner` is the legacy wildcard. Unmapped endpoints are owner-only; `executor/*` and device traffic
remain permanently denied.

- Session and pairing scopes are persisted. Legacy tokens, sessions and pairing codes without
  scopes behave as `["owner"]`.
- Authorization uses the live session scopes. Access-token scopes are a display/audit snapshot.
  Session scope changes and revocation take effect immediately for HTTP relay and every mux `open`.
- `ownerSecret` and `launchToken` logins are owner. A new pairing code defaults to the configured
  safe default (`["chat"]`); only owner can create pairing codes, and an owner-scoped code must be
  exactly `["owner"]`.
- Login and refresh reject a client-supplied `scopes` field with `400 gateway/scope-not-requestable`.
  Refresh keeps the session and its base scopes and does not extend any elevation grant.
- Error envelopes may include `error.requiredScopes` containing only scope names:
  `400 gateway/invalid-scope`, `400 gateway/scope-not-requestable`,
  `403 gateway/insufficient-scope`, `403 gateway/owner-scope-required`.
- Push endpoints are per-session self-service and require no extra scope.
- Elevation request/approval endpoints are not implemented in alpha.5. `elevation.enabled` defaults
  to `false`; setting it to `true` fails activation rather than silently doing nothing.

## Auth contract

### `POST /client/auth/login`

Request (`Content-Type: application/json`), exactly one of the three fields:

```json
{ "launchToken": "<DSH launch token>" }
```

or

```json
{ "ownerSecret": "<configured bootstrap secret>" }
```

or

```json
{ "pairingCode": "<owner-created pairing code>" }
```

`launchToken` and `ownerSecret` keep their existing validation. A pairing code
must match an owner-created, unexpired, unused, unrevoked code; it is consumed
atomically before tokens are issued. An invalid, expired, used or revoked code
answers `401 gateway/invalid-pairing-code` and never issues a token.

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
  "owner": { "id": "owner" },
  "sessionId": "ags_<opaque>",
  "scopes": ["chat"]
}
```

`ownerSecret` and `launchToken` logins return `scopes: ["owner"]`. A pairing login returns the
pairing code's scopes. A body containing `scopes` is rejected before any credential is consumed.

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
is rejected. The response includes `sessionId` and the session's current `scopes`; refresh never
creates a new session, never changes base scopes and rejects a body containing `scopes`.

### `POST /client/auth/logout`

Requires a valid access token or refresh token. Optional body:

```json
{ "refreshToken": "...", "all": false }
```

The cookie form requires an allowed `Origin` and matching CSRF. `all: true` requires the owner
scope, increments the gateway epoch and revokes every refresh token and access token. A
single-session logout is available to any authenticated session. The response clears the three
cookies and returns `{ "ok": true, "revoked": true }`.

### `GET /client/auth/me`

Bearer or cookie access. Response:

```json
{
  "ok": true,
  "owner": { "id": "owner" },
  "auth": "bearer",
  "expiresAt": 1798512088000,
  "sessionId": "ags_<opaque>",
  "scopes": ["chat"],
  "elevations": []
}
```

`scopes` is the live effective set (base scopes plus any active elevation grants; alpha.5 has no
elevation API, so `elevations` is empty).

### Pairing codes

All pairing endpoints require a gateway owner-scoped credential (bearer or cookie). Admin scope
does not grant pairing access.
Cookie `POST`/`DELETE` requests also need an allowed `Origin` and matching
`x-astronexus-csrf`; bearer requests need neither.

#### `POST /client/auth/pairing`

Creates one short-lived, single-use code. Optional request body `{ "scopes": [...], "label": "..." }`.
When `scopes` is omitted the configured `pairing.defaultScopes` is used (default `["chat"]`).
High-risk scopes may be selected explicitly by owner, but they are never a default. An
owner-scoped code must be exactly `["owner"]`. Success `200`:

```json
{
  "ok": true,
  "pairing": {
    "id": "agp_<opaque>",
    "code": "XXXX-XXXX-XXXX-XXXX-XXXX",
    "qrPayload": "astronexus://pair?code=XXXX-XXXX-XXXX-XXXX-XXXX&gateway=https%3A%2F%2Fgateway.example.com",
    "createdAt": 1798512088000,
    "expiresAt": 1798512388000,
    "expiresIn": 300,
    "scopes": ["chat"],
    "label": null,
    "createdBy": { "kind": "owner", "auth": "bearer", "principal": "owner" }
  }
}
```

- The code is 80 random bits plus a 16-bit truncated SHA-256 checksum, encoded
  as 20 Crockford base32 symbols and displayed as five groups of four. Login
  accepts the display form, lowercase and separator-free input.
- The plaintext `code` and `qrPayload` are returned only in this response. The
  state file keeps only a SHA-256 hash of the canonical code plus timestamps
  and creator metadata.
- `qrPayload` is always `astronexus://pair?code=...&gateway=...`. `gateway` is
  the exact configured `pairing.gatewayUrl`, or the validated request `Host`
  with `https` when `cookies.secure` is true and `http` otherwise. It is
  URL-encoded and cannot be supplied by the caller.
- Lifetime is `pairing.ttlSeconds` (default 300 seconds).

#### `GET /client/auth/pairing`

Success `200`:

```json
{
  "ok": true,
  "pairingCodes": [
    {
      "id": "agp_<opaque>",
      "createdAt": 1798512088000,
      "expiresAt": 1798512388000,
      "usedAt": null,
      "revokedAt": null,
      "status": "active",
      "scopes": ["chat"],
      "label": null,
      "createdBy": { "kind": "owner", "auth": "bearer", "principal": "owner" }
    }
  ]
}
```

`status` is `active`, `used`, `revoked` or `expired`. The code, QR payload and
hash are never returned.

#### `POST /client/auth/pairing/revoke`

Request `{ "id": "agp_<opaque>" }`; `DELETE /client/auth/pairing/<id>` is an
alias. Success `200`:

```json
{
  "ok": true,
  "revoked": true,
  "pairing": { "id": "agp_<opaque>", "status": "revoked" }
}
```

Unknown ids answer `404 gateway/pairing-code-not-found`. Revoking an already
used code answers `200` with `revoked: false`, `reason: "used"` and the code metadata.

### Client sessions

Listing and revoking sessions require an `admin` or `owner` scope. Creating a pairing code,
changing session scopes and `{ "all": true }` require `owner`. An admin cannot revoke an
owner-scoped session. Cookie `POST`/`DELETE` requests also need an allowed `Origin` and matching
`x-astronexus-csrf`; bearer requests need neither.

#### `GET /client/auth/sessions`

Success `200`:

```json
{
  "ok": true,
  "sessions": [
    {
      "id": "ags_<opaque>",
      "createdAt": 1798512088000,
      "lastUsedAt": 1798512200000,
      "expiresAt": 1801104088000,
      "accessExpiresAt": 1798512988000,
      "revokedAt": null,
      "status": "active",
      "scopes": ["chat"],
      "label": null,
      "creator": { "kind": "owner", "auth": "owner-secret" }
    }
  ]
}
```

`status` is `active`, `revoked` or `expired`. `lastUsedAt` is updated by login,
refresh and authenticated access. A pairing-created session has
`creator: { "kind": "pairing", "auth": "pairing-code", "pairingId": "agp_..." }`.
Access tokens, refresh tokens, their hashes, signing secrets, the DSH owner
cookie and device tokens are never included.

#### `POST /client/auth/sessions/revoke`

Request `{ "id": "ags_<opaque>" }` or `{ "all": true }`; `DELETE /client/auth/sessions/<id>`
is an alias for the single-session form.

- Single session: `200 { "ok": true, "revoked": true, "all": false, "session": { ...metadata... } }`.
  The session's access tokens answer `401 gateway/token-revoked`, its refresh
  token answers `401 gateway/invalid-refresh-token`, and relay rejects it.
  Unknown ids answer `404 gateway/session-not-found`.
- All sessions: `200 { "ok": true, "revoked": true, "all": true }`. This is the
  same global epoch reset as `POST /client/auth/logout` with `{ "all": true }`.
- Revocation is persisted in `state.path` and survives a gateway restart.

#### `POST /client/auth/sessions/scopes`

Owner-scope only. Request `{ "id": "ags_<opaque>", "scopes": ["chat"] }`. Sets the session's
base scopes and returns `200 { "ok": true, "session": { ...metadata... } }`. Unknown ids answer
`404 gateway/session-not-found`; invalid scope lists answer `400 gateway/invalid-scope`.
The change is effective immediately for already-issued access tokens and mux `open` frames.
Admin cannot call this route and cannot grant `owner`.

### Token model

- Access: compact `HS256` token (`iss=astronexus-client-gateway`, `aud=astronexus-client`,
  `sub=owner`, `typ=access`, `sid=<gateway session>`), 15-minute default, revocable by `jti`
  or by revoking its session. It also carries a `scopes` display/audit snapshot; authorization
  uses the live session scopes instead.
- Refresh: opaque `agw_rt_` token, 30-day default, stored only as a SHA-256 hash and
  associated with one session. Rotation revokes the old hash and keeps the session id.
- Sessions (`ags_...`) record created/last-used/expiry/revocation metadata and creator
  metadata in `state.path`; raw access and refresh tokens are never stored.
- Pairing codes (`agp_...`) are stored as a SHA-256 hash plus expiry, use/revocation
  timestamps and creator metadata in the same state file.
- Revocations and the global epoch are persisted in `state.path` (mode `0600`), so they survive
  a gateway restart.
- Rotating `token.signingSecret` invalidates existing access signatures and, through the state
  fingerprint, discards every refresh token and clears stored sessions and pairing codes.
- The gateway token is unrelated to the DSH owner cookie. The gateway never signs it, returns
  it to a client, logs it, or forwards it to any client.

## Push subscriptions

Push is an attention hint, not a content channel. All push endpoints require any authenticated
gateway session and manage only that session's subscriptions; no extra scope is required.
Cookie `POST` requests require an allowed `Origin` and matching
`x-astronexus-csrf`; bearer requests need neither. A subscription is always bound to the `sid`
in the access token. Body fields such as `clientId`, `sessionId` or `ownerId` are ignored and
can never move a subscription to another session. Refresh rotation keeps the same `sid`, so
subscriptions survive token rotation.

### `POST /client/push/register`

Request:

```json
{
  "provider": "fcm",
  "platform": "android",
  "token": "<FCM registration token>",
  "appVersion": "1.2.3",
  "metadata": { "deviceModel": "Pixel 9", "locale": "en-US" }
}
```

- `provider` is `fcm` in alpha.5; other providers answer
  `400 gateway/push-provider-unsupported`.
- `platform` must be `android` for FCM; other values answer
  `400 gateway/push-platform-unsupported`.
- `token` is 1–4096 printable non-whitespace characters.
- `appVersion` is optional. `metadata` is an optional flat object; only
  `deviceModel`, `deviceName`, `osVersion`, `locale`, `label` and `appVersion` are
  accepted, each at most 128 characters. Unknown keys answer
  `400 gateway/push-metadata-invalid`.
- Registration is idempotent by `(session, provider, token SHA-256)`. Re-registering an
  existing token refreshes `lastSeen` and `expiresAt` instead of consuming another slot.

Success `200`:

```json
{ "ok": true, "subscriptionId": "agpush_<opaque>", "expiresAt": 1801104088000 }
```

Active subscriptions per session are capped by `push.maxSubscriptionsPerSession` (default 8);
exceeding it answers `409 gateway/push-limit-exceeded`. A token that is not associated with an
active gateway session answers `401 gateway/push-session-invalid`.

### `POST /client/push/unregister`

Request exactly one of:

```json
{ "subscriptionId": "agpush_<opaque>" }
```

```json
{ "token": "<FCM registration token>", "provider": "fcm" }
```

```json
{ "all": true }
```

Only subscriptions owned by the current session can be removed. An unknown or foreign
`subscriptionId` is an idempotent no-op. Success `200`:

```json
{ "ok": true, "removed": true, "count": 1, "all": false }
```

### `GET /client/push/subscriptions`

Success `200`:

```json
{
  "ok": true,
  "subscriptions": [
    {
      "id": "agpush_<opaque>",
      "provider": "fcm",
      "platform": "android",
      "createdAt": 1798512088000,
      "lastSeen": 1798512088000,
      "expiresAt": 1801104088000,
      "status": "active",
      "appVersion": "1.2.3",
      "metadata": { "deviceModel": "Pixel 9" }
    }
  ]
}
```

`status` is `active` or `disabled`. Raw tokens, token hashes, access/refresh tokens, cookies,
owner secrets and provider credentials are never returned.

### Storage and lifecycle

- The raw FCM token must be available to send, so it is stored in the existing private
  `state.path` JSON file (mode `0600`) as a capability. A SHA-256 token hash is stored for
  idempotent lookup. The file is the same state file that holds token/session metadata and is
  never served by an API.
- Raw push tokens, hashes and payloads never appear in audit entries, logs, relay requests or
  HTTP responses.
- Subscriptions expire after `push.ttlSeconds` (default 30 days) without a register refresh.
- Session revocation, logout, logout-all, session revoke-all and signing-secret rotation delete
  the affected subscriptions. A provider `UNREGISTERED` result removes the subscription;
  repeated provider failures disable it.
- Audit events: `push.register`, `push.unregister`, `push.list`, `push.revoke`, `push.error`.
  Entries contain only ids, provider/platform, kind, result and counts.

## Push provider and outbox

- `lib/push.js` implements the content-free payload v1 `{ v, id, kind, ts, target }` and the
  event classifier for `approval.requested`, `question.requested`, `job.completed/failed`,
  `session.completed/failed`, `client.update.completed/failed` and `security.alert`. `target`
  may contain only locating ids (`sessionId`, `jobId`, `requestId`, `questionId`, `deviceId`,
  `updateId`); titles, bodies, tool output, tokens, cookies and credentials are dropped.
- `lib/push-providers.js` defines the provider contract, the FCM HTTP v1 data-only adapter and a
  deterministic fake provider. FCM credentials are read only from
  `push.fcm.credentialsFile` / `CLIENT_GATEWAY_FCM_CREDENTIALS_FILE`; the adapter never reads
  credentials from the plugin row, a client or the repository. With no credentials the adapter
  is unconfigured, registration is still accepted, and every send fails closed with an audited
  `gateway/push-provider-not-configured`.
- `lib/push-registry.js` owns subscription state. `lib/push-outbox.js` dedupes by upstream
  identity, retries with bounded backoff/TTL and reports provider failures instead of silently
  dropping events. The outbox is in-memory in alpha.5.
- The provided `astronexusClientGateway` service exposes a minimal
  `push.enqueue(event)` / `push.flush(options)` facade for a future observer. It never exposes
  subscription tokens.
- **No DSH owner event observer is wired in this change.** The classifier/outbox can be fed by a
  future owner-visible event source, but approval/question/job/session/update events are not
  subscribed or dispatched automatically yet.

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
  - `open`: endpoint must match `rpcAllowlist` and the code scope map for the session's live
    scopes; `$events/result` is refused. A scope failure closes with `1008` and reason
    `insufficient-scope`.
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
- Audit is JSONL at `audit.path`: `auth.*`, `pairing.create`, `pairing.list`,
  `pairing.revoke`, `pairing.use`, `session.list`, `session.revoke`, `session.scope.update`, `relay.forward`,
  `relay.denied`, `relay.error`, `request.denied`, `request.error`, `rate.limit`, `ws.open`,
  `ws.close`, `ws.denied`, `push.register`, `push.unregister`, `push.list`, `push.revoke`,
  `push.error`, `push.denied`, `push.dispatch`, `push.fail`. Entries contain decision metadata
  only; pairing codes, their hashes, push tokens, token hashes, cookies, owner secrets and
  launch tokens are never written. Scope decisions may include `sessionId`, `scopes` and
  `requiredScopes` (scope names only).
- Errors use `{ "ok": false, "error": { "code": "gateway/...", "message": "..." } }` with a
  safe message. Scope failures may add `error.requiredScopes` with scope names only. No stack,
  upstream Cookie or secret is included.

## Known gaps and deferred work

- No DSH owner event observer/source is wired yet. Push registration, provider dispatch and the
  outbox are implemented and tested, but no automatic push is emitted for approvals, questions,
  jobs, sessions or client updates until an owner-visible event source is added.
- The push outbox is in-memory per gateway process; a restart drops pending entries. The
  registry, dedupe window and provider failure counters are single-instance assumptions (no
  push HA). FCM is the only provider; WebPush/VAPID and vendor channels are deferred.
- The FCM adapter's HTTP v1 path is covered with an injected transport and a temporary
  service-account file, not against a live Firebase project. FCM credentials and the Android
  registration UI are not part of this change.
- No DSH Web pairing page/QR UI or Android UI; this release exposes only the pairing and
  client-session APIs. Per-client scopes are implemented, but elevation request/approval
  endpoints are not: `elevation.enabled` must stay `false` in alpha.5. Session scope updates
  are available through `POST /client/auth/sessions/scopes`.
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
