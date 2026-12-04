package kg.echosign.mobile.ui.components

import android.view.ViewGroup
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import kg.echosign.mobile.capture.CameraPreviewBinder
import kg.echosign.mobile.capture.CapturedHandFrame
import kg.echosign.mobile.capture.HandLandmarkerAnalyzer
import java.io.Closeable
import java.util.concurrent.Executors

@Composable
fun <A> CameraAnalyzerPreview(
    cameraSelector: CameraSelector,
    createAnalyzer: () -> A,
    modifier: Modifier = Modifier,
    onBindError: (Throwable) -> Unit = {},
    overlay: @Composable BoxScope.() -> Unit = {}
) where A : ImageAnalysis.Analyzer, A : Closeable {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnBindError by rememberUpdatedState(onBindError)

    val previewView = remember {
        PreviewView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
    }

    DisposableEffect(lifecycleOwner, cameraSelector) {
        val executor = Executors.newSingleThreadExecutor()
        val analyzer = createAnalyzer()
        val bindingHandle = CameraPreviewBinder.bind(
            context = context,
            lifecycleOwner = lifecycleOwner,
            previewView = previewView,
            cameraSelector = cameraSelector,
            analyzerExecutor = executor,
            analyzer = analyzer,
            onError = { error -> currentOnBindError(error) }
        )
        onDispose {
            bindingHandle.dispose()
            analyzer.close()
            executor.shutdown()
        }
    }

    Box(modifier = modifier) {
        AndroidView(
            factory = { previewView },
            modifier = Modifier.fillMaxSize()
        )
        overlay()
    }
}

@Composable
fun HandLandmarkerPreview(
    onHandsDetected: (CapturedHandFrame) -> Unit,
    modifier: Modifier = Modifier,
    onUnavailable: (String) -> Unit = {}
) {
    val context = LocalContext.current
    val currentOnHandsDetected by rememberUpdatedState(onHandsDetected)
    val currentOnUnavailable by rememberUpdatedState(onUnavailable)

    CameraAnalyzerPreview(
        cameraSelector = CameraSelector.DEFAULT_FRONT_CAMERA,
        createAnalyzer = {
            HandLandmarkerAnalyzer(
                context = context,
                isFrontCamera = true,
                onHandsDetected = { frame -> currentOnHandsDetected(frame) },
                onUnavailable = { reason -> currentOnUnavailable(reason) }
            )
        },
        onBindError = { error ->
            currentOnUnavailable(error.message ?: "Camera unavailable")
        },
        modifier = modifier
    )
}
