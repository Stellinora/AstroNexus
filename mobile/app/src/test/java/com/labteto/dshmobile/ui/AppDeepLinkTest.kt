package com.labteto.dshmobile.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppDeepLinkTest {
    @Test
    fun `devices updates is routed to the update history`() {
        assertEquals(
            AppDeepLink.Updates,
            appDeepLinkOf("astronexus", "devices", listOf("updates")),
        )
    }

    @Test
    fun `job links carry one validated owner task id`() {
        assertEquals(
            AppDeepLink.Job("j1"),
            appDeepLinkOf("astronexus", "job", listOf("j1")),
        )
        assertNull(appDeepLinkOf("astronexus", "job", emptyList()))
        assertNull(appDeepLinkOf("astronexus", "job", listOf("j1", "extra")))
        assertNull(appDeepLinkOf("astronexus", "job", listOf("bad id")))
    }

    @Test
    fun `other schemes hosts and paths are not routed`() {
        assertEquals(
            null,
            appDeepLinkOf("https", "devices", listOf("updates")),
        )
        assertNull(appDeepLinkOf("astronexus", "devices", listOf("updates", "extra")))
        assertNull(appDeepLinkOf("astronexus", "session", listOf("s1")))
    }
}
