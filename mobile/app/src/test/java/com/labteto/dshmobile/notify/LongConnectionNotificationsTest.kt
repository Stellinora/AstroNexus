package com.labteto.dshmobile.notify

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LongConnectionNotificationsTest {
    @Test
    fun `a posted long-connection notification is recent only for its session and channel`() {
        val tracker = LongConnectionNotifications()
        assertFalse(tracker.wasRecentlyShown("session-1", DshNotifications.CHANNEL_ACTION))

        tracker.mark("session-1", DshNotifications.CHANNEL_ACTION)

        assertTrue(tracker.wasRecentlyShown("session-1", DshNotifications.CHANNEL_ACTION))
        assertFalse(tracker.wasRecentlyShown("session-1", DshNotifications.CHANNEL_COMPLETIONS))
        assertFalse(tracker.wasRecentlyShown("session-2", DshNotifications.CHANNEL_ACTION))
    }

    @Test
    fun `blank session ids are ignored`() {
        val tracker = LongConnectionNotifications()
        tracker.mark("", DshNotifications.CHANNEL_ACTION)
        assertFalse(tracker.wasRecentlyShown("", DshNotifications.CHANNEL_ACTION))
    }
}
