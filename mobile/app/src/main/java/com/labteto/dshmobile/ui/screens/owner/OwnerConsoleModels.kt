package com.labteto.dshmobile.ui.screens.owner

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull

/** Read-only summaries for the owner-only Gateway routes (devices, tasks, sessions, domains). */
data class OwnerDeviceSummary(
    val agentId: String,
    val label: String,
    val kind: String,
    val status: String,
    val online: Boolean,
    val version: String?,
    val dshVersion: String?,
    val rotationRequestedAt: Long? = null,
    val rotationPending: Boolean = false,
    val update: OwnerUpdateSummary? = null,
    val route: OwnerDeviceRoute? = null,
)

/** One resolved device delegation route from `GET /_astronexus/devices/routes`. */
data class OwnerDeviceRoute(
    val agentId: String,
    val label: String?,
    val primary: Boolean,
    val enabled: Boolean,
    val enablement: String?,
    val providerName: String?,
    val toolName: String?,
    val requires: List<String>,
    val online: Boolean,
    val advertised: Boolean,
)

/** One delegated task as returned by the owner task-detail route. */
data class OwnerTaskDetail(
    val taskId: String,
    val agentId: String,
    val state: String,
    val objective: String,
    val projectId: String?,
    val origin: String?,
    val originSessionId: String?,
    val model: String?,
    val provider: String?,
    val createdAt: Long?,
    val updatedAt: Long?,
    val endedAt: Long?,
    val outcome: String?,
)

/** The safe per-device update summary included in the owner device list. */
data class OwnerUpdateSummary(
    val supported: String?,
    val currentVersion: String?,
    val dshVersion: String?,
    val state: String?,
    val jobId: String?,
    val targetVersion: String?,
    val lastResult: String?,
    val reason: String?,
    val updatedAt: Long?,
)

/** One row of the owner-visible client update history. */
data class OwnerUpdateJobSummary(
    val jobId: String,
    val agentId: String,
    val targetVersion: String,
    val fromVersion: String?,
    val state: String,
    val reason: String?,
    val lastResult: String?,
    val updatedAt: Long?,
)

data class OwnerTaskSummary(
    val taskId: String,
    val agentId: String,
    val state: String,
    val objective: String,
    val projectId: String?,
    val originSessionId: String?,
)

data class OwnerSessionSummary(
    val sessionId: String,
    val title: String?,
    val domainId: String?,
    val archived: Boolean,
    val live: Boolean,
    val createdAt: Long?,
)

data class OwnerDomainSummary(
    val id: String,
    val label: String?,
    val description: String?,
    val defaultMode: String?,
    val allowedModes: List<String>,
    val archived: Boolean,
    val isDefault: Boolean,
)

private fun JsonObject.stringField(name: String): String? =
    (this[name] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

private fun JsonObject.boolField(name: String): Boolean? =
    (this[name] as? JsonPrimitive)?.booleanOrNull

private fun JsonObject.longField(name: String): Long? =
    (this[name] as? JsonPrimitive)?.longOrNull

private fun JsonObject.arrayField(name: String): JsonArray =
    this[name] as? JsonArray ?: JsonArray(emptyList())

private fun JsonObject.stringListField(name: String): List<String> =
    arrayField(name).mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.filter { it.isNotBlank() }

private fun JsonObject.updateSummary(): OwnerUpdateSummary? {
    val update = this["update"] as? JsonObject ?: return null
    return OwnerUpdateSummary(
        supported = update.stringField("supported"),
        currentVersion = update.stringField("currentVersion"),
        dshVersion = update.stringField("dshVersion"),
        state = update.stringField("state"),
        jobId = update.stringField("jobId"),
        targetVersion = update.stringField("targetVersion"),
        lastResult = update.stringField("lastResult"),
        reason = update.stringField("reason"),
        updatedAt = update.longField("updatedAt"),
    )
}

fun parseOwnerDevices(payload: JsonElement): List<OwnerDeviceSummary> {
    val root = payload as? JsonObject ?: return emptyList()
    return root.arrayField("devices").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val agentId = item.stringField("agentId") ?: return@mapNotNull null
        OwnerDeviceSummary(
            agentId = agentId,
            label = item.stringField("label") ?: agentId,
            kind = item.stringField("kind") ?: "",
            status = item.stringField("status") ?: "",
            online = item.boolField("online") == true,
            version = item.stringField("version"),
            dshVersion = item.stringField("dshVersion"),
            rotationRequestedAt = item.longField("rotationRequestedAt"),
            rotationPending = item.boolField("rotationPending") == true,
            update = item.updateSummary(),
        )
    }
}

