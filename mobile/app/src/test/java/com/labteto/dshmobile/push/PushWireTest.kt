package com.labteto.dshmobile.push

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushWireTest {
    @Test
    fun `register body carries the unifiedpush endpoint, keys and app version`() {
        val body = PushWire.registerBody(
            endpoint = "https://push.example.test/abc",
            p256dh = "p256dh-key",
            auth = "auth-secret",
            appVersion = "1.2.3",
        )
        val json = Json.parseToJsonElement(body).jsonObject

        assertEquals("unifiedpush", json.getValue("provider").jsonPrimitive.content)
        assertEquals("android", json.getValue("platform").jsonPrimitive.content)
        assertEquals("https://push.example.test/abc", json.getValue("token").jsonPrimitive.content)
        assertEquals("1.2.3", json.getValue("appVersion").jsonPrimitive.content)
        val keys = json.getValue("keys").jsonObject
        assertEquals("p256dh-key", keys.getValue("p256dh").jsonPrimitive.content)
        assertEquals("auth-secret", keys.getValue("auth").jsonPrimitive.content)
        assertFalse(body.contains("fcm", ignoreCase = true))
        assertFalse(body.contains("firebase", ignoreCase = true))
        assertFalse(body.contains("sessionId"))
    }

    @Test
    fun `unregister body uses only the subscription id`() {
        val json = Json.parseToJsonElement(PushWire.unregisterBody("agpush_abc")).jsonObject

        assertEquals(setOf("subscriptionId"), json.keys)
        assertEquals("agpush_abc", json.getValue("subscriptionId").jsonPrimitive.content)
    }

    @Test
    fun `unregister all and by-token bodies use the contract fields`() {
        val all = Json.parseToJsonElement(PushWire.unregisterAllBody()).jsonObject
        assertTrue(all.getValue("all").jsonPrimitive.content.toBoolean())

        val byToken = Json.parseToJsonElement(PushWire.unregisterByTokenBody("https://push.example.test/abc"))
            .jsonObject
        assertEquals("https://push.example.test/abc", byToken.getValue("token").jsonPrimitive.content)
        assertEquals("unifiedpush", byToken.getValue("provider").jsonPrimitive.content)
    }
}
