package com.labteto.dshmobile.notify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class NotificationIdsTest {
    @Test
    fun `session ids are stable per session and separate channels`() {
        val action = sessionNotificationId("session-1", DshNotifications.CHANNEL_ACTION)
        val completions = sessionNotificationId("session-1", DshNotifications.CHANNEL_COMPLETIONS)

        assertEquals(action, sessionNotificationId("session-1", DshNotifications.CHANNEL_ACTION))
        assertNotEquals(action, completions)
        assertNotEquals(action, sessionNotificationId("session-2", DshNotifications.CHANNEL_ACTION))
    }
}
