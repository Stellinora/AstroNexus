package com.labteto.dshmobile.push

import com.labteto.dshmobile.core.wire.GatewayTokenSource
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Exercises [PushStreamRunner] against a real local HTTP server: SSE framing, the bearer header,
 * 401 refresh, EOF reconnect, deduplication and explicit stop.
 */
class PushStreamClientTest {
    private lateinit var server: MockWebServer
    private val tokens = FakeTokens()
    private var runner: PushStreamRunner? = null

    @Before
    fun setUp() {
        server = MockWebServer().also { it.start() }
    }

    @After
    fun tearDown() {
        runner?.stop()
        server.shutdown()
    }

    private fun runner(
        backoff: PushStreamBackoff = PushStreamBackoff(initialDelayMs = 50L, maxDelayMs = 200L),
    ): PushStreamRunner = PushStreamRunner(
        okHttpClient = OkHttpClient.Builder().readTimeout(2, TimeUnit.SECONDS).build(),
        tokensFor = { _, _ -> tokens },
        backoffFactory = { backoff },
    ).also { runner = it }

    private fun baseUrl(): String = server.url("/").toString()

    private fun pushEvent(json: String): String = "event: push\ndata: $json\n\n"

    @Test
    fun `delivers an SSE payload with the gateway bearer token`() {
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "text/event-stream")
                .setBody(
                    ": keepalive\n\n" +
                        pushEvent("""{"v":1,"kind":"approval.requested","target":{"sessionId":"s1"}}"""),
                ),
        )
        val latch = CountDownLatch(1)
        val received = CopyOnWriteArrayList<String>()
        runner().start("host", baseUrl()) { bytes ->
            received += String(bytes, Charsets.UTF_8)
            latch.countDown()
        }

        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertEquals(1, received.size)
        val payload = PushPayloadParser.parse(received.single())
        assertEquals("approval.requested", payload?.kind)
        assertEquals("s1", payload?.target?.sessionId)

        val request = server.takeRequest(2, TimeUnit.SECONDS)
        assertNotNull(request)
        assertEquals("/client/push/stream", request!!.path)
        assertEquals("Bearer old", request.getHeader("Authorization"))
        assertEquals("text/event-stream", request.getHeader("Accept"))
    }

    @Test
    fun `joins multiple data lines before delivering the payload`() {
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "text/event-stream")
                .setBody(
                    "event: push\n" +
                        "data: {\"v\":1,\"kind\":\"job.completed\",\n" +
                        "data: \"ts\":1,\"target\":{\"jobId\":\"j1\"}}\n\n",
                ),
        )
        val latch = CountDownLatch(1)
        val received = CopyOnWriteArrayList<String>()
        runner().start("host", baseUrl()) { bytes ->
            received += String(bytes, Charsets.UTF_8)
            latch.countDown()
        }

        assertTrue(latch.await(5, TimeUnit.SECONDS))
        val payload = PushPayloadParser.parse(received.single())
        assertEquals("job.completed", payload?.kind)
        assertEquals("j1", payload?.target?.jobId)
    }

    @Test
    fun `refreshes the token once after a 401 and retries`() {
        server.enqueue(MockResponse().setResponseCode(401).setBody("{}"))
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "text/event-stream")
                .setBody(pushEvent("""{"v":1,"kind":"job.completed","target":{"jobId":"j1"}}""")),
        )
        val latch = CountDownLatch(1)
        runner().start("host", baseUrl()) { latch.countDown() }

        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertEquals(listOf("old"), tokens.refreshedTokens)

        val first = server.takeRequest(2, TimeUnit.SECONDS)
        val second = server.takeRequest(2, TimeUnit.SECONDS)
        assertNotNull(first)
        assertNotNull(second)
        assertEquals("Bearer old", first!!.getHeader("Authorization"))
        assertEquals("Bearer new", second!!.getHeader("Authorization"))
    }

    @Test
    fun `reconnects after the stream disconnects while still running`() {
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "text/event-stream")
                .setBody(pushEvent("""{"v":1,"kind":"job.completed","target":{"jobId":"j1"}}""")),
        )
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "text/event-stream")
                .setBody(pushEvent("""{"v":1,"kind":"job.completed","target":{"jobId":"j2"}}""")),
        )
        val latch = CountDownLatch(2)
        val received = CopyOnWriteArrayList<String>()
        runner().start("host", baseUrl()) { bytes ->
            received += String(bytes, Charsets.UTF_8)
            latch.countDown()
        }

        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertTrue(server.requestCount >= 2)
        assertTrue(received.any { PushPayloadParser.parse(it)?.target?.jobId == "j2" })
    }

    @Test
    fun `starting the same host twice keeps one stream`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val stream = runner()
        stream.start("host", baseUrl()) {}
        stream.start("host", baseUrl()) {}

        assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
        Thread.sleep(200)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `starting another host replaces the active stream`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val stream = runner()
        stream.start("host-a", baseUrl()) {}
        assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))
        stream.start("host-b", baseUrl()) {}
        assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))

        Thread.sleep(100)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `stop cancels the active call and does not reconnect`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val stream = runner()
        stream.start("host", baseUrl()) {}
        assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))

        stream.stop()
        Thread.sleep(200)
        assertEquals(1, server.requestCount)
    }

    @Test
    fun `stop by another host leaves the active stream alone`() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val stream = runner()
        stream.start("host", baseUrl()) {}
        assertNotNull(server.takeRequest(2, TimeUnit.SECONDS))

        stream.stop("other")
        Thread.sleep(100)
        assertEquals(1, server.requestCount)
        stream.stop("host")
    }

    private class FakeTokens : GatewayTokenSource {
        @Volatile
        var token: String = "old"
        val refreshedTokens = CopyOnWriteArrayList<String>()

        override suspend fun accessToken(): String = token

        override suspend fun refreshAfterUnauthorized(failedAccessToken: String): String {
            refreshedTokens += failedAccessToken
            token = "new"
            return token
        }
    }
}
