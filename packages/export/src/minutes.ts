import type { ActionItem, Evidence, Meeting, Participant, Segment, Speaker } from '@meeting-intel/contracts';

/**
 * The standard meeting-minutes template (صورت‌جلسه).
 *
 * Section order follows the conventional corporate/ISO-style minute structure:
 * identification → attendance → audio provenance → agenda → summary → decisions →
 * actions → risks → next meeting → approval → appendices. Every rendered value is
 * derived from stored data (no invented facts): missing input renders as «ثبت نشده»
 * and QA flags stay visible, because a minute that hides gaps is not a record.
 *
 * Persian-first: Jalali dates via ICU (`fa-IR-u-ca-persian`), Persian digits, RTL
 * output in HTML/Word. If ICU lacks the Persian calendar the document degrades to the
 * ISO date and says so, instead of guessing a calendar.
 */

export const MINUTES_TEMPLATE_VERSION = '2026.1';
export const MINUTES_SCHEMA_VERSION = '1.0.0';

export type MinutesSectionId =
  | 'identification'
  | 'attendance'
  | 'audio'
  | 'agenda'
  | 'summary'
  | 'decisions'
  | 'actions'
  | 'risks'
  | 'next'
  | 'approval'
  | 'appendix';

export interface MinutesFieldSpec {
  key: string;
  label_fa: string;
  kind: 'text' | 'date' | 'time' | 'select' | 'list' | 'number';
  required: boolean;
  hint_fa?: string;
}

export interface MinutesSectionSpec {
  id: MinutesSectionId;
  title_fa: string;
  title_en: string;
  required: boolean;
  hint_fa: string;
  fields: MinutesFieldSpec[];
}

