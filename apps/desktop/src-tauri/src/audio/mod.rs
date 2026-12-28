use crate::models::{CaptureHealth, DeviceInfo};
use serde::{Deserialize, Serialize};

#[cfg(all(target_os = "windows", feature = "wasapi"))]
pub mod wasapi;
pub mod mock;

/// One captured block of interleaved samples, already normalised to the
/// capture mix format. `seq` is monotonic per track — a hole in `seq` is what
/// turns into a `capture_gap` coverage span (Section 6.3 of the master plan).
#[derive(Debug, Clone)]
pub struct CapturedPacket {
    pub seq: u64,
    pub start_sample: u64,
    pub end_sample: u64,
    pub bytes: Vec<u8>,
    /// QPC-based timestamp of the first frame: the clock the manifest uses.
    pub monotonic_ms: u64,
    pub rms: f32,
    pub peak: f32,
    pub silent: bool,
    pub clipped: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureKind {
    /// Microphone path (WASAPI shared capture).
    Mic,
    /// Selected render endpoint mirrored with AUDCLNT_STREAMFLAGS_LOOPBACK.
    System,
}

#[derive(Debug, Clone)]
pub struct BackendInfo {
    pub name: &'static str,
    pub loopback_supported: bool,
    pub device_switch_supported: bool,
    pub api_level: u32,
}

/// Everything the pipeline needs from the platform. Implementations must never
/// block the audio thread on disk I/O: they hand packets to the queue thread.
pub trait CaptureBackend: Send {
    fn info(&self) -> BackendInfo;
    fn devices(&self) -> Result<Vec<DeviceInfo>, String>;
    fn start(&mut self, kind: CaptureKind, device_id: Option<&str>) -> Result<(), String>;
    fn drain(&mut self) -> Result<Option<CapturedPacket>, String>;
    fn health(&self) -> CaptureHealth;
    fn stop(&mut self) -> Result<(), String>;
}

/// Chooses the platform backend. On non-Windows dev machines the mock keeps the
/// whole pipeline testable (docs/BLOCKERS.md), and `probe()` reports that plainly.
pub fn create(kind: CaptureKind, device_id: Option<&str>) -> Result<Box<dyn CaptureBackend>, String> {
    #[cfg(all(target_os = "windows", feature = "wasapi"))]
    {
        wasapi::WasapiBackend::new(kind, device_id).map(|b| Box::new(b) as Box<dyn CaptureBackend>)
    }
    #[cfg(all(target_os = "windows", not(feature = "wasapi")))]
    {
        // Loud refusal, never a silent fallback to the mock: a user must not be shown
        // "system audio captured" when nothing was captured (Section 6.4 of the plan).
        let _ = (kind, device_id);
        Err("WASAPI backend not compiled in: rebuild with --features wasapi (docs/BUILD-DESKTOP.md)".into())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (kind, device_id);
        Ok(Box::new(mock::MockBackend::new(kind)))
    }
}

/// The mock, on demand. Unit tests on Windows must not depend on the WASAPI feature
/// (docs/BUILD-DESKTOP.md §5.1), and they must never silently receive mock audio in a
/// production build — this function is only reachable from `capture`'s test seam.
pub fn create_mock(kind: CaptureKind) -> Box<dyn CaptureBackend> {
    Box::new(mock::MockBackend::new(kind))
}

/// Cross-platform energy meter used by both backends; feeds the VAD priority
/// pass and the "is anything actually plugged in" preflight warning.
pub fn meter(pcm: &[u8], is_f32: bool) -> (f32, f32, bool, bool) {
    let mut sum = 0f64;
    let mut peak = 0f32;
    let mut count = 0usize;
    let mut clip = false;

    if is_f32 {
        for chunk in pcm.chunks_exact(4) {
            let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            sum += (v as f64) * (v as f64);
            count += 1;
            let abs = v.abs();
            if abs > peak {
                peak = abs;
            }
            if abs >= 0.999 {
                clip = true;
            }
        }
    } else {
        for chunk in pcm.chunks_exact(2) {
            let v = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0;
            sum += (v as f64) * (v as f64);
            count += 1;
            let abs = v.abs();
            if abs > peak {
                peak = abs;
            }
            if abs >= 0.995 {
                clip = true;
            }
        }
    }

    let rms = if count == 0 {
        0.0
    } else {
        (sum / count as f64).sqrt() as f32
    };
    let silent = peak < 0.0015;
    (rms, peak, silent, clip)
}

pub fn mock_label(kind: CaptureKind) -> &'static str {
    match kind {
        CaptureKind::Mic => "microphone",
        CaptureKind::System => "system output",
    }
}

pub fn default_health() -> CaptureHealth {
    CaptureHealth {
        state: "idle".into(),
        device_id: None,
        device_name: None,
        nominal_hz: 0.0,
        observed_hz: 0.0,
        drift_ppm: 0,
        dropped_frames: 0,
        clipping: false,
        disk_free_bytes: 0,
        pending_chunks: 0,
        pending_bytes: 0,
        last_seq: None,
        message: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meter_detects_silence_and_clipping_for_s16() {
        let quiet: Vec<u8> = vec![0u8; 1024];
        let (rms, peak, silent, clipped) = meter(&quiet, false);
        assert_eq!(rms, 0.0);
        assert_eq!(peak, 0.0);
        assert!(silent);
        assert!(!clipped);

        let hot: Vec<u8> = 32767i16.to_le_bytes().repeat(16).to_vec();
        let (_, peak, _, clipped) = meter(&hot, false);
        assert!(peak > 0.99);
        assert!(clipped);
    }

    #[test]
    fn meter_handles_f32_mix_format() {
        // WASAPI shared mode usually delivers float32.
        let mut bytes = Vec::new();
        for _ in 0..32 {
            bytes.extend_from_slice(&0.5f32.to_le_bytes());
        }
        let (rms, peak, silent, clipped) = meter(&bytes, true);
        assert!((rms - 0.5).abs() < 0.01);
        assert!((peak - 0.5).abs() < 0.01);
        assert!(!silent);
        assert!(!clipped);
    }
}
