package kg.echosign.mobile.ui

import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.data.ActiveSessionCredentials
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.remote.EchoSignWebSocketClient
import kg.echosign.mobile.data.remote.NetworkModule
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SectorCode
import kg.echosign.mobile.data.remote.dto.SessionDto
import kg.echosign.mobile.data.remote.dto.SessionStatus
import kg.echosign.mobile.speech.TtsController
import kg.echosign.mobile.ui.contribution.ContributionError
import kg.echosign.mobile.ui.contribution.ContributionViewModel
import kg.echosign.mobile.ui.join.JoinError
import kg.echosign.mobile.ui.join.JoinViewModel
import kg.echosign.mobile.ui.session.DialogueAuthor
import kg.echosign.mobile.ui.session.DialogueMessage
import kg.echosign.mobile.ui.session.SessionBannerError
import kg.echosign.mobile.ui.session.SessionViewModel
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ViewModelsTest {

    private val testDispatcher = UnconfinedTestDispatcher()
    private lateinit var server: MockWebServer

    private class FakeTtsController : TtsController {
        override val isSpeaking = MutableStateFlow(false)
        override val supportedLocales = MutableStateFlow(
            mapOf(LocaleCode.RU to true, LocaleCode.KY to false)
        )
        val spoken = mutableListOf<Pair<String, LocaleCode>>()

        override fun isLocaleSupported(locale: LocaleCode): Boolean =
            supportedLocales.value[locale] == true

        override fun speak(text: String, locale: LocaleCode): Boolean {
            if (!isLocaleSupported(locale)) return false
            spoken.add(text to locale)
            return true
        }

        override fun stop() {
            isSpeaking.value = false
        }

        override fun shutdown() = Unit
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
        runCatching { server.shutdown() }
    }

    @Test
    fun `JoinViewModel handles 410 QR unavailable and valid join`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val store = SessionStore()
        val vm = JoinViewModel(api, store)

        server.enqueue(MockResponse().setResponseCode(410))
        vm.onQrScanned("""{"v":1,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw"}""")
        withTimeout(5_000) {
            vm.uiState.first { !it.isConnecting && it.error != null }
        }
        assertEquals(JoinError.QR_UNAVAILABLE, vm.uiState.value.error)

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "accessToken": "token_123456789012345678901234567890",
                      "expiresAt": "2026-12-03T10:30:00Z",
                      "session": {
                        "id": "597bd1b7-4048-4f8b-aeed-aa5c3eab5500",
                        "sector": "public_service",
                        "status": "active",
                        "operatorLocale": "ru",
                        "mobileLocale": "ru",
                        "historyEnabled": false,
                        "createdAt": "2026-12-03T10:00:00Z",
                        "expiresAt": "2026-12-03T10:30:00Z",
                        "endedAt": null
                      }
                    }
                    """.trimIndent()
                )
        )
        vm.clearError()
        vm.setHistoryConsent(true)
        vm.onQrScanned("""{"v":1,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw"}""")
        withTimeout(5_000) {
            vm.uiState.first { !it.isConnecting && it.connectedSessionId != null }
        }
        assertNotNull(store.activeSession.value)
        assertEquals(false, vm.uiState.value.historyConsent)
        assertEquals("597bd1b7-4048-4f8b-aeed-aa5c3eab5500", vm.uiState.value.connectedSessionId)
    }

    @Test
    fun `SessionViewModel only speaks completed messages in supported locales`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val ws = EchoSignWebSocketClient(OkHttpClient(), "ws://127.0.0.1:1")
        val store = SessionStore()
        val tts = FakeTtsController()
        val vm = SessionViewModel(api, ws, store, tts, clockMs = { 0L })

        vm.speakMessage(DialogueMessage("1", DialogueAuthor.OPERATOR, "Draft", LocaleCode.RU, isInterim = true))
        assertTrue(tts.spoken.isEmpty())

        vm.speakMessage(DialogueMessage("1", DialogueAuthor.OPERATOR, "Салам", LocaleCode.KY, isInterim = false))
        assertTrue(tts.spoken.isEmpty())

        vm.speakMessage(DialogueMessage("1", DialogueAuthor.OPERATOR, "Паспорт готов", LocaleCode.RU, isInterim = false))
        assertEquals(listOf("Паспорт готов" to LocaleCode.RU), tts.spoken)
    }

    @Test
    fun `ContributionViewModel enforces consent, frame count, and supports withdrawal`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val store = SessionStore().apply {
            setActiveSession(
                ActiveSessionCredentials(
                    accessToken = "mobile_token_123456789012345678901234",
                    expiresAt = "2026-12-03T10:30:00Z",
                    session = SessionDto(
                        id = "597bd1b7-4048-4f8b-aeed-aa5c3eab5500",
                        sector = SectorCode.PUBLIC_SERVICE,
                        status = SessionStatus.ACTIVE,
                        operatorLocale = LocaleCode.RU,
                        mobileLocale = LocaleCode.RU,
                        historyEnabled = false,
                        createdAt = "2026-12-03T10:00:00Z",
                        expiresAt = "2026-12-03T10:30:00Z"
                    )
                )
            )
        }
        val vm = ContributionViewModel(api, store)

        vm.startRecording()
        assertEquals(ContributionError.CONSENT_REQUIRED, vm.uiState.value.error)

        vm.setConsentAccepted(true)
        vm.startRecording()
        val hand = List(21) { listOf(0.5, 0.5, 0.0) }
        repeat(15) { idx ->
            vm.onHandFrameCaptured(CapturedHandFrame(idx * 33L, hand, null))
        }
        vm.stopRecording()
        assertTrue(vm.uiState.value.canSubmit)

        vm.setConsentAccepted(false)
        assertTrue(vm.uiState.value.recordedFrames.isEmpty())
        vm.setConsentAccepted(true)
        assertTrue(!vm.uiState.value.canSubmit)
        vm.startRecording()
        repeat(15) { idx ->
            vm.onHandFrameCaptured(CapturedHandFrame(idx * 33L, hand, null))
        }
        vm.stopRecording()

        server.enqueue(
            MockResponse()
                .setResponseCode(201)
                .setBody(
                    """
                    {
                      "contribution": {
                        "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                        "sector": "public_service",
                        "phraseId": "ps_passport_ready",
                        "status": "pending",
                        "version": 1,
                        "reviewReason": null,
                        "createdAt": "2026-12-03T10:05:00Z",
                        "expiresAt": "2027-03-03T10:05:00Z"
                      },
                      "withdrawalToken": "withdraw_token_123456789012345678901234"
                    }
                    """.trimIndent()
                )
        )
        vm.submitContribution()
        withTimeout(5_000) {
            vm.uiState.first { !it.isSubmitting && it.receipts.isNotEmpty() }
        }
        val receipt = vm.uiState.value.receipts.single()
        vm.setConsentAccepted(true)
        vm.startRecording()
        assertTrue(vm.uiState.value.isRecording)
        assertEquals(receipt, vm.uiState.value.receipts.single())
        vm.setConsentAccepted(false)
        store.clearSession()

        server.enqueue(MockResponse().setResponseCode(204))
        vm.withdrawContribution(receipt.contribution.id)
        withTimeout(5_000) {
            vm.uiState.first { !it.isSubmitting && it.isWithdrawn }
        }
        assertTrue(vm.uiState.value.receipts.isEmpty())
        assertTrue(vm.uiState.value.isWithdrawn)
    }

    @Test
    fun `ContributionViewModel rejects 150 empty frames and requires active session`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val store = SessionStore()
        val vm = ContributionViewModel(api, store)

        vm.setConsentAccepted(true)
        vm.startRecording()
        repeat(ContributionViewModel.MAX_FRAMES) { idx ->
            vm.onHandFrameCaptured(CapturedHandFrame(idx * 33L, null, null))
        }
        assertTrue(!vm.uiState.value.isRecording)
        assertEquals(ContributionError.INVALID_SAMPLE_LENGTH_OR_NO_HANDS, vm.uiState.value.error)

        // Valid hand frames without an active session -> SESSION_REQUIRED
        vm.startRecording()
        val hand = List(21) { listOf(0.5, 0.5, 0.0) }
        repeat(ContributionViewModel.MIN_FRAMES) { idx ->
            vm.onHandFrameCaptured(CapturedHandFrame(idx * 33L, hand, null))
        }
        vm.stopRecording()
        vm.submitContribution()
        assertEquals(ContributionError.SESSION_REQUIRED, vm.uiState.value.error)
    }

    @Test
    fun `SessionViewModel reconnects cleanly for a second session after endSession`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val wsUrl = server.url("/").toString().replace("http://", "ws://")
        val ws = EchoSignWebSocketClient(OkHttpClient(), wsUrl, reconnectDelaysMs = listOf(10L))
        val store = SessionStore()
        val tts = FakeTtsController()
        val vm = SessionViewModel(api, ws, store, tts, clockMs = { 0L })

        fun enqueueSessionFlow(sessionId: String) {
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"ticket":"ticket_123456789012345678901234567890","expiresAt":"2026-12-03T10:30:00Z"}""")
            )
            server.enqueue(
                MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                        webSocket.send(
                            """
                            {
                              "v":1,"type":"session.ready","id":"11111111-1111-1111-1111-111111111111","sessionId":"$sessionId",
                              "payload":{"role":"mobile","heartbeatIntervalMs":20000,"maxMessageBytes":49152,
                              "session":{"id":"$sessionId","sector":"public_service","status":"active","operatorLocale":"ru","mobileLocale":"ru","historyEnabled":false,"createdAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T10:30:00Z","endedAt":null}}
                            }
                            """.trimIndent()
                        )
                    }

                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (text.contains("session.resume")) {
                            webSocket.send(
                                """{"v":1,"type":"session.resume.result","id":"22222222-2222-2222-2222-222222222222","sessionId":"$sessionId","payload":{"status":"ok"}}"""
                            )
                            webSocket.send(
                                """
                                {
                                  "v":1,"type":"session.state","id":"33333333-3333-3333-3333-333333333333","sessionId":"$sessionId",
                                  "payload":{"session":{"id":"$sessionId","sector":"public_service","status":"active","operatorLocale":"ru","mobileLocale":"ru","historyEnabled":false,"createdAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T10:30:00Z","endedAt":null}}
                                }
                                """.trimIndent()
                            )
                            webSocket.send(
                                """
                                {
                                  "v":1,"type":"error","id":"44444444-4444-4444-4444-444444444444","sessionId":"$sessionId",
                                  "payload":{"code":"TEMPORARY_UNAVAILABLE","message":"ML down","eventId":null,"retryable":true}
                                }
                                """.trimIndent()
                            )
                        }
                    }

                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(1000, reason)
                    }
                })
            )
        }

        val session1 = "597bd1b7-4048-4f8b-aeed-aa5c3eab5501"
        val session2 = "597bd1b7-4048-4f8b-aeed-aa5c3eab5502"

        store.setActiveSession(
            ActiveSessionCredentials(
                accessToken = "mobile_token_123456789012345678901234",
                expiresAt = "2026-12-03T10:30:00Z",
                session = SessionDto(
                    id = session1,
                    sector = SectorCode.PUBLIC_SERVICE,
                    status = SessionStatus.ACTIVE,
                    operatorLocale = LocaleCode.RU,
                    mobileLocale = LocaleCode.RU,
                    historyEnabled = false,
                    createdAt = "2026-12-03T10:00:00Z",
                    expiresAt = "2026-12-03T10:30:00Z"
                )
            )
        )
        enqueueSessionFlow(session1)
        vm.startSessionIfNeeded()
        withTimeout(5_000) {
            vm.uiState.first { it.statusBannerError == SessionBannerError.TemporaryUnavailable }
        }

        // Enqueue closeSession response and end session 1
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"id":"$session1","sector":"public_service","status":"closed","operatorLocale":"ru","mobileLocale":"ru","historyEnabled":false,"createdAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T10:30:00Z","endedAt":"2026-12-03T10:01:00Z"}""")
        )
        vm.endSession()
        assertNull(vm.uiState.value.statusBannerError)

        // Start session 2 — must connect cleanly instead of staying Ended
        store.setActiveSession(
            ActiveSessionCredentials(
                accessToken = "mobile_token_223456789012345678901234",
                expiresAt = "2026-12-03T11:30:00Z",
                session = SessionDto(
                    id = session2,
                    sector = SectorCode.PUBLIC_SERVICE,
                    status = SessionStatus.ACTIVE,
                    operatorLocale = LocaleCode.RU,
                    mobileLocale = LocaleCode.RU,
                    historyEnabled = false,
                    createdAt = "2026-12-03T11:00:00Z",
                    expiresAt = "2026-12-03T11:30:00Z"
                )
            )
        )
        enqueueSessionFlow(session2)
        vm.startSessionIfNeeded()
        withTimeout(5_000) {
            vm.uiState.first {
                it.connectionState is kg.echosign.mobile.data.remote.WsConnectionState.Connected
            }
        }
        ws.disconnect("Test done")
    }

    @Test
    fun `SessionViewModel suppresses protocol banner when server closes session with SESSION_ENDED`() = runBlocking {
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        val wsUrl = server.url("/").toString().replace("http://", "ws://")
        val ws = EchoSignWebSocketClient(OkHttpClient(), wsUrl, reconnectDelaysMs = listOf(10L))
        val store = SessionStore()
        val tts = FakeTtsController()
        val vm = SessionViewModel(api, ws, store, tts, clockMs = { 0L })
        val sessionId = "597bd1b7-4048-4f8b-aeed-aa5c3eab5503"

        store.setActiveSession(
            ActiveSessionCredentials(
                accessToken = "mobile_token_323456789012345678901234",
                expiresAt = "2026-12-03T10:30:00Z",
                session = SessionDto(
                    id = sessionId,
                    sector = SectorCode.PUBLIC_SERVICE,
                    status = SessionStatus.ACTIVE,
                    operatorLocale = LocaleCode.RU,
                    mobileLocale = LocaleCode.RU,
                    historyEnabled = false,
                    createdAt = "2026-12-03T10:00:00Z",
                    expiresAt = "2026-12-03T10:30:00Z"
                )
            )
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"ticket":"ticket_323456789012345678901234567890","expiresAt":"2026-12-03T10:30:00Z"}""")
        )
        server.enqueue(
            MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                    webSocket.send(
                        """
                        {
                          "v":1,"type":"session.ready","id":"11111111-1111-1111-1111-111111111111","sessionId":"$sessionId",
                          "payload":{"role":"mobile","heartbeatIntervalMs":20000,"maxMessageBytes":49152,
                          "session":{"id":"$sessionId","sector":"public_service","status":"active","operatorLocale":"ru","mobileLocale":"ru","historyEnabled":false,"createdAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T10:30:00Z","endedAt":null}}
                        }
                        """.trimIndent()
                    )
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (text.contains("session.resume")) {
                        webSocket.send(
                            """{"v":1,"type":"session.resume.result","id":"22222222-2222-2222-2222-222222222222","sessionId":"$sessionId","payload":{"status":"ok"}}"""
                        )
                        webSocket.send(
                            """
                            {
                              "v":1,"type":"session.state","id":"33333333-3333-3333-3333-333333333333","sessionId":"$sessionId",
                              "payload":{"session":{"id":"$sessionId","sector":"public_service","status":"active","operatorLocale":"ru","mobileLocale":"ru","historyEnabled":false,"createdAt":"2026-12-03T10:00:00Z","expiresAt":"2026-12-03T10:30:00Z","endedAt":null}}
                            }
                            """.trimIndent()
                        )
                        webSocket.send(
                            """
                            {
                              "v":1,"type":"error","id":"44444444-4444-4444-4444-444444444444","sessionId":"$sessionId",
                              "payload":{"code":"SESSION_ENDED","message":"The session has ended.","eventId":null,"retryable":false}
                            }
                            """.trimIndent()
                        )
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, reason)
                }
            })
        )

        vm.startSessionIfNeeded()
        withTimeout(5_000) {
            vm.uiState.first {
                it.connectionState is kg.echosign.mobile.data.remote.WsConnectionState.Ended
            }
        }
        assertNull(vm.uiState.value.statusBannerError)
        ws.disconnect("Test done")
    }
}
