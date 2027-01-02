package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.test.assertFailsWith

class GatewayTokenManagerTest {
    private class FakeStore : GatewaySessionStore {
        val sessions = mutableMapOf<String, GatewaySession>()

        override suspend fun read(hostId: String): GatewaySession? = sessions[hostId]

        override suspend fun write(hostId: String, session: GatewaySession) {
            sessions[hostId] = session
        }

        override suspend fun clear(hostId: String) {
            sessions.remove(hostId)
        }
    }

    private class FakeAuth(
        var refreshResult: GatewayAuthResult,
        var loginResult: GatewayAuthResult = GatewayAuthResult.Failure(
            GatewayFailure(500, "test/unused", "unused"),
        ),
        var meResult: GatewayMeResult = GatewayMeResult.Failure(
            GatewayFailure(500, "test/unused", "unused"),
        ),
    ) : GatewayAuthenticator {
        var refreshCalls = 0

        override suspend fun login(
            baseUrl: String,
            launchToken: String?,
            ownerSecret: String?,
            pairingCode: String?,
        ): GatewayAuthResult =
            loginResult

        override suspend fun refresh(baseUrl: String, refreshToken: String): GatewayAuthResult {
            refreshCalls += 1
            yield()
            return refreshResult
        }

        override suspend fun logout(
            baseUrl: String,
            accessToken: String?,
            refreshToken: String?,
            all: Boolean,
        ): GatewayLogoutResult = GatewayLogoutResult.Success(true)

        override suspend fun me(baseUrl: String, accessToken: String): GatewayMeResult = meResult
    }

    private fun session(
        access: String,
        refresh: String = "refresh",
        expiresAt: Long,
        refreshExpiresAt: Long = Long.MAX_VALUE,
    ) = GatewaySession(access, refresh, expiresAt, refreshExpiresAt)

    @Test
    fun aValidAccessTokenIsReturnedWithoutRefresh() = runBlocking {
        val store = FakeStore()
        store.sessions["host"] = session("access", expiresAt = 100_000L)
        val auth = FakeAuth(GatewayAuthResult.Failure(GatewayFailure(500, "test/unused", "unused")))
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        assertEquals("access", manager.accessToken())
        assertEquals(0, auth.refreshCalls)
    }

    @Test
    fun anExpiredAccessTokenRefreshesAndPersistsTheRotatedPair() = runBlocking {
        val store = FakeStore()
        store.sessions["host"] = session("old", expiresAt = 1_000L)
        val rotated = session("new", refresh = "new-refresh", expiresAt = 100_000L)
        val auth = FakeAuth(GatewayAuthResult.Success(rotated))
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        assertEquals("new", manager.accessToken())
        assertEquals(1, auth.refreshCalls)
        assertEquals(rotated, store.sessions["host"])
    }

    @Test
    fun concurrentRefreshIsSingleFlight() = runBlocking {
        val store = FakeStore()
        store.sessions["host"] = session("old", expiresAt = 1_000L)
        val rotated = session("new", refresh = "new-refresh", expiresAt = 100_000L)
        val auth = FakeAuth(GatewayAuthResult.Success(rotated))
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        val tokens = listOf(
            async { manager.accessToken() },
            async { manager.accessToken() },
        ).awaitAll()

        assertEquals(listOf("new", "new"), tokens)
        assertEquals(1, auth.refreshCalls)
        assertEquals("new", store.sessions["host"]?.accessToken)
    }

    @Test
    fun anInvalidRefreshClearsTheSessionAndRequiresLogin() = runBlocking {
        val store = FakeStore()
        store.sessions["host"] = session("old", expiresAt = 1_000L)
        val auth = FakeAuth(
            GatewayAuthResult.Failure(
                GatewayFailure(401, "gateway/invalid-refresh-token", "refresh token is required"),
            ),
        )
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        assertFailsWith<GatewayReauthRequired> { manager.accessToken() }
        assertNull(store.sessions["host"])
    }

    @Test
    fun refreshAfterUnauthorizedReusesATokenAnotherCallerAlreadyRotated() = runBlocking {
        val store = FakeStore()
        store.sessions["host"] = session("new", expiresAt = 100_000L)
        val auth = FakeAuth(GatewayAuthResult.Failure(GatewayFailure(500, "test/unused", "unused")))
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        assertEquals("new", manager.refreshAfterUnauthorized("old"))
        assertEquals(0, auth.refreshCalls)
    }

    @Test
    fun loginPersistsTheSessionAndLogoutClearsIt() = runBlocking {
        val store = FakeStore()
        val issued = session("access", refresh = "refresh", expiresAt = 100_000L)
        val auth = FakeAuth(
            refreshResult = GatewayAuthResult.Failure(GatewayFailure(500, "test/unused", "unused")),
            loginResult = GatewayAuthResult.Success(issued),
        )
        val manager = GatewayTokenManager("host", "https://gateway.example", store, auth, { 1_000L })

        val login = manager.login("launch-token", null, null)
        assertTrue(login is GatewayAuthResult.Success)
        assertEquals(issued, store.sessions["host"])

        val logout = manager.logout()
        assertTrue(logout is GatewayLogoutResult.Success)
        assertNull(store.sessions["host"])
    }
}
