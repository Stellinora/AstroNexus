package com.labteto.dshmobile.ui.screens.push

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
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
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.labteto.dshmobile.push.PushStatus
import com.labteto.dshmobile.push.PushUiState

/**
 * The Settings row. The actual controls live in [PushSettingsScreen]; the row carries the one-line
 * status so the connection card says whether push is on without opening it.
 */
@Composable
fun PushSettingsRow(
    state: PushUiState,
    onOpen: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text("推送通知", style = MaterialTheme.typography.bodyLarge)
            Text(
                when {
                    state.enabled && state.distributor != null -> "已启用 · ${state.distributor}"
                    state.enabled -> "已启用 · 等待分发器"
                    else -> "长连接优先，UnifiedPush 兜底"
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
    }
}

/**
 * Enable/disable UnifiedPush, show the distributor and registration state, and explain what to
 * install when the phone has no distributor. This screen never displays the endpoint or its keys.
 */
@Composable
fun PushSettingsScreen(
    onClose: () -> Unit,
    viewModel: PushSettingsViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val canPost by viewModel.canPost.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    var localError by remember { mutableStateOf<String?>(null) }
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        viewModel.notificationPermissionChanged()
    }
    LaunchedEffect(Unit) { viewModel.refresh() }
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
                "推送通知",
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onClose) { Text("返回") }
        }
        Text(
            "接收审批、提问和任务完成提醒。App 存活时长连接优先，UnifiedPush 作为兜底；不依赖 Google Play 服务，也不使用 FCM。",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            "App 进程或后台长连接存活时，推送事件优先走 App 自己的长连接；" +
                "UnifiedPush 作为 App 被终止或流不可用时的兜底。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Card(Modifier.fillMaxWidth()) {
            Column(
                Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("启用推送通知", style = MaterialTheme.typography.titleMedium)
                        Text(
                            if (state.enabled) "已启用" else "未启用",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(
                        checked = state.enabled,
                        onCheckedChange = { checked ->
                            localError = null
                            if (checked) {
                                if (activity == null) {
                                    localError = "无法打开 UnifiedPush 分发器选择界面。"
                                } else {
                                    viewModel.enable(activity)
                                }
                            } else {
                                viewModel.disable()
                            }
                        },
                    )
                }
                Text(statusText(state), style = MaterialTheme.typography.bodySmall)
                if (state.temporary) {
                    Text(
                        "当前端点由分发器标记为临时端点。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        localError?.let { error ->
            Text(error, color = MaterialTheme.colorScheme.error)
        }

        if (!canPost) {
            Card(Modifier.fillMaxWidth()) {
                Column(
                    Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("通知权限未授予", style = MaterialTheme.typography.titleSmall)
                    Text(
                        "审批和任务完成提醒需要通知权限才能显示。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(
                        onClick = {
                            permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        },
                    ) { Text("授予通知权限") }
                }
            }
        }

        Card(Modifier.fillMaxWidth()) {
            Column(
                Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text("分发器", style = MaterialTheme.typography.titleSmall)
                Text(
                    "当前分发器：${distributorLabel(context, state.distributor)}",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    if (state.distributorAvailable) {
                        "系统检测到至少一个 UnifiedPush 分发器。"
                    } else {
                        "系统没有检测到 UnifiedPush 分发器。"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (state.distributor == null) {
                    Spacer(Modifier.height(2.dp))
                    Text(
                        "启用时系统会要求选择分发器。如果没有可选项，请先安装 ntfy 或其他支持 " +
                            "UnifiedPush 的分发器；ntfy 不需要 VAPID。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }

        state.error?.let { error ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp)) {
                    Text("状态", style = MaterialTheme.typography.titleSmall)
                    Text(error, color = MaterialTheme.colorScheme.error)
                }
            }
        }

        if (state.enabled) {
            TextButton(
                onClick = { activity?.let { viewModel.enable(it) } },
            ) { Text("重新选择分发器 / 重试") }
        }

        Text(
            "推送只包含事件类型和定位 ID，不包含会话正文。审批与提问使用高优先级通知，" +
                "任务完成使用普通优先级通知。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

private fun statusText(state: PushUiState): String = when (state.status) {
    PushStatus.REGISTERED ->
        if (state.connectedGateway) "已注册到 Gateway。" else "已注册；等待 Gateway 连接后刷新注册。"
    PushStatus.REGISTERING ->
        if (state.connectedGateway) "正在向 Gateway 注册..." else "等待 Gateway 连接后注册..."
    PushStatus.ERROR -> "注册失败，请查看下方说明。"
    PushStatus.NO_DISTRIBUTOR -> "没有可用的 UnifiedPush 分发器。"
    PushStatus.TEMPORARY_UNAVAILABLE -> "分发器暂时不可用。"
    PushStatus.DISABLED -> "已停用。"
    PushStatus.IDLE ->
        if (state.endpointPresent) "已获得推送端点，等待 Gateway 连接。" else "等待分发器返回推送端点。"
}

private fun distributorLabel(context: Context, packageName: String?): String {
    if (packageName == null) return "未选择"
    return runCatching {
        val pm = context.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString()
    }.getOrDefault(packageName)
}

private fun Context.findActivity(): Activity? {
    var current: Context = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return null
}
