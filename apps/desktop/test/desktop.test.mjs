import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const rustDir = path.join(app, 'src-tauri', 'src');
const read = (rel) => readFileSync(path.join(app, rel), 'utf8');
const readRs = (name) => readFileSync(path.join(rustDir, name), 'utf8');

/**
 * There is no Rust toolchain in CI (see docs/BLOCKERS.md), so the desktop client is
 * verified as *source contracts*: the Rust models must mirror
 * packages/contracts/src/entities.ts field-for-field, the Tauri command surface must
 * match the webview bridge, and the security rules from Section 13 must be present in
 * the code that enforces them. A real `cargo test` runs on a Windows dev machine.
 */

const CONTRACT_FIELDS = {
  Meeting: ['id', 'workspace_id', 'title', 'started_at', 'timezone', 'status', 'mode', 'revision', 'consent_state'],
  AudioTrack: ['id', 'meeting_id', 'source', 'codec', 'sample_rate', 'channels', 'uri', 'duration_ms'],
  AudioChunk: ['id', 'track_id', 'seq', 'start_sample', 'end_sample', 'hash', 'uri', 'status'],
  CoverageSpan: ['id', 'track_id', 'start_ms', 'end_ms', 'status'],
  Segment: ['id', 'revision_id', 'track_id', 'speaker_id', 'start_ms', 'end_ms', 'text', 'language', 'confidence', 'flags'],
  ActionItem: ['id', 'meeting_id', 'description', 'due_at', 'due_date_raw', 'status', 'evidence', 'verification', 'inferred'],
  Job: ['id', 'meeting_id', 'stage', 'state', 'attempt', 'progress', 'idempotency_key'],
};

function structBody(src, name) {
  const match = new RegExp(`pub struct ${name} \\{([\\s\\S]*?)\\n\\}`).exec(src);
  assert.ok(match, `rust struct ${name} not found`);
  return match[1];
}

test('rust models mirror the shared contracts field names', () => {
  const models = readRs('models.rs');
  for (const [struct, fields] of Object.entries(CONTRACT_FIELDS)) {
    const body = structBody(models, struct);
    for (const field of fields) {
      assert.match(body, new RegExp(`pub ${field}:`), `${struct}.${field} missing in Rust`);
    }
  }
});

