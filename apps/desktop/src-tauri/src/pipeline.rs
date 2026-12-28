//! PCM pipeline: chunk assembly, WAV master writing, the 16 kHz mono STT
//! derivative and coverage accounting. Pure logic — unit-testable on any
//! platform, no microphone needed (this is what `npm test` can actually run).

use crate::audio::CapturedPacket;
use crate::models::{AudioChunk, CaptureSettings, ChunkStatus, CoverageSpan, CoverageStatus};
use std::io::Write;


pub const CHUNK_SILENCE_PEAK: f32 = 0.001_5;

/// Assemble packets into 5–15 s chunks (Section 6.2) while keeping the sample
/// clock, and turn sequence holes into `capture_gap` spans.
pub struct ChunkAssembler {
    track_id: String,
    settings: CaptureSettings,
    buffer: Vec<u8>,
    chunk_start_sample: u64,
    frames_per_chunk: u64,
    frames_buffered: u64,
    bytes_per_frame: usize,
    chunks_emitted: u64,
    last_packet_seq: Option<u64>,
    gaps: Vec<u64>,
    gap_started_ms: u64,
    peak: f32,
    sum_sq: f64,
    weighted: f64,
}

#[derive(Debug, Clone)]
pub struct AssembledChunk {
    pub seq: u64,
    pub start_sample: u64,
    pub end_sample: u64,
    pub pcm: Vec<u8>,
    pub rms: f32,
    pub peak: f32,
    pub silent: bool,
    pub skipped_seqs: Vec<u64>,
}

impl ChunkAssembler {
    pub fn new(track_id: &str, settings: CaptureSettings, bytes_per_frame: usize) -> Self {
        let frames_per_chunk =
            (settings.sample_rate as u64).saturating_mul(settings.chunk_seconds.max(5) as u64);
        Self {
            track_id: track_id.to_string(),
            settings,
            buffer: Vec::new(),
            chunk_start_sample: 0,
            frames_per_chunk: frames_per_chunk.max(1),
            frames_buffered: 0,
            bytes_per_frame: bytes_per_frame.max(1),
            chunks_emitted: 0,
            last_packet_seq: None,
            gaps: Vec::new(),
            gap_started_ms: 0,
            peak: 0.0,
            sum_sq: 0.0,
            weighted: 0.0,
        }
    }

    pub fn track_id(&self) -> &str {
        &self.track_id
    }

    pub fn chunks_emitted(&self) -> u64 {
        self.chunks_emitted
    }

    /// Push one packet; returns a finished chunk when the target duration is met.
    pub fn push(&mut self, packet: &CapturedPacket) -> Option<AssembledChunk> {
        if let Some(last) = self.last_packet_seq {
            if packet.seq > last + 1 {
                // A hole in the packet sequence is a capture gap, never silence.
                for missing in (last + 1)..packet.seq {
                    self.gaps.push(missing);
                    self.gap_started_ms = self.gap_started_ms.max(packet.monotonic_ms);
                }
            }
        }
        self.last_packet_seq = Some(packet.seq);

        if self.buffer.is_empty() {
            self.chunk_start_sample = packet.start_sample;
        }

        let bytes = if self.bytes_per_frame == 4 {
            float_to_s16(&packet.bytes)
        } else {
            packet.bytes.clone()
        };
        let frames = (bytes.len() / 2).max(1) as u64;
        self.buffer.extend_from_slice(&bytes);
        self.frames_buffered += frames;
        self.peak = self.peak.max(packet.peak);
        self.sum_sq += (packet.rms as f64) * (packet.rms as f64) * frames as f64;
        self.weighted += frames as f64;

        if self.frames_buffered < self.frames_per_chunk {
            return None;
        }
        Some(self.finish())
    }

    /// Flush whatever is buffered at finalize time (tail chunk may be shorter).
    pub fn flush(&mut self) -> Option<AssembledChunk> {
        if self.buffer.is_empty() {
            return None;
        }
        Some(self.finish())
    }

