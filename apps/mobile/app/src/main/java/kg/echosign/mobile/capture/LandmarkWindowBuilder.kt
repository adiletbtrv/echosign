package kg.echosign.mobile.capture

import kg.echosign.mobile.data.remote.dto.LandmarkFrameDto
import kg.echosign.mobile.data.remote.dto.LandmarksWindowPayload
import kotlin.math.floor
import kotlin.math.roundToLong

data class CapturedHandFrame(
    val timestampMs: Long,
    val left: List<List<Double>>?,
    val right: List<List<Double>>?
) {
    val hasAnyHand: Boolean
        get() = left != null || right != null
}

// Собирает окна точек рук длительностью 500 мс (15 слотов на сетке 30 Гц) по протоколу ws-protocol.md.
class LandmarkWindowBuilder(
    private val sessionOriginMs: Long
) {
    companion object {
        const val WINDOW_DURATION_MS = 500L
        const val SLOTS_PER_WINDOW = 15
        const val LANDMARKS_PER_HAND = 21
        const val COORDS_PER_LANDMARK = 3
        const val MAX_QUEUE_AGE_MS = 1_000L

        fun slotOffsetMs(index: Int): Long {
            require(index in 0 until SLOTS_PER_WINDOW)
            return floor(index * 1000.0 / 30.0).toLong()
        }

        fun slotIndexForOffset(offsetMs: Long): Int? {
            if (offsetMs < 0L || offsetMs >= WINDOW_DURATION_MS) return null
            for (i in (SLOTS_PER_WINDOW - 1) downTo 0) {
                if (offsetMs >= slotOffsetMs(i)) {
                    return i
                }
            }
            return 0
        }

        fun sanitizeHand(rawLandmarks: List<List<Double>>?): List<List<Double>>? {
            if (rawLandmarks == null || rawLandmarks.size != LANDMARKS_PER_HAND) return null
            val sanitized = ArrayList<List<Double>>(LANDMARKS_PER_HAND)
            for (point in rawLandmarks) {
                if (point.size != COORDS_PER_LANDMARK) return null
                val coords = ArrayList<Double>(COORDS_PER_LANDMARK)
                for (value in point) {
                    if (!value.isFinite() || value < -2.0 || value > 2.0) return null
                    coords.add((value * 10_000.0).roundToLong() / 10_000.0)
                }
                sanitized.add(coords)
            }
            return sanitized
        }

        // Если детектор работал по зеркальному кадру фронтальной камеры, меняем Left/Right для сохранения анатомии.
        fun resolveAnatomicalHandedness(
            detectorLabel: String,
            isInputMirrored: Boolean
        ): Boolean {
            val isLeftLabel = detectorLabel.equals("Left", ignoreCase = true)
            return if (isInputMirrored) !isLeftLabel else isLeftLabel
        }
    }

    private var nextSeq: Int = 0
    private var currentWindowStartMs: Long = sessionOriginMs
    private val slots = Array<LandmarkFrameDto>(SLOTS_PER_WINDOW) {
        LandmarkFrameDto(left = null, right = null)
    }

    @Synchronized
    fun addFrame(frame: CapturedHandFrame): List<LandmarksWindowPayload> {
        val emitted = mutableListOf<LandmarksWindowPayload>()
        if (frame.timestampMs < currentWindowStartMs) {
            return emitted
        }

        if (frame.timestampMs >= currentWindowStartMs + WINDOW_DURATION_MS) {
            flushCurrentWindow()?.let { emitted.add(it) }
            currentWindowStartMs += WINDOW_DURATION_MS

            val emptyWindowsToSkip = (frame.timestampMs - currentWindowStartMs) / WINDOW_DURATION_MS
            if (emptyWindowsToSkip > 0L) {
                advanceSeq(emptyWindowsToSkip)
                currentWindowStartMs += emptyWindowsToSkip * WINDOW_DURATION_MS
            }
        }

        val offset = frame.timestampMs - currentWindowStartMs
        val slotIndex = slotIndexForOffset(offset)
        if (slotIndex != null) {
            slots[slotIndex] = LandmarkFrameDto(
                left = sanitizeHand(frame.left),
                right = sanitizeHand(frame.right)
            )
        }
        return emitted
    }

    @Synchronized
    fun flushCurrentWindow(): LandmarksWindowPayload? {
        val framesCopy = slots.toList()
        val hasHands = framesCopy.any { it.left != null || it.right != null }
        val seq = nextSeq
        val startOffset = (currentWindowStartMs - sessionOriginMs).coerceAtLeast(0L)
        advanceSeq(1L)
        resetSlots()

        if (!hasHands) {
            return null
        }

        return LandmarksWindowPayload(
            seq = seq,
            captureStartMs = startOffset,
            durationMs = WINDOW_DURATION_MS.toInt(),
            captureFormat = "mediapipe_hands_v1",
            frames = framesCopy
        )
    }

    private fun advanceSeq(steps: Long) {
        val mod = Int.MAX_VALUE.toLong() + 1L
        nextSeq = ((nextSeq.toLong() + steps) % mod).toInt()
    }

    private fun resetSlots() {
        for (i in 0 until SLOTS_PER_WINDOW) {
            slots[i] = LandmarkFrameDto(left = null, right = null)
        }
    }
}

class SinglePendingWindowQueue(
    private val clockMs: () -> Long
) {
    private var pending: Pair<Long, LandmarksWindowPayload>? = null

    @Synchronized
    fun enqueue(payload: LandmarksWindowPayload) {
        pending = clockMs() to payload
    }

    @Synchronized
    fun pollFresh(): LandmarksWindowPayload? {
        val item = pending ?: return null
        pending = null
        val ageMs = clockMs() - item.first
        return if (ageMs <= LandmarkWindowBuilder.MAX_QUEUE_AGE_MS) item.second else null
    }

    @Synchronized
    fun clear() {
        pending = null
    }
}
