package com.labteto.dshmobile.ui.screens.settings

import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.ViewModel
import com.labteto.dshmobile.R
import com.labteto.dshmobile.notify.DshNotifications
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * System-level notification state for the Settings screen: app notifications enabled, the
 * POST_NOTIFICATIONS permission, and the importance of each channel. In-app preferences stay in
 * [SettingsViewModel]; this only mirrors what Android's own notification settings currently allow.
 */
@HiltViewModel
class NotificationSettingsViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val notifications: DshNotifications,
) : ViewModel() {
    data class ChannelState(
        val id: String,
        val title: String,
        val enabled: Boolean,
    )

    data class State(
        val notificationsEnabled: Boolean = true,
        val canPost: Boolean = true,
        val channels: List<ChannelState> = emptyList(),
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        notifications.ensureChannels()
        val manager = context.getSystemService(NotificationManager::class.java)
        val channels = listOf(
            DshNotifications.CHANNEL_ACTION to R.string.notif_channel_action,
            DshNotifications.CHANNEL_COMPLETIONS to R.string.notif_channel_completions,
            DshNotifications.CHANNEL_CONNECTION to R.string.notif_channel_connection,
            DshNotifications.CHANNEL_UPDATES to R.string.notif_channel_updates,
        ).map { (id, title) ->
            val channel = manager?.getNotificationChannel(id)
            ChannelState(
                id = id,
                title = context.getString(title),
                enabled = channel != null && channel.importance != NotificationManager.IMPORTANCE_NONE,
            )
        }
        _state.value = State(
            notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled(),
            canPost = notifications.canPost(),
            channels = channels,
        )
    }
}
