package kg.echosign.mobile.data.local

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface PhraseCardDao {
    @Query("SELECT * FROM phrase_cards WHERE locale = :locale ORDER BY sector, id")
    fun observeCards(locale: String): Flow<List<PhraseCardEntity>>

    @Query("SELECT * FROM phrase_cards WHERE locale = :locale AND sector = :sector ORDER BY id")
    fun observeCardsBySector(locale: String, sector: String): Flow<List<PhraseCardEntity>>

    @Query("SELECT COUNT(*) FROM phrase_cards")
    suspend fun getCardCount(): Int

    @Query("SELECT * FROM deck_metadata WHERE `key` = :key LIMIT 1")
    suspend fun getMetadata(key: String): DeckMetadataEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertCards(cards: List<PhraseCardEntity>)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertMetadata(metadata: DeckMetadataEntity)

    @Query("DELETE FROM phrase_cards WHERE locale = :locale")
    suspend fun deleteByLocale(locale: String)

    @Transaction
    suspend fun replaceLocaleDeck(
        locale: String,
        version: Int,
        etag: String?,
        cards: List<PhraseCardEntity>,
        updatedAtMs: Long
    ) {
        deleteByLocale(locale)
        insertCards(cards)
        upsertMetadata(
            DeckMetadataEntity(
                key = locale,
                etag = etag,
                version = version,
                updatedAtMs = updatedAtMs
            )
        )
    }
}
