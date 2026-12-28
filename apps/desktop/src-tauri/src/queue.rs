use crate::models::ChunkStatus;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum QueueError {
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("checksum mismatch for chunk seq {seq}: expected {expected}, got {actual}")]
    Corrupt { seq: u64, expected: String, actual: String },
    #[error("queue full: {pending_bytes} bytes pending, limit {limit}")]
    Backpressure { pending_bytes: u64, limit: u64 },
    #[error("disk low: {free} bytes free, need {needed}")]
    DiskSpace { free: u64, needed: u64 },
}

/// A chunk that is durably on disk and ready to be pushed to the API.
#[derive(Debug, Clone)]
pub struct PendingChunk {
    pub track_id: String,
    pub seq: u64,
    pub start_sample: u64,
    pub end_sample: u64,
    pub hash: String,
    pub path: PathBuf,
    pub bytes: u64,
    pub codec: String,
}

/// Journal line format (append-only, `key=value`):
/// `seq=N start_sample=A end_sample=B hash=H bytes=N status=recorded`
#[derive(Debug, Clone)]
pub struct JournalEntry {
    pub track_id: String,
    pub codec: String,
    pub seq: u64,
    pub start_sample: u64,
    pub end_sample: u64,
    pub hash: String,
    pub bytes: u64,
    pub status: ChunkStatus,
}

/// Durable capture queue (Section 6.2/6.3 of the master plan):
/// * one file per chunk, written atomically through a `.part` temp file;
/// * an append-only journal that is the source of truth after a crash;
/// * sha256 over the payload so a torn write is detected, not guessed;
/// * hard byte budget + free-disk floor that turns into a backpressure error
///   instead of silently dropping audio.
pub struct CaptureQueue {
    root: PathBuf,
    journal: PathBuf,
    max_pending_bytes: u64,
    min_free_bytes: u64,
}

impl CaptureQueue {
    pub fn open(root: impl AsRef<Path>, max_pending_bytes: u64) -> Result<Self, QueueError> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(&root)?;
        fs::create_dir_all(root.join("tracks"))?;
        // `journal` must be computed before `root` is moved into the struct: a struct
        // expression evaluates its fields top-to-bottom (E0382 in the first Windows build).
        let journal = root.join("journal.ndjson");
        Ok(Self {
            root,
            journal,
            max_pending_bytes,
            min_free_bytes: 256 * 1024 * 1024,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn track_dir(&self, track_id: &str) -> PathBuf {
        self.root.join("tracks").join(track_id)
    }

    pub fn sha256_hex(payload: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(payload);
        hasher
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    }

    /// Persist one chunk. Returns the manifest the caller must hand to the API.
    pub fn enqueue(
        &self,
        track_id: &str,
        seq: u64,
        start_sample: u64,
        end_sample: u64,
        payload: &[u8],
        codec: &str,
    ) -> Result<PendingChunk, QueueError> {
        let dir = self.track_dir(track_id);
        fs::create_dir_all(&dir)?;

        let pending = self.pending_bytes(track_id);
        if pending + payload.len() as u64 > self.max_pending_bytes {
            return Err(QueueError::Backpressure {
                pending_bytes: pending,
                limit: self.max_pending_bytes,
            });
        }

        let path = dir.join(format!("{seq:08}.{codec}"));
        let temp = dir.join(format!("{seq:08}.{codec}.part"));

        // Durability before rename: capture must survive a power loss. Note that
        // `sync_all` maps to FlushFileBuffers, which requires a *write* handle - the
        // earlier `File::open(&temp)` worked on Linux but failed on Windows with
        // ERROR_ACCESS_DENIED, and that single bug made every queue test red in CI run
        // 52378618539.
        {
            let mut writer = BufWriter::new(File::create(&temp)?);
            writer.write_all(payload)?;
            writer.flush()?;
            writer.get_ref().sync_all()?;
        }
        fs::rename(&temp, &path)?;

        let hash = Self::sha256_hex(payload);
        self.append_journal(&JournalEntry {
            track_id: track_id.to_string(),
            codec: codec.to_string(),
            seq,
            start_sample,
            end_sample,
            hash: hash.clone(),
            bytes: payload.len() as u64,
            status: ChunkStatus::Recorded,
        })?;

        Ok(PendingChunk {
            track_id: track_id.to_string(),
            seq,
            start_sample,
            end_sample,
            hash,
            path,
            bytes: payload.len() as u64,
            codec: codec.to_string(),
        })
    }

    fn append_journal(&self, entry: &JournalEntry) -> Result<(), QueueError> {
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.journal)?;
        let line = format!(
            "{{\"track_id\":\"{}\",\"codec\":\"{}\",\"seq\":{},\"start_sample\":{},\"end_sample\":{},\"hash\":\"{}\",\"bytes\":{},\"status\":\"{}\"}}\n",
            entry.track_id,
            entry.codec,
            entry.seq,
            entry.start_sample,
            entry.end_sample,
            entry.hash,
            entry.bytes,
            status_tag(&entry.status)
        );
        file.write_all(line.as_bytes())?;
        file.flush()?;
        // The coverage ledger is only trustworthy if the record survives a crash, so the
        // journal entry is fsynced before the caller is told the chunk exists.
        file.sync_all()?;
        Ok(())
    }

    /// Replay the journal after a crash. Entries whose file is missing or whose
    /// checksum no longer matches are reported as gaps instead of being trusted.
    pub fn recover(&self, track_id: &str) -> Result<Recovery, QueueError> {
        let mut recovered = Vec::new();
        let mut corrupt = Vec::new();
        let mut missing = Vec::new();

        if !self.journal.exists() {
            return Ok(Recovery {
                chunks: recovered,
                corrupt,
                missing,
                next_seq: 0,
            });
        }

        let text = fs::read_to_string(&self.journal)?;
        for line in text.lines() {
            let value: serde_json::Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => continue, // torn journal line: ignore, never crash capture
            };
            let seq = value["seq"].as_u64().unwrap_or(u64::MAX);
            let hash = value["hash"].as_str().unwrap_or_default().to_string();
            let track = value["track_id"]
                .as_str()
                .unwrap_or(track_id)
                .to_string();
            if track != track_id {
                continue;
            }
            let codec = value["codec"].as_str().unwrap_or("pcm").to_string();
            let start_sample = value["start_sample"].as_u64().unwrap_or(0);
            let end_sample = value["end_sample"].as_u64().unwrap_or(0);
            let path = self.track_dir(track_id).join(format!("{seq:08}.{codec}"));
            if !path.exists() {
                missing.push(seq);
                continue;
            }
            let bytes = fs::read(&path)?;
            let actual = Self::sha256_hex(&bytes);
            if actual != hash {
                corrupt.push(QueueError::Corrupt {
                    seq,
                    expected: hash,
                    actual,
                });
                continue;
            }
            recovered.push(PendingChunk {
                track_id: track_id.to_string(),
                seq,
                start_sample,
                end_sample,
                hash,
                path,
                bytes: bytes.len() as u64,
                codec,
            });
        }

        let next_seq = recovered.iter().map(|c| c.seq + 1).max().unwrap_or(0);
        Ok(Recovery {
            chunks: recovered,
            corrupt,
            missing,
            next_seq,
        })
    }

