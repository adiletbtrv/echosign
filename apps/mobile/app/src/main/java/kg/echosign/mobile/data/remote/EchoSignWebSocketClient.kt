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
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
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

class HttpStatusException(
    val code: Int,
    message: String
) : IllegalStateException(message)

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
        private val FATAL_HTTP_CODES = setOf(400, 401, 403, 404, 409)
    }

    private val stateLock = Any()

    private val _connectionState = MutableStateFlow<WsConnectionState>(WsConnectionState.Disconnected)
    val connectionState: StateFlow<WsConnectionState> = _connectionState.asStateFlow()

    private val _events = MutableSharedFlow<WsReceivedItem>(extraBufferCapacity = 256)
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
        synchronized(stateLock) {
            disconnectInternalLocked(terminal = false)
            manualDisconnect = false
            currentSessionId = sessionId
            ticketProvider = fetchTicket
            reconnectAttempt = 0
            seenReplayableIds.clear()
            lastReplayableEventId = null

            if (initialTicket != null) {
                openSocketLocked(sessionId, initialTicket)
            } else {
                scheduleReconnectLocked(immediate = true)
            }
        }
    }

    fun sendLocaleUpdate(locale: LocaleCode): Boolean {
        val (socket, sessionId) = synchronized(stateLock) {
            if (_connectionState.value !is WsConnectionState.Connected) return false
            activeSocket to currentSessionId
        }
        if (socket == null || sessionId == null) return false
        val encoded = codec.encodeLocaleUpdate(sessionId, locale).getOrNull() ?: return false
        return socket.send(encoded)
    }

    fun sendLandmarksWindow(payload: LandmarksWindowPayload): Boolean {
        val (socket, sessionId) = synchronized(stateLock) {
            if (_connectionState.value !is WsConnectionState.Connected) return false
            activeSocket to currentSessionId
        }
        if (socket == null || sessionId == null) return false
        val encoded = codec.encodeLandmarksWindow(sessionId, payload).getOrNull() ?: return false
        return socket.send(encoded)
    }

    fun disconnect(reason: String = "Client closed") {
        synchronized(stateLock) {
            manualDisconnect = true
            disconnectInternalLocked(terminal = true, reason = reason)
        }
    }

    private fun disconnectInternalLocked(terminal: Boolean, reason: String? = null) {
        reconnectJob?.cancel()
        reconnectJob = null
        activeSocket?.close(1000, reason ?: "Normal close")
        activeSocket = null
        isReplaying = false
        pendingGapWarning = false
        _connectionState.value = if (terminal) {
            WsConnectionState.Ended(1000, reason)
        } else {
            WsConnectionState.Disconnected
        }
    }

    private fun openSocketLocked(sessionId: String, ticket: String) {
        isReplaying = false
        pendingGapWarning = false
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

    private fun scheduleReconnectLocked(immediate: Boolean = false) {
        if (manualDisconnect) return
        val sessionId = currentSessionId ?: return
        val provider = ticketProvider ?: return

        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            if (!immediate) {
                val delayMs = synchronized(stateLock) {
                    if (manualDisconnect) return@launch
                    val baseDelay = reconnectDelaysMs[reconnectAttempt.coerceAtMost(reconnectDelaysMs.lastIndex)]
                    val jitter = Random.nextLong(0L, (baseDelay / 4).coerceAtLeast(1L))
                    reconnectAttempt++
                    _connectionState.value = WsConnectionState.Reconnecting(reconnectAttempt)
                    baseDelay + jitter
                }
                delay(delayMs)
            }
            if (synchronized(stateLock) { manualDisconnect }) return@launch

            val context = currentCoroutineContext()
            val ticketResult = provider()
            synchronized(stateLock) {
                context.ensureActive()
                if (manualDisconnect || currentSessionId != sessionId) return@synchronized
                ticketResult.fold(
                    onSuccess = { ticket ->
                        openSocketLocked(sessionId, ticket)
                    },
                    onFailure = { error ->
                        if (isFatalTicketError(error)) {
                            manualDisconnect = true
                            _connectionState.value = WsConnectionState.Ended(reason = error.message)
                        } else {
                            scheduleReconnectLocked(immediate = false)
                        }
                    }
                )
            }
        }
    }

    private fun isFatalTicketError(error: Throwable): Boolean {
        if (error is HttpStatusException) {
            return error.code in FATAL_HTTP_CODES
        }
        val msg = error.message.orEmpty()
        return msg.contains("HTTP 401") ||
            msg.contains("HTTP 403") ||
            msg.contains("HTTP 404") ||
            msg.contains("HTTP 409")
    }

    private inner class SocketListener(
        private val sessionId: String
    ) : WebSocketListener() {

        override fun onOpen(webSocket: WebSocket, response: Response) {
            synchronized(stateLock) {
                if (webSocket !== activeSocket) return
                _connectionState.value = WsConnectionState.Resuming
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val isCurrent = synchronized(stateLock) { webSocket === activeSocket }
            if (!isCurrent) return
            val event = codec.decode(text)
            handleIncomingEvent(webSocket, event)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            val isCurrent = synchronized(stateLock) { webSocket === activeSocket }
            if (!isCurrent) return
            webSocket.close(1003, "Binary unsupported")
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            val isCurrent = synchronized(stateLock) { webSocket === activeSocket }
            if (!isCurrent) return
            val safeCode = if (code == 1000 || code in 3000..4999) code else 1000
            webSocket.close(safeCode, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            synchronized(stateLock) {
                if (webSocket !== activeSocket) return
                activeSocket = null
                isReplaying = false
                if (manualDisconnect || code in TERMINAL_CLOSE_CODES) {
                    manualDisconnect = true
                    _connectionState.value = WsConnectionState.Ended(code, reason)
                } else {
                    scheduleReconnectLocked(immediate = false)
                }
            }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            synchronized(stateLock) {
                if (webSocket !== activeSocket) return
                activeSocket = null
                isReplaying = false
                val code = response?.code
                if (manualDisconnect || (code != null && code in FATAL_HTTP_CODES)) {
                    manualDisconnect = true
                    _connectionState.value = WsConnectionState.Ended(code, t.message)
                } else {
                    scheduleReconnectLocked(immediate = false)
                }
            }
        }

        private fun handleIncomingEvent(webSocket: WebSocket, event: WsIncomingEvent) {
            when (event) {
                is WsIncomingEvent.SessionReady -> {
                    val anchorId = synchronized(stateLock) {
                        if (webSocket !== activeSocket) return
                        lastReplayableEventId
                    }
                    // После session.ready сразу отправляем session.resume с последним примененным ID события.
                    val resumeMsg = codec.encodeSessionResume(sessionId, anchorId).getOrNull()
                    if (resumeMsg != null) {
                        webSocket.send(resumeMsg)
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.SessionResumeResult -> {
                    synchronized(stateLock) {
                        if (webSocket !== activeSocket) return
                        // Между session.resume.result и первым session.state сервер досылает пропущенные события.
                        isReplaying = true
                        pendingGapWarning = event.payload.status == ResumeStatus.GAP
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.SessionState -> {
                    val session: SessionDto = event.payload.session
                    var shouldCloseTerminal = false
                    synchronized(stateLock) {
                        if (webSocket !== activeSocket) return
                        // Первый session.state после resume завершает фазу восстановления потока.
                        val wasReplaying = isReplaying
                        isReplaying = false
                        if (session.status.isTerminal) {
                            manualDisconnect = true
                            _connectionState.value = WsConnectionState.Ended(reason = session.status.name)
                            shouldCloseTerminal = true
                        } else if (wasReplaying) {
                            reconnectAttempt = 0
                            _connectionState.value = WsConnectionState.Connected(hasGap = pendingGapWarning)
                            pendingGapWarning = false
                        }
                    }
                    if (shouldCloseTerminal) {
                        webSocket.close(1000, "Session ended")
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = false))
                }

                is WsIncomingEvent.TranslationResult -> {
                    val replayable = event.payload.status == TranslationStatus.TRANSLATED
                    val replayingNow: Boolean
                    if (replayable) {
                        val isDuplicate = synchronized(stateLock) {
                            if (webSocket !== activeSocket) return
                            replayingNow = isReplaying
                            val dup = !seenReplayableIds.add(event.id)
                            if (!dup) {
                                lastReplayableEventId = event.id
                            }
                            dup
                        }
                        sendAck(webSocket, event.id, if (isDuplicate) "duplicate" else "accepted")
                        if (isDuplicate) return
                    } else {
                        replayingNow = synchronized(stateLock) { isReplaying }
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = replayingNow))
                }

                is WsIncomingEvent.OperatorMessage -> {
                    val isFinal = event.payload.phase == "final"
                    val replayingNow: Boolean
                    if (isFinal) {
                        val isDuplicate = synchronized(stateLock) {
                            if (webSocket !== activeSocket) return
                            replayingNow = isReplaying
                            val dup = !seenReplayableIds.add(event.id)
                            if (!dup) {
                                lastReplayableEventId = event.id
                            }
                            dup
                        }
                        sendAck(webSocket, event.id, if (isDuplicate) "duplicate" else "accepted")
                        if (isDuplicate) return
                    } else {
                        replayingNow = synchronized(stateLock) { isReplaying }
                    }
                    _events.tryEmit(WsReceivedItem(event, isReplay = replayingNow))
                }

                is WsIncomingEvent.ServerError -> {
                    var shouldCloseTerminal = false
                    synchronized(stateLock) {
                        if (webSocket !== activeSocket) return
                        if (event.payload.code == "SESSION_ENDED") {
                            manualDisconnect = true
                            _connectionState.value = WsConnectionState.Ended(reason = event.payload.message)
                            shouldCloseTerminal = true
                        }
                    }
                    if (shouldCloseTerminal) {
                        webSocket.close(1000, "Session ended")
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
