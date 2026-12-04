package kg.echosign.mobile.speech

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kg.echosign.mobile.data.remote.dto.LocaleCode
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Locale
import java.util.UUID

interface TtsController {
    val isSpeaking: StateFlow<Boolean>
    val supportedLocales: StateFlow<Map<LocaleCode, Boolean>>

    fun isLocaleSupported(locale: LocaleCode): Boolean
    fun speak(text: String, locale: LocaleCode): Boolean
    fun stop()
    fun shutdown()
}

// Управляет Android TextToSpeech: проверяет доступность RU/KY и выбирает локальный голос без сети.
class AndroidSpeechManager(context: Context) : TtsController {
    private val _isSpeaking = MutableStateFlow(false)
    override val isSpeaking: StateFlow<Boolean> = _isSpeaking.asStateFlow()

    private val _supportedLocales = MutableStateFlow(
        mapOf(LocaleCode.RU to false, LocaleCode.KY to false)
    )
    override val supportedLocales: StateFlow<Map<LocaleCode, Boolean>> = _supportedLocales.asStateFlow()

    @Volatile
    private var isReady = false
    private var tts: TextToSpeech? = null

    init {
        lateinit var createdEngine: TextToSpeech
        createdEngine = TextToSpeech(context.applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
                isReady = true
                refreshSupportedLocales(createdEngine)
            } else {
                isReady = false
            }
        }.apply {
            setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {
                    _isSpeaking.value = true
                }

                override fun onDone(utteranceId: String?) {
                    _isSpeaking.value = false
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    _isSpeaking.value = false
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    _isSpeaking.value = false
                }
            })
        }
        tts = createdEngine
        if (isReady) {
            refreshSupportedLocales(createdEngine)
        }
    }

    override fun isLocaleSupported(locale: LocaleCode): Boolean {
        return _supportedLocales.value[locale] == true
    }

    override fun speak(text: String, locale: LocaleCode): Boolean {
        val engine = tts ?: return false
        if (!isReady || text.isBlank() || !isLocaleSupported(locale)) {
            return false
        }
        val targetLocale = resolveJavaLocale(engine, locale) ?: return false
        if (engine.setLanguage(targetLocale) < TextToSpeech.LANG_AVAILABLE) {
            return false
        }
        selectOfflineVoiceIfAvailable(engine, targetLocale)

        val utteranceId = UUID.randomUUID().toString()
        val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        return result == TextToSpeech.SUCCESS
    }

    override fun stop() {
        tts?.stop()
        _isSpeaking.value = false
    }

    override fun shutdown() {
        tts?.stop()
        tts?.shutdown()
        tts = null
        isReady = false
        _isSpeaking.value = false
    }

    private fun refreshSupportedLocales(engine: TextToSpeech? = tts) {
        val currentEngine = engine ?: return
        _supportedLocales.value = mapOf(
            LocaleCode.RU to (resolveJavaLocale(currentEngine, LocaleCode.RU) != null),
            LocaleCode.KY to (resolveJavaLocale(currentEngine, LocaleCode.KY) != null)
        )
    }

    private fun resolveJavaLocale(engine: TextToSpeech, locale: LocaleCode): Locale? {
        val candidates = when (locale) {
            LocaleCode.RU -> listOf(Locale("ru", "RU"), Locale("ru"))
            LocaleCode.KY -> listOf(Locale("ky", "KG"), Locale("ky"))
        }
        val voices = runCatching { engine.voices }.getOrNull()
        for (candidate in candidates) {
            val availability = engine.isLanguageAvailable(candidate)
            if (availability >= TextToSpeech.LANG_AVAILABLE) {
                if (!voices.isNullOrEmpty()) {
                    val matchingVoices = voices.filter { it.locale.language == candidate.language }
                    if (matchingVoices.isNotEmpty() && matchingVoices.none { !it.isNetworkConnectionRequired }) {
                        continue
                    }
                }
                return candidate
            }
        }
        return null
    }

    private fun selectOfflineVoiceIfAvailable(engine: TextToSpeech, locale: Locale) {
        val offlineVoice = runCatching {
            engine.voices?.firstOrNull { voice ->
                voice.locale.language == locale.language && !voice.isNetworkConnectionRequired
            }
        }.getOrNull()
        if (offlineVoice != null) {
            engine.voice = offlineVoice
        }
    }
}
