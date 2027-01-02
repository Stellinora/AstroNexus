package com.labteto.dshmobile.ui.screens.settings

import android.Manifest
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.labteto.dshmobile.R
import com.labteto.dshmobile.ui.components.DsRowItem
import com.labteto.dshmobile.ui.components.ToggleRow
import com.labteto.dshmobile.ui.screens.push.PushSettingsRow
import com.labteto.dshmobile.ui.screens.push.PushSettingsViewModel

/**
 * GitHub-style notification settings: explain and open the system page, show each channel, and
 * keep the app's own switches and the UnifiedPush entry in one place.
 */
@Composable
fun NotificationSettingsScreen(
    onClose: () -> Unit,
    onOpenPush: () -> Unit,
    settingsViewModel: SettingsViewModel,
    pushViewModel: PushSettingsViewModel,
    notificationViewModel: NotificationSettingsViewModel = hiltViewModel(),
) {
    val settings by settingsViewModel.state.collectAsStateWithLifecycle()
    val pushState by pushViewModel.state.collectAsStateWithLifecycle()
    val system by notificationViewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        notificationViewModel.refresh()
        pushViewModel.notificationPermissionChanged()
    }

    LaunchedEffect(Unit) { notificationViewModel.refresh() }
    LifecycleResumeEffect(Unit) {
        notificationViewModel.refresh()
        onPauseOrDispose {}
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
                "通知设置",
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onClose) { Text("返回") }
        }
        Text(
            "系统通知权限、通知分类和 App 内提醒都在这里管理。通知只提示需要你注意的事件，正文仍在打开 App 后拉取。",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        SettingsCard("系统通知") {
            DsRowItem(
                title = if (system.notificationsEnabled) "系统通知已开启" else "系统通知已关闭",
                subtitle = if (system.notificationsEnabled) "点击管理 Android 通知权限和分类" else "点击打开系统通知设置",
                showChevron = true,
                onClick = { openAppNotificationSettings(context) },
            )
            if (!system.canPost) {
                DsRowItem(
                    title = "授予通知权限",
                    subtitle = "Android 13 及以上需要允许通知才能显示提醒",
                    onClick = { permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) },
                )
            }
        }

        SettingsCard("通知分类") {
            system.channels.forEach { channel ->
                DsRowItem(
                    title = channel.title,
                    subtitle = if (channel.enabled) "已开启" else "已关闭",
                    showChevron = true,
                    onClick = { openChannelSettings(context, channel.id) },
                )
            }
            Text(
                "每一类通知的优先级、声音和锁屏显示由 Android 系统控制；点击分类进入系统设置。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        SettingsCard("应用内提醒") {
            ToggleRow(
                stringResource(R.string.settings_notifications_turn),
                settings.notifyTurnComplete,
                stringResource(R.string.settings_notifications_turn_hint),
            ) { settingsViewModel.set { it.copy(notifyTurnComplete = !it.notifyTurnComplete) } }
            ToggleRow(
                stringResource(R.string.settings_notifications_goal),
                settings.notifyGoal,
                stringResource(R.string.settings_notifications_goal_hint),
            ) { settingsViewModel.set { it.copy(notifyGoal = !it.notifyGoal) } }
            ToggleRow(
                stringResource(R.string.settings_notifications_action),
                settings.notifyNeedsAction,
                stringResource(R.string.settings_notifications_action_hint),
            ) { settingsViewModel.set { it.copy(notifyNeedsAction = !it.notifyNeedsAction) } }
        }

        SettingsCard("后台连接") {
            ToggleRow(
                stringResource(R.string.settings_background),
                settings.keepConnectedInBackground,
                stringResource(R.string.settings_background_hint),
            ) { settingsViewModel.set { it.copy(keepConnectedInBackground = !it.keepConnectedInBackground) } }
            Text(
                "开启后 App 在后台保持长连接；App 存活时推送事件优先走长连接，UnifiedPush 作为 App 被终止时的兜底。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        SettingsCard("UnifiedPush 推送") {
            PushSettingsRow(state = pushState, onOpen = onOpenPush)
            Text(
                "不依赖 GMS/FCM；需要安装 ntfy 等 UnifiedPush 分发器。App 被终止或长连接不可用时由它唤醒；App 存活时优先走 Gateway push 流。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun openAppNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    if (context !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
}

private fun openChannelSettings(context: Context, channelId: String) {
    val intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
    if (context !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
}
