package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Persistence for one Gateway owner session. Android encrypts it; tests keep it in memory. */
interface GatewaySessionStore {
    suspend fun read(hostId: String): GatewaySession?
    suspend fun write(hostId: String, session: GatewaySession)
    suspend fun clear(hostId: String)
}

/** What the RPC/mux layer needs from a Gateway token owner. */
interface GatewayTokenSource {
    suspend fun accessToken(): String

    /**
     * A request bearing [failedAccessToken] was rejected with 401.
     *
     * Returns a fresh access token, refreshing at most once for concurrent callers. If another
     * caller already refreshed, the new token is returned without another rotation.
     */
    suspend fun refreshAfterUnauthorized(failedAccessToken: String): String
}

/** No usable Gateway session; the UI must return to login. */
class GatewayReauthRequired(message: String = "gateway re-authentication required") : Exception(message)

/** The access token could not be refreshed; the stored refresh token is still considered usable. */
class GatewayRefreshFailed(val code: String, message: String) : Exception(message)

/**
 * Owns one Gateway session and its refresh rotation.
 *
 * Refresh is single-flight: concurrent 401s share one network call and one rotation. The old
 * refresh token is consumed by the server, so a failed refresh that is not an invalid-token
 * answer must not silently clear the stored session; only an actual auth rejection does.
 */
class GatewayTokenManager(
    private val hostId: String,
    private val baseUrl: String,
    private val store: GatewaySessionStore,
    private val auth: GatewayAuthenticator,
    private val now: () -> Long,
    private val refreshSkewMs: Long = 60_000L,
) : GatewayTokenSource {
    private val mutex = Mutex()

    suspend fun currentSession(): GatewaySession? = store.read(hostId)

    suspend fun login(
        launchToken: String?,
        ownerSecret: String?,
        pairingCode: String? = null,
    ): GatewayAuthResult {
        val result = auth.login(baseUrl, launchToken, ownerSecret, pairingCode)
        if (result is GatewayAuthResult.Success) store.write(hostId, result.session)
        return result
    }

    suspend fun logout(all: Boolean = false): GatewayLogoutResult {
        val current = store.read(hostId)
        val result = if (current == null) {
            GatewayLogoutResult.Success(revoked = true)
        } else {
            auth.logout(baseUrl, current.accessToken, current.refreshToken, all)
        }
        store.clear(hostId)
        return result
    }

    suspend fun me(): GatewayMeResult {
        var token = accessToken()
        val first = auth.me(baseUrl, token)
        if (first is GatewayMeResult.Failure && first.error.status == 401) {
            token = refreshAfterUnauthorized(token)
            return auth.me(baseUrl, token)
        }
        return first
    }

    override suspend fun accessToken(): String {
        val current = store.read(hostId) ?: throw GatewayReauthRequired()
        if (!needsRefresh(current)) return current.accessToken
        return mutex.withLock {
            val again = store.read(hostId) ?: throw GatewayReauthRequired()
            if (!needsRefresh(again)) again.accessToken else refreshLocked(again)
        }
    }

    override suspend fun refreshAfterUnauthorized(failedAccessToken: String): String = mutex.withLock {
        val current = store.read(hostId) ?: throw GatewayReauthRequired()
        if (current.accessToken != failedAccessToken && !needsRefresh(current)) {
            current.accessToken
        } else {
            refreshLocked(current)
        }
    }

    /**
     * Rotate the access token unconditionally.
     *
     * The mux upgrade can fail with 401 before any unary call has a token to compare against;
     * the connection loop asks for a fresh token once and retries the generation.
     */
    suspend fun forceRefresh(): String = mutex.withLock {
        val current = store.read(hostId) ?: throw GatewayReauthRequired()
        refreshLocked(current)
    }

    private fun needsRefresh(session: GatewaySession): Boolean =
        session.expiresAt - now() <= refreshSkewMs

    private suspend fun refreshLocked(current: GatewaySession): String {
        return when (val result = auth.refresh(baseUrl, current.refreshToken)) {
            is GatewayAuthResult.Success -> {
                store.write(hostId, result.session)
                result.session.accessToken
            }
            is GatewayAuthResult.Failure -> {
                if (result.error.status == 401 || result.error.code == "gateway/invalid-refresh-token") {
                    store.clear(hostId)
                    throw GatewayReauthRequired(result.error.message)
                }
                throw GatewayRefreshFailed(result.error.code, result.error.message)
            }
        }
    }
}
