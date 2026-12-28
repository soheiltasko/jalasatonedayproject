//! Local SQLite store (Section 8 of the master plan).
//!
//! * UTC storage, integer ms/sample indexes, UUID text PKs, foreign keys ON.
//! * `schema_version` migration table — never `CREATE TABLE IF NOT EXISTS` drift.
//! * FTS5 index over a **separate normalized text column**: the immutable raw
//!   transcript is never rewritten by normalization (Section 6.10).
//! * Logical delete + refcounted file GC: a chunk row is the only owner of its
//!   file, so a crash between rename and insert never orphans audio.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;


pub const LATEST_MIGRATION: i64 = 3;

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| format!("open db: {e}"))?;
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| e.to_string())?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn open_in_memory() -> Result<Connection, String> {
    let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| e.to_string())?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );",
    )
    .map_err(|e| e.to_string())?;

    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);

    for version in (current + 1)..=LATEST_MIGRATION {
        apply_migration(conn, version)?;
        conn.execute(
            "INSERT INTO schema_version (version, applied_at) VALUES (?1, datetime('now'))",
            params![version],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn apply_migration(conn: &Connection, version: i64) -> Result<(), String> {
    match version {
        1 => conn.execute_batch(
            "CREATE TABLE workspace (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, locale TEXT NOT NULL,
                default_mode TEXT NOT NULL CHECK (default_mode IN ('local','cloud','hybrid')),
                allow_cloud_fallback INTEGER NOT NULL DEFAULT 0,
                retention_days INTEGER, created_at TEXT NOT NULL);

             CREATE TABLE meeting (
                id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id),
                title TEXT NOT NULL, started_at TEXT NOT NULL, timezone TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('draft','recording','paused','finalizing',
                    'recorded','transcribing','reviewing','generating','ready','approved')),
                mode TEXT NOT NULL CHECK (mode IN ('local','cloud','hybrid')),
                revision INTEGER NOT NULL DEFAULT 1,
                consent_state TEXT NOT NULL DEFAULT 'pending'
                    CHECK (consent_state IN ('pending','granted','withdrawn')),
                language TEXT, duration_ms INTEGER, folder TEXT, tags TEXT,
                starred INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
                notes TEXT, deleted_at TEXT, purged_at TEXT);
             CREATE INDEX meeting_date_idx ON meeting (workspace_id, started_at DESC);

             CREATE TABLE participant (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                display_name TEXT NOT NULL, role TEXT, confirmed INTEGER NOT NULL DEFAULT 0);

             CREATE TABLE audio_track (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                source TEXT NOT NULL CHECK (source IN ('mic','system','tab','import','manual')),
                codec TEXT NOT NULL, sample_rate INTEGER NOT NULL, channels INTEGER NOT NULL,
                uri TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0);

             CREATE TABLE audio_chunk (
                id TEXT PRIMARY KEY, track_id TEXT NOT NULL REFERENCES audio_track(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL, start_sample INTEGER NOT NULL, end_sample INTEGER NOT NULL,
                hash TEXT NOT NULL, uri TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('pending','recorded','verified','gap','failed')),
                byte_length INTEGER NOT NULL DEFAULT 0, rms REAL,
                UNIQUE (track_id, seq));

             CREATE TABLE coverage_span (
                id TEXT PRIMARY KEY, track_id TEXT NOT NULL REFERENCES audio_track(id) ON DELETE CASCADE,
                start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('speech','silence_verified','uncertain',
                    'capture_gap','pending','failed','non_speech')),
                reason TEXT);
             CREATE INDEX coverage_track_idx ON coverage_span (track_id, start_ms);",
        )
        .map_err(|e| format!("migration 1: {e}")),
        2 => conn.execute_batch(
            "CREATE TABLE speaker (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                label TEXT NOT NULL, participant_id TEXT REFERENCES participant(id) ON DELETE SET NULL);

             CREATE TABLE transcript_revision (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                parent_id TEXT REFERENCES transcript_revision(id) ON DELETE SET NULL,
                model_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('raw','normalized','human_edited')),
                created_at TEXT NOT NULL);

             CREATE TABLE segment (
                id TEXT PRIMARY KEY, revision_id TEXT NOT NULL REFERENCES transcript_revision(id) ON DELETE CASCADE,
                track_id TEXT NOT NULL, speaker_id TEXT REFERENCES speaker(id) ON DELETE SET NULL,
                start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
                text TEXT NOT NULL, text_normalized TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL, confidence REAL, flags TEXT NOT NULL DEFAULT '[]',
                etag INTEGER NOT NULL DEFAULT 1, updated_at TEXT, edited_by TEXT);
             CREATE INDEX segment_revision_idx ON segment (revision_id, start_ms);

             CREATE TABLE segment_fts (
                content TEXT, normalized TEXT,
                start_ms INTEGER, end_ms INTEGER, speaker_id TEXT, segment_id TEXT
             );
             CREATE VIRTUAL TABLE segment_fts_index USING fts5(
                content, normalized, segment_id UNINDEXED, start_ms UNINDEXED,
                tokenize = 'unicode61 remove_diacritics 2');

             CREATE TABLE artifact (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                revision_id TEXT NOT NULL, type TEXT NOT NULL, schema_version TEXT NOT NULL,
                content TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('draft','needs_review','stale','approved')),
                approved_by TEXT, approved_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

             CREATE TABLE action_item (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                artifact_id TEXT REFERENCES artifact(id) ON DELETE SET NULL,
                description TEXT NOT NULL, owner_id TEXT, owner TEXT,
                due_at TEXT, due_date_raw TEXT,
                status TEXT NOT NULL CHECK (status IN ('proposed','confirmed','in_progress','done','cancelled')),
                evidence TEXT NOT NULL DEFAULT '[]',
                verification TEXT NOT NULL CHECK (verification IN ('verified','needs_review')),
                inferred INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

             CREATE TABLE job (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                stage TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('queued','running','completed','failed','partial','cancelled')),
                attempt INTEGER NOT NULL DEFAULT 1, progress REAL NOT NULL DEFAULT 0,
                error_code TEXT, idempotency_key TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0);
             CREATE INDEX job_state_idx ON job (state, stage);

             CREATE TABLE consent_record (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                method TEXT NOT NULL, recorded_at TEXT NOT NULL, scope TEXT NOT NULL, withdrawn_at TEXT);

             CREATE TABLE attachment (
                id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE CASCADE,
                uri TEXT NOT NULL, hash TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL);

             CREATE TABLE audit_event (
                id TEXT PRIMARY KEY, actor TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL,
                timestamp TEXT NOT NULL, metadata_redacted TEXT NOT NULL DEFAULT '{}');

             CREATE TABLE pending_upload (
                chunk_id TEXT PRIMARY KEY REFERENCES audio_chunk(id) ON DELETE CASCADE,
                attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT);",
        )
        .map_err(|e| format!("migration 2: {e}")),
        3 => conn.execute_batch(
            "CREATE TABLE settings (
                key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

             -- Secrets live here only as references. The value itself belongs in the
             -- OS credential store (Windows Credential Manager / DPAPI) — Section 13.
             CREATE TABLE provider_secret_ref (
                id TEXT PRIMARY KEY, base_url TEXT NOT NULL, label TEXT NOT NULL,
                masked_key TEXT NOT NULL, secret_ref TEXT NOT NULL, created_at TEXT NOT NULL);

             CREATE TABLE model_install (
                id TEXT PRIMARY KEY, version TEXT NOT NULL, hash TEXT NOT NULL, license TEXT NOT NULL,
                path TEXT NOT NULL, size_bytes INTEGER NOT NULL, installed_at TEXT NOT NULL);",
        )
        .map_err(|e| format!("migration 3: {e}")),
        other => Err(format!("unknown migration {other}")),
    }
}

