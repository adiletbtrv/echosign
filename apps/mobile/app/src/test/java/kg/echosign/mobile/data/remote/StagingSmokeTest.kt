package kg.echosign.mobile.data.remote

import kg.echosign.mobile.BuildConfig
import kg.echosign.mobile.data.remote.dto.JoinSessionRequest
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

// Opt in with a fresh, disposable QR for the staging build. Never print its contents.
class StagingSmokeTest {
    @Test
    fun stagingSession() {
        val code = System.getenv("ECHOSIGN_SMOKE_JOIN_CODE")
        assumeTrue(!code.isNullOrBlank())
        val base = BuildConfig.API_BASE_URL
        check(base.startsWith("https://"))
        val http = NetworkModule.createOkHttpClient()
        val api = NetworkModule.createApi(base, http)
        val stream = EchoSignWebSocketClient(
            okHttpClient = http,
            wsBaseUrl = NetworkModule.toWebSocketBaseUrl(base)
        )
        runBlocking {
            val request = JoinSessionRequest(requireNotNull(code), LocaleCode.KY)
            val joined = api.joinSession(request)
            assertEquals(200, joined.code())
            val visitor = requireNotNull(joined.body())
            val session = visitor.session.id
            val auth = "Bearer ${visitor.accessToken}"
            try {
                assertEquals(410, api.joinSession(request).code())
                val issued = api.issueStreamTicket(session, auth)
                assertEquals(200, issued.code())
                stream.connect(session, requireNotNull(issued.body()).ticket) {
                    Result.failure(IllegalStateException("Unexpected reconnect"))
                }
                withTimeout(15_000) {
                    stream.connectionState.first { it is WsConnectionState.Connected }
                }
                for (locale in LocaleCode.entries) {
                    val deck = api.listPhraseCards(locale.wireValue)
                    assertEquals(200, deck.code())
                    val body = requireNotNull(deck.body())
                    assertEquals(locale, body.locale)
                    assertTrue(body.cards.isNotEmpty())
                    val tag = requireNotNull(deck.headers()["ETag"])
                    assertEquals(304, api.listPhraseCards(locale.wireValue, ifNoneMatch = tag).code())
                }
            } finally {
                stream.disconnect("Smoke test completed")
                assertEquals(200, api.closeSession(session, auth).code())
            }
        }
    }
}
