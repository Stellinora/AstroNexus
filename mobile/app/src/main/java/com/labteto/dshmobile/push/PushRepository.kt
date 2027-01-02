package com.labteto.dshmobile.push

import android.app.Activity
import android.content.Context
import android.content.SharedPreferences
import com.labteto.dshmobile.connection.ConnectionManager
import com.labteto.dshmobile.connection.ConnectionPhase
import com.labteto.dshmobile.connection.GatewayOwnerApi
import com.labteto.dshmobile.connection.HostConfig
import com.labteto.dshmobile.core.wire.GatewayOwnerResult
import com.labteto.dshmobile.notify.DshNotifications
import com.labteto.dshmobile.notify.LongConnectionNotifications
import com.labteto.dshmobile.notify.sessionNotificationId
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.UnifiedPush

enum class PushStatus {
    IDLE,
    REGISTERING,
    REGISTERED,
    DISABLED,
    ERROR,
    NO_DISTRIBUTOR,
    TEMPORARY_UNAVAILABLE,
}

/**
 * What the Settings UI needs to show. The endpoint and its Web Push keys are capability data and
 * deliberately never leave this class's private preferences.
 */
data class PushUiState(
    val enabled: Boolean = false,
    val endpointPresent: Boolean = false,
    val temporary: Boolean = false,
    val distributor: String? = null,
    val distributorAvailable: Boolean = false,
    val status: PushStatus = PushStatus.IDLE,
    val error: String? = null,
    val connectedGateway: Boolean = false,
)

/**
 * UnifiedPush registration + Gateway subscription lifecycle.
 *
 * One endpoint is registered at a time. The endpoint and its `p256dh`/`auth` keys are stored in
 * private SharedPreferences as capability data (the same choice the Gateway makes for its push
 * tokens); they are never logged or sent anywhere but the Gateway's own push route. A subscription
 * is bound to the Gateway session that created it, so registration only happens while a Gateway is
 * connected and the server's `sid` is the owner of the subscription.
 */
