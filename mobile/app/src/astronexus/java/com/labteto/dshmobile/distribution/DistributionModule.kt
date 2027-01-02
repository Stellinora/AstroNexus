package com.labteto.dshmobile.distribution

import com.labteto.dshmobile.ui.screens.connect.BuiltInHarness
import com.labteto.dshmobile.ui.screens.connect.NoBuiltInHarness
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent

/**
 * The AstroNexus distribution: no built-in harness, no in-app billing, and no background checks.
 */
@Module
@InstallIn(SingletonComponent::class)
object DistributionModule {
    @Provides
    fun builtInHarness(): BuiltInHarness = NoBuiltInHarness

    @Provides
    fun backgroundChecks(): BackgroundChecks = object : BackgroundChecks {
        override suspend fun runIfDue() = Unit
    }
}
