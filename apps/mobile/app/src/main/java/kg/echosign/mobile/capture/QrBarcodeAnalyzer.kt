package kg.echosign.mobile.capture

import androidx.annotation.OptIn
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.io.Closeable
import java.util.concurrent.atomic.AtomicBoolean

// Анализатор CameraX на базе Google ML Kit Barcode Scanning (только QR-коды).
class QrBarcodeAnalyzer(
    private val onQrDetected: (String) -> Unit,
    private val onScanError: (Throwable) -> Unit = {}
) : ImageAnalysis.Analyzer, Closeable {

    private val options = BarcodeScannerOptions.Builder()
        .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
        .build()

    private val scanner: BarcodeScanner = BarcodeScanning.getClient(options)
    private val closed = AtomicBoolean(false)

    @OptIn(ExperimentalGetImage::class)
    override fun analyze(imageProxy: ImageProxy) {
        if (closed.get()) {
            imageProxy.close()
            return
        }
        val mediaImage = imageProxy.image
        if (mediaImage == null) {
            imageProxy.close()
            return
        }

        val inputImage = InputImage.fromMediaImage(
            mediaImage,
            imageProxy.imageInfo.rotationDegrees
        )

        scanner.process(inputImage)
            .addOnSuccessListener { barcodes ->
                if (!closed.get()) {
                    barcodes.firstNotNullOfOrNull { it.rawValue }?.let(onQrDetected)
                }
            }
            .addOnFailureListener { error ->
                if (!closed.get()) {
                    onScanError(error)
                }
            }
            .addOnCompleteListener {
                imageProxy.close()
            }
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            scanner.close()
        }
    }
}
