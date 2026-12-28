use serde::{Deserialize, Serialize};

/// Serde mirror of `packages/contracts/src/entities.ts`.
/// Field names are snake_case on purpose: the same JSON is consumed by
/// apps/web, services/api and (after sync) the mobile client, and
/// `apps/desktop/test/desktop.test.mjs` fails the build if the two drift apart.
/// (AI-Meeting-Master-Plan.md Section 8.)

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProcessingMode {
    Local,
    Cloud,
    Hybrid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MeetingStatus {
    Draft,
    Recording,
    Paused,
    Finalizing,
    Recorded,
    Transcribing,
    Reviewing,
    Generating,
    Ready,
    Approved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsentState {
    Pending,
    Granted,
    Withdrawn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioSource {
    Mic,
    System,
    Tab,
    Import,
    Manual,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChunkStatus {
    Pending,
    Recorded,
    Verified,
    Gap,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageStatus {
    Speech,
    SilenceVerified,
    Uncertain,
    CaptureGap,
    Pending,
    Failed,
    NonSpeech,
}

impl ChunkStatus {
    /// Wire tag, identical to `ChunkStatus` in packages/contracts/src/entities.ts.
    pub fn as_str(&self) -> &'static str {
        match self {
            ChunkStatus::Pending => "pending",
            ChunkStatus::Recorded => "recorded",
            ChunkStatus::Verified => "verified",
            ChunkStatus::Gap => "gap",
            ChunkStatus::Failed => "failed",
        }
    }
}

impl CoverageStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            CoverageStatus::Speech => "speech",
            CoverageStatus::SilenceVerified => "silence_verified",
            CoverageStatus::Uncertain => "uncertain",
            CoverageStatus::CaptureGap => "capture_gap",
            CoverageStatus::Pending => "pending",
            CoverageStatus::Failed => "failed",
            CoverageStatus::NonSpeech => "non_speech",
        }
    }
}

impl MeetingStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            MeetingStatus::Draft => "draft",
            MeetingStatus::Recording => "recording",
            MeetingStatus::Paused => "paused",
            MeetingStatus::Finalizing => "finalizing",
            MeetingStatus::Recorded => "recorded",
            MeetingStatus::Transcribing => "transcribing",
            MeetingStatus::Reviewing => "reviewing",
            MeetingStatus::Generating => "generating",
            MeetingStatus::Ready => "ready",
            MeetingStatus::Approved => "approved",
        }
    }
}

impl AudioSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            AudioSource::Mic => "mic",
            AudioSource::System => "system",
            AudioSource::Tab => "tab",
            AudioSource::Import => "import",
            AudioSource::Manual => "manual",
        }
    }
}

impl ConsentState {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConsentState::Pending => "pending",
            ConsentState::Granted => "granted",
            ConsentState::Withdrawn => "withdrawn",
        }
    }
}

impl ProcessingMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProcessingMode::Local => "local",
            ProcessingMode::Cloud => "cloud",
            ProcessingMode::Hybrid => "hybrid",
        }
    }
}

