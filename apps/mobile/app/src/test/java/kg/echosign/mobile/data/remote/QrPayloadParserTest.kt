package kg.echosign.mobile.data.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QrPayloadParserTest {

    @Test
    fun `parses valid v1 QR payload`() {
        val raw = """{"v":1,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw"}"""
        val result = QrPayloadParser.parse(raw)
        assertEquals(QrParseResult.Valid("lPmxWlQRvpi5iiz0s5DqKw"), result)
    }

    @Test
    fun `rejects empty or null QR`() {
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.EMPTY), QrPayloadParser.parse(null))
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.EMPTY), QrPayloadParser.parse("   "))
    }

    @Test
    fun `rejects arbitrary URL instead of JSON`() {
        val result = QrPayloadParser.parse("https://evil.example/join?code=lPmxWlQRvpi5iiz0s5DqKw")
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.MALFORMED_JSON), result)
    }

    @Test
    fun `rejects unknown extra fields`() {
        val raw = """{"v":1,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw","host":"https://evil.example"}"""
        val result = QrPayloadParser.parse(raw)
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.MALFORMED_JSON), result)
    }

    @Test
    fun `rejects unsupported version`() {
        val raw = """{"v":2,"joinCode":"lPmxWlQRvpi5iiz0s5DqKw"}"""
        val result = QrPayloadParser.parse(raw)
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.UNSUPPORTED_VERSION), result)
    }

    @Test
    fun `rejects invalid joinCode format`() {
        val raw = """{"v":1,"joinCode":"too_short"}"""
        val result = QrPayloadParser.parse(raw)
        assertEquals(QrParseResult.Invalid(QrParseResult.Reason.INVALID_JOIN_CODE), result)
        assertFalse(QrPayloadParser.isValidJoinCode("too_short"))
        assertTrue(QrPayloadParser.isValidJoinCode("lPmxWlQRvpi5iiz0s5DqKw"))
    }
}
