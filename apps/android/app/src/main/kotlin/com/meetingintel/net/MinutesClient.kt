package com.meetingintel.net

import java.net.HttpURLConnection
import org.json.JSONArray
import org.json.JSONObject

/**
 * Client for the minutes document (`GET /v1/meetings/{id}/minutes`,
 * `POST /v1/meetings/{id}/exports`).
 *
 * The template is owned by the server (`packages/export`): the response carries
 * `sections` (the ordered Persian section spec) and `document` (the filled values). The phone
 * renders the server's titles in the server's order and reads values out of the document, so it
 * never re-implements the Jalali calendar, the duration wording or the document number — web,
 * desktop and Android therefore print the same paper trail.
 */
class MinutesClient(
    private val baseUrl: String,
    private val token: String,
    private val transport: (String, String, String?, String?) -> Pair<Int, String> = ::openCall,
) {
    private val root = baseUrl.trimEnd('/')

    /** One template section, titled in Persian, with the document values under it. */
    data class Section(val id: String, val title: String, val hint: String, val lines: List<String>)

    data class Minutes(
        val templateVersion: String,
        val sections: List<Section>,
        val document: JSONObject,
    ) {
        private val dates: JSONObject get() = document.optJSONObject("dates") ?: JSONObject()

        val subject: String get() = document.optString("subject").ifBlank { MISSING }
        val jalali: String get() = dates.optString("jalali").ifBlank { MISSING }
        val jalaliLong: String get() = dates.optString("jalali_long").ifBlank { MISSING }
        val weekday: String get() = dates.optString("weekday").ifBlank { MISSING }
        val startClock: String get() = dates.optString("start_time").ifBlank { MISSING }
        val duration: String get() = dates.optString("duration").ifBlank { MISSING }
        val timezone: String get() = dates.optString("timezone").ifBlank { MISSING }
        val documentNo: String get() = document.optString("document_no").ifBlank { MISSING }
        val documentNoFa: String get() = document.optString("document_no_fa").ifBlank { documentNo }
        val classification: String get() = document.optString("classification").ifBlank { MISSING }
        val chair: String get() = document.optString("chair").ifBlank { MISSING }
        val secretary: String get() = document.optString("secretary").ifBlank { MISSING }
        val summary: String get() = document.optString("summary").ifBlank { MISSING }

        /**
         * Draft revision the phone last saw. Every write sends it back as `expected_revision`, so
         * a second secretary editing on another device produces a 409 we can show instead of a
         * silent overwrite.
         */
        val revision: Int get() = document.optInt("revision", 0)
        val summaryIsExtractive: Boolean get() = document.optString("summary_source") == "extractive"

        /** True when the capture ledger recorded a gap: the operator must see this on the phone. */
        val flagged: Boolean
            get() {
                val flags = document.optJSONArray("qa") ?: return false
                for (i in 0 until flags.length()) {
                    if (flags.optString(i).contains("شکاف")) return true
                }
                return false
            }
    }

    /** The server's `sections` drive order and titles; the `document` supplies the values. */
    fun fetch(meetingId: String): Minutes {
        val payload = request("GET", ApiContract.MEETING_MINUTES.replace("{id}", meetingId), null)
        val document = payload.optJSONObject("document") ?: JSONObject()
        // the draft block holds the revision; copy it onto the document so Minutes.revision reads it
        payload.optJSONObject("draft")?.let { draft ->
            document.put("revision", draft.optInt("revision", 0))
            document.put("draft_present", draft.optJSONArray("present") ?: org.json.JSONArray())
            document.put("draft_absent", draft.optJSONArray("absent") ?: org.json.JSONArray())
            document.put("draft_chair", draft.optString("approved_by_chair"))
            document.put("draft_secretary", draft.optString("approved_by_secretary"))
            document.put("draft_approved_at", draft.optString("approved_at"))
        }
        return Minutes(
            templateVersion = payload.optString("template_version")
                .ifBlank { document.optString("template_version") },
            sections = parseSections(payload.optJSONArray("sections"), document),
            document = document,
        )
    }

    private fun parseSections(raw: JSONArray?, document: JSONObject): List<Section> {
        if (raw == null) return emptyList()
        val out = mutableListOf<Section>()
        for (i in 0 until raw.length()) {
            val entry = raw.optJSONObject(i) ?: continue
            val id = entry.optString("id")
            val title = entry.optString("title_fa").ifBlank { entry.optString("title_en") }
            val lines = valuesFor(id, document)
            if (title.isNotBlank() && lines.isNotEmpty()) {
                out += Section(id, title, entry.optString("hint_fa"), lines)
            }
        }
        return out
    }

    @Suppress("CyclomaticComplexMethod", "LongMethod")
    private fun valuesFor(id: String, document: JSONObject): List<String> {
        val dates = document.optJSONObject("dates") ?: JSONObject()
        val audio = document.optJSONObject("audio") ?: JSONObject()
        return when (id) {
            "identification" -> listOf(
                "موضوع: ${document.optString("subject").ifBlank { MISSING }}",
                "شمارهٔ سند: ${document.optString("document_no_fa").ifBlank { document.optString("document_no") }}",
                "تاریخ شمسی: ${dates.optString("jalali_long").ifBlank { MISSING}}",
                "روز: ${dates.optString("weekday").ifBlank { MISSING }}",
                "ساعت: ${dates.optString("start_time").ifBlank { MISSING }} تا ${dates.optString("end_time").ifBlank { MISSING }}",
                "مدت: ${dates.optString("duration").ifBlank { MISSING }}",
                "منطقهٔ زمانی: ${dates.optString("timezone_local").ifBlank { dates.optString("timezone").ifBlank { MISSING }}}",
                "محل: ${document.optString("location").ifBlank { MISSING }}",
                "رئیس جلسه: ${document.optString("chair").ifBlank { MISSING }}",
                "دبیر جلسه: ${document.optString("secretary").ifBlank { MISSING }}",
                "محرمانگی: ${document.optString("classification").ifBlank { MISSING }}",
            )
            "attendance" -> rosterLines(document.optJSONObject("roster"))
            "audio" -> listOf(
                "دستگاه: ${audio.optString("device").ifBlank { MISSING }}",
                "فرمت: ${audio.optString("format").ifBlank { MISSING }}",
                "سطح ورودی: ${audio.optString("input_level").ifBlank { MISSING }}",
                "پوشش ضبط: ${audio.optString("coverage").ifBlank { MISSING }}",
                "بی‌صدایی تأییدشده: ${audio.optString("silent").ifBlank { MISSING }}",
                "کلیپ: ${audio.optString("clipped").ifBlank { MISSING }}",
                "مدل: ${audio.optString("model").ifBlank { MISSING }}",
            ) + gapLines(audio.optJSONArray("gaps"))
            "agenda" -> indexedLines(document.optJSONArray("agenda")) { item ->
                "${item.optString("title").ifBlank { MISSING }} (${item.optString("at").ifBlank { MISSING }}) — ${item.optString("decided").ifBlank { MISSING }}"
            }
            "summary" -> listOf(document.optString("summary").ifBlank { MISSING }) +
                if (document.optString("summary_source") == "extractive") {
                    listOf("منبع: استخراجی (بدون مدل زبانی)")
                } else {
                    emptyList()
                }
            "decisions" -> indexedLines(document.optJSONArray("decisions")) { item ->
                "${item.optString("text").ifBlank { MISSING }} — رأی: ${item.optString("vote").ifBlank { MISSING }} — زمان: ${item.optString("at").ifBlank { MISSING }}"
            }
            "actions" -> indexedLines(document.optJSONArray("actions")) { item ->
                "${item.optString("title").ifBlank { MISSING }} · مسئول: ${item.optString("owner").ifBlank { MISSING }}" +
                    " · مهلت: ${item.optString("due").ifBlank { MISSING }} · وضعیت: ${item.optString("status").ifBlank { MISSING }}" +
                    " · راستی‌آزمایی: ${item.optString("verification").ifBlank { MISSING }}"
            }
            "risks" -> stringLines(document.optJSONArray("risks"))
            "next" -> {
                val next = document.optJSONObject("next") ?: JSONObject()
                listOf(
                    "زمان: ${next.optString("when").ifBlank { MISSING }}",
                    "دستور: ${next.optString("topic").ifBlank { MISSING }}",
                )
            }
            "approval" -> {
                val approval = document.optJSONObject("approval") ?: JSONObject()
                listOf(
                    "تأیید رئیس جلسه: ${approval.optString("chair_name").ifBlank { MISSING }}",
                    "تأیید دبیر: ${approval.optString("secretary_name").ifBlank { MISSING }}",
                    "زمان تأیید: ${approval.optString("approved_at").ifBlank { MISSING }}",
                )
            }
            "appendix" -> {
                val appendix = document.optJSONObject("appendix") ?: JSONObject()
                val stats = appendix.optJSONObject("stats") ?: JSONObject()
                listOf(
                    "پیوست‌ها: ${stringLines(appendix.optJSONArray("files")).joinToString("، ").ifBlank { MISSING }}",
                    "سختران: ${stats.optInt("segments")} · واژه‌ها: ${stats.optInt("words")} · گویندگان: ${stats.optInt("speakers")}",
                    "کم‌اطمینان: ${stats.optInt("low_confidence")} · علامت‌دار: ${stats.optInt("flagged")}",
                )
            }
            else -> emptyList()
        }
    }

    private fun rosterLines(roster: JSONObject?): List<String> {
        if (roster == null) return emptyList()
        val out = mutableListOf<String>()
        listOf("present" to "حاضر", "absent" to "غایب", "unconfirmed" to "تأییدنشده").forEach { (key, label) ->
            val entries = roster.optJSONArray(key) ?: return@forEach
            for (i in 0 until entries.length()) {
                val entry = entries.optJSONObject(i) ?: continue
                out += "${entry.optString("name").ifBlank { MISSING }} — $label (${entry.optString("confirmed").ifBlank { "—" }})"
            }
        }
        return out
    }

    private fun gapLines(gaps: JSONArray?): List<String> {
        if (gaps == null || gaps.length() == 0) return emptyList()
        val out = mutableListOf<String>()
        for (i in 0 until gaps.length()) {
            val gap = gaps.optJSONObject(i) ?: continue
            out += "شکاف: ${gap.optString("at")} تا ${gap.optString("length")} — ${gap.optString("reason")}"
        }
        return out
    }

    private fun stringLines(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        val out = mutableListOf<String>()
        for (i in 0 until array.length()) {
            val text = array.optString(i)
            if (text.isNotBlank()) out += text
        }
        return out
    }

    private inline fun indexedLines(array: JSONArray?, render: (JSONObject) -> String): List<String> {
        if (array == null) return emptyList()
        val out = mutableListOf<String>()
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val text = render(item)
            if (text.isNotBlank()) out += "${item.optString("no").ifBlank { (out.size + 1).toString() }}. $text"
        }
        return out
    }

    /**
     * Result of a write. `conflict` means somebody else saved the minutes first: the caller must
     * re-read instead of retrying blindly, because a minutes document is an audit record.
     */
    data class WriteResult(val ok: Boolean, val conflict: Boolean, val revision: Int, val code: String?)

    /** Section ۲: store the confirmed attendance. `expectedRevision` comes from the last fetch. */
    fun saveAttendance(meetingId: String, present: List<String>, absent: List<String>, expectedRevision: Int): WriteResult {
        val body = JSONObject()
            .put("present", org.json.JSONArray(present))
            .put("absent", org.json.JSONArray(absent))
            .put("expected_revision", expectedRevision)
        return write("PUT", ApiContract.MEETING_MINUTES.replace("{id}", meetingId), body)
    }

    /**
     * Section ۱۱: sign, or withdraw a signature. Only the two template roles can sign, and the
     * server refuses to approve a document whose attendance section is still empty.
     */
    fun approve(meetingId: String, role: String, name: String, revoke: Boolean, expectedRevision: Int): WriteResult {
        val body = JSONObject()
            .put("actor_role", role)
            .put("actor_name", name)
            .put("revoke", revoke)
            .put("expected_revision", expectedRevision)
        return write("POST", ApiContract.MEETING_MINUTES_APPROVAL.replace("{id}", meetingId), body)
    }

    private fun write(method: String, path: String, body: JSONObject): WriteResult {
        val (status, text) = try {
            transport(method, "$root$path", body.toString(), token.ifBlank { null })
        } catch (error: Exception) {
            return WriteResult(ok = false, conflict = false, revision = -1, code = error.message ?: "network")
        }
        if (status in 200..299) {
            val json = runCatching { JSONObject(text) }.getOrNull() ?: return WriteResult(false, false, -1, "malformed json")
            val revision = json.optJSONObject("draft")?.optInt("revision", -1) ?: -1
            return WriteResult(ok = true, conflict = false, revision = revision, code = null)
        }
        val code = errorCodeOf(text)
        return WriteResult(
            ok = false,
            conflict = status == HttpURLConnection.HTTP_CONFLICT || code == "REVISION_CONFLICT",
            revision = -1,
            code = code ?: "HTTP $status",
        )
    }

    /** Ask the server to render the document; binary formats arrive base64-wrapped. */
    fun export(meetingId: String, format: String): ByteArray {
        val body = JSONObject().put("format", format).toString()
        val payload = request("POST", ApiContract.MEETING_EXPORTS.replace("{id}", meetingId), body)
        val encoded = payload.optString("content_base64")
        if (encoded.isNotBlank()) return android.util.Base64.decode(encoded, android.util.Base64.DEFAULT)
        return payload.optString("content").toByteArray(Charsets.UTF_8)
    }

    private fun request(method: String, path: String, body: String?): JSONObject {
        val (code, text) = try {
            transport(method, "$root$path", body, token.ifBlank { null })
        } catch (error: Exception) {
            throw MinutesUnavailable(error.message ?: "network")
        }
        if (code == HttpURLConnection.HTTP_UNAVAILABLE || code == HttpURLConnection.HTTP_BAD_GATEWAY) {
            throw MinutesUnavailable(OFFLINE)
        }
        if (code < 200 || code > 299) {
            throw MinutesUnavailable("$method $path -> HTTP $code ${errorCodeOf(text) ?: "error"}")
        }
        return runCatching { JSONObject(text) }.getOrElse { throw MinutesUnavailable("malformed json") }
    }

    private fun errorCodeOf(body: String): String? =
        runCatching { JSONObject(body).optJSONObject("error")?.optString("code")?.takeIf { it.isNotBlank() } }.getOrNull()

    class MinutesUnavailable(message: String) : Exception(message)

    companion object {
        const val MISSING = "ثبت نشده"
        const val OFFLINE = "offline"
    }
}

private fun openCall(method: String, url: String, body: String?, token: String?): Pair<Int, String> {
    val connection = (java.net.URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = method
        connectTimeout = 15000
        readTimeout = 120000
        setRequestProperty("Accept", "application/json")
        token?.let { setRequestProperty("Authorization", "Bearer $it") }
        if (body != null) {
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }
    }
    val code = connection.responseCode
    val stream = if (code in 200..299) connection.inputStream else connection.errorStream
    val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
    connection.disconnect()
    return code to text
}
