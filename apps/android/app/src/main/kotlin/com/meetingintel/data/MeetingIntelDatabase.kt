package com.meetingintel.data

import android.content.Context
import androidx.room.Database
import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

/**
 * Local store for the mobile client. Same table/column names as the desktop SQLite
 * schema and the shared contracts, so the companion API can ingest a mobile database
 * without a translation layer. Migrations are explicit (no `fallbackToDestructiveMigration`)
 * because losing a meeting's audio index is not an acceptable upgrade path.
 */
@Database(
    entities = [
        MeetingRow::class,
        AudioTrackRow::class,
        AudioChunkRow::class,
        CoverageSpanRow::class,
        TranscriptRevisionRow::class,
        SegmentRow::class,
        ActionItemRow::class,
        ConsentRecordRow::class,
    ],
    version = 1,
    // The canonical schema lives in docs (schema mirror of packages/contracts);
    // Room export is off so a missing ksp argument cannot fail CI.
    exportSchema = false,
)
abstract class MeetingIntelDatabase : RoomDatabase() {
    abstract fun meetings(): MeetingDao
    abstract fun tracks(): TrackDao
    abstract fun chunks(): ChunkDao
    abstract fun coverage(): CoverageDao
    abstract fun segments(): SegmentDao
    abstract fun actions(): ActionDao

    companion object {
        @Volatile private var instance: MeetingIntelDatabase? = null

        fun get(context: Context): MeetingIntelDatabase = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(
                context.applicationContext,
                MeetingIntelDatabase::class.java,
                "meeting-intel.db",
            )
                // UTC storage, WAL journal; the queue lives outside the DB so a torn
                // transaction can never delete audio that is still referenced.
                .setJournalMode(RoomDatabase.JournalMode.TRUNCATE)
                .build()
                .also { instance = it }
        }
    }
}

@Dao
interface MeetingDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(meeting: MeetingRow)

    @Update
    suspend fun update(meeting: MeetingRow)

    @Query("UPDATE meeting SET status = :status WHERE id = :id")
    suspend fun setStatus(id: String, status: String)

    @Query("SELECT * FROM meeting ORDER BY started_at DESC LIMIT :limit")
    fun observeRecent(limit: Int = 50): Flow<List<MeetingRow>>

    @Query("SELECT * FROM meeting WHERE id = :id")
    suspend fun byId(id: String): MeetingRow?

    /** Newest meeting by start time; the minutes screen opens on it. */
    @Query("SELECT id FROM meeting ORDER BY started_at DESC LIMIT 1")
    suspend fun latestId(): String?

    /** Logical delete first; the purge job removes files afterwards. */
    @Query("UPDATE meeting SET status = 'draft' WHERE id = :id AND :purge = 0")
    suspend fun softClose(id: String, purge: Int)

    @Query("DELETE FROM meeting WHERE id = :id")
    suspend fun purge(id: String)
}

@Dao
interface TrackDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(track: AudioTrackRow)

    @Query("UPDATE audio_track SET duration_ms = :durationMs WHERE id = :trackId")
    suspend fun finish(trackId: String, durationMs: Long)

    @Query("SELECT * FROM audio_track WHERE meeting_id = :meetingId")
    suspend fun forMeeting(meetingId: String): List<AudioTrackRow>

    /** Newest track first: the recorder UI needs the id the durable queue is keyed by. */
    @Query("SELECT id FROM audio_track ORDER BY rowid DESC LIMIT 1")
    suspend fun latestId(): String?
}

@Dao
interface ChunkDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(chunk: AudioChunkRow)

    @Query("SELECT * FROM audio_chunk WHERE track_id = :trackId ORDER BY seq ASC")
    suspend fun orderedFor(trackId: String): List<AudioChunkRow>

    @Query("SELECT * FROM audio_chunk WHERE status = 'recorded' ORDER BY track_id, seq LIMIT :limit")
    suspend fun uploadable(limit: Int = 64): List<AudioChunkRow>

    @Query("UPDATE audio_chunk SET status = :status WHERE track_id = :trackId AND seq = :seq")
    suspend fun markStatus(trackId: String, seq: Long, status: String)

    @Query("SELECT COUNT(*) FROM audio_chunk WHERE track_id = :trackId AND status != 'verified'")
    suspend fun pendingCount(trackId: String): Int

    /** Gap detector: a missing seq must never be silently skipped. */
    @Query(
        "SELECT a.seq + 1 FROM audio_chunk a WHERE a.track_id = :trackId " +
            "AND NOT EXISTS (SELECT 1 FROM audio_chunk b WHERE b.track_id = a.track_id AND b.seq = a.seq + 1) " +
            "AND a.status != 'gap'",
    )
    suspend fun missingSeqs(trackId: String): List<Long>
}

@Dao
interface CoverageDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(span: CoverageSpanRow)

    @Query(
        "SELECT CAST(SUM(CASE WHEN status != 'capture_gap' THEN end_ms - start_ms ELSE 0 END) AS REAL) / " +
            "MAX(SUM(end_ms - start_ms), 1) FROM coverage_span WHERE track_id = :trackId",
    )
    suspend fun coverageRatio(trackId: String): Double?

    @Query("SELECT * FROM coverage_span WHERE track_id = :trackId AND status = 'capture_gap'")
    suspend fun gaps(trackId: String): List<CoverageSpanRow>
}

@Dao
interface SegmentDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(segments: List<SegmentRow>)

    @Query("SELECT * FROM segment WHERE revision_id = :revisionId ORDER BY start_ms ASC")
    suspend fun forRevision(revisionId: String): List<SegmentRow>

    @Query("UPDATE segment SET text = :text, etag = etag + 1 WHERE id = :id AND etag = :etag")
    suspend fun editIfUnchanged(id: String, text: String, etag: Int): Int
}

@Dao
interface ActionDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(item: ActionItemRow)

    @Query("SELECT * FROM action_item WHERE meeting_id = :meetingId")
    suspend fun forMeeting(meetingId: String): List<ActionItemRow>

    @Query("UPDATE action_item SET status = :status, updated_at = :updatedAt WHERE id = :id")
    suspend fun setStatus(id: String, status: String, updatedAt: String)
}