/** Single source of truth for the UI form, the exporters and API validation. */
export const MINUTES_TEMPLATE: readonly MinutesSectionSpec[] = [
  {
    id: 'identification',
    title_fa: 'مشخصات جلسه',
    title_en: 'Meeting identification',
    required: true,
    hint_fa: 'شماره، موضوع، تاریخ و زمان، محل، رئیس و دبیر جلسه',
    fields: [
      { key: 'document_no', label_fa: 'شمارهٔ صورت‌جلسه', kind: 'text', required: true },
      { key: 'subject', label_fa: 'موضوع جلسه', kind: 'text', required: true },
      { key: 'date', label_fa: 'تاریخ (هجری شمسی)', kind: 'date', required: true },
      { key: 'start_time', label_fa: 'ساعت شروع', kind: 'time', required: true },
      { key: 'end_time', label_fa: 'ساعت پایان', kind: 'time', required: true },
      { key: 'duration', label_fa: 'مدت', kind: 'text', required: true },
      { key: 'timezone', label_fa: 'منطقهٔ زمانی', kind: 'text', required: true },
      { key: 'location', label_fa: 'محل / بستر برگزاری', kind: 'text', required: false },
      { key: 'chair', label_fa: 'رئیس جلسه', kind: 'text', required: false },
      { key: 'secretary', label_fa: 'دبیر جلسه', kind: 'text', required: false },
      { key: 'classification', label_fa: 'درجهٔ محرمانگی', kind: 'select', required: true },
    ],
  },
  {
    id: 'attendance',
    title_fa: 'حاضرین و غایبین',
    title_en: 'Attendance',
    required: true,
    hint_fa: 'نام، نقش و وضعیت شرکت؛ هویت‌های تأییدنشده جدا نشان داده می‌شوند',
    fields: [
      { key: 'present', label_fa: 'حاضرین', kind: 'list', required: true },
      { key: 'absent', label_fa: 'غایبین', kind: 'list', required: false },
      { key: 'unconfirmed', label_fa: 'هویت تأییدنشده', kind: 'list', required: false },
    ],
  },
  {
    id: 'audio',
    title_fa: 'وضعیت ضبط و کیفیت صوت',
    title_en: 'Recording and audio quality',
    required: true,
    hint_fa: 'دستگاه، سطح ورودی، پوشش زمان، فاصله‌ها و هشدارهای کیفیت',
    fields: [
      { key: 'device', label_fa: 'دستگاه ورودی', kind: 'text', required: false },
      { key: 'format', label_fa: 'نرخ نمونه / کانال', kind: 'text', required: false },
      { key: 'input_level', label_fa: 'سطح ورودی', kind: 'text', required: false },
      { key: 'coverage', label_fa: 'پوشش ضبط', kind: 'number', required: true },
      { key: 'gaps', label_fa: 'فاصله‌های ضبط', kind: 'list', required: false },
      { key: 'silence', label_fa: 'سکوت ثبت‌شده', kind: 'text', required: false },
      { key: 'clipping', label_fa: 'نمونه‌های کلیپ‌شده', kind: 'number', required: false },
      { key: 'model', label_fa: 'موتور تبدیل گفتار', kind: 'text', required: false },
    ],
  },
  {
    id: 'agenda',
    title_fa: 'دستور جلسه',
    title_en: 'Agenda',
    required: false,
    hint_fa: 'موضوعات به ترتیب مطرح‌شدن، با برچسب زمان',
    fields: [{ key: 'items', label_fa: 'عناصر دستور جلسه', kind: 'list', required: false }],
  },
  {
    id: 'summary',
    title_fa: 'خلاصهٔ جلسه',
    title_en: 'Executive summary',
    required: true,
    hint_fa: 'خلاصهٔ اجرایی و نکات کلیدی؛ در نبود خروجی مدل، گزیده‌های استخراجی',
    fields: [
      { key: 'summary', label_fa: 'خلاصه', kind: 'text', required: true },
      { key: 'key_points', label_fa: 'نکات کلیدی', kind: 'list', required: false },
    ],
  },
  {
    id: 'decisions',
    title_fa: 'تصمیم‌ها',
    title_en: 'Decisions',
    required: false,
    hint_fa: 'هر تصمیم با برچسب زمان و مستند به قطعهٔ گفتار',
    fields: [{ key: 'items', label_fa: 'تصمیم‌ها', kind: 'list', required: false }],
  },
  {
    id: 'actions',
    title_fa: 'اقدامات (شرح اقدام)',
    title_en: 'Action items',
    required: false,
    hint_fa: 'عنوان اقدام، مسئول، مهلت، وضعیت و نحوهٔ راستی‌آزمایی',
    fields: [{ key: 'items', label_fa: 'اقدامات', kind: 'list', required: false }],
  },
  {
    id: 'risks',
    title_fa: 'ریسک‌ها و موانع',
    title_en: 'Risks and blockers',
    required: false,
    hint_fa: 'موارد باز، وابستگی‌ها و هشدارهای کیفیت',
    fields: [{ key: 'items', label_fa: 'ریسک‌ها', kind: 'list', required: false }],
  },
  {
    id: 'next',
    title_fa: 'جلسهٔ بعد',
    title_en: 'Next meeting',
    required: false,
    hint_fa: 'زمان و موضوع جلسهٔ آتی',
    fields: [
      { key: 'when', label_fa: 'زمان', kind: 'date', required: false },
      { key: 'topic', label_fa: 'دستور دنبال‌گیری', kind: 'text', required: false },
    ],
  },
  {
    id: 'approval',
    title_fa: 'تأیید و امضا',
    title_en: 'Approval',
    required: true,
    hint_fa: 'امضای رئیس و دبیر جلسه؛ متن خودکار است و نیازمند بازبینی',
    fields: [
      { key: 'chair_name', label_fa: 'نام رئیس جلسه', kind: 'text', required: false },
      { key: 'secretary_name', label_fa: 'نام دبیر جلسه', kind: 'text', required: false },
      { key: 'approved_at', label_fa: 'تاریخ تأیید', kind: 'date', required: false },
    ],
  },
  {
    id: 'appendix',
    title_fa: 'پیوست‌ها',
    title_en: 'Appendices',
    required: false,
    hint_fa: 'نقشهٔ گویندگان، نمای ترنسکریپت، فهرست فایل‌های بسته',
    fields: [{ key: 'files', label_fa: 'فایل‌ها', kind: 'list', required: false }],
  },
];

export const MINUTES_CLASSIFICATIONS = ['عمومی', 'داخلی', 'محرمانه'] as const;
export type MinutesClassification = (typeof MINUTES_CLASSIFICATIONS)[number];

export interface MinutesAgendaItem {
  title: string;
  at_ms?: number;
  decided?: string;
}

export interface MinutesDecision {
  text: string;
  at_ms?: number;
  vote?: string;
  evidence?: readonly Evidence[];
}

