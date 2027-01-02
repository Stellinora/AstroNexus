package com.labteto.dshmobile.ui.screens.owner

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The destination of `astronexus://job/<jobId>`. The id resolves through the owner-only
 * `tasks/get` route; a task without an origin session is still fully inspectable here, and the
 * screen never mutates it.
 */
@Composable
fun OwnerTaskDetailScreen(
    taskId: String,
    onClose: () -> Unit,
    onOpenSession: () -> Unit = onClose,
    viewModel: OwnerTaskDetailViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(taskId) { viewModel.load(taskId) }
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
                "任务详情",
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onClose) { Text("返回") }
        }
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
        state.task?.let { task ->
            Card(Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        task.objective.ifBlank { task.taskId },
                        style = MaterialTheme.typography.titleMedium,
                    )
                    DetailLine("状态", task.state)
                    DetailLine("设备", task.agentId)
                    DetailLine("任务", task.taskId)
                    DetailLine("项目", task.projectId)
                    DetailLine("来源", task.origin)
                    DetailLine("来源会话", task.originSessionId)
                    task.originSessionId?.takeIf { it.isNotBlank() }?.let { sessionId ->
                        TextButton(
                            onClick = {
                                viewModel.openOriginSession(sessionId)
                                onOpenSession()
                            },
                            enabled = !state.loading,
                        ) { Text("打开来源会话") }
                    }
                    DetailLine("模型", task.model)
                    DetailLine("提供方", task.provider)
                    DetailLine("创建", formatTime(task.createdAt))
                    DetailLine("更新", formatTime(task.updatedAt))
                    DetailLine("结束", formatTime(task.endedAt))
                    task.outcome?.let { outcome ->
                        Text(
                            "结果：${outcome.take(2000)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DetailLine(label: String, value: String?) {
    if (value.isNullOrBlank()) return
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            "$label：",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(value, style = MaterialTheme.typography.bodySmall)
    }
}

private fun formatTime(epochMs: Long?): String? {
    if (epochMs == null) return null
    return SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(Date(epochMs))
}
