package kg.echosign.mobile.capture

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LandmarkWindowBuilderTest {

    private fun validHand(x: Double = 0.5): List<List<Double>> =
        List(21) { listOf(x, 0.25, -0.05) }

    @Test
    fun `slot offsets match 30 Hz grid over 500ms`() {
        assertEquals(0L, LandmarkWindowBuilder.slotOffsetMs(0))
        assertEquals(33L, LandmarkWindowBuilder.slotOffsetMs(1))
        assertEquals(66L, LandmarkWindowBuilder.slotOffsetMs(2))
        assertEquals(100L, LandmarkWindowBuilder.slotOffsetMs(3))
        assertEquals(466L, LandmarkWindowBuilder.slotOffsetMs(14))
    }

    @Test
    fun `sanitizes coordinates to 4 decimals and rejects out of range`() {
        val raw = List(21) { listOf(0.123456, -1.99994, 0.0) }
        val sanitized = LandmarkWindowBuilder.sanitizeHand(raw)
        assertNotNull(sanitized)
        assertEquals(0.1235, sanitized!![0][0], 0.00001)
        assertEquals(-1.9999, sanitized[0][1], 0.00001)

        val invalidRange = List(21) { listOf(2.01, 0.0, 0.0) }
        assertNull(LandmarkWindowBuilder.sanitizeHand(invalidRange))

        val invalidCount = List(20) { listOf(0.1, 0.1, 0.1) }
        assertNull(LandmarkWindowBuilder.sanitizeHand(invalidCount))
    }

    @Test
    fun `corrects anatomical handedness when input is mirrored`() {
        assertTrue(LandmarkWindowBuilder.resolveAnatomicalHandedness("Left", isInputMirrored = false))
        assertTrue(!LandmarkWindowBuilder.resolveAnatomicalHandedness("Left", isInputMirrored = true))
        assertTrue(LandmarkWindowBuilder.resolveAnatomicalHandedness("Right", isInputMirrored = true))
    }

    @Test
    fun `builds 15-slot window, keeps latest per slot, and skips empty windows while advancing seq`() {
        val builder = LandmarkWindowBuilder(sessionOriginMs = 1000L)

        // Window 0 (1000..1499): no hands -> skipped, seq 0 consumed
        assertTrue(builder.addFrame(CapturedHandFrame(1100L, null, null)).isEmpty())

        // Trigger flush of Window 0 by sending frame in Window 1 (1500..1999)
        val emitted1 = builder.addFrame(CapturedHandFrame(1505L, validHand(0.1), null))
        assertTrue(emitted1.isEmpty()) // Window 0 was empty, so suppressed

        // Two frames in slot 1 (1533..1565) -> latest (0.9) kept
        builder.addFrame(CapturedHandFrame(1535L, validHand(0.4), null))
        builder.addFrame(CapturedHandFrame(1550L, validHand(0.9), null))

        // Trigger flush of Window 1 by sending frame in Window 2 (2000+)
        val emitted2 = builder.addFrame(CapturedHandFrame(2010L, null, null))
        assertEquals(1, emitted2.size)
        val window = emitted2.first()
        assertEquals(1, window.seq)
        assertEquals(500L, window.captureStartMs)
        assertEquals(500, window.durationMs)
        assertEquals(15, window.frames.size)
        assertEquals(0.1, window.frames[0].left!![0][0], 0.0001)
        assertEquals(0.9, window.frames[1].left!![0][0], 0.0001)
        assertNull(window.frames[2].left)
    }

    @Test
    fun `flushing before a camera pause advances the capture timeline`() {
        val builder = LandmarkWindowBuilder(sessionOriginMs = 1000L)
        builder.addFrame(CapturedHandFrame(1010L, validHand(0.1), null))
        val beforePause = builder.flushCurrentWindow()!!

        builder.addFrame(CapturedHandFrame(1390L, validHand(0.8), null))
        builder.addFrame(CapturedHandFrame(1505L, validHand(0.9), null))
        val afterPause = builder.addFrame(CapturedHandFrame(2000L, null, null)).single()

        assertEquals(beforePause.seq + 1, afterPause.seq)
        assertEquals(beforePause.captureStartMs + 500L, afterPause.captureStartMs)
        assertEquals(validHand(0.9), afterPause.frames[0].left)
        assertTrue(afterPause.frames.drop(1).all { it.left == null && it.right == null })
    }

    @Test
    fun `single pending queue discards expired windows older than 1 second`() {
        var now = 1000L
        val queue = SinglePendingWindowQueue { now }
        val builder = LandmarkWindowBuilder(0L)
        builder.addFrame(CapturedHandFrame(10L, validHand(), null))
        val payload = builder.flushCurrentWindow()!!

        queue.enqueue(payload)
        now = 2500L // 1500ms elapsed > 1000ms limit
        assertNull(queue.pollFresh())
    }

    @Test
    fun `skips large empty gaps in O(1) while advancing seq accurately`() {
        val builder = LandmarkWindowBuilder(sessionOriginMs = 1000L)
        builder.addFrame(CapturedHandFrame(1010L, validHand(0.2), null))

        // 60 seconds later (120 windows of 500ms: window 0 flushed + 119 empty windows skipped -> window 120)
        val emitted = builder.addFrame(CapturedHandFrame(61_020L, validHand(0.7), null))
        assertEquals(1, emitted.size)
        assertEquals(0, emitted.first().seq)

        val flushed = builder.addFrame(CapturedHandFrame(61_510L, null, null))
        assertEquals(1, flushed.size)
        assertEquals(120, flushed.first().seq)
        assertEquals(60_000L, flushed.first().captureStartMs)
    }
}
