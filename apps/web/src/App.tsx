import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Home,
  Mic,
  FolderOpen,
  CheckSquare,
  MessageSquare,
  Cpu,
  Settings,
  Sun,
  Moon,
  Plus,
  Search,
  Pause,
  Play,
  Square,
  Upload,
  Download,
  Trash2,
  Star,
  AlertTriangle,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react';
import type { ProcessingMode, Segment } from '@meeting-intel/contracts';
import { computeCoverageSummary } from '@meeting-intel/contracts';
import { formatTimecode, normalizePersianText, runQaPass } from '@meeting-intel/transcript-engine';
import {
  exportActionItemsCsv,
  exportMeetingJson,
  exportSrt,
  exportTranscriptMarkdown,
  exportTranscriptTxt,
  exportVtt,
} from '@meeting-intel/export';
import { DEFAULT_MODEL_MANIFESTS, MockLlmAdapter } from '@meeting-intel/ai-adapters';
import { AudioSetup } from './AudioSetup.js';
import { jalaliLabel, persianDuration } from './dates.js';
import { usePwaStatus } from './pwa.js';
import { MinutesPanel } from './MinutesPanel.js';
import {
  type AppSettings,
  type MeetingRecord,
  type MinutesDraft,
  deleteAudioBlob,
  getAudioBlob,
  loadRecords,
  loadSettings,
  saveAudioBlob,
  saveRecords,
  saveSettings,
  uid,
} from './store';

type View =
  | 'dashboard'
  | 'recorder'
  | 'library'
  | 'detail'
  | 'tasks'
  | 'ask'
  | 'models'
  | 'settings';

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const mockLlm = new MockLlmAdapter();

/** Human-readable name for the capture card; the deviceId itself is a hex blob, useless in a minute. */
function devicesLabel(deviceId: string): string {
  return deviceId ? 'دستگاه انتخابی' : 'پیش‌فرض سیستم';
}

