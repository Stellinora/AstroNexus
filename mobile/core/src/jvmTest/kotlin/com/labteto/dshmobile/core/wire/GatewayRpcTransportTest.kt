package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.runBlocking
import kotlinx.io.Buffer
import kotlinx.io.Source
import org.junit.Assert.assertEquals
import org.junit.Test
import kotlin.test.assertFailsWith

class GatewayRpcTransportTest {
    private class FakeTokenSource(private var token: String) : GatewayTokenSource {
        var refreshes = 0

        override suspend fun accessToken(): String = token

        override suspend fun refreshAfterUnauthorized(failedAccessToken: String): String {
            refreshes += 1
            token = "new"
            return token
        }
    }

    private class FakeTransport(
        private val failureStatus: Int? = null,
    ) : RpcTransport {
        var calls = 0

        override suspend fun post(path: String, body: String): RpcHttpResponse {
            calls += 1
            failureStatus?.let { throw RpcTransportException(it, "carrier failure") }
            return RpcHttpResponse(200, "{}")
        }

        override suspend fun <T> download(
            path: String,
            consume: (contentType: String?, contentDisposition: String?, body: Source) -> T,
        ): T = error("not used")

        override suspend fun upload(
            path: String,
            contentType: String,
            contentLength: Long,
            body: Source,
            onProgress: ((sent: Long) -> Unit)?,
        ): RpcHttpResponse {
            failureStatus?.let { throw RpcTransportException(it, "carrier failure") }
            return RpcHttpResponse(200, "{}")
        }
    }

    @Test
    fun a401RefreshesOnceAndReplaysTheRequest() = runBlocking {
        val tokens = FakeTokenSource("old")
        val usedTokens = mutableListOf<String>()
        val first = FakeTransport(failureStatus = 401)
        val second = FakeTransport()
        val transport = GatewayRpcTransport(tokens) { token ->
            usedTokens += token
            if (token == "old") first else second
        }

        val response = transport.post("/api/session/list", "{}")

        assertEquals(200, response.status)
        assertEquals(listOf("old", "new"), usedTokens)
        assertEquals(1, tokens.refreshes)
        assertEquals(1, first.calls)
        assertEquals(1, second.calls)
    }

    @Test
    fun aNon401FailureIsNotRetried() = runBlocking {
        val tokens = FakeTokenSource("old")
        val transport = GatewayRpcTransport(tokens) { FakeTransport(failureStatus = 403) }

        assertFailsWith<RpcTransportException> {
            transport.post("/api/session/list", "{}")
        }
        assertEquals(0, tokens.refreshes)
    }

    @Test
    fun anUploadIsNotReplayedAfter401() = runBlocking {
        val tokens = FakeTokenSource("old")
        val transport = GatewayRpcTransport(tokens) { FakeTransport(failureStatus = 401) }
        val body = Buffer().apply { write(byteArrayOf(1), 0, 1) }

        assertFailsWith<RpcTransportException> {
            transport.upload("/api/session/uploadFileBinary", "application/octet-stream", 1, body, null)
        }
        assertEquals(0, tokens.refreshes)
    }
}
