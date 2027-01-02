package com.labteto.dshmobile.distribution

import android.content.Intent
import javax.inject.Inject
import javax.inject.Singleton

/** The AstroNexus distribution has no in-app purchases or tip settlement. */
@Singleton
class DistributionStartup @Inject constructor() {
    fun start() = Unit
}

/** No intent means anything to this distribution. */
@Suppress("UNUSED_PARAMETER")
fun handleDistributionIntent(intent: Intent?) = Unit