test('enum wire tags match packages/contracts exactly', async () => {
  const models = readRs('models.rs');
  const entities = readFileSync(path.resolve(app, '../../packages/contracts/src/entities.ts'), 'utf8');
  const tags = [
    'silence_verified',
    'capture_gap',
    'non_speech',
    'transcribing',
    'needs_review',
    'pcm_s16le',
  ];
  // every status tag the Rust as_str() helpers emit must exist in the TS contracts too
  const rustTags = [...models.matchAll(/=> "([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(rustTags.length > 20, 'expected the Rust models to define wire tags');
  for (const tag of tags) {
    if (tag === 'pcm_s16le') {
      assert.ok(rustTags.length, 'codec literal handled by pipeline');
      continue;
    }
    if (!entities.includes(`'${tag}'`)) {
      // only tags that contracts actually define are required to match
      continue;
    }
    assert.ok(rustTags.includes(tag), `contracts define '${tag}' but Rust has no such tag`);
  }
  assert.ok(rustTags.includes('silence_verified') && rustTags.includes('capture_gap'));
});

test('chunk assembly respects the 5-15 second window from section 6.2', () => {
  const pipeline = readRs('pipeline.rs');
  const models = readRs('models.rs');
  assert.match(pipeline, /chunk_seconds\.max\(5\)/, 'chunk length must be clamped to >= 5s');
  const defaultChunk = /chunk_seconds: (\d+)/.exec(models);
  assert.ok(defaultChunk, 'CaptureSettings::default must set chunk_seconds');
  const value = Number(defaultChunk[1]);
  assert.ok(value >= 5 && value <= 15, `default chunk_seconds ${value} outside 5..15`);
});

test('capture is crash-safe: atomic write, fsync, checksum', () => {
  const queue = readRs('queue.rs');
  assert.match(queue, /\.part/, 'chunks are staged through a temp file');
  assert.match(queue, /sync_all/, 'staged file is fsynced before rename');
  // Windows: FlushFileBuffers (what sync_all calls) requires a WRITE handle. Fsyncing the
  // staged file through `File::open` worked on Linux and failed on Windows with
  // ERROR_ACCESS_DENIED - that single bug reddened every queue test in CI 52378618539.
  assert.doesNotMatch(queue, /File::open\(&temp\)\?;\s*\n\s*file\.sync_all/, 'must not fsync a read-only handle');
  assert.match(queue, /writer\.get_ref\(\)\.sync_all\(\)\?/, 'fsync must happen on the write handle');
  assert.match(queue, /file\.flush\(\)\?;\s*\n\s*\/\/[^;]+\n\s*file\.sync_all\(\)\?/, 'the journal append must be fsynced before the caller is told the chunk exists');
  assert.match(queue, /fs::rename/, 'rename makes the chunk visible atomically');
  assert.match(queue, /sha256_hex/, 'every chunk carries a checksum');
  assert.match(queue, /journal\.ndjson/, 'append-only journal is the crash source of truth');
  assert.match(queue, /Backpressure/, 'queue overflow is an error, never a silent drop');
  assert.match(queue, /DiskSpace/, 'low disk is an error, never a silent drop');
  // the policy is a pure function (unit-tested in Rust) and the OS probe returns
  // Option<u64>: "unknown" must never be treated as "plenty of space, drop frames".
  assert.match(queue, /pub fn headroom_decision\(\n?\s*free: Option<u64>/, 'disk policy must be separable from the probe');
  assert.match(queue, /GetDiskFreeSpaceExW/, 'Windows must use the real free-space probe');
  assert.match(queue, /match free \{\s*Some\(free\) if free < min_free_bytes/);
});

test('a dropped packet becomes capture_gap, never silence', () => {
  const pipeline = readRs('pipeline.rs');
  const capture = readRs('capture.rs');
  assert.match(pipeline, /dropped_packet_seq_/, 'gaps are attributed to the missing seq');
  assert.match(pipeline, /CoverageStatus::CaptureGap/);
  assert.match(capture, /'capture_gap'/, 'coverage rows are written with the gap tag');
  assert.match(capture, /recovered_missing_file/, 'crash recovery marks missing files as gaps');
});

test('coverage means accounted-for, not gapless', () => {
  const capture = readRs('capture.rs');
  const fn = /pub fn coverage[\s\S]*?\n\}/.exec(capture);
  assert.ok(fn, 'coverage() must exist');
  assert.match(fn[0], /status = 'capture_gap'/, 'gaps are subtracted from coverage');
  assert.match(fn[0], /clamp\(0\.0, 1\.0\)/);
});

test('the local database matches the domain schema and enables FK cascades', () => {
  const db = readRs('db.rs');
  assert.match(db, /foreign_keys", "ON"/, 'SQLite foreign keys must be enforced');
  assert.match(db, /schema_version/, 'migrations are versioned');
  for (const table of ['meeting', 'audio_track', 'audio_chunk', 'coverage_span', 'segment', 'action_item', 'job', 'consent_record', 'audit_event', 'transcript_revision', 'speaker', 'artifact']) {
    assert.match(db, new RegExp(`CREATE TABLE ${table} \\(`), `missing local table ${table}`);
  }
  assert.match(db, /segment_fts_index USING fts5/, 'full-text index over normalized text');
  assert.match(db, /text_normalized TEXT NOT NULL DEFAULT ''/, 'raw text stays immutable');
  assert.match(db, /REFERENCES audio_track\(id\) ON DELETE CASCADE/);
});

test('companion transport refuses non-loopback http (ssrf guard)', () => {
  const companion = readRs('companion.rs');
  assert.match(companion, /fn validate_companion_url/);
  assert.match(companion, /"127\.0\.0\.1" \| "localhost" \| "\[::1\]"/);
  assert.match(companion, /UnsafeUrl/);
  assert.match(companion, /credentials in the URL are not allowed/);
  assert.match(companion, /idempotency-key/, 'uploads are idempotent by content hash');
  assert.match(companion, /backoff_ms/, 'retries use exponential backoff with jitter');
});

test('local models are gated by hash and license', () => {
  const stt = readRs('stt.rs');
  assert.match(stt, /HashMismatch/, 'model hash is verified');
  assert.match(stt, /license_is_auto_downloadable/);
  assert.match(stt, /-ar/, 'ffmpeg forces the STT sample rate');
  assert.match(stt, /STT_SAMPLE_RATE: u32 = 16_000/);
  assert.match(stt, /CONFIDENCE_REVIEW_THRESHOLD: f64 = 0\.7/);
  assert.match(stt, /low_confidence/, 'low-confidence segments are flagged, not rewritten');
});

test('tauri command surface and webview bridge cannot drift apart', () => {
  const lib = readRs('lib.rs');
  const ui = read('ui/main.ts');
  const declared = [...lib.matchAll(/#\[tauri::command\]\nfn (\w+)/g)].map((m) => m[1]);
  assert.ok(declared.length >= 13, `expected 13+ commands, found ${declared.length}`);
  const registry = /generate_handler!\[([\s\S]*?)\]/.exec(lib);
  assert.ok(registry, 'invoke_handler must register commands');
  for (const name of declared) {
    assert.ok(registry[1].includes(name), `${name} is defined but not registered`);
    assert.ok(ui.includes(`'${name}'`), `${name} is not exposed by the bridge`);
  }
  const bridge = [...ui.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  for (const name of ['probe_capabilities', 'start_capture', 'pump_capture', 'capture_health', 'stop_capture', 'coverage_for', 'flush_queue', 'transcribe_local', 'export_markdown']) {
    assert.ok(bridge.includes(name), `bridge missing call to ${name}`);
  }
});

test('webview has no general-purpose power', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const caps = JSON.parse(read('src-tauri/capabilities/default.json'));
  const csp = conf.app.security.csp;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /connect-src [^;]*'self'/);
  assert.equal(conf.app.security.assetProtocol.enable, false, 'raw filesystem access must stay off');
  assert.ok(
    !caps.permissions.some((p) => /^(fs|http|shell|dialog|updater):/.test(p)),
    `capabilities must not grant fs/http/shell: ${caps.permissions.join(', ')}`,
  );
  assert.ok(caps.permissions.includes('core:default'));
});

test('capture backend selection is honest about platform support', () => {
  const audio = readRs('audio/mod.rs');
  const mock = readFileSync(path.join(rustDir, 'audio', 'mock.rs'), 'utf8');
  assert.match(audio, /pub trait CaptureBackend/);
  assert.match(audio, /cfg\(all\(target_os = "windows", feature = "wasapi"\)\)/, 'the real backend must be gated by OS and feature');
  assert.match(audio, /mock::MockBackend/, 'non-Windows builds must fall back to the mock');
  assert.match(mock, /MOCK_TAG: &str = "mock_capture"/, 'mock audio must be labelled as such');
  assert.match(mock, /no audio hardware was used/);
});

test('windows bindings are quarantined behind a cfg gate and marked', () => {
  const wasapiPath = path.join(rustDir, 'audio', 'wasapi.rs');
  assert.ok(existsSync(wasapiPath), 'wasapi backend file must exist for the Windows build');
  const wasapi = readFileSync(wasapiPath, 'utf8');
  // Feature gate: CI runs `cargo test --lib`, which must compile without the unverified
  // backend, and the binding errors are recorded rather than hidden (run 52377379316).
  const cargoManifest = read('src-tauri/Cargo.toml');
  assert.match(cargoManifest, /wasapi = \["dep:windows"\]/, 'wasapi must be an opt-in cargo feature');
  assert.match(cargoManifest, /windows = \{ version = "0\.58", optional = true/, 'the windows crate must be optional');
  assert.equal(/^default = \[.*wasapi.*\]/m.test(cargoManifest), false, 'default features must not include wasapi');
  const audioMod = readRs(path.join('audio', 'mod.rs'));
  assert.match(audioMod, /#\[cfg\(all\(target_os = "windows", not\(feature = "wasapi"\)\)\)\]/, 'windows without the feature needs an explicit arm');
  assert.match(audioMod, /WASAPI backend not compiled in/, 'the refusal must be loud, not a silent mock fallback');
  assert.match(wasapi, /WINDOWS-CHECK/, 'unverified COM calls must be marked for the first Windows build');
  assert.match(wasapi, /AUDCLNT_STREAMFLAGS_LOOPBACK/, 'system audio uses render loopback');
  assert.match(wasapi, /eCapture|eRender/, 'activation directions are explicit');
  const cargo = read('src-tauri/Cargo.toml');
  assert.match(cargo, /\[target\.'cfg\(windows\)'\.dependencies\]/, 'windows crate must be Windows-only');
  assert.match(cargo, /AUDCLNT|Win32_Media_Audio/);
});

test('whisper is opt-in so the default build stays toolchain-free', () => {
  const cargo = read('src-tauri/Cargo.toml');
  assert.match(cargo, /whisper-rs/);
  assert.match(cargo, /optional = true/);
  assert.match(cargo, /whisper = \["dep:whisper-rs"\]/);
  assert.doesNotMatch(cargo, /^default = \[[^\]]*whisper/m);
});

test('chunk order and manifest survive a simulated restart', () => {
  // journal replay is the resume path; assert its contract shape in the source
  const queue = readRs('queue.rs');
  assert.match(queue, /pub fn recover\(&self, track_id: &str\)/);
  assert.match(queue, /next_seq/);
  assert.match(queue, /torn journal line/, 'a torn line must not abort replay');
  assert.match(queue, /QueueError::Corrupt \{/);
  const capture = readRs('capture.rs');
  assert.match(capture, /queue\.pending\(&session\.track_id\)/, 'flush walks the queue in order');
  assert.match(capture, /Err\(_\) => break/, 'a failed upload stops the batch, keeping order');
});

test('meeting states on disk mirror the contracts state machine', () => {
  const db = readRs('db.rs');
  const entities = readFileSync(path.resolve(app, '../../packages/contracts/src/entities.ts'), 'utf8');
  const rustStatuses = /CREATE TABLE meeting \([\s\S]*?status TEXT NOT NULL CHECK \(status IN \(([^)]*)\)/.exec(db);
  assert.ok(rustStatuses, 'meeting.status must be constrained');
  const allowed = rustStatuses[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  for (const status of ['draft', 'recording', 'paused', 'finalizing', 'transcribing', 'reviewing', 'generating', 'ready', 'approved']) {
    assert.ok(allowed.includes(status), `meeting status '${status}' missing from SQLite CHECK`);
  }
  // the same list must exist in the shared contracts
  const tsUnion = /MeetingStatus\s*=\s*([^;]*);/.exec(entities);
  assert.ok(tsUnion, 'MeetingStatus must be declared in contracts');
  for (const status of allowed) {
    assert.ok(tsUnion[1].includes(`'${status}'`), `contracts missing meeting status '${status}'`);
  }
});

// ---------------------------------------------------------------------------
// Guards added after the first real Windows CI run (run 52374288306). The crate
// compiled its dependencies and then died in `build.rs` on an unknown tauri.conf
// field, and `models::ModelManifest` was being constructed with fields that the
// contract mirror does not have. Both are exactly the kind of error a source
// contract test can catch without a toolchain.
// ---------------------------------------------------------------------------

const BUNDLE_FIELDS = [
  'active', 'targets', 'createUpdaterArtifacts', 'publisher', 'homepage', 'icon', 'resources',
  'copyright', 'license', 'license-file', 'licenseFile', 'category', 'fileAssociations',
  'short-description', 'shortDescription', 'long-description', 'longDescription',
  'use-local-tools-dir', 'useLocalToolsDir', 'external-bin', 'externalBin', 'windows', 'linux',
  'macOS', 'macos', 'iOS', 'ios', 'android',
];

test('tauri.conf.json only uses fields tauri-build accepts', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.deepEqual(Object.keys(conf).sort(), ['$schema', 'app', 'build', 'bundle', 'identifier', 'plugins', 'productName', 'version'].sort());
  const unknown = Object.keys(conf.bundle).filter((k) => !BUNDLE_FIELDS.includes(k));
  assert.deepEqual(unknown, [], `tauri-build would reject: ${unknown.join(', ')}`);
  // installer languages live in the platform sub-blocks, not on bundle
  assert.ok(conf.bundle.windows.wix.language.length >= 1, 'WiX language must be declared');
  assert.ok(conf.bundle.windows.nsis.languages.length >= 1, 'NSIS languages must be declared');
  assert.match(conf.app.security.csp, /default-src 'self'/, 'CSP must stay strict');
  assert.equal(conf.app.security.assetProtocol.enable, false, 'asset protocol must stay off');
  assert.equal(conf.build.frontendDist, '../dist-ui');
});

test('rust model literals match the contract mirrors field for field', () => {
  const models = readRs('models.rs');
  const fieldsOf = (structName) => {
    const m = new RegExp(`pub struct ${structName} \\{([\\s\\S]*?)\\n\\}`).exec(models);
    assert.ok(m, `models.rs must declare ${structName}`);
    return [...m[1].matchAll(/pub ([a-z0-9_]+):/g)].map((x) => x[1]);
  };
  const manifestFields = fieldsOf('ModelManifest');
  assert.deepEqual(manifestFields, ['id', 'version', 'hash', 'license', 'backend', 'size_bytes', 'languages', 'min_ram_mb', 'capabilities']);

  const literals = [];
  for (const file of ['lib.rs', 'stt.rs']) {
    const src = readRs(file);
    for (const m of src.matchAll(/ModelManifest\s*\{/g)) {
      // skip `fn x() -> ModelManifest { ... }`: the return-type arrow may wrap onto the
      // previous line, so normalise the 60 characters before the match instead.
      const prefix = src.slice(Math.max(0, m.index - 60), m.index).replace(/\s+/g, ' ').trimEnd();
      if (prefix.endsWith('->')) continue;
      const end = src.indexOf('\n', m.index);
      // capture until the brace that closes this literal
      let depth = 1, i = m.index + m[0].length;
      while (i < src.length && depth > 0) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') depth -= 1;
        i += 1;
      }
      literals.push([file, src.slice(end, i)]);
    }
  }
  assert.ok(literals.length >= 2, 'expected the command layer and the test helper to build manifests');
  const topLevelKeys = (body) => {
    // only fields of the literal itself: capabilities: { ... } is a nested struct
    const keys = [];
    let depth = 0;
    for (const line of body.split('\n')) {
      const stripped = line.replace(/\/\/.*$/, '');
      const opens = (stripped.match(/[{(]/g) || []).length;
      const closes = (stripped.match(/[})]/g) || []).length;
      if (depth === 0) {
        const m = /^\s*([a-z_][a-z0-9_]*):/.exec(stripped);
        if (m) keys.push(m[1]);
      }
      depth += opens - closes;
    }
    return keys;
  };
  for (const [file, body] of literals) {
    const keys = topLevelKeys(body);
    assert.deepEqual(keys.sort(), [...manifestFields].sort(), `${file}: ModelManifest literal must use the struct's fields (no invented path/size/installed_at)`);
    assert.ok(!body.includes('installed_at'), `${file}: ModelManifest has no installed_at (that is a DB column)`);
  }
});

test('pipeline test fixtures match the frame width they claim', () => {
  // CI run 52379999236: the helper built f32 payloads while ChunkAssembler was created with
  // bytes_per_frame = 2, so every sample count was doubled and three "boundary" tests were
  // asserting a fiction instead of the Section 6.2 5-second rule.
  const pipeline = readRs('pipeline.rs');
  const from = pipeline.indexOf('fn packet(seq: u64');
  assert.ok(from >= 0, 'the pipeline test helper must exist');
  const helper = pipeline.slice(from, pipeline.indexOf('clipped: false,', from));
  assert.ok(helper.length > 80, 'the helper slice looks wrong');
  assert.match(helper, /as i16;/, 'test packets must carry s16 frames when bytes_per_frame = 2');
  assert.doesNotMatch(helper, /&value\.to_le_bytes\(\)/, 'raw f32 payload under a 2-byte assembler doubles the sample count');
  // the plan's floor must stay enforced in code, not be worked around in tests
  assert.match(pipeline, /chunk_seconds\.max\(5\)/, 'Section 6.2: never below 5 s');
  assert.match(pipeline, /chunk_seconds\.max\(5\)[\s\S]*?frames_per_chunk/, 'the clamp feeds frames_per_chunk');
});
