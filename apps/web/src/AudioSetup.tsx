import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Volume2, AlertTriangle, CheckCircle2, SlidersHorizontal } from 'lucide-react';
import { toFaDigits } from '@meeting-intel/export';
import type { AudioSetupSettings } from './store.js';

export interface AudioMeter {
  rmsDb: number;
  peakDb: number;
  clipped: boolean;
  level: number;
}

interface DeviceChoice {
  deviceId: string;
  label: string;
}

const TARGET_DB = -12;
const SWEET_SPAN = 8;

function toDb(amplitude: number): number {
  if (amplitude <= 0.0002) return -96;
  return Math.max(-96, Math.min(0, 20 * Math.log10(amplitude)));
}

export function audioAdvice(meter: AudioMeter | null): { tone: 'ok' | 'warn' | 'bad'; text: string } {
  if (!meter) return { tone: 'warn', text: 'برای سنجش، صحبت کنید یا صدا پخش کنید.' };
  if (meter.clipped) return { tone: 'bad', text: 'کلیپ (برش) شناسایی شد — سطح ورودی را کم کنید.' };
  if (meter.rmsDb < TARGET_DB - 10) return { tone: 'bad', text: 'صدا بسیار آرام است؛ سطح ورودی را بالا ببرید.' };
  if (meter.rmsDb < TARGET_DB - 4) return { tone: 'warn', text: 'سطح کمی پایین‌تر از هدف است.' };
  if (meter.rmsDb > -4) return { tone: 'warn', text: 'نزدیک به سقف؛ برای جلوگیری از برش سطح را کم کنید.' };
  return { tone: 'ok', text: 'سطح صدا در بازهٔ مناسب ضبط است.' };
}

/**
 * Precise session-audio setup: device, gain, limiter/noise suppression, chunk length and a
 * live RMS/peak meter. Values persist in settings and are stored on the meeting record, so the
 * minutes can state exactly how the audio was captured.
 */
