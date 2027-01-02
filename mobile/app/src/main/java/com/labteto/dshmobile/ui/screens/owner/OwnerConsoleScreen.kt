package com.labteto.dshmobile.ui.screens.owner

import android.content.ClipData
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.labteto.dshmobile.ui.components.DsDialog
import java.io.File

private val TERMINAL_TASK_STATES = setOf("done", "failed", "cancelled")

/** The Settings row that opens the read-only owner console. */
@Composable
fun OwnerConsoleRow(onOpen: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Owner 控制台", style = MaterialTheme.typography.bodyLarge)
            Text(
                "设备 / 任务 / 会话 / 身份域",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
    }
}

/**
 * Owner view over four Gateway read routes plus task cancel, device rename/rotate/revoke, and session
 * export/archive/unarchive/delete. Every destructive or externally visible mutation is gated by its
 * own dialog; exports are shared through a FileProvider URI instead of being pasted into the intent.
 */
@Composable
fun OwnerConsoleScreen(
    onClose: () -> Unit,
    viewModel: OwnerConsoleViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var confirmTask by remember { mutableStateOf<OwnerTaskSummary?>(null) }
    var confirmDevice by remember { mutableStateOf<OwnerDeviceSummary?>(null) }
    var rotateDevice by remember { mutableStateOf<OwnerDeviceSummary?>(null) }
    var renamingDevice by remember { mutableStateOf<OwnerDeviceSummary?>(null) }
    var renameLabel by remember { mutableStateOf("") }
    var routeDevice by remember { mutableStateOf<OwnerDeviceSummary?>(null) }
    var pendingRouteAction by remember { mutableStateOf<Pair<OwnerDeviceSummary, String>?>(null) }
    var pendingSessionAction by remember {
        mutableStateOf<Pair<OwnerSessionSummary, Boolean>?>(null)
    }
    var confirmDeleteSession by remember { mutableStateOf<OwnerSessionSummary?>(null) }
    var detailTaskId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { viewModel.refresh() }
    LaunchedEffect(state.exportReady) {
        val ready = state.exportReady ?: return@LaunchedEffect
        val launched = runCatching {
            val file = File(ready.path)
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                file,
            )
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "application/json"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, ready.displayName)
                clipData = ClipData.newRawUri("session export", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(send, "分享会话导出").apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(chooser)
        }.isSuccess
        if (launched) viewModel.consumeExportReady()
    }
    detailTaskId?.let { taskId ->
        OwnerTaskDetailScreen(
            taskId = taskId,
            onClose = { detailTaskId = null },
            onOpenSession = {
                detailTaskId = null
                onClose()
            },
        )
        return
    }
    BackHandler(onBack = onClose)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "Owner 控制台",
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onClose) { Text("返回") }
        }
        Text(
            if (state.hostName.isEmpty()) "只读 owner 数据" else "当前 Gateway：${state.hostName}",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (state.loading) {
                Text("正在读取…", style = MaterialTheme.typography.bodySmall)
            }
            TextButton(
                onClick = { viewModel.refresh() },
                enabled = !state.loading,
            ) { Text("刷新") }
        }
        state.error?.let { error ->
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        state.actionError?.let { error ->
            Text(error, color = MaterialTheme.colorScheme.error)
        }

        Section("设备", state.devices.size) {
            if (state.devices.isEmpty()) {
                EmptyLine("没有设备记录")
            }
            state.devices.forEach { device ->
                EntryCard(
                    title = device.label,
                    subtitle = listOfNotNull(
                        device.agentId.takeIf { it != device.label },
                        device.kind.takeIf { it.isNotEmpty() },
                        device.status.takeIf { it.isNotEmpty() },
                        if (device.online) "在线" else "离线",
                        device.version?.let { "v$it" },
                        device.dshVersion?.let { "DSH $it" },
                        when {
                            device.rotationPending -> "轮换待设备认证"
                            device.rotationRequestedAt != null -> "轮换已请求"
                            else -> null
                        },
                        device.route?.let(::deviceRouteSummary),
                        device.update?.let { update ->
                            when {
                                update.state != null -> "更新 ${update.state}" +
                                    (update.targetVersion?.let { " → $it" } ?: "")
                                update.supported == "none" -> "不支持客户端更新"
                                else -> null
                            }
                        },
                    ).joinToString(" · "),
                    action = if (device.status != "revoked") {
                        {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                TextButton(
                                    onClick = { routeDevice = device },
                                    enabled = state.busyDeviceId == null,
                                ) { Text("路由") }
                                TextButton(
                                    onClick = {
                                        renameLabel = device.label
                                        renamingDevice = device
                                    },
                                    enabled = state.busyDeviceId == null,
                                ) { Text("改名") }
                                if (!device.rotationPending && device.rotationRequestedAt == null) {
                                    TextButton(
                                        onClick = { rotateDevice = device },
                                        enabled = state.busyDeviceId == null,
                                    ) { Text("轮换") }
                                }
                                TextButton(
                                    onClick = { confirmDevice = device },
                                    enabled = state.busyDeviceId == null,
                                ) {
                                    Text(if (state.busyDeviceId == device.agentId) "处理中…" else "撤销设备")
                                }
                            }
                        }
                    } else {
                        null
                    },
                )
            }
        }

        Section("任务", state.tasks.size) {
            if (state.tasks.isEmpty()) {
                EmptyLine("没有任务记录")
            }
            state.tasks.forEach { task ->
                EntryCard(
                    title = task.objective.ifEmpty { task.taskId },
                    subtitle = listOfNotNull(
                        task.state.takeIf { it.isNotEmpty() },
                        task.agentId.takeIf { it.isNotEmpty() },
                        task.projectId?.let { "project $it" },
                        task.originSessionId?.let { "session $it" },
                    ).joinToString(" · "),
                    action = {
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            TextButton(onClick = { detailTaskId = task.taskId }) { Text("详情") }
                            if (task.state !in TERMINAL_TASK_STATES) {
                                TextButton(
                                    onClick = { confirmTask = task },
                                    enabled = state.busyTaskId == null,
                                ) {
                                    Text(if (state.busyTaskId == task.taskId) "取消中…" else "取消任务")
                                }
                            }
                        }
                    },
                )
            }
        }

        Section("会话", state.sessions.size) {
            if (state.sessions.isEmpty()) {
                EmptyLine("没有会话记录")
            }
            state.sessions.forEach { session ->
                EntryCard(
                    title = session.title?.takeIf { it.isNotBlank() } ?: session.sessionId,
                    subtitle = listOfNotNull(
                        session.archived.takeIf { it }?.let { "已归档" },
                        session.live.takeIf { it }?.let { "活动中" },
                        session.domainId?.let { "domain $it" },
                    ).joinToString(" · "),
                    action = {
                        Column(horizontalAlignment = Alignment.End) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                TextButton(
                                    onClick = { viewModel.exportSession(session.sessionId) },
                                    enabled = state.exportingSessionId == null,
                                ) {
                                    Text(if (state.exportingSessionId == session.sessionId) "导出中…" else "导出")
                                }
                                if (session.archived) {
                                    TextButton(
                                        onClick = { pendingSessionAction = session to false },
                                        enabled = state.busySessionId == null,
                                    ) {
                                        Text(
                                            if (state.busySessionId == session.sessionId) "处理中…" else "取消归档",
                                        )
                                    }
                                } else if (!session.live) {
                                    // The owner route refuses to archive a session with active work.
                                    TextButton(
                                        onClick = { pendingSessionAction = session to true },
                                        enabled = state.busySessionId == null,
                                    ) {
                                        Text(
                                            if (state.busySessionId == session.sessionId) "处理中…" else "归档",
                                        )
                                    }
                                }
                            }
                            if (!session.live) {
                                TextButton(
                                    onClick = { confirmDeleteSession = session },
                                    enabled = state.busySessionId == null,
                                    colors = ButtonDefaults.textButtonColors(
                                        contentColor = MaterialTheme.colorScheme.error,
                                    ),
                                ) { Text("删除") }
                            }
                        }
                    },
                )
            }
        }

        Section("身份域", state.domains.size) {
            if (state.domains.isEmpty()) {
                EmptyLine("没有身份域记录")
            }
            state.domains.forEach { domain ->
                EntryCard(
                    title = listOfNotNull(domain.label, domain.id).distinct().joinToString(" · "),
                    subtitle = listOfNotNull(
                        domain.isDefault.takeIf { it }?.let { "默认域" },
                        domain.archived.takeIf { it }?.let { "已归档" },
                        domain.defaultMode?.let { "默认 $it" },
                        domain.allowedModes.takeIf { it.isNotEmpty() }?.joinToString("/"),
                        domain.description,
                    ).joinToString(" · "),
                )
            }
        }
    }

    confirmTask?.let { task ->
        DsDialog(
            title = "取消任务？",
            onDismiss = { if (state.busyTaskId == null) confirmTask = null },
        ) {
            Text(
                "将通知设备停止任务 ${task.taskId}。已经产生的部分结果可能保留在设备上。",
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { confirmTask = null },
                    enabled = state.busyTaskId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        confirmTask = null
                        viewModel.cancelTask(task.taskId)
                    },
                    enabled = state.busyTaskId == null,
                ) { Text("确认取消") }
            }
        }
    }

    confirmDevice?.let { device ->
        DsDialog(
            title = "撤销设备？",
            onDismiss = { if (state.busyDeviceId == null) confirmDevice = null },
        ) {
            Text(
                "将立即撤销设备 ${device.label}（${device.agentId}）的凭据与租约，之后需要重新配对才能使用。",
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { confirmDevice = null },
                    enabled = state.busyDeviceId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        confirmDevice = null
                        viewModel.revokeDevice(device.agentId)
                    },
                    enabled = state.busyDeviceId == null,
                ) { Text("确认撤销") }
            }
        }
    }

    rotateDevice?.let { device ->
        DsDialog(
            title = "轮换设备令牌？",
            onDismiss = { if (state.busyDeviceId == null) rotateDevice = null },
        ) {
            Text(
                "设备 ${device.label}（${device.agentId}）将在下次认证时收到新令牌，旧令牌在宽限期后失效。",
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { rotateDevice = null },
                    enabled = state.busyDeviceId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        rotateDevice = null
                        viewModel.rotateDevice(device.agentId)
                    },
                    enabled = state.busyDeviceId == null,
                ) { Text("确认轮换") }
            }
        }
    }

    renamingDevice?.let { device ->
        DsDialog(
            title = "重命名设备？",
            onDismiss = { if (state.busyDeviceId == null) renamingDevice = null },
        ) {
            Text(
                "设备 ${device.agentId} 的新名称：",
                style = MaterialTheme.typography.bodyMedium,
            )
            OutlinedTextField(
                value = renameLabel,
                onValueChange = { renameLabel = it },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { renamingDevice = null },
                    enabled = state.busyDeviceId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        val name = renameLabel.trim()
                        renamingDevice = null
                        viewModel.renameDevice(device.agentId, name)
                    },
                    enabled = renameLabel.isNotBlank() && state.busyDeviceId == null,
                ) { Text("确认改名") }
            }
        }
    }

    routeDevice?.let { device ->
        val route = device.route
        DsDialog(
            title = "设备路由",
            onDismiss = { if (state.busyDeviceId == null) routeDevice = null },
        ) {
            Text(
                "设备 ${device.label}（${device.agentId}）",
                style = MaterialTheme.typography.bodyMedium,
            )
            Text(
                route?.let(::deviceRouteSummary) ?: "尚无路由记录",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            route?.providerName?.let { Text("provider: $it") }
            route?.toolName?.let { Text("tool: $it") }
            route?.requires?.takeIf { it.isNotEmpty() }?.let {
                Text("requires: ${it.joinToString(", ")}")
            }
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(
                        onClick = { routeDevice = null },
                        enabled = state.busyDeviceId == null,
                    ) { Text("返回") }
                    if (route?.enabled == true) {
                        TextButton(
                            onClick = {
                                pendingRouteAction = device to "disable"
                                routeDevice = null
                            },
                            enabled = state.busyDeviceId == null,
                        ) { Text("禁用路由") }
                    } else {
                        TextButton(
                            onClick = {
                                routeDevice = null
                                viewModel.setDeviceRouteEnabled(device.agentId, true)
                            },
                            enabled = state.busyDeviceId == null,
                        ) { Text("启用路由") }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (route?.primary != true) {
                        TextButton(
                            onClick = {
                                routeDevice = null
                                viewModel.setDeviceRoutePrimary(device.agentId)
                            },
                            enabled = state.busyDeviceId == null,
                        ) { Text("设为主设备") }
                    }
                    TextButton(
                        onClick = {
                            pendingRouteAction = device to "clear"
                            routeDevice = null
                        },
                        enabled = state.busyDeviceId == null,
                    ) { Text("清除覆盖") }
                }
            }
        }
    }

    pendingRouteAction?.let { (device, action) ->
        val disable = action == "disable"
        DsDialog(
            title = if (disable) "禁用设备路由？" else "清除设备路由覆盖？",
            onDismiss = { if (state.busyDeviceId == null) pendingRouteAction = null },
        ) {
            Text(
                if (disable) {
                    "将禁用设备 ${device.label}（${device.agentId}）的委派路由，相关设备工具会从当前会话的工具表中移除。"
                } else {
                    "将清除设备 ${device.label}（${device.agentId}）的本地路由覆盖，恢复系统推导的默认 provider、tool 与启用状态。"
                },
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { pendingRouteAction = null },
                    enabled = state.busyDeviceId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        pendingRouteAction = null
                        if (disable) {
                            viewModel.setDeviceRouteEnabled(device.agentId, false)
                        } else {
                            viewModel.clearDeviceRoute(device.agentId)
                        }
                    },
                    enabled = state.busyDeviceId == null,
                ) { Text(if (disable) "确认禁用" else "确认清除") }
            }
        }
    }

    confirmDeleteSession?.let { session ->
        DsDialog(
            title = "永久删除会话？",
            onDismiss = { if (state.busySessionId == null) confirmDeleteSession = null },
        ) {
            Text(
                "将永久删除会话 ${session.title?.takeIf { it.isNotBlank() } ?: session.sessionId} 及其独占产物，不能恢复。",
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { confirmDeleteSession = null },
                    enabled = state.busySessionId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        confirmDeleteSession = null
                        viewModel.deleteSession(session.sessionId)
                    },
                    enabled = state.busySessionId == null,
                    colors = ButtonDefaults.textButtonColors(
                        contentColor = MaterialTheme.colorScheme.error,
                    ),
                ) { Text("确认删除") }
            }
        }
    }

    pendingSessionAction?.let { (session, archive) ->
        DsDialog(
            title = if (archive) "归档会话？" else "取消归档？",
            onDismiss = { if (state.busySessionId == null) pendingSessionAction = null },
        ) {
            Text(
                if (archive) {
                    "将归档会话 ${session.title?.takeIf { it.isNotBlank() } ?: session.sessionId}。归档后会话不再出现在活跃列表，历史仍保留。"
                } else {
                    "将取消归档会话 ${session.title?.takeIf { it.isNotBlank() } ?: session.sessionId}，恢复到活跃列表。"
                },
                style = MaterialTheme.typography.bodyMedium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    onClick = { pendingSessionAction = null },
                    enabled = state.busySessionId == null,
                ) { Text("返回") }
                TextButton(
                    onClick = {
                        pendingSessionAction = null
                        viewModel.setSessionArchived(session.sessionId, archive)
                    },
                    enabled = state.busySessionId == null,
                ) { Text(if (archive) "确认归档" else "确认取消归档") }
            }
        }
    }
}

private fun deviceRouteSummary(route: OwnerDeviceRoute): String {
    val parts = buildList {
        add(
            when (route.enablement) {
                "enabled" -> "路由已启用"
                "disabled" -> "路由已禁用"
                else -> "路由未配置"
            },
        )
        if (route.primary) add("主设备")
        route.providerName?.let { add("provider $it") }
        route.toolName?.let { add("tool $it") }
    }
    return parts.joinToString(" · ")
}

@Composable
private fun Section(
    title: String,
    count: Int,
    content: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(
            "$title（$count）",
            style = MaterialTheme.typography.titleMedium,
        )
        content()
    }
}

@Composable
private fun EntryCard(
    title: String,
    subtitle: String,
    action: (@Composable () -> Unit)? = null,
) {
    Card(Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(title, style = MaterialTheme.typography.bodyLarge)
                if (subtitle.isNotEmpty()) {
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            action?.invoke()
        }
    }
}

@Composable
private fun EmptyLine(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
