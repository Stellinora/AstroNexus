package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** A Gateway owner session, as issued by `/client/auth/login` or `/client/auth/refresh`. */
@Serializable
data class GatewaySession(
    val accessToken: String,
    val refreshToken: String,
    /** Epoch millis; the access token is unusable after this. */
    val expiresAt: Long,
    /** Epoch millis; the refresh token is unusable after this. */
    val refreshExpiresAt: Long,
    val csrfToken: String? = null,
    val ownerId: String? = null,
    val sessionId: String? = null,
)

@Serializable
data class GatewayMe(
    val ownerId: String? = null,
    val auth: String? = null,
    val expiresAt: Long? = null,
    val sessionId: String? = null,
)

data class GatewayFailure(
    val status: Int,
    val code: String,
    val message: String,
    val retryAfterSeconds: Long? = null,
)

sealed interface GatewayAuthResult {
    data class Success(val session: GatewaySession) : GatewayAuthResult
    data class Failure(val error: GatewayFailure) : GatewayAuthResult
}

sealed interface GatewayMeResult {
    data class Success(val me: GatewayMe) : GatewayMeResult
    data class Failure(val error: GatewayFailure) : GatewayMeResult
}

sealed interface GatewayLogoutResult {
    data class Success(val revoked: Boolean) : GatewayLogoutResult
    data class Failure(val error: GatewayFailure) : GatewayLogoutResult
}

interface GatewayAuthenticator {
    suspend fun login(
        baseUrl: String,
        launchToken: String?,
        ownerSecret: String?,
        pairingCode: String?,
    ): GatewayAuthResult
    suspend fun refresh(baseUrl: String, refreshToken: String): GatewayAuthResult
    suspend fun logout(baseUrl: String, accessToken: String?, refreshToken: String?, all: Boolean): GatewayLogoutResult
    suspend fun me(baseUrl: String, accessToken: String): GatewayMeResult
}

/**
 * The Client Gateway auth endpoints (`/client/auth/...`).
 *
 * Android uses the bearer tokens from the JSON body; the cookies the Gateway also sets are
 * ignored. The DSH owner cookie never leaves the Gateway.
 */
