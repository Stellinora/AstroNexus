package com.labteto.dshmobile.ui.screens.gateway

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.labteto.dshmobile.connection.ConnectionManager
import com.labteto.dshmobile.connection.ConnectionPhase
import com.labteto.dshmobile.connection.GatewayAuthRepository
import com.labteto.dshmobile.connection.HostsStore
import com.labteto.dshmobile.connection.parseHostInput
import com.labteto.dshmobile.core.wire.GatewayAuthResult
import com.labteto.dshmobile.ui.screens.connect.ConnectFailure
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class GatewayCredentialMode {
    OWNER_SECRET,
    LAUNCH_TOKEN,
    PAIRING_CODE,
}

data class GatewayConnectUiState(
    val url: String = "",
    val credential: String = "",
    val mode: GatewayCredentialMode = GatewayCredentialMode.PAIRING_CODE,
    val connecting: Boolean = false,
    val error: String? = null,
)

@HiltViewModel
class GatewayConnectViewModel @Inject constructor(
    private val hostsStore: HostsStore,
    private val connectionManager: ConnectionManager,
    private val gatewayAuth: GatewayAuthRepository,
) : ViewModel() {
    private val _state = MutableStateFlow(GatewayConnectUiState())
    val state: StateFlow<GatewayConnectUiState> = _state.asStateFlow()

    init {
        viewModelScope.launch {
            connectionManager.state.collect { conn ->
                if (conn.host?.gateway != true) return@collect
                when (conn.phase) {
                    ConnectionPhase.CONNECTED -> _state.update {
                        it.copy(connecting = false, error = null)
                    }
                    ConnectionPhase.CONNECTING, ConnectionPhase.RECONNECTING -> {
                        if (conn.failure != null) {
                            _state.update {
                                it.copy(connecting = false, error = failureText(conn.failure))
                            }
                        }
                    }
                    ConnectionPhase.DISCONNECTED -> _state.update { it.copy(connecting = false) }
                }
            }
        }
        viewModelScope.launch { autoConnect() }
    }

    fun setUrl(value: String) {
        _state.update { it.copy(url = value, error = null) }
    }

    fun setCredential(value: String) {
        _state.update { it.copy(credential = value, error = null) }
    }

    fun setMode(value: GatewayCredentialMode) {
        _state.update { it.copy(mode = value, error = null) }
    }

    fun connect() {
        val current = _state.value
        if (current.connecting) return
        val input = parseHostInput(current.url)
        if (input == null) {
            _state.update { it.copy(error = "Gateway 地址无效") }
            return
        }
        val useTls = input.useTls ?: true
        if (!useTls && !isLoopback(input.host)) {
            _state.update { it.copy(error = "Gateway 必须使用 HTTPS") }
            return
        }
        val port = input.port ?: if (useTls) 443 else 80
        val credential = current.credential.trim()
        if (credential.isEmpty()) {
            _state.update { it.copy(error = "请输入当前登录方式对应的凭据") }
            return
        }
        _state.update { it.copy(connecting = true, error = null) }
        viewModelScope.launch {
            val host = hostsStore.rememberHost(
                name = "AstroNexus",
                host = input.host,
                port = port,
                isLoopback = false,
                useTls = useTls,
                basePath = input.basePath,
                gateway = true,
            )
            val result = gatewayAuth.login(
                hostId = host.id,
                baseUrl = host.baseUrl,
                launchToken = credential.takeIf { current.mode == GatewayCredentialMode.LAUNCH_TOKEN },
                ownerSecret = credential.takeIf { current.mode == GatewayCredentialMode.OWNER_SECRET },
                pairingCode = credential.takeIf { current.mode == GatewayCredentialMode.PAIRING_CODE },
            )
            when (result) {
                is GatewayAuthResult.Success -> {
                    _state.update { it.copy(credential = "", url = host.baseUrl) }
                    try {
                        connectionManager.connect(host)
                        _state.update { it.copy(connecting = false) }
                    } catch (e: Exception) {
                        _state.update {
                            it.copy(connecting = false, error = e.message ?: "连接失败")
                        }
                    }
                }
                is GatewayAuthResult.Failure -> {
                    _state.update {
                        it.copy(
                            connecting = false,
                            error = friendlyLoginError(result.error.code, result.error.message),
                        )
                    }
                }
            }
        }
    }

    private suspend fun autoConnect() {
        if (connectionManager.state.value.phase == com.labteto.dshmobile.connection.ConnectionPhase.CONNECTED) return
        val host = hostsStore.hosts.first()
            .filter { it.gateway }
            .maxByOrNull { it.lastConnectedAt }
            ?: return
        val session = gatewayAuth.manager(host.id, host.baseUrl).currentSession() ?: return
        _state.update { it.copy(url = host.baseUrl, connecting = true) }
        try {
            connectionManager.connect(host)
            _state.update { it.copy(connecting = false) }
        } catch (e: Exception) {
            _state.update {
                it.copy(connecting = false, error = e.message ?: "自动连接失败，请重新登录")
            }
        }
    }

    private fun isLoopback(host: String): Boolean =
        host == "127.0.0.1" || host == "localhost" || host == "::1"

    private fun friendlyLoginError(code: String, message: String): String = when (code) {
        "gateway/invalid-pairing-code" ->
            "配对码无效或已过期。请在 Web UI 重新生成 pairing code。"
        "gateway/invalid-owner-credential" ->
            "Owner secret 无效。若你拿到的是配对码，请切换到 Pairing code 再登录。"
        "gateway/launch-token-disabled" ->
            "Gateway 未开启 launch token 登录；请使用 Pairing code 或 Owner secret。"
        else -> "$code: $message"
    }

    private fun failureText(failure: ConnectFailure?): String = when (failure) {
        is ConnectFailure.Unauthenticated -> "登录已失效，请重新登录"
        is ConnectFailure.TrustFence ->
            "Gateway 拒绝了当前地址或当前会话（Host/Origin）。请检查 Gateway 地址。"
        is ConnectFailure.Refused -> "连接被拒绝"
        is ConnectFailure.Timeout -> "连接超时"
        is ConnectFailure.PairingRequired -> "需要重新配对"
        else -> "连接失败"
    }
}
