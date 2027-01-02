package com.labteto.dshmobile.push

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Request bodies for the Gateway push routes.
 *
 * UnifiedPush is the only provider this app registers: the endpoint is the delivery capability and
 * the two Web Push keys let the Gateway encrypt to it. FCM/Firebase is deliberately absent.
 */
object PushWire {
    const val PROVIDER = "unifiedpush"
    const val PLATFORM = "android"

    fun registerBody(
        endpoint: String,
        p256dh: String,
        auth: String,
        appVersion: String,
    ): String = buildJsonObject {
        put("provider", PROVIDER)
        put("platform", PLATFORM)
        put("token", endpoint)
        put(
            "keys",
            buildJsonObject {
                put("p256dh", p256dh)
                put("auth", auth)
            },
        )
        put("appVersion", appVersion)
    }.toString()

    fun unregisterBody(subscriptionId: String): String = buildJsonObject {
        put("subscriptionId", subscriptionId)
    }.toString()

    fun unregisterAllBody(): String = buildJsonObject {
        put("all", true)
    }.toString()

    fun unregisterByTokenBody(endpoint: String): String = buildJsonObject {
        put("token", endpoint)
        put("provider", PROVIDER)
    }.toString()
}