// --- helpers used by the commands ----------------------------------------

pub fn chunk_file_refs(conn: &Connection, meeting_id: &str) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(
            "SELECT chunk.uri FROM audio_chunk chunk
             JOIN audio_track track ON track.id = chunk.track_id
             WHERE track.meeting_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![meeting_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn mark_meeting_deleted(conn: &Connection, meeting_id: &str, purge: bool) -> Result<usize, String> {
    if purge {
        conn.execute("DELETE FROM meeting WHERE id = ?1", params![meeting_id])
            .map_err(|e| e.to_string())
    } else {
        conn.execute(
            "UPDATE meeting SET deleted_at = datetime('now'), archived = 1 WHERE id = ?1",
            params![meeting_id],
        )
        .map_err(|e| e.to_string())
    }
}

/// Garbage collection: files no longer referenced by a chunk row are removed.
/// `keep` protects files that are still being uploaded.
pub fn orphan_files(
    conn: &Connection,
    candidates: &[String],
    keep: &[String],
) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare("SELECT 1 FROM audio_chunk WHERE uri = ?1 LIMIT 1")
        .map_err(|e| e.to_string())?;
    let out = candidates
        .iter()
        .filter(|uri| !keep.iter().any(|kept| kept == *uri))
        .filter(|uri| {
            statement
                .exists(params![uri.as_str()])
                .unwrap_or(true) // on error, keep the file — never delete blindly
                == false
        })
        .cloned()
        .collect();
    Ok(out)
}

pub fn search_segments(conn: &Connection, query: &str) -> Result<Vec<(String, String, i64)>, String> {
    let mut statement = conn
        .prepare(
            "SELECT segment_id, content, start_ms FROM segment_fts_index
             WHERE segment_fts_index MATCH ?1 ORDER BY rank LIMIT 50",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![query], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_idempotent_and_reach_the_latest_version() {
        let conn = open_in_memory().unwrap();
        migrate(&conn).unwrap(); // second run must be a no-op
        let version: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, LATEST_MIGRATION);
    }

    #[test]
    fn foreign_keys_cascade_a_deleted_meeting() {
        let conn = open_in_memory().unwrap();
        conn.execute(
            "INSERT INTO workspace (id, name, locale, default_mode, created_at)
             VALUES ('w1','W','fa-IR','local', datetime('now'))",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO meeting (id, workspace_id, title, started_at, timezone, status, mode)
             VALUES ('m1','w1','t','2026-01-01T00:00:00Z','Asia/Tehran','draft','local')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_track (id, meeting_id, source, codec, sample_rate, channels, uri)
             VALUES ('t1','m1','mic','pcm',16000,1,'file:///t1.wav')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_chunk (id, track_id, seq, start_sample, end_sample, hash, uri, status)
             VALUES ('c1','t1',0,0,160000,'h','file:///c1.pcm','recorded')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM meeting WHERE id = 'm1'", []).unwrap();
        let chunks: i64 = conn
            .query_row("SELECT COUNT(*) FROM audio_chunk", [], |r| r.get(0))
            .unwrap();
        assert_eq!(chunks, 0, "chunk rows must cascade");
    }

    #[test]
    fn status_checks_reject_unknown_states() {
        let conn = open_in_memory().unwrap();
        conn.execute(
            "INSERT INTO workspace (id, name, locale, default_mode, created_at)
             VALUES ('w2','W','fa-IR','local', datetime('now'))",
            [],
        )
        .unwrap();
        let err = conn.execute(
            "INSERT INTO meeting (id, workspace_id, title, started_at, timezone, status, mode)
             VALUES ('m2','w2','t','2026-01-01T00:00:00Z','Asia/Tehran','done','local')",
            [],
        );
        assert!(err.is_err(), "CHECK constraint must reject unknown status");
    }

    #[test]
    fn fts_search_finds_normalized_text() {
        let conn = open_in_memory().unwrap();
        conn.execute(
            "INSERT INTO segment_fts_index (content, normalized, segment_id, start_ms)
             VALUES ('قرار شد گزارش ارسال شود','قرار شد گزارش ارسال شود','s1',12000)",
            [],
        )
        .unwrap();
        let hits = search_segments(&conn, "گزارش").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].0, "s1");
    }

    #[test]
    fn orphan_gc_never_deletes_referenced_files() {
        let conn = open_in_memory().unwrap();
        conn.execute(
            "INSERT INTO workspace (id, name, locale, default_mode, created_at)
             VALUES ('w3','W','fa-IR','local', datetime('now'))",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO meeting (id, workspace_id, title, started_at, timezone, status, mode)
             VALUES ('m3','w3','t','2026-01-01T00:00:00Z','Asia/Tehran','recorded','local')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_track (id, meeting_id, source, codec, sample_rate, channels, uri)
             VALUES ('t3','m3','mic','pcm',16000,1,'file:///t3.wav')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_chunk (id, track_id, seq, start_sample, end_sample, hash, uri, status)
             VALUES ('c3','t3',0,0,10,'h','file:///kept.pcm','recorded')",
            [],
        )
        .unwrap();
        let orphans = orphan_files(
            &conn,
            &["file:///kept.pcm".into(), "file:///gone.pcm".into()],
            &[],
        )
        .unwrap();
        assert_eq!(orphans, vec!["file:///gone.pcm".to_string()]);
    }
}
