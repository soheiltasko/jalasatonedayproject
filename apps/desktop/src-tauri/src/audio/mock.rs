//! Deterministic capture backend used on non-Windows dev machines, in CI and in
//! `cargo test`. It emits 16 kHz mono float frames: a quiet tone with periodic
//! silent blocks so the pipeline, queue and coverage ledger can be exercised
//! end-to-end without a microphone.
//!
//! Anything produced by this backend is tagged `mock_capture` so no UI can
//! present it as real audio (Section 16 of the master plan).

use super::{default_health, BackendInfo, CaptureBackend, CaptureKind, CapturedPacket};
use crate::models::{CaptureHealth, DeviceInfo};

pub const MOCK_TAG: &str = "mock_capture";

/// Frames produced per `drain()` call: 1000 samples keeps a simulated packet
/// well below a chunk boundary (Section 6.2 needs 5-15 s chunks).
pub const MOCK_FRAMES_PER_PACKET: u64 = 1000;

pub struct MockBackend {
    kind: CaptureKind,
    running: bool,
    next_seq: u64,
    frames_total: u64,
    sample_rate: u32,
    packets_per_chunk: u64,
}

impl MockBackend {
    pub fn new(kind: CaptureKind) -> Self {
        Self {
            kind,
            running: false,
            next_seq: 0,
            frames_total: 0,
            sample_rate: 16_000,
            packets_per_chunk: 16, // 1 s at 16 kHz, 16 ms packets
        }
    }
}

impl CaptureBackend for MockBackend {
    fn info(&self) -> BackendInfo {
        BackendInfo {
            name: "mock",
            loopback_supported: false,
            device_switch_supported: false,
            api_level: 0,
        }
    }

    fn devices(&self) -> Result<Vec<DeviceInfo>, String> {
        Ok(vec![DeviceInfo {
            id: "mock-input".into(),
            name: format!("Mock {} device", super::mock_label(self.kind)),
            kind: super::mock_label(self.kind).into(),
            default_device: true,
            sample_rate: self.sample_rate,
            channels: 1,
        }])
    }

    fn start(&mut self, _kind: CaptureKind, _device_id: Option<&str>) -> Result<(), String> {
        self.running = true;
        Ok(())
    }

    fn drain(&mut self) -> Result<Option<CapturedPacket>, String> {
        if !self.running {
            return Ok(None);
        }
        let frames = (self.sample_rate as u64 / self.packets_per_chunk) as usize; // 16 ms
        let seq = self.next_seq;
        self.next_seq += 1;
        let start = self.frames_total;
        self.frames_total += frames as u64;

        // One silent block out of every 10 keeps the VAD/coverage path honest.
        let silent_block = seq % 10 == 9;
        let mut bytes = Vec::with_capacity(frames * 4);
        for index in 0..frames {
            let value = if silent_block {
                0.0f32
            } else {
                let t = (start + index as u64) as f32 / self.sample_rate as f32;
                0.18 * (2.0 * std::f32::consts::PI * 220.0 * t).sin()
            };
            bytes.extend_from_slice(&value.to_le_bytes());
        }

        let (rms, peak, silent, clipped) = super::meter(&bytes, true);
        Ok(Some(CapturedPacket {
            seq,
            start_sample: start,
            end_sample: start + frames as u64,
            bytes,
            monotonic_ms: (start * 1000 / self.sample_rate as u64),
            rms,
            peak,
            silent: silent || silent_block,
            clipped,
        }))
    }

    fn health(&self) -> CaptureHealth {
        let mut health = default_health();
        health.state = if self.running { "capturing" } else { "idle" }.into();
        health.device_id = Some("mock-input".into());
        health.device_name = Some(format!("Mock {} device", super::mock_label(self.kind)));
        health.nominal_hz = self.sample_rate as f64;
        health.observed_hz = self.sample_rate as f64;
        health.message = Some(format!(
            "{MOCK_TAG}: deterministic tone, no audio hardware was used"
        ));
        health
    }

    fn stop(&mut self) -> Result<(), String> {
        self.running = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_monotonic_seq_and_detects_silence() {
        let mut backend = MockBackend::new(CaptureKind::Mic);
        backend.start(CaptureKind::Mic, None).unwrap();
        let mut saw_silent = false;
        let mut last_seq = None;
        for _ in 0..12 {
            let packet = backend.drain().unwrap().expect("packet");
            if let Some(previous) = last_seq {
                assert_eq!(packet.seq, previous + 1, "seq must be monotonic");
            }
            last_seq = Some(packet.seq);
            assert_eq!(
                packet.end_sample,
                packet.start_sample + MOCK_FRAMES_PER_PACKET,
                "the mock clock advances by exactly one packet"
            );
            if packet.silent {
                saw_silent = true;
            }
        }
        assert!(saw_silent, "mock must exercise the silence path");
        assert_eq!(backend.health().state, "capturing");
        assert!(backend.health().message.unwrap().contains(MOCK_TAG));
    }

    #[test]
    fn drain_is_idle_when_not_started() {
        let mut backend = MockBackend::new(CaptureKind::System);
        assert!(backend.drain().unwrap().is_none());
    }
}
