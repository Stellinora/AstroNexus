package com.labteto.dshmobile.ui.screens.owner

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.labteto.dshmobile.connection.ConnectionManager
import com.labteto.dshmobile.connection.ConnectionPhase
import com.labteto.dshmobile.connection.GatewayOwnerApi
import com.labteto.dshmobile.core.wire.GatewayOwnerResult
import com.labteto.dshmobile.data.SessionStore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class OwnerTaskDetailUiState(
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val task: OwnerTaskDetail? = null,
    val error: String? = null,
)

/**
 * Read-only detail for one delegated job/task. It backs `astronexus://job/<jobId>` and the owner
 * task list's safe projection; the deep link's id is treated as the owner task id.
 */
@HiltViewModel
class OwnerTaskDetailViewModel @Inject constructor(
    private val ownerApi: GatewayOwnerApi,
    private val connectionManager: ConnectionManager,
    private val sessionStore: SessionStore,
) : ViewModel() {
    private val _state = MutableStateFlow(OwnerTaskDetailUiState())
    val state: StateFlow<OwnerTaskDetailUiState> = _state.asStateFlow()

    private var requestedTaskId: String? = null

    /** Load once per id; a recomposition with the same id must not refetch. */
    fun load(taskId: String) {
        if (requestedTaskId == taskId && (_state.value.loading || _state.value.loaded)) return
        requestedTaskId = taskId
        fetch(taskId)
    }

    fun refresh() {
        requestedTaskId?.let(::fetch)
    }

    /** Ask the shared session store to open the task's origin conversation. */
    fun openOriginSession(sessionId: String) {
        if (sessionId.isBlank()) return
        viewModelScope.launch { sessionStore.openSession(sessionId) }
    }

    private fun fetch(taskId: String) {
        if (_state.value.loading) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        }
        if (host == null) {
            _state.update {
                it.copy(
                    loading = false,
                    loaded = true,
                    task = null,
                    error = "未连接到 Gateway，无法读取任务详情。",
                )
            }
            return
        }
        _state.update { it.copy(loading = true, loaded = true, error = null) }
        viewModelScope.launch {
            when (
                val result = ownerApi.getRoute(
                    host,
                    "/_astronexus/tasks/get",
                    mapOf("taskId" to taskId),
                )
            ) {
                is GatewayOwnerResult.Success -> {
                    val task = parseOwnerTaskDetail(result.value)
                    if (task == null) {
                        _state.update {
                            it.copy(loading = false, task = null, error = "任务详情解析失败。")
                        }
                    } else {
                        _state.update {
                            it.copy(loading = false, task = task, error = null)
                        }
                    }
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(loading = false, task = null, error = result.error.message)
                }
            }
        }
    }
}
