package kg.echosign.mobile.data.remote

import kg.echosign.mobile.data.remote.dto.EventAckPayload
import kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.OperatorMessagePayload
import kg.echosign.mobile.data.remote.dto.SessionLocaleUpdatePayload
import kg.echosign.mobile.data.remote.dto.SessionReadyPayload
import kg.echosign.mobile.data.remote.dto.SessionResumePayload
import kg.echosign.mobile.data.remote.dto.SessionResumeResultPayload
import kg.echosign.mobile.data.remote.dto.SessionStatePayload
import kg.echosign.mobile.data.remote.dto.TranslationResultPayload
import kg.echosign.mobile.data.remote.dto.WsEnvelope
import kg.echosign.mobile.data.remote.dto.WsErrorPayload
import kg.echosign.mobile.data.remote.dto.WsEventType
import kg.echosign.mobile.data.remote.dto.WsIncomingEvent
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import java.util.UUID

// Кодек конвертов WebSocket v1 с проверкой лимита 48 КиБ и строгой схемой полей.
class WsMessageCodec(
    private val json: Json = defaultJson
) {
    companion object {
        const val PROTOCOL_VERSION = 1
        const val MAX_MESSAGE_BYTES = 49_152

        val defaultJson: Json = Json {
            ignoreUnknownKeys = false
            encodeDefaults = true
            isLenient = false
        }
    }

    fun encodeSessionResume(
        sessionId: String,
        afterEventId: String?,
        eventId: String = UUID.randomUUID().toString()
    ): Result<String> = encode(
        type = WsEventType.SESSION_RESUME,
        sessionId = sessionId,
        eventId = eventId,
        payload = json.encodeToJsonElement(SessionResumePayload(afterEventId)).jsonObject
    )

    fun encodeLocaleUpdate(
        sessionId: String,
        locale: LocaleCode,
        eventId: String = UUID.randomUUID().toString()
    ): Result<String> = encode(
        type = WsEventType.SESSION_LOCALE_UPDATE,
        sessionId = sessionId,
        eventId = eventId,
        payload = json.encodeToJsonElement(SessionLocaleUpdatePayload(locale)).jsonObject
    )

    fun encodeLandmarksWindow(
        sessionId: String,
        payload: LandmarksWindowPayload,
        eventId: String = UUID.randomUUID().toString()
    ): Result<String> = encode(
        type = WsEventType.LANDMARKS_WINDOW,
        sessionId = sessionId,
        eventId = eventId,
        payload = json.encodeToJsonElement(payload).jsonObject
    )

    fun encodeEventAck(
        sessionId: String,
        acknowledgedEventId: String,
        status: String = "accepted",
        eventId: String = UUID.randomUUID().toString()
    ): Result<String> = encode(
        type = WsEventType.EVENT_ACK,
        sessionId = sessionId,
        eventId = eventId,
        payload = json.encodeToJsonElement(
            EventAckPayload(eventId = acknowledgedEventId, status = status)
        ).jsonObject
    )

    private fun encode(
        type: String,
        sessionId: String,
        eventId: String,
        payload: kotlinx.serialization.json.JsonObject
    ): Result<String> {
        val envelope = WsEnvelope(
            v = PROTOCOL_VERSION,
            type = type,
            id = eventId,
            sessionId = sessionId,
            payload = payload
        )
        val raw = json.encodeToString(envelope)
        val byteSize = raw.toByteArray(Charsets.UTF_8).size
        if (byteSize > MAX_MESSAGE_BYTES) {
            return Result.failure(
                IllegalArgumentException("WebSocket message exceeds $MAX_MESSAGE_BYTES bytes ($byteSize)")
            )
        }
        return Result.success(raw)
    }

    fun decode(rawText: String): WsIncomingEvent {
        if (rawText.toByteArray(Charsets.UTF_8).size > MAX_MESSAGE_BYTES) {
            return WsIncomingEvent.Malformed("Message exceeds $MAX_MESSAGE_BYTES bytes")
        }
        val envelope = try {
            json.decodeFromString<WsEnvelope>(rawText)
        } catch (e: SerializationException) {
            return WsIncomingEvent.Malformed("Invalid JSON envelope: ${e.javaClass.simpleName}")
        } catch (e: IllegalArgumentException) {
            return WsIncomingEvent.Malformed("Invalid JSON envelope: ${e.javaClass.simpleName}")
        }

        if (envelope.v != PROTOCOL_VERSION) {
            return WsIncomingEvent.Malformed("Unsupported protocol version: ${envelope.v}")
        }

        return try {
            when (envelope.type) {
                WsEventType.SESSION_READY -> WsIncomingEvent.SessionReady(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<SessionReadyPayload>(envelope.payload)
                )

                WsEventType.SESSION_RESUME_RESULT -> WsIncomingEvent.SessionResumeResult(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<SessionResumeResultPayload>(envelope.payload)
                )

                WsEventType.SESSION_STATE -> WsIncomingEvent.SessionState(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<SessionStatePayload>(envelope.payload)
                )

                WsEventType.TRANSLATION_RESULT -> WsIncomingEvent.TranslationResult(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<TranslationResultPayload>(envelope.payload)
                )

                WsEventType.OPERATOR_MESSAGE -> WsIncomingEvent.OperatorMessage(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<OperatorMessagePayload>(envelope.payload)
                )

                WsEventType.EVENT_ACK -> WsIncomingEvent.EventAck(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<EventAckPayload>(envelope.payload)
                )

                WsEventType.ERROR -> WsIncomingEvent.ServerError(
                    id = envelope.id,
                    sessionId = envelope.sessionId,
                    payload = json.decodeFromJsonElement<WsErrorPayload>(envelope.payload)
                )

                else -> WsIncomingEvent.Unknown(type = envelope.type, id = envelope.id)
            }
        } catch (e: SerializationException) {
            WsIncomingEvent.Malformed("Invalid payload for ${envelope.type}: ${e.javaClass.simpleName}")
        } catch (e: IllegalArgumentException) {
            WsIncomingEvent.Malformed("Invalid payload for ${envelope.type}: ${e.javaClass.simpleName}")
        }
    }
}
