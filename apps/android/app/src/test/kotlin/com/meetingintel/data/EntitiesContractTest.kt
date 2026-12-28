package com.meetingintel.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The mobile rows must speak the same language as `packages/contracts` and
 * `services/api`. The Node test in `apps/android/test` checks the schema textually; these
 * JVM tests pin the invariants the Kotlin code itself enforces.
 */
class EntitiesContractTest {

    @Test
    fun meetingStatusesMatchTheSharedStateMachine() {
        val expected = setOf(
            "draft", "recording", "paused", "finalizing", "recorded", "transcribing",
            "reviewing", "generating", "ready", "approved",
        )
        assertEquals(expected, MeetingRow.MEETING_STATUSES.toSet())
    }

    @Test
    fun chunkAndCoverageTagsMatchTheWireFormat() {
        assertEquals(setOf("pending", "recorded", "verified", "gap", "failed"), AudioChunkRow.CHUNK_STATUSES)
        assertTrue(CoverageSpanRow.SPAN_STATUSES.contains("silence_verified"))
        assertTrue(CoverageSpanRow.SPAN_STATUSES.contains("capture_gap"))
        assertTrue(CoverageSpanRow.SPAN_STATUSES.contains("non_speech"))
    }

    @Test
    fun unknownStatusesAreRejectedAtConstruction() {
        assertThrows(IllegalArgumentException::class.java) {
            MeetingRow(
                id = "m1", workspaceId = "w1", title = "t", startedAt = "2026-01-01T00:00:00Z",
                status = "done",
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            AudioChunkRow(
                id = "c1", trackId = "t1", seq = 0, startSample = 10, endSample = 5,
                hash = "a".repeat(64), uri = "file:///c", status = "recorded",
            )
        }
    }

    @Test
    fun verifiedActionItemsMustCiteEvidence() {
        // Section 7: no evidence -> needs_review, never "verified".
        assertThrows(IllegalArgumentException::class.java) {
            ActionItemRow(
                id = "a1", meetingId = "m1", description = "ارسال گزارش",
                evidence = "[]", verification = "verified",
                createdAt = "2026-01-01T00:00:00Z", updatedAt = "2026-01-01T00:00:00Z",
            )
        }
        val item = ActionItemRow(
            id = "a2", meetingId = "m1", description = "ارسال گزارش",
            evidence = """[{"segment_id":"s1","start_ms":1000,"end_ms":2400,"quote":"گزارش را می‌فرستم"}]""",
            verification = "verified", dueDateRaw = "پایان هفته", dueAt = null,
            createdAt = "2026-01-01T00:00:00Z", updatedAt = "2026-01-01T00:00:00Z",
        )
        assertEquals("verified", item.verification)
        // a raw Persian phrase is kept verbatim, never guessed into an ISO date
        assertEquals("پایان هفته", item.dueDateRaw)
        assertEquals(null, item.dueAt)
    }

    @Test
    fun trackSourcesAreConstrained() {
        assertThrows(IllegalArgumentException::class.java) {
            AudioTrackRow(id = "t", meetingId = "m", source = "bluetooth", uri = "file:///x")
        }
    }
}
