package com.meetingintel.audio

import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicLong

/**
 * Durable offline capture queue (AI-Meeting-Master-Plan.md Section 6.2/6.3).
 *
 * Mobile capture is the most interruption-prone path in the product: calls, doze,
 * low-memory kills and permission revocation all happen mid-meeting. The rules are the
 * same as the desktop queue, adapted to scoped app storage:
 *
 *  1. a chunk is written to `<seq>.pcm.part`, fsynced, then renamed — readers never see
 *     a half-written file;
 *  2. an append-only journal (`.ndjson`) is the source of truth after a process death;
 *  3. sha256 per chunk so a truncated file is detected, not trusted;
 *  4. a byte budget plus a free-disk floor produce [QueueFullException] /
 *     [LowDiskException] — audio is never silently dropped;
 *  5. seq is monotonic, so a hole is a `capture_gap`, never silence.
 */
class CaptureQueue(
    val root: File,
    private val maxPendingBytes: Long = 1L shl 30,
    private val minFreeBytes: Long = 200L shl 20,
) {
    data class Pending(
        val trackId: String,
        val seq: Long,
        val startSample: Long,
        val endSample: Long,
        val hash: String,
        val file: File,
        val bytes: Long,
    )

    class QueueFullException(val pendingBytes: Long, val limit: Long) :
        IOException("offline queue is full ($pendingBytes/$limit bytes)")

    class LowDiskException(val free: Long, val needed: Long) :
        IOException("not enough free storage to keep recording (free=$free, need=$needed)")

    private val journal = File(root, "journal.ndjson")
    private val counters = HashMap<String, AtomicLong>()
    private val inMemory = ConcurrentLinkedQueue<Pending>()

    init {
        root.mkdirs()
        File(root, "tracks").mkdirs()
    }

    fun nextSeq(trackId: String): Long =
        counters.getOrPut(trackId) { AtomicLong(recover(trackId).size.toLong()) }.getAndIncrement()

    /** Persist one chunk and return its manifest. */
    fun enqueue(trackId: String, startSample: Long, endSample: Long, payload: ByteArray, codec: String = "pcm"): Pending {
        val dir = File(File(root, "tracks"), trackId).apply { mkdirs() }
        val pendingBytes = dir.listFiles()?.sumOf { it.length() } ?: 0L
        if (pendingBytes + payload.size > maxPendingBytes) throw QueueFullException(pendingBytes, maxPendingBytes)
        if (dir.usableSpace in 1 until minFreeBytes) throw LowDiskException(dir.usableSpace, minFreeBytes)

        val seq = nextSeq(trackId)
        val target = File(dir, "$seq.$codec")
        val temp = File(dir, "$seq.$codec.part")
        temp.outputStream().use { out ->
            out.write(payload)
            out.flush()
            out.fd.sync()
        }
        if (!temp.renameTo(target)) {
            temp.delete()
            throw IOException("atomic rename failed for chunk $seq")
        }
        val hash = sha256(payload)
        appendJournal(
            """{"track_id":"$trackId","codec":"$codec","seq":$seq,"start_sample":$startSample,""" +
                """"end_sample":$endSample,"hash":"$hash","bytes":${payload.size},"status":"recorded"}""",
        )
        val pending = Pending(trackId, seq, startSample, endSample, hash, target, payload.size.toLong())
        inMemory.add(pending)
        return pending
    }

    /**
     * Replay after a crash. Files that vanished or whose checksum no longer matches are
     * reported so the caller can write a `capture_gap` span: a gap the user can see is
     * acceptable, a phantom transcript is not.
     */
    fun recover(trackId: String): List<Pending> {
        if (!journal.exists()) return emptyList()
        val out = ArrayList<Pending>()
        val corrupt = ArrayList<Long>()
        val missing = ArrayList<Long>()
        journal.readLines().forEach { line ->
            // A torn final line is expected after a hard kill: skip, never throw.
            val fields = parse(line) ?: return@forEach
            if (fields["track_id"] != trackId) return@forEach
            if (fields["status"] == "verified") return@forEach
            val seq = fields["seq"]?.toLongOrNull() ?: return@forEach
            val codec = fields["codec"] ?: "pcm"
            val file = File(File(File(root, "tracks"), trackId), "$seq.$codec")
            if (!file.exists()) {
                missing += seq
                return@forEach
            }
            val bytes = file.readBytes()
            val actual = sha256(bytes)
            if (actual != fields["hash"]) {
                corrupt += seq
                return@forEach
            }
            out += Pending(
                trackId = trackId,
                seq = seq,
                startSample = fields["start_sample"]?.toLongOrNull() ?: 0L,
                endSample = fields["end_sample"]?.toLongOrNull() ?: 0L,
                hash = actual,
                file = file,
                bytes = bytes.size.toLong(),
            )
        }
        if (missing.isNotEmpty() || corrupt.isNotEmpty()) {
            appendJournal(
                """{"track_id":"$trackId","status":"gap","missing":${missing.joinToString(",", "[", "]")},""" +
                    """"corrupt":${corrupt.joinToString(",", "[", "]")}}""",
            )
        }
        return out.sortedBy { it.seq }
    }

    fun pending(trackId: String): List<Pending> = recover(trackId).filter { it.file.exists() }

    fun markFlushed(chunk: Pending) {
        if (chunk.file.exists() && !chunk.file.delete()) throw IOException("chunk file could not be removed")
        appendJournal(
            """{"track_id":"${chunk.trackId}","codec":"pcm","seq":${chunk.seq},""" +
                """"start_sample":${chunk.startSample},"end_sample":${chunk.endSample},"hash":"${chunk.hash}",""" +
                """"bytes":${chunk.bytes},"status":"verified"}""",
        )
        inMemory.removeIf { it.trackId == chunk.trackId && it.seq == chunk.seq }
    }

    /** Orphan sweep: `.part` leftovers from a crash are always removed. */
    fun sweepPartialFiles(): Int {
        var removed = 0
        File(root, "tracks").walkTopDown().forEach { file ->
            if (file.name.endsWith(".part") && file.delete()) removed += 1
        }
        return removed
    }

    private fun appendJournal(line: String) {
        journal.appendText(line + "\n")
    }

    private fun parse(line: String): Map<String, String>? {
        val trimmed = line.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
        val body = trimmed.removeSurrounding("{", "}")
        val out = HashMap<String, String>()
        var index = 0
        while (index < body.length) {
            val keyEnd = body.indexOf('"', body.indexOf('"', index) + 1)
            if (keyEnd < 0) return null
            val key = body.substring(body.indexOf('"', index) + 1, keyEnd)
            val colon = body.indexOf(':', keyEnd)
            if (colon < 0) return null
            var valueStart = colon + 1
            while (valueStart < body.length && body[valueStart] == ' ') valueStart++
            if (valueStart >= body.length) return null
            val value: String
            when (body[valueStart]) {
                '"' -> {
                    val valueEnd = body.indexOf('"', valueStart + 1)
                    if (valueEnd < 0) return null
                    value = body.substring(valueStart + 1, valueEnd)
                    index = valueEnd + 1
                }
                else -> {
                    var valueEnd = valueStart
                    while (valueEnd < body.length && body[valueEnd] != ',') valueEnd++
                    value = body.substring(valueStart, valueEnd).trim()
                    index = valueEnd
                }
            }
            out[key] = value
            while (index < body.length && (body[index] == ',' || body[index] == ' ')) index++
        }
        return out
    }

    companion object {
        fun sha256(bytes: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }
}
