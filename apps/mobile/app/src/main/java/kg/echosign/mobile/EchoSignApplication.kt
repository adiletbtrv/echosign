package kg.echosign.mobile

import android.app.Application
import kg.echosign.mobile.data.SessionStore
import kg.echosign.mobile.data.local.EchoSignDatabase
import kg.echosign.mobile.data.local.PhraseCardsRepository
import kg.echosign.mobile.data.remote.EchoSignApi
import kg.echosign.mobile.data.remote.EchoSignWebSocketClient
import kg.echosign.mobile.data.remote.NetworkModule
import kg.echosign.mobile.speech.AndroidSpeechManager
import kg.echosign.mobile.speech.TtsController

class AppContainer(application: Application) {
    val sessionStore = SessionStore(application)
    private val okHttpClient = NetworkModule.createOkHttpClient()
    val api: EchoSignApi = NetworkModule.createApi(okHttpClient = okHttpClient)
    val webSocketClient: EchoSignWebSocketClient = EchoSignWebSocketClient(
        okHttpClient = okHttpClient,
        wsBaseUrl = NetworkModule.toWebSocketBaseUrl(BuildConfig.API_BASE_URL)
    )
    private val database: EchoSignDatabase = EchoSignDatabase.getInstance(application)
    val phraseCardsRepository: PhraseCardsRepository = PhraseCardsRepository(
        dao = database.phraseCardDao(),
        api = api
    )
    val speechManager: TtsController = AndroidSpeechManager(application)
}

class EchoSignApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }

    override fun onTerminate() {
        super.onTerminate()
        container.speechManager.shutdown()
    }
}
