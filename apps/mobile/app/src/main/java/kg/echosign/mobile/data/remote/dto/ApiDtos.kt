package kg.echosign.mobile.data.remote.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class LocaleCode(val wireValue: String) {
    @SerialName("ru")
    RU("ru"),

    @SerialName("ky")
    KY("ky")
}

@Serializable
enum class SectorCode(val wireValue: String) {
    @SerialName("public_service")
    PUBLIC_SERVICE("public_service"),

    @SerialName("healthcare")
    HEALTHCARE("healthcare"),

    @SerialName("banking")
    BANKING("banking")
}

@Serializable
enum class SessionStatus {
    @SerialName("waiting")
    WAITING,

    @SerialName("active")
    ACTIVE,

    @SerialName("closed")
    CLOSED,

    @SerialName("expired")
    EXPIRED;

    val isTerminal: Boolean
        get() = this == CLOSED || this == EXPIRED
}

@Serializable
data class QrJoinPayload(
    val v: Int,
    val joinCode: String
)

@Serializable
data class JoinSessionRequest(
    val joinCode: String,
    val locale: LocaleCode,
    val historyConsent: Boolean = false
)

@Serializable
data class SessionDto(
    val id: String,
    val sector: SectorCode,
    val status: SessionStatus,
    val operatorLocale: LocaleCode,
    val mobileLocale: LocaleCode? = null,
    val historyEnabled: Boolean,
    val createdAt: String,
    val expiresAt: String,
    val endedAt: String? = null
)

@Serializable
data class JoinSessionResponse(
    val accessToken: String,
    val expiresAt: String,
    val session: SessionDto
)

@Serializable
data class StreamTicketResponse(
    val ticket: String,
    val expiresAt: String
)

@Serializable
data class PhraseCardDto(
    val id: String,
    val sector: SectorCode,
    val text: String
)

@Serializable
data class PhraseDeckDto(
    val version: Int,
    val locale: LocaleCode,
    val cards: List<PhraseCardDto>
)

@Serializable
data class LandmarkFrameDto(
    val left: List<List<Double>>?,
    val right: List<List<Double>>?
)

@Serializable
data class ContributionSampleDto(
    val consentVersion: String = "1",
    val captureFormat: String = "mediapipe_hands_v1",
    val frames: List<LandmarkFrameDto>
)

@Serializable
data class CreateContributionRequest(
    val sector: SectorCode,
    val phraseId: String,
    val consentAccepted: Boolean = true,
    val sample: ContributionSampleDto
)

@Serializable
enum class ContributionStatus {
    @SerialName("pending")
    PENDING,

    @SerialName("approved")
    APPROVED,

    @SerialName("rejected")
    REJECTED
}

@Serializable
data class ContributionDto(
    val id: String,
    val sector: SectorCode,
    val phraseId: String,
    val status: ContributionStatus,
    val version: Int,
    val reviewReason: String? = null,
    val createdAt: String,
    val expiresAt: String
)

@Serializable
data class ContributionReceiptDto(
    val contribution: ContributionDto,
    val withdrawalToken: String
)

@Serializable
data class FieldErrorDto(
    val path: String,
    val code: String
)

@Serializable
data class ApiErrorDto(
    val code: String,
    val message: String,
    val requestId: String,
    val fields: List<FieldErrorDto>? = null
)

@Serializable
data class ErrorEnvelopeDto(
    val error: ApiErrorDto
)