class GatewayAuthClient(
    private val http: PlainHttp,
    private val now: () -> Long,
) : GatewayAuthenticator {
    override suspend fun login(
        baseUrl: String,
        launchToken: String?,
        ownerSecret: String?,
        pairingCode: String?,
    ): GatewayAuthResult {
        val token = launchToken?.takeIf { it.isNotBlank() }
        val secret = ownerSecret?.takeIf { it.isNotBlank() }
        val pairing = pairingCode?.takeIf { it.isNotBlank() }
        if (listOf(token, secret, pairing).count { it != null } != 1) {
            return GatewayAuthResult.Failure(
                GatewayFailure(0, "gateway/bad-request", "provide exactly one of launchToken, ownerSecret or pairingCode"),
            )
        }
        return try {
            val body = WireJson.encodeToString(
                GatewayLoginRequest.serializer(),
                GatewayLoginRequest(launchToken = token, ownerSecret = secret, pairingCode = pairing),
            )
            parseTokenResponse(request(baseUrl, "POST", "/client/auth/login", body, null))
        } catch (e: GatewayTransportException) {
            GatewayAuthResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
    }

    override suspend fun refresh(baseUrl: String, refreshToken: String): GatewayAuthResult {
        if (refreshToken.isBlank()) {
            return GatewayAuthResult.Failure(
                GatewayFailure(401, "gateway/invalid-refresh-token", "refresh token is required"),
            )
        }
        return try {
            val body = WireJson.encodeToString(
                GatewayRefreshRequest.serializer(),
                GatewayRefreshRequest(refreshToken),
            )
            parseTokenResponse(request(baseUrl, "POST", "/client/auth/refresh", body, null))
        } catch (e: GatewayTransportException) {
            GatewayAuthResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
    }

    override suspend fun logout(
        baseUrl: String,
        accessToken: String?,
        refreshToken: String?,
        all: Boolean,
    ): GatewayLogoutResult {
        if (accessToken.isNullOrBlank() && refreshToken.isNullOrBlank()) {
            return GatewayLogoutResult.Failure(
                GatewayFailure(401, "gateway/unauthorized", "an access or refresh token is required"),
            )
        }
        return try {
            val body = WireJson.encodeToString(
                GatewayLogoutRequest.serializer(),
                GatewayLogoutRequest(refreshToken = refreshToken, all = all),
            )
            val response = request(baseUrl, "POST", "/client/auth/logout", body, accessToken)
            if (response.status !in 200..299) {
                return GatewayLogoutResult.Failure(failureFrom(response))
            }
            val parsed = runCatching {
                WireJson.decodeFromString(GatewayLogoutResponse.serializer(), response.body)
            }.getOrNull()
            if (parsed?.ok == true) {
                GatewayLogoutResult.Success(parsed.revoked)
            } else {
                GatewayLogoutResult.Failure(
                    GatewayFailure(response.status, "gateway/invalid-response", "gateway logout response was incomplete"),
                )
            }
        } catch (e: GatewayTransportException) {
            GatewayLogoutResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
    }

    override suspend fun me(baseUrl: String, accessToken: String): GatewayMeResult {
        if (accessToken.isBlank()) {
            return GatewayMeResult.Failure(
                GatewayFailure(401, "gateway/unauthorized", "an access token is required"),
            )
        }
        return try {
            val response = request(baseUrl, "GET", "/client/auth/me", null, accessToken)
            if (response.status !in 200..299) {
                return GatewayMeResult.Failure(failureFrom(response))
            }
            val parsed = runCatching {
                WireJson.decodeFromString(GatewayMeResponse.serializer(), response.body)
            }.getOrNull()
            if (parsed?.ok == true) {
                GatewayMeResult.Success(
                    GatewayMe(
                        ownerId = parsed.owner?.id,
                        auth = parsed.auth,
                        expiresAt = parsed.expiresAt,
                        sessionId = parsed.sessionId,
                    ),
                )
            } else {
                GatewayMeResult.Failure(
                    GatewayFailure(response.status, "gateway/invalid-response", "gateway me response was incomplete"),
                )
            }
        } catch (e: GatewayTransportException) {
            GatewayMeResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
    }

    private fun parseTokenResponse(response: PlainHttpResponse): GatewayAuthResult {
        if (response.status !in 200..299) {
            return GatewayAuthResult.Failure(failureFrom(response))
        }
        val parsed = runCatching {
            WireJson.decodeFromString(GatewayTokenResponse.serializer(), response.body)
        }.getOrNull()
        if (
            parsed?.ok != true ||
            parsed.accessToken == null ||
            parsed.refreshToken == null ||
            parsed.expiresIn == null ||
            parsed.refreshExpiresIn == null
        ) {
            return GatewayAuthResult.Failure(
                GatewayFailure(response.status, "gateway/invalid-response", "gateway token response was incomplete"),
            )
        }
        val issuedAt = now()
        return GatewayAuthResult.Success(
            GatewaySession(
                accessToken = parsed.accessToken,
                refreshToken = parsed.refreshToken,
                expiresAt = issuedAt + parsed.expiresIn * 1000L,
                refreshExpiresAt = issuedAt + parsed.refreshExpiresIn * 1000L,
                csrfToken = parsed.csrfToken,
                ownerId = parsed.owner?.id,
                sessionId = parsed.sessionId,
            ),
        )
    }

    private fun failureFrom(response: PlainHttpResponse): GatewayFailure {
        val parsed = runCatching {
            WireJson.decodeFromString(GatewayErrorEnvelope.serializer(), response.body)
        }.getOrNull()
        val code = parsed?.error?.code?.takeIf { it.isNotBlank() } ?: "gateway/http-${response.status}"
        val message = parsed?.error?.message?.takeIf { it.isNotBlank() } ?: "gateway request failed"
        val retryAfter = response.headers("Retry-After").firstOrNull()?.trim()?.toLongOrNull()
        return GatewayFailure(response.status, code, message, retryAfter)
    }

    private suspend fun request(
        baseUrl: String,
        method: String,
        route: String,
        body: String?,
        accessToken: String?,
    ): PlainHttpResponse {
        val url = try {
            resolveHarnessWireUrl(baseUrl, route).text
        } catch (e: IllegalArgumentException) {
            throw GatewayTransportException("gateway/invalid-base-url", e.message ?: "invalid gateway base URL")
        }
        val headers = buildList {
            if (accessToken != null) add("Authorization" to "Bearer $accessToken")
            add("Accept" to "application/json")
        }
        val request = PlainHttpRequest(
            method = method,
            url = url,
            headers = headers,
            body = body,
            bodyContentType = if (body != null) "application/json; charset=utf-8" else null,
            connectTimeoutMs = 10_000L,
            readTimeoutMs = 30_000L,
        )
        return try {
            http.execute(request)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            throw GatewayTransportException("gateway/unreachable", e.message ?: "gateway unreachable")
        }
    }
}

private class GatewayTransportException(val code: String, message: String) : Exception(message)

@Serializable
private data class GatewayLoginRequest(
    val launchToken: String? = null,
    val ownerSecret: String? = null,
    val pairingCode: String? = null,
)

@Serializable
private data class GatewayRefreshRequest(val refreshToken: String)

@Serializable
private data class GatewayLogoutRequest(
    val refreshToken: String? = null,
    val all: Boolean = false,
)

@Serializable
private data class GatewayOwner(val id: String? = null)

@Serializable
private data class GatewayTokenResponse(
    val ok: Boolean = false,
    val tokenType: String? = null,
    val accessToken: String? = null,
    val refreshToken: String? = null,
    val expiresIn: Long? = null,
    val refreshExpiresIn: Long? = null,
    val csrfToken: String? = null,
    val owner: GatewayOwner? = null,
    val sessionId: String? = null,
)

@Serializable
private data class GatewayMeResponse(
    val ok: Boolean = false,
    val owner: GatewayOwner? = null,
    val auth: String? = null,
    val expiresAt: Long? = null,
    val sessionId: String? = null,
)

@Serializable
private data class GatewayLogoutResponse(
    val ok: Boolean = false,
    val revoked: Boolean = false,
)

@Serializable
private data class GatewayErrorEnvelope(
    val ok: Boolean = false,
    val error: GatewayErrorBody? = null,
)

@Serializable
private data class GatewayErrorBody(
    val code: String? = null,
    val message: String? = null,
)