export interface MinutesAudioSpec {
  device?: string | null;
  sample_rate?: number | null;
  channels?: number | null;
  chunk_seconds?: number | null;
  input_level?: string | null;
  gain_db?: number | null;
  model?: string | null;
  coverage_ratio?: number | null;
  silent_ms?: number | null;
  clipped_packets?: number | null;
  gaps?: readonly { start_ms: number; end_ms: number; reason?: string | null }[];
}

export interface MinutesInput {
  meeting: Meeting;
  participants?: readonly Participant[];
  speakers?: readonly Speaker[];
  segments?: readonly Segment[];
  actionItems?: readonly ActionItem[];
  summary?: string | null;
  keyPoints?: readonly string[];
  decisions?: readonly MinutesDecision[];
  agenda?: readonly MinutesAgendaItem[];
  risks?: readonly string[];
  audio?: MinutesAudioSpec;
  chair?: string | null;
  secretary?: string | null;
  location?: string | null;
  documentNo?: string | null;
  classification?: MinutesClassification;
  nextMeetingAt?: string | null;
  nextMeetingTopic?: string | null;
  approval?: { chair_name?: string | null; secretary_name?: string | null; approved_at?: string | null };
  attachments?: readonly string[];
  generatedAt?: Date;
}

export interface MinutesRosterEntry {
  name: string;
  role: string;
  confirmed: boolean;
}

export interface MinutesSpeakerShare {
  label: string;
  turns: number;
  spoke_ms: number;
  mapped: string;
}

export interface MinutesDocument {
  template_version: string;
  schema_version: string;
  language: 'fa';
  direction: 'rtl';
  classification: MinutesClassification;
  document_no: string;
  document_no_fa: string;
  subject: string;
  meeting_id: string;
  workspace_id: string;
  status: string;
  generated_at: string;
  calendar_available: boolean;
  dates: {
    jalali: string;
    jalali_long: string;
    jalali_iso: string;
    gregorian: string;
    weekday: string;
    start_time: string;
    end_time: string;
    duration: string;
    timezone: string;
    timezone_local: string;
  };
  location: string;
  chair: string;
  secretary: string;
  roster: { present: MinutesRosterEntry[]; absent: MinutesRosterEntry[]; unconfirmed: MinutesRosterEntry[] };
  audio: {
    device: string;
    format: string;
    input_level: string;
    coverage: string;
    coverage_ratio: number | null;
    gaps: { at: string; length: string; reason: string }[];
    silent: string;
    clipped: string;
    model: string;
  };
  agenda: { no: string; title: string; at: string; decided: string }[];
  summary: string;
  summary_source: 'model' | 'extractive';
  key_points: { text: string; at: string }[];
  decisions: { no: string; text: string; at: string; vote: string; evidence: string }[];
  actions: {
    no: string;
    title: string;
    owner: string;
    due: string;
    due_raw: string;
    status: string;
    verification: string;
    evidence: string;
  }[];
  risks: string[];
  next: { when: string; topic: string };
  approval: {
    chair_name: string;
    secretary_name: string;
    approved_at: string;
    /**
     * True only when that role actually signed (`input.approval.*_name`). The *name* fields fall
     * back to the section-۱ chair/secretary so the signature block still says who owes a
     * signature — without this flag a printed name could be mistaken for a completed signature.
     */
    chair_signed: boolean;
    secretary_signed: boolean;
    /** Roles that still owe a signature, in template order. Empty means the document is fully signed. */
    pending_signatures: string[];
  };
  appendix: {
    files: string[];
    speakers: MinutesSpeakerShare[];
    transcript_rows: { at: string; speaker: string; text: string }[];
    stats: { segments: number; words: number; speakers: number; low_confidence: number; flagged: number };
  };
  qa: string[];
  footnotes: string[];
}

export const MISSING = 'ثبت نشده';

/** Labels for the two signature slots of section ۱۱. */
export const SIGN_ROLE_CHAIR = 'رئیس جلسه';
export const SIGN_ROLE_SECRETARY = 'دبیر جلسه';
export const UNSIGNED_SUFFIX = ' — امضا نکرده';
const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
const ACTION_STATUS_FA: Record<string, string> = {
  open: 'باز',
  in_progress: 'در حال انجام',
  done: 'انجام شده',
  cancelled: 'لغو شده',
  blocked: 'مسدود',
};

export function toFaDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (digit) => FA_DIGITS[Number(digit)]);
}

