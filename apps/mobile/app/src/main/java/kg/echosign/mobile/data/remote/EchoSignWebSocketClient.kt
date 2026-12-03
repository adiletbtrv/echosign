package kg.echosign.mobile.data.remote

import kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.ResumeStatus
import kg.echosign.mobile.data.remote.dto.SessionDto
import kg.echosign.mobile.data.remote.dto.TranslationStatus
import kg.echosign.mobile.data.remote.dto.WsIncomingEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import kotlin.random.Random

sealed interface WsConnectionState {
    data object Disconnected : WsConnectionState
    data object Connecting : WsConnectionState
    data object Resuming : WsConnectionState
    data class Connected(val hasGap: Boolean = false) : WsConnectionState
    data class Reconnecting(val attempt: Int) : WsConnectionState
    data class Ended(val code: Int? = null, val reason: String? = null) : WsConnectionState
}

data class WsReceivedItem(
    val event: WsIncomingEvent,
    val isReplay: Boolean
)

// Клиент WebSocket подпротокола echosign.v1: управляет session.resume, дедупликацией и переподключением.
class EchoSignWebSocketClient(
    private val okHttpClient: OkHttpClient,
    private val wsBaseUrl: String,
    private val codec: WsMessageCodec = WsMessageCodec(),
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val reconnectDelaysMs: List<Long> = listOf(500L, 1_000L, 2_000L, 4_000L, 8_000L)
) {
    companion object {
        const val SUBPROTOCOL = "echosign.v1"
        private val TERMINAL_CLOSE_CODES = setOf(1000, 1008, 4001, 4002, 4003)
    }

    private val _connectionState = MutableStateFlow<WsConnectionState>(WsConnectionState.Disconnected)
    val connectionState: StateFlow<WsConnectionState> = _connectionState.asStateFlow()

    private val _events = MutableSharedFlow<WsReceivedItem>(extraBufferCapacity = 64)
    val events: SharedFlow<WsReceivedItem> = _events.asSharedFlow()

    private var activeSocket: WebSocket? = null
    private var currentSessionId: String? = null
    private var ticketProvider: (suspend () -> Result<String>)? = null
    private var lastReplayableEventId: String? = null
    private val seenReplayableIds = LinkedHashSet<String>()
    private var isReplaying: Boolean = false
    private var pendingGapWarning: Boolean = false
    private var manualDisconnect: Boolean = false
    private var reconnectAttempt: Int = 0
    private var reconnectJob: Job? = null

    fun connect(
        sessionId: String,
        initialTicket: String? = null,
        fetchTicket: suspend () -> Result<String>
    ) {
        disconnectInternal(terminal = false)
        manualDisconnect = false
        currentSessionId = sessionId
        ticketProvider = fetchTicket
        reconnectAttempt = 0
        seenReplayableIds.clear()
        lastReplayableEventId = null

        if (initialTicket != null) {
            openSocket(sessionId, initialTicket)
        } else {
            scheduleReconnect(immediate = true)
        }
    }

    fun sendLocaleUpdate(locale: LocaleCode): Boolean {
        val sessionId = currentSessionId ?: return false
        val encoded = codec.encodeLocaleUpdate(sessionId, locale).getOrNull() ?: return false
        return activeSocket?.send(encoded) == true
    }

    fun sendLandmarksWindow(payload: LandmarksWindowPayload): Boolean {
        if (_connectionState.value !is WsConnectionState.Connected) return false
        val sessionId = currentSessionId ?: return false
        val encoded = codec.encodeLandmarksWindow(sessionId, payload).getOrNull() ?: return false
        return activeSocket?.send(encoded) == true
    }

    fun disconnect(reason: String = "Client closed") {
        manualDisconnect = true
        disconnectInternal(terminal = true, reason = reason)
    }

    private fun disconnectInternal(terminal: Boolean, reason: String? = null) {
        reconnectJob?.cancel()
        reconnectJob = null
        activeSocket?.close(1000, reason ?: "Normal close")
        activeSocket = null
        isReplaying = false
        if (terminal) {
            _connectionState.value = WsConnectionState.Ended(1000, reason)
        } else {
            _connectionState.value = WsConnectionState.Disconnected
        }
    }

    private fun openSocket(sessionId: String, ticket: String) {
        _connectionState.value = if (reconnectAttempt == 0) {
            WsConnectionState.Connecting
        } else {
            WsConnectionState.Reconnecting(reconnectAttempt)
        }

        val url = "${wsBaseUrl.trimEnd('/')}/v1/sessions/$sessionId/stream?ticket=$ticket"
        val request = Request.Builder()
            .url(url)
            .header("Sec-WebSocket-Protocol", SUBPROTOCOL)
            .build()

        activeSocket = okHttpClient.newWebSocket(request, SocketListener(sessionId))
    }

    private fun scheduleReconnect(immediate: Boolean = false) {
        if (manualDisconnect) return
        val sessionId = currentSessionId ?: return
        val provider = ticketProvider ?: return

        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            if (!immediate) {
                val baseDelay = reconnectDelaysMs[reconnectAttempt.coerceAtMost(reconnectDelaysMs.lastIndex)]
                val jitter = Random.nextLong(0L, (baseDelay / 4).coerceAtLeast(1L))
                reconnectAttempt++
                _connectionState.value = WsConnectionState.Reconnecting(reconnectAttempt)
                delay(baseDelay + jitter)
            }
            if (manualDisconnect) return@launch

            val ticketResult = provider()
            ticketResult.fold(
                onSuccess = { ticket ->
                    if (!manualDisconnect) {
                        openSocket(sessionId, ticket)
                    }
                },
                onFailure = { error ->
                    if (isFatalTicketError(error)) {
                        manualDisconnect = true
                        _connectionState.value = WsConnectionState.Ended(reason = error.message)
                    } else {
                        scheduleReconnect(immediate = false)
                    }
                }
            )
        }
    }

    private fun isFatalTicketError(error: Throwable): Boolean {
        val msg = error.message.orEmpty()
        return msg.contains("401") || msg.contains("403") || msg.contains("404") || msg.contains("409")
    }

    private inner class SocketListener(
        private val sessionId: String
    ) : WebSocketListener() {

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (webSocket !== activeSocket) return
            reconnectAttempt = 0
            _connectionState.value = WsConnectionState.Resuming
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== activeSocket) return
            val event = codec.decode(text)
            handleIncomingEvent(webSocket, event)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== activeSocket) return
            webSocket.close(1003, "Binary unsupported")
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            if (webSocket !== activeSocket) return
            webSocket.close(code, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (webSocket !== activeSocket) return
            activeSocket = null
            isReplaying = false
            if (manualDisconnect || code in TERMINAL_CLOSE_CODES) {
                manualDisconnect = true
                _connectionState.value = WsConnectionState.Ended(code, reason)
            } else {
                scheduleReconnect(immediate = false)
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (webSocket !== activeSocket) return
            activeSocket = null
            isReplaying = false
            val code = response?.code
            if (manualDisconnect || code in listOf(401, 403, 404, 409)) {
                manualDisconnect = true
                _connectionState.value = WsConnectionState.Ended(code, t.message)
            } else {
                scheduleReconnect(immediate = false)
            }
        }

        private fun handleIncomingEvent(webSocket: WebSocket, event: WsIncomingEvent) {
            when (event) {
                is WsIncomingEvent.SessionReady -> {
                    // После session.ready сразу отправляем session.resume с последним примененным ID события.
                    val resumeMsg = codec.encodeSessionResume(sessionId, lastReplayableEventId).getOrNull()
                    if (resumeMsg != null) {
                        webSocket.send(resumeMsg)
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.SessionResumeResult -> {
                    // Между session.resume.result и первым session.state сервер досылает пропущенные события.
                    isReplaying = true
                    pendingGapWarning = event.payload.status == ResumeStatus.GAP
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.SessionState -> {
                    // Первый session.state после resume завершает фазу восстановления потока.
                    val wasReplaying = isReplaying
                    isReplaying = false
                    val session: SessionDto = event.payload.session
                    if (session.status.isTerminal) {
                        manualDisconnect = true
                        _connectionState.value = WsConnectionState.Ended(reason = session.status.name)
                    } else if (wasReplaying || _connectionState.value is WsConnectionState.Resuming) {
                        _connectionState.value = WsConnectionState.Connected(hasGap = pendingGapWarning)
                        pendingGapWarning = false
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.TranslationResult -> {
                    val replayable = event.payload.status == TranslationStatus.TRANSLATED
                    if (replayable) {
                        val isDuplicate = !seenReplayableIds.add(event.id)
                        sendAck(webSocket, event.id, if (isDuplicate) "duplicate" else "accepted")
                        if (isDuplicate) return
                        lastReplayableEventId = event.id
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = isReplaying))
                }

                is WsIncomingEvent.OperatorMessage -> {
                    val isFinal = event.payload.phase == "final"
                    if (isFinal) {
                        val isDuplicate = !seenReplayableIds.add(event.id)
                        sendAck(webSocket, event.id, if (isDuplicate) "duplicate" else "accepted")
                        if (isDuplicate) return
                        lastReplayableEventId = event.id
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = isReplaying))
                }

                is WsIncomingEvent.ServerError -> {
                    if (event.payload.code == "SESSION_ENDED") {
                        manualDisconnect = true
                        _connectionState.value = WsConnectionState.Ended(reason = event.payload.message)
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.EventAck,
                is WsIncomingEvent.Unknown,
                is WsIncomingEvent.Malformed -> {
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }
            }
        }

        private fun sendAck(webSocket: WebSocket, eventId: String, status: String) {
            codec.encodeEventAck(sessionId, eventId, status).onSuccess { ackJson ->
                webSocket.send(ackJson)
            }
        }
    }
}