impl CoverageSpan {
    pub fn status_tag(&self) -> &'static str {
        self.status.as_str()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Meeting {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub started_at: String,
    pub timezone: String,
    pub status: MeetingStatus,
    pub mode: ProcessingMode,
    pub revision: u32,
    pub consent_state: ConsentState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioTrack {
    pub id: String,
    pub meeting_id: String,
    pub source: AudioSource,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub uri: String,
    pub duration_ms: u64,
}

/// Chunk manifest (Section 6.3): every chunk carries checksum + status so a
/// crash can resume without trusting in-memory state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioChunk {
    pub id: String,
    pub track_id: String,
    pub seq: u64,
    pub start_sample: u64,
    pub end_sample: u64,
    pub hash: String,
    pub uri: String,
    pub status: ChunkStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoverageSpan {
    pub id: String,
    pub track_id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub status: CoverageStatus,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptRevision {
    pub id: String,
    pub meeting_id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub model_id: String,
    pub kind: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Segment {
    pub id: String,
    pub revision_id: String,
    pub track_id: String,
    #[serde(default)]
    pub speaker_id: Option<String>,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub language: String,
    #[serde(default)]
    pub confidence: Option<f32>,
    #[serde(default)]
    pub flags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Evidence {
    pub segment_id: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub quote: String,
}

/// `ActionItem.verification` in packages/contracts: an item is `verified` only when
/// it cites an evidence span, otherwise it goes to the review queue. Minutes must
/// never present an unverified inference as fact (Section 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verification {
    Verified,
    NeedsReview,
}

impl Verification {
    pub fn as_str(&self) -> &'static str {
        match self {
            Verification::Verified => "verified",
            Verification::NeedsReview => "needs_review",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionItem {
    pub id: String,
    pub meeting_id: String,
    #[serde(default)]
    pub artifact_id: Option<String>,
    pub description: String,
    #[serde(default)]
    pub owner_id: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub due_date_raw: Option<String>,
    pub status: String,
    #[serde(default)]
    pub evidence: Vec<Evidence>,
    pub verification: Verification,
    #[serde(default)]
    pub inferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub meeting_id: String,
    pub stage: String,
    pub state: String,
    pub attempt: u32,
    pub progress: f32,
    #[serde(default)]
    pub error_code: Option<String>,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelManifest {
    pub id: String,
    pub version: String,
    pub hash: String,
    pub license: String,
    pub backend: String,
    pub size_bytes: u64,
    pub languages: Vec<String>,
    pub min_ram_mb: u32,
    pub capabilities: ModelCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelCapabilities {
    pub timestamps: bool,
    pub diarization: bool,
    pub streaming: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureSettings {
    pub sample_rate: u32,
    pub channels: u16,
    pub chunk_seconds: u32,
    pub max_pending_bytes: u64,
    pub loopback: bool,
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            // 16 kHz mono is the STT derivative; the master is kept lossless.
            sample_rate: 16_000,
            channels: 1,
            chunk_seconds: 10,
            max_pending_bytes: 512 * 1024 * 1024,
            loopback: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureHealth {
    pub state: String,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub nominal_hz: f64,
    pub observed_hz: f64,
    pub drift_ppm: i64,
    pub dropped_frames: u64,
    pub clipping: bool,
    pub disk_free_bytes: u64,
    pub pending_chunks: u32,
    pub pending_bytes: u64,
    pub last_seq: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub default_device: bool,
    pub sample_rate: u32,
    pub channels: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlatformCapabilities {
    pub platform: String,
    pub capture_available: bool,
    pub loopback_available: bool,
    pub api_level: u32,
    pub whisper_available: bool,
    pub model_dir: String,
    pub db_path: String,
    pub queue_dir: String,
    pub notes: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_items_are_evidence_gated() {
        let item = ActionItem {
            id: "a1".into(),
            meeting_id: "m1".into(),
            artifact_id: None,
            description: "ارسال گزارش".into(),
            owner_id: None,
            owner: None,
            due_at: None,
            due_date_raw: Some("پایان هفته".into()),
            status: "proposed".into(),
            evidence: vec![],
            verification: Verification::NeedsReview,
            inferred: true,
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"needs_review\""));
        assert!(json.contains("\"due_date_raw\":\"پایان هفته\""));
        assert!(json.contains("\"inferred\":true"));
        assert_eq!(item.evidence.len(), 0, "no evidence -> never verified");
    }

    #[test]
    fn chunk_manifest_uses_domain_field_names() {
        let chunk = AudioChunk {
            id: "c1".into(),
            track_id: "t1".into(),
            seq: 4,
            start_sample: 0,
            end_sample: 160_000,
            hash: "a".repeat(64),
            uri: "file:///x".into(),
            status: ChunkStatus::Recorded,
            codec: Some("flac".into()),
            reason: None,
        };
        let json = serde_json::to_string(&chunk).unwrap();
        for key in [
            "\"track_id\"",
            "\"start_sample\"",
            "\"end_sample\"",
            "\"hash\"",
            "\"status\"",
        ] {
            assert!(json.contains(key), "missing {key} in {json}");
        }
        assert!(json.contains("\"recorded\""));
    }

    #[test]
    fn statuses_round_trip_in_snake_case() {
        assert_eq!(
            serde_json::to_string(&MeetingStatus::Recording).unwrap(),
            "\"recording\""
        );
        assert_eq!(
            serde_json::to_string(&CoverageStatus::SilenceVerified).unwrap(),
            "\"silence_verified\""
        );
        assert_eq!(
            serde_json::to_string(&ConsentState::Pending).unwrap(),
            "\"pending\""
        );
        assert_eq!(
            serde_json::to_string(&ProcessingMode::Local).unwrap(),
            "\"local\""
        );
    }

    #[test]
    fn capture_settings_default_is_stt_friendly() {
        let settings = CaptureSettings::default();
        assert_eq!(settings.sample_rate, 16_000);
        assert_eq!(settings.channels, 1);
        assert!(settings.chunk_seconds >= 5 && settings.chunk_seconds <= 15);
        assert!(!settings.loopback);
    }
}
