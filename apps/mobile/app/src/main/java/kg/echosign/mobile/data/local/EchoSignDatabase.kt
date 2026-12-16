package kg.echosign.mobile.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [PhraseCardEntity::class, DeckMetadataEntity::class],
    version = 1,
    exportSchema = true
)
abstract class EchoSignDatabase : RoomDatabase() {
    abstract fun phraseCardDao(): PhraseCardDao

    companion object {
        @Volatile
        private var instance: EchoSignDatabase? = null

        fun getInstance(context: Context): EchoSignDatabase {
            return instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    EchoSignDatabase::class.java,
                    "echosign_offline.db"
                ).build().also { instance = it }
            }
        }
    }
}
