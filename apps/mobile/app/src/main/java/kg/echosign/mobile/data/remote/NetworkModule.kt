package kg.echosign.mobile.data.remote

import kg.echosign.mobile.BuildConfig
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.util.concurrent.TimeUnit

// Фабрика OkHttp и Retrofit без логирования токенов, QR-кодов, координат и диалогов в Logcat.
object NetworkModule {
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    val apiJson: Json = Json {
        ignoreUnknownKeys = false
        encodeDefaults = true
        isLenient = false
    }

    fun createOkHttpClient(
        pingIntervalMs: Long = 20_000L
    ): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(pingIntervalMs, TimeUnit.MILLISECONDS)
        .build()

    fun createRetrofit(
        baseUrl: String = BuildConfig.API_BASE_URL,
        okHttpClient: OkHttpClient = createOkHttpClient()
    ): Retrofit {
        val normalizedBaseUrl = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
        return Retrofit.Builder()
            .baseUrl(normalizedBaseUrl)
            .client(okHttpClient)
            .addConverterFactory(apiJson.asConverterFactory(jsonMediaType))
            .build()
    }

    fun createApi(
        baseUrl: String = BuildConfig.API_BASE_URL,
        okHttpClient: OkHttpClient = createOkHttpClient()
    ): EchoSignApi = createRetrofit(baseUrl, okHttpClient).create(EchoSignApi::class.java)

    fun toWebSocketBaseUrl(httpBaseUrl: String): String {
        val trimmed = httpBaseUrl.trimEnd('/')
        return when {
            trimmed.startsWith("https://", ignoreCase = true) ->
                "wss://" + trimmed.removePrefix("https://")
            trimmed.startsWith("http://", ignoreCase = true) ->
                "ws://" + trimmed.removePrefix("http://")
            trimmed.startsWith("wss://", ignoreCase = true) ||
                trimmed.startsWith("ws://", ignoreCase = true) -> trimmed
            else -> "wss://$trimmed"
        }
    }
}