function hasPersianCalendar(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('fa-IR-u-ca-persian', { dateStyle: 'long', timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function tryFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  date: Date,
  tz: string,
): string | null {
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: tz }).format(date);
  } catch {
    return null;
  }
}

interface JalaliParts {
  /** `1405-01-01` — Latin digits, safe inside filenames and document numbers. */
  iso: string;
  year: string;
  month: string;
  day: string;
}

/**
 * Jalali date parts straight from ICU (`u-ca-persian`), never an approximation.
 * Returns null when the runtime lacks the Persian calendar (small-icu builds).
 */
export function jalaliParts(date: Date, tz: string): JalaliParts | null {
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone: tz,
    }).formatToParts(date);
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    if (!/\d{3,4}/.test(year) || !/\d{1,2}/.test(month) || !/\d{1,2}/.test(day)) return null;
    return {
      iso: `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
      year,
      month,
      day,
    };
  } catch {
    return null;
  }
}

/** `۱۴۰۵/۰۱/۰۱` with Persian digits, or null when the calendar is unavailable. */
export function formatJalaliDate(value: string | Date, tz: string): string | null {
  const parts = jalaliParts(value instanceof Date ? value : new Date(value), tz);
  return parts ? toFaDigits(`${parts.year}/${parts.month}/${parts.day}`) : null;
}

/** Long Persian form assembled from parts, so the word order is the natural one. */
function formatJalaliLong(date: Date, tz: string): string | null {
  const parts = jalaliParts(date, tz);
  if (!parts) return null;
  const monthName = tryFormat('fa-IR-u-ca-persian', { month: 'long' }, date, tz);
  if (!monthName) return toFaDigits(`${parts.year}/${parts.month}/${parts.day}`);
  const weekday = tryFormat('fa-IR', { weekday: 'long' }, date, tz);
  const head = weekday ? `${weekday} ` : '';
  return `${head}${toFaDigits(String(Number(parts.day)))} ${monthName} ${toFaDigits(parts.year)}`;
}

function timeZoneLabel(date: Date, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('fa-IR', { timeZone: tz, timeZoneName: 'long' }).formatToParts(date);
    const label = parts.find((part) => part.type === 'timeZoneName')?.value;
    if (label) return label;
  } catch {
    /* small-icu or unknown zone: fall back to the identifier */
  }
  return tz;
}

/** `01:24:07` — timecodes stay ASCII so they remain sortable and searchable. */
export function formatTimecodeMs(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatPersianDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const bits: string[] = [];
  if (h) bits.push(`${toFaDigits(h)} ساعت`);
  if (m) bits.push(`${toFaDigits(m)} دقیقه`);
  if (!h && s) bits.push(`${toFaDigits(s)} ثانیه`);
  return bits.length ? bits.join(' و ') : 'کمتر از یک ثانیه';
}

function cleanText(value: string | null | undefined): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  return text.length ? text : MISSING;
}

function shortHash(seed: string, length = 4): string {
  let h = 0x811c_9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x0100_0193) >>> 0;
  }
  return h.toString(36).slice(0, length).toUpperCase();
}

function countWords(segments: readonly Segment[]): number {
  let words = 0;
  for (const seg of segments) words += seg.text.split(/\s+/).filter(Boolean).length;
  return words;
}

/**
 * Extractive fallback: the longest trustworthy segments, in time order. Used only when no
 * model summary exists, and always labelled — the exporter never presents invented prose.
 */
export function extractiveHighlights(segments: readonly Segment[], limit = 5): { text: string; at: string }[] {
  const ranked = segments
    .filter((seg) => seg.text.trim().length > 0 && !(seg.confidence !== null && seg.confidence < 0.45))
    .sort((a, b) => {
      const score = (s: Segment) => (s.end_ms - s.start_ms) * (s.confidence ?? 0.6) + s.text.length;
      return score(b) - score(a);
    })
    .slice(0, limit)
    .sort((a, b) => a.start_ms - b.start_ms);
  return ranked.map((seg) => ({
    text: seg.text.length > 260 ? `${seg.text.slice(0, 257)}…` : seg.text,
    at: formatTimecodeMs(seg.start_ms),
  }));
}

export function buildMinutesDocument(input: MinutesInput): MinutesDocument {
  const meeting = input.meeting;
  const participants = input.participants ?? [];
  const speakers = input.speakers ?? [];
  const segments = input.segments ?? [];
  const actionItems = input.actionItems ?? [];
  const tz = meeting.timezone || 'UTC';
  const start = new Date(meeting.started_at);
  const durationMs =
    typeof meeting.duration_ms === 'number' && meeting.duration_ms > 0
      ? meeting.duration_ms
      : segments.length > 0
        ? Math.max(...segments.map((seg) => seg.end_ms))
        : 0;
  const end = new Date(start.getTime() + durationMs);
  const calendar = hasPersianCalendar(tz);

  const jalaliIso = calendar ? (jalaliParts(start, tz)?.iso ?? null) : null;
  const jalali = jalaliIso ? toFaDigits(jalaliIso.replace(/-/g, '/')) : MISSING;
  const jalaliLong = calendar ? (formatJalaliLong(start, tz) ?? MISSING) : MISSING;
  const gregorian = tryFormat('en-CA', { dateStyle: 'short' }, start, tz)?.replace(/\//g, '-') ??
    start.toISOString().slice(0, 10);

  const labels = new Map(speakers.map((speaker) => [speaker.id, speaker.label]));
  const turnsBySpeaker = new Map<string, { turns: number; ms: number }>();
  for (const seg of segments) {
    const key = seg.speaker_id ?? '__unknown__';
    const acc = turnsBySpeaker.get(key) ?? { turns: 0, ms: 0 };
    acc.turns += 1;
    acc.ms += Math.max(0, seg.end_ms - seg.start_ms);
    turnsBySpeaker.set(key, acc);
  }

  const entry = (person: Participant): MinutesRosterEntry => ({
    name: cleanText(person.display_name),
    role: person.role && person.role.trim() ? person.role.trim() : 'عضو',
    confirmed: person.confirmed,
  });

  const present = participants.filter((p) => p.confirmed && p.role !== 'غایب').map(entry);
  const absent = participants.filter((p) => p.role === 'غایب').map(entry);
  const unconfirmed = participants.filter((p) => !p.confirmed && p.role !== 'غایب').map(entry);

  const speakerShares: MinutesSpeakerShare[] = [...turnsBySpeaker.entries()]
    .filter(([id]) => id !== '__unknown__')
    .map(([id, value]) => ({
      label: labels.get(id) ?? `گویندهٔ بی‌نام`,
      turns: value.turns,
      spoke_ms: value.ms,
      mapped: participants.some((p) => p.id === id) ? 'نگاشت‌شده به عضو' : 'بی‌نام',
    }))
    .sort((a, b) => b.spoke_ms - a.spoke_ms);

  const audio = input.audio ?? {};
  const coverageRatio =
    typeof audio.coverage_ratio === 'number' ? Math.min(1, Math.max(0, audio.coverage_ratio)) : null;
  const gaps = [...(audio.gaps ?? [])]
    .sort((a, b) => a.start_ms - b.start_ms)
    .map((gap) => ({
      at: formatTimecodeMs(gap.start_ms),
      length: formatPersianDuration(Math.max(0, gap.end_ms - gap.start_ms)),
      reason: cleanText(gap.reason ?? 'بدون دلیل ثبت‌شده'),
    }));
  const gapTotalMs = (audio.gaps ?? []).reduce((sum, gap) => sum + Math.max(0, gap.end_ms - gap.start_ms), 0);

  const summaryGiven = cleanText(input.summary ?? null);
  const extract = summaryGiven === MISSING ? extractiveHighlights(segments) : [];
  const keyPoints =
    input.keyPoints && input.keyPoints.length
      ? input.keyPoints.map((text) => ({ text: cleanText(text), at: '' }))
      : extract;

  const qa: string[] = [];
  if (coverageRatio === null) {
    qa.push('پوشش ضبط گزارش نشده است؛ این صورت‌جلسه کامل‌بودن گفت‌وگو را تأیید نمی‌کند.');
  } else if (coverageRatio < 0.98) {
    qa.push(`پوشش ضبط ${toFaDigits(Math.round(coverageRatio * 100))}٪ است — بخشی از گفت‌وگو ثبت نشده.`);
  }
  if (gaps.length) {
    qa.push(
      `${toFaDigits(gaps.length)} فاصلهٔ ضبط با مجموع ${formatPersianDuration(gapTotalMs)} به‌عنوان سکوت فرض نشده است.`,
    );
  }
  const lowConfidence = segments.filter((seg) => seg.confidence !== null && seg.confidence < 0.6).length;
  if (lowConfidence) qa.push(`${toFaDigits(lowConfidence)} قطعه با اطمینان کمتر از ۶۰٪؛ متن ممکن است نادرست باشد.`);
  const flagged = segments.filter((seg) => seg.flags.length > 0).length;
  if (flagged) qa.push(`${toFaDigits(flagged)} قطعه دارای هشدار کیفیت (تکرار/سکوت/برش) است.`);
  const unverified = actionItems.filter((item) => item.verification !== 'verified').length;
  if (unverified) qa.push(`${toFaDigits(unverified)} اقدام هنوز راستی‌آزمایی نشده است.`);
  if (!calendar) qa.push('تقویم شمسی در این محیط در دسترس نبود؛ تاریخ میلادی/ISO ملاک است.');
  if (meeting.consent_state !== 'granted') {
    qa.push(`وضعیت رضایت «${meeting.consent_state}» است؛ پیش از توزیع سند بررسی شود.`);
  }
  if (segments.length === 0) qa.push('هیچ قطعهٔ گفتاری ثبت نشده است؛ این سند فقط شامل اطلاعات جلسه است.');

  // Identifiers stay ASCII (Latin digits) so they survive filesystems, URLs and mail gateways;
  // `document_no_fa` is the same identifier rendered for the Persian body.
  const stamp = (calendar && jalaliIso ? jalaliIso : gregorian).replace(/-/g, '');
  const supplied = input.documentNo?.trim();
  const fallback = `MI-${stamp}-${shortHash(meeting.id)}`;
  // The number doubles as a filename inside the export bundle, so only path-safe
  // characters survive; a caller passing "../../etc/x" gets a sanitised identifier.
  let documentNo = supplied
    ? supplied.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+/, '').slice(0, 64)
    : '';
  if (!documentNo) documentNo = fallback;
  const nextWhen = input.nextMeetingAt
    ? (calendar ? formatJalaliLong(new Date(input.nextMeetingAt), tz) : null) ?? cleanText(input.nextMeetingAt)
    : MISSING;
  const nextTime =
    input.nextMeetingAt && calendar
      ? tryFormat('fa-IR', { timeStyle: 'short' }, new Date(input.nextMeetingAt), tz)
      : null;
  const nextLabel = nextTime ? `${nextWhen} — ساعت ${nextTime}` : nextWhen;

  return {
    template_version: MINUTES_TEMPLATE_VERSION,
    schema_version: MINUTES_SCHEMA_VERSION,
    language: 'fa',
    direction: 'rtl',
    classification: input.classification ?? 'داخلی',
    document_no: documentNo,
    document_no_fa: toFaDigits(documentNo),
    subject: cleanText(meeting.title),
    meeting_id: meeting.id,
    workspace_id: meeting.workspace_id,
    status: meeting.status,
    generated_at: (input.generatedAt ?? new Date()).toISOString(),
    calendar_available: calendar,
    dates: {
      jalali,
      jalali_long: jalaliLong,
      jalali_iso: jalaliIso ?? gregorian,
      gregorian,
      weekday: tryFormat('fa-IR', { weekday: 'long' }, start, tz) ?? MISSING,
      start_time: tryFormat('fa-IR', { timeStyle: 'short' }, start, tz) ?? MISSING,
      end_time: tryFormat('fa-IR', { timeStyle: 'short' }, end, tz) ?? MISSING,
      duration: formatPersianDuration(durationMs),
      timezone: tz,
      timezone_local: timeZoneLabel(start, tz),
    },
    location: cleanText(input.location ?? meeting.folder ?? null),
    chair: cleanText(input.chair ?? null),
    secretary: cleanText(input.secretary ?? null),
    roster: { present, absent, unconfirmed },
    audio: {
      device: cleanText(audio.device ?? null),
      format:
        audio.sample_rate || audio.channels
          ? `${toFaDigits(audio.sample_rate ?? 0)} هرتز · ${toFaDigits(audio.channels ?? 1)} کانال · قطعهٔ ${toFaDigits(audio.chunk_seconds ?? 0)} ثانیه`
          : MISSING,
      input_level: cleanText(
        audio.input_level ?? (typeof audio.gain_db === 'number' ? `${toFaDigits(audio.gain_db)} dB` : null),
      ),
      coverage: coverageRatio === null ? MISSING : `${toFaDigits(Math.round(coverageRatio * 100))}٪`,
      coverage_ratio: coverageRatio,
      gaps,
      silent:
        audio.silent_ms === undefined || audio.silent_ms === null
          ? MISSING
          : formatPersianDuration(audio.silent_ms),
      clipped: audio.clipped_packets == null ? MISSING : toFaDigits(audio.clipped_packets),
      model: cleanText(audio.model ?? null),
    },
    agenda: (input.agenda ?? []).map((item, index) => ({
      no: toFaDigits(index + 1),
      title: cleanText(item.title),
      at: typeof item.at_ms === 'number' ? formatTimecodeMs(item.at_ms) : '',
      decided: item.decided ? cleanText(item.decided) : '',
    })),
    summary: summaryGiven === MISSING ? (keyPoints.length ? keyPoints.map((k) => k.text).join(' ') : MISSING) : summaryGiven,
    summary_source: summaryGiven === MISSING ? 'extractive' : 'model',
    key_points: keyPoints,
    decisions: (input.decisions ?? []).map((item, index) => ({
      no: toFaDigits(index + 1),
      text: cleanText(item.text),
      at: typeof item.at_ms === 'number' ? formatTimecodeMs(item.at_ms) : '',
      vote: item.vote ? cleanText(item.vote) : '',
      evidence: item.evidence?.length ? formatTimecodeMs(item.evidence[0].start_ms) : '',
    })),
    actions: actionItems.map((item, index) => {
      const dueDate = item.due_at ? new Date(item.due_at) : null;
      const dueJalali = dueDate && calendar ? formatJalaliDate(dueDate, tz) : null;
      const evidenceMs = item.evidence[0]?.start_ms;
      return {
        no: toFaDigits(index + 1),
        title: cleanText(item.description),
        owner: cleanText(item.owner ?? null),
        due: cleanText(dueJalali ?? item.due_at ?? null),
        due_raw: cleanText(item.due_date_raw ?? null),
        status: ACTION_STATUS_FA[item.status] ?? item.status,
        verification: item.verification === 'verified' ? 'راستی‌آزمایی‌شده' : 'نیازمند بازبینی',
        evidence: evidenceMs === undefined ? '' : formatTimecodeMs(evidenceMs),
      };
    }),
    risks: (input.risks ?? []).map((text) => cleanText(text)),
    next: { when: nextLabel, topic: cleanText(input.nextMeetingTopic ?? null) },
    approval: (() => {
      const chairSigned = Boolean(input.approval?.chair_name && input.approval.chair_name.trim());
      const secretarySigned = Boolean(input.approval?.secretary_name && input.approval.secretary_name.trim());
      return {
        chair_name: cleanText(input.approval?.chair_name ?? input.chair ?? null),
        secretary_name: cleanText(input.approval?.secretary_name ?? input.secretary ?? null),
        approved_at: input.approval?.approved_at
          ? cleanText(
              (calendar ? formatJalaliDate(new Date(input.approval.approved_at), tz) : null) ??
              input.approval.approved_at,
            )
          : MISSING,
        chair_signed: chairSigned,
        secretary_signed: secretarySigned,
        pending_signatures: [
          ...(chairSigned ? [] : [SIGN_ROLE_CHAIR]),
          ...(secretarySigned ? [] : [SIGN_ROLE_SECRETARY]),
        ],
      };
    })(),
    appendix: {
      files: [...(input.attachments ?? [])],
      speakers: speakerShares,
      transcript_rows: segments.slice(0, 12).map((seg) => ({
        at: formatTimecodeMs(seg.start_ms),
        speaker: seg.speaker_id ? labels.get(seg.speaker_id) ?? 'بی‌نام' : MISSING,
        text: seg.text.length > 200 ? `${seg.text.slice(0, 197)}…` : seg.text,
      })),
      stats: {
        segments: segments.length,
        words: countWords(segments),
        speakers: speakerShares.length,
        low_confidence: lowConfidence,
        flagged,
      },
    },
    qa,
    footnotes: [
      `این سند خودکار با قالب صورت‌جلسهٔ نسخهٔ ${MINUTES_TEMPLATE_VERSION} تولید شده و پیش از انتشار باید بازبینی انسانی شود.`,
      'هر تصمیم/اقدام به برچسب زمانی قطعهٔ گفتار ارجاع می‌دهد؛ نبود برچسب یعنی منبع در دادهٔ ضبط یافت نشد.',
    ],
  };
}