    /// Mark a chunk uploaded: the file is removed and the journal records it,
    /// so re-running the same upload is a no-op (idempotent resume).
    pub fn mark_flushed(&self, chunk: &PendingChunk) -> Result<(), QueueError> {
        if chunk.path.exists() {
            fs::remove_file(&chunk.path)?;
        }
        self.append_journal(&JournalEntry {
            track_id: chunk.track_id.clone(),
            codec: chunk.codec.clone(),
            seq: chunk.seq,
            start_sample: chunk.start_sample,
            end_sample: chunk.end_sample,
            hash: chunk.hash.clone(),
            bytes: chunk.bytes,
            status: ChunkStatus::Verified,
        })
    }

    pub fn pending(&self, track_id: &str) -> Vec<PendingChunk> {
        let dir = self.track_dir(track_id);
        let Ok(entries) = fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().map(|e| e == "part").unwrap_or(false) {
                let _ = fs::remove_file(&path); // torn write from a crash
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(seq) = stem.parse::<u64>() else { continue };
            let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let codec = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("pcm")
                .to_string();
            out.push(PendingChunk {
                track_id: track_id.to_string(),
                seq,
                start_sample: 0,
                end_sample: 0,
                hash: String::new(),
                path,
                bytes,
                codec,
            });
        }
        out.sort_by_key(|c| c.seq);
        out
    }

    pub fn pending_bytes(&self, track_id: &str) -> u64 {
        self.pending(track_id).iter().map(|c| c.bytes).sum()
    }

    /// Free bytes on the volume holding the queue.
    ///
    /// LIMITATION (docs/ACCEPTANCE.md §4): a portable, dependency-free probe does not
    /// exist here — `std::fs` has no statvfs. On Windows the real number comes from
    /// `GetDiskFreeSpaceExW` (`#[cfg(windows)]` below, marked for the first Windows
    /// build); on other platforms the probe reports `None` = *unknown*, and
    /// `ensure_disk_headroom` treats "unknown" as "do not block capture" instead of
    /// pretending it measured something.
    pub fn free_disk_bytes(&self) -> Option<u64> {
        #[cfg(all(windows, feature = "wasapi"))]
        {
            windows_probe_free_bytes(&self.root)
        }
        #[cfg(not(all(windows, feature = "wasapi")))]
        {
            fs::metadata(&self.root).ok()?;
            None
        }
    }

