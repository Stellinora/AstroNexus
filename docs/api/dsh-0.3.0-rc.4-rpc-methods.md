# DSH 0.3.0-rc.4 Web RPC method inventory

This file is a reference inventory of remote methods discovered in the frozen DSH `0.3.0-rc.4` packages. The Client Gateway allowlist is a curated subset of this list; the gateway must not expose methods outside its allowlist. The DSH method contracts, payloads, and streaming semantics are defined by the DSH packages and are not redefined here.

| Prefix | Methods |
|---|---|
| `account/` | `cancelSignIn`, `getBalance`, `getNotificationContent`, `getNotifications`, `getProfile`, `getState`, `hasRunningAccountTasks`, `reportNotificationEvent`, `signOut`, `startSignIn`, `watch`, `watchExpiry` |
| `actionCards/` | `act` |
| `agentPresets/` | `composed`, `list`, `read`, `select` |
| `agentTeams/` | `setEnabled` |
| `appCast/` | `dismiss`, `events`, `retry` |
| `commands/` | `execute`, `list` |
| `connectorAccounts/` | `cancel`, `start`, `watch` |
| `connectors/` | `importServers`, `removeServer`, `saveServer`, `scanImports`, `setServerEnabled`, `watchServers` |
| `cotTranslation/` | `limits`, `translate` |
| `credentials/` | `describe`, `set`, `unset` |
| `cuaAccess/` | `animationsAvailable`, `applicationIcons`, `applications`, `enablePersistentPtc`, `openSettings`, `previewAvailable`, `ptcConfiguration`, `requestPermission`, `retryApproval`, `revoke`, `sessionAppIcon`, `sessionApps`, `setSystemInputBlocked`, `systemInputConfiguration`, `systemStatus` |
| `deepseekChatImport/` | `limits` |
| `desktopFiles/` | `applications`, `canOpen`, `open` |
| `deviceHub/` | `list`, `presence`, `reportBrowserDetails`, `reportRecognition`, `requestLogout` |
| `directoryPicker/` | `createDirectory`, `list`, `pick` |
| `dynamicCordisRunner/` | `getClientCode`, `inventory`, `invoke`, `reportClientGuardFailure`, `reportRenderFailure`, `resolveInspectQuery`, `resolveRequestRun`, `runHostHalf`, `settleUserRun`, `stopFromPanel`, `syncInspectManifest`, `undefineFromPanel` |
| `execHostOption/` | `clearSelection`, `listDirectories`, `setSelection`, `state` |
| `fileReferences/` | `list` |
| `fileUploads/` | `upload` |
| `forgePanel/` | `cancelWorktree`, `changeRequestChecks`, `changeRequestCommits`, `changeRequestDiff`, `changeRequestReview`, `changeRequestReviewWrite`, `changeRequestStates`, `changeRequestText`, `changeRequestViewed`, `changesLens`, `continueInProject`, `diffBases`, `dismiss`, `extensions`, `follow`, `hostReadiness`, `localCommits`, `localDiff`, `localText`, `localWrite`, `markReady`, `merge`, `providerHosts`, `refresh`, `requestReviews`, `requestWorktree`, `rerunChecks`, `restoreWorktree`, `retryWorktree`, `reviewActivity`, `reviewChangeRequest`, `reviewChangeState`, `reviewChecks`, `reviewComment`, `reviewCommits`, `reviewCount`, `reviewDescription`, `reviewDiff`, `reviewLists`, `reviewMarkReady`, `reviewMerge`, `reviewPoll`, `reviewRefresh`, `reviewRequestReviews`, `reviewRerunChecks`, `reviewReviewerCandidates`, `reviewSetAutoMerge`, `reviewSetViewed`, `reviewStage`, `reviewSubmit`, `reviewText`, `reviewThreadWrite`, `reviewThreads`, `reviewUpdateBranch`, `reviewViewed`, `reviewerCandidates`, `revisit`, `setAutoMerge`, `setFileViewed`, `stopCreation`, `submitReview`, `track`, `updateBranch`, `worktreeBases`, `worktreeCleanup` |
| `frameForwarding/` | `events`, `viewport` |
| `goals/` | `clear`, `complete`, `create`, `edit`, `get`, `pause`, `resume` |
| `job/` | `follow`, `kill`, `list` |
| `liveshareShares/` | `addSessions`, `audit`, `capabilities`, `create`, `identity`, `list`, `reconnect`, `relay`, `removeSessions`, `setCapabilities`, `setPrimarySession`, `setRelay`, `stop`, `testPublish`, `testRelay`, `updatePermissions` |
| `llm/` | `discoverModels`, `listConfigurableProviders`, `listProviders` |
| `mcpManager/` | `probe`, `restart`, `watch` |
| `messageFeedback/` | `delete`, `list`, `put` |
| `models/` | `catalog`, `initializeDefaultModel` |
| `officeKit/` | `generation`, `render` |
| `officePreview/` | `availability`, `command`, `events`, `info`, `input`, `open`, `pagePreview`, `paint`, `part`, `presentation`, `reconnect`, `release`, `retain`, `selection`, `values`, `viewport` |
| `permissionPresets/` | `catalog`, `set` |
| `pluginEvents/` | `follow` |
| `pluginInventory/` | `list` |
| `pluginManager/` | `cancelInstall`, `inspect`, `installBundle`, `listBundles`, `listPlugins`, `listVersionExemptions`, `listVersions`, `readBundleDetail`, `registries`, `removeBundle`, `setBundleEnabled`, `setPluginEnabled`, `setVersionExemption`, `updateBundle`, `waitForInstall` |
| `pluginMarket/` | `listIndexes`, `readEntryDetail`, `search`, `setIndexes` |
| `pluginRecommendations/` | `describe` |
| `pluginRegistryProbe/` | `fastest` |
| `productAnalytics/` | `enabled`, `report`, `watchPolicy` |
| `readAloud/` | `configure`, `follow`, `plan`, `sample`, `synthesize` |
| `remoteAccess/` | `follow` |
| `remoteConnection/` | `cancel`, `create`, `decidePairing`, `loginUrl`, `pairingRequests`, `status` |
| `schedule/` | `catalog`, `create`, `deleteInactive`, `deliveryLimits`, `edit`, `history`, `list`, `run`, `view` |
| `session/` | `attachment`, `cancel`, `control`, `create`, `events`, `follow`, `fork`, `list`, `observeEvent`, `observeProjections`, `observeState`, `page`, `projections`, `prompt`, `rename`, `search`, `selectModel`, `state`, `updateQueue`, `wait` |
| `sessionAutoResume/` | `decide`, `watch` |
| `sessionFeedback/` | `record` |
| `sessionReferenceResolver/` | `candidates` |
| `sessionStatus/` | `follow`, `mark` |
| `settings/` | `describe`, `mutate`, `openSettingsDocument`, `replace`, `update` |
| `skills/` | `list` |
| `speech/` | `cancelPreparation`, `catalog`, `configure`, `follow`, `prepare`, `transcribe` |
| `subagents/` | `interruptByUser`, `prompt`, `selectModelByUser` |
| `terminal/` | `attach`, `close`, `create`, `environment`, `handBack`, `list`, `rename`, `retain`, `shells`, `watch` |
| `toolResults/` | `watch` |
| `userQuestions/` | `answer`, `attachWait`, `holdTimeout`, `watchTimeout` |
| `web/` | `listProviders` |
| `workspace/` | `archiveAllSessions`, `archiveSession`, `create`, `delete`, `follow`, `initializeDefault`, `insertBefore`, `insertSessionBefore`, `pinSession`, `rename`, `unarchiveSession`, `unpinSession` |
| `workspaceFiles/` | `changes`, `list`, `read`, `readBytes`, `search`, `stat` |

Count: 328 methods.