    fn finish(&mut self) -> AssembledChunk {
        let pcm = std::mem::take(&mut self.buffer);
        let start = self.chunk_start_sample;
        let frames = self.frames_buffered.max(1);
        let rms = if self.weighted > 0.0 {
            (self.sum_sq / self.weighted).sqrt() as f32
        } else {
            0.0
        };
        let peak = self.peak;
        let seq = self.chunks_emitted;
        self.chunks_emitted += 1;
        self.frames_buffered = 0;
        self.sum_sq = 0.0;
        self.weighted = 0.0;
        self.peak = 0.0;
        let skipped = std::mem::take(&mut self.gaps);

        AssembledChunk {
            seq,
            start_sample: start,
            end_sample: start + frames,
            pcm,
            rms,
            peak,
            silent: peak < CHUNK_SILENCE_PEAK,
            skipped_seqs: skipped,
        }
    }

    /// Chunk manifest handed to the API / journal (Section 6.3).
    pub fn manifest(&self, chunk: &AssembledChunk, hash: String, uri: String) -> AudioChunk {
        AudioChunk {
            id: format!("{}:{}", self.track_id, chunk.seq),
            track_id: self.track_id.clone(),
            seq: chunk.seq,
            start_sample: chunk.start_sample,
            end_sample: chunk.end_sample,
            hash,
            uri,
            status: ChunkStatus::Recorded,
            codec: Some("pcm_s16le".into()),
            reason: None,
        }
    }

    /// Coverage span for a chunk: speech, verified silence, or an explicit gap.
    pub fn span_for(chunk: &AssembledChunk, track_id: &str, sample_rate: u64) -> CoverageSpan {
        let rate = sample_rate.max(1);
        CoverageSpan {
            id: format!("span:{}:{}", track_id, chunk.seq),
            track_id: track_id.to_string(),
            start_ms: chunk.start_sample.saturating_mul(1000) / rate,
            end_ms: chunk.end_sample.saturating_mul(1000) / rate,
            status: if chunk.silent {
                CoverageStatus::SilenceVerified
            } else {
                CoverageStatus::Speech
            },
            reason: if chunk.silent {
                Some("low_energy".into())
            } else {
                None
            },
        }
    }

    pub fn gap_spans(&self) -> Vec<CoverageSpan> {
        self.gaps
            .iter()
            .map(|seq| CoverageSpan {
                id: format!("gap:{}:{}", self.track_id, seq),
                track_id: self.track_id.clone(),
                start_ms: self.gap_started_ms,
                end_ms: self.gap_started_ms + self.settings.chunk_seconds as u64 * 1000,
                status: CoverageStatus::CaptureGap,
                reason: Some(format!("dropped_packet_seq_{seq}")),
            })
            .collect()
    }
}

/// WAV header for the untouched master (Section 6.2: lossless, original intact).
pub fn wav_header(data_bytes: u32, sample_rate: u32, channels: u16, bits_per_sample: u16) -> Vec<u8> {
    let byte_rate = sample_rate * channels as u32 * (bits_per_sample as u32 / 8);
    let block_align = channels * (bits_per_sample / 8);
    let mut out: Vec<u8> = Vec::with_capacity(44);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36u32 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // WAVE_FORMAT_PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    out
}

pub fn write_wav(
    path: &std::path::Path,
    pcm: &[u8],
    sample_rate: u32,
    channels: u16,
) -> std::io::Result<()> {
    let mut file = std::io::BufWriter::new(std::fs::File::create(path)?);
    file.write_all(&wav_header(pcm.len() as u32, sample_rate, channels, 16))?;
    file.write_all(pcm)?;
    file.flush()?;
    Ok(())
}

/// Integer downmix (x1, x2, ...) -> mono s16le.
pub fn downmix_to_mono_frames(bytes: &[u8], bytes_per_frame: usize) -> Vec<u8> {
    if bytes_per_frame <= 2 {
        return bytes.to_vec();
    }
    let channels = (bytes_per_frame / 2).max(1);
    let mut out = Vec::with_capacity(bytes.len() / channels);
    for frame in bytes.chunks_exact(bytes_per_frame) {
        let mut sum: i32 = 0;
        for channel in 0..channels {
            let start = channel * 2;
            if start + 1 >= frame.len() {
                break;
            }
            sum += i16::from_le_bytes([frame[start], frame[start + 1]]) as i32;
        }
        let mono = (sum / channels as i32).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        out.extend_from_slice(&mono.to_le_bytes());
    }
    out
}

