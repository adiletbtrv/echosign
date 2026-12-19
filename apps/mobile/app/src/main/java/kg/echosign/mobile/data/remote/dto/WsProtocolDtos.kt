package kg.echosign.mobile.data.remote.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

object WsEventType {
    const val SESSION_READY = "session.ready"
    const val SESSION_RESUME = "session.resume"
    const val SESSION_RESUME_RESULT = "session.resume.result"
    const val SESSION_STATE = "session.state"
    const val SESSION_LOCALE_UPDATE = "session.locale.update"
    const val LANDMARKS_WINDOW = "landmarks.window"
    const val TRANSLATION_RESULT = "translation.result"
    const val OPERATOR_MESSAGE = "operator.message"
    const val EVENT_ACK = "event.ack"
    const val ERROR = "error"
}

@Serializable
data class WsEnvelope(
    val v: Int = 1,
    val type: String,
    val id: String,
    val sessionId: String,
    val payload: JsonObject
)

@Serializable
data class SessionReadyPayload(
    val role: String,
    val session: SessionDto,
    val heartbeatIntervalMs: Int,
    val maxMessageBytes: Int
)

@Serializable
data class SessionResumePayload(
    val afterEventId: String?
)

@Serializable
enum class ResumeStatus {
    @SerialName("ok")
    OK,

    @SerialName("gap")
    GAP
}

@Serializable
data class SessionResumeResultPayload(
    val status: ResumeStatus
)

@Serializable
data class SessionStatePayload(
    val session: SessionDto
)

@Serializable
data class SessionLocaleUpdatePayload(
    val locale: LocaleCode
)

@Serializable
data class LandmarksWindowPayload(
    val seq: Int,
    val captureStartMs: Long,
    val durationMs: Int = 500,
    val captureFormat: String = "mediapipe_hands_v1",
    val frames: List<LandmarkFrameDto>
)

@Serializable
enum class TranslationStatus {
    @SerialName("translated")
    TRANSLATED,

    @SerialName("uncertain")
    UNCERTAIN,

    @SerialName("no_hands")
    NO_HANDS
}

@Serializable
data class TranslationResultPayload(
    val windowId: String,
    val seq: Int,
    val status: TranslationStatus,
    val locale: LocaleCode,
    val text: String? = null,
    val glosses: List<String> = emptyList(),
    val confidence: Double? = null,
    val reason: String? = null,
    val modelVersion: String? = null
)

@Serializable
data class OperatorMessagePayload(
    val messageId: String,
    val source: String,
    val phase: String,
    val phraseId: String? = null,
    val locale: LocaleCode,
    val text: String,
    val sourceLocale: LocaleCode,
    val sourceText: String,
    val languageFallback: Boolean
)

@Serializable
data class EventAckPayload(
    val eventId: String,
    val status: String
)

@Serializable
data class WsErrorPayload(
    val code: String,
    val message: String,
    val eventId: String? = null,
    val retryable: Boolean
)

sealed interface WsIncomingEvent {
    data class SessionReady(
        val id: String,
        val sessionId: String,
        val payload: SessionReadyPayload
    ) : WsIncomingEvent

    data class SessionResumeResult(
        val id: String,
        val sessionId: String,
        val payload: SessionResumeResultPayload
    ) : WsIncomingEvent

    data class SessionState(
        val id: String,
        val sessionId: String,
        val payload: SessionStatePayload
    ) : WsIncomingEvent

    data class TranslationResult(
        val id: String,
        val sessionId: String,
        val payload: TranslationResultPayload
    ) : WsIncomingEvent

    data class OperatorMessage(
        val id: String,
        val sessionId: String,
        val payload: OperatorMessagePayload
    ) : WsIncomingEvent

    data class EventAck(
        val id: String,
        val sessionId: String,
        val payload: EventAckPayload
    ) : WsIncomingEvent

    data class ServerError(
        val id: String,
        val sessionId: String,
        val payload: WsErrorPayload
    ) : WsIncomingEvent

    data class Unknown(
        val type: String,
        val id: String
    ) : WsIncomingEvent

    data class Malformed(
        val reason: String
    ) : WsIncomingEvent
}
