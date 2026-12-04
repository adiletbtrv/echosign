package kg.echosign.mobile.ui.contribution

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.LandmarkWindowBuilder
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.local.PhraseCardEntity
import kg.echosign.mobile.data.local.SeedPhraseCards
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kg.echosign.mobile.data.remote.dto.ContributionSampleDto
import kg.echosign.mobile.data.remote.dto.CreateContributionRequest
import kg.echosign.mobile.data.remote.dto.LandmarkFrameDto
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SectorCode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.UUID

enum class ContributionError {
    CONSENT_REQUIRED,
    INVALID_SAMPLE_LENGTH_OR_NO_HANDS,
    SESSION_REQUIRED,
    CAMERA_UNAVAILABLE,
    NETWORK_ERROR
}

data class ContributionUiState(
    val locale: LocaleCode = LocaleCode.RU,
    val sector: SectorCode = SectorCode.PUBLIC_SERVICE,
    val phraseId: String = "ps_passport_ready",
    val availablePhrases: List<PhraseCardEntity> = emptyList(),
    val hasActiveSession: Boolean = false,
    val consentAccepted: Boolean = false,
    val isRecording: Boolean = false,
    val recordedFrames: List<LandmarkFrameDto> = emptyList(),
    val framesWithHands: Int = 0,
    val isSubmitting: Boolean = false,
    val receipt: ContributionReceiptDto? = null,
    val isWithdrawn: Boolean = false,
    val error: ContributionError? = null
) {
    val canStartRecording: Boolean
        get() = consentAccepted && !isRecording && !isSubmitting

    val canSubmit: Boolean
        get() = consentAccepted && !isRecording && !isSubmitting &&
            recordedFrames.size in 15..150 && framesWithHands > 0
}

