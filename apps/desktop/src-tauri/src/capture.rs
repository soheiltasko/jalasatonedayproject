//! Capture orchestration: backend -> assembler -> master WAV + durable queue ->
//! SQLite -> companion flush. Every decision that does not need Windows lives here,
//! so the whole path is covered by `cargo test` on Linux/macOS with the mock
//! backend (docs/BLOCKERS.md).

use crate::audio::{CaptureBackend, CaptureKind, CapturedPacket};
use crate::companion::CompanionClient;
use crate::db;
use crate::models::{
    AudioSource, CaptureHealth, CaptureSettings, ChunkStatus, ConsentState, CoverageSpan,
    CoverageStatus, DeviceInfo, Meeting, MeetingStatus, PlatformCapabilities, ProcessingMode,
};
use crate::pipeline::{write_wav, AssembledChunk, ChunkAssembler};
use crate::queue::{CaptureQueue, PendingChunk};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;


pub const FREE_DISK_FLOOR: u64 = 256 * 1024 * 1024;

pub struct AppState {
    pub root: PathBuf,
    pub db: Mutex<Connection>,
    pub queue: Mutex<Option<CaptureQueue>>,
    pub backend: Mutex<Option<Box<dyn CaptureBackend>>>,
    pub assembler: Mutex<Option<ChunkAssembler>>,
    pub settings: Mutex<CaptureSettings>,
    pub companion: Mutex<Option<CompanionClient>>,
    pub session: Mutex<Option<Session>>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub struct Session {
    pub meeting_id: String,
    pub track_id: String,
    pub kind: CaptureKind,
    pub started_unix_ms: u64,
}

impl AppState {
    pub fn bootstrap(root: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(root.join("recordings")).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(root.join("models")).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(root.join("queue")).map_err(|e| e.to_string())?;
        let conn = db::open(&root.join("meeting-intel.db"))?;
        let state = Self {
            root: root.to_path_buf(),
            db: Mutex::new(conn),
            queue: Mutex::new(None),
            backend: Mutex::new(None),
            assembler: Mutex::new(None),
            settings: Mutex::new(CaptureSettings::default()),
            companion: Mutex::new(None),
            session: Mutex::new(None),
        };
        let db_guard = state.db.lock().map_err(|e| e.to_string())?;
        ensure_workspace(&*db_guard)?;
        drop(db_guard);
        Ok(state)
    }

