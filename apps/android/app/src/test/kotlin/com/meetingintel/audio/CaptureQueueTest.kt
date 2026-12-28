package com.meetingintel.audio

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * The queue is the crash-safety contract of the mobile recorder, so it is tested on the JVM
 * with a temp directory (no Android runtime needed).
 */
class CaptureQueueTest {

    @get:Rule
    val folder = TemporaryFolder()

    /** Same directory on every call: recovery is supposed to see what the previous
     *  instance wrote, exactly like a process restart. */
    private fun queue(maxPending: Long = 1L shl 30): CaptureQueue {
        val root = File(folder.root, "queue").apply { mkdirs() }
        return CaptureQueue(root, maxPendingBytes = maxPending, minFreeBytes = 1)
    }

    @Test
    fun enqueueWritesAtomicFileAndJournal() {
        val queue = queue()
        val payload = ByteArray(4096) { (it % 251).toByte() }
        val pending = queue.enqueue("t1", 0, 160_000, payload)

        assertTrue("chunk file must exist after enqueue", pending.file.exists())
        assertFalse("no .part may survive a successful write", File(pending.file.parentFile, "0.pcm.part").exists())
        assertEquals(CaptureQueue.Companion.sha256(payload), pending.hash)

        val journal = File(queue.rootForTest(), "journal.ndjson")
        assertTrue(journal.exists())
        val line = journal.readLines().last()
        assertTrue(line, line.contains("\"seq\":0"))
        assertTrue(line, line.contains("\"track_id\":\"t1\""))
        assertTrue(line, line.contains("\"status\":\"recorded\""))
    }

    @Test
    fun recoverySurvivesAProcessRestart() {
        val queue = queue()
        repeat(5) { index -> queue.enqueue("t2", index * 160_000L, (index + 1) * 160_000L, ByteArray(1024)) }

        val reopened = queue()
        val recovered = reopened.recover("t2")
        assertEquals(5, recovered.size)
        assertEquals(listOf(0L, 1L, 2L, 3L, 4L), recovered.map { it.seq })
    }

    @Test
    fun markFlushedRemovesTheFileAndKeepsTheLedger() {
        val queue = queue()
        val pending = queue.enqueue("t3", 0, 100, ByteArray(2048))
        queue.markFlushed(pending)
        assertFalse(pending.file.exists())
        assertTrue(queue.pending("t3").isEmpty())
    }

    @Test
    fun corruptChunkIsReportedNotTrusted() {
        val queue = queue()
        val pending = queue.enqueue("t4", 0, 100, ByteArray(2048) { 3 })
        pending.file.writeBytes(ByteArray(2048) { 9 })

        val recovered = queue.recover("t4")
        assertTrue("a checksum mismatch must not be treated as captured audio", recovered.isEmpty())
    }

    @Test
    fun backpressureIsAnErrorNotADrop() {
        val queue = queue(maxPending = 8 * 1024)
        queue.enqueue("t5", 0, 1, ByteArray(6 * 1024))
        assertThrows(CaptureQueue.QueueFullException::class.java) {
            queue.enqueue("t5", 1, 2, ByteArray(6 * 1024))
        }
        // the first chunk is still there — nothing was evicted to make room
        assertEquals(1, queue.pending("t5").size)
    }

    @Test
    fun tornJournalLineIsSkipped() {
        val queue = queue()
        queue.enqueue("t6", 0, 1, ByteArray(64))
        File(queue.rootForTest(), "journal.ndjson").appendText("{\"track_id\":\"t6\",\"seq\":1\n")
        assertEquals(1, queue.recover("t6").size)
    }

    @Test
    fun partialFilesFromACrashAreSwept() {
        val queue = queue()
        val dir = File(File(queue.rootForTest(), "tracks"), "t7").apply { mkdirs() }
        File(dir, "3.pcm.part").writeBytes(ByteArray(128))
        assertEquals(1, queue.sweepPartialFiles())
        assertFalse(File(dir, "3.pcm.part").exists())
    }

    /** The queue exposes its root so tests (and the UI) can inspect durability. */
    private fun CaptureQueue.rootForTest(): File = root
}
