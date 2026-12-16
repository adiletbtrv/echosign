package kg.echosign.mobile.data

import android.content.Context
import kg.echosign.mobile.data.local.ContributionReceiptStorage
import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SessionDto
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

data class ActiveSessionCredentials(
    val accessToken: String,
    val expiresAt: String,
    val session: SessionDto
)

class SessionStore private constructor(private val receiptStorage: ContributionReceiptStorage?) {
    constructor() : this(receiptStorage = null)
    constructor(context: Context) : this(ContributionReceiptStorage(context))

    private val _locale = MutableStateFlow(LocaleCode.RU)
    val locale: StateFlow<LocaleCode> = _locale.asStateFlow()

    private val _activeSession = MutableStateFlow<ActiveSessionCredentials?>(null)
    val activeSession: StateFlow<ActiveSessionCredentials?> = _activeSession.asStateFlow()

    private val storedReceipts = runCatching { receiptStorage?.read().orEmpty() }
    private val _contributionReceipts = MutableStateFlow(storedReceipts.getOrDefault(emptyList()))
    val contributionReceipts: StateFlow<List<ContributionReceiptDto>> = _contributionReceipts.asStateFlow()
    val hasReceiptStorageError: Boolean = storedReceipts.isFailure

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

    suspend fun saveContributionReceipt(receipt: ContributionReceiptDto): Boolean {
        return storeContributionReceipts(
            listOf(receipt) + _contributionReceipts.value.filterNot {
                it.contribution.id == receipt.contribution.id
            }
        )
    }

    suspend fun removeContributionReceipt(contributionId: String): Boolean {
        return storeContributionReceipts(
            _contributionReceipts.value.filterNot { it.contribution.id == contributionId }
        )
    }

    private suspend fun storeContributionReceipts(receipts: List<ContributionReceiptDto>): Boolean {
        _contributionReceipts.value = receipts
        return withContext(Dispatchers.IO + NonCancellable) {
            runCatching { receiptStorage?.write(receipts) }.isSuccess
        }
    }
}