class ContributionViewModel(
    private val api: EchoSignApi,
    private val sessionStore: SessionStore
) : ViewModel() {

    companion object {
        const val MIN_FRAMES = 15
        const val MAX_FRAMES = 150

        private fun phrasesFor(locale: LocaleCode, sector: SectorCode): List<PhraseCardEntity> {
            return SeedPhraseCards.starterDeck.filter {
                it.locale == locale.wireValue && it.sector == sector.wireValue
            }
        }
    }

    private val initialLocale = sessionStore.locale.value
    private val initialSector = SectorCode.PUBLIC_SERVICE
    private val initialPhrases = phrasesFor(initialLocale, initialSector)

    private val _uiState = MutableStateFlow(
        ContributionUiState(
            locale = initialLocale,
            sector = initialSector,
            phraseId = initialPhrases.firstOrNull()?.id ?: "ps_passport_ready",
            availablePhrases = initialPhrases,
            hasActiveSession = sessionStore.activeSession.value != null,
            receipt = sessionStore.lastContributionReceipt.value
        )
    )
    val uiState: StateFlow<ContributionUiState> = _uiState.asStateFlow()

    private var draftIdempotencyKey: String = UUID.randomUUID().toString()

    init {
        viewModelScope.launch {
            sessionStore.locale.collect { locale ->
                _uiState.update { state ->
                    val phrases = phrasesFor(locale, state.sector)
                    val resolvedPhraseId = if (phrases.any { it.id == state.phraseId }) {
                        state.phraseId
                    } else {
                        phrases.firstOrNull()?.id ?: state.phraseId
                    }
                    state.copy(
                        locale = locale,
                        availablePhrases = phrases,
                        phraseId = resolvedPhraseId
                    )
                }
            }
        }
        viewModelScope.launch {
            sessionStore.activeSession.collect { creds ->
                _uiState.update { state ->
                    val hasSession = creds != null
                    state.copy(
                        hasActiveSession = hasSession,
                        error = if (hasSession && state.error == ContributionError.SESSION_REQUIRED) {
                            null
                        } else {
                            state.error
                        }
                    )
                }
            }
        }
    }

    fun setLocale(locale: LocaleCode) {
        sessionStore.setLocale(locale)
    }

    fun setSector(sector: SectorCode) {
        _uiState.update { state ->
            val phrases = phrasesFor(state.locale, sector)
            val defaultPhrase = phrases.firstOrNull()?.id ?: when (sector) {
                SectorCode.PUBLIC_SERVICE -> "ps_passport_ready"
                SectorCode.HEALTHCARE -> "hc_appointment"
                SectorCode.BANKING -> "bk_card_blocked"
            }
            state.copy(
                sector = sector,
                availablePhrases = phrases,
                phraseId = defaultPhrase
            )
        }
    }

    fun setPhraseId(phraseId: String) {
        _uiState.update { it.copy(phraseId = phraseId) }
    }

    fun setConsentAccepted(accepted: Boolean) {
        _uiState.update {
            it.copy(
                consentAccepted = accepted,
                isRecording = if (!accepted) false else it.isRecording,
                error = null
            )
        }
    }

    fun startRecording() {
        if (!_uiState.value.consentAccepted) {
            _uiState.update { it.copy(error = ContributionError.CONSENT_REQUIRED) }
            return
        }
        draftIdempotencyKey = UUID.randomUUID().toString()
        _uiState.update {
            it.copy(
                isRecording = true,
                recordedFrames = emptyList(),
                framesWithHands = 0,
                receipt = null,
                isWithdrawn = false,
                error = null
            )
        }
    }

    fun stopRecording() {
        _uiState.update { state ->
            val invalid = state.recordedFrames.size < MIN_FRAMES || state.framesWithHands == 0
            state.copy(
                isRecording = false,
                error = if (invalid) ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS else null
            )
        }
    }

    fun onCameraUnavailable() {
        _uiState.update {
            it.copy(
                isRecording = false,
                error = ContributionError.CAMERA_UNAVAILABLE
            )
        }
    }

    fun onHandFrameCaptured(frame: CapturedHandFrame) {
        val dto = LandmarkFrameDto(
            left = LandmarkWindowBuilder.sanitizeHand(frame.left),
            right = LandmarkWindowBuilder.sanitizeHand(frame.right)
        )
        val hasHands = dto.left != null || dto.right != null
        _uiState.update { current ->
            if (!current.isRecording) return@update current
            if (current.recordedFrames.size >= MAX_FRAMES) {
                val invalid = current.framesWithHands == 0
                return@update current.copy(
                    isRecording = false,
                    error = if (invalid) ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS else current.error
                )
            }
            val updatedFrames = current.recordedFrames + dto
            val updatedHandCount = current.framesWithHands + if (hasHands) 1 else 0
            val reachedMax = updatedFrames.size >= MAX_FRAMES
            val invalidAtMax = reachedMax && updatedHandCount == 0
            current.copy(
                recordedFrames = updatedFrames,
                framesWithHands = updatedHandCount,
                isRecording = !reachedMax,
                error = if (invalidAtMax) ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS else current.error
            )
        }
    }

    fun discardDraft() {
        draftIdempotencyKey = UUID.randomUUID().toString()
        _uiState.update {
            it.copy(
                isRecording = false,
                recordedFrames = emptyList(),
                framesWithHands = 0,
                error = null
            )
        }
    }

    fun submitContribution() {
        val state = _uiState.value
        if (state.isSubmitting) return
        if (!state.consentAccepted) {
            _uiState.update { it.copy(error = ContributionError.CONSENT_REQUIRED) }
            return
        }
        if (state.recordedFrames.size !in MIN_FRAMES..MAX_FRAMES || state.framesWithHands == 0) {
            _uiState.update { it.copy(error = ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS) }
            return
        }
        val token = sessionStore.activeSession.value?.accessToken
        if (token.isNullOrBlank()) {
            _uiState.update { it.copy(error = ContributionError.SESSION_REQUIRED) }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(isSubmitting = true, error = null) }
            try {
                val request = CreateContributionRequest(
                    sector = state.sector,
                    phraseId = state.phraseId,
                    consentAccepted = true,
                    sample = ContributionSampleDto(
                        consentVersion = "1",
                        captureFormat = "mediapipe_hands_v1",
                        frames = state.recordedFrames
                    )
                )
                val response = api.createContribution(
                    authorization = "Bearer $token",
                    idempotencyKey = draftIdempotencyKey,
                    request = request
                )
                if (response.isSuccessful && response.body() != null) {
                    val receipt = response.body()!!
                    sessionStore.setContributionReceipt(receipt)
                    _uiState.update {
                        it.copy(
                            isSubmitting = false,
                            receipt = receipt,
                            recordedFrames = emptyList(),
                            framesWithHands = 0
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(isSubmitting = false, error = ContributionError.NETWORK_ERROR)
                    }
                }
            } catch (_: Exception) {
                _uiState.update {
                    it.copy(isSubmitting = false, error = ContributionError.NETWORK_ERROR)
                }
            }
        }
    }

    fun withdrawContribution() {
        val state = _uiState.value
        if (state.isSubmitting) return
        val receipt = state.receipt ?: return
        viewModelScope.launch {
            _uiState.update { it.copy(isSubmitting = true, error = null) }
            try {
                val response = api.withdrawContribution(
                    contributionId = receipt.contribution.id,
                    authorization = "Bearer ${receipt.withdrawalToken}"
                )
                if (response.isSuccessful || response.code() == 204) {
                    sessionStore.setContributionReceipt(null)
                    _uiState.update {
                        it.copy(
                            isSubmitting = false,
                            receipt = null,
                            isWithdrawn = true
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(isSubmitting = false, error = ContributionError.NETWORK_ERROR)
                    }
                }
            } catch (_: Exception) {
                _uiState.update {
                    it.copy(isSubmitting = false, error = ContributionError.NETWORK_ERROR)
                }
            }
        }
    }
}