export function App() {
  const [records, setRecords] = useState<MeetingRecord[]>(() => loadRecords());
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [view, setView] = useState<View>('dashboard');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [detailTab, setDetailTab] = useState<'transcript' | 'minutes' | 'actions' | 'quality'>('transcript');
  const [highlightedSegId, setHighlightedSegId] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  // Recorder state
  const [recTitle, setRecTitle] = useState('');
  const [recMode, setRecMode] = useState<ProcessingMode>(settings.defaultMode);
  const [recSource, setRecSource] = useState<'mic' | 'tab'>('mic');
  const [consentChecked, setConsentChecked] = useState(false);
  const [recNotes, setRecNotes] = useState('');
  const [recState, setRecState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [recError, setRecError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const capturedAudioRef = useRef<MeetingRecord['audio'] | null>(null);

  // Ask AI state
  const [askQuestion, setAskQuestion] = useState('');
  const [askMeetingId, setAskMeetingId] = useState<string>('all');
  const [askResult, setAskResult] = useState<{
    answer: string;
    citations: Array<{ segment_id: string; start_ms: number; end_ms: number; quote: string }>;
    has_evidence: boolean;
  } | null>(null);

  // New manual segment state inside detail view
  const [newSegText, setNewSegText] = useState('');

  const pwa = usePwaStatus();

  const updateMinutesDraft = (meetingId: string, draft: MinutesDraft) => {
    setRecords((prev) => prev.map((r) => (r.meeting.id === meetingId ? { ...r, minutes: draft } : r)));
  };

  useEffect(() => {
    saveRecords(records);
  }, [records]);

  useEffect(() => {
    saveSettings(settings);
    document.documentElement.setAttribute('data-theme', settings.theme);
  }, [settings]);

  const selectedRecord = useMemo(
    () => records.find((r) => r.meeting.id === selectedId) ?? null,
    [records, selectedId]
  );

  useEffect(() => {
    let active = true;
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
    }
    if (selectedRecord?.hasAudioBlob) {
      getAudioBlob(selectedRecord.meeting.id)
        .then((blob) => {
          if (active && blob) {
            setAudioUrl(URL.createObjectURL(blob));
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [selectedRecord?.meeting.id, selectedRecord?.hasAudioBlob]);

  const openMeeting = (id: string) => {
    setSelectedId(id);
    setHighlightedSegId(null);
    setDetailTab('transcript');
    setView('detail');
  };

  const allActionItems = useMemo(
    () =>
      records.flatMap((r) =>
        r.actionItems.map((item) => ({ item, meetingTitle: r.meeting.title, meetingId: r.meeting.id }))
      ),
    [records]
  );

  const openTaskCount = allActionItems.filter((x) => x.item.status !== 'done' && x.item.status !== 'cancelled').length;

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.meeting.title.toLowerCase().includes(q) ||
        r.segments.some((s) => s.text.toLowerCase().includes(q)) ||
        (r.meeting.tags ?? []).some((t) => t.toLowerCase().includes(q))
    );
  }, [records, searchQuery]);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const startRecording = async () => {
    setRecError(null);
    if (!consentChecked) {
      setRecError('لطفاً پیش از شروع ضبط، رضایت شرکت‌کنندگان را تأیید کنید.');
      return;
    }
    if (!navigator.mediaDevices) {
      setRecError('مرورگر شما از API ضبط رسانه پشتیبانی نمی‌کند (نیازمند HTTPS یا localhost).');
      return;
    }

    try {
      let stream: MediaStream;
      if (recSource === 'tab') {
        stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
        if (stream.getAudioTracks().length === 0) {
          stream.getTracks().forEach((t) => t.stop());
          setRecError('تب یا صفحه انتخاب‌شده دارای مسیر صوتی (audio track) نبود. گزینه «Share tab audio» را فعال کنید یا فایل صوتی وارد کنید.');
          return;
        }
      } else {
        const audioCfg = settings.audio;
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: audioCfg.deviceId ? { exact: audioCfg.deviceId } : undefined,
            echoCancellation: audioCfg.echoCancellation,
            noiseSuppression: audioCfg.noiseSuppression,
            autoGainControl: audioCfg.autoGainControl,
          },
        });
      }

      mediaStreamRef.current = stream;
      // What the browser actually gave us, recorded as fact for the minutes document.
      const trackSettings = (stream.getAudioTracks()[0]?.getSettings?.() ?? {}) as MediaTrackSettings & {
        sampleRate?: number;
        channelCount?: number;
      };
      capturedAudioRef.current = {
        source: recSource === 'tab' ? 'tab' : 'mic',
        device_label: devicesLabel(settings.audio.deviceId),
        sample_rate: typeof trackSettings.sampleRate === 'number' ? trackSettings.sampleRate : null,
        channels: typeof trackSettings.channelCount === 'number' ? trackSettings.channelCount : 1,
        chunk_seconds: settings.audio.chunkSeconds,
        gain_db: settings.audio.gainDb,
        limiter: settings.audio.limiter,
        noise_suppression: settings.audio.noiseSuppression,
        echo_cancellation: settings.audio.echoCancellation,
        auto_gain: settings.audio.autoGainControl,
        silence_db: settings.audio.silenceDb,
      };
      chunksRef.current = [];
      const mr = new MediaRecorder(stream);
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      mr.start(1000);
      setRecState('recording');
      setElapsedMs(0);
      stopTimer();
      timerRef.current = window.setInterval(() => {
        setElapsedMs((prev) => prev + 1000);
      }, 1000);
    } catch (err) {
      setRecError(err instanceof Error ? err.message : 'دسترسی به دستگاه صوتی رد شد.');
    }
  };

  const togglePauseRecording = () => {
    const mr = mediaRecorderRef.current;
    if (!mr) return;
    if (recState === 'recording') {
      mr.pause();
      stopTimer();
      setRecState('paused');
    } else if (recState === 'paused') {
      mr.resume();
      setRecState('recording');
      timerRef.current = window.setInterval(() => {
        setElapsedMs((prev) => prev + 1000);
      }, 1000);
    }
  };

  const finishRecording = async () => {
    const mr = mediaRecorderRef.current;
    const stream = mediaStreamRef.current;
    stopTimer();
    const duration = elapsedMs;

    const blob = await new Promise<Blob | null>((resolve) => {
      if (!mr) {
        resolve(null);
        return;
      }
      mr.onstop = () => {
        resolve(new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' }));
      };
      if (mr.state !== 'inactive') mr.stop();
      else resolve(new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' }));
    });

    stream?.getTracks().forEach((t) => t.stop());
    mediaRecorderRef.current = null;
    mediaStreamRef.current = null;
    setRecState('idle');

    const id = uid();
    if (blob && blob.size > 0) {
      await saveAudioBlob(id, blob).catch(() => {});
    }

    const newRec: MeetingRecord = {
      audio: capturedAudioRef.current ?? undefined,
      meeting: {
        id,
        workspace_id: 'ws-local',
        title: recTitle.trim() || `جلسه ضبط‌شده ${new Date().toLocaleDateString('fa-IR')}`,
        started_at: new Date().toISOString(),
        timezone: settings.timezone,
        status: 'recorded',
        mode: recMode,
        revision: 1,
        consent_state: 'granted',
        language: 'fa',
        duration_ms: duration,
        notes: recNotes,
      },
      speakers: [{ id: uid(), meeting_id: id, label: 'گوینده ۱', participant_id: null }],
      segments: recNotes.trim()
        ? [
            {
              id: uid(),
              revision_id: 'rev-manual',
              track_id: 'trk-1',
              speaker_id: null,
              start_ms: 0,
              end_ms: duration,
              text: normalizePersianText(recNotes),
              language: 'fa',
              confidence: null,
              flags: ['manual_note'],
            },
          ]
        : [],
      actionItems: [],
      coverageSpans: [
        {
          id: uid(),
          track_id: 'trk-1',
          start_ms: 0,
          end_ms: duration,
          status: 'pending',
          reason: 'awaiting_stt',
        },
      ],
      hasAudioBlob: Boolean(blob && blob.size > 0),
      audioMime: blob?.type,
    };

    setRecords((prev) => [newRec, ...prev]);
    setRecTitle('');
    setRecNotes('');
    setElapsedMs(0);
    openMeeting(id);
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const id = uid();
    await saveAudioBlob(id, file).catch(() => {});

    const durationMs = await new Promise<number>((resolve) => {
      const audio = document.createElement('audio');
      audio.preload = 'metadata';
      const url = URL.createObjectURL(file);
      audio.src = url;
      audio.onloadedmetadata = () => {
        const d = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0;
        URL.revokeObjectURL(url);
        resolve(d);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(0);
      };
    });

    const newRec: MeetingRecord = {
      meeting: {
        id,
        workspace_id: 'ws-local',
        title: recTitle.trim() || file.name.replace(/\.[^.]+$/, ''),
        started_at: new Date().toISOString(),
        timezone: settings.timezone,
        status: 'recorded',
        mode: recMode,
        revision: 1,
        consent_state: 'granted',
        language: 'fa',
        duration_ms: durationMs,
        tags: ['import'],
      },
      speakers: [{ id: uid(), meeting_id: id, label: 'گوینده ۱', participant_id: null }],
      segments: [],
      actionItems: [],
      coverageSpans: durationMs > 0
        ? [{ id: uid(), track_id: 'trk-1', start_ms: 0, end_ms: durationMs, status: 'pending', reason: 'imported' }]
        : [],
      hasAudioBlob: true,
      audioMime: file.type,
    };

    setRecords((prev) => [newRec, ...prev]);
    setRecTitle('');
    openMeeting(id);
  };

  const handleDeleteMeeting = async (id: string) => {
    await deleteAudioBlob(id).catch(() => {});
    setRecords((prev) => prev.filter((r) => r.meeting.id !== id));
    if (selectedId === id) {
      setSelectedId(null);
      setView('library');
    }
  };

  const handleToggleStar = (id: string) => {
    setRecords((prev) =>
      prev.map((r) =>
        r.meeting.id === id ? { ...r, meeting: { ...r.meeting, starred: !r.meeting.starred } } : r
      )
    );
  };

  const handleAddSegment = () => {
    if (!selectedRecord || !newSegText.trim()) return;
    const lastEnd = selectedRecord.segments.reduce((m, s) => Math.max(m, s.end_ms), 0);
    const seg: Segment = {
      id: uid(),
      revision_id: 'rev-human',
      track_id: 'trk-1',
      speaker_id: selectedRecord.speakers[0]?.id ?? null,
      start_ms: lastEnd,
      end_ms: lastEnd + 10000,
      text: normalizePersianText(newSegText),
      language: 'fa',
      confidence: null,
      flags: ['human_added'],
    };
    setRecords((prev) =>
      prev.map((r) =>
        r.meeting.id === selectedRecord.meeting.id
          ? { ...r, segments: [...r.segments, seg] }
          : r
      )
    );
    setNewSegText('');
  };

  const handleToggleActionStatus = (meetingId: string, actionId: string) => {
    setRecords((prev) =>
      prev.map((r) =>
        r.meeting.id === meetingId
          ? {
              ...r,
              actionItems: r.actionItems.map((a) =>
                a.id === actionId
                  ? { ...a, status: a.status === 'done' ? 'proposed' : 'done' }
                  : a
              ),
            }
          : r
      )
    );
  };

  const handleAsk = async () => {
    if (!askQuestion.trim()) return;
    const targetSegments =
      askMeetingId === 'all'
        ? records.flatMap((r) => r.segments)
        : records.find((r) => r.meeting.id === askMeetingId)?.segments ?? [];
    const res = await mockLlm.answerQuestion(askQuestion, targetSegments);
    setAskResult(res);
  };

  const navItems: Array<{ id: View; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'خانه', icon: <Home size={18} /> },
    { id: 'recorder', label: 'جلسه جدید', icon: <Mic size={18} /> },
    { id: 'library', label: 'جلسات', icon: <FolderOpen size={18} /> },
    { id: 'tasks', label: 'وظایف', icon: <CheckSquare size={18} /> },
    { id: 'ask', label: 'پرسش از AI', icon: <MessageSquare size={18} /> },
    { id: 'models', label: 'مدل‌ها', icon: <Cpu size={18} /> },
    { id: 'settings', label: 'تنظیمات', icon: <Settings size={18} /> },
  ];

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">پرش به محتوای اصلی</a>
      <aside className="sidebar" aria-label="ناوبری اصلی">
        <div className="brand">
          <img className="brand-mark" src="./icons/icon-192.png" alt="" />
          <span>دستیار جلسات</span>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-btn ${view === item.id || (view === 'detail' && item.id === 'library') ? 'active' : ''}`}
            aria-current={view === item.id || (view === 'detail' && item.id === 'library') ? 'page' : undefined}
            onClick={() => setView(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="badge badge-success">
              <ShieldCheck size={14} /> Local-first
            </span>
            <span className="badge" lang="en">{settings.defaultMode}</span>
            {!pwa.online && (
              <span className="badge badge-warning" role="status">
                <AlertTriangle size={14} /> آفلاین — داده‌ها روی این دستگاه می‌ماند
              </span>
            )}
            {pwa.updateReady && (
              <button
                className="badge badge-warning"
                role="status"
                onClick={() => window.location.reload()}
                title="نسخهٔ تازه‌ای بارگذاری شده است"
              >
                <Download size={14} /> به‌روزرسانی آماده است
              </button>
            )}
            {pwa.installable && !pwa.installed && (
              <button
                className="badge"
                onClick={() => {
                  void pwa.promptInstall();
                }}
                title="نصب به‌عنوان برنامه"
              >
                <Plus size={14} /> نصب برنامه
              </button>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="btn btn-sm"
              aria-label="تغییر تم"
              onClick={() => setSettings((s) => ({ ...s, theme: s.theme === 'light' ? 'dark' : 'light' }))}
            >
              {settings.theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => setView('recorder')}>
              <Plus size={16} /> جلسه جدید
            </button>
          </div>
        </header>

        <main className="content" id="main" tabIndex={-1}>
          {view === 'dashboard' && (
            <>
              <div className="card welcome-card">
                <div className="welcome-copy">
                  <h1 style={{ marginTop: 0, fontSize: 24 }}>داشبورد</h1>
                  <p className="welcome-text">
                    صدای جلسه را با تنظیم دقیق سطح ورودی ضبط کنید و صورت‌جلسهٔ استاندارد فارسی
                    بگیرید: تاریخ شمسی، ساعت و مدت، حاضرین و غایبین، موضوع، خلاصه، تصمیم‌ها،
                    اقدامات با مسئول و مهلت، و گزارش پوشش ضبط.
                  </p>
                  <div className="welcome-audio">
                    <div>
                      <div className="field-label">راهنمای صوتی (فارسی)</div>
                      <audio controls preload="none" src="./audio/guide-fa.mp3" />
                    </div>
                    <div>
                      <div className="field-label">نمونهٔ خوانش صورت‌جلسه</div>
                      <audio controls preload="none" src="./audio/minutes-sample-fa.mp3" />
                    </div>
                  </div>
                </div>
                <img
                  className="welcome-hero"
                  src="./welcome-hero.png"
                  alt="نمودار جلسات: میز گرد با حلقه‌های گوینده و کارت‌های خلاصه، تصمیم و اقدام"
                />
              </div>
              <div className="grid-stats">
                <div className="card">
                  <div className="stat-label">کل جلسات</div>
                  <div className="stat-value">{records.length}</div>
                </div>
                <div className="card">
                  <div className="stat-label">وظایف باز</div>
                  <div className="stat-value">{openTaskCount}</div>
                </div>
                <div className="card">
                  <div className="stat-label">حالت پیش‌فرض</div>
                  <div className="stat-value" style={{ fontSize: 20 }}>{settings.defaultMode}</div>
                </div>
              </div>

              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <h2 style={{ margin: 0, fontSize: 18 }}>جلسات اخیر</h2>
                  <button className="btn btn-sm" onClick={() => setView('library')}>مشاهده همه</button>
                </div>
                {records.length === 0 ? (
                  <p style={{ color: 'var(--muted)' }}>هنوز جلسه‌ای ثبت نشده است. با دکمه «جلسه جدید» شروع کنید.</p>
                ) : (
                  <div style={{ display: 'grid', gap: 10 }}>
                    {records.slice(0, 5).map((r) => (
                      <div
                        key={r.meeting.id}
                        className="segment-row"
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', marginBottom: 0 }}
                        onClick={() => openMeeting(r.meeting.id)}
                      >
                        <div>
                          <div style={{ fontWeight: 600 }}>{r.meeting.title}</div>
                          <div style={{ color: 'var(--muted)', fontSize: 13 }}>
                            <span className="ltr">{formatTimecode(r.meeting.duration_ms ?? 0)}</span> • {r.segments.length} بخش رونویسی
                          </div>
                        </div>
                        <span className="badge">{r.meeting.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {view === 'recorder' && (
            <div className="card" style={{ maxWidth: 680, margin: '0 auto' }}>
              <h1 style={{ marginTop: 0, fontSize: 22 }}>شروع جلسه جدید / وارد کردن فایل</h1>
              <div style={{ display: 'grid', gap: 14 }}>
                <div>
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>عنوان جلسه</label>
                  <input className="input" value={recTitle} onChange={(e) => setRecTitle(e.target.value)} placeholder="مثلاً: جلسه بررسی هفتگی محصول" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>منبع ضبط</label>
                    <select className="select" value={recSource} onChange={(e) => setRecSource(e.target.value as 'mic' | 'tab')} disabled={recState !== 'idle'}>
                      <option value="mic">میکروفون (جلسه حضوری)</option>
                      <option value="tab">صدای تب/صفحه (آنلاین مجاز)</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>حالت پردازش</label>
                    <select className="select" value={recMode} onChange={(e) => setRecMode(e.target.value as ProcessingMode)} disabled={recState !== 'idle'}>
                      <option value="local">Local-only (بدون ارسال به ابر)</option>
                      <option value="hybrid">Hybrid (ترکیبی با تأیید)</option>
                      <option value="cloud">Cloud (نیازمند رضایت صریح)</option>
                    </select>
                  </div>
                </div>

                <AudioSetup
                  settings={settings.audio}
                  onChange={(audio) => setSettings((s) => ({ ...s, audio }))}
                  disabled={recState !== 'idle'}
                />

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 14 }}>
                  <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} disabled={recState !== 'idle'} />
                  تأیید می‌کنم که ضبط جلسه با اطلاع و رضایت شرکت‌کنندگان انجام می‌شود.
                </label>

                {recError && (
                  <div className="badge badge-danger" role="alert" aria-live="assertive" style={{ padding: '10px 14px', borderRadius: 8, justifyContent: 'flex-start' }}>
                    <AlertTriangle size={16} /> {recError}
                  </div>
                )}

                <div className="rec-timer ltr">
                  {recState === 'recording' && <span className="rec-dot" style={{ marginInlineEnd: 10 }} />}
                  {formatTimecode(elapsedMs)}
                </div>

                <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                  {recState === 'idle' ? (
                    <>
                      <button className="btn btn-danger" onClick={startRecording}>
                        <Mic size={18} /> شروع ضبط
                      </button>
                      <label className="btn" style={{ cursor: 'pointer' }}>
                        <Upload size={18} /> وارد کردن فایل صوتی/ویدیویی
                        <input type="file" accept="audio/*,video/*" hidden onChange={handleFileImport} />
                      </label>
                    </>
                  ) : (
                    <>
                      <button className="btn" onClick={togglePauseRecording} title={recState === 'recording' ? 'مکث ضبط' : 'ادامهٔ ضبط'}>
                        {recState === 'recording' ? <><Pause size={18} /> مکث</> : <><Play size={18} /> ادامه</>}
                      </button>
                      <button className="btn btn-primary" onClick={finishRecording}>
                        <Square size={18} /> پایان و ذخیره
                      </button>
                    </>
                  )}
                </div>

                <div>
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>یادداشت زنده</label>
                  <textarea className="textarea" value={recNotes} onChange={(e) => setRecNotes(e.target.value)} placeholder="نکات مهم یا دستور جلسه را اینجا یادداشت کنید..." />
                </div>
              </div>
            </div>
          )}

          {view === 'library' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' }}>
                <h1 style={{ margin: 0, fontSize: 24 }}>کتابخانه جلسات</h1>
                <div style={{ position: 'relative', minWidth: 240 }}>
                  <Search size={16} style={{ position: 'absolute', insetInlineStart: 12, top: 14, color: 'var(--muted)' }} />
                  <input
                    className="input"
                    style={{ paddingInlineStart: 36 }}
                    placeholder="جستجو در عنوان و متن..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
              </div>
              {records.length === 0 && (
                <div className="card empty-state">
                  <img className="welcome-hero" src="./welcome-hero.png" alt="" />
                  <h2>هنوز جلسه‌ای ثبت نشده است</h2>
                  <p className="welcome-text">
                    اولین جلسه را ضبط کنید: دستگاه ورودی را انتخاب، سطح صدا را بسنجید و پس از
                    تأیید رضایت، ضبط را شروع کنید. صورت‌جلسهٔ استاندارد با تاریخ شمسی، حاضرین،
                    تصمیم‌ها و اقدامات به‌صورت خودکار ساخته می‌شود.
                  </p>
                  <button className="btn btn-primary" onClick={() => setView('recorder')}>
                    <Mic size={16} /> شروع اولین جلسه
                  </button>
                </div>
              )}

              {records.length > 0 && filteredRecords.length === 0 && (
                <div className="card empty-state">
                  <h2>نتیجه‌ای پیدا نشد</h2>
                  <p className="welcome-text">برای «{searchQuery}» در عنوان یا متن جلسات چیزی یافت نشد.</p>
                  <button className="btn" onClick={() => setSearchQuery('')}>پاک کردن جستجو</button>
                </div>
              )}

              {filteredRecords.length > 0 && (
              <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>عنوان</th>
                      <th>تاریخ</th>
                      <th>مدت</th>
                      <th>حالت</th>
                      <th>وضعیت</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRecords.map((r) => (
                      <tr key={r.meeting.id}>
                        <td>
                          <button
                            style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600, fontSize: 14 }}
                            onClick={() => openMeeting(r.meeting.id)}
                          >
                            {r.meeting.title}
                          </button>
                          <div className="row-sub">{r.meeting.folder ?? r.meeting.timezone}</div>
                        </td>
                        <td>
                          <div>{jalaliLabel(r.meeting.started_at, r.meeting.timezone).short}</div>
                          <div className="row-sub">
                            {jalaliLabel(r.meeting.started_at, r.meeting.timezone).weekday} ·{' '}
                            <span className="ltr">{jalaliLabel(r.meeting.started_at, r.meeting.timezone).time}</span>
                          </div>
                        </td>
                        <td>
                          {persianDuration(r.meeting.duration_ms ?? 0)}
                          <div className="row-sub ltr">{formatTimecode(r.meeting.duration_ms ?? 0)}</div>
                        </td>
                        <td><span className="badge">{r.meeting.mode}</span></td>
                        <td><span className="badge">{r.meeting.status}</span></td>
                        <td style={{ display: 'flex', gap: 6 }}>
                          <button className="btn btn-sm" onClick={() => handleToggleStar(r.meeting.id)} aria-label="نشان‌دار کردن">
                            <Star size={14} fill={r.meeting.starred ? 'currentColor' : 'none'} />
                          </button>
                          <button className="btn btn-sm" onClick={() => handleDeleteMeeting(r.meeting.id)} aria-label="حذف">
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              )}
            </>
          )}

          {view === 'detail' && selectedRecord && (() => {
            const cov = computeCoverageSummary(selectedRecord.coverageSpans, selectedRecord.meeting.duration_ms ?? 0);
            const qa = runQaPass(selectedRecord.segments, selectedRecord.meeting.duration_ms ?? 0);
            return (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
                  <button className="btn btn-sm" onClick={() => setView('library')}>
                    <ArrowRight size={16} /> بازگشت
                  </button>
                  <h1 style={{ margin: 0, fontSize: 20, flex: 1 }}>{selectedRecord.meeting.title}</h1>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}.txt`, exportTranscriptTxt(selectedRecord.meeting, selectedRecord.segments, selectedRecord.speakers), 'text/plain;charset=utf-8')}>
                      <Download size={14} /> TXT
                    </button>
                    <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}.md`, exportTranscriptMarkdown(selectedRecord.meeting, selectedRecord.segments, selectedRecord.speakers, selectedRecord.actionItems), 'text/markdown;charset=utf-8')}>
                      MD
                    </button>
                    <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}.json`, exportMeetingJson(selectedRecord.meeting, selectedRecord.segments, selectedRecord.speakers, selectedRecord.actionItems), 'application/json')}>
                      JSON
                    </button>
                    <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}.srt`, exportSrt(selectedRecord.segments, selectedRecord.speakers), 'text/plain;charset=utf-8')}>
                      SRT
                    </button>
                    <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}.vtt`, exportVtt(selectedRecord.segments, selectedRecord.speakers), 'text/vtt;charset=utf-8')}>
                      VTT
                    </button>
                  </div>
                </div>

                {audioUrl && (
                  <div className="card" style={{ marginBottom: 16, padding: 14 }}>
                    <audio controls src={audioUrl} style={{ width: '100%' }} />
                  </div>
                )}

                <div className="tabs">
                  <button className={`tab-btn ${detailTab === 'transcript' ? 'active' : ''}`} onClick={() => setDetailTab('transcript')}>رونویسی کامل ({selectedRecord.segments.length})</button>
                  <button className={`tab-btn ${detailTab === 'minutes' ? 'active' : ''}`} onClick={() => setDetailTab('minutes')}>صورت‌جلسه</button>
                  <button className={`tab-btn ${detailTab === 'actions' ? 'active' : ''}`} onClick={() => setDetailTab('actions')}>وظایف ({selectedRecord.actionItems.length})</button>
                  <button className={`tab-btn ${detailTab === 'quality' ? 'active' : ''}`} onClick={() => setDetailTab('quality')}>کیفیت و پوشش</button>
                </div>

                {detailTab === 'transcript' && (
                  <div className="card">
                    {selectedRecord.segments.length === 0 ? (
                      <p style={{ color: 'var(--muted)' }}>هنوز بخشی رونویسی نشده است. می‌توانید متن را دستی اضافه کنید یا موتور STT را متصل کنید.</p>
                    ) : (
                      selectedRecord.segments.map((seg) => {
                        const sp = selectedRecord.speakers.find((s) => s.id === seg.speaker_id);
                        return (
                          <div key={seg.id} className={`segment-row ${highlightedSegId === seg.id ? 'highlighted' : ''}`}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 12, color: 'var(--muted)' }}>
                              <strong>{sp?.label ?? 'نامشخص'}</strong>
                              <span className="ltr">{formatTimecode(seg.start_ms)} – {formatTimecode(seg.end_ms)}</span>
                            </div>
                            <div>{seg.text}</div>
                          </div>
                        );
                      })
                    )}
                    <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                      <input className="input" value={newSegText} onChange={(e) => setNewSegText(e.target.value)} placeholder="افزودن دستی بخش جدید رونویسی..." />
                      <button className="btn btn-primary" onClick={handleAddSegment}>افزودن</button>
                    </div>
                  </div>
                )}

                {detailTab === 'minutes' && (
                  <MinutesPanel
                    record={selectedRecord}
                    draft={selectedRecord.minutes ?? {}}
                    onDraftChange={(draft) => updateMinutesDraft(selectedRecord.meeting.id, draft)}
                    timezone={settings.timezone}
                  />
                )}

                {detailTab === 'actions' && (
                  <div className="card">
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
                      <button className="btn btn-sm" onClick={() => downloadText(`${selectedRecord.meeting.id}-actions.csv`, exportActionItemsCsv(selectedRecord.actionItems), 'text/csv;charset=utf-8')}>
                        <Download size={14} /> خروجی CSV ایمن
                      </button>
                    </div>
                    {selectedRecord.actionItems.length === 0 ? (
                      <p style={{ color: 'var(--muted)' }}>وظیفه‌ای برای این جلسه ثبت نشده است.</p>
                    ) : (
                      selectedRecord.actionItems.map((item) => (
                        <div key={item.id} className="segment-row">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                              <input type="checkbox" checked={item.status === 'done'} onChange={() => handleToggleActionStatus(selectedRecord.meeting.id, item.id)} />
                              <span style={{ textDecoration: item.status === 'done' ? 'line-through' : 'none' }}>{item.description}</span>
                            </label>
                            <span className={`badge ${item.verification === 'verified' ? 'badge-success' : 'badge-warning'}`}>
                              {item.verification === 'verified' ? 'دارای شاهد' : 'نیازمند بررسی'}
                            </span>
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 6 }}>
                            مسئول: {item.owner ?? 'نامشخص'} • موعد: {item.due_date_raw ?? 'نامشخص'}
                          </div>
                          {item.evidence[0] && (
                            <button
                              className="btn btn-sm"
                              style={{ marginTop: 8 }}
                              onClick={() => {
                                setHighlightedSegId(item.evidence[0].segment_id);
                                setDetailTab('transcript');
                              }}
                            >
                              مشاهده شاهد: «{item.evidence[0].quote}»
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {detailTab === 'quality' && (
                  <div className="card">
                    <div className="grid-stats">
                      <div className="card">
                        <div className="stat-label">نسبت پوشش Timeline</div>
                        <div className="stat-value ltr">{Math.round(cov.coverage_ratio * 100)}%</div>
                      </div>
                      <div className="card">
                        <div className="stat-label">بازه گفتار</div>
                        <div className="stat-value ltr">{formatTimecode(cov.speech_ms)}</div>
                      </div>
                      <div className="card">
                        <div className="stat-label">بازه حل‌نشده</div>
                        <div className="stat-value ltr">{formatTimecode(cov.unresolved_ms)}</div>
                      </div>
                    </div>
                    <h3 style={{ fontSize: 16 }}>یافته‌های کنترل کیفیت (QA)</h3>
                    {qa.length === 0 ? (
                      <span className="badge badge-success">هیچ شکاف یا تکرار مشکوکی یافت نشد.</span>
                    ) : (
                      qa.map((f, i) => (
                        <div key={i} className="segment-row">
                          <strong>{f.code}</strong> — {f.message} (<span className="ltr">{formatTimecode(f.start_ms)} – {formatTimecode(f.end_ms)}</span>)
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            );
          })()}

          {view === 'tasks' && (
            <>
              <h1 style={{ marginTop: 0, fontSize: 24 }}>وظایف و پیگیری‌ها</h1>
              <div className="card">
                {allActionItems.length === 0 ? (
                  <p style={{ color: 'var(--muted)' }}>هیچ وظیفه‌ای ثبت نشده است.</p>
                ) : (
                  allActionItems.map(({ item, meetingTitle, meetingId }) => (
                    <div key={item.id} className="segment-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <div>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                          <input type="checkbox" checked={item.status === 'done'} onChange={() => handleToggleActionStatus(meetingId, item.id)} />
                          <span style={{ textDecoration: item.status === 'done' ? 'line-through' : 'none' }}>{item.description}</span>
                        </label>
                        <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                          جلسه: {meetingTitle} • مسئول: {item.owner ?? 'نامشخص'} • موعد: {item.due_date_raw ?? 'نامشخص'}
                        </div>
                      </div>
                      <button className="btn btn-sm" onClick={() => openMeeting(meetingId)}>باز کردن جلسه</button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {view === 'ask' && (
            <div className="card" style={{ maxWidth: 760, margin: '0 auto' }}>
              <h1 style={{ marginTop: 0, fontSize: 22 }}>پرسش از جلسات (مبتنی بر شواهد)</h1>
              <span className="badge badge-warning" style={{ marginBottom: 14 }}>حالت نمایش محلی (Mock LLM — بدون ارسال داده به ابر)</span>
              <div style={{ display: 'grid', gap: 12 }}>
                <select className="select" value={askMeetingId} onChange={(e) => setAskMeetingId(e.target.value)}>
                  <option value="all">همه جلسات</option>
                  {records.map((r) => (
                    <option key={r.meeting.id} value={r.meeting.id}>{r.meeting.title}</option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input className="input" value={askQuestion} onChange={(e) => setAskQuestion(e.target.value)} placeholder="مثلاً: وضعیت بودجه یا گزارش مالی چه شد؟" />
                  <button className="btn btn-primary" onClick={handleAsk}>پرسش</button>
                </div>
                {askResult && (
                  <div className="segment-row">
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>{askResult.answer}</div>
                    {askResult.citations.map((c, i) => (
                      <div key={i} style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
                        <span className="ltr">[{formatTimecode(c.start_ms)}]</span> «{c.quote}»
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {view === 'models' && (
            <>
              <h1 style={{ marginTop: 0, fontSize: 24 }}>مرکز مدل‌ها</h1>
              <p style={{ color: 'var(--muted)' }}>فهرست مدل‌های چندزبانه پیشنهادی (مدل‌های فقط‌انگلیسی `.en` برای فارسی مجاز نیستند).</p>
              <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>مدل</th>
                      <th>بک‌اند</th>
                      <th>حجم تقریبی</th>
                      <th>حداقل RAM</th>
                      <th>مجوز</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DEFAULT_MODEL_MANIFESTS.map((m) => (
                      <tr key={m.id}>
                        <td className="ltr"><strong>{m.id}</strong></td>
                        <td className="ltr">{m.backend}</td>
                        <td className="ltr">{Math.round(m.size_bytes / (1024 * 1024))} MiB</td>
                        <td className="ltr">{m.min_ram_mb} MB</td>
                        <td><span className="badge">{m.license}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {view === 'settings' && (
            <div className="card" style={{ maxWidth: 640 }}>
              <h1 style={{ marginTop: 0, fontSize: 22 }}>تنظیمات</h1>
              <div style={{ display: 'grid', gap: 16 }}>
                <div>
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>تم ظاهری</label>
                  <select className="select" value={settings.theme} onChange={(e) => setSettings((s) => ({ ...s, theme: e.target.value as 'light' | 'dark' }))}>
                    <option value="light">روشن (Light)</option>
                    <option value="dark">تیره (Dark)</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>حالت پیش‌فرض پردازش</label>
                  <select className="select" value={settings.defaultMode} onChange={(e) => setSettings((s) => ({ ...s, defaultMode: e.target.value as ProcessingMode }))}>
                    <option value="local">Local-only (توصیه‌شده)</option>
                    <option value="hybrid">Hybrid</option>
                    <option value="cloud">Cloud (با تأیید)</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: 6, fontSize: 13, color: 'var(--muted)' }}>منطقه زمانی</label>
                  <input className="input ltr" value={settings.timezone} onChange={(e) => setSettings((s) => ({ ...s, timezone: e.target.value }))} />
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <nav className="mobile-nav">
        {navItems.slice(0, 5).map((item) => (
          <button
            key={item.id}
            className={`nav-btn ${view === item.id ? 'active' : ''}`}
            onClick={() => setView(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