    pub fn ensure_disk_headroom(&self, needed: u64) -> Result<(), QueueError> {
        // The policy is a pure function so it is unit-testable without a full disk.
        headroom_decision(self.free_disk_bytes(), self.min_free_bytes, needed)
    }
}

/// Real free-bytes probe for the queue volume.
///
/// WINDOWS-CHECK: untested here (no Windows toolchain in CI, docs/BLOCKERS.md §10-11);
/// `GetDiskFreeSpaceExW` is the documented API and the wide path needs the same
/// UTF-16 conversion the WASAPI backend uses.
#[cfg(all(windows, feature = "wasapi"))]
fn windows_probe_free_bytes(path: &Path) -> Option<u64> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut free_available = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            windows::core::PCWSTR(wide.as_ptr()),
            Some(&mut free_available),
            Some(&mut total),
            Some(&mut total_free),
        )
    };
    // WINDOWS-CHECK: windows-rs 0.58 returns Result<()> where the C API
    // returns BOOL, so there is no `.as_bool()` to call here.
    if ok.is_ok() {
        Some(free_available.min(total))
    } else {
        None
    }
}

/// Disk policy, separated from the OS probe:
/// * `Some(free)` below the floor -> `DiskSpace` (capture must stop *announcing* itself,
///   never silently drop frames);
/// * `None` (unknown) -> allowed, but the caller surfaces it in `CaptureHealth` so the UI
///   can warn that the floor is not being enforced.
pub fn headroom_decision(
    free: Option<u64>,
    min_free_bytes: u64,
    needed: u64,
) -> Result<(), QueueError> {
    match free {
        Some(free) if free < min_free_bytes.max(needed) => Err(QueueError::DiskSpace {
            free,
            needed: min_free_bytes,
        }),
        _ => Ok(()),
    }
}

/// Journal status tag matches the `ChunkStatus` wire format in
/// `packages/contracts/src/entities.ts` (lowercase snake_case).
fn status_tag(status: &ChunkStatus) -> &'static str {
    match status {
        ChunkStatus::Pending => "pending",
        ChunkStatus::Recorded => "recorded",
        ChunkStatus::Verified => "verified",
        ChunkStatus::Gap => "gap",
        ChunkStatus::Failed => "failed",
    }
}

pub struct Recovery {
    pub chunks: Vec<PendingChunk>,
    pub corrupt: Vec<QueueError>,
    pub missing: Vec<u64>,
    pub next_seq: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mi-queue-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn enqueue_then_recover_roundtrip() {
        let dir = temp_dir("roundtrip");
        let queue = CaptureQueue::open(&dir, 1024 * 1024).unwrap();
        let payload = vec![1u8; 4096];
        let chunk = queue
            .enqueue("t1", 0, 0, 160_000, &payload, "pcm")
            .expect("enqueue");
        assert_eq!(chunk.hash, CaptureQueue::sha256_hex(&payload));
        assert!(chunk.path.exists());

        let recovery = queue.recover("t1").unwrap();
        assert_eq!(recovery.chunks.len(), 1);
        assert_eq!(recovery.next_seq, 1);
        assert!(recovery.corrupt.is_empty());

        queue.mark_flushed(&chunk).unwrap();
        assert!(queue.pending("t1").is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backpressure_refuses_instead_of_dropping_audio() {
        let dir = temp_dir("backpressure");
        let queue = CaptureQueue::open(&dir, 8 * 1024).unwrap();
        let payload = vec![7u8; 6 * 1024];
        queue.enqueue("t2", 0, 0, 1, &payload, "pcm").unwrap();
        let err = queue
            .enqueue("t2", 1, 1, 2, &payload, "pcm")
            .expect_err("must hit the byte budget");
        assert!(matches!(err, QueueError::Backpressure { .. }));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_floor_policy_is_explicit() {
        // unknown free space must not block capture...
        assert!(headroom_decision(None, 1024, 1024).is_ok());
        // ...but a measured value below the floor must, instead of dropping frames
        let err = headroom_decision(Some(100), 1024 * 1024, 4096).unwrap_err();
        assert!(matches!(err, QueueError::DiskSpace { free: 100, .. }));
        assert!(headroom_decision(Some(64 * 1024 * 1024), 1024 * 1024, 4096).is_ok());
        // the needed bytes win when they exceed the floor
        assert!(headroom_decision(Some(2048), 1024, 8192).is_err());
    }

    #[test]
    fn corrupt_chunk_is_reported_not_silently_used() {
        let dir = temp_dir("corrupt");
        let queue = CaptureQueue::open(&dir, 1024 * 1024).unwrap();
        let chunk = queue
            .enqueue("t3", 0, 0, 1, &[3u8; 2048], "pcm")
            .expect("enqueue");
        fs::write(&chunk.path, vec![9u8; 2048]).unwrap();
        let recovery = queue.recover("t3").unwrap();
        assert!(recovery.chunks.is_empty());
        assert_eq!(recovery.corrupt.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
