package com.labteto.dshmobile.connection

import com.labteto.dshmobile.core.wire.GatewayAuthClient
import com.labteto.dshmobile.core.wire.GatewayAuthResult
import com.labteto.dshmobile.core.wire.GatewayLogoutResult
import com.labteto.dshmobile.core.wire.GatewayTokenManager
import com.labteto.dshmobile.core.wire.OkHttpPlainHttp
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton
import okhttp3.OkHttpClient

/**
 * One Gateway token manager per endpoint, so concurrent RPC calls share one refresh rotation.
 *
 * The auth exchange uses its own PlainHttp carrier (the shared OkHttp client without the RPC
 * transport's authorization/cookie parameters). The DSH owner cookie never enters this store.
 */
@Singleton
class GatewayAuthRepository @Inject constructor(
    private val store: GatewayCredentialStore,
    okHttpClient: OkHttpClient,
) {
    private val auth = GatewayAuthClient(OkHttpPlainHttp(okHttpClient), System::currentTimeMillis)
    private val managers = ConcurrentHashMap<String, GatewayTokenManager>()

    fun manager(hostId: String, baseUrl: String): GatewayTokenManager =
        managers.getOrPut("$hostId|$baseUrl") {
            GatewayTokenManager(
                hostId = hostId,
                baseUrl = baseUrl,
                store = store,
                auth = auth,
                now = System::currentTimeMillis,
            )
        }

    suspend fun login(
        hostId: String,
        baseUrl: String,
        launchToken: String?,
        ownerSecret: String?,
        pairingCode: String? = null,
    ): GatewayAuthResult = manager(hostId, baseUrl).login(launchToken, ownerSecret, pairingCode)

    suspend fun logout(hostId: String, baseUrl: String, all: Boolean = false): GatewayLogoutResult =
        manager(hostId, baseUrl).logout(all)

    suspend fun clear(hostId: String) {
        store.clear(hostId)
    }
}
