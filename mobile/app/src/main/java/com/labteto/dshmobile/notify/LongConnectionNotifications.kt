package com.labteto.dshmobile.notify

import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Recently shown long-connection notifications.
 *
 * While the app's own connection is alive, DSH approvals/questions/completions arrive through the
 * long connection. UnifiedPush is the fallback for when that process is gone; if the long
 * connection just posted the same session + channel, the push must not duplicate it. This tracker
 * only records what was actually posted (not notifications suppressed because the user was
 * already looking at the session).
 */
@Singleton
class LongConnectionNotifications @Inject constructor() {
    private val recent = ConcurrentHashMap<String, Long>()

    fun mark(sessionId: String, channel: String) {
        if (sessionId.isBlank()) return
        val now = System.currentTimeMillis()
        recent[key(sessionId, channel)] = now
        prune(now)
    }

    fun wasRecentlyShown(sessionId: String, channel: String, windowMs: Long = WINDOW_MS): Boolean {
        if (sessionId.isBlank()) return false
        val shownAt = recent[key(sessionId, channel)] ?: return false
        return System.currentTimeMillis() - shownAt <= windowMs
    }

    private fun key(sessionId: String, channel: String): String = "$sessionId\u001f$channel"

    private fun prune(now: Long) {
        recent.entries.removeIf { now - it.value > WINDOW_MS }
        while (recent.size > MAX_ENTRIES) {
            val oldest = recent.entries.minByOrNull { it.value } ?: break
            recent.remove(oldest.key, oldest.value)
        }
    }

    private companion object {
        const val WINDOW_MS = 30_000L
        const val MAX_ENTRIES = 512
    }
}