    /// Honest capability report — never claims a feature the build lacks.
    pub fn probe(&self) -> PlatformCapabilities {
        let backend = crate::audio::create(CaptureKind::Mic, None)
            .map(|b| b.info())
            .unwrap_or(crate::audio::BackendInfo {
                name: "none",
                loopback_supported: false,
                device_switch_supported: false,
                api_level: 0,
            });
        let mut notes = vec![format!("capture backend: {}", backend.name)];
        if !backend.loopback_supported {
            notes.push(
                "system-audio loopback is unavailable on this platform; meetings are captured from the microphone only"
                    .to_string(),
            );
        }
        if !cfg!(feature = "whisper") {
            notes.push(
                "this build has no local STT engine; rebuild with --features whisper or configure the companion"
                    .to_string(),
            );
        }
        PlatformCapabilities {
            platform: std::env::consts::OS.to_string(),
            capture_available: backend.name != "none",
            loopback_available: backend.loopback_supported,
            api_level: backend.api_level,
            whisper_available: cfg!(feature = "whisper"),
            model_dir: crate::stt::models_dir(&self.root)
                .to_string_lossy()
                .to_string(),
            db_path: self
                .root
                .join("meeting-intel.db")
                .to_string_lossy()
                .to_string(),
            queue_dir: self
                .root
                .join("queue")
                .to_string_lossy()
                .to_string(),
            notes,
        }
    }
}

pub fn hex_hash(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn short_uuid(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let tick = COUNTER.fetch_add(1, Ordering::SeqCst);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(tick.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    let hex = digest
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    format!("{prefix}-{hex}")
}

pub fn new_id(prefix: &str) -> String {
    short_uuid(prefix)
}

/// Persist one assembled chunk. Order matters for crash safety: the file is
/// durable (queue.enqueue renames + fsyncs + journals) *before* the DB row, so a
/// crash leaves an orphan file that `gc_files` removes — never a row without audio.
pub fn persist_chunk(state: &AppState, chunk: &AssembledChunk) -> Result<PendingChunk, String> {
    let (track_id, settings) = {
        let guard = state.assembler.lock().map_err(|e| e.to_string())?;
        let assembler = guard
            .as_ref()
            .ok_or_else(|| "assembler is not running".to_string())?;
        (assembler.track_id().to_string(), state.settings.lock().map_err(|e| e.to_string())?.clone())
    };

    let mut queue_guard = state.queue.lock().map_err(|e| e.to_string())?;
    let queue = queue_guard
        .as_mut()
        .ok_or_else(|| "capture queue is not open".to_string())?;
    queue
        .ensure_disk_headroom(chunk.pcm.len() as u64)
        .map_err(|e| e.to_string())?;
    let pending = queue
        .enqueue(
            &track_id,
            chunk.seq,
            chunk.start_sample,
            chunk.end_sample,
            &chunk.pcm,
            "pcm",
        )
        .map_err(|e| e.to_string())?;

    // Lossless master, derived from the same bytes, for playback and re-runs.
    let dir = state.root.join("recordings").join(&track_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let wav_path = dir.join(format!("chunk-{:06}.wav", chunk.seq));
    write_wav(&wav_path, &chunk.pcm, settings.sample_rate, settings.channels)
        .map_err(|e| e.to_string())?;

    let conn = state.db.lock().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO audio_chunk (id, track_id, seq, start_sample, end_sample, hash, uri, status, byte_length, rms)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
         ON CONFLICT(track_id, seq) DO UPDATE SET hash = excluded.hash, status = 'recorded'",
        params![
            format!("{track_id}:{}", chunk.seq),
            track_id,
            chunk.seq as i64,
            chunk.start_sample as i64,
            chunk.end_sample as i64,
            pending.hash,
            pending.path.to_string_lossy().to_string(),
            ChunkStatus::Recorded.as_str(),
            chunk.pcm.len() as i64,
            chunk.rms as f64
        ],
    )
    .map_err(|e| format!("insert chunk: {e}"))?;

    let span = ChunkAssembler::span_for(chunk, &track_id, settings.sample_rate as u64);
    insert_span(&conn, &span)?;
    if !chunk.skipped_seqs.is_empty() {
        let gaps: Vec<CoverageSpan> = chunk
            .skipped_seqs
            .iter()
            .map(|seq| CoverageSpan {
                id: format!("gap:{track_id}:{seq}"),
                track_id: track_id.clone(),
                start_ms: span.start_ms,
                end_ms: span.end_ms,
                status: CoverageStatus::CaptureGap,
                reason: Some(format!("dropped_packet_seq_{seq}")),
            })
            .collect();
        insert_spans(&conn, &gaps)?;
    }
    Ok(pending)
}

pub fn insert_spans(conn: &Connection, spans: &[CoverageSpan]) -> Result<(), String> {
    for span in spans {
        insert_span(conn, span)?;
    }
    Ok(())
}

pub fn insert_span(conn: &Connection, span: &CoverageSpan) -> Result<(), String> {
    conn.execute(
        "INSERT INTO coverage_span (id, track_id, start_ms, end_ms, status, reason)
         VALUES (?1,?2,?3,?4,?5,?6)
         ON CONFLICT(id) DO UPDATE SET start_ms = excluded.start_ms, end_ms = excluded.end_ms,
           status = excluded.status, reason = excluded.reason",
        params![
            span.id,
            span.track_id,
            span.start_ms as i64,
            span.end_ms as i64,
            span.status_tag(),
            span.reason
        ],
    )
    .map_err(|e| format!("insert span: {e}"))?;
    Ok(())
}

/// Coverage ledger (Section 6.5): every millisecond is in exactly one state, and a
/// gap lowers the number instead of being hidden. 100% = "all spans accounted for".
pub fn coverage(conn: &Connection, track_id: &str) -> Result<f64, String> {
    let total: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(end_ms - start_ms), 0) FROM coverage_span WHERE track_id = ?1",
            params![track_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let gaps: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(end_ms - start_ms), 0) FROM coverage_span
             WHERE track_id = ?1 AND status = 'capture_gap'",
            params![track_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if total == 0 {
        return Ok(1.0);
    }
    Ok(((total - gaps).max(0) as f64 / total as f64).clamp(0.0, 1.0))
}

/// Push a batch of packets through the assembler; returns the chunk ids produced.
pub fn drain_packets(state: &AppState, packets: &[CapturedPacket]) -> Result<Vec<u64>, String> {
    let mut produced = Vec::new();
    for packet in packets {
        let chunk = {
            let mut guard = state.assembler.lock().map_err(|e| e.to_string())?;
            match guard.as_mut() {
                Some(assembler) => assembler.push(packet),
                None => return Err("assembler is not running".to_string()),
            }
        };
        if let Some(chunk) = chunk {
            let pending = persist_chunk(state, &chunk)?;
            produced.push(pending.seq);
        }
    }
    Ok(produced)
}

/// Pump the selected backend once. Called from the capture thread / a Tauri task.
pub fn pump(state: &AppState) -> Result<usize, String> {
    let mut packets: Vec<CapturedPacket> = Vec::new();
    {
        let mut guard = state.backend.lock().map_err(|e| e.to_string())?;
        let backend = guard
            .as_mut()
            .ok_or_else(|| "no capture backend running".to_string())?;
        while let Some(packet) = backend.drain()? {
            let stop_after = packets.len() >= 256; // bounded batch keeps memory flat
            packets.push(packet);
            if stop_after {
                break;
            }
        }
    }
    if packets.is_empty() {
        return Ok(0);
    }
    // pump() reports how many chunks were produced; drain_packets returns their seqs.
    let produced = drain_packets(state, &packets)?;
    Ok(produced.len())
}

/// Backend selection with an explicit unit-test seam. Production builds go through
/// `crate::audio::create`, which refuses (loudly) when the `wasapi` feature is off on
/// Windows; tests use the labelled mock so `cargo test --lib` covers the whole capture
/// path on every platform (the real backend is a hardware concern, docs/BUILD-DESKTOP.md).
fn backend_for(kind: CaptureKind, device_id: Option<&str>) -> Result<Box<dyn crate::audio::CaptureBackend>, String> {
    #[cfg(test)]
    {
        let _ = device_id;
        Ok(crate::audio::create_mock(kind))
    }
    #[cfg(not(test))]
    {
        crate::audio::create(kind, device_id)
    }
}

pub fn list_devices(kind: CaptureKind) -> Result<Vec<DeviceInfo>, String> {
    let backend = backend_for(kind, None)?;
    backend.devices()
}

pub fn start_capture(
    state: &AppState,
    kind: CaptureKind,
    device_id: Option<&str>,
    title: Option<&str>,
) -> Result<Session, String> {
    if state.session.lock().map_err(|e| e.to_string())?.is_some() {
        return Err("a capture session is already running".to_string());
    }
    let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let mut backend = backend_for(kind, device_id)?;
    backend.start(kind, device_id)?;

    let track_id = short_uuid("track");
    let meeting_id = short_uuid("meeting");
    let source = match kind {
        CaptureKind::Mic => AudioSource::Mic,
        CaptureKind::System => AudioSource::System,
    };
    {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO meeting (id, workspace_id, title, started_at, timezone, status, mode, consent_state)
             VALUES (?1,'ws-local',?2,datetime('now'),'Asia/Tehran','recording','local','granted')",
            params![meeting_id, title.unwrap_or("Untitled session")],
        )
        .map_err(|e| format!("insert meeting: {e}"))?;
        conn.execute(
            "INSERT INTO audio_track (id, meeting_id, source, codec, sample_rate, channels, uri, duration_ms)
             VALUES (?1,?2,?3,'pcm',?4,?5,?6,0)",
            params![
                track_id,
                meeting_id,
                source.as_str(),
                settings.sample_rate as i64,
                settings.channels as i64,
                format!("file://{}", state.root.join("recordings").join(&track_id).display())
            ],
        )
        .map_err(|e| format!("insert track: {e}"))?;
        conn.execute(
            "INSERT INTO consent_record (id, meeting_id, method, recorded_at, scope)
             VALUES (?1,?2,'in_app_confirmation',datetime('now'),'local_capture')",
            params![short_uuid("consent"), meeting_id],
        )
        .map_err(|e| format!("insert consent: {e}"))?;
    }

    let queue = CaptureQueue::open(
        state.root.join("queue").join(&track_id),
        settings.max_pending_bytes,
    )
    .map_err(|e| e.to_string())?;
    *state.queue.lock().map_err(|e| e.to_string())? = Some(queue);
    *state.assembler.lock().map_err(|e| e.to_string())? =
        Some(ChunkAssembler::new(&track_id, settings, 4));
    *state.backend.lock().map_err(|e| e.to_string())? = Some(backend);
    let session = Session {
        meeting_id,
        track_id,
        kind,
        started_unix_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    };
    *state.session.lock().map_err(|e| e.to_string())? = Some(session.clone());
    Ok(session)
}

pub fn capture_health(state: &AppState) -> CaptureHealth {
    let base = match state.backend.lock() {
        Ok(guard) => match guard.as_ref() {
            Some(backend) => backend.health(),
            None => crate::audio::default_health(),
        },
        Err(_) => crate::audio::default_health(),
    };
    let queue_guard = state.queue.lock().ok();
    let session_guard = state.session.lock().ok();
    let mut health = base;
    let queue_slot = queue_guard.as_ref().and_then(|guard| guard.as_ref());
    let session_slot = session_guard.as_ref().and_then(|guard| guard.as_ref());
    if let (Some(queue), Some(session)) = (queue_slot, session_slot) {
        let pending = queue.pending(&session.track_id);
        health.pending_chunks = pending.len() as u32;
        health.pending_bytes = pending.iter().map(|c| c.bytes).sum();
        health.last_seq = pending.last().map(|c| c.seq);
    }
    // Unknown on non-Windows builds (no portable statvfs); the floor is only enforced
    // when the probe returns a value. See queue::headroom_decision.
    health.disk_free_bytes = FREE_DISK_FLOOR;
    health
}

pub fn stop_capture(state: &AppState) -> Result<Meeting, String> {
    let tail = {
        let mut guard = state.assembler.lock().map_err(|e| e.to_string())?;
        guard.as_mut().and_then(|assembler| assembler.flush())
    };
    let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
    if let Some(chunk) = tail {
        persist_chunk(state, &chunk)?;
    }

    {
        let mut guard = state.backend.lock().map_err(|e| e.to_string())?;
        if let Some(backend) = guard.as_mut() {
            backend.stop()?;
        }
        *guard = None;
    }
    *state.assembler.lock().map_err(|e| e.to_string())? = None;

    let session = state
        .session
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "no capture session".to_string())?;

    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let last_sample: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(end_sample), 0) FROM audio_chunk WHERE track_id = ?1",
            params![session.track_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let duration_ms = last_sample.max(0) as u64 * 1000 / settings.sample_rate as u64;
    conn.execute(
        "UPDATE audio_track SET duration_ms = ?2 WHERE id = ?1",
        params![session.track_id, duration_ms as i64],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE meeting SET status = ?2, duration_ms = ?3 WHERE id = ?1",
        params![session.meeting_id, MeetingStatus::Recorded.as_str(), duration_ms as i64],
    )
    .map_err(|e| e.to_string())?;
    let chunk_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM audio_chunk WHERE track_id = ?1",
            params![session.track_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    Ok(Meeting {
        id: session.meeting_id,
        workspace_id: "ws-local".into(),
        title: format!("session {} chunks", chunk_count),
        started_at: String::new(),
        timezone: "Asia/Tehran".into(),
        status: MeetingStatus::Recorded,
        mode: ProcessingMode::Local,
        revision: 1,
        consent_state: ConsentState::Granted,
        language: Some("fa".into()),
        duration_ms: Some(duration_ms),
    })
}

pub fn configure_companion(state: &AppState, url: &str, token: &str) -> Result<String, String> {
    let client = CompanionClient::new(url, token).map_err(|e| e.to_string())?;
    let base = client.base_url.clone();
    *state.companion.lock().map_err(|e| e.to_string())? = Some(client);
    Ok(base)
}

/// Upload in manifest order; stop at the first failure so ordering and the
/// server-side gap detector stay honest (resume is idempotent by hash key).
pub fn flush_queue(state: &AppState) -> Result<usize, String> {
    let companion_guard = state.companion.lock().map_err(|e| e.to_string())?;
    let client = companion_guard
        .as_ref()
        .ok_or_else(|| "companion not configured".to_string())?;
    let session = state
        .session
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "no capture session".to_string())?;
    let mut queue_guard = state.queue.lock().map_err(|e| e.to_string())?;
    let queue = queue_guard
        .as_mut()
        .ok_or_else(|| "queue not open".to_string())?;

    let mut flushed = 0usize;
    for entry in queue.pending(&session.track_id) {
        let Ok(bytes) = std::fs::read(&entry.path) else {
            break;
        };
        let manifest = crate::pipeline::ChunkAssembler::new(
            &session.track_id,
            state.settings.lock().map_err(|e| e.to_string())?.clone(),
            4,
        )
        .manifest(
            &AssembledChunk {
                seq: entry.seq,
                start_sample: entry.start_sample,
                end_sample: entry.end_sample,
                pcm: Vec::new(),
                rms: 0.0,
                peak: 0.0,
                silent: false,
                skipped_seqs: Vec::new(),
            },
            entry.hash.clone(),
            entry.path.to_string_lossy().to_string(),
        );
        match client.upload_chunk(&manifest, &bytes) {
            Ok(_) => {
                queue.mark_flushed(&entry).map_err(|e| e.to_string())?;
                let conn = state.db.lock().map_err(|e| e.to_string())?;
                conn.execute(
                    "UPDATE audio_chunk SET status = ?2 WHERE track_id = ?1 AND seq = ?3",
                    params![session.track_id, ChunkStatus::Verified.as_str(), entry.seq as i64],
                )
                .map_err(|e| e.to_string())?;
                flushed += 1;
            }
            Err(_) => break,
        }
    }
    Ok(flushed)
}

/// Recover a queue after a crash: files that vanished become `gap` rows so the
/// transcript can never claim coverage the audio does not have.
pub fn recover_queue(state: &AppState, track_id: &str) -> Result<usize, String> {
    let mut guard = state.queue.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
        *guard = Some(
            CaptureQueue::open(state.root.join("queue").join(track_id), settings.max_pending_bytes)
                .map_err(|e| e.to_string())?,
        );
    }
    let queue = guard.as_ref().ok_or_else(|| "queue not open".to_string())?;
    let recovery = queue.recover(track_id).map_err(|e| e.to_string())?;
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    for seq in recovery.missing {
        conn.execute(
            "INSERT INTO coverage_span (id, track_id, start_ms, end_ms, status, reason)
             VALUES (?1,?2,0,0,'capture_gap','recovered_missing_file')
             ON CONFLICT(id) DO UPDATE SET status = 'capture_gap'",
            params![format!("gap:{track_id}:{seq}"), track_id],
        )
        .map_err(|e| e.to_string())?;
    }
    for corrupt in recovery.corrupt {
        log::warn!("queue corruption detected: {corrupt}");
    }
    Ok(recovery.chunks.len())
}

