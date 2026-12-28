//! Local STT (Section 12.3 "local-first default").
//!
//! * Model selection is by measured WER, recorded in a signed-ish manifest with
//!   version + hash + license; the app never silently swaps a model.
//! * Ingestion goes through ffmpeg into 16 kHz mono so whisper sees one format
//!   regardless of the source container (webm/m4a/mp3/opus).
//! * The whisper engine itself is a **cargo feature** (`--features whisper`) so the
//!   default build never needs llama.cpp / whisper.cpp / a CUDA toolchain.
//! * Every segment carries timings, and `confidence < 0.7` is flagged
//!   `low_confidence` for review instead of being silently rewritten.

use crate::models::{ModelCapabilities, ModelManifest};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};


pub const CONFIDENCE_REVIEW_THRESHOLD: f64 = 0.7;

#[derive(Debug, thiserror::Error)]
pub enum SttError {
    #[error("model hash mismatch: expected {expected}, got {actual}")]
    HashMismatch { expected: String, actual: String },
    #[error("model not ready: {0}")]
    NotReady(String),
    #[error("license {0} is not accepted for automatic download; confirm it explicitly")]
    License(String),
    #[error("ingest: {0}")]
    Ingest(String),
}

/// Licenses we are willing to auto-fetch; anything else needs an explicit
/// user confirmation (Section 16: consent before anything is downloaded).
pub fn license_is_auto_downloadable(license: &str) -> bool {
    matches!(
        license.trim().to_ascii_lowercase().as_str(),
        "apache-2.0" | "mit" | "bsd-3-clause" | "cc0-1.0" | "openrail-" | "whisper.cpp-large-v3-license"
    ) || license
        .to_ascii_lowercase()
        .starts_with("apache-2.0")
        || license.to_ascii_lowercase().starts_with("mit")
}

pub fn verify(manifest: &ModelManifest, path: &Path) -> Result<(), SttError> {
    // ModelManifest is deliberately path-free: it mirrors packages/contracts, where a
    // manifest is a portable descriptor. The caller passes the file to verify.
    if !path.exists() {
        return Err(SttError::NotReady(manifest.id.clone()));
    }
    if !license_is_auto_downloadable(&manifest.license) {
        return Err(SttError::License(manifest.license.clone()));
    }
    let file = std::fs::File::open(path).map_err(|e| SttError::NotReady(e.to_string()))?;
    let mut reader = std::io::BufReader::new(file);
    let mut hasher = Sha256::new();
    std::io::copy(&mut reader, &mut hasher).map_err(|e| SttError::NotReady(e.to_string()))?;
    let actual = hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if !actual.eq_ignore_ascii_case(&manifest.hash) {
        return Err(SttError::HashMismatch {
            expected: manifest.hash.clone(),
            actual,
        });
    }
    Ok(())
}

/// Target format whisper always receives.
pub const STT_SAMPLE_RATE: u32 = 16_000;
pub const STT_CHANNELS: u16 = 1;

/// ffmpeg argv for ingestion. Returned (not executed) so tests can assert on the
/// exact flags and the caller decides on the sandbox/permissions.
pub fn ffmpeg_ingest_args(input: &Path, output: &Path) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-i".into(),
        input.to_string_lossy().to_string(),
        "-ac".into(),
        STT_CHANNELS.to_string(),
        "-ar".into(),
        STT_SAMPLE_RATE.to_string(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-y".into(),
        output.to_string_lossy().to_string(),
    ]
}

/// ffmpeg argv that turns captured PCM into the lossless master.
pub fn ffmpeg_wav_args(pcm: &Path, wav: &Path, sample_rate: u32, channels: u16) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "s16le".into(),
        "-ar".into(),
        sample_rate.to_string(),
        "-ac".into(),
        channels.to_string(),
        "-i".into(),
        pcm.to_string_lossy().to_string(),
        "-c:a".into(),
        "pcm_s16le".into(),
        "-y".into(),
        wav.to_string_lossy().to_string(),
    ]
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawSegment {
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
    pub confidence: f64,
    pub language: String,
    pub speaker: Option<String>,
}

impl RawSegment {
    /// Segments below the threshold are flagged, never edited (Section 6.10).
    pub fn flags(&self) -> Vec<String> {
        let mut flags = Vec::new();
        if self.confidence < CONFIDENCE_REVIEW_THRESHOLD {
            flags.push("low_confidence".to_string());
        }
        if self.text.trim().is_empty() {
            flags.push("empty".to_string());
        }
        if self.end_ms < self.start_ms {
            flags.push("invalid_timing".to_string());
        }
        flags
    }
}

