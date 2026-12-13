package kg.echosign.mobile.ui.cards

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.local.PhraseCardEntity
import kg.echosign.mobile.data.local.PhraseCardsRepository
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SectorCode
import kg.echosign.mobile.speech.TtsController
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class CardsUiState(
    val locale: LocaleCode = LocaleCode.RU,
    val selectedSector: SectorCode? = null,
    val cards: List<PhraseCardEntity> = emptyList(),
    val fullscreenCard: PhraseCardEntity? = null,
    val isRefreshing: Boolean = false,
    val syncError: Boolean = false,
    val ttsAvailable: Boolean = false,
    val isSpeaking: Boolean = false
)

@OptIn(ExperimentalCoroutinesApi::class)
class CardsViewModel(
    private val repository: PhraseCardsRepository,
    private val sessionStore: SessionStore,
    private val ttsController: TtsController
) : ViewModel() {

    private val _selectedSector = MutableStateFlow<SectorCode?>(null)
    private val _uiState = MutableStateFlow(
        CardsUiState(
            locale = sessionStore.locale.value,
            ttsAvailable = ttsController.isLocaleSupported(sessionStore.locale.value)
        )
    )
    val uiState: StateFlow<CardsUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            repository.ensureSeeded()
        }

        viewModelScope.launch {
            combine(sessionStore.locale, _selectedSector) { locale, sector ->
                locale to sector
            }.flatMapLatest { (locale, sector) ->
                _uiState.update {
                    it.copy(
                        locale = locale,
                        selectedSector = sector,
                        ttsAvailable = ttsController.isLocaleSupported(locale)
                    )
                }
                repository.observeCards(locale, sector)
            }.collect { cards ->
                _uiState.update { it.copy(cards = cards) }
            }
        }

        viewModelScope.launch {
            ttsController.isSpeaking.collect { speaking ->
                _uiState.update { it.copy(isSpeaking = speaking) }
            }
        }

        viewModelScope.launch {
            ttsController.supportedLocales.collect { map ->
                val loc = _uiState.value.locale
                _uiState.update { it.copy(ttsAvailable = map[loc] == true) }
            }
        }
    }

    fun setLocale(locale: LocaleCode) {
        sessionStore.setLocale(locale)
    }

    fun selectSector(sector: SectorCode?) {
        _selectedSector.value = sector
    }

    fun openFullscreen(card: PhraseCardEntity) {
        _uiState.update { it.copy(fullscreenCard = card) }
    }

    fun closeFullscreen() {
        _uiState.update { it.copy(fullscreenCard = null) }
    }

    fun speakCard(card: PhraseCardEntity) {
        val locale = if (card.locale == "ky") LocaleCode.KY else LocaleCode.RU
        ttsController.speak(card.text, locale)
    }

    fun stopSpeaking() {
        ttsController.stop()
    }

    fun refreshFromServer() {
        viewModelScope.launch {
            _uiState.update { it.copy(isRefreshing = true, syncError = false) }
            val result = repository.syncLocaleDeck(_uiState.value.locale)
            _uiState.update {
                it.copy(
                    isRefreshing = false,
                    syncError = result.isFailure
                )
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        ttsController.stop()
    }
}