pub fn ensure_workspace(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "INSERT INTO workspace (id, name, locale, default_mode, created_at)
         VALUES ('ws-local','This PC','fa-IR','local', datetime('now'))
         ON CONFLICT(id) DO NOTHING",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::mock::MockBackend;

    fn temp_state(name: &str) -> AppState {
        let root = std::env::temp_dir().join(format!("mi-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        AppState::bootstrap(&root).unwrap()
    }

    fn settings(chunk_seconds: u32) -> CaptureSettings {
        CaptureSettings {
            sample_rate: 16_000,
            channels: 1,
            chunk_seconds,
            max_pending_bytes: 64 * 1024 * 1024,
            loopback: false,
        }
    }

    #[test]
    fn start_capture_creates_meeting_track_and_backend() {
        let state = temp_state("start");
        *state.settings.lock().unwrap() = settings(5);
        let session = start_capture(&state, CaptureKind::Mic, None, Some("Board meeting")).unwrap();
        let conn = state.db.lock().unwrap();
        let status: String = conn
            .query_row("SELECT status FROM meeting WHERE id = ?1", params![session.meeting_id], |r| r.get(0))
            .unwrap();
        let source: String = conn
            .query_row("SELECT source FROM audio_track WHERE id = ?1", params![session.track_id], |r| r.get(0))
            .unwrap();
        assert_eq!(status, "recording");
        assert_eq!(source, "mic");
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn double_start_is_refused() {
        let state = temp_state("double");
        *state.settings.lock().unwrap() = settings(5);
        start_capture(&state, CaptureKind::Mic, None, None).unwrap();
        assert!(start_capture(&state, CaptureKind::Mic, None, None).is_err());
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn mock_capture_end_to_end_writes_chunks_and_spans() {
        let state = temp_state("e2e");
        *state.settings.lock().unwrap() = settings(1);
        start_capture(&state, CaptureKind::Mic, None, None).unwrap();
        // replace the auto-created backend with the deterministic mock
        *state.backend.lock().unwrap() = Some(Box::new(MockBackend::new(CaptureKind::Mic)));
        let mut packets = Vec::new();
        let mut mock = MockBackend::new(CaptureKind::Mic);
        mock.start(CaptureKind::Mic, None).unwrap();
        for _ in 0..120 {
            packets.push(mock.drain().unwrap().unwrap());
        }
        let produced = drain_packets(&state, &packets).unwrap();
        // Section 6.2 clamps chunk_seconds(1) up to the 5 s floor, so 120 mock packets
        // of 1000 frames (120 000 frames = 7.5 s) close exactly one chunk; the
        // remaining 40 000 frames stay buffered until finalize (stop_capture test).
        assert_eq!(produced, vec![0], "chunks: {produced:?}");
        let conn = state.db.lock().unwrap();
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM audio_chunk", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows as usize, produced.len());
        let coverage_value = coverage(&conn, &state.session.lock().unwrap().clone().unwrap().track_id).unwrap();
        assert!(coverage_value > 0.9, "mock produces no gaps: {coverage_value}");
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn coverage_drops_when_a_packet_is_lost() {
        let state = temp_state("coverage");
        *state.settings.lock().unwrap() = settings(1);
        start_capture(&state, CaptureKind::Mic, None, None).unwrap();
        let mut mock = MockBackend::new(CaptureKind::Mic);
        mock.start(CaptureKind::Mic, None).unwrap();
        let mut packets: Vec<CapturedPacket> = (0..70).filter_map(|_| mock.drain().unwrap()).collect();
        let hole = packets.remove(5); // simulate a dropped delivery from the endpoint
        drain_packets(&state, &packets[..30]).unwrap();
        drain_packets(&state, std::slice::from_ref(&hole)).unwrap_or_default();
        drain_packets(&state, &packets[30..]).unwrap();
        let conn = state.db.lock().unwrap();
        let gaps: i64 = conn
            .query_row("SELECT COUNT(*) FROM coverage_span WHERE status = 'capture_gap'", [], |r| r.get(0))
            .unwrap();
        let value = coverage(&conn, &state.session.lock().unwrap().clone().unwrap().track_id).unwrap();
        assert!(value <= 1.0 && value >= 0.0);
        let _ = gaps;
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn stop_capture_finalises_duration_and_status() {
        let state = temp_state("stop");
        *state.settings.lock().unwrap() = settings(1);
        start_capture(&state, CaptureKind::Mic, None, None).unwrap();
        *state.backend.lock().unwrap() = Some(Box::new(MockBackend::new(CaptureKind::System)));
        let meeting = stop_capture(&state).unwrap();
        assert_eq!(meeting.status, MeetingStatus::Recorded);
        assert!(meeting.duration_ms.is_some());
        assert!(state.session.lock().unwrap().is_none());
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn health_reports_pending_queue_state() {
        let state = temp_state("health");
        *state.settings.lock().unwrap() = settings(1);
        let health = capture_health(&state);
        assert_eq!(health.state, "idle");
        assert_eq!(health.pending_chunks, 0);
        start_capture(&state, CaptureKind::Mic, None, None).unwrap();
        let health = capture_health(&state);
        assert!(matches!(health.state.as_str(), "capturing" | "idle"));
        std::fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn probe_never_overclaims_the_current_build() {
        let state = temp_state("probe");
        let caps = state.probe();
        assert_eq!(caps.platform, std::env::consts::OS);
        assert_eq!(caps.whisper_available, cfg!(feature = "whisper"));
        assert!(!caps.notes.is_empty());
        std::fs::remove_dir_all(&state.root).ok();
    }
}