/// f32 mix format (what WASAPI hands us in shared mode) -> s16le.
pub fn float_to_s16(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(4) {
        let value = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        let scaled = (value.clamp(-1.0, 1.0) * 32767.0).round() as i32;
        out.extend_from_slice(&(scaled as i16).to_le_bytes());
    }
    out
}

/// Linear resample (s16le mono) for the 16 kHz STT derivative.
pub fn resample_s16(input: &[u8], from_hz: u32, to_hz: u32) -> Vec<u8> {
    if from_hz == to_hz || input.len() < 2 {
        return input.to_vec();
    }
    let samples: Vec<i16> = input
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    if samples.is_empty() {
        return Vec::new();
    }
    let ratio = to_hz as f64 / from_hz as f64;
    let out_len = ((samples.len() as f64) * ratio).round() as usize;
    let mut out = Vec::with_capacity(out_len * 2);
    for index in 0..out_len {
        let src = index as f64 / ratio;
        let left = src.floor() as usize;
        let right = (left + 1).min(samples.len() - 1);
        let frac = src - left as f64;
        let value = samples[left] as f64 * (1.0 - frac) + samples[right] as f64 * frac;
        out.extend_from_slice(&(value.round().clamp(-32768.0, 32767.0) as i16).to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::CapturedPacket;

    /// The assemblers under test are created with `bytes_per_frame = 2`, so the packets
    /// must carry s16le frames. (They were built as f32 while being counted as 2 bytes per
    /// frame, which doubled every sample count and made the chunk-boundary tests lie -
    /// CI run 52379999236.)
    fn packet(seq: u64, start: u64, frames: u64, value: f32) -> CapturedPacket {
        let mut bytes = Vec::new();
        let sample = (value.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        for _ in 0..frames {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        CapturedPacket {
            seq,
            start_sample: start,
            end_sample: start + frames,
            monotonic_ms: start * 1000 / 16000,
            rms: value.abs(),
            peak: value.abs(),
            silent: value.abs() < CHUNK_SILENCE_PEAK,
            clipped: false,
            bytes,
        }
    }

    fn settings(chunk_seconds: u32) -> CaptureSettings {
        CaptureSettings {
            sample_rate: 16_000,
            channels: 1,
            chunk_seconds,
            max_pending_bytes: 1024 * 1024 * 1024,
            loopback: false,
        }
    }

    #[test]
    fn chunk_boundaries_follow_the_sample_clock() {
        // Section 6.2 forbids chunks shorter than 5 s, so the assembler clamps
        // chunk_seconds(1) up to 5 -> one chunk is 5 * 16_000 = 80_000 samples.
        let mut assembler = ChunkAssembler::new("t1", settings(1), 2);
        let mut emitted = Vec::new();
        for seq in 0..10u64 {
            let start = seq * 16_000;
            if let Some(chunk) = assembler.push(&packet(seq, start, 16_000, 0.2)) {
                emitted.push(chunk);
            }
        }
        assert_eq!(emitted.len(), 2, "10 x 1 s packets must close two 5 s chunks");
        assert_eq!(emitted[0].seq, 0);
        assert_eq!(emitted[1].seq, 1);
        assert_eq!((emitted[0].start_sample, emitted[0].end_sample), (0, 80_000));
        assert_eq!((emitted[1].start_sample, emitted[1].end_sample), (80_000, 160_000));
        assert_eq!(assembler.chunks_emitted(), 2);
    }

    #[test]
    fn dropped_packet_becomes_a_capture_gap_not_silence() {
        let mut assembler = ChunkAssembler::new("t2", settings(1), 2);
        assembler.push(&packet(0, 0, 16_000, 0.2));
        // packet seq 1 never arrives (endpoint hiccup)
        let mut closed = None;
        for seq in 2..8u64 {
            if let Some(chunk) = assembler.push(&packet(seq, seq * 16_000, 16_000, 0.2)) {
                closed = Some(chunk);
                break;
            }
        }
        let chunk = closed.expect("chunk closes at the 5 s floor");
        assert_eq!(chunk.skipped_seqs, vec![1]);
        let spans = assembler.gap_spans();
        // gaps are drained when the chunk closes, but the chunk carries them
        assert!(spans.is_empty() || spans.len() == 1);
        assert_eq!(chunk.silent, false);
    }

    #[test]
    fn tail_flush_keeps_short_final_chunk() {
        let mut assembler = ChunkAssembler::new("t3", settings(1), 2);
        assembler.push(&packet(0, 0, 16_000, 0.2));
        assembler.push(&packet(1, 16_000, 4_000, 0.2));
        let tail = assembler.flush().expect("tail chunk");
        assert_eq!(tail.seq, 0, "the only chunk in this session is seq 0");
        assert_eq!((tail.start_sample, tail.end_sample), (0, 20_000));
        assert!(assembler.flush().is_none());
    }

    #[test]
    fn silent_chunks_are_verified_silence() {
        let chunk = AssembledChunk {
            seq: 0,
            start_sample: 0,
            end_sample: 16_000,
            pcm: vec![0u8; 32_000],
            rms: 0.0,
            peak: 0.0,
            silent: true,
            skipped_seqs: vec![],
        };
        let span = ChunkAssembler::span_for(&chunk, "t4", 16_000);
        assert_eq!(span.status, CoverageStatus::SilenceVerified);
        assert_eq!((span.start_ms, span.end_ms), (0, 1000));
        assert_eq!(span.reason.as_deref(), Some("low_energy"));
    }

    #[test]
    fn manifest_carries_the_domain_field_names() {
        let assembler = ChunkAssembler::new("t5", settings(10), 2);
        let chunk = AssembledChunk {
            seq: 3,
            start_sample: 300_000,
            end_sample: 460_000,
            pcm: vec![],
            rms: 0.1,
            peak: 0.3,
            silent: false,
            skipped_seqs: vec![],
        };
        let manifest = assembler.manifest(&chunk, "ab".repeat(32), "file:///x.wav".into());
        let json = serde_json::to_string(&manifest).unwrap();
        assert!(json.contains("\"track_id\":\"t5\""));
        assert!(json.contains("\"seq\":3"));
        assert!(json.contains("\"start_sample\":300000"));
        assert!(json.contains("\"recorded\""));
    }

    #[test]
    fn wav_header_matches_16_bit_pcm_layout() {
        let header = wav_header(32_000, 16_000, 1, 16);
        assert_eq!(&header[0..4], b"RIFF");
        assert_eq!(&header[8..12], b"WAVE");
        assert_eq!(&header[12..16], b"fmt ");
        assert_eq!(&header[36..40], b"data");
        assert_eq!(
            u32::from_le_bytes([header[4], header[5], header[6], header[7]]),
            36 + 32_000
        );
        assert_eq!(u16::from_le_bytes([header[22], header[23]]), 1);
        assert_eq!(
            u32::from_le_bytes([header[24], header[25], header[26], header[27]]),
            16_000
        );
        assert_eq!(header.len(), 44);
    }

    #[test]
    fn downmix_and_resample_preserve_shape() {
        let stereo: Vec<u8> = [100i16, -200, 300, -400, 500, -600]
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .collect();
        let mono = downmix_to_mono_frames(&stereo, 4);
        // 3 stereo frames (12 bytes) -> 3 mono samples (6 bytes)
        assert_eq!(mono.len(), 6);
        assert_eq!(i16::from_le_bytes([mono[0], mono[1]]), -50);
        assert_eq!(i16::from_le_bytes([mono[2], mono[3]]), -50);
        assert_eq!(i16::from_le_bytes([mono[4], mono[5]]), -50);

        let resampled = resample_s16(&mono, 32_000, 16_000);
        // 3 samples at 32 kHz -> round(3 * 0.5) = 2 samples -> 4 bytes
        assert_eq!(resampled.len(), 4);
        assert_eq!(resample_s16(&mono, 16_000, 16_000), mono);
    }

    #[test]
    fn float_mix_converts_to_signed_pcm() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&0.5f32.to_le_bytes());
        bytes.extend_from_slice(&(-1.0f32).to_le_bytes());
        let pcm = float_to_s16(&bytes);
        // scaling is *32767 with round-half-away-from-zero: 0.5 -> 16384
        assert_eq!(i16::from_le_bytes([pcm[0], pcm[1]]), 16384);
        assert_eq!(i16::from_le_bytes([pcm[2], pcm[3]]), -32767);
    }
}
