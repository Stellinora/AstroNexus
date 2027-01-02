package com.labteto.dshmobile.ui.screens.owner

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.labteto.dshmobile.connection.ConnectionManager
import com.labteto.dshmobile.connection.ConnectionPhase
import com.labteto.dshmobile.connection.GatewayOwnerApi
import com.labteto.dshmobile.core.wire.GatewayOwnerResult
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class OwnerUpdatesUiState(
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val hostName: String = "",
    val jobs: List<OwnerUpdateJobSummary> = emptyList(),
    val error: String? = null,
)

/**
 * Read-only owner view of client update jobs. It is the target of `astronexus://devices/updates`
 * and only calls `GET /_astronexus/devices/update-status`; no update request/cancel mutation is
 * offered from this screen.
 */
@HiltViewModel
class OwnerUpdatesViewModel @Inject constructor(
    private val ownerApi: GatewayOwnerApi,
    private val connectionManager: ConnectionManager,
) : ViewModel() {
    private val _state = MutableStateFlow(OwnerUpdatesUiState())
    val state: StateFlow<OwnerUpdatesUiState> = _state.asStateFlow()

    fun refresh() {
        if (_state.value.loading) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        }
        if (host == null) {
            _state.update {
                it.copy(loading = false, loaded = true, error = "未连接到 Gateway，无法读取更新记录。")
            }
            return
        }
        _state.update { it.copy(loading = true, loaded = true, hostName = host.name, error = null) }
        viewModelScope.launch {
            when (
                val result = ownerApi.getRoute(
                    host,
                    "/_astronexus/devices/update-status",
                    mapOf("limit" to "100"),
                )
            ) {
                is GatewayOwnerResult.Success -> runCatching { parseOwnerUpdateJobs(result.value) }.fold(
                    onSuccess = { jobs ->
                        _state.update { it.copy(loading = false, jobs = jobs, error = null) }
                    },
                    onFailure = {
                        _state.update {
                            it.copy(loading = false, error = "更新记录解析失败。")
                        }
                    },
                )
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(loading = false, error = result.error.message)
                }
            }
        }
    }
}
