package com.labteto.dshmobile.connection

import com.labteto.dshmobile.BuildConfig
import com.labteto.dshmobile.core.wire.GatewayOwnerClient
import com.labteto.dshmobile.core.wire.GatewayOwnerResult
import com.labteto.dshmobile.core.wire.OkHttpPlainHttp
import com.labteto.dshmobile.push.PushWire
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton
import okhttp3.OkHttpClient

/**
 * Gateway client calls used by the Android UI.
 *
 * Device permission APIs and separate phone/API permission settings are intentionally absent:
 * permissions are owned by the Web UI permission design. Device/executor routes remain a separate
 * device-token client.
 */
@Singleton
class GatewayOwnerApi @Inject constructor(
    private val gatewayAuth: GatewayAuthRepository,
    private val okHttpClient: OkHttpClient,
) {
    private val clients = ConcurrentHashMap<String, GatewayOwnerClient>()

    private fun client(host: HostConfig): GatewayOwnerClient = client(host.id, host.baseUrl)

    private fun client(hostId: String, baseUrl: String): GatewayOwnerClient =
        clients.getOrPut("$hostId|$baseUrl") {
            GatewayOwnerClient(
                baseUrl = baseUrl,
                http = OkHttpPlainHttp(okHttpClient),
                tokens = gatewayAuth.manager(hostId, baseUrl),
            )
        }

    /**
     * Register this device's UnifiedPush endpoint with the Gateway.
     *
     * The Gateway binds the subscription to the session behind the bearer token; the request body
     * deliberately carries no session/owner id. The endpoint and keys are capability data and are
     * never logged here.
     */
    suspend fun registerPush(
        host: HostConfig,
        endpoint: String,
        p256dh: String,
        auth: String,
    ): GatewayOwnerResult = client(host).post(
        "/client/push/register",
        PushWire.registerBody(
            endpoint = endpoint,
            p256dh = p256dh,
            auth = auth,
            appVersion = BuildConfig.VERSION_NAME,
        ),
    )

    /** Remove one subscription by its Gateway-issued id. */
    suspend fun unregisterPush(
        host: HostConfig,
        subscriptionId: String,
    ): GatewayOwnerResult = client(host).post(
        "/client/push/unregister",
        PushWire.unregisterBody(subscriptionId),
    )

    /**
     * Remove a subscription even when the app is not currently connected to [hostId]. The token
     * manager can still refresh an existing Gateway session, which is what logout/forget cleanup
     * needs before the credential store is cleared.
     */
    suspend fun unregisterPush(
        hostId: String,
        baseUrl: String,
        subscriptionId: String,
    ): GatewayOwnerResult = client(hostId, baseUrl).post(
        "/client/push/unregister",
        PushWire.unregisterBody(subscriptionId),
    )

    /** Last-resort removal when the subscription id was never received. */
    suspend fun unregisterPushByToken(
        host: HostConfig,
        endpoint: String,
    ): GatewayOwnerResult = client(host).post(
        "/client/push/unregister",
        PushWire.unregisterByTokenBody(endpoint),
    )

    /** Metadata for this Gateway session's subscriptions; never includes endpoints or keys. */
    suspend fun pushSubscriptions(host: HostConfig): GatewayOwnerResult =
        client(host).get("/client/push/subscriptions")

    /** Read one owner-only Gateway route (for example `/_astronexus/devices/list`). */
    suspend fun getRoute(
        host: HostConfig,
        route: String,
        query: Map<String, String> = emptyMap(),
    ): GatewayOwnerResult = client(host).get(route, query)

    /** Post one JSON body to an owner-only Gateway route. */
    suspend fun postRoute(
        host: HostConfig,
        route: String,
        body: String,
    ): GatewayOwnerResult = client(host).post(route, body)
}
