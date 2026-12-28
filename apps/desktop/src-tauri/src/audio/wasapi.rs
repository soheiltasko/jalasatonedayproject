//! Windows WASAPI capture backend — reference implementation for Section 6 of
//! `AI-Meeting-Master-Plan.md`.
//!
//! * `CaptureKind::Mic`    — shared-mode capture on a capture endpoint
//!   (`GetDefaultAudioEndpoint(eCapture, eConsole)` or `GetDevice(id)`).
//! * `CaptureKind::System` — shared-mode **loopback** on the selected *render*
//!   endpoint (`eRender` + `AUDCLNT_STREAMFLAGS_LOOPBACK`): "whatever this device
//!   plays", which is what the plan requires instead of a per-app filter.
//!
//! Reads happen in the endpoint mix format (typically float32 stereo 44.1/48 kHz).
//! The master copy is stored untouched; the 16 kHz mono STT derivative is built
//! in `pipeline.rs`. Drift is measured against `IAudioClient::GetPosition`
//! (REFTIME, 100 ns units) rather than trusting packet sizes.
//!
//! ## Verification status (important)
//!
//! This module is behind the cargo feature `wasapi` (default **off**), because as of CI run
//! 52377379316 it is the only part of the crate that does not compile: `cargo test --features
//! wasapi` still reports 13 `windows`-crate binding errors (see `docs/BUILD-DESKTOP.md` §5.1
//! for the exact list). `cargo test --lib`, which CI runs, exercises everything else.
//! Enabling the feature is a deliberate act that must be followed by the reconciliation below.
//! This module **has not been compiled** in the Linux build sandbox — there is no
//! Windows toolchain and no audio hardware here (`docs/BLOCKERS.md`). The call
//! sequence follows the documented WASAPI contract, but on the first Windows
//! build you should run:
//!
//! ```text
//! cargo check  -p meeting-intel-desktop    # windows-rs type aliases (bitflags vs DWORD)
//! cargo test   -p meeting-intel-desktop
//! npm run tauri:dev                        # preflight + 5s level test, both paths
//! ```
//!
//! Expected reconciliation points are marked with `// WINDOWS-CHECK:`.

use super::{default_health, BackendInfo, CaptureBackend, CaptureKind, CapturedPacket};
use crate::models::{CaptureHealth, DeviceInfo};

use std::time::Instant;

use windows::core::{Interface, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::{
    IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_APARTMENTTHREADED,
};

/// Shared-mode init does not use explicit buffer durations, but the plan asks for
/// 5–15 s chunks; chunking is done by the pipeline, not by WASAPI.
const CHUNK_TARGET_SECONDS: u64 = 10;

pub struct WasapiBackend {
    kind: CaptureKind,
    device: Option<IMMDevice>,
    client: Option<IAudioClient>,
    capture: Option<IAudioCaptureClient>,
    mix: Option<MixFormat>,
    running: bool,
    next_seq: u64,
    frames_total: u64,
    started: Option<Instant>,
    nominal_hz: f64,
    observed_hz: f64,
    device_id: Option<String>,
    device_name: Option<String>,
}

// WINDOWS-CHECK: the COM interfaces are apartment-initialised on the capture thread; a
// `#[tokio]`-free Tauri command still boxes the backend and moves it between threads, which is
// what the `NonNull<c_void>` inside `IMMDevice` refuses by default. The unsafe impl below is the
// conventional way to carry that pointer, but it is only sound when one thread owns the
// apartment at a time — the first `--features wasapi` build must confirm the threading model.
unsafe impl Send for WasapiBackend {}

#[derive(Clone, Copy)]
struct MixFormat {
    channels: u16,
    sample_rate: u32,
    bits: u16,
    is_float: bool,
    block_align: u16,
}

impl WasapiBackend {
    pub fn new(kind: CaptureKind, device_id: Option<&str>) -> Result<Self, String> {
        unsafe {
            // The capture thread owns the COM apartment; CoInitializeEx is idempotent.
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        let device = Self::select_device(kind, device_id)?;
        let id = unsafe { device.GetId() }
            .map(|value| pwstr_to_string(&value))
            .unwrap_or_default();
        if !id.is_empty() {
            unsafe { CoTaskMemFree(Some(id.as_ptr() as *const core::ffi::c_void)) };
        }
        Ok(Self {
            kind,
            device_name: Some(format!("{} endpoint", label(kind))),
            client: None,
            capture: None,
            mix: None,
            running: false,
            next_seq: 0,
            frames_total: 0,
            started: None,
            nominal_hz: 0.0,
            observed_hz: 0.0,
            device: Some(device),
            device_id: Some(id),
        })
    }

    fn flow(&self) -> windows::Win32::Media::Audio::DataFlow {
        match self.kind {
            CaptureKind::Mic => eCapture,
            CaptureKind::System => eRender,
        }
    }

    fn enumerator() -> Result<IMMDeviceEnumerator, String> {
        unsafe {
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("CoCreateInstance(MMDeviceEnumerator) failed: {e}"))
        }
    }

    fn select_device(kind: CaptureKind, device_id: Option<&str>) -> Result<IMMDevice, String> {
        let enumerator = Self::enumerator()?;
        let flow = match kind {
            CaptureKind::Mic => eCapture,
            CaptureKind::System => eRender,
        };
        unsafe {
            match device_id {
                // WINDOWS-CHECK: GetDevice takes LPCWSTR; wide() borrows the buffer.
                Some(id) => {
                    let wide = encode_wide(id);
                    enumerator
                        .GetDevice(&PCWSTR::from_raw(wide.as_ptr()))
                        .map_err(|e| format!("GetDevice({id}) failed: {e}"))
                }
                None => enumerator
                    .GetDefaultAudioEndpoint(flow, eConsole)
                    .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}")),
            }
        }
    }

    /// `IMMDevice::GetState` — used to detect a disconnected endpoint during a
    /// meeting so the pipeline can record a `capture_gap` instead of silence.
    pub fn is_device_active(&self) -> bool {
        unsafe {
            self.device
                .as_ref()
                .map(|device| matches!(device.GetState(), Ok(state) if state == DEVICE_STATE_ACTIVE_TAG))
                .unwrap_or(false)
        }
    }

    /// Re-resolve the default endpoint after an unplug/replug event.
    pub fn recover_device(&mut self) -> Result<(), String> {
        let device = Self::select_device(self.kind, None)?;
        self.device = Some(device);
        self.stop()?;
        self.start(self.kind, None)
    }
}

