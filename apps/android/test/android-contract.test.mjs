import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const repo = path.resolve(app, '../..');
const src = path.join(app, 'app/src/main');

const read = (rel) => readFileSync(path.join(app, rel), 'utf8');
const kt = (pkg, name) => readFileSync(path.join(src, 'kotlin/com/meetingintel', pkg, name), 'utf8');

/**
 * No Android SDK exists in CI, so the mobile client is verified as source contracts:
 * the manifest, Gradle config, Room schema and HTTP layer must encode the rules from
 * AI-Meeting-Master-Plan.md, and the paths they call must really exist in the API.
 * Real instrumented/unit runs (`./gradlew test`) happen on a machine with the SDK —
 * docs/BUILD-ANDROID.md.
 */

test('gradle project layout is complete and pinned', () => {
  for (const file of ['settings.gradle.kts', 'build.gradle.kts', 'gradle.properties', 'app/build.gradle.kts']) {
    assert.ok(existsSync(path.join(app, file)), `missing ${file}`);
  }
  const appGradle = read('app/build.gradle.kts');
  assert.match(appGradle, /minSdk = 26/);
  assert.match(appGradle, /targetSdk = 35/);
  assert.match(appGradle, /compileSdk = 35/);
  assert.match(appGradle, /id\("com.android.application"\)/);
  assert.match(appGradle, /androidx\.room:room-runtime/);
  assert.match(appGradle, /org.jetbrains.kotlinx:kotlinx-coroutines-android/);
  assert.match(appGradle, /isMinifyEnabled = true/, 'release must be minified');
  assert.match(appGradle, /resourceConfigurations \+= listOf\("fa", "en"\)/, 'fa + en must ship');
});

test('manifest declares only the permissions the feature set needs', () => {
  const manifest = read('app/src/main/AndroidManifest.xml');
  for (const permission of [
    'android.permission.RECORD_AUDIO',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.INTERNET',
  ]) {
    assert.ok(manifest.includes(permission), `missing permission ${permission}`);
  }
  // things this product must NOT ask for
  for (const forbidden of ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'QUERY_ALL_PACKAGES', 'READ_CONTACTS', 'CAMERA']) {
    assert.ok(!manifest.includes(forbidden), `unexpected permission ${forbidden}`);
  }
  assert.match(manifest, /android:allowBackup="false"/, 'backups could leak meeting audio');
  assert.match(manifest, /android:supportsRtl="true"/, 'Persian UI is RTL');
  assert.match(manifest, /android:exported="false"/, 'services must not be exported');
  assert.match(manifest, /networkSecurityConfig="@xml\/network_security_config"/);
});

