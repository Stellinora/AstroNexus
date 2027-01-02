package com.labteto.dshmobile.ui.screens.gateway

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GatewayConnectScreen(viewModel: GatewayConnectViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text("AstroNexus", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(8.dp))
        Text("连接你的 AstroNexus 云端", style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(24.dp))
        OutlinedTextField(
            value = state.url,
            onValueChange = viewModel::setUrl,
            label = { Text("Gateway 地址") },
            placeholder = { Text("https://gateway.example") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Text(
            "只填 Gateway 的 base URL（例如 https://gateway.example）。" +
                "不要填 DSH Web 的 /?token= 地址，也不要带查询参数。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(12.dp))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FilterChip(
                selected = state.mode == GatewayCredentialMode.PAIRING_CODE,
                onClick = { viewModel.setMode(GatewayCredentialMode.PAIRING_CODE) },
                label = { Text("Pairing code") },
            )
            FilterChip(
                selected = state.mode == GatewayCredentialMode.OWNER_SECRET,
                onClick = { viewModel.setMode(GatewayCredentialMode.OWNER_SECRET) },
                label = { Text("Owner secret") },
            )
            FilterChip(
                selected = state.mode == GatewayCredentialMode.LAUNCH_TOKEN,
                onClick = { viewModel.setMode(GatewayCredentialMode.LAUNCH_TOKEN) },
                label = { Text("Launch token") },
            )
        }
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = state.credential,
            onValueChange = viewModel::setCredential,
            label = {
                Text(
                    when (state.mode) {
                        GatewayCredentialMode.OWNER_SECRET -> "Owner secret"
                        GatewayCredentialMode.LAUNCH_TOKEN -> "Launch token"
                        GatewayCredentialMode.PAIRING_CODE -> "Pairing code"
                    },
                )
            },
            singleLine = true,
            visualTransformation = if (state.mode == GatewayCredentialMode.PAIRING_CODE) {
                VisualTransformation.None
            } else {
                PasswordVisualTransformation()
            },
            modifier = Modifier.fillMaxWidth(),
        )
        if (state.mode == GatewayCredentialMode.PAIRING_CODE) {
            Text(
                "Pairing code 由 Web UI 生成，一次有效。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.height(16.dp))
        Button(
            onClick = viewModel::connect,
            enabled = !state.connecting && state.url.isNotBlank() && state.credential.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (state.connecting) {
                CircularProgressIndicator(
                    modifier = Modifier.height(18.dp),
                    strokeWidth = 2.dp,
                )
                Spacer(Modifier.height(8.dp))
            }
            Text(if (state.connecting) "连接中…" else "登录并连接")
        }
        state.error?.let { error ->
            Spacer(Modifier.height(12.dp))
            Text(error, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.height(24.dp))
        Text(
            "客户端只通过 Client Gateway 访问云端；不会保存 owner secret 或 launch token。" +
                "Owner secret / Launch token 是部署方应急入口，不是常规配对方式。",
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.align(Alignment.CenterHorizontally),
        )
    }
}
