package kg.echosign.mobile.ui.session

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.LandmarkWindowBuilder
import kg.echosign.mobile.capture.SinglePendingWindowQueue
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.EchoSignWebSocketClient
import kg.echosign.mobile.data.remote.HttpStatusException
import kg.echosign.mobile.data.remote.WsConnectionState
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.TranslationStatus
import kg.echosign.mobile.data.remote.dto.WsIncomingEvent
import kg.echosign.mobile.speech.TtsController
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class DialogueAuthor {
    OPERATOR,
    VISITOR
}

data class DialogueMessage(
    val id: String,
    val author: DialogueAuthor,
    val text: String,
    val locale: LocaleCode,
    val isInterim: Boolean = false,
    val isLanguageFallback: Boolean = false
)

sealed interface SessionBannerError {
    data object CameraUnavailable : SessionBannerError
    data object TemporaryUnavailable : SessionBannerError
    data class Protocol(val code: String) : SessionBannerError
}

data class SessionUiState(
    val locale: LocaleCode = LocaleCode.RU,
    val connectionState: WsConnectionState = WsConnectionState.Disconnected,
    val isCameraActive: Boolean = false,
    val hasGapWarning: Boolean = false,
    val showUncertainPrompt: Boolean = false,
    val showNoHandsHint: Boolean = false,
    val ttsAvailableForLocale: Boolean = false,
    val isSpeaking: Boolean = false,
    val messages: List<DialogueMessage> = emptyList(),
    val statusBannerError: SessionBannerError? = null
)

