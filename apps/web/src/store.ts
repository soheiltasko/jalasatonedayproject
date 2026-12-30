import type {
  ActionItem,
  CoverageSpan,
  Meeting,
  ProcessingMode,
  Segment,
  Speaker,
} from '@meeting-intel/contracts';

export interface MeetingRecord {
  meeting: Meeting;
  speakers: Speaker[];
  segments: Segment[];
  actionItems: ActionItem[];
  coverageSpans: CoverageSpan[];
  hasAudioBlob: boolean;
  audioMime?: string;
  /** How the audio was captured, so the minute can state it as fact. */
  audio?: RecordAudioConfig;
  /** Human minute fields; exporters never invent these. */
  minutes?: MinutesDraft;
}

/** Precise capture configuration — stored per settings and copied onto each meeting record. */
export interface AudioSetupSettings {
  deviceId: string;
  gainDb: number;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  autoGainControl: boolean;
  limiter: boolean;
  chunkSeconds: number;
  silenceDb: number;
}

export const DEFAULT_AUDIO_SETUP: AudioSetupSettings = {
  deviceId: '',
  gainDb: 0,
  noiseSuppression: true,
  echoCancellation: true,
  autoGainControl: false,
  limiter: true,
  chunkSeconds: 8,
  silenceDb: -45,
};

/** Human-supplied minute fields (the rest of the minute is derived from stored data). */
export interface MinutesDraft {
  chair?: string;
  secretary?: string;
  location?: string;
  classification?: 'عمومی' | 'داخلی' | 'محرمانه';
  summary?: string;
  decisions?: string[];
  risks?: string[];
  agenda?: string[];
  /**
   * Section ۲ of the minutes template. The browser has no directory of people, so the secretary
   * types the names: `present` are the confirmed attendees and `absent` those who were expected.
   * Nothing here is inferred from audio — an unmapped speaker label is not a person.
   */
  present?: string[];
  absent?: string[];
  /**
   * Section ۱۱ (تأیید و امضا). Written only by an explicit approval action in the panel, and
   * cleared only by an explicit withdrawal — the same rule the API enforces, where the draft body
   * cannot carry these fields at all.
   */
  approval?: { chair?: string; secretary?: string; at?: string };
  nextTopic?: string;
  nextAt?: string;
}

export interface RecordAudioConfig {
  source: 'mic' | 'tab' | 'import';
  device_label?: string;
  sample_rate?: number | null;
  channels?: number | null;
  chunk_seconds?: number | null;
  gain_db?: number | null;
  limiter?: boolean;
  noise_suppression?: boolean;
  echo_cancellation?: boolean;
  auto_gain?: boolean;
  silence_db?: number | null;
}

export interface AppSettings {
  theme: 'light' | 'dark';
  defaultMode: ProcessingMode;
  timezone: string;
  audio: AudioSetupSettings;
}

const STORAGE_KEY = 'meeting-intel:records:v1';
const SETTINGS_KEY = 'meeting-intel:settings:v1';
const DB_NAME = 'meeting-intel-audio';
const STORE_NAME = 'blobs';

function uid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export { uid };

