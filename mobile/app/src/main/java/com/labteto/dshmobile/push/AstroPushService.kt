package com.labteto.dshmobile.push

import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * UnifiedPush's entry point into the app.
 *
 * The connector starts this service for endpoint changes, messages and registration state. The
 * manifest declares it non-exported with the connector's PUSH_EVENT action, so only the system /
 * the app itself can reach it. All state lives in [PushRepository]; this class only forwards.
 */
@AndroidEntryPoint
class AstroPushService : PushService() {
    @Inject lateinit var repository: PushRepository

    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        repository.onNewEndpoint(
            endpoint = endpoint.url,
            p256dh = endpoint.pubKeySet?.pubKey,
            auth = endpoint.pubKeySet?.auth,
            temporary = endpoint.temporary,
        )
    }

    override fun onMessage(message: PushMessage, instance: String) {
        repository.onMessage(message.content)
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        repository.onRegistrationFailed(reason)
    }

    override fun onUnregistered(instance: String) {
        repository.onUnregistered(instance)
    }

    override fun onTempUnavailable(instance: String) {
        repository.onTempUnavailable(instance)
    }
}