// Управляет активным диалогом: WebSocket-сессией, окнами точек рук, дедупликацией реплик и озвучкой.
class SessionViewModel(
    private val api: EchoSignApi,
    private val wsClient: EchoSignWebSocketClient,
    private val sessionStore: SessionStore,
    private val ttsController: TtsController,
    private val clockMs: () -> Long = { SystemClock.uptimeMillis() }
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        SessionUiState(
            locale = sessionStore.locale.value,
            ttsAvailableForLocale = ttsController.isLocaleSupported(sessionStore.locale.value)
        )
    )
    val uiState: StateFlow<SessionUiState> = _uiState.asStateFlow()

    private var activeSessionId: String? = null
    private var windowBuilder: LandmarkWindowBuilder? = null
    private val pendingQueue = SinglePendingWindowQueue(clockMs)

    init {
        observeLocale()
        observeWebSocket()
        observeTts()
    }

    fun startSessionIfNeeded() {
        val creds = sessionStore.activeSession.value ?: return
        val isNewSession = creds.session.id != activeSessionId
        if (isNewSession) {
            activeSessionId = creds.session.id
            pendingQueue.clear()
            windowBuilder = LandmarkWindowBuilder(clockMs())
            _uiState.update {
                it.copy(
                    isCameraActive = false,
                    hasGapWarning = false,
                    showUncertainPrompt = false,
                    showNoHandsHint = false,
                    messages = emptyList(),
                    statusBannerError = null
                )
            }
            wsClient.connect(
                sessionId = creds.session.id,
                fetchTicket = { fetchStreamTicket(creds.session.id, creds.accessToken) }
            )
        } else if (wsClient.connectionState.value is WsConnectionState.Disconnected) {
            if (windowBuilder == null) {
                windowBuilder = LandmarkWindowBuilder(clockMs())
            }
            wsClient.connect(
                sessionId = creds.session.id,
                fetchTicket = { fetchStreamTicket(creds.session.id, creds.accessToken) }
            )
        }
    }

    fun setLocale(locale: LocaleCode) {
        sessionStore.setLocale(locale)
        wsClient.sendLocaleUpdate(locale)
        _uiState.update {
            it.copy(
                locale = locale,
                ttsAvailableForLocale = ttsController.isLocaleSupported(locale)
            )
        }
    }

    fun startCamera() {
        if (_uiState.value.connectionState is WsConnectionState.Ended) return
        if (windowBuilder == null) {
            windowBuilder = LandmarkWindowBuilder(clockMs())
        }
        _uiState.update {
            it.copy(
                isCameraActive = true,
                showNoHandsHint = false,
                statusBannerError = null
            )
        }
    }

    fun stopCamera() {
        if (!_uiState.value.isCameraActive) return
        _uiState.update { it.copy(isCameraActive = false) }
        windowBuilder?.flushCurrentWindow()?.let { window ->
            sendOrQueueWindow(window)
        }
    }

    fun onCameraUnavailable() {
        _uiState.update {
            it.copy(
                isCameraActive = false,
                statusBannerError = SessionBannerError.CameraUnavailable
            )
        }
    }

    fun dismissBannerError() {
        _uiState.update { it.copy(statusBannerError = null) }
    }

    fun onHandFrameCaptured(frame: CapturedHandFrame) {
        viewModelScope.launch {
            if (!_uiState.value.isCameraActive) return@launch
            val builder = windowBuilder ?: LandmarkWindowBuilder(frame.timestampMs).also { windowBuilder = it }
            for (window in builder.addFrame(frame)) {
                sendOrQueueWindow(window)
            }
        }
    }

    fun speakMessage(message: DialogueMessage) {
        if (message.isInterim) return
        if (!ttsController.isLocaleSupported(message.locale)) {
            _uiState.update { it.copy(ttsAvailableForLocale = false) }
            return
        }
        ttsController.speak(message.text, message.locale)
    }

    fun stopSpeaking() {
        ttsController.stop()
    }

    fun prepareForNewConnection() {
        stopSpeaking()
        pendingQueue.clear()
        windowBuilder = null
        activeSessionId = null
        wsClient.disconnect("Changing session")
        sessionStore.clearSession()
        _uiState.update {
            it.copy(
                isCameraActive = false,
                hasGapWarning = false,
                showUncertainPrompt = false,
                showNoHandsHint = false,
                messages = emptyList(),
                statusBannerError = null
            )
        }
    }

    fun endSession() {
        stopSpeaking()
        pendingQueue.clear()
        windowBuilder = null
        activeSessionId = null
        val creds = sessionStore.activeSession.value
        wsClient.disconnect("User ended session")
        sessionStore.clearSession()
        _uiState.update {
            it.copy(
                isCameraActive = false,
                hasGapWarning = false,
                showUncertainPrompt = false,
                showNoHandsHint = false,
                messages = emptyList(),
                statusBannerError = null
            )
        }
        if (creds != null) {
            viewModelScope.launch {
                runCatching {
                    api.closeSession(creds.session.id, "Bearer ${creds.accessToken}")
                }
            }
        }
    }

    private fun sendOrQueueWindow(window: kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload) {
        if (wsClient.sendLandmarksWindow(window)) {
            pendingQueue.clear()
        } else {
            pendingQueue.enqueue(window)
        }
    }

    private suspend fun fetchStreamTicket(sessionId: String, accessToken: String): Result<String> {
        return try {
            val response = api.issueStreamTicket(sessionId, "Bearer $accessToken")
            if (response.isSuccessful) {
                val ticket = response.body()?.ticket
                if (ticket != null) {
                    Result.success(ticket)
                } else {
                    Result.failure(IllegalStateException("Empty stream ticket"))
                }
            } else {
                Result.failure(HttpStatusException(response.code(), "HTTP ${response.code()}"))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    private fun observeLocale() {
        viewModelScope.launch {
            sessionStore.locale.collect { locale ->
                _uiState.update {
                    it.copy(
                        locale = locale,
                        ttsAvailableForLocale = ttsController.isLocaleSupported(locale)
                    )
                }
                if (wsClient.connectionState.value is WsConnectionState.Connected &&
                    sessionStore.activeSession.value?.session?.mobileLocale != locale
                ) {
                    wsClient.sendLocaleUpdate(locale)
                }
            }
        }
    }

    private fun observeWebSocket() {
        viewModelScope.launch {
            wsClient.connectionState.collect { connState ->
                _uiState.update { state ->
                    val ended = connState is WsConnectionState.Ended
                    state.copy(
                        connectionState = connState,
                        isCameraActive = if (ended) false else state.isCameraActive,
                        statusBannerError = if (ended) null else state.statusBannerError,
                        hasGapWarning = if (connState is WsConnectionState.Connected && connState.hasGap) {
                            true
                        } else if (connState is WsConnectionState.Disconnected) {
                            false
                        } else {
                            state.hasGapWarning
                        }
                    )
                }
                if (connState is WsConnectionState.Connected) {
                    val desiredLocale = sessionStore.locale.value
                    if (sessionStore.activeSession.value?.session?.mobileLocale != desiredLocale) {
                        wsClient.sendLocaleUpdate(desiredLocale)
                    }
                    pendingQueue.pollFresh()?.let { wsClient.sendLandmarksWindow(it) }
                }
                if (connState is WsConnectionState.Ended) {
                    ttsController.stop()
                    pendingQueue.clear()
                }
            }
        }

        viewModelScope.launch {
            wsClient.events.collect { received ->
                when (val event = received.event) {
                    is WsIncomingEvent.SessionState -> {
                        if (event.sessionId != activeSessionId) return@collect
                        sessionStore.updateSession(event.payload.session)
                    }

                    is WsIncomingEvent.OperatorMessage -> {
                        if (event.sessionId != activeSessionId) return@collect
                        val payload = event.payload
                        val msg = DialogueMessage(
                            id = payload.messageId,
                            author = DialogueAuthor.OPERATOR,
                            text = payload.text,
                            locale = payload.locale,
                            isInterim = payload.phase == "interim",
                            isLanguageFallback = payload.languageFallback
                        )
                        upsertOperatorMessage(msg)
                    }

                    is WsIncomingEvent.TranslationResult -> {
                        if (event.sessionId != activeSessionId) return@collect
                        val payload = event.payload
                        when (payload.status) {
                            TranslationStatus.TRANSLATED -> {
                                val text = payload.text ?: return@collect
                                val msg = DialogueMessage(
                                    id = payload.windowId,
                                    author = DialogueAuthor.VISITOR,
                                    text = text,
                                    locale = payload.locale,
                                    isInterim = false
                                )
                                _uiState.update { state ->
                                    if (state.messages.any {
                                            it.id == msg.id && it.author == DialogueAuthor.VISITOR
                                        }
                                    ) {
                                        state
                                    } else {
                                        state.copy(
                                            messages = state.messages + msg,
                                            showUncertainPrompt = false,
                                            showNoHandsHint = false,
                                            statusBannerError = null
                                        )
                                    }
                                }
                            }
                            TranslationStatus.UNCERTAIN -> {
                                _uiState.update {
                                    it.copy(showUncertainPrompt = true, showNoHandsHint = false)
                                }
                            }
                            TranslationStatus.NO_HANDS -> {
                                _uiState.update {
                                    it.copy(showUncertainPrompt = false, showNoHandsHint = true)
                                }
                            }
                        }
                    }

                    is WsIncomingEvent.ServerError -> {
                        if (event.sessionId != activeSessionId) return@collect
                        if (event.payload.code == "SESSION_ENDED") {
                            _uiState.update { it.copy(statusBannerError = null) }
                            return@collect
                        }
                        val bannerError = when (event.payload.code) {
                            "TEMPORARY_UNAVAILABLE" -> SessionBannerError.TemporaryUnavailable
                            else -> SessionBannerError.Protocol(event.payload.code)
                        }
                        _uiState.update { it.copy(statusBannerError = bannerError) }
                    }

                    else -> Unit
                }
            }
        }
    }

    private fun upsertOperatorMessage(incoming: DialogueMessage) {
        _uiState.update { state ->
            val existingIndex = state.messages.indexOfFirst {
                it.id == incoming.id && it.author == DialogueAuthor.OPERATOR
            }
            val updated = if (existingIndex >= 0) {
                state.messages.toMutableList().apply {
                    val existing = this[existingIndex]
                    if (!existing.isInterim && incoming.isInterim) {
                        return@apply
                    }
                    this[existingIndex] = incoming
                }
            } else {
                state.messages + incoming
            }
            state.copy(messages = updated)
        }
    }

    private fun observeTts() {
        viewModelScope.launch {
            ttsController.isSpeaking.collect { speaking ->
                _uiState.update { it.copy(isSpeaking = speaking) }
            }
        }
        viewModelScope.launch {
            ttsController.supportedLocales.collect { map ->
                val currentLocale = _uiState.value.locale
                _uiState.update { it.copy(ttsAvailableForLocale = map[currentLocale] == true) }
            }
        }
    }

    override fun onCleared() {
        super.onCleared()
        ttsController.stop()
    }
}
