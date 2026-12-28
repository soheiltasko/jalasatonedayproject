import type { Segment } from '@meeting-intel/contracts';
import type { SttAdapter, SttTranscribeRequest } from './index.js';

/**
 * A coverage hint supplied by the caller so the mock never invents speech
 * for ranges that were not actually captured (anti-hallucination rule,
 * AI-Meeting-Master-Plan.md Section 5 & 7).
 */
export interface CoverageHint {
  start_ms: number;
  end_ms: number;
  /** false => capture gap, must NOT produce text */
  speech: boolean;
}

export interface MockSttOptions {
  /** Segment length in ms (default 12000). */
  segmentMs?: number;
  /** Sample utterances used round-robin. */
  samples?: readonly string[];
  /** Base confidence for generated segments (default 0.86). */
  confidence?: number;
}

const FA_SAMPLES = [
  'سلام، ممنون که وقت گذاشتید. امروز درباره برنامه انتشار نسخه بعدی صحبت می‌کنیم.',
  'بخش اول این است که موتور رونویسی را روی دستگاه تست کنیم و پوشش صدا را بررسی کنیم.',
  'قرار است سید تا پایان هفته گزارش کیفیت صدا را آماده کند و در جلسه بیاورد.',
  'ما باید مشکل نیم‌فاصله در خروجی را حل کنیم چون در فایل Markdown بهم ریخته است.',
  'تاریخ نهایی انتشار شنبه ۱۵ فروردین است و هیچ منبع ابری در این مرحله استفاده نمی‌شود.',
  'در خصوص بودجه، قرار شد هزینه تست‌های ابری به سه میلیون تومان کاهش یابد.',
  'یک نکته امنیتی: کلید API نباید در باندل مرورگر باشد و باید در vault نگه‌داری شود.',
  'خوب بود. جلسه تمام شد و وظایف در سیستم پیگیری ثبت می‌شود.',
];

const EN_SAMPLES = [
  'Hello, thanks for joining. Today we review the release plan for the next version.',
  'The first item is to test the on-device transcription engine and check coverage.',
  'Sara will prepare the audio quality report before the end of the week.',
  'We must fix the half-space issue in the Markdown export because it is broken.',
  'The final release date is set and no cloud source is used at this stage.',
  'About the budget, the cloud test cost should be reduced.',
  'One security note: the API key must never be in the browser bundle.',
  'Good session. The meeting is closed and the actions are tracked.',
];

/**
 * Deterministic mock STT adapter used for tests and for the offline demo path.
 * It is explicitly flagged with `isMock = true` so no UI can present its output
 * as a real transcription (AI-Meeting-Master-Plan.md Section 2 & 16).
 *
 * Real adapters (whisper.cpp / cloud) must implement the same `SttAdapter` port.
 */
export class MockSttAdapter implements SttAdapter {
  readonly id = 'mock-stt-dev';
  readonly isMock = true;
  private readonly segmentMs: number;
  private readonly samples: readonly string[];
  private readonly confidence: number;

  constructor(opts: MockSttOptions = {}) {
    this.segmentMs = Math.max(1000, opts.segmentMs ?? 12000);
    this.samples = opts.samples ?? FA_SAMPLES;
    this.confidence = opts.confidence ?? 0.86;
  }

  async transcribe(req: SttTranscribeRequest): Promise<Segment[]> {
    const lang = req.language === 'en' ? 'en' : 'fa';
    const pool = lang === 'en' ? EN_SAMPLES : FA_SAMPLES;
    const hints = req.coverage && req.coverage.length > 0
      ? req.coverage
      : [{ start_ms: 0, end_ms: req.duration_ms, speech: true } satisfies CoverageHint];

    const segments: Segment[] = [];
    let idx = 0;

    for (const hint of hints) {
      // Never fabricate text for gaps or non-speech spans.
      if (!hint.speech) continue;
      const start = Math.max(0, Math.floor(hint.start_ms));
      const end = Math.min(Math.floor(req.duration_ms), Math.floor(hint.end_ms));
      if (end <= start) continue;

      for (let cursor = start; cursor < end; cursor += this.segmentMs) {
        const segEnd = Math.min(end, cursor + this.segmentMs);
        if (segEnd - cursor < 800) continue;
        segments.push({
          id: `${req.revision_id}-seg-${idx}`,
          revision_id: req.revision_id,
          track_id: req.track_id,
          speaker_id: null,
          start_ms: cursor,
          end_ms: segEnd,
          text: pool[idx % pool.length],
          language: lang,
          confidence: Math.round(this.confidence * 100) / 100,
          flags: [],
        });
        idx += 1;
      }
    }

    return segments;
  }
}
