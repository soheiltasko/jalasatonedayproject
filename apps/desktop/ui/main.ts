/// Desktop shell bridge.
///
/// The webview talks to Rust through `window.__TAURI__.core.invoke` (the app is
/// built with `withGlobalTauri: true`, so no npm package is required inside the
/// webview). Command names and argument shapes are mirrored 1:1 with
/// `src-tauri/src/lib.rs` — `test/desktop.test.mjs` fails the build if the two
/// lists drift apart.
type Invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export type PlatformCapabilities = {
  platform: string;
  capture_available: boolean;
  loopback_available: boolean;
  api_level: number;
  whisper_available: boolean;
  model_dir: string;
  db_path: string;
  queue_dir: string;
  notes: string[];
};

export type DeviceInfo = {
  id: string;
  name: string;
  kind: string;
  default_device: boolean;
  sample_rate: number;
  channels: number;
};

/// Mirrors `CaptureHealth` in src-tauri/src/models.rs.
export type CaptureHealth = {
  state: string;
  device_id: string | null;
  device_name: string | null;
  nominal_hz: number;
  observed_hz: number;
  drift_ppm: number;
  dropped_frames: number;
  clipping: boolean;
  disk_free_bytes: number;
  pending_chunks: number;
  pending_bytes: number;
  last_seq: number | null;
  message: string | null;
};

export type Meeting = {
  id: string;
  workspace_id: string;
  title: string;
  started_at: string;
  timezone: string;
  status: string;
  mode: string;
  revision: number;
  consent_state: string;
  language?: string;
  duration_ms?: number;
};

export type Segment = {
  id: string;
  revision_id: string;
  track_id: string;
  speaker_id?: string;
  start_ms: number;
  end_ms: number;
  text: string;
  language: string;
  confidence?: number;
  flags: string[];
};

export const COMMANDS = [
  'probe_capabilities',
  'list_devices',
  'start_capture',
  'pump_capture',
  'capture_health',
  'stop_capture',
  'set_capture_settings',
  'coverage_for',
  'configure_companion',
  'flush_queue',
  'recover_queue',
  'transcribe_local',
  'export_markdown',
] as const;

export type CommandName = (typeof COMMANDS)[number];

declare global {
  interface Window {
    __TAURI__?: { core?: { invoke?: Invoke } };
  }
}

function invoke(): Invoke {
  const bridge = window.__TAURI__?.core?.invoke;
  if (bridge) return bridge.bind(window.__TAURI__!.core) as Invoke;
  // Preview-only fallback: the page still renders in a plain browser, but every
  // command rejects instead of pretending audio was captured.
  return async (cmd) => {
    throw new Error(`Tauri bridge missing — ${cmd} cannot run in a plain browser preview`);
  };
}

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
export function toFa(value: number | string): string {
  return String(value).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}

