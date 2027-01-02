package com.labteto.dshmobile.notify

/**
 * Stable notification id for one session + channel.
 *
 * Shared by the long-connection observer and UnifiedPush so a push and a DSH event for the same
 * session replace one another instead of stacking. Channel offsets keep the action and completion
 * channels apart; the session hash keeps sessions apart.
 */
fun sessionNotificationId(sessionId: String, channel: String): Int {
    val offset = when (channel) {
        DshNotifications.CHANNEL_ACTION -> 2000
        DshNotifications.CHANNEL_CONNECTION -> 3000
        else -> 1000
    }
    val base = ((sessionId.hashCode() % 1000) + 1000) % 1000
    return base + offset
}
