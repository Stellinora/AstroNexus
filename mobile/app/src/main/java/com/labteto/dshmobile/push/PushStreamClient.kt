package com.labteto.dshmobile.push

import com.labteto.dshmobile.connection.GatewayAuthRepository
import com.labteto.dshmobile.connection.HostConfig
import com.labteto.dshmobile.core.wire.GatewayTokenSource
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * The app-owned push SSE stream.
 *
 * While the process and its Gateway connection are alive this opens `GET /client/push/stream`
 * with the Gateway owner bearer token and receives the same content-free v1 payloads that
 * UnifiedPush delivers. The Gateway suppresses provider pushes for this session while the stream
 * is active; when the process is killed the socket dies and UnifiedPush resumes as the fallback.
 *
 * One stream is wanted at a time. [start] replaces an active stream for another host and is a
 * no-op for the same host, so repeated connection-state observations cannot open duplicates.
 * Endpoint, tokens and payloads are never logged.
 */
@Singleton
class PushStreamClient @Inject constructor(
    gatewayAuth: GatewayAuthRepository,
    okHttpClient: OkHttpClient,
) {
    private val runner = PushStreamRunner(
        okHttpClient = okHttpClient,
        tokensFor = { hostId, baseUrl -> gatewayAuth.manager(hostId, baseUrl) },
    )

    fun start(host: HostConfig, onPayload: (ByteArray) -> Unit) {
        runner.start(host.id, host.baseUrl, onPayload)
    }

    /** Stop whichever stream is active. */
    fun stop() = runner.stop()

    /** Stop only if the active stream belongs to [hostId]. */
    fun stop(hostId: String) = runner.stop(hostId)
}

/**
 * The socket loop behind [PushStreamClient].
 *
 * The token source and backoff are constructor parameters so tests can exercise the real SSE
 * request/response handling with a local server and without Android credential storage.
 */
internal class PushStreamRunner(
    okHttpClient: OkHttpClient,
    private val tokensFor: (hostId: String, baseUrl: String) -> GatewayTokenSource,
    private val backoffFactory: () -> PushStreamBackoff = { PushStreamBackoff() },
) {
    /**
     * A stream may sit idle for hours between events; the normal 30-second RPC read timeout would
     * tear it down constantly. Zero means no read timeout, so only an actual socket failure or an
     * explicit [stop] ends the call.
     */
    private val streamingClient: OkHttpClient = okHttpClient.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private var current: StreamHandle? = null

    fun start(hostId: String, baseUrl: String, onPayload: (ByteArray) -> Unit) {
        synchronized(lock) {
            val existing = current
            if (
                existing != null &&
                !existing.stopped &&
                existing.hostId == hostId &&
                existing.baseUrl == baseUrl
            ) {
                return
            }
            existing?.let { stopLocked(it) }
            val handle = StreamHandle(hostId, baseUrl, onPayload)
            current = handle
            handle.job = scope.launch { run(handle) }
        }
    }

    fun stop() {
        synchronized(lock) {
            current?.let { stopLocked(it) }
            current = null
        }
    }

    fun stop(hostId: String) {
        synchronized(lock) {
            val active = current ?: return
            if (active.hostId != hostId) return
            stopLocked(active)
            current = null
        }
    }

    private fun stopLocked(handle: StreamHandle) {
        handle.stopped = true
        handle.call?.cancel()
        handle.job?.cancel()
    }

    private suspend fun run(handle: StreamHandle) {
        val tokens = tokensFor(handle.hostId, handle.baseUrl)
        val backoff = backoffFactory()
        var retryAfterRefresh = false
        while (currentCoroutineContext().isActive && !handle.stopped) {
            var unauthorizedToken: String? = null
            var streamConnected = false
            var call: Call? = null
            try {
                val token = tokens.accessToken()
                val url = streamUrl(handle.baseUrl) ?: throw IOException("invalid gateway base URL")
                val request = Request.Builder()
                    .url(url)
                    .header("Authorization", "Bearer $token")
                    .header("Accept", "text/event-stream")
                    .header("Cache-Control", "no-cache")
                    .get()
                    .build()
                call = streamingClient.newCall(request)
                handle.call = call
                // stop() may have won the race before handle.call was visible to it.
                if (handle.stopped) break
                call.execute().use { response ->
                    if (handle.stopped) return@use
                    if (response.code == 401) {
                        unauthorizedToken = token
                        return@use
                    }
                    if (!response.isSuccessful) return@use
                    val contentType = response.header("Content-Type")
                    if (
                        contentType != null &&
                        !contentType.startsWith("text/event-stream", ignoreCase = true)
                    ) {
                        return@use
                    }
                    streamConnected = true
                    retryAfterRefresh = false
                    backoff.reset()
                    val body = response.body ?: return@use
                    val source = body.source()
                    val parser = SseParser { event ->
                        if (
                            event.event == null ||
                            event.event == "push" ||
                            event.event == "message"
                        ) {
                            // A malformed event must not tear down an otherwise healthy stream.
                            runCatching {
                                handle.onPayload(event.data.toByteArray(Charsets.UTF_8))
                            }
                        }
                    }
                    try {
                        while (!handle.stopped && currentCoroutineContext().isActive) {
                            val line = source.readUtf8Line() ?: break
                            parser.onLine(line)
                        }
                    } finally {
                        parser.onDisconnect()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Network, auth or framing failure: retry with backoff while the stream is wanted.
            } finally {
                if (handle.call === call) handle.call = null
            }
            if (handle.stopped) break
            if (unauthorizedToken != null) {
                if (!retryAfterRefresh) {
                    try {
                        tokens.refreshAfterUnauthorized(unauthorizedToken)
                        retryAfterRefresh = true
                        // The token manager has stored the new access token; retry immediately.
                        continue
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // Refresh failed; fall through to backoff.
                    }
                }
                retryAfterRefresh = false
            }
            if (streamConnected) retryAfterRefresh = false
            if (handle.stopped) break
            delay(backoff.nextDelayMs())
        }
    }

    private fun streamUrl(baseUrl: String) =
        "${baseUrl.trimEnd('/')}/client/push/stream".toHttpUrlOrNull()

    private class StreamHandle(
        val hostId: String,
        val baseUrl: String,
        val onPayload: (ByteArray) -> Unit,
    ) {
        @Volatile
        var stopped = false

        @Volatile
        var call: Call? = null

        @Volatile
        var job: Job? = null
    }
}
