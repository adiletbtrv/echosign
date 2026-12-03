package kg.echosign.mobile.ui.contribution

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.LandmarkWindowBuilder
import kg.echosign.mobile.data.SessionStore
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
    NETWORK_ERROR
}

data class ContributionUiState(
    val locale: LocaleCode = LocaleCode.RU,
    val sector: SectorCode = SectorCode.PUBLIC_SERVICE,
    val phraseId: String = "ps_passport_ready",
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
    }

    private val _uiState = MutableStateFlow(
        ContributionUiState(
            locale = sessionStore.locale.value,
            receipt = sessionStore.lastContributionReceipt.value
        )
    )
    val uiState: StateFlow<ContributionUiState> = _uiState.asStateFlow()

    private var draftIdempotencyKey: String = UUID.randomUUID().toString()

    fun setLocale(locale: LocaleCode) {
        sessionStore.setLocale(locale)
        _uiState.update { it.copy(locale = locale) }
    }

    fun setSector(sector: SectorCode) {
        val defaultPhrase = when (sector) {
            SectorCode.PUBLIC_SERVICE -> "ps_passport_ready"
            SectorCode.HEALTHCARE -> "hc_appointment"
            SectorCode.BANKING -> "bk_card_blocked"
        }
        _uiState.update { it.copy(sector = sector, phraseId = defaultPhrase) }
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

    fun onHandFrameCaptured(frame: CapturedHandFrame) {
        val current = _uiState.value
        if (!current.isRecording) return
        if (current.recordedFrames.size >= MAX_FRAMES) {
            stopRecording()
            return
        }
        val dto = LandmarkFrameDto(
            left = LandmarkWindowBuilder.sanitizeHand(frame.left),
            right = LandmarkWindowBuilder.sanitizeHand(frame.right)
        )
        val hasHands = dto.left != null || dto.right != null
        val updatedFrames = current.recordedFrames + dto
        val updatedHandCount = current.framesWithHands + if (hasHands) 1 else 0
        val reachedMax = updatedFrames.size >= MAX_FRAMES
        _uiState.update {
            it.copy(
                recordedFrames = updatedFrames,
                framesWithHands = updatedHandCount,
                isRecording = !reachedMax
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
        val receipt = _uiState.value.receipt ?: return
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
