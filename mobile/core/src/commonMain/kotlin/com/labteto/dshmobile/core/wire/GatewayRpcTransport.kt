package com.labteto.dshmobile.core.wire

import kotlinx.io.Source

/**
 * Adds Gateway bearer auth and one 401 refresh retry around the normal DSH RPC carrier.
 *
 * The Gateway access token is short-lived. The transport fetches the current token before each
 * call; a 401 triggers one single-flight refresh and one replay. Uploads are deliberately not
 * replayed because their body is one-shot.
 */
class GatewayRpcTransport(
    private val tokens: GatewayTokenSource,
    private val transportFactory: (authorization: String) -> RpcTransport,
) : RpcTransport {
    override suspend fun post(path: String, body: String): RpcHttpResponse =
        withAuth { it.post(path, body) }

    override suspend fun <T> download(
        path: String,
        consume: (contentType: String?, contentDisposition: String?, body: Source) -> T,
    ): T = withAuth { it.download(path, consume) }

    override suspend fun upload(
        path: String,
        contentType: String,
        contentLength: Long,
        body: Source,
        onProgress: ((sent: Long) -> Unit)?,
    ): RpcHttpResponse {
        val token = currentToken()
        return transportFactory(token).upload(path, contentType, contentLength, body, onProgress)
    }

    private suspend fun <T> withAuth(block: suspend (RpcTransport) -> T): T {
        val firstToken = currentToken()
        return try {
            block(transportFactory(firstToken))
        } catch (e: RpcTransportException) {
            if (e.status != 401) throw e
            val nextToken = refreshedToken(firstToken)
            block(transportFactory(nextToken))
        }
    }

    private suspend fun currentToken(): String = try {
        tokens.accessToken()
    } catch (e: GatewayReauthRequired) {
        throw RpcTransportException(401, e.message ?: "gateway re-authentication required")
    } catch (e: GatewayRefreshFailed) {
        throw RpcTransportException(0, e.message ?: "gateway refresh failed")
    }

    private suspend fun refreshedToken(failedAccessToken: String): String = try {
        tokens.refreshAfterUnauthorized(failedAccessToken)
    } catch (e: GatewayReauthRequired) {
        throw RpcTransportException(401, e.message ?: "gateway re-authentication required")
    } catch (e: GatewayRefreshFailed) {
        throw RpcTransportException(0, e.message ?: "gateway refresh failed")
    }
}
