package kg.echosign.mobile.data.local

import androidx.room.Entity

@Entity(
    tableName = "phrase_cards",
    primaryKeys = ["id", "locale"]
)
data class PhraseCardEntity(
    val id: String,
    val locale: String,
    val sector: String,
    val text: String,
    val catalogVersion: Int
)

@Entity(tableName = "deck_metadata")
data class DeckMetadataEntity(
    @androidx.room.PrimaryKey
    val key: String,
    val etag: String?,
    val version: Int,
    val updatedAtMs: Long
)
