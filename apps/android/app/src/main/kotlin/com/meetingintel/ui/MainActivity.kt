package com.meetingintel.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.meetingintel.R
import com.meetingintel.audio.CaptureQueue
import com.meetingintel.audio.RecordingService
import com.meetingintel.data.MeetingIntelDatabase
import com.meetingintel.net.MinutesClient
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Minimal recorder console (Compose). The whole point of this screen is honest state:
 * permission state, queue depth and coverage are shown, and a capture failure is surfaced
 * instead of being swallowed. Nothing here processes audio — capture lives in
 * [RecordingService] so it survives the activity being destroyed.
 */
class MainActivity : ComponentActivity() {

    private val requestPermissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        if (grants.values.all { it }) pendingTitle?.let { startRecording(it) }
        else Toast.makeText(this, R.string.perm_mic_needed, Toast.LENGTH_LONG).show()
    }

    private var pendingTitle: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { App() }
    }

    private fun hasMic(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    fun requestAndStart(title: String) {
        val needed = buildList {
            add(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (hasMic() && (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                    PackageManager.PERMISSION_GRANTED)
        ) {
            startRecording(title)
            return
        }
        pendingTitle = title
        requestPermissions.launch(needed.toTypedArray())
    }

    private fun startRecording(title: String) {
        RecordingService.start(this, title)
    }

    fun stopRecording() = RecordingService.stop(this)
}

@androidx.compose.runtime.Composable
private fun App() {
    val context = LocalContext.current
    var title by remember { mutableStateOf("") }
    var companionUrl by remember { mutableStateOf("http://127.0.0.1:8787") }
    var token by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("idle") }
    var pending by remember { mutableStateOf(0) }
    var coverage by remember { mutableStateOf<Double?>(null) }
    var tab by remember { mutableStateOf(TAB_CAPTURE) }

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column(
                modifier = Modifier.padding(20.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (tab == TAB_CAPTURE) {
                        Button(onClick = { tab = TAB_CAPTURE }) { Text(stringResource(R.string.tab_capture)) }
                        OutlinedButton(onClick = { tab = TAB_MINUTES }) { Text(stringResource(R.string.tab_minutes)) }
                    } else {
                        OutlinedButton(onClick = { tab = TAB_CAPTURE }) { Text(stringResource(R.string.tab_capture)) }
                        Button(onClick = { tab = TAB_MINUTES }) { Text(stringResource(R.string.tab_minutes)) }
                    }
                }
                if (tab == TAB_MINUTES) {
                    MinutesPanel(companionUrl, token)
                    return@Column
                }
                Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineSmall)
                Text(
                    stringResource(R.string.consent_notice),
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Start,
                )
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text(stringResource(R.string.start_capture)) },
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        (context as? MainActivity)?.requestAndStart(title.ifBlank { "Session" })
                        status = "recording"
                    }) { Text(stringResource(R.string.start_capture)) }
                    OutlinedButton(onClick = {
                        (context as? MainActivity)?.stopRecording()
                        status = "finalizing"
                    }) { Text(stringResource(R.string.stop_capture)) }
                }
                OutlinedTextField(
                    value = companionUrl,
                    onValueChange = { companionUrl = it },
                    label = { Text(stringResource(R.string.companion_url)) },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = token,
                    onValueChange = { token = it },
                    label = { Text(stringResource(R.string.companion_token)) },
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(onClick = {
                    CoroutineScope(Dispatchers.IO).launch {
                        val trackId = trackIdOfLatest(context)
                        val report = runCatching {
                            com.meetingintel.net.SyncEngine(context, companionUrl, token).drain(trackId)
                        }
                        val localCoverage = runCatching {
                            MeetingIntelDatabase.get(context).coverage().coverageRatio(trackId)
                        }.getOrNull()
                        val queued = runCatching {
                            CaptureQueue(File(context.filesDir, "queue")).pending(trackId).size
                        }.getOrDefault(0)
                        withContext(Dispatchers.Main) {
                            status = report.getOrNull()
                                ?.let { "sent ${it.sent}, ${it.stopped ?: "done"}" }
                                ?: "sync failed: ${report.exceptionOrNull()?.message}"
                            coverage = localCoverage
                            pending = queued
                        }
                    }
                }) { Text(stringResource(R.string.btn_reconnect)) }

                Text("status: $status")
                Text("${stringResource(R.string.queue_pending)}: $pending")
                Text("${stringResource(R.string.coverage)}: ${coverage?.times(100)?.let { it.round1() } ?: "—"}")
            }
        }
    }
}

private fun Double.round1(): String = "%.1f%%".format(this)

/** Newline-separated textarea input -> trimmed, non-empty list (never an empty name). */
private fun lineList(value: String): List<String> =
    value.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()

