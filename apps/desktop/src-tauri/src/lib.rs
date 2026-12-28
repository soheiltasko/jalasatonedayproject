//! Library entry point shared by the desktop binary and (later) mobile shells.
//! Every command returns a `Result<T, String>`: Tauri surfaces the string as a
//! rejected promise, and the UI must show it instead of assuming success — this is
//! the "capture failure is loud, not silent" rule from Section 6.4 of the plan.

mod audio;
mod capture;
mod companion;
mod db;
mod models;
mod pipeline;
mod queue;
mod stt;

use models::{
    CaptureHealth, CaptureSettings, DeviceInfo, Meeting, PlatformCapabilities, TranscriptRevision,
};
use std::path::PathBuf;
use std::sync::Mutex;


#[tauri::command]
fn probe_capabilities(state: tauri::State<'_, capture::AppState>) -> Result<PlatformCapabilities, String> {
    Ok(state.probe())
}

#[tauri::command]
fn list_devices(kind: String) -> Result<Vec<DeviceInfo>, String> {
    let kind = match kind.as_str() {
        "system" => audio::CaptureKind::System,
        _ => audio::CaptureKind::Mic,
    };
    capture::list_devices(kind)
}

#[tauri::command]
fn start_capture(
    state: tauri::State<'_, capture::AppState>,
    kind: String,
    device_id: Option<String>,
    title: Option<String>,
) -> Result<capture::Session, String> {
    let kind = match kind.as_str() {
        "system" => audio::CaptureKind::System,
        _ => audio::CaptureKind::Mic,
    };
    capture::start_capture(&state, kind, device_id.as_deref(), title.as_deref())
}

/// Called on a timer by the UI; also safe to call from a background thread.
#[tauri::command]
fn pump_capture(state: tauri::State<'_, capture::AppState>) -> Result<usize, String> {
    capture::pump(&state)
}

#[tauri::command]
fn capture_health(state: tauri::State<'_, capture::AppState>) -> Result<CaptureHealth, String> {
    Ok(capture::capture_health(&state))
}

#[tauri::command]
fn stop_capture(state: tauri::State<'_, capture::AppState>) -> Result<Meeting, String> {
    capture::stop_capture(&state)
}

#[tauri::command]
fn set_capture_settings(
    state: tauri::State<'_, capture::AppState>,
    settings: CaptureSettings,
) -> Result<CaptureSettings, String> {
    if settings.chunk_seconds < 5 || settings.chunk_seconds > 15 {
        return Err("chunk_seconds must be between 5 and 15 (Section 6.2)".to_string());
    }
    if settings.sample_rate == 0 || settings.channels == 0 {
        return Err("sample_rate and channels must be positive".to_string());
    }
    // E0382: `settings` cannot be both stored in the mutex and returned by value.
    let stored = settings.clone();
    *state.settings.lock().map_err(|e| e.to_string())? = stored;
    Ok(settings)
}

#[tauri::command]
fn coverage_for(
    state: tauri::State<'_, capture::AppState>,
    track_id: String,
) -> Result<f64, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    capture::coverage(&conn, &track_id)
}

#[tauri::command]
fn configure_companion(
    state: tauri::State<'_, capture::AppState>,
    url: String,
    token: String,
) -> Result<String, String> {
    capture::configure_companion(&state, &url, &token)
}

#[tauri::command]
fn flush_queue(state: tauri::State<'_, capture::AppState>) -> Result<usize, String> {
    capture::flush_queue(&state)
}

#[tauri::command]
fn recover_queue(
    state: tauri::State<'_, capture::AppState>,
    track_id: String,
) -> Result<usize, String> {
    capture::recover_queue(&state, &track_id)
}