const DEVICE_STATE_ACTIVE_TAG: windows::Win32::Media::Audio::DEVICE_STATE =
    windows::Win32::Media::Audio::DEVICE_STATE(1);

impl CaptureBackend for WasapiBackend {
    fn info(&self) -> BackendInfo {
        BackendInfo {
            name: "wasapi",
            loopback_supported: true,
            device_switch_supported: true,
            api_level: 10,
        }
    }

    fn devices(&self) -> Result<Vec<DeviceInfo>, String> {
        let enumerator = Self::enumerator()?;
        let flow = self.flow();
        let default_id = unsafe {
            enumerator
                .GetDefaultAudioEndpoint(flow, eConsole)
                .ok()
                .and_then(|device| unsafe { device.GetId().ok() })
                .map(|value| pwstr_to_string(&value))
        };
        let collection = unsafe {
            // WINDOWS-CHECK: second parameter is the DEVICE_STATE mask (DWORD).
            enumerator
                .EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE_TAG.0)
                .map_err(|e| format!("EnumAudioEndpoints failed: {e}"))?
        };
        let count = unsafe { collection.GetCount() }.map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for index in 0..count {
            let device = unsafe { collection.Item(index) }.map_err(|e| e.to_string())?;
            let id = unsafe { device.GetId() }
                .map(|value| pwstr_to_string(&value))
                .unwrap_or_default();
            out.push(DeviceInfo {
                name: format!("{} #{} ({})", label(self.kind), index, tail(&id)),
                kind: label(self.kind).to_string(),
                default_device: default_id.as_deref() == Some(id.as_str()),
                id,
                sample_rate: 0,
                channels: 0,
            });
        }
        Ok(out)
    }

    fn start(&mut self, _kind: CaptureKind, _device_id: Option<&str>) -> Result<(), String> {
        let device = self
            .device
            .as_ref()
            .ok_or_else(|| "no capture endpoint selected".to_string())?;

        let client: IAudioClient = unsafe {
            device
                // WINDOWS-CHECK: Activate is generic over the interface in windows-rs.
                .Activate::<IAudioClient>(CLSCTX_ALL, None, &None)
                .map_err(|e| format!("IMMDevice::Activate::<IAudioClient> failed: {e}"))?
        };

        let mut format_ptr: *mut WAVEFORMATEX = core::ptr::null_mut();
        unsafe {
            client
                .GetMixFormat(&mut format_ptr)
                .map_err(|e| format!("GetMixFormat failed: {e}"))?;
        }
        let mix = unsafe {
            let header = &*format_ptr;
            MixFormat {
                channels: header.nChannels,
                sample_rate: header.nSamplesPerSec,
                bits: header.wBitsPerSample,
                is_float: header.wFormatTag == 3, // WAVE_FORMAT_IEEE_FLOAT
                block_align: header.nBlockAlign,
            }
        };
        unsafe { CoTaskMemFree(Some(format_ptr as *const core::ffi::c_void)) };

        let mut flags = windows::Win32::Media::Audio::AUDCLNT_STREAMFLAGS::default();
        if self.kind == CaptureKind::System {
            // Mirror the render endpoint instead of capturing a microphone.
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        unsafe {
            client
                // WINDOWS-CHECK: hnsBufferDuration / hnsPeriodic are REFERENCE_TIME
                // and must be 0 in shared mode.
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, format_ptr, None)
                .map_err(|e| format!("IAudioClient::Initialize failed: {e}"))?;
        }

        let capture: IAudioCaptureClient = unsafe {
            client
                .GetService()
                .map_err(|e| format!("GetService::<IAudioCaptureClient> failed: {e}"))?
        };
        unsafe {
            client
                .Start()
                .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;
        }

        self.nominal_hz = mix.sample_rate as f64;
        self.mix = Some(mix);
        self.client = Some(client);
        self.capture = Some(capture);
        self.running = true;
        self.started = Some(Instant::now());
        Ok(())
    }

    fn drain(&mut self) -> Result<Option<CapturedPacket>, String> {
        if !self.running {
            return Ok(None);
        }
        let capture = self
            .capture
            .as_ref()
            .ok_or_else(|| "capture client is missing".to_string())?;
        let mix = self.mix.ok_or_else(|| "mix format is unknown".to_string())?;

        let mut packet_frames: u32 = 0;
        unsafe {
            capture
                .GetNextPacketSize(&mut packet_frames)
                .map_err(|e| format!("GetNextPacketSize failed: {e}"))?;
        }
        if packet_frames == 0 {
            return Ok(None);
        }

        // WINDOWS-CHECK: LockBuffer returns (data, frames, flags) in windows-rs;
        // fields are read positionally so a u32/bitflags difference is a one-line fix.
        let locked = unsafe {
            capture
                .LockBuffer()
                .map_err(|e| format!("LockBuffer failed: {e}"))?
        };
        let data = locked.0 as *const u8;
        let frames = locked.1;
        let size = (frames as usize) * (mix.block_align.max(1) as usize);
        let bytes = if data.is_null() {
            vec![0u8; size]
        } else {
            unsafe { std::slice::from_raw_parts(data, size).to_vec() }
        };
        unsafe {
            capture
                .UnlockBuffer()
                .map_err(|e| format!("UnlockBuffer failed: {e}"))?;
            let _ = capture.ReleaseBuffer(frames, Default::default());
        }

        if let Some(client) = self.client.as_ref() {
            // Drift: REFTIME is 100 ns units; compare device position with elapsed time.
            if let Ok(position) = unsafe { client.GetPosition() } {
                let stream_100ns = position.0.max(0) as u64;
                let device_100ns = position.1.max(0) as u64;
                if stream_100ns > 0 {
                    self.observed_hz =
                        (device_100ns as f64 * mix.sample_rate as f64) / stream_100ns as f64;
                }
            }
        }

        let seq = self.next_seq;
        self.next_seq += 1;
        let start_sample = self.frames_total;
        self.frames_total += frames as u64;
        let (rms, peak, silent, clipped) = super::meter(&bytes, mix.is_float);
        let monotonic_ms = self
            .started
            .map(|instant| instant.elapsed().as_millis() as u64)
            .unwrap_or(0);

        Ok(Some(CapturedPacket {
            seq,
            start_sample,
            end_sample: self.frames_total,
            bytes,
            monotonic_ms,
            rms,
            peak,
            silent,
            clipped,
        }))
    }

    fn health(&self) -> CaptureHealth {
        let mut health = default_health();
        health.state = if self.running { "capturing" } else { "idle" }.into();
        health.device_id = self.device_id.clone();
        health.device_name = self.device_name.clone();
        health.nominal_hz = self.nominal_hz;
        health.observed_hz = self.observed_hz;
        health.drift_ppm = if self.nominal_hz > 0.0 && self.observed_hz > 0.0 {
            ((self.observed_hz - self.nominal_hz) / self.nominal_hz * 1_000_000.0) as i64
        } else {
            0
        };
        health.message = Some(format!(
            "wasapi {} · target {}s chunks · {} frames",
            label(self.kind),
            CHUNK_TARGET_SECONDS,
            self.frames_total
        ));
        health
    }

    fn stop(&mut self) -> Result<(), String> {
        if let Some(client) = self.client.as_ref() {
            unsafe {
                let _ = client.Stop();
                let _ = client.Reset();
            }
        }
        self.client = None;
        self.capture = None;
        self.running = false;
        Ok(())
    }
}

impl Drop for WasapiBackend {
    fn drop(&mut self) {
        let _ = self.stop();
        unsafe {
            CoUninitialize();
        }
    }
}

fn label(kind: CaptureKind) -> &'static str {
    match kind {
        CaptureKind::Mic => "mic",
        CaptureKind::System => "system",
    }
}

fn tail(id: &str) -> String {
    id.rsplit('\\')
        .next()
        .unwrap_or(id)
        .chars()
        .take(12)
        .collect()
}

fn encode_wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// NUL-terminated PWSTR -> String, without depending on helper availability.
fn pwstr_to_string(value: &PCWSTR) -> String {
    let mut units = Vec::new();
    let mut cursor = value.0 as *const u16;
    unsafe {
        while let Some(unit) = cursor.as_ref() {
            if *unit == 0 {
                break;
            }
            units.push(*unit);
            cursor = cursor.add(1);
        }
    }
    String::from_utf16_lossy(&units)
}

#[allow(dead_code)]
fn _unused_interface(_: &Option<IAudioClient>) {
    // keeps `windows::core::Interface` imported for GetService/Activate variants
    let _ = core::any::TypeId::of::<IAudioClient>();
}
