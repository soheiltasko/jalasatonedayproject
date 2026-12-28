package com.meetingintel.data

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey

/**
 * Room mirror of `packages/contracts/src/entities.ts`.
 *
 * Column names are the snake_case wire names on purpose: the same JSON is produced by
 * `services/api`, consumed by `apps/web` and written by `apps/desktop`, so a mobile row
 * can be pushed to the companion without a translation layer.
 * `test/android-contract.test.mjs` fails the build if a field name drifts.
 *
 * Time rules (Section 6.1): every timestamp is UTC ISO-8601 text, every media position
 * is an integer sample index or millisecond integer. Display-time conversion to
 * Asia/Tehran happens in the UI layer only.
 */

@Entity(tableName = "meeting")
data class MeetingRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "workspace_id") val workspaceId: String,
    @ColumnInfo(name = "title") val title: String,
    /** UTC instant the recording started. */
    @ColumnInfo(name = "started_at") val startedAt: String,
    /** IANA zone used for display only. */
    @ColumnInfo(name = "timezone") val timezone: String = "Asia/Tehran",
    @ColumnInfo(name = "status") val status: String,
    @ColumnInfo(name = "mode") val mode: String = "local",
    @ColumnInfo(name = "revision") val revision: Int = 1,
    @ColumnInfo(name = "consent_state") val consentState: String = "pending",
    @ColumnInfo(name = "language") val language: String? = "fa",
    @ColumnInfo(name = "duration_ms") val durationMs: Long? = null,
) {
    init {
        require(status in MEETING_STATUSES) { "unknown meeting status: $status" }
        require(mode in PROCESSING_MODES) { "unknown mode: $mode" }
    }

    companion object {
        val MEETING_STATUSES = setOf(
            "draft", "recording", "paused", "finalizing", "recorded", "transcribing",
            "reviewing", "generating", "ready", "approved",
        )
        val PROCESSING_MODES = setOf("local", "cloud", "hybrid")
    }
}

@Entity(
    tableName = "audio_track",
    foreignKeys = [ForeignKey(entity = MeetingRow::class, parentColumns = ["id"], childColumns = ["meeting_id"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("meeting_id")],
)
data class AudioTrackRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "meeting_id") val meetingId: String,
    /** mic | system | tab | import | manual */
    @ColumnInfo(name = "source") val source: String,
    @ColumnInfo(name = "codec") val codec: String = "pcm_s16le",
    @ColumnInfo(name = "sample_rate") val sampleRate: Int = 16_000,
    @ColumnInfo(name = "channels") val channels: Int = 1,
    @ColumnInfo(name = "uri") val uri: String,
    @ColumnInfo(name = "duration_ms") val durationMs: Long = 0,
) {
    init {
        require(source in setOf("mic", "system", "tab", "import", "manual")) { "bad source $source" }
    }
}

/**
 * Chunk manifest (Section 6.3). `seq` is unique per track and gapless-by-construction:
 * a missing `seq` is what becomes a `capture_gap` coverage span.
 */
@Entity(
    tableName = "audio_chunk",
    foreignKeys = [ForeignKey(entity = AudioTrackRow::class, parentColumns = ["id"], childColumns = ["track_id"], onDelete = ForeignKey.CASCADE)],
    indices = [Index(value = ["track_id", "seq"], unique = true), Index("status")],
)
data class AudioChunkRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "track_id") val trackId: String,
    @ColumnInfo(name = "seq") val seq: Long,
    @ColumnInfo(name = "start_sample") val startSample: Long,
    @ColumnInfo(name = "end_sample") val endSample: Long,
    @ColumnInfo(name = "hash") val hash: String,
    @ColumnInfo(name = "uri") val uri: String,
    @ColumnInfo(name = "status") val status: String,
    @ColumnInfo(name = "codec") val codec: String? = "pcm_s16le",
    @ColumnInfo(name = "byte_length") val byteLength: Long = 0,
    @ColumnInfo(name = "rms") val rms: Double? = null,
    @ColumnInfo(name = "reason") val reason: String? = null,
) {
    init {
        require(status in CHUNK_STATUSES) { "unknown chunk status: $status" }
        require(endSample >= startSample) { "chunk $seq has a reversed sample range" }
    }

    companion object {
        val CHUNK_STATUSES = setOf("pending", "recorded", "verified", "gap", "failed")
    }
}

/**
 * Coverage ledger row (Section 6.5). "100%" means every millisecond is in exactly one
 * state — silence counts as coverage only when it was verified by the VAD.
 */