@Singleton
class PushRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val ownerApi: GatewayOwnerApi,
    private val connectionManager: ConnectionManager,
    private val notifications: DshNotifications,
    private val longConnectionNotifications: LongConnectionNotifications,
    private val streamClient: PushStreamClient,
) {
    private val prefs: SharedPreferences =
        context.getSharedPreferences("astronexus_push", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val stateLock = Any()

    private val _state = MutableStateFlow(readState())
    val state: StateFlow<PushUiState> = _state.asStateFlow()

    init {
        refreshDistributor()
        scope.launch {
            connectionManager.state
                .map {
                    ConnectionSnapshot(
                        connected = it.phase == ConnectionPhase.CONNECTED,
                        hostId = it.host?.id,
                        baseUrl = it.host?.baseUrl,
                        gateway = it.host?.gateway == true,
                    )
                }
                .distinctUntilChanged()
                .collect { snapshot ->
                    setConnectedGateway(snapshot.connected && snapshot.gateway)
                    syncStream()
                    if (snapshot.connected && snapshot.gateway) {
                        scope.launch { syncOnConnected() }
                    }
                }
        }
    }

    /**
     * Ask UnifiedPush for the current/default distributor and, if the user supplies one, register.
     * The Activity is only needed when the OS has to show its distributor picker.
     */
    fun enable(activity: Activity) {
        try {
            UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { success ->
                scope.launch { onDistributorResolved(success) }
            }
        } catch (e: Exception) {
            scope.launch { setError("无法打开 UnifiedPush 分发器选择界面：${e.message ?: "未知错误"}") }
        }
    }

    private suspend fun onDistributorResolved(success: Boolean) {
        if (!success) {
            persist {
                putBoolean(Keys.ENABLED, false)
                putString(Keys.STATUS, PushStatus.NO_DISTRIBUTOR.name)
                putString(
                    Keys.ERROR,
                    "未检测到 UnifiedPush 分发器。请安装 ntfy 或其他 UnifiedPush 分发器后重试。",
                )
            }
            refreshDistributor()
            syncStream()
            return
        }
        val distributor = currentDistributor()
        persist {
            putBoolean(Keys.ENABLED, true)
            putString(Keys.STATUS, PushStatus.REGISTERING.name)
            remove(Keys.ERROR)
            if (distributor != null) putString(Keys.DISTRIBUTOR, distributor) else remove(Keys.DISTRIBUTOR)
        }
        // The app-owned stream is the live path and does not depend on the distributor producing
        // an endpoint or a successful Gateway subscription; those are the killed-process fallback.
        syncStream()
        val result = runCatching {
            UnifiedPush.register(context, INSTANCE, MESSAGE_FOR_DISTRIBUTOR, vapid = null)
        }
        if (result.isFailure) {
            setError("无法向分发器注册：${result.exceptionOrNull()?.message ?: "未知错误"}")
            return
        }
        // An endpoint may already be known from an earlier registration; refresh it now.
        registerIfConnected(force = true)
    }

    /** Stop receiving and remove both the distributor registration and the Gateway subscription. */
    fun disable() {
        streamClient.stop()
        persist {
            putBoolean(Keys.ENABLED, false)
            putString(Keys.STATUS, PushStatus.DISABLED.name)
            remove(Keys.ERROR)
        }
        // The connection observer may have run between the stop above and the write above; now
        // that push is durably disabled it can no longer start a stream.
        streamClient.stop()
        scope.launch {
            mutex.withLock {
                val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
                val hostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
                val baseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
                clearEndpointAndSubscription()
                runCatching { UnifiedPush.unregister(context, INSTANCE) }
                if (subscriptionId != null) {
                    val removed = unregisterAtGateway(subscriptionId, hostId, baseUrl)
                    if (!removed) rememberPending(subscriptionId, hostId, baseUrl)
                }
                persist { putString(Keys.STATUS, PushStatus.DISABLED.name) }
            }
        }
    }

    /** Re-read which distributor UnifiedPush currently acknowledges (and whether any is installed). */
    fun refreshDistributor() {
        val distributor = currentDistributor()
        val available = runCatching { UnifiedPush.getDistributors(context) }.getOrNull()?.isNotEmpty() == true
        persist {
            if (distributor != null) putString(Keys.DISTRIBUTOR, distributor) else remove(Keys.DISTRIBUTOR)
            putBoolean(Keys.DISTRIBUTOR_AVAILABLE, available)
        }
    }

    /** A distributor registration produced a new endpoint. */
    fun onNewEndpoint(endpoint: String, p256dh: String?, auth: String?, temporary: Boolean) {
        if (endpoint.isBlank()) return
        val oldSubscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
        val oldEndpoint = prefs.getString(Keys.REGISTERED_ENDPOINT, null)
        val oldHostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
        val oldBaseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
        val endpointChanged = oldEndpoint != null && oldEndpoint != endpoint
        val enabled = prefs.getBoolean(Keys.ENABLED, false)
        val distributor = currentDistributor()
        persist {
            putString(Keys.ENDPOINT, endpoint)
            if (p256dh != null) putString(Keys.P256DH, p256dh) else remove(Keys.P256DH)
            if (auth != null) putString(Keys.AUTH, auth) else remove(Keys.AUTH)
            putBoolean(Keys.TEMPORARY, temporary)
            if (distributor != null) putString(Keys.DISTRIBUTOR, distributor)
            if (enabled) {
                putString(Keys.STATUS, PushStatus.REGISTERING.name)
                remove(Keys.ERROR)
            }
            if (endpointChanged && oldSubscriptionId != null) {
                // The old endpoint is no longer ours; remember its subscription so it can be
                // removed at the Gateway, and let the new endpoint register as a fresh subscription.
                putString(Keys.PENDING_SUBSCRIPTION_ID, oldSubscriptionId)
                if (oldHostId != null) putString(Keys.PENDING_HOST_ID, oldHostId)
                if (oldBaseUrl != null) putString(Keys.PENDING_BASE_URL, oldBaseUrl)
                remove(Keys.SUBSCRIPTION_ID)
                remove(Keys.REGISTERED_ENDPOINT)
                remove(Keys.REGISTERED_HOST_ID)
                remove(Keys.SUBSCRIPTION_HOST_ID)
                remove(Keys.SUBSCRIPTION_BASE_URL)
            }
        }
        if (!enabled) return
        scope.launch {
            if (endpointChanged) {
                mutex.withLock { attemptPendingUnregisterLocked() }
            }
            registerIfConnected(force = true)
        }
    }

    /** A distributor delivered a message. Its bytes are the content-free payload from docs/57. */
    fun onMessage(content: ByteArray) {
        val payload = PushPayloadParser.parse(content) ?: return
        val notification = payload.notificationContent() ?: return
        val sessionId = payload.target.sessionId
        // While the app's own long connection is alive, DSH approvals/questions/completions are
        // already delivered by NotificationObserver. Prefer that path; UnifiedPush is the
        // fallback for a killed process. AN owner events (permissions/tasks/updates) are not on
        // the DSH long connection and still use this path.
        if (
            sessionId != null &&
            connectionManager.state.value.phase == ConnectionPhase.CONNECTED &&
            longConnectionNotifications.wasRecentlyShown(sessionId, notification.channel)
        ) {
            return
        }
        val id = if (sessionId != null && payload.kind in LONG_CONNECTION_KINDS) {
            sessionNotificationId(sessionId, notification.channel)
        } else {
            pushNotificationId(payload.kind, payload.target)
        }
        val deepLink = pushDeepLinkFor(payload.kind, payload.target)
        notifications.postSession(
            channel = notification.channel,
            id = id,
            title = notification.title,
            text = notification.text,
            sessionId = sessionId,
            actionLabel = notification.actionLabel,
            deepLink = deepLink,
        )
    }

    /** The distributor unregistered us; drop the local endpoint and remove the server subscription. */
    fun onUnregistered(instance: String) {
        streamClient.stop()
        val wasEnabled = prefs.getBoolean(Keys.ENABLED, false)
        val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
        val hostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
        val baseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
        persist {
            remove(Keys.ENDPOINT)
            remove(Keys.P256DH)
            remove(Keys.AUTH)
            remove(Keys.TEMPORARY)
            remove(Keys.SUBSCRIPTION_ID)
            remove(Keys.REGISTERED_ENDPOINT)
            remove(Keys.REGISTERED_HOST_ID)
            remove(Keys.SUBSCRIPTION_HOST_ID)
            remove(Keys.SUBSCRIPTION_BASE_URL)
            if (wasEnabled) {
                putBoolean(Keys.ENABLED, false)
                putString(Keys.STATUS, PushStatus.ERROR.name)
                putString(Keys.ERROR, "分发器已注销推送，请重新启用。")
            } else {
                putString(Keys.STATUS, PushStatus.DISABLED.name)
            }
        }
        streamClient.stop()
        if (subscriptionId != null) {
            scope.launch {
                if (!unregisterAtGateway(subscriptionId, hostId, baseUrl)) {
                    rememberPending(subscriptionId, hostId, baseUrl)
                }
            }
        }
    }

    fun onRegistrationFailed(reason: FailedReason) {
        val message = when (reason) {
            FailedReason.VAPID_REQUIRED ->
                "分发器要求 VAPID，当前未配置。请改用 ntfy 等无需 VAPID 的 UnifiedPush 分发器。"
            FailedReason.NETWORK -> "分发器网络不可用，请稍后重试。"
            FailedReason.ACTION_REQUIRED -> "分发器需要额外操作，请打开分发器应用完成设置后重试。"
            FailedReason.INTERNAL_ERROR -> "分发器内部错误，请重试或更换分发器。"
        }
        setError(message)
        refreshDistributor()
    }

    fun onTempUnavailable(instance: String) {
        persist {
            putString(Keys.STATUS, PushStatus.TEMPORARY_UNAVAILABLE.name)
            putString(Keys.ERROR, "分发器暂时不可用，稍后会自动重试。")
        }
    }

    /** Forget a host: remove its subscription before its Gateway credentials disappear. */
    suspend fun onHostRemoved(hostId: String) {
        streamClient.stop(hostId)
        val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
        val subscriptionHostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
        val baseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
        if (subscriptionId != null && subscriptionHostId == hostId) {
            unregisterAtGateway(subscriptionId, subscriptionHostId, baseUrl)
            persist {
                remove(Keys.SUBSCRIPTION_ID)
                remove(Keys.REGISTERED_ENDPOINT)
                remove(Keys.REGISTERED_HOST_ID)
                remove(Keys.SUBSCRIPTION_HOST_ID)
                remove(Keys.SUBSCRIPTION_BASE_URL)
                putString(Keys.STATUS, PushStatus.IDLE.name)
                remove(Keys.ERROR)
            }
        }
        if (prefs.getString(Keys.PENDING_HOST_ID, null) == hostId) clearPending()
        streamClient.stop(hostId)
    }

    /** Every remembered host is going away: stop push locally and remove both server subscriptions. */
    suspend fun onAllHostsRemoved() {
        streamClient.stop()
        val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
        val subscriptionHostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
        val subscriptionBaseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
        val pendingId = prefs.getString(Keys.PENDING_SUBSCRIPTION_ID, null)
        val pendingHostId = prefs.getString(Keys.PENDING_HOST_ID, null)
        val pendingBaseUrl = prefs.getString(Keys.PENDING_BASE_URL, null)
        if (subscriptionId != null) {
            unregisterAtGateway(subscriptionId, subscriptionHostId, subscriptionBaseUrl)
        }
        if (pendingId != null) {
            unregisterAtGateway(pendingId, pendingHostId, pendingBaseUrl)
        }
        persist {
            putBoolean(Keys.ENABLED, false)
            remove(Keys.ENDPOINT)
            remove(Keys.P256DH)
            remove(Keys.AUTH)
            remove(Keys.TEMPORARY)
            remove(Keys.SUBSCRIPTION_ID)
            remove(Keys.REGISTERED_ENDPOINT)
            remove(Keys.REGISTERED_HOST_ID)
            remove(Keys.SUBSCRIPTION_HOST_ID)
            remove(Keys.SUBSCRIPTION_BASE_URL)
            remove(Keys.PENDING_SUBSCRIPTION_ID)
            remove(Keys.PENDING_HOST_ID)
            remove(Keys.PENDING_BASE_URL)
            putString(Keys.STATUS, PushStatus.DISABLED.name)
            remove(Keys.ERROR)
        }
        runCatching { UnifiedPush.unregister(context, INSTANCE) }
        streamClient.stop()
    }

    private suspend fun syncOnConnected() {
        val host = currentConnectedGatewayHost() ?: return
        mutex.withLock {
            attemptPendingUnregisterLocked()
            if (!prefs.getBoolean(Keys.ENABLED, false)) return
            val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
            val subscriptionHostId = prefs.getString(Keys.SUBSCRIPTION_HOST_ID, null)
            if (subscriptionId != null && subscriptionHostId != null && subscriptionHostId != host.id) {
                // This endpoint moved to another Gateway. Remove the subscription on the old one
                // before binding a new one to the current session.
                val oldBaseUrl = prefs.getString(Keys.SUBSCRIPTION_BASE_URL, null)
                if (!unregisterAtGateway(subscriptionId, subscriptionHostId, oldBaseUrl)) {
                    rememberPending(subscriptionId, subscriptionHostId, oldBaseUrl)
                }
                clearCurrentSubscription()
            }
            registerLocked(host, force = true)
        }
    }

    private suspend fun registerIfConnected(force: Boolean) {
        val host = currentConnectedGatewayHost() ?: return
        mutex.withLock { registerLocked(host, force) }
    }

    private suspend fun registerLocked(host: HostConfig, force: Boolean) {
        if (!prefs.getBoolean(Keys.ENABLED, false)) return
        val endpoint = prefs.getString(Keys.ENDPOINT, null) ?: return
        val p256dh = prefs.getString(Keys.P256DH, null)
        val auth = prefs.getString(Keys.AUTH, null)
        if (p256dh.isNullOrBlank() || auth.isNullOrBlank()) {
            setError("缺少推送密钥，无法向 Gateway 注册。")
            return
        }
        val subscriptionId = prefs.getString(Keys.SUBSCRIPTION_ID, null)
        val registeredEndpoint = prefs.getString(Keys.REGISTERED_ENDPOINT, null)
        val registeredHostId = prefs.getString(Keys.REGISTERED_HOST_ID, null)
        if (
            !force &&
            subscriptionId != null &&
            registeredEndpoint == endpoint &&
            registeredHostId == host.id
        ) {
            return
        }
        persist {
            putString(Keys.STATUS, PushStatus.REGISTERING.name)
            remove(Keys.ERROR)
        }
        when (val result = ownerApi.registerPush(host, endpoint, p256dh, auth)) {
            is GatewayOwnerResult.Success -> {
                val id = ((result.value as? JsonObject)?.get("subscriptionId") as? JsonPrimitive)
                    ?.content
                    ?.takeIf { it.isNotBlank() }
                if (id == null) {
                    setError("Gateway 没有返回推送订阅 ID。")
                    return
                }
                persist {
                    putString(Keys.SUBSCRIPTION_ID, id)
                    putString(Keys.REGISTERED_ENDPOINT, endpoint)
                    putString(Keys.REGISTERED_HOST_ID, host.id)
                    putString(Keys.SUBSCRIPTION_HOST_ID, host.id)
                    putString(Keys.SUBSCRIPTION_BASE_URL, host.baseUrl)
                    putString(Keys.STATUS, PushStatus.REGISTERED.name)
                    remove(Keys.ERROR)
                }
            }
            is GatewayOwnerResult.Failure -> {
                setError("${result.error.code}: ${result.error.message}")
            }
        }
    }

    private suspend fun attemptPendingUnregisterLocked() {
        val pendingId = prefs.getString(Keys.PENDING_SUBSCRIPTION_ID, null) ?: return
        val pendingHostId = prefs.getString(Keys.PENDING_HOST_ID, null) ?: return
        val pendingBaseUrl = prefs.getString(Keys.PENDING_BASE_URL, null) ?: return
        val current = connectionManager.state.value
        val host = current.host
        if (current.phase != ConnectionPhase.CONNECTED || host?.gateway != true || host.id != pendingHostId) {
            return
        }
        if (unregisterAtGateway(pendingId, pendingHostId, pendingBaseUrl)) clearPending()
    }

    private suspend fun unregisterAtGateway(
        subscriptionId: String,
        hostId: String?,
        baseUrl: String?,
    ): Boolean {
        val currentHost = connectionManager.state.value.host?.takeIf { it.gateway }
        val resolvedHostId = hostId ?: currentHost?.id ?: return false
        val resolvedBaseUrl = baseUrl ?: currentHost?.baseUrl ?: return false
        val result = withTimeoutOrNull(UNREGISTER_TIMEOUT_MS) {
            ownerApi.unregisterPush(resolvedHostId, resolvedBaseUrl, subscriptionId)
        } ?: return false
        return result is GatewayOwnerResult.Success
    }

    private fun currentConnectedGatewayHost(): HostConfig? {
        val current = connectionManager.state.value
        return current.host?.takeIf { current.phase == ConnectionPhase.CONNECTED && it.gateway }
    }

    /**
     * Keep the app-owned SSE stream aligned with the current Gateway connection and push switch.
     *
     * Only one stream may exist: [PushStreamClient] replaces a stream for another host and ignores
     * a repeated start for the same one. A disconnected Gateway, a non-Gateway host, or push being
     * disabled all stop the stream so the Gateway can resume UnifiedPush delivery.
     */
    private fun syncStream() {
        // Serialize the enabled check + start/stop with persist(), so disabling push and a
        // concurrent connection observation cannot leave a stream started after the write.
        synchronized(stateLock) {
            val host = currentConnectedGatewayHost()
            if (host != null && prefs.getBoolean(Keys.ENABLED, false)) {
                streamClient.start(host) { content -> onMessage(content) }
            } else {
                streamClient.stop()
            }
        }
    }

    private fun currentDistributor(): String? =
        runCatching { UnifiedPush.getAckDistributor(context) }
            .getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: runCatching { UnifiedPush.getSavedDistributor(context) }
                .getOrNull()
                ?.takeIf { it.isNotBlank() }

    private fun clearEndpointAndSubscription() {
        persist {
            remove(Keys.ENDPOINT)
            remove(Keys.P256DH)
            remove(Keys.AUTH)
            remove(Keys.TEMPORARY)
            remove(Keys.SUBSCRIPTION_ID)
            remove(Keys.REGISTERED_ENDPOINT)
            remove(Keys.REGISTERED_HOST_ID)
            remove(Keys.SUBSCRIPTION_HOST_ID)
            remove(Keys.SUBSCRIPTION_BASE_URL)
        }
    }

    private fun clearCurrentSubscription() {
        persist {
            remove(Keys.SUBSCRIPTION_ID)
            remove(Keys.REGISTERED_ENDPOINT)
            remove(Keys.REGISTERED_HOST_ID)
            remove(Keys.SUBSCRIPTION_HOST_ID)
            remove(Keys.SUBSCRIPTION_BASE_URL)
        }
    }

    private fun rememberPending(subscriptionId: String, hostId: String?, baseUrl: String?) {
        if (hostId == null || baseUrl == null) return
        persist {
            putString(Keys.PENDING_SUBSCRIPTION_ID, subscriptionId)
            putString(Keys.PENDING_HOST_ID, hostId)
            putString(Keys.PENDING_BASE_URL, baseUrl)
        }
    }

    private fun clearPending() {
        persist {
            remove(Keys.PENDING_SUBSCRIPTION_ID)
            remove(Keys.PENDING_HOST_ID)
            remove(Keys.PENDING_BASE_URL)
        }
    }

    private fun setError(message: String) {
        persist {
            putString(Keys.STATUS, PushStatus.ERROR.name)
            putString(Keys.ERROR, message)
        }
    }

    private fun setConnectedGateway(connected: Boolean) {
        synchronized(stateLock) {
            _state.value = _state.value.copy(connectedGateway = connected)
        }
    }

    private fun persist(block: SharedPreferences.Editor.() -> Unit) {
        synchronized(stateLock) {
            val editor = prefs.edit()
            editor.block()
            editor.apply()
            _state.value = readState()
        }
    }

    private fun readState(): PushUiState {
        val connection = connectionManager.state.value
        val status = prefs.getString(Keys.STATUS, null)
            ?.let { runCatching { PushStatus.valueOf(it) }.getOrNull() }
            ?: PushStatus.IDLE
        return PushUiState(
            enabled = prefs.getBoolean(Keys.ENABLED, false),
            endpointPresent = !prefs.getString(Keys.ENDPOINT, null).isNullOrBlank(),
            temporary = prefs.getBoolean(Keys.TEMPORARY, false),
            distributor = prefs.getString(Keys.DISTRIBUTOR, null),
            distributorAvailable = prefs.getBoolean(Keys.DISTRIBUTOR_AVAILABLE, false),
            status = status,
            error = prefs.getString(Keys.ERROR, null),
            connectedGateway = connection.phase == ConnectionPhase.CONNECTED &&
                connection.host?.gateway == true,
        )
    }

    private data class ConnectionSnapshot(
        val connected: Boolean,
        val hostId: String?,
        val baseUrl: String?,
        val gateway: Boolean,
    )

    private object Keys {
        const val ENABLED = "enabled"
        const val ENDPOINT = "endpoint"
        const val P256DH = "p256dh"
        const val AUTH = "auth"
        const val TEMPORARY = "temporary"
        const val DISTRIBUTOR = "distributor"
        const val DISTRIBUTOR_AVAILABLE = "distributor_available"
        const val STATUS = "status"
        const val ERROR = "error"
        const val SUBSCRIPTION_ID = "subscription_id"
        const val REGISTERED_ENDPOINT = "registered_endpoint"
        const val REGISTERED_HOST_ID = "registered_host_id"
        const val SUBSCRIPTION_HOST_ID = "subscription_host_id"
        const val SUBSCRIPTION_BASE_URL = "subscription_base_url"
        const val PENDING_SUBSCRIPTION_ID = "pending_subscription_id"
        const val PENDING_HOST_ID = "pending_host_id"
        const val PENDING_BASE_URL = "pending_base_url"
    }

    private companion object {
        const val INSTANCE = "astronexus"
        const val MESSAGE_FOR_DISTRIBUTOR = "AstroNexus 推送通知"
        const val UNREGISTER_TIMEOUT_MS = 5_000L

        /**
         * Kinds the DSH long connection also observes. For these, the push and the long-connection
         * notification share an id so whichever arrives second replaces the first; the tracker above
         * suppresses the push when the long connection already showed it.
         */
        val LONG_CONNECTION_KINDS = setOf(
            "approval.requested",
            "question.requested",
            "session.completed",
            "session.failed",
        )
    }
}
