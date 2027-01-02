package com.labteto.dshmobile.ui.screens.owner

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.labteto.dshmobile.connection.ConnectionManager
import com.labteto.dshmobile.connection.ConnectionPhase
import com.labteto.dshmobile.connection.GatewayOwnerApi
import com.labteto.dshmobile.core.wire.GatewayOwnerResult
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement

data class OwnerConsoleUiState(
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val hostName: String = "",
    val devices: List<OwnerDeviceSummary> = emptyList(),
    val tasks: List<OwnerTaskSummary> = emptyList(),
    val sessions: List<OwnerSessionSummary> = emptyList(),
    val domains: List<OwnerDomainSummary> = emptyList(),
    val error: String? = null,
    val actionError: String? = null,
    val busyTaskId: String? = null,
    val busyDeviceId: String? = null,
    val busySessionId: String? = null,
    val exportingSessionId: String? = null,
    val exportReady: OwnerExportReady? = null,
)

/** A session export written to the app cache and waiting for the share sheet. */
data class OwnerExportReady(
    val path: String,
    val displayName: String,
)

/**
 * Owner console over the Gateway's owner-route allowlist.
 *
 * It reads devices, tasks, sessions and domains, and performs the actions wired by the screen:
 * task cancel, device rename/rotate/revoke, session archive/unarchive, and a session JSON export
 * shared through the system share sheet. Destructive or externally visible mutations are
 * individually confirmed. The token stays in the Gateway auth store; every call goes through
 * [GatewayOwnerApi] and its bearer refresh path.
 */
