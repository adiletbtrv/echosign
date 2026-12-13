package kg.echosign.mobile.data.local

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kg.echosign.mobile.data.remote.NetworkModule
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhraseCardsRepositoryTest {

    private lateinit var db: EchoSignDatabase
    private lateinit var server: MockWebServer
    private lateinit var repository: PhraseCardsRepository

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext(),
            EchoSignDatabase::class.java
        ).allowMainThreadQueries().build()

        server = MockWebServer()
        server.start()
        val api = NetworkModule.createApi(baseUrl = server.url("/").toString())
        repository = PhraseCardsRepository(db.phraseCardDao(), api)
    }

    @After
    fun tearDown() {
        db.close()
        server.shutdown()
    }

    @Test
    fun `ensureSeeded provides bilingual RU and KY cards including Kyrgyz letters`() = runTest {
        repository.ensureSeeded()
        val ruCards = repository.observeCards(LocaleCode.RU).first()
        val kyCards = repository.observeCards(LocaleCode.KY).first()
        assertTrue(ruCards.isNotEmpty())
        assertTrue(kyCards.isNotEmpty())
        assertTrue(kyCards.any { it.text.contains("ң") || it.text.contains("ө") || it.text.contains("ү") })
    }

    @Test
    fun `syncLocaleDeck stores ETag, sends If-None-Match, and handles 304`() = runTest {
        repository.ensureSeeded()
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .addHeader("ETag", "\"v2-ru\"")
                .setBody(
                    """
                    {
                      "version": 2,
                      "locale": "ru",
                      "cards": [
                        { "id": "ps_custom", "sector": "public_service", "text": "Новая фраза" }
                      ]
                    }
                    """.trimIndent()
                )
        )
        server.enqueue(MockResponse().setResponseCode(304))

        val firstSync = repository.syncLocaleDeck(LocaleCode.RU).getOrThrow()
        assertTrue(firstSync)
        val updated = repository.observeCards(LocaleCode.RU).first()
        assertEquals(1, updated.size)
        assertEquals("Новая фраза", updated.first().text)

        val secondSync = repository.syncLocaleDeck(LocaleCode.RU).getOrThrow()
        assertFalse(secondSync)

        val firstReq = server.takeRequest()
        val secondReq = server.takeRequest()
        assertEquals("\"v2-ru\"", secondReq.getHeader("If-None-Match"))
        assertEquals("/v1/phrase-cards?locale=ru", firstReq.path)
    }
}
