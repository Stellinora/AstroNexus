package com.labteto.dshmobile.ui.screens.main

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.labteto.dshmobile.core.wire.dto.SessionModelsValue
import com.labteto.dshmobile.shared.resources.Res
import com.labteto.dshmobile.shared.resources.chat_details_title
import com.labteto.dshmobile.shared.resources.chat_export
import com.labteto.dshmobile.shared.resources.chat_history_title
import com.labteto.dshmobile.shared.resources.chat_model_change
import com.labteto.dshmobile.shared.resources.chat_status_error
import com.labteto.dshmobile.shared.resources.chat_status_idle
import com.labteto.dshmobile.shared.resources.chat_status_running
import com.labteto.dshmobile.shared.resources.chatlist_needs_action
import com.labteto.dshmobile.shared.resources.chatlist_hide
import com.labteto.dshmobile.shared.resources.chatlist_open
import com.labteto.dshmobile.shared.resources.chatlist_show
import com.labteto.dshmobile.shared.resources.chatlist_session_archive
import com.labteto.dshmobile.shared.resources.chatlist_session_copy_id
import com.labteto.dshmobile.shared.resources.chatlist_session_fork
import com.labteto.dshmobile.shared.resources.chatlist_session_rename
import com.labteto.dshmobile.shared.resources.hold_session_actions
import com.labteto.dshmobile.shared.resources.ink_chat_files_tab
import com.labteto.dshmobile.shared.resources.panel_workspace
import com.labteto.dshmobile.shared.resources.trajectory_title
import com.labteto.dshmobile.ui.adaptive.ListControl
import com.labteto.dshmobile.ui.components.DsIcons
import com.labteto.dshmobile.ui.components.DsIconButton
import com.labteto.dshmobile.ui.components.DsMenu
import com.labteto.dshmobile.ui.components.FeatherIcons
import com.labteto.dshmobile.ui.components.MenuItem
import com.labteto.dshmobile.ui.components.StateDot
import com.labteto.dshmobile.ui.components.StateDotState
import com.labteto.dshmobile.ui.components.clickable
import com.labteto.dshmobile.ui.components.localizedCount
import com.labteto.dshmobile.ui.components.rememberDsHaptics
import com.labteto.dshmobile.ui.components.skeleton
import com.labteto.dshmobile.ui.theme.DsShapes
import com.labteto.dshmobile.ui.theme.DsSizes
import com.labteto.dshmobile.ui.theme.DsSpacing
import com.labteto.dshmobile.ui.theme.DsTheme
import com.labteto.dshmobile.ui.theme.DsType

/** The views of a session the app offers: the conversation, its ledger, and the files it touched. */
enum class ChatTab { Chat, Trajectory, Files }

/** The state the small lamp beside the session title reports. */
enum class SessionStatus { Idle, Running, NeedsYou, Error }

/** From this font scale the title and the model line may each take a second line rather than being cut to a few letters. */
private const val LARGE_TEXT_SCALE = 1.3f

/** How wide the loading shimmer stands in for the model line. */
private val MODEL_SKELETON_WIDTH = 132.dp

/** The title block's inset from its own edges: room for its press ripple around the text. */
private val TITLE_INSET = 8.dp

/**
 * The session chrome: one row and a hairline.
 *
 * Left is the list control, then a small status lamp, then the title block (title over the model,
 * whose tap opens the model picker). Right holds the `⋯` actions menu and the session-panel button.
 * History, Trajectory, Files, Workspace and the session's own actions all live in that menu, so the
 * bar is only the row above the conversation.
 */
