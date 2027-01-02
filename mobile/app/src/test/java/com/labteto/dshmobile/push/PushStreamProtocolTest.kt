package com.labteto.dshmobile.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PushStreamProtocolTest {
    private fun eventsFrom(input: String): List<SseEvent> {
        val events = mutableListOf<SseEvent>()
        val parser = SseParser { events += it }
        input.split('\n').forEach(parser::onLine)
        // Kotlin may or may not keep the empty line produced by a trailing newline; make the
        // terminator explicit so each test feeds the same line sequence.
        if (input.endsWith('\n')) parser.onLine("")
        return events
    }

    @Test
    fun `dispatches an event only after its blank-line terminator`() {
        val events = eventsFrom("event: push\ndata: {\"v\":1,\"kind\":\"job.completed\"}\n\n")

        assertEquals(1, events.size)
        assertEquals("push", events.single().event)
        assertEquals("""{"v":1,"kind":"job.completed"}""", events.single().data)
    }

    @Test
    fun `joins multiple data lines with newlines and parses the payload`() {
        val events = eventsFrom(
            "event: push\n" +
                "data: {\"v\":1,\"kind\":\"job.completed\",\n" +
                "data: \"ts\":1,\"target\":{\"jobId\":\"j1\"}}\n\n",
        )

        val payload = PushPayloadParser.parse(events.single().data)
        assertEquals("job.completed", payload?.kind)
        assertEquals(1L, payload?.ts)
        assertEquals("j1", payload?.target?.jobId)
    }

    @Test
    fun `ignores heartbeat comments`() {
        val events = eventsFrom(
            ": keepalive\n\n: keepalive\n\nevent: push\ndata: {\"v\":1,\"kind\":\"job.completed\"}\n\n",
        )

        assertEquals(1, events.size)
        assertEquals("job.completed", PushPayloadParser.parse(events.single().data)?.kind)
    }

    @Test
    fun `handles CRLF line endings`() {
        val events = eventsFrom(
            ": keepalive\r\nevent: push\r\ndata: {\"v\":1,\"kind\":\"job.completed\"}\r\n\r\n",
        )

        assertEquals(1, events.size)
        assertEquals("push", events.single().event)
        assertEquals("job.completed", PushPayloadParser.parse(events.single().data)?.kind)
    }

    @Test
    fun `strips at most one space after the field colon`() {
        val events = eventsFrom("data:  two spaces\n\n")

        assertEquals(" two spaces", events.single().data)
    }

    @Test
    fun `drops an unterminated event when the stream disconnects`() {
        val events = mutableListOf<SseEvent>()
        val parser = SseParser { events += it }
        parser.onLine("event: push")
        parser.onLine("data: {\"v\":1,\"kind\":\"job.completed\"}")
        parser.onDisconnect()
        parser.onLine("")

        assertTrue(events.isEmpty())
    }

    @Test
    fun `resets the event type after each dispatch`() {
        val events = eventsFrom("event: push\ndata: first\n\ndata: second\n\n")

        assertEquals(listOf("push", null), events.map { it.event })
        assertEquals(listOf("first", "second"), events.map { it.data })
    }

    @Test
    fun `does not dispatch an event with no data lines`() {
        assertTrue(eventsFrom("event: push\n\n: keepalive\n\n").isEmpty())
    }

    @Test
    fun `backoff doubles to its cap and resets after a successful connection`() {
        val backoff = PushStreamBackoff(initialDelayMs = 1_000L, maxDelayMs = 5_000L)

        assertEquals(1_000L, backoff.nextDelayMs())
        assertEquals(2_000L, backoff.nextDelayMs())
        assertEquals(4_000L, backoff.nextDelayMs())
        assertEquals(5_000L, backoff.nextDelayMs())
        assertEquals(5_000L, backoff.nextDelayMs())
        backoff.reset()
        assertEquals(1_000L, backoff.nextDelayMs())
    }
}
