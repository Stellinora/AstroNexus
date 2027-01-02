package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GatewayOwnerClientTest {
    private class FakeTokenSource(private var token: String = "old") : GatewayTokenSource {
        var refreshes = 0

        override suspend fun accessToken(): String = token

        override suspend fun refreshAfterUnauthorized(failedAccessToken: String): String {
            refreshes += 1
            token = "new"
            return token
        }
    }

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
    fun getResolvesTheOwnerRouteAndQueryWithBearerAuth() = runBlocking {
        val http = FakePlainHttp {
            PlainHttpResponse(200, """{"ok":true,"requests":[]}""")
        }
        val client = GatewayOwnerClient("https://gateway.example/team", http, FakeTokenSource("access"))

        val result = client.get(
            "/_astronexus/permissions/pending",
            mapOf("sessionId" to "session-1"),
        )

        assertTrue(result is GatewayOwnerResult.Success)
        val request = http.requests.single()
        assertEquals(
            "https://gateway.example/team/_astronexus/permissions/pending?sessionId=session-1",
            request.url,
        )
        assertEquals("Bearer access", request.headers.toMap()["Authorization"])
    }

    @Test
    fun a401RefreshesAndReplaysTheOwnerRequestOnce() = runBlocking {
        val tokens = FakeTokenSource("old")
        val http = FakePlainHttp { request ->
            if (request.headers.toMap()["Authorization"] == "Bearer old") {
                PlainHttpResponse(401, """{"ok":false,"error":{"message":"expired"}}""")
            } else {
                PlainHttpResponse(200, """{"ok":true,"grants":[]}""")
            }
        }
        val client = GatewayOwnerClient("https://gateway.example", http, tokens)

        val result = client.get("/_astronexus/permissions/grants")

        assertTrue(result is GatewayOwnerResult.Success)
        assertEquals(1, tokens.refreshes)
        assertEquals(2, http.requests.size)
    }

    @Test
    fun ownerErrorEnvelopeBecomesAFailure() = runBlocking {
        val http = FakePlainHttp {
            PlainHttpResponse(403, """{"ok":false,"error":{"message":"owner access required"}}""")
        }
        val client = GatewayOwnerClient("https://gateway.example", http, FakeTokenSource("access"))

        val result = client.get("/_astronexus/permissions/pending")

        assertTrue(result is GatewayOwnerResult.Failure)
        val failure = (result as GatewayOwnerResult.Failure).error
        assertEquals(403, failure.status)
        assertEquals("gateway/forbidden", failure.code)
        assertEquals("owner access required", failure.message)
    }

    @Test
    fun postSendsAJsonBodyToTheOwnerRoute() = runBlocking {
        val http = FakePlainHttp { request ->
            assertEquals("POST", request.method)
            assertEquals("https://gateway.example/_astronexus/permissions/answer", request.url)
            assertEquals("application/json; charset=utf-8", request.bodyContentType)
            PlainHttpResponse(200, """{"ok":true}""")
        }
        val client = GatewayOwnerClient("https://gateway.example", http, FakeTokenSource("access"))

        val result = client.post(
            "/_astronexus/permissions/answer",
            """{"requestId":"r1","decision":"deny"}""",
        )

        assertTrue(result is GatewayOwnerResult.Success)
        assertEquals(1, http.requests.size)
    }
}
