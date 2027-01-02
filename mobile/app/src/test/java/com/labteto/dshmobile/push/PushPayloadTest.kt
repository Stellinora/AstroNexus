package com.labteto.dshmobile.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushPayloadTest {
    @Test
    fun `parses the v1 payload and its locating ids`() {
        val payload = PushPayloadParser.parse(
            """{"v":1,"id":"opaque-id","kind":"approval.requested","ts":1798512088,""" +
                """"target":{"sessionId":"session-1","requestId":"request-1"}}""",
        )

        assertNotNull(payload)
        assertEquals(1, payload!!.version)
        assertEquals("approval.requested", payload.kind)
        assertEquals(1798512088L, payload.ts)
        assertEquals("session-1", payload.target.sessionId)
        assertEquals("request-1", payload.target.requestId)
    }

    @Test
    fun `rejects malformed JSON, a missing kind and an unsupported version`() {
        assertNull(PushPayloadParser.parse("not json"))
        assertNull(PushPayloadParser.parse("""{"v":1,"ts":1}"""))
        assertNull(PushPayloadParser.parse("""{"v":2,"kind":"job.completed"}"""))
        assertNull(PushPayloadParser.parse("""{"v":"1","kind":"job.completed"}"""))
    }

    @Test
    fun `ignores content fields and unknown target ids`() {
        val payload = PushPayloadParser.parse(
            """{"v":1,"kind":"job.completed","ts":1,"title":"secret title","body":"secret body","target":{"sessionId":"session-1","jobId":"job-1","text":"secret target","ownerSecret":"never"}}""",
        )

        assertNotNull(payload)
        assertEquals("session-1", payload!!.target.sessionId)
        assertEquals("job-1", payload.target.jobId)
        assertNull(payload.target.deviceId)
        val notification = payload.notificationContent()
        assertNotNull(notification)
        assertFalse(notification!!.title.contains("secret"))
        assertFalse(notification.text.contains("secret"))
    }

    @Test
    fun `maps approvals and questions to the action channel`() {
        val approval = PushPayload(1, "approval.requested", 1L, PushTarget(sessionId = "s1"))
            .notificationContent()
        val question = PushPayload(1, "question.requested", 1L, PushTarget(sessionId = "s1"))
            .notificationContent()

        assertEquals("needs_action", approval!!.channel)
        assertEquals("查看", approval.actionLabel)
        assertEquals("needs_action", question!!.channel)
        assertTrue(question.text.isNotBlank())
    }

    @Test
    fun `maps completion kinds to the completion channel`() {
        listOf(
            "job.completed",
            "job.failed",
            "session.completed",
            "session.failed",
            "client.update.completed",
            "client.update.failed",
        ).forEach { kind ->
            val notification = PushPayload(1, kind, 1L, PushTarget()).notificationContent()
            assertEquals(kind, "completions", notification!!.channel)
            assertNull(notification.actionLabel)
        }
    }

    @Test
    fun `ignores unknown kinds instead of showing a placeholder`() {
        assertNull(PushPayload(1, "message.created", 1L, PushTarget()).notificationContent())
    }

    @Test
    fun `notification id is stable per kind and target`() {
        val target = PushTarget(sessionId = "s1", jobId = "j1")
        assertEquals(
            pushNotificationId("job.completed", target),
            pushNotificationId("job.completed", target.copy()),
        )
        assertTrue(
            pushNotificationId("job.completed", target) !=
                pushNotificationId("job.completed", target.copy(jobId = "j2")),
        )
        assertTrue(
            pushNotificationId("job.completed", target) !=
                pushNotificationId("job.failed", target),
        )
    }
    @Test
    fun `client updates open the update history and task jobs open their detail`() {
        assertEquals("astronexus://devices/updates", pushDeepLinkFor("client.update.completed"))
        assertEquals("astronexus://devices/updates", pushDeepLinkFor("client.update.failed"))
        assertEquals(
            "astronexus://job/j1",
            pushDeepLinkFor("job.completed", PushTarget(jobId = "j1")),
        )
        assertEquals(
            "astronexus://job/j1",
            pushDeepLinkFor("job.failed", PushTarget(jobId = "j1", sessionId = "s1")),
        )
        assertEquals(null, pushDeepLinkFor("job.completed"))
        assertEquals(null, pushDeepLinkFor("session.completed", PushTarget(sessionId = "s1")))
    }

}
