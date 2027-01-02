package com.labteto.dshmobile.push

/** One Server-Sent Event: its optional event type and its data lines joined with `\n`. */
data class SseEvent(
    val event: String?,
    val data: String,
)

/**
 * Line-oriented Server-Sent Events parser.
 *
 * The Gateway stream uses `event: push`, one or more `data:` lines, blank-line event delimiters
 * and `: keepalive` comments. This parser is deliberately independent of OkHttp so the framing
 * rules can be unit tested without a socket. It does not interpret the payload itself.
 */
class SseParser(
    private val onEvent: (SseEvent) -> Unit,
) {
    private val data = StringBuilder()
    private var eventType: String? = null
    private var hasData = false

    /**
     * Feed one line, without its trailing `\n` (a trailing `\r` from CRLF is tolerated).
     *
     * Comments are ignored; a blank line dispatches the event only when at least one `data:` line
     * was seen, then resets both the data buffer and the event type.
     */
    fun onLine(rawLine: String) {
        val line = rawLine.removeSuffix("\r")
        if (line.isEmpty()) {
            dispatch()
            return
        }
        if (line.startsWith(":")) return
        val colon = line.indexOf(':')
        val field = if (colon < 0) line else line.substring(0, colon)
        val rawValue = if (colon < 0) "" else line.substring(colon + 1)
        val value = if (rawValue.startsWith(" ")) rawValue.substring(1) else rawValue
        when (field) {
            "data" -> {
                if (hasData) data.append('\n')
                data.append(value)
                hasData = true
            }
            "event" -> eventType = value
            // `id`, `retry` and unknown fields are intentionally ignored.
        }
    }

    /** The stream ended: an event that was not terminated by a blank line is discarded. */
    fun onDisconnect() {
        reset()
    }

    private fun dispatch() {
        if (hasData) {
            onEvent(SseEvent(event = eventType, data = data.toString()))
        }
        reset()
    }

    private fun reset() {
        data.setLength(0)
        eventType = null
        hasData = false
    }
}

/**
 * Deterministic reconnect backoff for one stream.
 *
 * Starts at [initialDelayMs], doubles up to [maxDelayMs], and resets once a connection succeeds.
 * Keeping it separate from the socket loop makes the retry policy testable without waiting.
 */
internal class PushStreamBackoff(
    private val initialDelayMs: Long = 1_000L,
    private val maxDelayMs: Long = 30_000L,
) {
    init {
        require(initialDelayMs > 0) { "initialDelayMs must be positive" }
        require(maxDelayMs >= initialDelayMs) { "maxDelayMs must not be below initialDelayMs" }
    }

    private var next = initialDelayMs

    fun nextDelayMs(): Long {
        val delay = next
        next = if (next > maxDelayMs / 2) maxDelayMs else next * 2
        return delay
    }

    fun reset() {
        next = initialDelayMs
    }
}
