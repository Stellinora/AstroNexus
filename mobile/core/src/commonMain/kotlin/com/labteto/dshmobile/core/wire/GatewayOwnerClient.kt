package com.labteto.dshmobile.core.wire

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

sealed interface GatewayOwnerResult {
    data class Success(val value: JsonElement) : GatewayOwnerResult
    data class Failure(val error: GatewayFailure) : GatewayOwnerResult
}

/**
 * Unary owner-route client (`/_astronexus/...`) for the Android app.
 *
 * These routes are not DSH RPC envelopes: the Gateway forwards the existing owner API JSON shape.
 * The client uses the same Gateway bearer and refresh rules as [GatewayRpcTransport], but carries
 * plain JSON instead of a `client-request` envelope.
 */
class GatewayOwnerClient(
    private val baseUrl: String,
    private val http: PlainHttp,
    private val tokens: GatewayTokenSource,
) {
    suspend fun get(
        route: String,
        query: Map<String, String> = emptyMap(),
    ): GatewayOwnerResult = request("GET", route, query, null)

    suspend fun post(route: String, body: String): GatewayOwnerResult =
        request("POST", route, emptyMap(), body)

    private suspend fun request(
        method: String,
        route: String,
        query: Map<String, String>,
        body: String?,
    ): GatewayOwnerResult {
        val firstToken = try {
            tokens.accessToken()
        } catch (e: GatewayReauthRequired) {
            return GatewayOwnerResult.Failure(
                GatewayFailure(401, "gateway/unauthorized", e.message ?: "gateway re-authentication required"),
            )
        } catch (e: GatewayRefreshFailed) {
            return GatewayOwnerResult.Failure(
                GatewayFailure(0, e.code, e.message ?: "gateway refresh failed"),
            )
        }
        val first = try {
            execute(method, route, query, body, firstToken)
        } catch (e: GatewayOwnerTransportException) {
            return GatewayOwnerResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
        if (first.status != 401) return parse(first)
        val nextToken = try {
            tokens.refreshAfterUnauthorized(firstToken)
        } catch (e: GatewayReauthRequired) {
            return GatewayOwnerResult.Failure(
                GatewayFailure(401, "gateway/unauthorized", e.message ?: "gateway re-authentication required"),
            )
        } catch (e: GatewayRefreshFailed) {
            return GatewayOwnerResult.Failure(
                GatewayFailure(0, e.code, e.message ?: "gateway refresh failed"),
            )
        }
        return try {
            parse(execute(method, route, query, body, nextToken))
        } catch (e: GatewayOwnerTransportException) {
            GatewayOwnerResult.Failure(GatewayFailure(0, e.code, e.message ?: e.code))
        }
    }

    private suspend fun execute(
        method: String,
        route: String,
        query: Map<String, String>,
        body: String?,
        accessToken: String,
    ): PlainHttpResponse {
        val url = try {
            var resolved = resolveHarnessWireUrl(baseUrl, route)
            query.forEach { (name, value) -> resolved = resolved.withQueryParameter(name, value) }
            resolved.text
        } catch (e: IllegalArgumentException) {
            throw GatewayOwnerTransportException("gateway/invalid-base-url", e.message ?: "invalid gateway base URL")
        }
        val headers = buildList {
            add("Authorization" to "Bearer $accessToken")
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
            throw GatewayOwnerTransportException("gateway/unreachable", e.message ?: "gateway unreachable")
        }
    }

    private fun parse(response: PlainHttpResponse): GatewayOwnerResult {
        val parsed = runCatching { WireJson.parseToJsonElement(response.body) }.getOrNull()
        if (response.status !in 200..299) {
            return GatewayOwnerResult.Failure(failureFrom(response.status, parsed))
        }
        if (parsed is JsonObject && parsed["ok"]?.jsonPrimitive?.booleanOrNull == false) {
            return GatewayOwnerResult.Failure(failureFrom(response.status, parsed))
        }
        if (parsed == null) {
            return GatewayOwnerResult.Failure(
                GatewayFailure(response.status, "gateway/invalid-response", "owner response was not JSON"),
            )
        }
        return GatewayOwnerResult.Success(parsed)
    }

    private fun failureFrom(status: Int, parsed: JsonElement?): GatewayFailure {
        val message = (parsed as? JsonObject)
            ?.get("error")
            ?.let { runCatching { it.jsonObject["message"]?.jsonPrimitive?.content }.getOrNull() }
            ?.takeIf { it.isNotBlank() }
            ?: "owner request failed"
        val code = when (status) {
            401 -> "gateway/unauthorized"
            403 -> "gateway/forbidden"
            else -> "gateway/owner-$status"
        }
        return GatewayFailure(status, code, message)
    }
}

private class GatewayOwnerTransportException(val code: String, message: String) : Exception(message)
