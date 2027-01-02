package com.labteto.dshmobile.ui.screens.push

import android.app.Activity
import androidx.lifecycle.ViewModel
import com.labteto.dshmobile.notify.DshNotifications
import com.labteto.dshmobile.push.PushRepository
import com.labteto.dshmobile.push.PushUiState
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

@HiltViewModel
class PushSettingsViewModel @Inject constructor(
    private val repository: PushRepository,
    private val notifications: DshNotifications,
) : ViewModel() {
    val state: StateFlow<PushUiState> = repository.state

    private val _canPost = MutableStateFlow(notifications.canPost())
    val canPost: StateFlow<Boolean> = _canPost.asStateFlow()

    init {
        repository.refreshDistributor()
    }

    fun refresh() {
        _canPost.value = notifications.canPost()
        repository.refreshDistributor()
    }

    fun notificationPermissionChanged() {
        _canPost.value = notifications.canPost()
    }

    fun enable(activity: Activity) {
        repository.enable(activity)
    }

    fun disable() {
        repository.disable()
    }
}
