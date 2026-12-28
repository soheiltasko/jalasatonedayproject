package com.meetingintel.stt

import com.meetingintel.audio.CaptureQueue
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WhisperNativeTest {

    @Test
    fun permissiveLicensesGateAutomaticDownloads() {
        assertTrue(WhisperNative.licenseIsAutoDownloadable("Apache-2.0"))
        assertTrue(WhisperNative.licenseIsAutoDownloadable("MIT"))
        assertFalse(WhisperNative.licenseIsAutoDownloadable("CC-BY-NC-4.0"))
        assertFalse(WhisperNative.licenseIsAutoDownloadable(""))
    }

    @Test
    fun lowConfidenceSegmentsAreFlaggedNotEdited() {
        val segment = TranscriptSegment(1_000, 2_000, "جلسه تشکیل شد", 0.0)
        assertTrue(segment.flags().contains("low_confidence"))
        assertEquals("جلسه تشکیل شد", segment.text)

        val confident = TranscriptSegment(1_000, 2_000, "متن", 0.95)
        assertTrue(confident.flags().isEmpty())

        val broken = TranscriptSegment(5_000, 4_000, "متن", 0.9)
        assertTrue(broken.flags().contains("invalid_timing"))

        val blank = TranscriptSegment(0, 1_000, "   ", 0.9)
        assertTrue(blank.flags().contains("empty"))
    }

    @Test
    fun pcmBytesBecomeEngineSamples() {
        val pcm = byteArrayOf(0, 0, 0x00, 0x40, 0xFF.toByte(), 0x7F)
        val shorts = WhisperNative.shortsFromPcm(pcm)
        assertEquals(3, shorts.size)
        assertEquals(0, shorts[0].toInt())
        assertEquals(16384, shorts[1].toInt())
        assertEquals(Short.MAX_VALUE.toInt(), shorts[2].toInt())
    }

    @Test
    fun missingEngineNeverLooksLikeASuccess() {
        // On a JVM unit test the .so is absent: the API must report unavailability.
        val result = WhisperNative.transcribe(ShortArray(16), "fa", context = 0L)
        assertTrue("expected Unavailable, got $result", result is SttResult.Unavailable)
    }

    @Test
    fun manifestVerificationNeedsHashSizeAndFile() {
        val bytes = byteArrayOf(1, 2, 3)
        val file = File.createTempFile("model", ".bin").apply { writeBytes(bytes) }
        val manifest = ModelManifest(
            id = "ggml-small",
            version = "v3",
            hash = CaptureQueue.sha256(bytes),
            license = "MIT",
            sizeBytes = bytes.size.toLong(),
            languages = listOf("fa", "en"),
            file = file,
        )
        assertTrue(manifest.isVerified())
        assertFalse(manifest.copy(hash = "0".repeat(64)).isVerified())
        assertFalse(manifest.copy(sizeBytes = 99).isVerified())
        assertFalse(manifest.copy(file = File("/nope/missing.bin")).isVerified())
        file.delete()
    }
}
