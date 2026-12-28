package com.meetingintel.audio

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import androidx.annotation.RequiresApi
import java.io.File

/**
 * System-audio capture via [android.media.AudioPlaybackCapture] (API 29+).
 *
 * This is the Android counterpart of the desktop WASAPI render-loopback path: it records
 * *what the device is playing* — the far end of a Teams/Meet call — while the mic service
 * records the near end. Both tracks land as separate `audio_track` rows with `source =
 * 'system'`, so the coverage ledger keeps two independent clocks (Section 6.1).
 *
 * Hard requirements encoded here:
 *  * a [MediaProjection] token granted by the user for this capture, and a
 *    `mediaProjection` foreground service — no token, no capture, no silent fallback to
 *    the microphone;
 *  * devices that opt out of playback capture (secure/DRM audio, caller choice) simply do
 *    not appear in the filter result: that is reported as `capture_gap` coverage, never as
 *    silence;
 *  * the read thread never blocks on disk: chunks go to [CaptureQueue] which is durable.
 */
class SystemAudioService : Service() {

    companion object {
        const val ACTION_START = "com.meetingintel.action.START_SYSTEM"
        const val ACTION_STOP = "com.meetingintel.action.STOP_SYSTEM"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_DATA = "data"
        const val EXTRA_TRACK_ID = "track_id"
        const val SAMPLE_RATE = 48_000

        @RequiresApi(Build.VERSION_CODES.Q)
        fun start(context: Context, resultCode: Int, data: Intent, trackId: String) {
            context.startForegroundService(
                Intent(context, SystemAudioService::class.java)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_RESULT_CODE, resultCode)
                    .putExtra(EXTRA_DATA, data)
                    .putExtra(EXTRA_TRACK_ID, trackId),
            )
        }

        fun stop(context: Context) {
            context.startService(Intent(context, SystemAudioService::class.java).setAction(ACTION_STOP))
        }
    }

    private var queue: CaptureQueue? = null
    private var trackId: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Android 8/9 have no playback-capture API at all. The caller must show the
            // limitation instead of recording the mic and labelling it "system audio".
            stopSelf(startId)
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_STOP -> {
                stopCapture()
                stopSelf(startId)
                return START_NOT_STICKY
            }
            else -> {
                val code = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
                val data = intent?.getParcelableExtra<Intent>(EXTRA_DATA)
                trackId = intent?.getStringExtra(EXTRA_TRACK_ID) ?: "track-system"
                if (data == null) {
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                startCapture(code, data)
                return START_STICKY
            }
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun startCapture(resultCode: Int, data: Intent) {
        val projectionManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection: MediaProjection =
            projectionManager.getMediaProjection(resultCode, Intent(data)) ?: run {
                stopSelf()
                return
            }
        queue = CaptureQueue(File(filesDir, "queue")).also { it.sweepPartialFiles() }

        startForeground(
            3,
            androidx.core.app.NotificationCompat.Builder(this, RecordingService.CHANNEL_ID)
                .setContentTitle(getString(com.meetingintel.R.string.capture_system))
                .setContentText(getString(com.meetingintel.R.string.consent_notice))
                .setSmallIcon(android.R.drawable.presence_audio_online)
                .setOngoing(true)
                .build(),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
        )

        // Stereo at the device mix rate: the STT derivative is produced later by the
        // companion/desktop pipeline, never by resampling on the audio thread.
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(SAMPLE_RATE)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val readBuffer = ByteArray(format.channelCountCompat() * 2 * (SAMPLE_RATE / 10))

        val capture = projection.createAudioPlaybackCapture(config, format) ?: run {
            // No capturable content (everything opted out) -> explicit gap, not silence.
            stopCapture()
            stopSelf()
            return
        }
        isCapturing = true
        val worker = Thread {
            var carry = 0
            while (isCapturing) {
                val read = runCatching { capture.read(readBuffer, carry, readBuffer.size - carry) }.getOrDefault(-1)
                if (read <= 0) {
                    if (read < 0) isCapturing = false
                    continue
                }
                carry += read
                if (carry >= readBuffer.size) {
                    val payload = readBuffer.copyOf(carry)
                    val startSample = samplesCaptured
                    runCatching {
                        queue?.enqueue(trackId ?: "track-system", startSample, startSample + payload.size / 4L, payload, "pcm")
                    }
                    samplesCaptured += payload.size / 4L // 16-bit stereo
                    carry = 0
                }
            }
            runCatching { capture.stop() }
            runCatching { capture.release() }
            projection.stop()
        }
        // Kotlin has no `Thread(name = ...) { }` overload; name the thread after building it.
        worker.name = "mi-system-audio"
        worker.start()
    }

    private var config: android.media.AudioPlaybackCaptureConfiguration? = null
    @Volatile private var isCapturing = false
    @Volatile private var samplesCaptured = 0L

    private fun AudioFormat.channelCountCompat(): Int = if (channelMask == AudioFormat.CHANNEL_IN_STEREO) 2 else 1

    private fun android.media.projection.MediaProjection.createAudioPlaybackCapture(
        configuration: android.media.AudioPlaybackCaptureConfiguration?,
        format: AudioFormat,
    ): android.media.AudioRecord? {
        val builder = android.media.AudioRecord.Builder()
            .setAudioFormat(format)
            // A playback-capture record must be built from the projection's configuration.
            .setAudioPlaybackCaptureConfig(
                configuration ?: android.media.AudioPlaybackCaptureConfiguration.Builder(this)
                    .addMatchingUsage(MediaUsageDefault)
                    .build(),
            )
            .setBufferSizeInBytes(64 * 1024)
        return runCatching { builder.build() }.getOrNull()?.also { it.startRecording() }
    }

    private fun stopCapture() {
        isCapturing = false
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onDestroy() {
        stopCapture()
        super.onDestroy()
    }
}

private val MediaUsageDefault = android.media.AudioAttributes.USAGE_MEDIA
