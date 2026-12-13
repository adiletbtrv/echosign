package kg.echosign.mobile.data.remote

import kg.echosign.mobile.data.remote.dto.QrJoinPayload
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

sealed interface QrParseResult {
    data class Valid(val joinCode: String) : QrParseResult
    data class Invalid(val reason: Reason) : QrParseResult

    enum class Reason {
        EMPTY,
        MALFORMED_JSON,
        UNSUPPORTED_VERSION,
        INVALID_JOIN_CODE
    }
}

// Строгий парсер QR-кода подключения: принимает только JSON формата {"v":1,"joinCode":"..."} и отклоняет любые ссылки.
object QrPayloadParser {
    private val joinCodeRegex = Regex("^[A-Za-z0-9_-]{22}$")
    // Неизвестные поля запрещены контрактом openapi.yaml.
    private val strictJson = Json {
        ignoreUnknownKeys = false
        isLenient = false
    }

    fun parse(rawValue: String?): QrParseResult {
        val trimmed = rawValue?.trim()
        if (trimmed.isNullOrEmpty()) {
            return QrParseResult.Invalid(QrParseResult.Reason.EMPTY)
        }
        val payload = try {
            strictJson.decodeFromString<QrJoinPayload>(trimmed)
        } catch (_: SerializationException) {
            return QrParseResult.Invalid(QrParseResult.Reason.MALFORMED_JSON)
        } catch (_: IllegalArgumentException) {
            return QrParseResult.Invalid(QrParseResult.Reason.MALFORMED_JSON)
        }
        if (payload.v != 1) {
            return QrParseResult.Invalid(QrParseResult.Reason.UNSUPPORTED_VERSION)
        }
        if (!joinCodeRegex.matches(payload.joinCode)) {
            return QrParseResult.Invalid(QrParseResult.Reason.INVALID_JOIN_CODE)
        }
        return QrParseResult.Valid(payload.joinCode)
    }

    fun isValidJoinCode(code: String): Boolean = joinCodeRegex.matches(code.trim())
}
