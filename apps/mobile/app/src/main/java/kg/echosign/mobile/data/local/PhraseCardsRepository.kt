package kg.echosign.mobile.data.local

import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kg.echosign.mobile.data.remote.dto.SectorCode
import kotlinx.coroutines.flow.Flow

// Репозиторий офлайн-карточек: хранит стартовый набор RU/KY в Room и обновляет колоду по ETag.
class PhraseCardsRepository(
    private val dao: PhraseCardDao,
    private val api: EchoSignApi,
    private val clockMs: () -> Long = { System.currentTimeMillis() }
) {
    suspend fun ensureSeeded() {
        if (dao.getCardCount() == 0) {
            dao.insertCards(SeedPhraseCards.starterDeck)
        }
    }

    fun observeCards(locale: LocaleCode, sector: SectorCode? = null): Flow<List<PhraseCardEntity>> {
        return if (sector == null) {
            dao.observeCards(locale.wireValue)
        } else {
            dao.observeCardsBySector(locale.wireValue, sector.wireValue)
        }
    }

    suspend fun syncLocaleDeck(locale: LocaleCode): Result<Boolean> {
        return try {
            val currentEtag = dao.getMetadata(locale.wireValue)?.etag
            val response = api.listPhraseCards(
                locale = locale.wireValue,
                ifNoneMatch = currentEtag
            )
            when {
                response.code() == 304 -> Result.success(false)
                response.isSuccessful -> {
                    val deck = response.body()
                        ?: return Result.failure(IllegalStateException("Empty phrase deck body"))
                    val newEtag = response.headers()["ETag"]
                    val entities = deck.cards.map { card ->
                        PhraseCardEntity(
                            id = card.id,
                            locale = deck.locale.wireValue,
                            sector = card.sector.wireValue,
                            text = card.text,
                            catalogVersion = deck.version
                        )
                    }
                    dao.replaceLocaleDeck(
                        locale = deck.locale.wireValue,
                        version = deck.version,
                        etag = newEtag,
                        cards = entities,
                        updatedAtMs = clockMs()
                    )
                    Result.success(true)
                }
                else -> Result.failure(IllegalStateException("HTTP ${response.code()}"))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