export function formatBytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${toFa(size.toFixed(unit === 0 ? 0 : 1))} ${units[unit]}`;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  return parts.map((p) => toFa(String(p).padStart(2, '0'))).join(':');
}

export function coverageLabel(ratio: number): string {
  const percent = Math.round(ratio * 1000) / 10;
  if (ratio >= 0.999) return `${toFa('100')}٪ — همه قطعه‌ها ثبت و شمرده شده‌اند`;
  return `${toFa(percent.toFixed(1))}٪ — ${toFa(Math.round((1 - ratio) * 1000) / 10)}٪ شکاف ضبط دارد`;
}

const el = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

export type ConsoleState = {
  session: { meeting_id: string; track_id: string; kind: string; started_unix_ms: number } | null;
  caps: PlatformCapabilities | null;
  startedAt: number;
  timer: number | null;
  lastMeeting: Meeting | null;
};

export function createConsoleState(): ConsoleState {
  return { session: null, caps: null, startedAt: 0, timer: null, lastMeeting: null };
}

export function log(message: string, kind: 'info' | 'warn' | 'error' = 'info'): void {
  const list = el('log');
  const item = document.createElement('li');
  item.className = kind;
  const stamp = new Date().toLocaleTimeString('fa-IR', { hour12: false });
  item.textContent = `${stamp} — ${message}`;
  list.prepend(item);
  while (list.children.length > 120) list.lastChild && list.removeChild(list.lastChild);
  if (kind !== 'info') console[kind === 'warn' ? 'warn' : 'error'](message);
}

export async function boot(state: ConsoleState): Promise<void> {
  const call = invoke();
  try {
    state.caps = await call<PlatformCapabilities>('probe_capabilities');
    renderCapabilities(state);
  } catch (error) {
    el('caps').textContent = `خطا در بررسی قابلیت‌ها: ${String(error)}`;
    log(`probe_capabilities failed: ${String(error)}`, 'error');
  }
  await refreshDevices(state);
  wireUi(state);
}

export function renderCapabilities(state: ConsoleState): void {
  const caps = state.caps;
  if (!caps) return;
  const systemOption = el<HTMLSelectElement>('kind').querySelector<HTMLSelectElement>(
    'option[value="system"]',
  );
  if (systemOption && !caps.loopback_available) {
    systemOption.textContent = 'صدای سیستم — روی این سیستم در دسترس نیست';
    systemOption.disabled = true;
  }
  el('caps').textContent =
    `${caps.platform} · backend ${caps.api_level > 0 ? 'WASAPI' : 'mock'} · ` +
    `loopback: ${caps.loopback_available ? 'بله' : 'خیر'} · STT محلی: ${caps.whisper_available ? 'بله' : 'خیر'}`;
  caps.notes.forEach((note) => log(note, 'warn'));
  el('health-note').textContent = caps.whisper_available
    ? `مدل‌ها: ${caps.model_dir}`
    : 'این بیلد موتور تبدیل گفتار محلی ندارد؛ صدا با امانت کامل در صف می‌ماند تا همراه محلی در دسترس باشد.';
}

export async function refreshDevices(state: ConsoleState): Promise<void> {
  const call = invoke();
  const kind = el<HTMLSelectElement>('kind').value as 'mic' | 'system';
  const select = el<HTMLSelectElement>('device');
  select.replaceChildren();
  try {
    const devices = await call<DeviceInfo[]>('list_devices', { kind });
    devices.forEach((device) => {
      const option = document.createElement('option');
      option.value = device.id;
      option.textContent = `${device.name} · ${toFa(device.sample_rate)} Hz · ${toFa(device.channels)} ch${
        device.default_device ? ' (پیش‌فرض)' : ''
      }`;
      select.append(option);
    });
    if (!devices.length) log('هیچ دستگاهی پیدا نشد — ضبط را شروع نکنید', 'warn');
  } catch (error) {
    log(`list_devices: ${String(error)}`, 'error');
  }
  void state;
}

export function wireUi(state: ConsoleState): void {
  const start = el<HTMLButtonElement>('btn-start');
  const stop = el<HTMLButtonElement>('btn-stop');
  void stop;

  el('kind').addEventListener('change', () => void refreshDevices(state));

  start.addEventListener('click', () => void startCapture(state));
  stop.addEventListener('click', () => void stopCapture(state));

  el('btn-connect').addEventListener('click', () => void connect(state));
  el('btn-flush').addEventListener('click', () => void flush(state));
  el('btn-model').addEventListener('click', () => void testModel(state));
  el('btn-export').addEventListener('click', () => void exportMarkdown(state));
}

export async function startCapture(state: ConsoleState): Promise<void> {
  const chunk = Number(el<HTMLInputElement>('chunk').value);
  if (!Number.isFinite(chunk) || chunk < 5 || chunk > 15) {
    log('طول قطعه باید بین ۵ تا ۱۵ ثانیه باشد (Section 6.2)', 'error');
    return;
  }
  const call = invoke();
  try {
    await call('set_capture_settings', {
      settings: {
        sample_rate: 16000,
        channels: 1,
        chunk_seconds: chunk,
        max_pending_bytes: 1024 * 1024 * 1024,
        loopback: el<HTMLSelectElement>('kind').value === 'system',
      },
    });
    const device = el<HTMLSelectElement>('device').value || null;
    state.session = await call<ConsoleState['session']>('start_capture', {
      kind: el<HTMLSelectElement>('kind').value,
      deviceId: device,
      title: el<HTMLInputElement>('title').value || null,
    });
    state.startedAt = Date.now();
    el<HTMLButtonElement>('btn-start').disabled = true;
    el<HTMLButtonElement>('btn-stop').disabled = false;
    el('live-dot').classList.add('on');
    log(`ضبط شروع شد · track ${state.session?.track_id ?? '?'}`, 'info');
    state.timer = window.setInterval(() => void tick(state), 1000);
    await tick(state);
  } catch (error) {
    log(`شروع ضبط ناموفق: ${String(error)}`, 'error');
    el('health-note').textContent = `خطا: ${String(error)}`;
  }
}

export async function tick(state: ConsoleState): Promise<void> {
  const call = invoke();
  try {
    await call('pump_capture');
    const health = await call<CaptureHealth>('capture_health');
    renderHealth(health, state);
  } catch (error) {
    // A capture error is loud and stops the clock: silent loss is the failure mode
    // the master plan forbids.
    log(`خطای ضبط، متوقف شد: ${String(error)}`, 'error');
    if (state.timer !== null) window.clearInterval(state.timer);
    state.timer = null;
    el('live-dot').classList.remove('on');
    el('health-note').textContent = `ضبط متوقف شد: ${String(error)}`;
  }
}

export function renderHealth(health: CaptureHealth, state: ConsoleState): void {
  el('h-state').textContent = health.state;
  el('h-rate').textContent = `${toFa(Math.round(health.observed_hz))} Hz`;
  el('h-drift').textContent = toFa(health.drift_ppm);
  el('h-dropped').textContent = toFa(health.dropped_frames);
  el('h-clip').textContent = health.clipping ? 'بله — سطح را کم کنید' : 'خیر';
  el('h-pending').textContent = toFa(health.pending_chunks);
  el('h-bytes').textContent = formatBytes(health.pending_bytes);
  el('clock').textContent = formatClock(Date.now() - state.startedAt);
  el('clock-note').textContent = health.device_name ?? 'بدون دستگاه';
  el('meter').style.width = `${Math.min(100, Math.round(health.observed_hz > 0 ? levelFor(health) : 0))}%`;
  if (health.message) el('health-note').textContent = health.message;
  if (health.dropped_frames > 0) {
    el('health-note').textContent = `${toFa(health.dropped_frames)} فریم افتاده → شکاف ضبط ثبت شد`;
  }
}

/// The backend keeps no dB meter, so derive a visual level from its health fields.
export function levelFor(health: CaptureHealth): number {
  const clip = health.clipping ? 40 : 0;
  return Math.min(100, 12 + clip + Math.min(48, health.pending_chunks * 2));
}

export async function stopCapture(state: ConsoleState): Promise<void> {
  const call = invoke();
  if (state.timer !== null) window.clearInterval(state.timer);
  state.timer = null;
  try {
    const meeting = await call<Meeting>('stop_capture');
    state.lastMeeting = meeting;
    el('live-dot').classList.remove('on');
    el<HTMLButtonElement>('btn-start').disabled = false;
    el<HTMLButtonElement>('btn-stop').disabled = true;
    el<HTMLButtonElement>('btn-export').disabled = false;
    const trackId = state.session?.track_id ?? '';
    const coverage = await call<number>('coverage_for', { trackId });
    el('h-coverage').textContent = coverageLabel(coverage ?? 1);
    log(
      `جلسه بسته شد · ${meeting.id} · مدت ${formatClock(meeting.duration_ms ?? 0)} · وضعیت ${meeting.status}`,
      'info',
    );
    state.session = null;
  } catch (error) {
    log(`بستن جلسه ناموفق: ${String(error)}`, 'error');
  }
}

export async function connect(state: ConsoleState): Promise<void> {
  const call = invoke();
  const url = el<HTMLInputElement>('api-url').value.trim();
  const token = el<HTMLInputElement>('api-token').value;
  try {
    const base = await call<string>('configure_companion', { url, token });
    el('companion-state').textContent = `همراه محلی روی ${base} آماده است.`;
    log(`companion configured: ${base}`, 'info');
  } catch (error) {
    el('companion-state').textContent = `رد شد: ${String(error)}`;
    log(`companion rejected: ${String(error)}`, 'error');
  }
  void state;
}

export async function flush(state: ConsoleState): Promise<void> {
  const call = invoke();
  try {
    const sent = await call<number>('flush_queue');
    log(`${toFa(sent)} قطعه ارسال شد`, 'info');
  } catch (error) {
    log(`ارسال صف ناموفق (صف دست‌نخورده می‌ماند): ${String(error)}`, 'warn');
  }
  void state;
}

export async function testModel(state: ConsoleState): Promise<void> {
  const call = invoke();
  const modelDir = state.caps?.model_dir ?? 'models';
  try {
    await call<Segment[]>('transcribe_local', {
      meetingId: state.lastMeeting?.id ?? '',
      modelPath: `${modelDir}/ggml-large-v3.bin`,
      language: 'fa',
    });
    log('مدل محلی پاسخ داد', 'info');
  } catch (error) {
    // Expected when the build has no whisper engine: say so plainly.
    log(`پیاده‌سازی مدل: ${String(error)}`, 'warn');
    el('health-note').textContent = String(error);
  }
}

export async function exportMarkdown(state: ConsoleState): Promise<void> {
  const call = invoke();
  const meeting = state.lastMeeting;
  if (!meeting) return;
  try {
    const path = await call<string>('export_markdown', {
      meetingId: meeting.id,
      path: `${meeting.id}.md`,
    });
    log(`خروجی نوشته شد: ${path}`, 'info');
  } catch (error) {
    log(`خروجی ناموفق: ${String(error)}`, 'error');
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => void boot(createConsoleState()));
}