export function AudioSetup({
  settings,
  onChange,
  disabled,
}: {
  settings: AudioSetupSettings;
  onChange: (next: AudioSetupSettings) => void;
  disabled?: boolean;
}) {
  const [devices, setDevices] = useState<DeviceChoice[]>([]);
  const [meter, setMeter] = useState<AudioMeter | null>(null);
  const [monitoring, setMonitoring] = useState(false);
  const [error, setError] = useState('');
  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    if (!navigator.mediaDevices?.enumerateDevices) {
      setError('این مرورگر دستگاه‌های صوتی را فهرست نمی‌کند (نیازمند HTTPS یا localhost).');
      return;
    }
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (!alive) return;
        const inputs = list
          .filter((device) => device.kind === 'audioinput')
          .map((device, index) => ({
            deviceId: device.deviceId,
            label: device.label || `میکروفون ${index + 1}`,
          }));
        setDevices(inputs);
      })
      .catch(() => setError('دسترسی به فهرست دستگاه‌های صوتی داده نشد.'));
    return () => {
      alive = false;
    };
  }, []);

  const stopMeter = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    setMonitoring(false);
    setMeter(null);
  }, []);

  useEffect(() => stopMeter, [stopMeter]);

  const startMeter = async () => {
    setError('');
    if (!navigator.mediaDevices) {
      setError('مرورگر شما API ضبط رسانه ندارد.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: settings.deviceId ? { exact: settings.deviceId } : undefined,
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
        },
      });
      streamRef.current = stream;
      const Ctor: typeof AudioContext =
        window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctor();
      ctxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      let peak = 0;
      const tick = () => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        let localPeak = 0;
        for (const sample of buffer) {
          sum += sample * sample;
          localPeak = Math.max(localPeak, Math.abs(sample));
        }
        peak = Math.max(peak * 0.92, localPeak);
        const rmsDb = toDb(Math.sqrt(sum / buffer.length));
        setMeter({
          rmsDb,
          peakDb: toDb(peak),
          clipped: peak >= 0.999,
          level: Math.min(1, Math.max(0, (rmsDb + 60) / 60)),
        });
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
      setMonitoring(true);
    } catch {
      setError('اجازهٔ دسترسی به میکروفون داده نشد یا دستگاه در دسترس نیست.');
    }
  };

  const advice = audioAdvice(meter);
  const barWidth = meter ? `${Math.round((meter.rmsDb + 60) * (100 / 60))}%` : '0%';

  return (
    <div className="card audio-setup">
      <div className="audio-setup-head">
        <h3>
          <SlidersHorizontal size={15} /> تنظیم دقیق صدای جلسه
        </h3>
        <span className={`audio-advice tone-${advice.tone}`}>
          {advice.tone === 'ok' ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />} {advice.text}
        </span>
      </div>

      <div className="grid-2">
        <div>
          <label className="field-label" htmlFor="audio-device">
            دستگاه ورودی
          </label>
          <select
            id="audio-device"
            className="select"
            disabled={disabled}
            value={settings.deviceId}
            onChange={(event) => onChange({ ...settings, deviceId: event.target.value })}
          >
            <option value="">پیش‌فرض سیستم</option>
            {devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
          </select>
          <p className="field-hint">
            {devices.length === 0
              ? 'برای دیدن نام دستگاه‌ها یک‌بار اجازهٔ میکروفون بدهید.'
              : `${toFaDigits(devices.length)} ورودی پیدا شد.`}
          </p>
        </div>

        <div>
          <label className="field-label" htmlFor="audio-gain">
            تقویت ورودی: <span className="ltr">{settings.gainDb > 0 ? `+${settings.gainDb}` : settings.gainDb} dB</span>
          </label>
          <input
            id="audio-gain"
            type="range"
            min={-18}
            max={12}
            step={1}
            disabled={disabled}
            value={settings.gainDb}
            onChange={(event) => onChange({ ...settings, gainDb: Number(event.target.value) })}
          />
          <p className="field-hint">هدف: حدود −۱۲ dBFS با پیک زیر −۳ dBFS.</p>
        </div>
      </div>

      <div className="audio-meter" aria-hidden={!monitoring}>
        <div className="audio-meter-bar">
          <div className="audio-meter-fill" style={{ width: barWidth }} />
          <div className="audio-meter-target" style={{ insetInlineStart: `${((TARGET_DB + 60) / 60) * 100}%` }} />
        </div>
        <div className="audio-meter-readout">
          <span className="ltr">RMS {meter ? meter.rmsDb.toFixed(1) : '—'} dB</span>
          <span className="ltr">Peak {meter ? meter.peakDb.toFixed(1) : '—'} dB</span>
          <button className="btn btn-sm" onClick={monitoring ? stopMeter : startMeter} disabled={disabled}>
            <Mic size={14} /> {monitoring ? 'توقف سنجش' : 'سنجش سطح صدا'}
          </button>
        </div>
      </div>

      <div className="audio-flags">
        <label className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={settings.noiseSuppression}
            onChange={(event) => onChange({ ...settings, noiseSuppression: event.target.checked })}
          />
          <Volume2 size={14} /> کاهش نویز
        </label>
        <label className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={settings.echoCancellation}
            onChange={(event) => onChange({ ...settings, echoCancellation: event.target.checked })}
          />
          <Mic size={14} /> حذف اکو
        </label>
        <label className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={settings.autoGainControl}
            onChange={(event) => onChange({ ...settings, autoGainControl: event.target.checked })}
          />
          کنترل خودکار تقویت
        </label>
        <label className="check">
          <input
            type="checkbox"
            disabled={disabled}
            checked={settings.limiter}
            onChange={(event) => onChange({ ...settings, limiter: event.target.checked })}
          />
          محدودکنندهٔ برش (limiter)
        </label>
      </div>

      <div className="grid-2">
        <div>
          <label className="field-label" htmlFor="audio-chunk">
            طول قطعهٔ ضبط
          </label>
          <select
            id="audio-chunk"
            className="select"
            disabled={disabled}
            value={String(settings.chunkSeconds)}
            onChange={(event) => onChange({ ...settings, chunkSeconds: Number(event.target.value) })}
          >
            {[5, 8, 10, 12, 15].map((seconds) => (
              <option key={seconds} value={seconds}>
                {seconds} ثانیه
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="audio-silence">
            آستانهٔ سکوت: <span className="ltr">{settings.silenceDb} dB</span>
          </label>
          <input
            id="audio-silence"
            type="range"
            min={-60}
            max={-20}
            step={1}
            disabled={disabled}
            value={settings.silenceDb}
            onChange={(event) => onChange({ ...settings, silenceDb: Number(event.target.value) })}
          />
        </div>
      </div>

      {error && <p className="field-error">{error}</p>}
    </div>
  );
}
