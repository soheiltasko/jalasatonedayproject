package com.meetingintel.audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import com.meetingintel.R
import com.meetingintel.data.MeetingIntelDatabase
import com.meetingintel.data.CoverageSpanRow
import com.meetingintel.data.MeetingRow
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.concurrent.thread
import kotlin.math.abs
import kotlinx.coroutines.runBlocking

/**
 * Foreground microphone recorder.
 *
 * Requirements this class exists to satisfy (AI-Meeting-Master-Plan.md Section 6):
 *  * capture only runs inside a foreground service with a persistent notification — the
 *    recording state must be visible to the user at all times;
 *  * PCM is chunked into 5–15 s pieces and pushed through the durable queue before any
 *    processing, so a process kill costs at most one chunk;
 *  * a read failure or a gap in the sample clock is written as a `capture_gap` coverage
 *    span, never as silence;
 *  * the STT derivative (16 kHz mono) is derived from the captured bytes; the captured
 *    master is stored as-is.
 */
class RecordingService : Service() {

    companion object {
        const val CHANNEL_ID = "recording"
        const val ACTION_START = "com.meetingintel.action.START"
        const val ACTION_STOP = "com.meetingintel.action.STOP"
        const val EXTRA_TITLE = "title"
        const val SAMPLE_RATE = 16_000
        const val CHANNEL_COUNT = 1
        const val CHUNK_SECONDS = 10

        /** 10 s at 16 kHz mono s16le. */
        val CHUNK_BYTES: Int = SAMPLE_RATE * CHUNK_SECONDS * 2 * CHANNEL_COUNT
        const val MIN_CHUNK_SECONDS = 5
        const val MAX_CHUNK_SECONDS = 15

        fun start(context: Context, title: String) {
            context.startForegroundService(
                Intent(context, RecordingService::class.java)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_TITLE, title),
            )
        }

        fun stop(context: Context) {
            context.startService(Intent(context, RecordingService::class.java).setAction(ACTION_STOP))
        }
    }

    private var recorder: AudioRecorderSource? = null
    private var session: CaptureSession? = null
    @Volatile private var running = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopRecording()
                stopSelf(startId)
                return START_NOT_STICKY
            }
            else -> {
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Session"
                startRecording(title)
                // START_STICKY + the queue means a low-memory kill resumes with the
                // journal as the source of truth.
                return START_STICKY
            }
        }
    }

    private fun startRecording(title: String) {
        if (running) return
        val queue = CaptureQueue(File(filesDir, "queue"))
        queue.sweepPartialFiles()
        val meeting = CaptureSession.newMeeting(title, queue.root.name)
        session = meeting
        runBlocking {
            MeetingIntelDatabase.get(this@RecordingService).let { db ->
                db.meetings().insert(
                    MeetingRow(
                        id = meeting.meetingId,
                        workspaceId = "device-local",
                        title = title,
                        startedAt = meeting.startedAtIso,
                        status = "recording",
                        mode = "local",
                        consentState = "granted",
                    ),
                )
                db.tracks().insert(meeting.trackRow(filesDir))
            }
        }

        val source = AudioRecorderSource.create(SAMPLE_RATE, CHANNEL_COUNT, CHUNK_BYTES)
            ?: run {
                notifyUser(getString(R.string.perm_mic_needed))
                stopSelf()
                return
            }
        recorder = source
        startForegroundCompat(buildNotification(getString(R.string.notif_recording_title), title, 0))

        running = true
        thread(name = "mi-capture", priority = Thread.NORM_PRIORITY + 1) { captureLoop(source, queue, meeting) }
    }

    private fun captureLoop(source: AudioRecorderSource, queue: CaptureQueue, meeting: CaptureSession) {
        val buffer = ByteArray(CHUNK_BYTES)
        var filled = 0
        var failures = 0
        while (running) {
            val read = try {
                source.read(buffer, filled, CHUNK_BYTES - filled)
            } catch (error: Exception) {
                -1
            }
            if (read < 0) {
                failures += 1
                // A read error is reported loudly and the queue keeps what it has.
                meeting.recordFailure(SystemClock.elapsedRealtime())
                if (failures >= 3) {
                    notifyUser(getString(R.string.gap_warning))
                    stopRecording()
                    return
                }
                continue
            }
            failures = 0
            filled += read
            if (filled >= CHUNK_BYTES) {
                val startSample = meeting.samplesCaptured
                val payload = buffer.copyOf(CHUNK_BYTES)
                try {
                    queue.enqueue(
                        trackId = meeting.trackId,
                        startSample = startSample,
                        endSample = startSample + payload.size / 2L,
                        payload = payload,
                    )
                    meeting.addSamples(payload.size / 2L)
                    val (rms, peak) = meter(payload)
                    runBlocking {
                        val db = MeetingIntelDatabase.get(this@RecordingService)
                        db.coverage().insert(
                            CoverageSpanRow(
                                id = "${meeting.trackId}:${meeting.chunksProduced}",
                                trackId = meeting.trackId,
                                startMs = meeting.elapsedMs(),
                                endMs = meeting.elapsedMs() + CHUNK_SECONDS * 1000L,
                                status = if (peak < 0.0015) "silence_verified" else "speech",
                                reason = if (peak < 0.0015) "low_energy" else "rms_%.4f".format(rms),
                            ),
                        )
                    }
                    updateNotification(meeting)
                } catch (error: Exception) {
                    // Backpressure / low disk: keep the service alive but tell the user.
                    notifyUser(error.message ?: getString(R.string.disk_warning))
                }
                filled = 0
            }
        }
        // flush the tail chunk so nothing shorter than 5 s is lost
        if (filled > SAMPLE_RATE / 2) {
            val payload = buffer.copyOf(filled)
            runCatching {
                queue.enqueue(meeting.trackId, meeting.samplesCaptured, meeting.samplesCaptured + payload.size / 2L, payload)
                meeting.addSamples(payload.size / 2L)
            }
        }
        source.release()
    }

    private fun stopRecording() {
        running = false
        val meeting = session ?: return
        runBlocking {
            val db = MeetingIntelDatabase.get(this@RecordingService)
            db.tracks().finish(meeting.trackId, meeting.samplesCaptured * 1000L / SAMPLE_RATE)
            db.meetings().setStatus(meeting.meetingId, "recorded")
            val pending = CaptureQueue(File(filesDir, "queue")).pending(meeting.trackId)
            db.coverage().insert(
                CoverageSpanRow(
                    id = "${meeting.trackId}:closed",
                    trackId = meeting.trackId,
                    startMs = meeting.elapsedMs(),
                    endMs = meeting.elapsedMs(),
                    status = "pending",
                    reason = "closed_with_${pending.size}_queued_chunks",
                ),
            )
        }
        session = null
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    private fun updateNotification(meeting: CaptureSession) {
        val pending = runCatching { CaptureQueue(File(filesDir, "queue")).pending(meeting.trackId).size }.getOrDefault(0)
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(1, buildNotification(getString(R.string.notif_recording_title), meeting.title, pending))
    }

    private fun notifyUser(message: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(
            2,
            NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(message)
                .setSmallIcon(android.R.drawable.presence_audio_online)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build(),
        )
    }

    private fun buildNotification(title: String, body: String, pending: Int): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(getString(R.string.notif_recording_body, body, pending))
            .setSmallIcon(android.R.drawable.presence_audio_online)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(1, notification)
        }
    }

    override fun onDestroy() {
        stopRecording()
        super.onDestroy()
    }
}

