package com.labteto.dshmobile.ui.screens.main

import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.labteto.dshmobile.core.wire.dto.ModelCatalogModel
import com.labteto.dshmobile.core.wire.dto.ModelProviderGroup
import com.labteto.dshmobile.core.wire.dto.ModelSelection
import com.labteto.dshmobile.core.wire.dto.SessionModelsValue
import com.labteto.dshmobile.ui.theme.DshTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/**
 * The chat's top bar: one row for the status lamp, the title and the model, with the actions menu
 * and the details button at the end.
 */
class ChatTopBarTest {
    @get:Rule val compose = createComposeRule()

    private val models = SessionModelsValue(
        current = ModelSelection(provider = "deepseek", model = "deepseek-chat"),
        routable = true,
        groups = listOf(
            ModelProviderGroup("deepseek", "DeepSeek", listOf(ModelCatalogModel("deepseek-chat", "DeepSeek-V3.2"))),
        ),
    )

    /** The bar's own row and its hairline. */
    private val barOnly = 53.dp

    private fun bar(
        title: String = "Fix the login crash",
        status: SessionStatus = SessionStatus.Idle,
        sessionOpen: Boolean = true,
        modelsEnabled: Boolean = true,
        onOpenModels: () -> Unit = {},
    ) {
        compose.setContent {
            DshTheme {
                ChatTopBar(
                    title = title,
                    models = models,
                    status = status,
                    detailsOpen = false,
                    onOpenDrawer = {},
                    onOpenModels = onOpenModels,
                    onOpenDetails = {},
                    sessionOpen = sessionOpen,
                    modelsEnabled = modelsEnabled,
                    modifier = Modifier.testTag("bar"),
                )
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun theBarIsOneRowAndAHairline() {
        bar()

        compose.onNodeWithTag("bar").assertHeightIsEqualTo(barOnly)
    }

    // ----- the title block -----

    @Test
    fun theTitleAndTheModelAreOneControlThatOpensThePicker() {
        var opened = 0
        bar(onOpenModels = { opened++ })

        compose.onNodeWithText("DeepSeek-V3.2").assertHasClickAction().performClick()

        assertEquals(1, opened)
    }

    @Test
    fun aSubagentChildStatesItsModelWithoutOfferingAPicker() {
        var opened = 0
        bar(modelsEnabled = false, onOpenModels = { opened++ })

        compose.onNodeWithText("DeepSeek-V3.2").assertHasNoClickAction()
        compose.onNodeWithText("Fix the login crash").assertHasNoClickAction()
        assertEquals(0, opened)
    }

    @Test
    fun withNoSessionOpenOnlyTheTitleIsDrawn() {
        bar(title = "Start here", sessionOpen = false)

        compose.onNodeWithText("Start here").assertHasNoClickAction()
        compose.onNodeWithText("DeepSeek-V3.2").assertDoesNotExist()
    }
}