/** Read back a draft name list that the client copied off the response's draft block. */
private fun draftNames(document: org.json.JSONObject, key: String): String {
    val array = document.optJSONArray(key) ?: return ""
    val out = StringBuilder()
    for (i in 0 until array.length()) {
        val name = array.optString(i)
        if (name.isNotBlank()) {
            if (out.isNotEmpty()) out.append('\n')
            out.append(name)
        }
    }
    return out.toString()
}

private const val TAB_CAPTURE = "capture"
private const val TAB_MINUTES = "minutes"

/**
 * The minutes tab. It renders exactly what `GET /v1/meetings/{id}/minutes` returned — the
 * server's Persian section titles, in the server's order — so a template change reaches the
 * phone without touching this file. Offline is reported as offline; nothing is invented here.
 */
@androidx.compose.runtime.Composable
private fun MinutesPanel(companionUrl: String, token: String) {
    val context = LocalContext.current
    // stringResource() must be called in the composable body, never inside remember { } or a
    // coroutine; kotlinc rejects both and CI proved it (run 52644301768).
    val loadingText = stringResource(R.string.minutes_loading)
    val noMeetingText = stringResource(R.string.minutes_no_meeting)
    val unavailableText = stringResource(R.string.minutes_unavailable)
    val gapText = stringResource(R.string.gap_warning)
    val savedText = stringResource(R.string.minutes_saved)
    val conflictText = stringResource(R.string.minutes_conflict)
    val needNameText = stringResource(R.string.minutes_need_name)
    val needMeetingText = stringResource(R.string.minutes_need_meeting)
    val presentLabel = stringResource(R.string.minutes_present)
    val absentLabel = stringResource(R.string.minutes_absent)
    val signerLabel = stringResource(R.string.minutes_signer)
    val saveAttendanceLabel = stringResource(R.string.btn_save_attendance)
    val signChairLabel = stringResource(R.string.btn_sign_chair)
    val signSecretaryLabel = stringResource(R.string.btn_sign_secretary)
    val btnUnsignLabel = stringResource(R.string.btn_unsign)
    val unsignUnknownText = stringResource(R.string.minutes_unsign_unknown)
    var meetingId by remember { mutableStateOf<String?>(null) }
    var headline by remember { mutableStateOf("") }
    var sections by remember { mutableStateOf<List<MinutesClient.Section>>(emptyList()) }
    var message by remember { mutableStateOf(loadingText) }
    var gap by remember { mutableStateOf(false) }
    var revision by remember { mutableStateOf(0) }
    var presentText by remember { mutableStateOf("") }
    var absentText by remember { mutableStateOf("") }
    var signer by remember { mutableStateOf("") }
    var signedChair by remember { mutableStateOf("") }
    var signedSecretary by remember { mutableStateOf("") }
    var pendingSignatures by remember { mutableStateOf("") }

    Button(onClick = {
        message = loadingText
        CoroutineScope(Dispatchers.IO).launch {
            val id = meetingId ?: runCatching {
                MeetingIntelDatabase.get(context).meetings().latestId()
            }.getOrNull()
            if (id == null) {
                withContext(Dispatchers.Main) { message = noMeetingText }
                return@launch
            }
            val result = runCatching { MinutesClient(companionUrl, token).fetch(id) }
            withContext(Dispatchers.Main) {
                val minutes = result.getOrNull()
                if (minutes == null) {
                    message = "$unavailableText: ${result.exceptionOrNull()?.message}"
                    sections = emptyList()
                    headline = ""
                    gap = false
                } else {
                    meetingId = id
                    headline = minutes.subject
                    sections = minutes.sections
                    gap = minutes.flagged
                    revision = minutes.revision
                    presentText = draftNames(minutes.document, "draft_present")
                    absentText = draftNames(minutes.document, "draft_absent")
                    signedChair = minutes.document.optString("draft_chair")
                    signedSecretary = minutes.document.optString("draft_secretary")
                    pendingSignatures = pendingOf(minutes.document)
                    message = "${minutes.documentNoFa} · ${minutes.jalaliLong} · ${minutes.duration}"
                }
            }
        }
    }) { Text(stringResource(R.string.btn_minutes_refresh)) }

    OutlinedTextField(
        value = presentText,
        onValueChange = { presentText = it },
        label = { Text(presentLabel) },
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        value = absentText,
        onValueChange = { absentText = it },
        label = { Text(absentLabel) },
        modifier = Modifier.fillMaxWidth(),
    )
    OutlinedTextField(
        value = signer,
        onValueChange = { signer = it },
        label = { Text(signerLabel) },
        modifier = Modifier.fillMaxWidth(),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = {
            val id = meetingId
            val present = lineList(presentText)
            val absent = lineList(absentText)
            val current = revision
            if (id == null) {
                message = needMeetingText
            } else {
                message = loadingText
                CoroutineScope(Dispatchers.IO).launch {
                    val result = runCatching { MinutesClient(companionUrl, token).saveAttendance(id, present, absent, current) }
                    withContext(Dispatchers.Main) {
                        val write = result.getOrNull()
                        message = when {
                            write == null -> "$unavailableText: ${result.exceptionOrNull()?.message}"
                            write.conflict -> conflictText
                            write.ok -> "$savedText · rev ${write.revision}"
                            else -> "${write.code ?: "error"}"
                        }
                        if (write != null && write.revision >= 0) revision = write.revision
                    }
                }
            }
        }) { Text(saveAttendanceLabel) }
        Button(onClick = {
            val id = meetingId
            val name = signer.trim()
            val current = revision
            if (id == null) {
                message = needMeetingText
            } else if (name.isEmpty()) {
                message = needNameText
            } else {
                message = loadingText
                CoroutineScope(Dispatchers.IO).launch {
                    val result = runCatching { MinutesClient(companionUrl, token).approve(id, "chair", name, false, current) }
                    withContext(Dispatchers.Main) {
                        val write = result.getOrNull()
                        message = when {
                            write == null -> "$unavailableText: ${result.exceptionOrNull()?.message}"
                            write.conflict -> conflictText
                            write.ok -> "$savedText · rev ${write.revision}"
                            else -> "${write.code ?: "error"}"
                        }
                        if (write != null && write.revision >= 0) revision = write.revision
                    }
                }
            }
        }) { Text(signChairLabel) }
        OutlinedButton(onClick = {
            val id = meetingId
            val name = signer.trim()
            val current = revision
            if (id == null) {
                message = needMeetingText
            } else if (name.isEmpty()) {
                message = needNameText
            } else {
                message = loadingText
                CoroutineScope(Dispatchers.IO).launch {
                    val result = runCatching { MinutesClient(companionUrl, token).approve(id, "secretary", name, false, current) }
                    withContext(Dispatchers.Main) {
                        val write = result.getOrNull()
                        message = when {
                            write == null -> "$unavailableText: ${result.exceptionOrNull()?.message}"
                            write.conflict -> conflictText
                            write.ok -> "$savedText · rev ${write.revision}"
                            else -> "${write.code ?: "error"}"
                        }
                        if (write != null && write.revision >= 0) revision = write.revision
                    }
                }
            }
        }) { Text(signSecretaryLabel) }
        OutlinedButton(onClick = {
            val id = meetingId
            val name = signer.trim()
            val role = when {
                name.isNotBlank() && name.equals(signedChair, ignoreCase = true) -> "chair"
                name.isNotBlank() && name.equals(signedSecretary, ignoreCase = true) -> "secretary"
                else -> null
            }
            val current = revision
            if (id == null) {
                message = needMeetingText
            } else if (role == null) {
                message = unsignUnknownText
            } else {
                message = loadingText
                CoroutineScope(Dispatchers.IO).launch {
                    val result = runCatching { MinutesClient(companionUrl, token).approve(id, role, name, true, current) }
                    withContext(Dispatchers.Main) {
                        val write = result.getOrNull()
                        message = when {
                            write == null -> "$unavailableText: ${result.exceptionOrNull()?.message}"
                            write.conflict -> conflictText
                            write.ok -> "$savedText · rev ${write.revision}"
                            else -> "${write.code ?: "error"}"
                        }
                        if (write != null && write.revision >= 0) revision = write.revision
                    }
                }
            }
        }) { Text(btnUnsignLabel) }
    }

    if (headline.isNotBlank()) {
        Text(headline, style = MaterialTheme.typography.titleMedium)
    }
    Text(message, style = MaterialTheme.typography.bodySmall)
    if (pendingSignatures.isNotBlank()) {
        Text(
            stringResource(R.string.minutes_pending, pendingSignatures),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
        )
    }
    if (gap) {
        Text(gapText, style = MaterialTheme.typography.bodySmall)
    }
    sections.forEach { section ->
        Text(section.title, style = MaterialTheme.typography.titleSmall)
        section.lines.forEach { line ->
            Text(line, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Start)
        }
    }
}

/** Roles that still owe a signature, read from the server-built document (never guessed here). */
private fun pendingOf(document: org.json.JSONObject): String {
    val names = document.optJSONObject("approval")?.optJSONArray("pending_signatures") ?: return ""
    return (0 until names.length()).joinToString("، ") { names.getString(it) }
}

/** Newest track id from the local store; the durable queue is keyed by track. */
private suspend fun trackIdOfLatest(context: Context): String = withContext(Dispatchers.IO) {
    runCatching { MeetingIntelDatabase.get(context).tracks().latestId() }.getOrNull()
        ?: File(context.filesDir, "queue/tracks").listFiles()?.maxByOrNull { it.lastModified() }?.name
        ?: "track-local"
}