@HiltViewModel
class OwnerConsoleViewModel @Inject constructor(
    private val ownerApi: GatewayOwnerApi,
    private val connectionManager: ConnectionManager,
    @param:ApplicationContext private val context: Context,
) : ViewModel() {
    private val _state = MutableStateFlow(OwnerConsoleUiState())
    val state: StateFlow<OwnerConsoleUiState> = _state.asStateFlow()

    fun refresh() {
        if (_state.value.loading) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        }
        if (host == null) {
            _state.update {
                it.copy(loading = false, loaded = true, error = "未连接到 Gateway，无法读取 owner 数据。")
            }
            return
        }
        _state.update { it.copy(loading = true, loaded = true, hostName = host.name, error = null) }
        viewModelScope.launch {
            val failures = mutableListOf<String>()
            val devices = read(host, "/_astronexus/devices/list", failures, ::parseOwnerDevices)
            val routes = read(host, "/_astronexus/devices/routes", failures, ::parseOwnerDeviceRoutes)
            val tasks = read(host, "/_astronexus/tasks/list", failures, ::parseOwnerTasks, mapOf("limit" to "50"))
            val sessions = read(host, "/_astronexus/sessions/list", failures, ::parseOwnerSessions)
            val domains = read(host, "/_astronexus/domains", failures, ::parseOwnerDomains)
            _state.update {
                it.copy(
                    loading = false,
                    devices = devices.map { device ->
                        device.copy(route = routes.firstOrNull { it.agentId == device.agentId })
                    },
                    tasks = tasks,
                    sessions = sessions,
                    domains = domains,
                    error = failures.firstOrNull(),
                )
            }
        }
    }

    /** Cancel one non-terminal task; terminal tasks are never offered to this method. */
    fun cancelTask(taskId: String) {
        if (_state.value.busyTaskId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busyTaskId = taskId, actionError = null) }
        viewModelScope.launch {
            when (val result = ownerApi.postRoute(host, "/_astronexus/tasks/cancel", ownerCancelTaskBody(taskId))) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busyTaskId = null,
                        tasks = state.tasks.map { task ->
                            if (task.taskId == taskId) task.copy(state = "cancelled") else task
                        },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(busyTaskId = null, actionError = "任务取消失败：${result.error.message}")
                }
            }
        }
    }

    /** Ask one device to rotate its token on its next successful authentication. */
    fun rotateDevice(agentId: String) {
        if (_state.value.busyDeviceId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busyDeviceId = agentId, actionError = null) }
        viewModelScope.launch {
            when (val result = ownerApi.postRoute(host, "/_astronexus/devices/rotate", ownerRotateDeviceBody(agentId))) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busyDeviceId = null,
                        devices = state.devices.map { device ->
                            if (device.agentId == agentId) {
                                device.copy(
                                    rotationRequestedAt = System.currentTimeMillis(),
                                    rotationPending = false,
                                )
                            } else {
                                device
                            }
                        },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(busyDeviceId = null, actionError = "设备令牌轮换失败：${result.error.message}")
                }
            }
        }
    }

    /** Rename one device; the screen collects the non-empty label first. */
    fun renameDevice(agentId: String, label: String) {
        if (_state.value.busyDeviceId != null) return
        val name = label.trim()
        if (name.isEmpty()) {
            _state.update { it.copy(actionError = "设备名不能为空") }
            return
        }
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busyDeviceId = agentId, actionError = null) }
        viewModelScope.launch {
            when (val result = ownerApi.postRoute(host, "/_astronexus/devices/rename", ownerRenameDeviceBody(agentId, name))) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busyDeviceId = null,
                        devices = state.devices.map { device ->
                            if (device.agentId == agentId) device.copy(label = name) else device
                        },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(busyDeviceId = null, actionError = "设备改名失败：${result.error.message}")
                }
            }
        }
    }

    /** Revoke one device immediately; the confirmation happens in the screen. */
    fun revokeDevice(agentId: String) {
        if (_state.value.busyDeviceId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busyDeviceId = agentId, actionError = null) }
        viewModelScope.launch {
            when (val result = ownerApi.postRoute(host, "/_astronexus/devices/revoke", ownerRevokeDeviceBody(agentId))) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busyDeviceId = null,
                        devices = state.devices.map { device ->
                            if (device.agentId == agentId) {
                                device.copy(status = "revoked", online = false)
                            } else {
                                device
                            }
                        },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(busyDeviceId = null, actionError = "设备撤销失败：${result.error.message}")
                }
            }
        }
    }

    /** Enable or disable one device's delegation route. */
    fun setDeviceRouteEnabled(agentId: String, enabled: Boolean) {
        updateDeviceRoute(
            agentId = agentId,
            body = ownerDeviceRouteEnableBody(agentId, enabled),
            failureLabel = if (enabled) "启用设备路由失败" else "禁用设备路由失败",
        )
    }

    /** Make one device the primary route; the Gateway keeps the mapping single-primary. */
    fun setDeviceRoutePrimary(agentId: String) {
        updateDeviceRoute(
            agentId = agentId,
            body = ownerDeviceRoutePrimaryBody(agentId),
            failureLabel = "设为主设备失败",
        )
    }

    /** Remove the local route override so the system-derived defaults apply again. */
    fun clearDeviceRoute(agentId: String) {
        updateDeviceRoute(
            agentId = agentId,
            body = ownerDeviceRouteClearBody(agentId),
            failureLabel = "清除设备路由失败",
        )
    }

    private fun updateDeviceRoute(agentId: String, body: String, failureLabel: String) {
        if (_state.value.busyDeviceId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busyDeviceId = agentId, actionError = null) }
        viewModelScope.launch {
            when (val result = ownerApi.postRoute(host, "/_astronexus/devices/route", body)) {
                is GatewayOwnerResult.Success -> {
                    val failures = mutableListOf<String>()
                    val routes = read(
                        host,
                        "/_astronexus/devices/routes",
                        failures,
                        ::parseOwnerDeviceRoutes,
                    )
                    _state.update { state ->
                        state.copy(
                            busyDeviceId = null,
                            devices = if (failures.isEmpty()) {
                                state.devices.map { device ->
                                    device.copy(route = routes.firstOrNull { it.agentId == device.agentId })
                                }
                            } else {
                                state.devices
                            },
                            actionError = failures.firstOrNull(),
                        )
                    }
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(
                        busyDeviceId = null,
                        actionError = "$failureLabel：${result.error.message}",
                    )
                }
            }
        }
    }

    /**
     * Fetch one session export through the owner route and write it to the app cache so the
     * screen can hand a FileProvider URI to the share sheet. The raw owner client already parses
     * the JSON; re-serializing keeps every field while the server's sha256 still covers the logical
     * session snapshot.
     */
    fun exportSession(sessionId: String) {
        if (_state.value.exportingSessionId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update {
            it.copy(exportingSessionId = sessionId, exportReady = null, actionError = null)
        }
        viewModelScope.launch {
            when (
                val result = ownerApi.getRoute(
                    host,
                    "/_astronexus/sessions/export",
                    mapOf("sessionId" to sessionId),
                )
            ) {
                is GatewayOwnerResult.Success -> {
                    try {
                        val file = withContext(Dispatchers.IO) {
                            val directory = File(context.cacheDir, "exports").apply { mkdirs() }
                            val target = File(directory, ownerExportFileName(sessionId))
                            target.writeText(result.value.toString(), Charsets.UTF_8)
                            target
                        }
                        _state.update {
                            it.copy(
                                exportingSessionId = null,
                                exportReady = OwnerExportReady(file.absolutePath, file.name),
                            )
                        }
                    } catch (error: kotlinx.coroutines.CancellationException) {
                        throw error
                    } catch (error: Exception) {
                        _state.update {
                            it.copy(
                                exportingSessionId = null,
                                actionError = "会话导出失败：${error.message ?: "写入文件失败"}",
                            )
                        }
                    }
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(
                        exportingSessionId = null,
                        actionError = "会话导出失败：${result.error.message}",
                    )
                }
            }
        }
    }

    /** The screen launched the share sheet; the cache file must not re-open it on recomposition. */
    fun consumeExportReady() {
        _state.update { it.copy(exportReady = null) }
    }

    /** Permanently delete one inactive stored session after the screen's confirmation. */
    fun deleteSession(sessionId: String) {
        if (_state.value.busySessionId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        _state.update { it.copy(busySessionId = sessionId, actionError = null) }
        viewModelScope.launch {
            when (
                val result = ownerApi.postRoute(
                    host,
                    "/_astronexus/sessions/delete",
                    ownerSessionDeleteBody(sessionId),
                )
            ) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busySessionId = null,
                        sessions = state.sessions.filterNot { it.sessionId == sessionId },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(busySessionId = null, actionError = "会话删除失败：${result.error.message}")
                }
            }
        }
    }

    /** Archive or unarchive one session after the screen's confirmation. */
    fun setSessionArchived(sessionId: String, archived: Boolean) {
        if (_state.value.busySessionId != null) return
        val connection = connectionManager.state.value
        val host = connection.host?.takeIf {
            connection.phase == ConnectionPhase.CONNECTED && it.gateway
        } ?: return
        val action = if (archived) "archive" else "unarchive"
        _state.update { it.copy(busySessionId = sessionId, actionError = null) }
        viewModelScope.launch {
            when (
                val result = ownerApi.postRoute(
                    host,
                    "/_astronexus/sessions/$action",
                    ownerSessionArchiveBody(sessionId),
                )
            ) {
                is GatewayOwnerResult.Success -> _state.update { state ->
                    state.copy(
                        busySessionId = null,
                        sessions = state.sessions.map { session ->
                            if (session.sessionId == sessionId) {
                                session.copy(archived = archived)
                            } else {
                                session
                            }
                        },
                    )
                }
                is GatewayOwnerResult.Failure -> _state.update {
                    it.copy(
                        busySessionId = null,
                        actionError = (if (archived) "会话归档失败：" else "取消归档失败：") +
                            result.error.message,
                    )
                }
            }
        }
    }

    private suspend fun <T> read(
        host: com.labteto.dshmobile.connection.HostConfig,
        route: String,
        failures: MutableList<String>,
        parse: (JsonElement) -> List<T>,
        query: Map<String, String> = emptyMap(),
    ): List<T> = when (val result = ownerApi.getRoute(host, route, query)) {
        is GatewayOwnerResult.Success -> runCatching { parse(result.value) }.getOrElse {
            if (failures.isEmpty()) failures += "owner 数据解析失败。"
            emptyList()
        }
        is GatewayOwnerResult.Failure -> {
            if (failures.isEmpty()) failures += result.error.message
            emptyList()
        }
    }
}