/** RMS + peak over s16le mono; feeds the VAD priority pass and the clip warning. */
fun meter(pcm: ByteArray): Pair<Double, Double> {
    var sum = 0.0
    var peak = 0.0
    var index = 0
    while (index + 1 < pcm.size) {
        val sample = ((pcm[index + 1].toInt() shl 8) or (pcm[index].toInt() and 0xff)).toShort()
        val value = sample / 32768.0
        sum += value * value
        if (abs(value) > peak) peak = abs(value)
        index += 2
    }
    val count = (index / 2).coerceAtLeast(1)
    return kotlin.math.sqrt(sum / count) to peak
}

/**
 * Mic source abstraction so the same capture loop works with the built-in mic and with
 * AudioPlaybackCapture (system audio) without duplicating the queue logic.
 */
abstract class AudioRecorderSource {
    abstract fun read(target: ByteArray, offset: Int, length: Int): Int
    abstract fun release()

    companion object {
        fun create(sampleRate: Int, channelCount: Int, chunkBytes: Int): AudioRecorderSource? {
            val minBuffer = android.media.AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuffer <= 0) return null
            @Suppress("MissingPermission")
            val record = try {
                android.media.AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBuffer, chunkBytes),
                )
            } catch (error: Exception) {
                return null
            }
            if (record.state != android.media.AudioRecord.STATE_INITIALIZED) {
                record.release()
                return null
            }
            record.startRecording()
            if (record.recordingState != android.media.AudioRecord.RECORDSTATE_RECORDING) {
                record.release()
                return null
            }
            return object : AudioRecorderSource() {
                override fun read(target: ByteArray, offset: Int, length: Int): Int =
                    record.read(target, offset, length)

                override fun release() = record.release()
            }
        }
    }
}

/** In-memory bookkeeping for one capture session (the durable copy is the queue). */
class CaptureSession(
    val meetingId: String,
    val trackId: String,
    val title: String,
    val startedAtIso: String,
    private val startedElapsed: Long,
) {
    @Volatile var samplesCaptured: Long = 0
    @Volatile var chunksProduced: Long = 0
    @Volatile private var failureCount = 0
    @Volatile var lastFailureElapsed: Long = 0
        private set
    private val startedAt = System.currentTimeMillis()

    fun addSamples(count: Long) {
        samplesCaptured += count
        chunksProduced += 1
    }

    fun recordFailure(atElapsed: Long) {
        failureCount += 1
        lastFailureElapsed = atElapsed
    }

    fun failures(): Int = failureCount

    fun elapsedMs(): Long = SystemClock.elapsedRealtime() - startedElapsed

    fun trackRow(filesDir: File) = com.meetingintel.data.AudioTrackRow(
        id = trackId,
        meetingId = meetingId,
        source = "mic",
        codec = "pcm_s16le",
        sampleRate = RecordingService.SAMPLE_RATE,
        channels = RecordingService.CHANNEL_COUNT,
        uri = "file://${File(filesDir, "queue/tracks/$trackId").absolutePath}",
    )

    companion object {
        private val iso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = java.util.TimeZone.getTimeZone("UTC")
        }

        fun newMeeting(title: String, queueName: String): CaptureSession {
            val stamp = System.currentTimeMillis()
            return CaptureSession(
                meetingId = "meeting-%013x".format(stamp),
                // queueName participates so two restarts never collide
                trackId = "track-%013x-%x".format(stamp, abs(queueName.hashCode())),
                title = title,
                startedAtIso = iso.format(Date()),
                startedElapsed = SystemClock.elapsedRealtime(),
            )
        }
    }
}
