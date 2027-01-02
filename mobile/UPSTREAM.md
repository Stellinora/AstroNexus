# Upstream

- Source: <https://github.com/sorsama/deepseek-harness-mobile>
- Upstream commit: `289b9e48f50be312eb907a1d06eeb2dfee514e10` (0.27.1 documentation snapshot)
- Development branch in this tree: `astronexus/android-gateway`
- License: MIT (see `LICENSE` and `THIRD_PARTY_NOTICES.md`)

AstroNexus changes on this branch:

- Client Gateway owner auth: `core/.../wire/GatewayAuth.kt`,
  `GatewayTokenManager.kt`, `GatewayRpcTransport.kt`; `alpha.3` pairing-code login.
- Owner routes: `GatewayOwnerClient.kt` + Android `GatewayOwnerApi`; device permission
  screen / polling UI under `ui/screens/permissions/`.
- Android Gateway credentials and connection wiring: `GatewayCredentialStore.kt`,
  `GatewayAuthRepository.kt`, `HostConfig.gateway`, `HarnessClientFactory` Gateway branch.
- Android Gateway login screen: `ui/screens/gateway/`.
- Android push: UnifiedPush connector 3.3.6, `push/AstroPushService.kt`,
  `push/PushRepository.kt`, `ui/screens/push/`; no GMS/FCM. Gateway push routes are
  `/client/push/register|unregister|subscriptions`. Deep links: `astronexus://session/<id>`,
  `astronexus://devices/updates` (read-only client update history),
  `astronexus://job/<jobId>` (read-only owner task detail), and legacy
  `dshmobile://host/current/session/<id>`.
- Long-connection priority: `notify/LongConnectionNotifications.kt` suppresses a UnifiedPush
  duplicate when `NotificationObserver` already posted the same session/channel from the live
  DSH connection; notification ids are shared through `notify/NotificationIds.kt`.
- Notification settings: Settings opens `ui/screens/settings/NotificationSettingsScreen.kt`
  (`NotificationSettingsViewModel.kt`) with system permission/channel jumps, in-app toggles,
  background connection, and the UnifiedPush entry.
- Client-owned push stream: `push/PushStreamClient.kt` / `PushStreamProtocol.kt` opens
  `GET /client/push/stream` while connected; AN owner attention events prefer it, with
  UnifiedPush as the killed-process fallback.
- Read-only client update history (`ui/screens/owner/OwnerUpdatesScreen.kt`): Settings → Gateway →
  Device update results, or `astronexus://devices/updates`; reads
  `/_astronexus/devices/update-status` and is the target of `client.update.*` push clicks.
- Owner task detail (`ui/screens/owner/OwnerTaskDetailScreen.kt`): reads
  `/_astronexus/tasks/get`, opened from the owner console task list or
  `astronexus://job/<jobId>`, including `job.completed`/`job.failed` push clicks carrying a job id.
  A task with an origin session offers "打开来源会话", which asks the shared SessionStore to open it
  and closes the detail overlay.
- Owner console (`ui/screens/owner/`): Settings shows a Gateway card when the connected
  host is a Gateway; it reads devices/tasks/sessions/domains through
  `GatewayOwnerApi.getRoute` and renders them. Non-terminal tasks can be cancelled with a
  confirmation through `GatewayOwnerApi.postRoute` (`/_astronexus/tasks/cancel`);
  devices can be renamed (`/_astronexus/devices/rename`), rotated (`/_astronexus/devices/rotate`),
  or revoked with a confirmation (`/_astronexus/devices/revoke`), and rotation plus safe client-update
  summary state is shown; each task has a Details button;
  sessions can be exported as JSON and shared (`/_astronexus/sessions/export`, through a
  FileProvider), archived/unarchived with a confirmation
  (`/_astronexus/sessions/archive|unarchive`), or permanently deleted with a confirmation
  (`/_astronexus/sessions/delete`, inactive sessions only). Other owner mutations and Web-UI
  permission settings are not offered from Android.
- AstroNexus flavor: `app/src/astronexus` (`com.astronexus.mobile`, AstroNexus name/icon,
  no built-in harness/updater/Play billing/tips).
- The upstream `github` / `play` flavors are removed; the upstream `src/github` and `src/play`
  source trees remain for reference/future phone-agent runtime work but are not compiled.
- CI/release workflows: `.github/workflows/ci.yml` (Android tests/lint/debug APK) and
  `.github/workflows/release.yml` (`android-v*` tags, signed release APK; secrets documented in
  the AstroNexus `release/README.md`).
- Gateway `$events/result` / `session.export` / `desktopFiles/*` allowlist entries are in the
  AstroNexus cloud repository, not in this mobile tree.