@Composable
fun ChatTopBar(
    title: String,
    models: SessionModelsValue?,
    status: SessionStatus,
    detailsOpen: Boolean,
    onOpenDrawer: () -> Unit,
    onOpenModels: () -> Unit,
    /** Opens the details panel. Null leaves the details button out (iOS has no panel yet). */
    onOpenDetails: (() -> Unit)?,
    onRename: () -> Unit = {},
    onFork: () -> Unit = {},
    onArchive: () -> Unit = {},
    onExport: () -> Unit = {},
    onCopyId: () -> Unit = {},
    onOpenHistory: () -> Unit = {},
    onOpenTrajectory: () -> Unit = {},
    onOpenFiles: () -> Unit = {},
    onOpenWorkspace: () -> Unit = {},
    /** The number on the Files entry. */
    fileCount: Int = 0,
    /** Whether a session is open. With none (a fresh install, an empty harness, everything archived) there is no model to name yet. */
    sessionOpen: Boolean = true,
    /**
     * False when the open session is a subagent child: its model belongs to the parent, and the
     * host refuses a switch from here, so the model line states the model instead of offering a picker.
     */
    modelsEnabled: Boolean = true,
    /**
     * What the leading button is. On a phone it opens the chat list drawer; beside a docked list it
     * shows or hides that pane; where a hinge pins the list in place it is not drawn at all.
     * [onOpenDrawer] is the click handler for all three.
     */
    listControl: ListControl = ListControl.OpenDrawer,
    /** False hides the `⋯` button on hosts that have no session actions (iOS). */
    showMoreActions: Boolean = true,
    modifier: Modifier = Modifier,
) {
    val colors = DsTheme.colors
    val haptics = rememberDsHaptics()
    Column(modifier.fillMaxWidth().background(colors.bgBase)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .padding(start = DsSpacing.tiny, end = DsSpacing.medium),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(DsSpacing.tiny),
        ) {
            when (listControl) {
                ListControl.OpenDrawer -> DsIconButton(
                    icon = FeatherIcons.Menu,
                    contentDescription = stringResource(Res.string.chatlist_open),
                    onClick = onOpenDrawer,
                    tint = colors.labelSecondary,
                    iconSize = 20.dp,
                )
                // The list is a pane: the same slot becomes its switch. The pane's own edge shows
                // which way it goes, so the glyph is one drawing for both states and the words say
                // what the tap will do.
                ListControl.Collapse, ListControl.Expand -> DsIconButton(
                    icon = FeatherIcons.Sidebar,
                    contentDescription = stringResource(
                        if (listControl == ListControl.Collapse) Res.string.chatlist_hide else Res.string.chatlist_show,
                    ),
                    onClick = onOpenDrawer,
                    tint = colors.labelSecondary,
                    iconSize = 20.dp,
                )
                // Nothing to open or hide: keep the bar's rhythm with a little start padding instead.
                ListControl.None -> Spacer(Modifier.width(DsSpacing.small))
            }
            SessionStatusDot(status)
            // The only elastic item in the row: it takes what the icons leave and wraps or ellipsizes
            // its own text, so the right-hand icons are never pushed off the edge.
            TitleBlock(
                title = title,
                models = models,
                sessionOpen = sessionOpen,
                switchable = modelsEnabled,
                onClick = { haptics.tap(); onOpenModels() },
                modifier = Modifier.weight(1f),
            )
            if (showMoreActions) {
                DsMenu(
                    anchor = {
                        Icon(
                            FeatherIcons.MoreHorizontal,
                            contentDescription = stringResource(Res.string.hold_session_actions),
                            tint = colors.labelSecondary,
                            modifier = Modifier.size(20.dp),
                        )
                    },
                    items = sessionMenuItems(
                        sessionOpen = sessionOpen,
                        fileCount = fileCount,
                        onRename = onRename,
                        onFork = onFork,
                        onArchive = onArchive,
                        onExport = onExport,
                        onCopyId = onCopyId,
                        onOpenHistory = onOpenHistory,
                        onOpenTrajectory = onOpenTrajectory,
                        onOpenFiles = onOpenFiles,
                        onOpenWorkspace = onOpenWorkspace,
                    ),
                )
            }
            if (!detailsOpen && onOpenDetails != null) {
                DsIconButton(
                    icon = FeatherIcons.Info,
                    contentDescription = stringResource(Res.string.chat_details_title),
                    onClick = onOpenDetails,
                    tint = colors.labelTertiary,
                    iconSize = 18.dp,
                )
            }
        }
        BarHairline()
    }
}

/** The small lamp between the list control and the title. */
@Composable
private fun SessionStatusDot(status: SessionStatus) {
    val colors = DsTheme.colors
    val color = when (status) {
        SessionStatus.Idle -> colors.success
        SessionStatus.Running -> colors.accent
        SessionStatus.NeedsYou -> colors.warnLabel
        SessionStatus.Error -> colors.error
    }
    val label = stringResource(
        when (status) {
            SessionStatus.Idle -> Res.string.chat_status_idle
            SessionStatus.Running -> Res.string.chat_status_running
            SessionStatus.NeedsYou -> Res.string.chatlist_needs_action
            SessionStatus.Error -> Res.string.chat_status_error
        },
    )
    Box(
        Modifier
            .size(20.dp)
            .clearAndSetSemantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(8.dp)
                .clip(DsShapes.pillFull)
                .background(color),
        )
    }
}

