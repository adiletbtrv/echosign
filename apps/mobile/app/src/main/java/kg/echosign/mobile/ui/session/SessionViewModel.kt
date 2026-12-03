package kg.echosign.mobile.ui.session

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.LandmarkWindowBuilder
import kg.echosign.mobile.capture.SinglePendingWindowQueue
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.EchoSignWebSocketClient
import kg.echosign.mobile.data.remote.WsConnectionState
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.TranslationStatus
import kg.echosign.mobile.data.remote.dto.WsIncomingEvent
import kg.echosign.mobile.speech.TtsController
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
    val statusBannerError: String? = null
)

// Управляет активным диалогом: WebSocket-сессией, окнами точек рук, дедупликацией реплик и озвучкой.
class SessionViewModel(
    private val api: EchoSignApi,
    private val wsClient: EchoSignWebSocketClient,
    private val sessionStore: SessionStore,
    private val ttsController: TtsController,
    private val clockMs: () -> Long = { System.currentTimeMillis() }
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        SessionUiState(
            locale = sessionStore.locale.value,
            ttsAvailableForLocale = ttsController.isLocaleSupported(sessionStore.locale.value)
        )
    )
    val uiState: StateFlow<SessionUiState> = _uiState.asStateFlow()

    private var windowBuilder: LandmarkWindowBuilder? = null
    private val pendingQueue = SinglePendingWindowQueue(clockMs)

    init {
        observeWebSocket()
        observeTts()
    }

    fun startSessionIfNeeded() {
        val creds = sessionStore.activeSession.value ?: return
        if (windowBuilder == null) {
            windowBuilder = LandmarkWindowBuilder(clockMs())
        }
        val state = wsClient.connectionState.value
        if (state is WsConnectionState.Disconnected) {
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
        _uiState.update { it.copy(isCameraActive = true, showNoHandsHint = false) }
    }

    fun stopCamera() {
        windowBuilder?.flushCurrentWindow()?.let { window ->
            sendOrQueueWindow(window)
        }
        _uiState.update { it.copy(isCameraActive = false) }
    }

    fun onHandFrameCaptured(frame: CapturedHandFrame) {
        if (!_uiState.value.isCameraActive) return
        val builder = windowBuilder ?: LandmarkWindowBuilder(frame.timestampMs).also { windowBuilder = it }
        val completedWindows = builder.addFrame(frame)
        for (window in completedWindows) {
            sendOrQueueWindow(window)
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

    fun endSession() {
        stopCamera()
        stopSpeaking()
        pendingQueue.clear()
        val creds = sessionStore.activeSession.value
        wsClient.disconnect("User ended session")
        sessionStore.clearSession()
        if (creds != null) {
            viewModelScope.launch {
                runCatching {
                    api.closeSession(creds.session.id, "Bearer ${creds.accessToken}")
                }
            }
        }
    }

    private fun sendOrQueueWindow(window: kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload) {
        if (!wsClient.sendLandmarksWindow(window)) {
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
                Result.failure(IllegalStateException("HTTP ${response.code()}"))
            }
        } catch (e: Exception) {
            Result.failure(e)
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
                        sessionStore.updateSession(event.payload.session)
                    }

                    is WsIncomingEvent.OperatorMessage -> {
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
                                    if (state.messages.any { it.id == msg.id }) {
                                        state
                                    } else {
                                        state.copy(
                                            messages = state.messages + msg,
                                            showUncertainPrompt = false,
                                            showNoHandsHint = false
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
                                    it.copy(showNoHandsHint = true)
                                }
                            }
                        }
                    }

                    is WsIncomingEvent.ServerError -> {
                        _uiState.update { it.copy(statusBannerError = event.payload.message) }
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
