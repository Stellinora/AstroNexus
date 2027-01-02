package com.labteto.dshmobile.push

import com.labteto.dshmobile.notify.DshNotifications
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

/**
 * Locating ids carried by a content-free push payload.
 *
 * The Gateway sends only opaque ids and a closed-set event kind. The notification text is chosen
 * locally from [PushPayload.kind], so a provider never sees a title, a message body or a secret.
 */
data class PushTarget(
    val sessionId: String? = null,
    val jobId: String? = null,
    val requestId: String? = null,
    val questionId: String? = null,
    val deviceId: String? = null,
    val updateId: String? = null,
)

data class PushPayload(
    val version: Int,
    val kind: String,
    val ts: Long?,
    val target: PushTarget,
)

/** The content-free payload v1 from docs/57, parsed defensively. */
object PushPayloadParser {
    private val idPattern = Regex("^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")

    fun parse(content: ByteArray): PushPayload? =
        runCatching { parse(String(content, Charsets.UTF_8)) }.getOrNull()

    fun parse(content: String): PushPayload? {
        val root = runCatching { Json.parseToJsonElement(content) }.getOrNull() as? JsonObject
            ?: return null
        val versionPrimitive = root["v"] as? JsonPrimitive ?: return null
        if (versionPrimitive.isString) return null
        val version = versionPrimitive.intOrNull ?: return null
        if (version != 1) return null
        val kindPrimitive = root["kind"] as? JsonPrimitive ?: return null
        if (!kindPrimitive.isString) return null
        val kind = kindPrimitive.content.takeIf { it.isNotBlank() && it.length <= 128 } ?: return null
        val tsPrimitive = root["ts"] as? JsonPrimitive
        val ts = tsPrimitive?.takeIf { !it.isString }?.longOrNull
        val target = root["target"] as? JsonObject
        return PushPayload(
            version = version,
            kind = kind,
            ts = ts,
            target = PushTarget(
                sessionId = target.id("sessionId"),
                jobId = target.id("jobId"),
                requestId = target.id("requestId"),
                questionId = target.id("questionId"),
                deviceId = target.id("deviceId"),
                updateId = target.id("updateId"),
            ),
        )
    }

    private fun JsonObject?.id(key: String): String? {
        val primitive = this?.get(key) as? JsonPrimitive ?: return null
        if (!primitive.isString) return null
        return primitive.content.takeIf { idPattern.matches(it) }
    }
}

/** The local, localized notification for one parsed push. */
data class PushNotificationContent(
    val channel: String,
    val title: String,
    val text: String,
    val actionLabel: String?,
)

/**
 * Turn a Gateway push kind into a generic local notification.
 *
 * Unknown kinds are ignored rather than shown with a placeholder: the Gateway's kind set is
 * closed, and an unknown value is more likely a newer event than something the user needs to see.
 */
fun PushPayload.notificationContent(): PushNotificationContent? = when (kind) {
    "approval.requested" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_ACTION,
        title = "等待审批",
        text = "有一个权限请求等待你处理。",
        actionLabel = "查看",
    )
    "question.requested" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_ACTION,
        title = "等待回答",
        text = "有一个问题等待你回答。",
        actionLabel = "查看",
    )
    "security.alert" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_ACTION,
        title = "安全提醒",
        text = "有新的安全事件需要查看。",
        actionLabel = "查看",
    )
    "job.completed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "任务完成",
        text = "后台任务已完成。",
        actionLabel = null,
    )
    "job.failed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "任务失败",
        text = "后台任务未完成。",
        actionLabel = null,
    )
    "session.completed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "会话完成",
        text = "会话的当前任务已完成。",
        actionLabel = null,
    )
    "session.failed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "会话未完成",
        text = "会话的当前任务未能完成。",
        actionLabel = null,
    )
    "client.update.completed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "更新完成",
        text = "客户端更新已完成。",
        actionLabel = null,
    )
    "client.update.failed" -> PushNotificationContent(
        channel = DshNotifications.CHANNEL_COMPLETIONS,
        title = "更新失败",
        text = "客户端更新未能完成。",
        actionLabel = null,
    )
    else -> null
}

/**
 * The in-app destination a push notification of [kind] opens, if any. Updates open the
 * read-only update history; task jobs open their owner-task detail when the payload carries a
 * job id. The push payload itself never carries a URL, so these are built from validated ids.
 */
fun pushDeepLinkFor(kind: String, target: PushTarget = PushTarget()): String? = when {
    kind == "client.update.completed" || kind == "client.update.failed" ->
        "astronexus://devices/updates"
    (kind == "job.completed" || kind == "job.failed") && !target.jobId.isNullOrBlank() ->
        "astronexus://job/${target.jobId}"
    else -> null
}

/**
 * Stable notification id for one kind and locating target.
 *
 * The same event replaces its own notification instead of stacking; different sessions/jobs stay
 * separate. The payload's opaque `id` is not part of this key, so a retried delivery still
 * replaces the first one.
 */
fun pushNotificationId(kind: String, target: PushTarget): Int {
    val key = listOf(
        kind,
        target.sessionId,
        target.jobId,
        target.requestId,
        target.questionId,
        target.deviceId,
        target.updateId,
    ).joinToString("\u001f") { it.orEmpty() }
    return key.hashCode()
}