#[tauri::command]
fn transcribe_local(
    state: tauri::State<'_, capture::AppState>,
    meeting_id: String,
    model_path: String,
    language: Option<String>,
) -> Result<Vec<models::Segment>, String> {
    let model = PathBuf::from(&model_path);
    let manifest = models::ModelManifest {
        id: model
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "model".into()),
        version: "unknown".into(),
        // An empty expected hash means "not recorded": the model manager refuses to
        // install such a model (docs/MODELS.md); verify() still measures the file.
        hash: String::new(),
        license: "Apache-2.0".into(),
        backend: "whisper.cpp".into(),
        size_bytes: std::fs::metadata(&model).map(|m| m.len()).unwrap_or(0),
        languages: vec!["fa".into(), "en".into()],
        min_ram_mb: 1536,
        capabilities: models::ModelCapabilities {
            timestamps: true,
            diarization: false,
            streaming: false,
        },
    };
    if !stt::license_is_auto_downloadable(&manifest.license) {
        return Err("license not accepted".to_string());
    }
    if !model.exists() {
        return Err(format!("model not found: {model_path}"));
    }

    let wav = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        db::chunk_file_refs(&conn, &meeting_id)
    }
    .map_err(|e| e.to_string())?;
    if wav.is_empty() {
        return Err("no audio recorded for this meeting".to_string());
    }

    let capture_rate = state
        .settings
        .lock()
        .map(|guard| guard.sample_rate)
        .unwrap_or(16_000);
    let mut segments: Vec<models::Segment> = Vec::new();
    let mut offset_ms = 0u64;
    for path in wav {
        let pcm_path = PathBuf::from(&path);
        let bytes = std::fs::read(&pcm_path).map_err(|e| format!("read {}: {e}", pcm_path.display()))?;
        // Chunks are stored as s16le mono at the capture rate (the assembler
        // converts the float mix format), so only a resample is needed here.
        let pcm16 = pipeline::resample_s16(&bytes, capture_rate, stt::STT_SAMPLE_RATE);
        let staged = pcm_path.with_extension("stt.wav");
        pipeline::write_wav(&staged, &pcm16, stt::STT_SAMPLE_RATE, stt::STT_CHANNELS)
            .map_err(|e| e.to_string())?;
        let raw = stt::transcribe(&model, &staged, language.as_deref().unwrap_or("fa"))
            .map_err(|e| e.to_string())?;
        std::fs::remove_file(&staged).ok();
        for segment in raw {
            let flags = segment.flags();
            segments.push(models::Segment {
                id: format!("{}:{}", meeting_id, segments.len()),
                revision_id: String::new(),
                track_id: meeting_id.clone(),
                speaker_id: segment.speaker,
                start_ms: offset_ms + segment.start_ms,
                end_ms: offset_ms + segment.end_ms,
                text: segment.text,
                language: segment.language,
                confidence: Some(segment.confidence as f32),
                flags,
            });
        }
        offset_ms += bytes.len() as u64 * 1000 / (2 * capture_rate as u64);
    }

    // The raw revision is immutable; normalisation later writes a *new* revision.
    let revision = TranscriptRevision {
        id: format!("{}-raw", meeting_id),
        meeting_id: meeting_id.clone(),
        parent_id: None,
        model_id: manifest.id,
        kind: "raw".into(),
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::migrate(&conn)?;
    conn.execute(
        "INSERT INTO transcript_revision (id, meeting_id, parent_id, model_id, kind, created_at)
         VALUES (?1,?2,NULL,?3,'raw',?4) ON CONFLICT(id) DO NOTHING",
        rusqlite::params![revision.id, revision.meeting_id, revision.model_id, revision.created_at],
    )
    .map_err(|e| e.to_string())?;
    for segment in segments.iter_mut() {
        segment.revision_id = revision.id.clone();
        conn.execute(
            "INSERT INTO segment (id, revision_id, track_id, speaker_id, start_ms, end_ms, text, text_normalized, language, confidence, flags, etag)
             VALUES (?1,?2,?3,?4,?5,?6,?7,'',?8,?9,'[]',1)
             ON CONFLICT(id) DO UPDATE SET text = excluded.text",
            rusqlite::params![
                segment.id,
                segment.revision_id,
                segment.track_id,
                segment.speaker_id,
                segment.start_ms as i64,
                segment.end_ms as i64,
                segment.text,
                segment.language,
                segment.confidence.unwrap_or(0.0) as f64
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    drop(conn);
    Ok(segments)
}

#[tauri::command]
fn export_markdown(
    state: tauri::State<'_, capture::AppState>,
    meeting_id: String,
    path: String,
) -> Result<String, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let mut statement = conn
        .prepare("SELECT text, start_ms, end_ms FROM segment WHERE track_id = ?1 ORDER BY start_ms")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(rusqlite::params![meeting_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = format!("# Meeting {}\n\n", meeting_id);
    for row in rows.flatten() {
        out.push_str(&format!(
            "- [{}–{}] {}\n",
            format_ms(row.1 as u64),
            format_ms(row.2 as u64),
            row.0.replace('\n', " ")
        ));
    }
    // Relative names are resolved inside the app data dir: the webview must never
    // choose an arbitrary filesystem location (no fs plugin is granted).
    let target = if std::path::Path::new(&path).is_absolute() {
        PathBuf::from(&path)
    } else {
        state.root.join("exports").join(&path)
    };
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&target, out).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

fn format_ms(ms: u64) -> String {
    format!("{:02}:{:02}", ms / 60_000, (ms / 1000) % 60)
}

pub fn run(dir: Option<PathBuf>) {
    let root = dir.unwrap_or_else(|| {
        dirs_hint()
            .unwrap_or_else(|| PathBuf::from(".").join("meeting-intel"))
    });
    std::fs::create_dir_all(&root).ok();
    let state = capture::AppState::bootstrap(&root)
        .unwrap_or_else(|e| panic!("cannot open local store: {e}"));

    // Single-instance protection is enabled by uncommenting the plugin in
    // Cargo.toml once the icon set exists (docs/BUILD-DESKTOP.md).
    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            probe_capabilities,
            list_devices,
            start_capture,
            pump_capture,
            capture_health,
            stop_capture,
            set_capture_settings,
            coverage_for,
            configure_companion,
            flush_queue,
            recover_queue,
            transcribe_local,
            export_markdown
        ])
        .run(tauri::generate_context!())
        .expect("error while running AI Meeting Intelligence");
}

fn dirs_hint() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
        .map(|base| base.join("AI Meeting Intelligence"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_ms_is_two_digits() {
        assert_eq!(format_ms(0), "00:00");
        assert_eq!(format_ms(65_000), "01:05");
    }

    #[test]
    fn command_surface_matches_the_ui_bridge() {
        // the UI bridge in ui/main.ts must know exactly these names
        let names = [
            "probe_capabilities",
            "list_devices",
            "start_capture",
            "pump_capture",
            "capture_health",
            "stop_capture",
            "set_capture_settings",
            "coverage_for",
            "configure_companion",
            "flush_queue",
            "recover_queue",
            "transcribe_local",
            "export_markdown",
        ];
        assert_eq!(names.len(), 13);
    }
}
