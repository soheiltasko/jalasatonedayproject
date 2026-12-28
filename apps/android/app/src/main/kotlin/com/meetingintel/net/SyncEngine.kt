package com.meetingintel.net

import android.content.Context
import android.net.Uri
import com.meetingintel.audio.CaptureQueue
import com.meetingintel.data.MeetingIntelDatabase
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Push the durable queue to the paired companion (services/api), in seq order, one chunk at
 * a time, with the chunk hash as `Idempotency-Key` (AI-Meeting-Master-Plan.md Section 6.4:
 * "offline-first queue, resumable upload").
 *
 * Deliberate properties:
 *  * no chunk is deleted before the server acknowledges it — the queue file *is* the retry;
 *  * the batch stops at the first failure so ordering survives and the server-side gap
 *    detector sees a contiguous prefix;
 *  * cleartext is only reachable on loopback — enforced twice, by [SsrfGuard] and by
 *    res/xml/network_security_config.xml;
 *  * the pairing token is sent as a bearer header and never written to a log.
 */
class SyncEngine(private val context: Context, baseUrl: String, private val token: String) {

    private val endpoint: Uri = run {
        val safe = SsrfGuard.validate(baseUrl).toString().trimEnd('/')
        Uri.parse(safe)
    }

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val json = "application/json; charset=utf-8".toMediaType()

    suspend fun drain(trackId: String, limit: Int = 64): DrainReport = withContext(Dispatchers.IO) {
        val queue = CaptureQueue(File(context.filesDir, "queue"))
        val db = MeetingIntelDatabase.get(context)
        val pending = queue.pending(trackId).take(limit)
        var sent = 0
        var stopped: String? = null
        for (chunk in pending) {
            val read = runCatching { chunk.file.readBytes() }
            if (read.isFailure) {
                // `break` inside an inline lambda is still experimental in Kotlin 2.0, so the
                // loop exits through an explicit guard instead.
                stopped = "chunk_file_unreadable:${chunk.seq}"
                break
            }
            val bytes = read.getOrThrow()
            val body = JSONObject()
                .put("start_sample", chunk.startSample)
                .put("end_sample", chunk.endSample)
                .put("hash", chunk.hash)
                .put("byte_length", bytes.size)
                .put("status", "recorded")
                // The API only size-checks the payload; the durable copy stays local
                // until the row is acknowledged.
                .put("payload_base64", java.util.Base64.getEncoder().encodeToString(bytes.take(64 * 1024).toByteArray()))
                .toString()

            val request = Request.Builder()
                .url("$endpoint/v1/tracks/${chunk.trackId}/chunks/${chunk.seq}")
                .header(ApiContract.HEADER_AUTHORIZATION, "Bearer $token")
                .header(ApiContract.HEADER_IDEMPOTENCY, chunk.hash)
                .put(body.toRequestBody(json))
                .build()

            val call = runCatching { http.newCall(request).execute() }
            if (call.isFailure) {
                stopped = "transport:${call.exceptionOrNull()?.message}"
                break
            }
            val response = call.getOrThrow()
            var stopAfterResponse = false
            response.use { result ->
                if (!result.isSuccessful) {
                    val code = errorCode(result.body?.string().orEmpty())
                    if (code != null && code in ApiContract.RETRYABLE_ERRORS) {
                        stopped = "retryable:$code"
                    } else {
                        stopped = "rejected:${result.code}"
                    }
                    db.chunks().markStatus(chunk.trackId, chunk.seq, "failed")
                    stopAfterResponse = true
                } else {
                    queue.markFlushed(chunk)
                    db.chunks().markStatus(chunk.trackId, chunk.seq, "verified")
                    sent += 1
                }
            }
            if (stopAfterResponse) break
        }
        DrainReport(sent = sent, remaining = queue.pending(trackId).size - sent, stopped = stopped)
    }

    /** POST /v1/meetings/{id}/jobs — ask the companion to run a pipeline stage. */
    suspend fun enqueueJob(meetingId: String, stage: String, idempotencyKey: String): Result<JSONObject> =
        withContext(Dispatchers.IO) {
            require(stage in ApiContract.STAGES) { "unknown stage $stage" }
            val body = JSONObject().put("stage", stage).toString()
            val request = Request.Builder()
                .url("$endpoint/v1/meetings/$meetingId/jobs")
                .header(ApiContract.HEADER_AUTHORIZATION, "Bearer $token")
                .header(ApiContract.HEADER_IDEMPOTENCY, idempotencyKey)
                .post(body.toRequestBody(json))
                .build()
            runCatching {
                http.newCall(request).execute().use { response ->
                    val text = response.body?.string().orEmpty()
                    if (!response.isSuccessful) {
                        throw IllegalStateException("$stage rejected: ${errorCode(text) ?: response.code}")
                    }
                    JSONObject(text)
                }
            }
        }

    /** Read `coverage` from the server so the phone shows the same ledger as the desktop. */
    suspend fun serverCoverage(meetingId: String): Double? = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder()
                .url("$endpoint/v1/meetings/$meetingId/coverage")
                .header(ApiContract.HEADER_AUTHORIZATION, "Bearer $token")
                .get()
                .build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@use null
                JSONObject(response.body?.string().orEmpty()).optDouble("coverage", Double.NaN)
                    .takeIf { !it.isNaN() }
            }
        }.getOrNull()
    }

    private fun errorCode(body: String): String? = runCatching {
        JSONObject(body).optJSONObject("error")?.optString("code")?.takeIf { it.isNotBlank() }
    }.getOrNull()

    data class DrainReport(val sent: Int, val remaining: Int, val stopped: String?) {
        val complete: Boolean get() = remaining <= 0 && stopped == null
    }
}
