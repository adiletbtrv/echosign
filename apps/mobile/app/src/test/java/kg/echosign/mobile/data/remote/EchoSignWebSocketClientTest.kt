package kg.echosign.mobile.data.remote

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class EchoSignWebSocketClientTest {

    private lateinit var server: MockWebServer
    private lateinit var client: EchoSignWebSocketClient
    private val receivedByServer = CopyOnWriteArrayList<String>()
    private val sessionId = "597bd1b7-4048-4f8b-aeed-aa5c3eab5500"

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val okHttp = OkHttpClient()
        val wsUrl = server.url("/").toString().replace("http://", "ws://")
        client = EchoSignWebSocketClient(
            okHttpClient = okHttp,
            wsBaseUrl = wsUrl,
            reconnectDelaysMs = listOf(50L, 100L)
        )
    }

    @After
    fun tearDown() {
        client.disconnect("Test finished")
        runCatching { server.shutdown() }
    }

    @Test
    fun `ignores a canceled ticket result after replacing the same session`() = runBlocking {
        client = EchoSignWebSocketClient(
            okHttpClient = OkHttpClient(),
            wsBaseUrl = server.url("/").toString().replace("http://", "ws://"),
            scope = this
        )
        val oldTicketRequested = CompletableDeferred<Unit>()
        client.connect(sessionId) {
            oldTicketRequested.complete(Unit)
            try {
                awaitCancellation()
            } catch (e: CancellationException) {
                Result.failure(HttpStatusException(401, "Stale ticket request"))
            }
        }
        try {
            withTimeout(2_000) {
                oldTicketRequested.await()
                val newTicketRequested = CompletableDeferred<Unit>()
                client.connect(sessionId) {
                    newTicketRequested.complete(Unit)
                    awaitCancellation()
                }
                newTicketRequested.await()
                yield()
                assertEquals(WsConnectionState.Disconnected, client.connectionState.value)
            }
        } finally {
            client.disconnect("Test finished")
        }
    }

    @Test
    fun `completes resume handshake and deduplicates replayable events`() = runBlocking {
        val ackLatch = CountDownLatch(2)
        server.enqueue(
            MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    webSocket.send(
                        """
                        {
                          "v": 1,
                          "type": "session.ready",
                          "id": "11111111-1111-1111-1111-111111111111",
                          "sessionId": "$sessionId",
                          "payload": {
                            "role": "mobile",
                            "heartbeatIntervalMs": 20000,
                            "maxMessageBytes": 49152,
                            "session": {
                              "id": "$sessionId",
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
                        }
                        """.trimIndent()
                    )
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    receivedByServer.add(text)
                    if (text.contains("session.resume")) {
                        webSocket.send(
                            """
                            {
                              "v": 1,
                              "type": "session.resume.result",
                              "id": "22222222-2222-2222-2222-222222222222",
                              "sessionId": "$sessionId",
                              "payload": { "status": "ok" }
                            }
                            """.trimIndent()
                        )
                        webSocket.send(
                            """
                            {
                              "v": 1,
                              "type": "session.state",
                              "id": "33333333-3333-3333-3333-333333333333",
                              "sessionId": "$sessionId",
                              "payload": {
                                "session": {
                                  "id": "$sessionId",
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
                            }
                            """.trimIndent()
                        )
                        val opMsg = """
                            {
                              "v": 1,
                              "type": "operator.message",
                              "id": "44444444-4444-4444-4444-444444444444",
                              "sessionId": "$sessionId",
                              "payload": {
                                "messageId": "55555555-5555-5555-5555-555555555555",
                                "source": "typed",
                                "phase": "final",
                                "phraseId": null,
                                "locale": "ru",
                                "text": "Паспорт готов",
                                "sourceLocale": "ru",
                                "sourceText": "Паспорт готов",
                                "languageFallback": false
                              }
                            }
                        """.trimIndent()
                        webSocket.send(opMsg)
                        webSocket.send(opMsg)
                    } else if (text.contains("event.ack")) {
                        ackLatch.countDown()
                    }
                }
            })
        )

        client.connect(sessionId = sessionId, initialTicket = "t1") { Result.success("t2") }
        assertTrue(ackLatch.await(5, TimeUnit.SECONDS))
        withTimeout(2_000) {
            client.connectionState.first { it is WsConnectionState.Connected }
        }

        assertTrue(client.connectionState.value is WsConnectionState.Connected)
        val acks = receivedByServer.filter { it.contains("event.ack") }
        assertEquals(2, acks.size)
        assertTrue(acks[0].contains("accepted"))
        assertTrue(acks[1].contains("duplicate"))
    }
}
