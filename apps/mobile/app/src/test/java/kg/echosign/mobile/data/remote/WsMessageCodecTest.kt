package kg.echosign.mobile.data.remote

import kg.echosign.mobile.data.remote.dto.LandmarkFrameDto
import kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.ResumeStatus
import kg.echosign.mobile.data.remote.dto.SessionStatus
import kg.echosign.mobile.data.remote.dto.TranslationStatus
import kg.echosign.mobile.data.remote.dto.WsIncomingEvent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WsMessageCodecTest {

    private val codec = WsMessageCodec()
    private val sessionId = "597bd1b7-4048-4f8b-aeed-aa5c3eab5500"
    private val eventId = "495323b4-e635-4665-96d6-79de0d4e36f4"

    @Test
    fun `encodes session_resume with null afterEventId`() {
        val encoded = codec.encodeSessionResume(sessionId, null, eventId).getOrThrow()
        val obj = Json.parseToJsonElement(encoded).jsonObject
        assertEquals("1", obj["v"]?.jsonPrimitive?.content)
        assertEquals("session.resume", obj["type"]?.jsonPrimitive?.content)
        assertEquals(eventId, obj["id"]?.jsonPrimitive?.content)
        assertEquals(sessionId, obj["sessionId"]?.jsonPrimitive?.content)
        assertTrue(obj["payload"]!!.jsonObject.containsKey("afterEventId"))
    }

    @Test
    fun `encodes landmarks_window within 48 KiB limit`() {
        val oneHand = List(21) { listOf(0.1234, 0.5678, -0.0123) }
        val frames = List(15) { LandmarkFrameDto(left = oneHand, right = oneHand) }
        val payload = LandmarksWindowPayload(
            seq = 0,
            captureStartMs = 0L,
            durationMs = 500,
            captureFormat = "mediapipe_hands_v1",
            frames = frames
        )
        val encoded = codec.encodeLandmarksWindow(sessionId, payload, eventId).getOrThrow()
        val byteSize = encoded.toByteArray(Charsets.UTF_8).size
        assertTrue("Expected <= 49152 bytes, got $byteSize", byteSize <= WsMessageCodec.MAX_MESSAGE_BYTES)
    }

    @Test
    fun `decodes session_ready and session_resume_result`() {
        val readyJson = """
            {
              "v": 1,
              "type": "session.ready",
              "id": "$eventId",
              "sessionId": "$sessionId",
              "payload": {
                "role": "mobile",
                "heartbeatIntervalMs": 20000,
                "maxMessageBytes": 49152,
                "session": {
                  "id": "$sessionId",
                  "sector": "public_service",
                  "status": "active",
                  "operatorLocale": "ru",
                  "mobileLocale": "ky",
                  "historyEnabled": false,
                  "createdAt": "2026-12-03T10:00:00Z",
                  "expiresAt": "2026-12-03T10:30:00Z",
                  "endedAt": null
                }
              }
            }
        """.trimIndent()

        val readyEvent = codec.decode(readyJson) as WsIncomingEvent.SessionReady
        assertEquals("mobile", readyEvent.payload.role)
        assertEquals(SessionStatus.ACTIVE, readyEvent.payload.session.status)
        assertEquals(20000, readyEvent.payload.heartbeatIntervalMs)

        val resumeResultJson = """
            {
              "v": 1,
              "type": "session.resume.result",
              "id": "$eventId",
              "sessionId": "$sessionId",
              "payload": { "status": "gap" }
            }
        """.trimIndent()

        val resumeEvent = codec.decode(resumeResultJson) as WsIncomingEvent.SessionResumeResult
        assertEquals(ResumeStatus.GAP, resumeEvent.payload.status)
    }

    @Test
    fun `decodes operator_message and translation_result`() {
        val opJson = """
            {
              "v": 1,
              "type": "operator.message",
              "id": "$eventId",
              "sessionId": "$sessionId",
              "payload": {
                "messageId": "cca3af23-a4aa-45d5-bc52-5ba841cb4e2a",
                "source": "stt",
                "phase": "final",
                "phraseId": null,
                "locale": "ky",
                "text": "Паспортуңуз даяр.",
                "sourceLocale": "ru",
                "sourceText": "Паспорт готов.",
                "languageFallback": false
              }
            }
        """.trimIndent()

        val opEvent = codec.decode(opJson) as WsIncomingEvent.OperatorMessage
        assertEquals(LocaleCode.KY, opEvent.payload.locale)
        assertEquals("final", opEvent.payload.phase)

        val trJson = """
            {
              "v": 1,
              "type": "translation.result",
              "id": "$eventId",
              "sessionId": "$sessionId",
              "payload": {
                "windowId": "bc9f3e27-dda0-4d12-aa27-ea556a8756eb",
                "seq": 3,
                "status": "uncertain",
                "locale": "ru",
                "text": null,
                "glosses": ["PASSPORT"],
                "confidence": 0.42,
                "reason": "low_confidence",
                "modelVersion": "slovo-v1"
              }
            }
        """.trimIndent()

        val trEvent = codec.decode(trJson) as WsIncomingEvent.TranslationResult
        assertEquals(TranslationStatus.UNCERTAIN, trEvent.payload.status)
        assertEquals("low_confidence", trEvent.payload.reason)
    }

    @Test
    fun `handles unknown event type and malformed JSON gracefully`() {
        val unknownJson = """
            {
              "v": 1,
              "type": "future.event",
              "id": "$eventId",
              "sessionId": "$sessionId",
              "payload": {}
            }
        """.trimIndent()
        val unknown = codec.decode(unknownJson)
        assertTrue(unknown is WsIncomingEvent.Unknown)

        val malformed = codec.decode("{not valid json")
        assertTrue(malformed is WsIncomingEvent.Malformed)
    }
}
