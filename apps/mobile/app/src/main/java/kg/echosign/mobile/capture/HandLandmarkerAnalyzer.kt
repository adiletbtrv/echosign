package kg.echosign.mobile.capture

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.SystemClock
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarker
import com.google.mediapipe.tasks.vision.handlandmarker.HandLandmarkerResult
import java.io.Closeable
import java.util.concurrent.atomic.AtomicBoolean

// Анализатор CameraX на базе MediaPipe Hand Landmarker в режиме LIVE_STREAM (до 2 рук, 21 точка).
class HandLandmarkerAnalyzer(
    private val context: Context,
    private val modelAssetPath: String = "hand_landmarker.task",
    private val onHandsDetected: (CapturedHandFrame) -> Unit,
    private val onUnavailable: (String) -> Unit = {}
) : ImageAnalysis.Analyzer, Closeable {

    private val closed = AtomicBoolean(false)
    private val detectorLock = Any()
    private var handLandmarker: HandLandmarker? = null
    private var lastTimestampMs: Long = 0L

    init {
        initializeDetector()
    }

    private fun initializeDetector() {
        try {
            val hasAsset = context.assets.list("")?.contains(modelAssetPath) == true
            if (!hasAsset) {
                onUnavailable("Hand landmarker model asset not bundled")
                return
            }
            val baseOptions = BaseOptions.builder()
                .setModelAssetPath(modelAssetPath)
                .build()

            val options = HandLandmarker.HandLandmarkerOptions.builder()
                .setBaseOptions(baseOptions)
                .setRunningMode(RunningMode.LIVE_STREAM)
                .setNumHands(2)
                .setMinHandDetectionConfidence(0.5f)
                .setMinHandPresenceConfidence(0.5f)
                .setMinTrackingConfidence(0.5f)
                .setResultListener { result, _ ->
                    handleResult(result)
                }
                .setErrorListener { error ->
                    onUnavailable(error.message ?: "HandLandmarker error")
                }
                .build()

            handLandmarker = HandLandmarker.createFromOptions(context, options)
        } catch (e: Exception) {
            onUnavailable(e.message ?: "HandLandmarker initialization failed")
        }
    }

    override fun analyze(imageProxy: ImageProxy) {
        if (synchronized(detectorLock) { closed.get() || handLandmarker == null }) {
            imageProxy.close()
            return
        }

        try {
            val bitmap = imageProxy.toBitmap()
            val rotated = rotateBitmapIfNeeded(bitmap, imageProxy.imageInfo.rotationDegrees)
            if (rotated !== bitmap) {
                bitmap.recycle()
            }
            val mpImage = BitmapImageBuilder(rotated).build()
            synchronized(detectorLock) {
                val detector = handLandmarker
                if (closed.get() || detector == null) {
                    return
                }
                val nowMs = maxOf(SystemClock.uptimeMillis(), lastTimestampMs + 1L)
                lastTimestampMs = nowMs
                detector.detectAsync(mpImage, nowMs)
            }
        } catch (e: Exception) {
            onUnavailable(e.message ?: "Frame analysis error")
        } finally {
            imageProxy.close()
        }
    }

    private fun handleResult(result: HandLandmarkerResult) {
        if (closed.get()) return
        var leftHand: List<List<Double>>? = null
        var rightHand: List<List<Double>>? = null

        val hands = result.landmarks()
        val handednesses = result.handednesses()

        for (i in hands.indices) {
            val landmarks = hands[i].map { lm ->
                listOf(lm.x().toDouble(), lm.y().toDouble(), lm.z().toDouble())
            }
            val label = handednesses.getOrNull(i)?.firstOrNull()?.categoryName() ?: continue
            val isAnatomicalLeft = LandmarkWindowBuilder.resolveAnatomicalHandedness(
                detectorLabel = label,
                isInputMirrored = false
            )
            if (isAnatomicalLeft) {
                leftHand = LandmarkWindowBuilder.sanitizeHand(landmarks)
            } else {
                rightHand = LandmarkWindowBuilder.sanitizeHand(landmarks)
            }
        }

        onHandsDetected(
            CapturedHandFrame(
                timestampMs = result.timestampMs(),
                left = leftHand,
                right = rightHand
            )
        )
    }

    private fun rotateBitmapIfNeeded(bitmap: Bitmap, rotationDegrees: Int): Bitmap {
        if (rotationDegrees == 0) return bitmap
        val matrix = Matrix().apply { postRotate(rotationDegrees.toFloat()) }
        return Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            synchronized(detectorLock) {
                runCatching { handLandmarker?.close() }
                handLandmarker = null
            }
        }
    }
}
