package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayAuthClientTest {
    private class FakePlainHttp(
        private val handler: (PlainHttpRequest) -> PlainHttpResponse,
    ) : PlainHttp {
        val requests = mutableListOf<PlainHttpRequest>()

        override suspend fun execute(request: PlainHttpRequest): PlainHttpResponse {
            requests += request
            return handler(request)
        }
    }

    @Test
    fun loginExchangesOwnerSecretForGatewayTokens() = runBlocking {
        val now = 1_700_000_000_000L
        val http = FakePlainHttp { request ->
            assertEquals("POST", request.method)
            assertEquals("https://gateway.example/team/client/auth/login", request.url)
            assertEquals("application/json; charset=utf-8", request.bodyContentType)
            val body = WireJson.parseToJsonElement(request.body!!).jsonObject
            assertEquals(setOf("ownerSecret"), body.keys)
            assertEquals("s3cret", body["ownerSecret"]!!.jsonPrimitive.content)
            PlainHttpResponse(
                200,
                """{"ok":true,"tokenType":"Bearer","accessToken":"access","refreshToken":"refresh","expiresIn":900,"refreshExpiresIn":2592000,"csrfToken":"csrf","owner":{"id":"owner"},"sessionId":"sess-1","scopes":["owner"]}""",
            )
        }
        val client = GatewayAuthClient(http) { now }

        val result = client.login("https://gateway.example/team", null, "s3cret", null)

        assertTrue(result is GatewayAuthResult.Success)
        val session = (result as GatewayAuthResult.Success).session
        assertEquals("access", session.accessToken)
        assertEquals("refresh", session.refreshToken)
        assertEquals(now + 900_000L, session.expiresAt)
        assertEquals(now + 2_592_000_000L, session.refreshExpiresAt)
        assertEquals("owner", session.ownerId)
        assertEquals("csrf", session.csrfToken)
        assertEquals("sess-1", session.sessionId)
    }

    @Test
    fun loginParsesGatewayErrorEnvelope() = runBlocking {
        val http = FakePlainHttp {
            PlainHttpResponse(
                401,
                """{"ok":false,"error":{"code":"gateway/invalid-owner-credential","message":"invalid owner credential"}}""",
            )
        }
        val client = GatewayAuthClient(http) { 0L }

        val result = client.login("https://gateway.example", "bad-token", null, null)

        assertTrue(result is GatewayAuthResult.Failure)
        val error = (result as GatewayAuthResult.Failure).error
        assertEquals(401, error.status)
        assertEquals("gateway/invalid-owner-credential", error.code)
        assertEquals("invalid owner credential", error.message)
    }

    @Test
    fun loginRejectsBothOrNeitherCredentialWithoutCallingGateway() = runBlocking {
        val http = FakePlainHttp { error("should not be called") }
        val client = GatewayAuthClient(http) { 0L }

        val both = client.login("https://gateway.example", "token", "secret", null)
        val neither = client.login("https://gateway.example", null, null, null)

        assertTrue(both is GatewayAuthResult.Failure)
        assertTrue(neither is GatewayAuthResult.Failure)
        assertEquals("gateway/bad-request", (both as GatewayAuthResult.Failure).error.code)
        assertEquals("gateway/bad-request", (neither as GatewayAuthResult.Failure).error.code)
        assertTrue(http.requests.isEmpty())
    }

    @Test
    fun loginExchangesAPairingCode() = runBlocking {
        val http = FakePlainHttp { request ->
            val body = WireJson.parseToJsonElement(request.body!!).jsonObject
            assertEquals(setOf("pairingCode"), body.keys)
            assertEquals("ABCD-EFGH", body["pairingCode"]!!.jsonPrimitive.content)
            PlainHttpResponse(
                200,
                """{"ok":true,"accessToken":"access","refreshToken":"refresh","expiresIn":900,"refreshExpiresIn":2592000}""",
            )
        }
        val client = GatewayAuthClient(http) { 0L }

        val result = client.login("https://gateway.example", null, null, "ABCD-EFGH")

        assertTrue(result is GatewayAuthResult.Success)
        assertEquals("access", (result as GatewayAuthResult.Success).session.accessToken)
    }

    @Test
    fun refreshSendsTheRefreshTokenAndParsesTheRotatedPair() = runBlocking {
        val http = FakePlainHttp { request ->
            assertEquals("POST", request.method)
            assertEquals("https://gateway.example/client/auth/refresh", request.url)
            val body = WireJson.parseToJsonElement(request.body!!).jsonObject
            assertEquals("old-refresh", body["refreshToken"]!!.jsonPrimitive.content)
            PlainHttpResponse(
                200,
                """{"ok":true,"accessToken":"new-access","refreshToken":"new-refresh","expiresIn":900,"refreshExpiresIn":2592000}""",
            )
        }
        val client = GatewayAuthClient(http) { 0L }

        val result = client.refresh("https://gateway.example", "old-refresh")

        assertTrue(result is GatewayAuthResult.Success)
        assertEquals("new-access", (result as GatewayAuthResult.Success).session.accessToken)
    }

    @Test
    fun meReturnsOwnerAndScopes() = runBlocking {
        val http = FakePlainHttp { request ->
            assertEquals("GET", request.method)
            assertEquals("https://gateway.example/client/auth/me", request.url)
            assertEquals("Bearer access", request.headers.toMap()["Authorization"])
            PlainHttpResponse(
                200,
                """{"ok":true,"owner":{"id":"owner"},"auth":"bearer","expiresAt":1234,"scopes":["owner"]}""",
            )
        }
        val client = GatewayAuthClient(http) { 0L }

        val result = client.me("https://gateway.example", "access")

        assertTrue(result is GatewayMeResult.Success)
        val me = (result as GatewayMeResult.Success).me
        assertEquals("owner", me.ownerId)
        assertEquals("bearer", me.auth)
        assertEquals(1234L, me.expiresAt)
    }
}
