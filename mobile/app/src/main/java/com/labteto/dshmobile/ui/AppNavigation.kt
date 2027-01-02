package com.labteto.dshmobile.ui

import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Destinations that an external link (or a push notification click) can request. */
sealed interface AppDeepLink {
    /** `astronexus://devices/updates` — the read-only client update history. */
    data object Updates : AppDeepLink

    /** `astronexus://job/<jobId>` — a delegated owner task's safe detail. */
    data class Job(val jobId: String) : AppDeepLink
}

/**
 * One process-wide pending link. MainActivity publishes a fully parsed link only after a Gateway
 * connection exists; the root [AppRoot] consumes it once its screen is closed. A newer link
 * replaces an older one, which matches the single-activity, latest-intent behaviour of the app.
 */
@Singleton
class AppNavigation @Inject constructor() {
    private val _pending = MutableStateFlow<AppDeepLink?>(null)
    val pending: StateFlow<AppDeepLink?> = _pending.asStateFlow()

    fun open(link: AppDeepLink) {
        _pending.value = link
    }

    fun consume() {
        _pending.value = null
    }
}

/**
 * Route one `astronexus://` URI to a destination. Kept pure so the scheme/host/path rules can be
 * unit-tested without an Android Uri. Query parameters are not part of the route today.
 */
private val APP_LINK_ID = Regex("^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")

fun appDeepLinkOf(scheme: String?, host: String?, pathSegments: List<String>): AppDeepLink? {
    if (scheme != "astronexus") return null
    return when (host) {
        "devices" -> if (pathSegments == listOf("updates")) AppDeepLink.Updates else null
        "job" -> pathSegments
            .singleOrNull()
            ?.takeIf(APP_LINK_ID::matches)
            ?.let { AppDeepLink.Job(it) }
        else -> null
    }
}
