package kg.echosign.mobile.ui.join

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.data.ActiveSessionCredentials
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.QrParseResult
import kg.echosign.mobile.data.remote.QrPayloadParser
import kg.echosign.mobile.data.remote.dto.JoinSessionRequest
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class JoinError {
    QR_INVALID,
    QR_UNAVAILABLE,
    NETWORK_ERROR
}

data class JoinUiState(
    val locale: LocaleCode = LocaleCode.RU,
    val historyConsent: Boolean = false,
    val manualCode: String = "",
    val isConnecting: Boolean = false,
    val cameraUnavailable: Boolean = false,
    val error: JoinError? = null,
    val connectedSessionId: String? = null
)

class JoinViewModel(
    private val api: EchoSignApi,
    private val sessionStore: SessionStore
) : ViewModel() {

    private val _uiState = MutableStateFlow(JoinUiState(locale = sessionStore.locale.value))
    val uiState: StateFlow<JoinUiState> = _uiState.asStateFlow()

    private var lastSubmittedCode: String? = null

    init {
        viewModelScope.launch {
            sessionStore.locale.collect { locale ->
                _uiState.update { it.copy(locale = locale) }
            }
        }
    }

    fun setLocale(locale: LocaleCode) {
        sessionStore.setLocale(locale)
        _uiState.update { it.copy(locale = locale) }
    }

    fun setHistoryConsent(enabled: Boolean) {
        _uiState.update { it.copy(historyConsent = enabled) }
    }

    fun onManualCodeChanged(value: String) {
        _uiState.update { it.copy(manualCode = value, error = null) }
    }

    fun clearError() {
        lastSubmittedCode = null
        _uiState.update { it.copy(error = null) }
    }

    fun onCameraUnavailable() {
        _uiState.update { it.copy(cameraUnavailable = true) }
    }

    fun onNavigationHandled() {
        _uiState.update { it.copy(connectedSessionId = null, manualCode = "") }
    }

    fun onQrScanned(rawQrValue: String) {
        if (_uiState.value.isConnecting) return
        when (val parsed = QrPayloadParser.parse(rawQrValue)) {
            is QrParseResult.Valid -> {
                if (parsed.joinCode == lastSubmittedCode) return
                joinWithCode(parsed.joinCode)
            }
            is QrParseResult.Invalid -> {
                _uiState.update { it.copy(error = JoinError.QR_INVALID) }
            }
        }
    }

    fun onManualJoinClicked() {
        if (_uiState.value.isConnecting) return
        val code = _uiState.value.manualCode.trim()
        if (!QrPayloadParser.isValidJoinCode(code)) {
            _uiState.update { it.copy(error = JoinError.QR_INVALID) }
            return
        }
        joinWithCode(code)
    }

    private fun joinWithCode(joinCode: String) {
        if (_uiState.value.isConnecting) return
        lastSubmittedCode = joinCode
        viewModelScope.launch {
            _uiState.update { it.copy(isConnecting = true, error = null) }
            try {
                val response = api.joinSession(
                    JoinSessionRequest(
                        joinCode = joinCode,
                        locale = _uiState.value.locale,
                        historyConsent = _uiState.value.historyConsent
                    )
                )
                if (response.isSuccessful) {
                    val body = response.body()
                    if (body != null) {
                        sessionStore.setActiveSession(
                            ActiveSessionCredentials(
                                accessToken = body.accessToken,
                                expiresAt = body.expiresAt,
                                session = body.session
                            )
                        )
                        lastSubmittedCode = null
                        _uiState.update {
                            it.copy(
                                isConnecting = false,
                                connectedSessionId = body.session.id,
                                historyConsent = false,
                                error = null
                            )
                        }
                    } else {
                        _uiState.update { it.copy(isConnecting = false, error = JoinError.NETWORK_ERROR) }
                    }
                } else {
                    val joinError = when (response.code()) {
                        400 -> JoinError.QR_INVALID
                        410 -> JoinError.QR_UNAVAILABLE
                        else -> JoinError.NETWORK_ERROR
                    }
                    _uiState.update { it.copy(isConnecting = false, error = joinError) }
                }
            } catch (_: Exception) {
                _uiState.update { it.copy(isConnecting = false, error = JoinError.NETWORK_ERROR) }
            }
        }
    }
}
