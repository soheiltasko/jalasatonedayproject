package com.meetingintel.stt

import android.util.Log
import com.meetingintel.audio.CaptureQueue
import java.io.File

/**
 * Local speech-to-text (AI-Meeting-Master-Plan.md Section 12.3: "local-first default").
 *
 * Model files are large, licensed artifacts, so the client never downloads one silently:
 *  * the manifest pins version, sha256, license and the languages it was measured on;
 *  * an install is refused if the checksum does not match, or if the license is not one we
 *    are willing to fetch automatically — the user must confirm that case explicitly;
 *  * if the native engine was not compiled into this build ([available] is false) every call
 *    returns a typed [SttResult.Unavailable] instead of a silent empty transcript, and the
 *    caller keeps the audio queued for the companion.
 */
data class ModelManifest(
    val id: String,
    val version: String,
    val hash: String,
    val license: String,
    val sizeBytes: Long,
    val languages: List<String>,
    val file: File,
) {
    fun isVerified(): Boolean =
        file.exists() && file.length() == sizeBytes && CaptureQueue.sha256(file.readBytes()) == hash
}

sealed class SttResult {
    data class Segments(val segments: List<TranscriptSegment>) : SttResult()
    data class Unavailable(val reason: String) : SttResult()
    data class Failed(val reason: String) : SttResult()
}

data class TranscriptSegment(
    val startMs: Long,
    val endMs: Long,
    val text: String,
    /** 0.0 means "the engine reports no confidence" — always flagged for review. */
    val confidence: Double,
) {
    fun flags(): List<String> = buildList {
        if (confidence < CONFIDENCE_REVIEW_THRESHOLD) add("low_confidence")
        if (text.isBlank()) add("empty")
        if (endMs < startMs) add("invalid_timing")
    }

    companion object {
        const val CONFIDENCE_REVIEW_THRESHOLD = 0.7
    }
}

object WhisperNative {
    private const val TAG = "MeetingIntelSTT"
    private var loaded = false
    private var handle: Long = 0L

    /** Licenses we will fetch without an extra confirmation step. */
    val AUTO_DOWNLOAD_LICENSES = setOf("apache-2.0", "mit", "bsd-3-clause", "cc0-1.0")

    fun licenseIsAutoDownloadable(license: String): Boolean =
        license.lowercase().trim() in AUTO_DOWNLOAD_LICENSES

    fun available(): Boolean = runCatching { ensureLibrary(); nativeAvailable() }.getOrDefault(false)

    private fun ensureLibrary() {
        if (!loaded) {
            System.loadLibrary("meetingintel_whisper")
            loaded = true
        }
    }

    /** Load a verified model. Returns null when the engine or the file is unusable. */
    fun load(manifest: ModelManifest, threads: Int = 4): Long {
        if (!available()) {
            Log.w(TAG, "native engine not compiled into this build")
            return 0L
        }
        if (!licenseIsAutoDownloadable(manifest.license)) {
            Log.w(TAG, "license ${manifest.license} requires explicit user confirmation")
            return 0L
        }
        if (!manifest.isVerified()) {
            Log.e(TAG, "model checksum mismatch for ${manifest.id}")
            return 0L
        }
        return nativeLoad(manifest.file.absolutePath, threads).also { handle = it }
    }

    /**
     * Transcribe 16 kHz mono s16le PCM. Never returns a partial result labelled as complete:
     * an engine error surfaces as [SttResult.Failed] so the caller keeps the chunk queued.
     */
    fun transcribe(pcm: ShortArray, language: String, context: Long = handle): SttResult {
        if (!available()) return SttResult.Unavailable("this build has no local speech-to-text engine")
        if (context == 0L) return SttResult.Unavailable("no model loaded")
        val raw = runCatching { nativeTranscribe(context, pcm, language) }
            .getOrElse { return SttResult.Failed(it.message ?: "jni failure") }
        if (raw.isBlank()) return SttResult.Failed("empty engine response")
        val segments = raw.lineSequence()
            .filter { it.isNotBlank() }
            .mapNotNull { line ->
                val parts = line.split('\t')
                if (parts.size < 4) return@mapNotNull null
                TranscriptSegment(
                    startMs = parts[0].toLongOrNull() ?: return@mapNotNull null,
                    endMs = parts[1].toLongOrNull() ?: return@mapNotNull null,
                    confidence = parts[2].toDoubleOrNull() ?: 0.0,
                    text = parts.subList(3, parts.size).joinToString("\t"),
                )
            }
            .toList()
        return SttResult.Segments(segments)
    }

    /** Convert s16le PCM bytes into the short array the engine wants. */
    fun shortsFromPcm(pcm: ByteArray): ShortArray {
        val out = ShortArray(pcm.size / 2)
        for (i in out.indices) {
            out[i] = ((pcm[i * 2 + 1].toInt() shl 8) or (pcm[i * 2].toInt() and 0xff)).toShort()
        }
        return out
    }

    fun release() {
        if (handle != 0L) {
            runCatching { nativeRelease(handle) }
            handle = 0L
        }
    }

    private external fun nativeAvailable(): Boolean
    private external fun nativeLoad(modelPath: String, threads: Int): Long
    private external fun nativeTranscribe(handle: Long, pcm: ShortArray, language: String): String
    private external fun nativeRelease(handle: Long)
}
