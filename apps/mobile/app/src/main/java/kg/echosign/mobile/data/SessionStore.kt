package kg.echosign.mobile.data

import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SessionDto
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class ActiveSessionCredentials(
    val accessToken: String,
    val expiresAt: String,
    val session: SessionDto
)

class SessionStore {
    private val _locale = MutableStateFlow(LocaleCode.RU)
    val locale: StateFlow<LocaleCode> = _locale.asStateFlow()

    private val _activeSession = MutableStateFlow<ActiveSessionCredentials?>(null)
    val activeSession: StateFlow<ActiveSessionCredentials?> = _activeSession.asStateFlow()

    private val _lastContributionReceipt = MutableStateFlow<ContributionReceiptDto?>(null)
    val lastContributionReceipt: StateFlow<ContributionReceiptDto?> = _lastContributionReceipt.asStateFlow()

    fun setLocale(locale: LocaleCode) {
        _locale.value = locale
    }

    fun setActiveSession(credentials: ActiveSessionCredentials) {
        _activeSession.value = credentials
    }

    fun updateSession(session: SessionDto) {
        val current = _activeSession.value ?: return
        _activeSession.value = current.copy(session = session)
    }

    fun clearSession() {
        _activeSession.value = null
    }

    fun setContributionReceipt(receipt: ContributionReceiptDto?) {
        _lastContributionReceipt.value = receipt
    }
}