test('services use the right foreground service types', () => {
  const manifest = read('app/src/main/AndroidManifest.xml');
  assert.match(manifest, /RecordingService"[\s\S]*?foregroundServiceType="microphone"/);
  assert.match(manifest, /SystemAudioService"[\s\S]*?foregroundServiceType="mediaProjection"/);
  const recording = kt('audio', 'RecordingService.kt');
  assert.match(recording, /FOREGROUND_SERVICE_TYPE_MICROPHONE/, 'must startForeground with the mic type');
  assert.match(recording, /CHANNEL_ID = "recording"/);
  assert.match(recording, /setOngoing\(true\)/, 'the recording notification is the consent signal');
  assert.match(recording, /startForegroundService/);
});

test('system audio capture requires a projection and never fakes it', () => {
  const system = kt('audio', 'SystemAudioService.kt');
  assert.match(system, /AudioPlaybackCaptureConfiguration/);
  assert.match(system, /Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.Q/, 'API 29 gate is mandatory');
  assert.match(system, /getMediaProjection/);
  assert.match(system, /stopSelf/, 'no token -> no capture');
  assert.match(system, /FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION/);
});

test('chunking follows the 5-15 second capture rule', () => {
  const recording = kt('audio', 'RecordingService.kt');
  const chunk = Number(/const val CHUNK_SECONDS = (\d+)/.exec(recording)[1]);
  assert.ok(chunk >= 5 && chunk <= 15, `CHUNK_SECONDS ${chunk} outside 5..15`);
  assert.match(recording, /MIN_CHUNK_SECONDS = 5/);
  assert.match(recording, /MAX_CHUNK_SECONDS = 15/);
  assert.match(recording, /SAMPLE_RATE = 16_000/);
  assert.match(recording, /CHANNEL_COUNT = 1/, 'the STT derivative is 16 kHz mono');
});

test('the mobile queue is durable in the same way as the desktop queue', () => {
  const queue = kt('audio', 'CaptureQueue.kt');
  assert.match(queue, /\.part/, 'temp file before rename');
  assert.match(queue, /fd\.sync\(\)/, 'fsync before rename');
  assert.match(queue, /renameTo/, 'atomic rename');
  assert.match(queue, /SHA-256/, 'per-chunk checksum');
  assert.match(queue, /journal\.ndjson/, 'append-only journal');
  assert.match(queue, /QueueFullException/, 'backpressure instead of dropping audio');
  assert.match(queue, /LowDiskException/, 'free-space floor instead of silent failure');
  assert.match(queue, /sweepPartialFiles/, 'crash leftovers are cleaned up');
  assert.match(queue, /fun recover\(trackId: String\)/, 'resume after process death');
});

test('coverage uses the shared status tags and gaps are explicit', () => {
  const entities = kt('data', 'Entities.kt');
  assert.match(entities, /"silence_verified"/);
  assert.match(entities, /"capture_gap"/);
  assert.match(entities, /"non_speech"/);
  const recording = kt('audio', 'RecordingService.kt');
  assert.match(recording, /"silence_verified" else "speech"/, 'VAD writes verified silence, not guesses');
  assert.match(recording, /getString\(R\.string\.gap_warning\)/, 'a stall is surfaced to the user');
});

test('room columns mirror the shared contract field names', () => {
  const entities = kt('data', 'Entities.kt');
  const required = {
    MeetingRow: ['id', 'workspace_id', 'title', 'started_at', 'timezone', 'status', 'mode', 'revision', 'consent_state', 'duration_ms'],
    AudioTrackRow: ['id', 'meeting_id', 'source', 'codec', 'sample_rate', 'channels', 'uri', 'duration_ms'],
    AudioChunkRow: ['id', 'track_id', 'seq', 'start_sample', 'end_sample', 'hash', 'uri', 'status', 'byte_length'],
    CoverageSpanRow: ['id', 'track_id', 'start_ms', 'end_ms', 'status', 'reason'],
    SegmentRow: ['id', 'revision_id', 'track_id', 'speaker_id', 'start_ms', 'end_ms', 'text', 'language', 'confidence', 'flags', 'etag'],
    ActionItemRow: ['id', 'meeting_id', 'description', 'due_at', 'due_date_raw', 'status', 'evidence', 'verification', 'inferred'],
  };
  for (const [row, columns] of Object.entries(required)) {
    const body = new RegExp(`class ${row}\\(([\\s\\S]*?)\\) \\{`).exec(entities);
    assert.ok(body, `missing ${row}`);
    for (const column of columns) {
      assert.ok(
        body[1].includes(`name = "${column}"`),
        `${row} must expose a column named '${column}'`,
      );
    }
  }
  assert.match(entities, /Index\(value = \["track_id", "seq"\], unique = true\)/, 'chunk seq is unique per track');
});

test('etags and logical delete are part of the local schema', () => {
  const db = kt('data', 'MeetingIntelDatabase.kt');
  assert.match(db, /UPDATE segment SET text = :text, etag = etag \+ 1 WHERE id = :id AND etag = :etag/, 'optimistic edit');
  assert.match(db, /suspend fun purge\(id: String\)/, 'hard delete is explicit');
  assert.match(db, /softClose/, 'logical delete first');
  assert.match(db, /missingSeqs/, 'gap detector reads the queue, not hope');
});

test('sync calls only endpoints that exist in the API contract', () => {
  const openapi = JSON.parse(readFileSync(path.join(repo, 'services/api/openapi.json'), 'utf8'));
  const contract = kt('net', 'ApiContract.kt');
  const paths = Object.keys(openapi.paths);
  const declared = [...contract.matchAll(/const val (?!API_PREFIX)\w+ = "(\$API_PREFIX[^"]*|\/[^"]*)"/g)]
    .map((m) => m[1].replace('$API_PREFIX', '/v1'))
    .filter((value) => value.startsWith('/'));
  assert.ok(declared.length >= 12, `expected the contract table to list endpoints, got ${declared.length}`);
  for (const value of declared) {
    const normalized = value.replace(/\{id\}|\{seq\}/g, '{}');
    const matched = paths.some((p) => p.replace(/\{[^}]+\}/g, '{}') === normalized);
    assert.ok(matched, `ApiContract path ${value} does not exist in openapi.json`);
  }
  // error codes must exist too (the client branches on them for retry)
  const errors = readFileSync(path.join(repo, 'services/api/src/errors.ts'), 'utf8');
  const declaredCodes = [...contract.matchAll(/"(AUTH_REQUIRED|VALIDATION_FAILED|[A-Z_]{4,})"/g)].map((m) => m[1]);
  for (const code of declaredCodes) {
    assert.ok(errors.includes(`'${code}'`), `error code ${code} is not part of the API`);
  }
  const stages = [...contract.matchAll(/"stt"|"minutes"|"diarization"|"qa"|"stitch"|"export"/g)].map((m) => m[0].replace(/"/g, ''));
  const pipeline = readFileSync(path.join(repo, 'services/api/src/pipeline.ts'), 'utf8');
  for (const stage of stages) {
    assert.ok(pipeline.includes(`'${stage}'`) || openapi.raw?.includes(`"${stage}"`), `stage ${stage} missing in API`);
  }
});

test('the sync client authenticates, deduplicates and stops on failure', () => {
  const sync = kt('net', 'SyncEngine.kt');
  assert.match(sync, /HEADER_AUTHORIZATION, "Bearer \$token"/);
  assert.match(sync, /HEADER_IDEMPOTENCY, chunk\.hash/, 'the content hash is the idempotency key');
  assert.match(sync, /SsrfGuard\.validate/);
  assert.match(sync, /markFlushed/, 'a chunk is removed only after the server accepted it');
  assert.match(sync, /break/, 'the batch stops at the first failure so ordering survives');
  assert.match(sync, /RETRYABLE_ERRORS/, 'retry policy comes from the shared error codes');
  assert.match(sync, /payload_base64/);
  assert.doesNotMatch(sync, /Log\.[diwe]\(.*token/, 'the token must never be logged');
});

test('ssrf guard restricts cleartext to loopback', () => {
  const guard = kt('net', 'SsrfGuard.kt');
  assert.match(guard, /"http", "https"/);
  assert.match(guard, /credentials in the URL are not allowed/);
  assert.match(guard, /127\.0\.0\.1/);
  assert.match(guard, /isSiteLocalAddress|isLoopbackAddress/);
  const xml = read('app/src/main/res/xml/network_security_config.xml');
  assert.match(xml, /cleartextTrafficPermitted="false"/, 'cleartext off by default');
  assert.match(xml, /<domain includeSubdomains="false">127\.0\.0\.1<\/domain>/);
  assert.ok(!/cleartextTrafficPermitted="true"\s*>\s*<base-config/.test(xml));
});

test('backup rules keep meeting data on the device', () => {
  for (const file of ['backup_rules.xml', 'data_extraction_rules.xml']) {
    const xml = read(`app/src/main/res/xml/${file}`);
    assert.match(xml, /exclude domain="database" path="meeting-intel\.db"/);
    assert.match(xml, /exclude domain="file" path="queue"/);
  }
});

test('compose compiler plugin is applied because kotlin 2.0 requires it', () => {
  const app = read('app/build.gradle.kts');
  const root = read('build.gradle.kts');
  assert.match(app, /buildFeatures\s*\{[^}]*compose = true/s, 'the UI is Compose');
  // CI run 52374288306: "Starting in Kotlin 2.0, the Compose Compiler Gradle plugin is
  // required when compose is enabled" - the plugin must be applied, not implied by AGP.
  assert.match(app, /id\("org\.jetbrains\.kotlin\.plugin\.compose"\)/, 'compose compiler plugin must be applied');
  // artifact is `compose-compiler-gradle-plugin`; CI run 52375398321 proved the longer
  // name does not exist in google()/mavenCentral() ("Could not find ...").
  assert.match(root, /classpath\("org\.jetbrains\.kotlin:compose-compiler-gradle-plugin:2\.0\.20"\)/, 'plugin must be on the buildscript classpath at the Kotlin version');
  assert.doesNotMatch(root, /compose-compiler-plugin-gradle-plugin/, 'no such artifact exists on Maven Central');
  const version = /classpath\("org\.jetbrains\.kotlin:kotlin-gradle-plugin:([\d.]+)"\)/.exec(root)[1];
  const composeVersion = /compose-compiler-gradle-plugin:([\d.]+)"/.exec(root)[1];
  assert.equal(composeVersion, version, 'compose compiler plugin version must equal the Kotlin version');
  assert.doesNotMatch(app, /kotlinCompilerExtensionVersion\s*=/, 'AGP-managed compose compiler version is obsolete with the Kotlin plugin');
});

test('native build is opt-in and the gradle DSL is real (CI has no NDK requirement)', () => {
  const gradle = read('app/build.gradle.kts');
  // regression: CI run 52372139548 failed configuration on `file = bridge` inside cmake {}
  assert.doesNotMatch(gradle, /^\s*file\s*=/m, 'cmake block has no `file =` property');
  assert.match(gradle, /path = file\("src\/main\/cpp\/CMakeLists\.txt"\)/, 'AGP CmakeOptions uses `path`');
  assert.match(gradle, /providers\.environmentVariable\("MI_ANDROID_NATIVE"\)\.orNull == "1"/, 'native bridge must be opt-in');
  assert.match(gradle, /externalNativeBuild\s*\{\s*cmake\s*\{/, 'externalNativeBuild.cmake shape');
});

test('local stt is opt-in and honestly reported', () => {
  const stt = kt('stt', 'WhisperNative.kt');
  assert.match(stt, /System\.loadLibrary\("meetingintel_whisper"\)/);
  assert.match(stt, /external fun nativeTranscribe/);
  assert.match(stt, /licenseIsAutoDownloadable/);
  assert.match(stt, /isVerified\(\)/, 'model hash must match before use');
  assert.match(stt, /SttResult\.Unavailable/);
  assert.match(stt, /runCatching \{ ensureLibrary\(\); nativeAvailable\(\) \}\.getOrDefault\(false\)/, 'a missing .so must mean unavailable, not a crash');
  assert.match(stt, /CONFIDENCE_REVIEW_THRESHOLD = 0\.7/);
  const cmake = read('app/src/main/cpp/CMakeLists.txt');
  assert.match(cmake, /MI_HAS_WHISPER/, 'the engine is compiled only when whisper.cpp is present');
  assert.match(cmake, /stub/, 'a missing engine must still build, and say so');
});

test('strings exist in both fa and en so the UI never falls back silently', () => {
  const fa = read('app/src/main/res/values/strings.xml');
  const en = readFileSync(path.join(src, 'res/values-en/strings.xml'), 'utf8');
  const keys = (xml) => [...xml.matchAll(/<string name="([^"]+)"/g)].map((m) => m[1]).filter((k) => k !== 'app_name');
  const faKeys = keys(fa);
  const enKeys = keys(en);
  assert.ok(faKeys.length >= 15, 'expected a translated recorder UI');
  for (const key of faKeys) assert.ok(enKeys.includes(key), `missing EN translation for ${key}`);
  for (const key of enKeys) assert.ok(faKeys.includes(key), `missing FA translation for ${key}`);
});

test('kotlin unit tests cover the risky paths', () => {
  const tests = ['net/SsrfGuardTest.kt', 'audio/CaptureQueueTest.kt', 'data/EntitiesContractTest.kt', 'stt/WhisperNativeTest.kt'];
  for (const file of tests) {
    const body = read(`app/src/test/kotlin/com/meetingintel/${file}`);
    assert.match(body, /@Test/, `${file} has no tests`);
    assert.ok((body.match(/@Test/g) || []).length >= 3, `${file} must cover more than the happy path`);
  }
});

test('the launcher icon set is real brand artwork, not a vector placeholder', () => {
  // `npm run brand` derives every density from brand/app-icon-master.png; the adaptive XML must
  // point at those PNGs (a generic vector shipped once and made the app look template-made).
  const densities = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
  for (const density of densities) {
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
      const file = `app/src/main/res/mipmap-${density}/${name}`;
      assert.ok(existsSync(path.join(app, file)), `missing ${file}`);
      assert.ok(statSync(path.join(app, file)).size > 1024, `${file} is suspiciously small`);
    }
  }
  const adaptive = read('app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml');
  assert.match(adaptive, /<foreground android:drawable="@mipmap\/ic_launcher_foreground" \/>/);
  assert.match(adaptive, /<background android:drawable="@color\/ic_launcher_background" \/>/);
  assert.match(adaptive, /<monochrome/, 'themed icons need a monochrome layer');
  assert.ok(existsSync(path.join(app, 'app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml')));
  const manifest = read('app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
});

test('the minutes client renders the server template instead of re-implementing it', () => {
  const client = kt('net', 'MinutesClient.kt');
  // It must go through the shared contract constants, not hand-written URLs.
  assert.match(client, /ApiContract\.MEETING_MINUTES\.replace\("\{id\}", meetingId\)/);
  assert.match(client, /ApiContract\.MEETING_EXPORTS\.replace\("\{id\}", meetingId\)/);
  assert.match(client, /optString\("template_version"\)/);
  assert.match(client, /optString\("title_fa"\)/, 'section titles come from the server spec');
  assert.match(client, /optString\("document_no_fa"\)/, 'the Persian document number is server-derived');
  // No duplicated calendar math on the phone: the Jalali value is read, never computed.
  assert.doesNotMatch(client, /fun jalali|PersianCalendar|toJalali/, 'the phone must not re-derive the Jalali date');
  assert.doesNotMatch(client, /Duration\.ofMillis\(.*\)\.toHours/, 'durations come from the server wording');
  // Every unverifiable field prints the same sentinel the template uses.
  assert.match(client, /const val MISSING = "ثبت نشده"/);
  // The capture ledger is surfaced, not hidden behind a green dot.
  assert.match(client, /"qa"/);
  assert.match(client, /شکاف/);
  assert.match(client, /summary_source/, 'an extractive summary must stay labelled as one');
  // section ۱۱ is drawn from the server's approval block, never from a local timestamp
  assert.match(client, /optJSONObject\("approval"\)/);
  assert.match(client, /"تأیید رئیس جلسه: /);
  assert.match(client, /"زمان تأیید: /);
  // Offline is an explicit state; binary exports stay base64 as the API sends them.
  assert.match(client, /HTTP_UNAVAILABLE|HTTP_BAD_GATEWAY/);
  assert.match(client, /content_base64/);
  assert.match(client, /android\.util\.Base64\.decode/);
  // No clearingertext traffic: the class documents that it uses the same OkHttp client rules.
  assert.doesNotMatch(client, /clearTextTrafficPermitted|http:\/\/[^"]*"\s*\+\s*"\/v1/);
});

test('the android minutes tab is Persian-first and shares the recorder strings', () => {
  const ui = read('app/src/main/kotlin/com/meetingintel/ui/MainActivity.kt');
  assert.match(ui, /MinutesClient\(companionUrl, token\)\.fetch\(/);
  assert.match(ui, /TAB_MINUTES/);
  assert.match(ui, /minutes\.sections/, 'sections are drawn from the response');
  assert.match(ui, /minutes\.flagged/, 'a capture gap has to be visible on the phone');
  assert.match(ui, /meetings\(\)\.latestId\(\)/);
  // Composable APIs must not be called from a non-composable lambda. kotlinc proved this on
  // run 52644301768: `remember { mutableStateOf(stringResource(...)) }` fails compile with
  // "@Composable invocations can only happen from the context of a @Composable function".
  // Brace-match every remember { / launch { block and reject composable calls inside them.
  const balanced = (src, openIdx) => {
    let depth = 0;
    for (let i = openIdx; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(openIdx, i + 1);
      }
    }
    return src.slice(openIdx);
  };
  const offenders = [];
  for (const match of ui.matchAll(/\b(remember|launch)\s*\{/g)) {
    const body = balanced(ui, ui.indexOf('{', match.index));
    if (/stringResource\s*\(/.test(body)) offenders.push(`remember/launch -> stringResource: ${body.slice(0, 70)}`);
    if (/\bText\s*\(/.test(body)) offenders.push(`remember/launch -> Text(): ${body.slice(0, 70)}`);
  }
  assert.deepEqual(offenders, [], offenders.join(' || '));
  // kotlinc proved (run 52644301768) that stringResource() inside remember { } is an error, so the
  // minutes strings must be hoisted into the composable body and reused by the coroutine.
  assert.match(ui, /val loadingText = stringResource\(R\.string\.minutes_loading\)/);
  assert.match(ui, /mutableStateOf\(loadingText\)/, 'the hoisted string feeds the state');
  const fa = read('app/src/main/res/values/strings.xml');
  for (const key of ['tab_minutes', 'btn_minutes_refresh', 'minutes_loading', 'minutes_unavailable', 'minutes_no_meeting']) {
    assert.ok(fa.includes(`name="${key}"`), `missing FA string ${key}`);
  }
  assert.match(fa, /<string name="tab_minutes">صورت‌جلسه<\/string>/);
});

test('MeetingDao exposes the newest meeting for the minutes screen', () => {
  const db = read('app/src/main/kotlin/com/meetingintel/data/MeetingIntelDatabase.kt');
  assert.match(db, /SELECT id FROM meeting ORDER BY started_at DESC LIMIT 1/);
  assert.match(db, /suspend fun latestId\(\): String\?/);
});

test('every suspend call in the Android UI sits inside a coroutine (kotlinc run 52650825843)', () => {
  const ui = read('app/src/main/kotlin/com/meetingintel/ui/MainActivity.kt');
  // CI proved that a `withContext(...)` written straight into an onClick lambda fails compile with
  // "Suspend function ... should be called only from a coroutine or another suspend function".
  // Map every launch { } range and require each withContext/first-block suspend use to be inside one.
  const ranges = [];
  for (const match of ui.matchAll(/\blaunch \{/g)) {
    let depth = 0;
    let i = ui.indexOf('{', match.index);
    const start = i;
    for (; i < ui.length; i += 1) {
      if (ui[i] === '{') depth += 1;
      else if (ui[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    ranges.push([start, i]);
  }
  assert.ok(ranges.length >= 6, `expected the coroutine blocks, found ${ranges.length}`);
  const offenders = [];
  for (const match of ui.matchAll(/\bwithContext\s*\(/g)) {
    const insideCoroutine = ranges.some(([a, b]) => match.index > a && match.index < b);
    // `private suspend fun f(...): String = withContext(IO) { ... }` is an expression body: legal,
    // because the enclosing function is itself suspend.
    const before = ui.slice(Math.max(0, match.index - 160), match.index);
    const expressionBody = /suspend fun [\w.]+\([^)]*\)[^{};=]*=[\s]*$/.test(before);
    if (!insideCoroutine && !expressionBody) {
      offenders.push(ui.slice(match.index, match.index + 60).split('\n')[0]);
    }
  }
  assert.deepEqual(offenders, [], `suspend call outside a coroutine: ${offenders.join(' || ')}`);
  // and the writers must go through the client, not a hand-rolled URL
  assert.match(ui, /MinutesClient\(companionUrl, token\)\.saveAttendance\(id, present, absent, current\)/);
  assert.match(ui, /MinutesClient\(companionUrl, token\)\.approve\(id, "chair", name, false, current\)/);
  assert.match(ui, /MinutesClient\(companionUrl, token\)\.approve\(id, role, name, true, current\)/);
});

test('the phone can save attendance and sign the minutes without overwriting anyone', () => {
  const contract = kt('net', 'ApiContract.kt');
  const client = kt('net', 'MinutesClient.kt');
  const ui = read('app/src/main/kotlin/com/meetingintel/ui/MainActivity.kt');

  assert.match(contract, /const val MEETING_MINUTES_APPROVAL = "\$API_PREFIX\/meetings\/\{id\}\/minutes\/approval"/);

  // writes are optimistic-locked: the revision read from the server is sent back unchanged
  assert.match(client, /put\("expected_revision", expectedRevision\)/);
  assert.match(client, /val revision: Int get\(\) = document\.optInt\("revision", 0\)/);
  assert.match(client, /status == HttpURLConnection\.HTTP_CONFLICT \|\| code == "REVISION_CONFLICT"/);
  assert.match(client, /data class WriteResult\(val ok: Boolean, val conflict: Boolean, val revision: Int, val code: String\?\)/);
  assert.match(client, /fun saveAttendance\(meetingId: String, present: List<String>, absent: List<String>, expectedRevision: Int\)/);
  assert.match(client, /fun approve\(meetingId: String, role: String, name: String, revoke: Boolean, expectedRevision: Int\)/);
  assert.match(client, /put\("actor_role", role\)/);
  assert.match(client, /put\("revoke", revoke\)/);
  // a failed write must never be reported as success, and never crash the screen
  assert.match(client, /ok = false, conflict = false, revision = -1/);

  // the UI distinguishes a conflict from an offline companion
  assert.match(ui, /write\.conflict -> conflictText/);
  assert.match(ui, /write == null -> "\$unavailableText/);
  assert.match(ui, /if \(write != null && write\.revision >= 0\) revision = write\.revision/);
  assert.match(ui, /lineList\(presentText\)/);
  assert.match(ui, /value\.lineSequence\(\)\.map \{ it\.trim\(\) \}\.filter \{ it\.isNotEmpty\(\) \}/);
  // withdrawal is only offered to the hand that signed
  assert.match(ui, /name\.equals\(signedChair, ignoreCase = true\) -> "chair"/);
  assert.match(ui, /message = unsignUnknownText/);
  assert.ok(ui.includes('نسخهٔ شما قدیمی است') === false, 'UI copy lives in resources, not hardcoded');
  const fa = read('app/src/main/res/values/strings.xml');
  assert.match(fa, /<string name="minutes_conflict">نسخهٔ شما قدیمی است/);
  assert.match(fa, /<string name="btn_sign_chair">امضای رئیس جلسه<\/string>/);
  assert.match(fa, /<string name="btn_unsign">پس‌گرفتن امضای من<\/string>/);
});

test('the pending-signature list comes from the server document, not a local guess', () => {
  const ui = read('app/src/main/kotlin/com/meetingintel/ui/MainActivity.kt');
  assert.ok(ui.includes('pending_signatures'), 'the phone reads approval.pending_signatures');
  assert.match(ui, /optJSONObject\("approval"\)\?\.optJSONArray\("pending_signatures"\)/);
  assert.ok(ui.includes('minutes_pending'), 'the phone renders the pending line');
  // the server is the single source of truth: no timestamp sniffing on the handset
  assert.ok(!/approved_at"\)\.isNotBlank/.test(ui), 'no local signature inference');
  for (const file of ['app/src/main/res/values/strings.xml', 'app/src/main/res/values-en/strings.xml']) {
    assert.ok(read(file).includes('name="minutes_pending"'), `${file} must carry minutes_pending`);
  }
  assert.match(read('app/src/main/res/values/strings.xml'), /<string name="minutes_pending">امضای باقی‌مانده: %1\$s<\/string>/);
  assert.match(read('app/src/main/res/values-en/strings.xml'), /<string name="minutes_pending">Signatures still missing: %1\$s<\/string>/);
});