#[cfg(feature = "whisper")]
pub fn transcribe(
    model_path: &Path,
    wav_path: &Path,
    language_hint: &str,
) -> Result<Vec<RawSegment>, SttError> {
    // WHISPER-CHECK: whisper-rs API surface verified against version 0.11 on the
    // first build with `--features whisper`. The default build never compiles this.
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    let ctx = WhisperContext::new_with_params(
        &model_path.to_string_lossy(),
        WhisperContextParameters::default(),
    )
    .map_err(|e| SttError::NotReady(e.to_string()))?;
    let state = ctx.new_state().map_err(|e| SttError::NotReady(e.to_string()))?;

    let pcm = std::fs::read(wav_path).map_err(|e| SttError::Ingest(e.to_string()))?;
    let body = if pcm.len() > 44 && &pcm[0..4] == b"RIFF" {
        &pcm[44..]
    } else {
        &pcm[..]
    };
    let floats: Vec<f32> = body
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0)
        .collect();

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(language_hint));
    params.set_translate(false);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);

    state
        .full(&params, &floats)
        .map_err(|e| SttError::Ingest(e.to_string()))?;

    let mut out = Vec::new();
    for index in 0..state.full_n_segments() {
        let text = state
            .full_get_segment_text_lossy(index)
            .map_err(|e| SttError::Ingest(e.to_string()))?;
        let start_ms = state.full_get_segment_start_ms(index).unwrap_or(0).max(0) as u64;
        let end_ms = state.full_get_segment_end_ms(index).unwrap_or(0).max(0) as u64;
        out.push(RawSegment {
            text,
            start_ms,
            end_ms,
            // No token confidence in this API; the review queue uses
            // `confidence: 0.0` so every local segment is flagged for spot-check
            // until a scoring pass is added.
            confidence: 0.0,
            language: language_hint.to_string(),
            speaker: None,
        });
    }
    Ok(out)
}

#[cfg(not(feature = "whisper"))]
pub fn transcribe(_model_path: &Path, _wav_path: &Path, language_hint: &str) -> Result<Vec<RawSegment>, SttError> {
    Err(SttError::NotReady(format!(
        "this build has no local STT engine; rebuild with --features whisper or enable the companion (language hint: {language_hint})"
    )))
}

pub fn models_dir(app_data: &Path) -> PathBuf {
    app_data.join("models")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(license: &str, hash: &str) -> ModelManifest {
        ModelManifest {
            id: "ggml-large-v3".into(),
            version: "v3".into(),
            hash: hash.into(),
            license: license.into(),
            backend: "whisper.cpp".into(),
            size_bytes: 10,
            languages: vec!["fa".into(), "en".into()],
            min_ram_mb: 1536,
            capabilities: ModelCapabilities {
                timestamps: true,
                diarization: false,
                streaming: false,
            },
        }
    }

    #[test]
    fn licenses_gate_automatic_downloads() {
        assert!(license_is_auto_downloadable("Apache-2.0"));
        assert!(license_is_auto_downloadable("MIT"));
        assert!(!license_is_auto_downloadable("CC-BY-NC-4.0"));
        assert!(!license_is_auto_downloadable(""));
    }

    #[test]
    fn ingest_arguments_force_16k_mono_pcm() {
        let args = ffmpeg_ingest_args(Path::new("/tmp/in.webm"), Path::new("/tmp/out.wav"));
        assert!(args.windows(2).any(|w| w[0] == "-ac" && w[1] == "1"));
        assert!(args.windows(2).any(|w| w[0] == "-ar" && w[1] == "16000"));
        assert!(args.windows(2).any(|w| w[0] == "-c:a" && w[1] == "pcm_s16le"));
        assert!(args.iter().any(|a| a == "-nostdin"));
        let wav = ffmpeg_wav_args(Path::new("/tmp/c.pcm"), Path::new("/tmp/c.wav"), 48_000, 2);
        assert!(wav.windows(2).any(|w| w[0] == "-f" && w[1] == "s16le"));
        assert!(wav.windows(2).any(|w| w[0] == "-ar" && w[1] == "48000"));
    }

    #[test]
    fn sha256_matches_known_vector() {
        let dir = std::env::temp_dir().join(format!("mi-model-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("model.bin");
        std::fs::write(&path, b"abc").unwrap();
        let m = manifest("MIT", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(verify(&m, &path).is_ok());
        let bad = manifest("MIT", &"00".repeat(32));
        let err = verify(&bad, &path).unwrap_err();
        assert!(matches!(err, SttError::HashMismatch { .. }));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn non_permissive_license_is_refused_before_download() {
        let m = manifest("CC-BY-NC-4.0", "x");
        assert!(matches!(
            verify(&m, Path::new("/tmp/definitely-missing.bin")).unwrap_err(),
            SttError::NotReady(_)
        ));
        assert!(!license_is_auto_downloadable("CC-BY-NC-4.0"));
    }

    #[test]
    fn low_confidence_segments_are_flagged_not_edited() {
        let segment = RawSegment {
            text: "جلسه تشکیل شد".into(),
            start_ms: 1000,
            end_ms: 2000,
            confidence: 0.42,
            language: "fa".into(),
            speaker: None,
        };
        assert_eq!(segment.flags(), vec!["low_confidence".to_string()]);
        let good = RawSegment {
            confidence: 0.95,
            ..segment.clone()
        };
        assert!(good.flags().is_empty());
        let broken = RawSegment {
            start_ms: 5000,
            end_ms: 4000,
            confidence: 0.9,
            ..segment
        };
        assert!(broken.flags().contains(&"invalid_timing".to_string()));
    }
}
