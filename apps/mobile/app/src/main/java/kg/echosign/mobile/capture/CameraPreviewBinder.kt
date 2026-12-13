package kg.echosign.mobile.capture

import android.content.Context
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicBoolean

class CameraBindingHandle internal constructor(
    private val mainExecutor: Executor
) {
    private val disposed = AtomicBoolean(false)
    private var cameraProvider: ProcessCameraProvider? = null
    private var boundUseCases: Array<UseCase> = emptyArray()

    internal fun bindWhenReady(
        provider: ProcessCameraProvider,
        lifecycleOwner: LifecycleOwner,
        cameraSelector: CameraSelector,
        preview: Preview,
        imageAnalysis: ImageAnalysis,
        onError: (Throwable) -> Unit
    ) {
        if (disposed.get()) return
        cameraProvider = provider
        boundUseCases = arrayOf(preview, imageAnalysis)
        try {
            provider.unbindAll()
            provider.bindToLifecycle(
                lifecycleOwner,
                cameraSelector,
                preview,
                imageAnalysis
            )
        } catch (e: Exception) {
            onError(e)
        }
    }

    fun dispose() {
        if (disposed.compareAndSet(false, true)) {
            val provider = cameraProvider
            val useCases = boundUseCases
            if (provider != null && useCases.isNotEmpty()) {
                mainExecutor.execute {
                    runCatching { provider.unbind(*useCases) }
                }
            }
        }
    }
}

object CameraPreviewBinder {
    fun bind(
        context: Context,
        lifecycleOwner: LifecycleOwner,
        previewView: PreviewView,
        cameraSelector: CameraSelector,
        analyzerExecutor: ExecutorService,
        analyzer: ImageAnalysis.Analyzer,
        onError: (Throwable) -> Unit = {}
    ): CameraBindingHandle {
        val mainExecutor = ContextCompat.getMainExecutor(context)
        val handle = CameraBindingHandle(mainExecutor)
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            try {
                val cameraProvider = future.get()
                val preview = Preview.Builder().build().also {
                    it.surfaceProvider = previewView.surfaceProvider
                }
                val imageAnalysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                    .also {
                        it.setAnalyzer(analyzerExecutor, analyzer)
                    }
                handle.bindWhenReady(
                    provider = cameraProvider,
                    lifecycleOwner = lifecycleOwner,
                    cameraSelector = cameraSelector,
                    preview = preview,
                    imageAnalysis = imageAnalysis,
                    onError = onError
                )
            } catch (e: Exception) {
                onError(e)
            }
        }, mainExecutor)
        return handle
    }
}