export function createSampleRecord(): MeetingRecord {
  const mId = 'sample-meeting-001';
  const sp1: Speaker = { id: 'spk-1', meeting_id: mId, label: 'گوینده ۱ (مدیر پروژه)', participant_id: null };
  const sp2: Speaker = { id: 'spk-2', meeting_id: mId, label: 'گوینده ۲ (تیم فنی)', participant_id: null };
  const seg1: Segment = {
    id: 'seg-1',
    revision_id: 'rev-1',
    track_id: 'trk-1',
    speaker_id: sp1.id,
    start_ms: 0,
    end_ms: 14000,
    text: 'سلام به همه. در این جلسه وضعیت نسخه اول دستیار جلسات و اولویت‌های فاز بعدی را بررسی می‌کنیم.',
    language: 'fa',
    confidence: 0.94,
    flags: [],
  };
  const seg2: Segment = {
    id: 'seg-2',
    revision_id: 'rev-1',
    track_id: 'trk-1',
    speaker_id: sp2.id,
    start_ms: 14000,
    end_ms: 32000,
    text: 'قراردادهای مشترک داده و موتور نرمال‌سازی فارسی آماده است و گزارش مالی تا سه‌شنبه ارسال می‌شود.',
    language: 'fa',
    confidence: 0.91,
    flags: [],
  };
  const seg3: Segment = {
    id: 'seg-3',
    revision_id: 'rev-1',
    track_id: 'trk-1',
    speaker_id: sp1.id,
    start_ms: 32000,
    end_ms: 48000,
    text: 'بسیار عالی. لطفاً تست ضبط روی مرورگر Chrome و Edge هم تا پایان هفته انجام شود.',
    language: 'fa',
    confidence: 0.89,
    flags: [],
  };

  return {
    meeting: {
      id: mId,
      workspace_id: 'ws-local',
      title: '[نمونه] جلسه برنامه‌ریزی نسخه اول',
      started_at: new Date().toISOString(),
      timezone: 'Asia/Tehran',
      status: 'reviewing',
      mode: 'local',
      revision: 1,
      consent_state: 'granted',
      language: 'fa',
      duration_ms: 48000,
      tags: ['محصول', 'نمونه'],
      starred: true,
      notes: 'این رکورد صرفاً برای نمایش اولیه محیط برنامه است.',
    },
    speakers: [sp1, sp2],
    segments: [seg1, seg2, seg3],
    actionItems: [
      {
        id: 'act-1',
        meeting_id: mId,
        artifact_id: null,
        description: 'ارسال گزارش مالی پروژه',
        owner_id: null,
        owner: null,
        due_at: null,
        due_date_raw: 'سه‌شنبه',
        status: 'proposed',
        evidence: [
          {
            segment_id: seg2.id,
            start_ms: seg2.start_ms,
            end_ms: seg2.end_ms,
            quote: 'گزارش مالی تا سه‌شنبه ارسال می‌شود',
          },
        ],
        verification: 'verified',
        inferred: false,
      },
      {
        id: 'act-2',
        meeting_id: mId,
        artifact_id: null,
        description: 'انجام تست ضبط واقعی روی Chrome و Edge',
        owner_id: null,
        owner: 'تیم فنی',
        due_at: null,
        due_date_raw: 'پایان هفته',
        status: 'in_progress',
        evidence: [
          {
            segment_id: seg3.id,
            start_ms: seg3.start_ms,
            end_ms: seg3.end_ms,
            quote: 'تست ضبط روی مرورگر Chrome و Edge هم تا پایان هفته انجام شود',
          },
        ],
        verification: 'verified',
        inferred: false,
      },
    ],
    coverageSpans: [
      { id: 'cov-1', track_id: 'trk-1', start_ms: 0, end_ms: 44000, status: 'speech', reason: null },
      { id: 'cov-2', track_id: 'trk-1', start_ms: 44000, end_ms: 48000, status: 'silence_verified', reason: null },
    ],
    hasAudioBlob: false,
  };
}

export function loadRecords(): MeetingRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [createSampleRecord()];
    const parsed = JSON.parse(raw) as MeetingRecord[];
    return Array.isArray(parsed) ? parsed : [createSampleRecord()];
  } catch {
    return [createSampleRecord()];
  }
}

export function saveRecords(records: MeetingRecord[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
}

export function loadSettings(): AppSettings {
  const fallback: AppSettings = {
    theme: 'light',
    defaultMode: 'local',
    timezone: 'Asia/Tehran',
    audio: { ...DEFAULT_AUDIO_SETUP },
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      // Merge, so a payload stored before the audio section existed still gets defaults.
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return {
        ...fallback,
        ...parsed,
        audio: { ...DEFAULT_AUDIO_SETUP, ...(parsed.audio ?? {}) },
      };
    }
  } catch {
    // ignore
  }
  return fallback;
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function openAudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAudioBlob(meetingId: string, blob: Blob): Promise<void> {
  const db = await openAudioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(blob, meetingId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAudioBlob(meetingId: string): Promise<Blob | null> {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(meetingId);
    req.onsuccess = () => resolve((req.result as Blob) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAudioBlob(meetingId: string): Promise<void> {
  const db = await openAudioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(meetingId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