@Entity(
    tableName = "coverage_span",
    foreignKeys = [ForeignKey(entity = AudioTrackRow::class, parentColumns = ["id"], childColumns = ["track_id"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("track_id", "start_ms")],
)
data class CoverageSpanRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "track_id") val trackId: String,
    @ColumnInfo(name = "start_ms") val startMs: Long,
    @ColumnInfo(name = "end_ms") val endMs: Long,
    @ColumnInfo(name = "status") val status: String,
    @ColumnInfo(name = "reason") val reason: String? = null,
) {
    init {
        require(status in SPAN_STATUSES) { "unknown coverage status: $status" }
    }

    companion object {
        val SPAN_STATUSES =
            setOf("speech", "silence_verified", "uncertain", "capture_gap", "pending", "failed", "non_speech")
    }
}

@Entity(
    tableName = "transcript_revision",
    foreignKeys = [ForeignKey(entity = MeetingRow::class, parentColumns = ["id"], childColumns = ["meeting_id"], onDelete = ForeignKey.CASCADE)],
)
data class TranscriptRevisionRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "meeting_id") val meetingId: String,
    @ColumnInfo(name = "parent_id") val parentId: String? = null,
    @ColumnInfo(name = "model_id") val modelId: String,
    /** raw | normalized | human_edited — the raw revision is immutable. */
    @ColumnInfo(name = "kind") val kind: String,
    @ColumnInfo(name = "created_at") val createdAt: String,
)

@Entity(
    tableName = "segment",
    foreignKeys = [ForeignKey(entity = TranscriptRevisionRow::class, parentColumns = ["id"], childColumns = ["revision_id"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("revision_id", "start_ms")],
)
data class SegmentRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "revision_id") val revisionId: String,
    @ColumnInfo(name = "track_id") val trackId: String,
    @ColumnInfo(name = "speaker_id") val speakerId: String? = null,
    @ColumnInfo(name = "start_ms") val startMs: Long,
    @ColumnInfo(name = "end_ms") val endMs: Long,
    @ColumnInfo(name = "text") val text: String,
    @ColumnInfo(name = "language") val language: String = "fa",
    @ColumnInfo(name = "confidence") val confidence: Double? = null,
    /** JSON array of flags, e.g. ["low_confidence"]. */
    @ColumnInfo(name = "flags") val flags: String = "[]",
    /** Optimistic concurrency: PATCH must send the etag it read. */
    @ColumnInfo(name = "etag") val etag: Int = 1,
)

@Entity(
    tableName = "action_item",
    foreignKeys = [ForeignKey(entity = MeetingRow::class, parentColumns = ["id"], childColumns = ["meeting_id"], onDelete = ForeignKey.CASCADE)],
)
data class ActionItemRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "meeting_id") val meetingId: String,
    @ColumnInfo(name = "description") val description: String,
    @ColumnInfo(name = "owner_id") val ownerId: String? = null,
    @ColumnInfo(name = "owner") val owner: String? = null,
    @ColumnInfo(name = "due_at") val dueAt: String? = null,
    @ColumnInfo(name = "due_date_raw") val dueDateRaw: String? = null,
    @ColumnInfo(name = "status") val status: String = "proposed",
    @ColumnInfo(name = "evidence") val evidence: String = "[]",
    /** verified | needs_review — never fabricate a due date (Section 7). */
    @ColumnInfo(name = "verification") val verification: String = "needs_review",
    @ColumnInfo(name = "inferred") val inferred: Boolean = false,
    @ColumnInfo(name = "created_at") val createdAt: String,
    @ColumnInfo(name = "updated_at") val updatedAt: String,
) {
    init {
        require(verification in setOf("verified", "needs_review")) { "bad verification state" }
        if (verification == "verified") {
            require(evidence.isNotBlank() && evidence != "[]") {
                "a verified action item must cite an evidence span"
            }
        }
    }
}

@Entity(tableName = "consent_record")
data class ConsentRecordRow(
    @PrimaryKey @ColumnInfo(name = "id") val id: String,
    @ColumnInfo(name = "meeting_id") val meetingId: String,
    @ColumnInfo(name = "method") val method: String,
    @ColumnInfo(name = "recorded_at") val recordedAt: String,
    @ColumnInfo(name = "scope") val scope: String = "local_capture",
    @ColumnInfo(name = "withdrawn_at") val withdrawnAt: String? = null,
)