fun parseOwnerDeviceRoutes(payload: JsonElement): List<OwnerDeviceRoute> {
    val root = payload as? JsonObject ?: return emptyList()
    return root.arrayField("routes").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val agentId = item.stringField("agentId") ?: return@mapNotNull null
        OwnerDeviceRoute(
            agentId = agentId,
            label = item.stringField("label"),
            primary = item.boolField("primary") == true,
            enabled = item.boolField("enabled") == true,
            enablement = item.stringField("enablement"),
            providerName = item.stringField("providerName"),
            toolName = item.stringField("toolName"),
            requires = item.stringListField("requires"),
            online = item.boolField("online") == true,
            advertised = item.boolField("advertised") == true,
        )
    }
}

fun parseOwnerTaskDetail(payload: JsonElement): OwnerTaskDetail? {
    val root = payload as? JsonObject ?: return null
    val task = root["task"] as? JsonObject ?: return null
    val taskId = task.stringField("taskId") ?: return null
    return OwnerTaskDetail(
        taskId = taskId,
        agentId = task.stringField("agentId") ?: "",
        state = task.stringField("state") ?: "",
        objective = task.stringField("objective") ?: "",
        projectId = task.stringField("projectId"),
        origin = task.stringField("origin"),
        originSessionId = task.stringField("originSessionId"),
        model = task.stringField("model"),
        provider = task.stringField("provider"),
        createdAt = task.longField("createdAt"),
        updatedAt = task.longField("updatedAt"),
        endedAt = task.longField("endedAt"),
        outcome = task["outcome"]?.takeUnless { it is JsonNull }?.toString(),
    )
}

fun parseOwnerUpdateJobs(payload: JsonElement): List<OwnerUpdateJobSummary> {
    val root = payload as? JsonObject ?: return emptyList()
    return root.arrayField("jobs").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val jobId = item.stringField("jobId") ?: return@mapNotNull null
        OwnerUpdateJobSummary(
            jobId = jobId,
            agentId = item.stringField("agentId") ?: "",
            targetVersion = item.stringField("targetVersion") ?: "",
            fromVersion = item.stringField("fromVersion"),
            state = item.stringField("state") ?: "",
            reason = item.stringField("reason"),
            lastResult = item.stringField("lastResult"),
            updatedAt = item.longField("updatedAt"),
        )
    }
}

fun parseOwnerTasks(payload: JsonElement): List<OwnerTaskSummary> {
    val root = payload as? JsonObject ?: return emptyList()
    return root.arrayField("tasks").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val taskId = item.stringField("taskId") ?: return@mapNotNull null
        OwnerTaskSummary(
            taskId = taskId,
            agentId = item.stringField("agentId") ?: "",
            state = item.stringField("state") ?: "",
            objective = item.stringField("objective") ?: "",
            projectId = item.stringField("projectId"),
            originSessionId = item.stringField("originSessionId"),
        )
    }
}

fun parseOwnerSessions(payload: JsonElement): List<OwnerSessionSummary> {
    val root = payload as? JsonObject ?: return emptyList()
    return root.arrayField("sessions").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val sessionId = item.stringField("sessionId") ?: return@mapNotNull null
        OwnerSessionSummary(
            sessionId = sessionId,
            title = item.stringField("title"),
            domainId = item.stringField("domainId"),
            archived = item.boolField("archived") == true,
            live = item.boolField("live") == true,
            createdAt = item.longField("createdAt"),
        )
    }
}