/** The `⋯` menu: session actions, then history, then the views. */
@Composable
private fun sessionMenuItems(
    sessionOpen: Boolean,
    fileCount: Int,
    onRename: () -> Unit,
    onFork: () -> Unit,
    onArchive: () -> Unit,
    onExport: () -> Unit,
    onCopyId: () -> Unit,
    onOpenHistory: () -> Unit,
    onOpenTrajectory: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenWorkspace: () -> Unit,
): List<MenuItem> = buildList {
    add(MenuItem(stringResource(Res.string.chatlist_session_rename), FeatherIcons.Edit3, enabled = sessionOpen, onClick = onRename))
    add(MenuItem(stringResource(Res.string.chatlist_session_fork), FeatherIcons.GitBranch, enabled = sessionOpen, onClick = onFork))
    add(MenuItem(stringResource(Res.string.chatlist_session_archive), FeatherIcons.Archive, enabled = sessionOpen, onClick = onArchive))
    add(MenuItem(stringResource(Res.string.chat_export), FeatherIcons.Download, enabled = sessionOpen, onClick = onExport))
    add(MenuItem(stringResource(Res.string.chatlist_session_copy_id), DsIcons.ContentCopy, enabled = sessionOpen, onClick = onCopyId))
    add(
        MenuItem(
            stringResource(Res.string.chat_history_title),
            FeatherIcons.List,
            dividerBefore = true,
            enabled = sessionOpen,
            onClick = onOpenHistory,
        ),
    )
    add(
        MenuItem(
            stringResource(Res.string.trajectory_title),
            FeatherIcons.Activity,
            dividerBefore = true,
            enabled = sessionOpen,
            onClick = onOpenTrajectory,
        ),
    )
    add(
        MenuItem(
            stringResource(Res.string.ink_chat_files_tab, localizedCount(fileCount)),
            FeatherIcons.FileText,
            enabled = sessionOpen,
            onClick = onOpenFiles,
        ),
    )
    add(MenuItem(stringResource(Res.string.panel_workspace), FeatherIcons.Folder, enabled = sessionOpen, onClick = onOpenWorkspace))
}

/**
 * The session title with the model underneath, as one control.
 *
 * `session.models` returns `deepseek-official / deepseek-v4-pro / max`, which is not what anyone
 * calls it, so the subtitle uses the catalog's display names. The whole block is the tap target for
 * the model picker, drawn with no border or fill: the chevron on the subtitle says it opens something.
 * [switchable] is false on a subagent child, whose model the parent owns: the subtitle stays and the
 * chevron and the tap go, because a picker there could only be refused. With no session open there is
 * no model line, and the block carries the title alone.
 *
 * A screen reader reads the block as one node: the title, then the model, then "Change model" as
 * what activating it does.
 */
@Composable
private fun TitleBlock(
    title: String,
    models: SessionModelsValue?,
    sessionOpen: Boolean,
    switchable: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = DsTheme.colors
    // At a large text size each line wraps to a second line instead of being cut to a few letters.
    val maxLines = if (LocalDensity.current.fontScale >= LARGE_TEXT_SCALE) 2 else 1
    val tappable = sessionOpen && switchable
    val changeModel = stringResource(Res.string.chat_model_change)
    val interaction = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
    val tap = if (tappable) {
        Modifier.clickable(
            interactionSource = interaction,
            indication = androidx.compose.material3.ripple(),
            onClickLabel = changeModel,
            role = Role.Button,
            onClick = onClick,
        )
    } else {
        Modifier
    }
    Column(
        modifier = modifier
            .heightIn(min = DsSizes.touchTarget)
            .clip(DsShapes.control)
            .then(tap)
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = TITLE_INSET, vertical = 2.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        if (title.isNotBlank()) {
            Text(
                title,
                style = DsType.title17,
                color = colors.labelPrimary,
                maxLines = maxLines,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (sessionOpen) {
            ModelLine(models = models, switchable = switchable, maxLines = maxLines)
        }
    }
}

/** The model's display name and reasoning tier, quietly, with a chevron when the model can be switched. */
@Composable
private fun ModelLine(models: SessionModelsValue?, switchable: Boolean, maxLines: Int) {
    val colors = DsTheme.colors
    if (models == null) {
        // Loading, with a session on its way: a shimmer the size of the line it stands in for.
        Box(
            Modifier
                .padding(vertical = 3.dp)
                .width(MODEL_SKELETON_WIDTH)
                .height(14.dp)
                .skeleton(colors.bgLayer2, colors.hover, DsShapes.pillFull),
        )
        return
    }
    val current = models.current
    val group = models.groups.firstOrNull { it.id == current.provider }
    val model = group?.models?.firstOrNull { it.id == current.model }
    // A selection without an effort runs on the adapter's default; the line names that default
    // rather than leaving a reasoning model looking tierless (the same rule the host's picker uses).
    val effectiveEffort = current.reasoningEffort ?: model?.reasoning?.defaultEffort
    val effort = model?.reasoning?.efforts?.firstOrNull { it.id == effectiveEffort }
    val modelLabel = model?.name ?: technicalDisplay(current.model)

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(DsSpacing.tiny),
    ) {
        if (!models.routable) {
            StateDot(StateDotState.Warning, size = 6.dp)
        }
        Text(
            modelLabel,
            style = DsType.small13,
            color = colors.labelSecondary,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
            // The model name is the one elastic label in the line: the tier ("High") and the
            // chevron keep their natural width, so the name gets every pixel left rather than
            // splitting the row with the tier and truncating early.
            modifier = Modifier.weight(1f, fill = false),
        )
        effort?.let {
            Text(
                it.name,
                style = DsType.small13,
                color = colors.labelTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 72.dp),
            )
        }
        if (switchable) {
            Icon(
                DsIcons.KeyboardArrowDown,
                contentDescription = null,
                tint = colors.labelSecondary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

/** The hairline that closes the bar. */
@Composable
private fun BarHairline() {
    Spacer(
        Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(DsTheme.colors.borderL1),
    )
}