fun parseOwnerDomains(payload: JsonElement): List<OwnerDomainSummary> {
    val root = payload as? JsonObject ?: return emptyList()
    val defaultDomainId = root.stringField("defaultDomainId")
    return root.arrayField("domains").mapNotNull { element ->
        val item = element as? JsonObject ?: return@mapNotNull null
        val id = item.stringField("id") ?: return@mapNotNull null
        OwnerDomainSummary(
            id = id,
            label = item.stringField("label"),
            description = item.stringField("description"),
            defaultMode = item.stringField("defaultMode"),
            allowedModes = item.stringListField("allowedModes"),
            archived = item.boolField("archived") == true,
            isDefault = id == defaultDomainId,
        )
    }
}

/** Request body for `POST /_astronexus/tasks/cancel`; the Gateway adds the owner actor. */
fun ownerCancelTaskBody(taskId: String): String =
    JsonObject(mapOf("taskId" to JsonPrimitive(taskId))).toString()

/** Request body for `POST /_astronexus/devices/revoke`; the owner audit keeps the reason. */
fun ownerRevokeDeviceBody(agentId: String, reason: String = "revoked from Android owner console"): String =
    JsonObject(
        mapOf(
            "agentId" to JsonPrimitive(agentId),
            "reason" to JsonPrimitive(reason),
        ),
    ).toString()

/** Request body for `POST /_astronexus/sessions/archive|unarchive`; confirm must equal the id. */
fun ownerSessionArchiveBody(
    sessionId: String,
    reason: String = "session archive changed from Android owner console",
): String =
    JsonObject(
        mapOf(
            "sessionId" to JsonPrimitive(sessionId),
            "confirm" to JsonPrimitive(sessionId),
            "reason" to JsonPrimitive(reason),
        ),
    ).toString()

/** Request body for `POST /_astronexus/devices/rename`. */
fun ownerRenameDeviceBody(agentId: String, label: String): String =
    JsonObject(
        mapOf(
            "agentId" to JsonPrimitive(agentId),
            "label" to JsonPrimitive(label),
        ),
    ).toString()

/** Request body for `POST /_astronexus/devices/rotate`. */
fun ownerRotateDeviceBody(agentId: String): String =
    JsonObject(mapOf("agentId" to JsonPrimitive(agentId))).toString()

/** Request body for `POST /_astronexus/devices/route`; the Gateway resolves the route. */
fun ownerDeviceRouteEnableBody(agentId: String, enabled: Boolean): String =
    JsonObject(
        mapOf(
            "agentId" to JsonPrimitive(agentId),
            "enabled" to JsonPrimitive(enabled),
        ),
    ).toString()

fun ownerDeviceRoutePrimaryBody(agentId: String): String =
    JsonObject(
        mapOf(
            "agentId" to JsonPrimitive(agentId),
            "primary" to JsonPrimitive(true),
        ),
    ).toString()

fun ownerDeviceRouteClearBody(agentId: String): String =
    JsonObject(
        mapOf(
            "agentId" to JsonPrimitive(agentId),
            "clear" to JsonPrimitive(true),
        ),
    ).toString()

/**
 * Safe cache file name for one session export. The id is attacker-influenced (it names a session
 * on the cloud), so path separators and every non-ASCII character become underscores and a
 * leading-dot name is never produced.
 */
fun ownerExportFileName(sessionId: String): String {
    val safe = sessionId.trim()
        .map { ch ->
            if (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '.' || ch == '_' || ch == '-') {
                ch
            } else {
                '_'
            }
        }
        .joinToString("")
        .trim('.')
        .take(80)
        .ifEmpty { "session" }
    return "session-$safe.json"
}

/** Request body for `POST /_astronexus/sessions/delete`; confirm must equal the session id. */
fun ownerSessionDeleteBody(sessionId: String): String =
    JsonObject(
        mapOf(
            "sessionId" to JsonPrimitive(sessionId),
            "confirm" to JsonPrimitive(sessionId),
            "reason" to JsonPrimitive("deleted from Android owner console"),
        ),
    ).toString()
