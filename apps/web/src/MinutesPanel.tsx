import { useMemo, useState } from 'react';
import {
  FileText,
  Printer,
  Download,
  Archive,
  AlertTriangle,
  Users,
  AudioWaveform,
  CalendarDays,
  CheckCircle2,
  Circle,
  PencilLine,
  Cable,
} from 'lucide-react';
import type { MeetingRecord, MinutesDraft } from './store.js';
import {
  DEFAULT_COMPANION_BASE,
  companionProblem,
  forgetLink,
  linkFor,
  loadCompanionTarget,
  pingCompanion,
  pushMinutes,
  readMinutes,
  saveCompanionTarget,
  type CompanionLink,
} from './companion.js';
import { jalaliLabel } from './dates.js';
import {
  buildMinutesDocument,
  exportMinutesBundleZip,
  exportMinutesDocx,
  exportMinutesHtml,
  exportMinutesMarkdown,
  exportMeetingJson,
  exportActionItemsCsv,
  exportSrt,
  exportTranscriptMarkdown,
  exportTranscriptTxt,
  exportVtt,
  MINUTES_CLASSIFICATIONS,
  MINUTES_TEMPLATE,
  toFaDigits,
  type MinutesClassification,
  type MinutesDocument,
} from '@meeting-intel/export';
import { computeCoverageSummary, type Participant } from '@meeting-intel/contracts';

/**
 * The roster for section ۲, built from what the secretary typed. The browser keeps no directory
 * of people, so this is the only honest source: names a human confirmed. Names are trimmed and
 * de-duplicated case-insensitively, and an `absent` name always wins over `present` — marking
 * someone present who was not is the more damaging error.
 */
export function rosterFromDraft(
  meetingId: string,
  draft: Pick<MinutesDraft, 'present' | 'absent'>,
): Participant[] {
  const clean = (values: readonly string[] | undefined): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of values ?? []) {
      const name = (value ?? '').trim();
      if (!name) continue;
      const key = name.toLocaleLowerCase('fa');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  };
  const absent = clean(draft.absent);
  const absentKeys = new Set(absent.map((name) => name.toLocaleLowerCase('fa')));
  const present = clean(draft.present).filter((name) => !absentKeys.has(name.toLocaleLowerCase('fa')));
  return [
    ...present.map((name) => ({
      id: `draft-present:${name}`,
      meeting_id: meetingId,
      display_name: name,
      role: null,
      confirmed: true,
    })),
    ...absent.map((name) => ({
      id: `draft-absent:${name}`,
      meeting_id: meetingId,
      display_name: name,
      role: 'غایب',
      confirmed: false,
    })),
  ];
}

function downloadBytes(filename: string, bytes: Uint8Array, mime: string): void {
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Prints the export through a hidden iframe. Popup blockers cannot break it and the
 * browser's own engine performs Persian glyph shaping — which is exactly why PDF is not
 * produced server-side.
 */
function printHtml(html: string, title: string): string {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.inset = '0 auto auto -10000px';
  frame.style.width = '820px';
  frame.style.height = '1100px';
  frame.style.border = '0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) {
    frame.remove();
    return 'مرورگر اجازهٔ چاپ نداد؛ فایل HTML را دانلود و در آن چاپ کنید.';
  }
  doc.open();
  doc.write(html);
  doc.close();
  doc.title = title;
  const run = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1500);
  };
  if (doc.readyState === 'complete') setTimeout(run, 250);
  else frame.onload = () => setTimeout(run, 250);
  return '';
}

/**
 * A companion call the panel may run after a click; it returns the line to show.
 * (Written as a call signature: the i18n guard in `apps/web/test/web.test.mjs` treats a closing
 * angle bracket followed by a Latin word and an opening one as UI copy, so an arrow-typed
 * `Promise string` return annotation written that way would read as untranslated English.)
 */
type CompanionRun = { (): Promise<string> };

export function MinutesPanel({
  record,
  draft,
  onDraftChange,
  timezone,
}: {
  record: MeetingRecord;
  draft: MinutesDraft;
  onDraftChange: (next: MinutesDraft) => void;
  timezone: string;
}) {
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  // seeded from an existing signature so reopening the form never loses who signed
  const [signChair, setSignChair] = useState(draft.approval?.chair ?? '');
  const [signSecretary, setSignSecretary] = useState(draft.approval?.secretary ?? '');
  // The companion bridge is inert until a click: loading the panel never touches the network.
  const [target, setTarget] = useState(() => loadCompanionTarget() ?? { base: DEFAULT_COMPANION_BASE, token: '' });
  const [link, setLink] = useState<CompanionLink | null>(() => linkFor(record.meeting.id));
  const [companionNotice, setCompanionNotice] = useState('');
  const [companionBusy, setCompanionBusy] = useState(false);

  const meetingMeta = {
    localId: record.meeting.id,
    title: record.meeting.title,
    startedAt: record.meeting.started_at ?? null,
    timezone: timezone || record.meeting.timezone || null,
    notes: record.meeting.notes ?? null,
  };

  const withCompanion = async (label: string, run: CompanionRun) => {
    const blocked = companionProblem(target.base);
    if (blocked) {
      setCompanionNotice(blocked);
      return;
    }
    setCompanionBusy(true);
    setCompanionNotice(label + '…');
    try {
      setCompanionNotice(await run());
    } catch (err) {
      setCompanionNotice('خطای غیرمنتظره: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setCompanionBusy(false);
      setLink(linkFor(record.meeting.id));
    }
  };

  const document_ = useMemo((): MinutesDocument => {
    const coverage = computeCoverageSummary(record.coverageSpans, record.meeting.duration_ms ?? 0);
    const gaps = record.coverageSpans
      .filter((span) => span.status === 'capture_gap')
      .map((span) => ({ start_ms: span.start_ms, end_ms: span.end_ms, reason: span.reason }));
    return buildMinutesDocument({
      meeting: { ...record.meeting, timezone: timezone || record.meeting.timezone },
      // Section ۲ used to print an empty roster on the web. The draft is now the roster source,
      // because the browser has no participant directory to read.
      participants: rosterFromDraft(record.meeting.id, draft),
      speakers: record.speakers,
      segments: record.segments,
      actionItems: record.actionItems,
      summary: draft.summary?.trim() || record.meeting.notes || null,
      decisions: (draft.decisions ?? []).map((text) => ({ text })),
      risks: draft.risks ?? [],
      agenda: (draft.agenda ?? []).map((title) => ({ title })),
      chair: draft.chair,
      secretary: draft.secretary,
      location: draft.location,
      classification: draft.classification ?? 'داخلی',
      approval: draft.approval
        ? {
            chair_name: draft.approval.chair ?? null,
            secretary_name: draft.approval.secretary ?? null,
            approved_at: draft.approval.at ?? null,
          }
        : undefined,
      nextMeetingAt: draft.nextAt,
      nextMeetingTopic: draft.nextTopic,
      audio: {
        device: record.audio?.device_label ?? (record.audio ? record.audio.source : null),
        sample_rate: record.audio?.sample_rate ?? null,
        channels: record.audio?.channels ?? null,
        chunk_seconds: record.audio?.chunk_seconds ?? null,
        gain_db: record.audio?.gain_db ?? null,
        input_level:
          record.audio?.gain_db === undefined || record.audio?.gain_db === null
            ? null
            : `${record.audio.gain_db > 0 ? '+' : ''}${record.audio.gain_db} dB (trim) · limiter ${
                record.audio.limiter ? 'روشن' : 'خاموش'
              }`,
        coverage_ratio: record.coverageSpans.length ? coverage.coverage_ratio : null,
        silent_ms: coverage.silence_verified_ms,
        gaps,
        model: record.segments.length ? 'موتور انتخابی جلسه' : null,
      },
      attachments: [
        `${documentNoStub(record)}-minutes.md`,
        `${documentNoStub(record)}-minutes.html`,
        `${documentNoStub(record)}-minutes.docx`,
      ],
    });
  }, [record, draft, timezone]);

  const listField = (
    key: 'agenda' | 'decisions' | 'risks' | 'present' | 'absent',
    value: string[] | undefined,
    onChange: (items: string[]) => void,
  ) => (
    <div>
      <label className="field-label" htmlFor={`minutes-${key}`}>
        {key === 'decisions'
          ? 'تصمیم‌ها (هر خط یک تصمیم)'
          : key === 'risks'
            ? 'ریسک‌ها و موانع'
            : key === 'present'
              ? 'حاضرین تأییدشده (هر خط یک نفر)'
              : 'غایبین (هر خط یک نفر)'}
      </label>
      <textarea
        id={`minutes-${key}`}
        className="input textarea"
        rows={3}
        value={(value ?? []).join('\n')}
        onChange={(event) => onChange(event.target.value.split('\n').map((line) => line.trim()).filter(Boolean))}
        placeholder={
          key === 'decisions'
            ? 'مثلاً: محدودکنندهٔ صدا روی همهٔ ضبط‌ها فعال شود'
            : key === 'present'
              ? 'مثلاً: سارا احمدی'
              : key === 'absent'
                ? 'مثلاً: امیر رضایی'
                : ''
        }
      />
    </div>
  );

  const stats = document_.appendix.stats;
  return (
    <div className="minutes-panel">
      <div className="minutes-header card">
        <div>
          <div className="minutes-kicker">
            <FileText size={14} /> صورت‌جلسه · قالب {toFaDigits(document_.template_version)}
          </div>
          <h3 className="minutes-title">{document_.subject}</h3>
          <div className="minutes-meta">
            <span>
              <CalendarDays size={13} /> {document_.dates.jalali_long}
            </span>
            <span className="ltr">
              {document_.dates.start_time} – {document_.dates.end_time}
            </span>
            <span>{document_.dates.duration}</span>
            <span>{document_.location}</span>
            <span className="badge">{document_.classification}</span>
          </div>
          <div className="minutes-meta">
            <span>شمارهٔ سند: {document_.document_no_fa}</span>
            <span>
              <Users size={13} /> حاضرین: {toFaDigits(document_.roster.present.length + document_.roster.unconfirmed.length)}
            </span>
            <span>
              <CheckCircle2 size={13} /> تصمیم: {toFaDigits(document_.decisions.length)}
            </span>
            <span>
              <Circle size={13} /> اقدام: {toFaDigits(document_.actions.length)}
            </span>
            <span>
              <AudioWaveform size={13} /> پوشش: {document_.audio.coverage}
            </span>
          </div>
        </div>
        <div className="minutes-actions">
          <button
            className="btn btn-sm btn-primary"
            onClick={() => downloadBytes(`${document_.document_no}-minutes.docx`, exportMinutesDocx(document_), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')}
          >
            <FileText size={14} /> Word (DOCX)
          </button>
          <button
            className="btn btn-sm"
            onClick={() => downloadBytes(`${document_.document_no}-minutes.md`, new TextEncoder().encode(exportMinutesMarkdown(document_)), 'text/markdown;charset=utf-8')}
          >
            <Download size={14} /> Markdown
          </button>
          <button
            className="btn btn-sm"
            onClick={() =>
              downloadBytes(
                `${document_.document_no}-bundle.zip`,
                exportMinutesBundleZip(document_, {
                  json: exportMeetingJson(record.meeting, record.segments, record.speakers, record.actionItems),
                  transcriptTxt: exportTranscriptTxt(record.meeting, record.segments, record.speakers),
                  transcriptMarkdown: exportTranscriptMarkdown(record.meeting, record.segments, record.speakers, record.actionItems),
                  srt: exportSrt(record.segments, record.speakers),
                  vtt: exportVtt(record.segments, record.speakers),
                  actionsCsv: exportActionItemsCsv(record.actionItems),
                  docx: exportMinutesDocx(document_),
                }),
                'application/zip',
              )
            }
          >
            <Archive size={14} /> بسته ZIP
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              const message = printHtml(exportMinutesHtml(document_), `صورت‌جلسه — ${document_.subject}`);
              if (message) setNotice(message);
            }}
          >
            <Printer size={14} /> چاپ / PDF
          </button>
          <button className="btn btn-sm" onClick={() => setEditing((value) => !value)}>
            <PencilLine size={14} /> {editing ? 'بستن ویرایش' : 'ویرایش صورت‌جلسه'}
          </button>
        </div>
      </div>

      {notice && <p className="minutes-notice">{notice}</p>}

      {editing && (
        <div className="card minutes-editor">
          <div className="grid-2">
            <div>
              <label className="field-label" htmlFor="minutes-chair">
                رئیس جلسه
              </label>
              <input
                id="minutes-chair"
                className="input"
                value={draft.chair ?? ''}
                onChange={(event) => onDraftChange({ ...draft, chair: event.target.value })}
                placeholder="نام و سمت"
              />
            </div>
            <div>
              <label className="field-label" htmlFor="minutes-secretary">
                دبیر جلسه
              </label>
              <input
                id="minutes-secretary"
                className="input"
                value={draft.secretary ?? ''}
                onChange={(event) => onDraftChange({ ...draft, secretary: event.target.value })}
                placeholder="نام و سمت"
              />
            </div>
            <div>
              <label className="field-label" htmlFor="minutes-location">
                محل / بستر برگزاری
              </label>
              <input
                id="minutes-location"
                className="input"
                value={draft.location ?? ''}
                onChange={(event) => onDraftChange({ ...draft, location: event.target.value })}
                placeholder="اتاق ۳ / لینک جلسه"
              />
            </div>
            <div>
              <label className="field-label" htmlFor="minutes-classification">
                درجهٔ محرمانگی
              </label>
              <select
                id="minutes-classification"
                className="select"
                value={draft.classification ?? 'داخلی'}
                onChange={(event) =>
                  onDraftChange({ ...draft, classification: event.target.value as MinutesClassification })
                }
              >
                {MINUTES_CLASSIFICATIONS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="minutes-next-at">
                جلسهٔ بعد (تاریخ و ساعت)
              </label>
              <input
                id="minutes-next-at"
                type="datetime-local"
                className="input ltr"
                value={draft.nextAt ?? ''}
                onChange={(event) => onDraftChange({ ...draft, nextAt: event.target.value })}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="minutes-next-topic">
                دستور جلسهٔ بعد
              </label>
              <input
                id="minutes-next-topic"
                className="input"
                value={draft.nextTopic ?? ''}
                onChange={(event) => onDraftChange({ ...draft, nextTopic: event.target.value })}
              />
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="minutes-summary">
              خلاصهٔ جلسه (اگر خالی بماند، گزیدهٔ استخراجی از رونویسی استفاده می‌شود)
            </label>
            <textarea
              id="minutes-summary"
              className="input textarea"
              rows={4}
              value={draft.summary ?? ''}
              onChange={(event) => onDraftChange({ ...draft, summary: event.target.value })}
            />
          </div>
          {listField('agenda', draft.agenda ?? [], (items) => onDraftChange({ ...draft, agenda: items }))}
          {listField('decisions', draft.decisions ?? [], (items) => onDraftChange({ ...draft, decisions: items }))}
          {listField('risks', draft.risks ?? [], (items) => onDraftChange({ ...draft, risks: items }))}
          <div className="field-grid">
            {listField('present', draft.present ?? [], (items) => onDraftChange({ ...draft, present: items }))}
            {listField('absent', draft.absent ?? [], (items) => onDraftChange({ ...draft, absent: items }))}
          </div>
          {document_.roster.present.length + document_.roster.absent.length + document_.roster.unconfirmed.length ===
            0 && (
            <p className="field-hint">
              بخش ۲ (حاضرین و غایبین) هنوز خالی است؛ نام‌ها را وارد کنید تا صورت‌جلسه بدون فهرست حضور
              چاپ نشود.
            </p>
          )}
        </div>
      )}

      <section className="card minutes-section">
        <h4>خلاصه</h4>
        <p className="minutes-summary">{document_.summary}</p>
        {document_.summary_source === 'extractive' && (
          <p className="minutes-hint">
            این خلاصه استخراجی است: خروجی مدل در دسترس نبود، پس جملات بلند و بااطمینان رونویسی انتخاب شدند.
          </p>
        )}
        {document_.key_points.length > 0 && (
          <ul className="minutes-list">
            {document_.key_points.map((point, index) => (
              <li key={`${point.at}-${index}`}>
                {point.text} {point.at && <span className="ltr minutes-time">{point.at}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card minutes-section">
        <h4>تصمیم‌ها</h4>
        {document_.decisions.length === 0 ? (
          <p className="minutes-hint">تصمیمی ثبت نشده است. با «ویرایش صورت‌جلسه» افزوده می‌شود.</p>
        ) : (
          <ol className="minutes-list">
            {document_.decisions.map((decision) => (
              <li key={decision.no}>
                {decision.text} {decision.at && <span className="ltr minutes-time">{decision.at}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card minutes-section">
        <h4>اقدامات</h4>
        {document_.actions.length === 0 ? (
          <p className="minutes-hint">اقدامی برای این جلسه ثبت نشده است.</p>
        ) : (
          <div className="table-wrap">
            <table className="minutes-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>اقدام</th>
                  <th>مسئول</th>
                  <th>مهلت</th>
                  <th>وضعیت</th>
                  <th>راستی‌آزمایی</th>
                </tr>
              </thead>
              <tbody>
                {document_.actions.map((action) => (
                  <tr key={action.no}>
                    <td>{action.no}</td>
                    <td>{action.title}</td>
                    <td>{action.owner}</td>
                    <td>
                      {action.due}
                      {action.due_raw !== 'ثبت نشده' && <span className="minutes-hint"> ({action.due_raw})</span>}
                    </td>
                    <td>{action.status}</td>
                    <td>{action.verification}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card minutes-section">
        <h4>
          <AudioWaveform size={14} /> کیفیت صدا و پوشش ضبط
        </h4>
        <div className="minutes-kv">
          <div>
            <span>پوشش</span>
            <strong>{document_.audio.coverage}</strong>
          </div>
          <div>
            <span>فاصله‌ها</span>
            <strong>{toFaDigits(document_.audio.gaps.length)}</strong>
          </div>
          <div>
            <span>سکوت ثبت‌شده</span>
            <strong>{document_.audio.silent}</strong>
          </div>
          <div>
            <span>قطعه‌ها / واژه‌ها</span>
            <strong>
              {toFaDigits(stats.segments)} / {toFaDigits(stats.words)}
            </strong>
          </div>
          <div>
            <span>گویندگان</span>
            <strong>{toFaDigits(stats.speakers)}</strong>
          </div>
        </div>
        {document_.audio.gaps.length > 0 && (
          <p className="minutes-hint">
            فاصله‌ها به‌عنوان سکوت فرض نشده‌اند:{' '}
            {document_.audio.gaps
              .slice(0, 4)
              .map((gap) => `${gap.at} (${gap.length})`)
              .join('، ')}
          </p>
        )}
      </section>

      {document_.qa.length > 0 && (
        <section className="card minutes-section minutes-qa">
          <h4>
            <AlertTriangle size={14} /> هشدارهای کیفیت داده
          </h4>
          <ul className="minutes-list">
            {document_.qa.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="card minutes-section">
        <h4>
          <CheckCircle2 size={14} /> تأیید و امضا
        </h4>
        <div className="minutes-sign">
          <div>
            رئیس جلسه: {document_.approval.chair_name}
            {document_.approval.chair_signed ? '' : document_.approval.chair_name === 'ثبت نشده' ? '' : ' (امضا نکرده)'}
          </div>
          <div>
            دبیر جلسه: {document_.approval.secretary_name}
            {document_.approval.secretary_signed ? '' : document_.approval.secretary_name === 'ثبت نشده' ? '' : ' (امضا نکرده)'}
          </div>
          <div>تاریخ تأیید: {document_.approval.approved_at}</div>
          <div className={document_.approval.pending_signatures.length ? 'sign-pending' : 'sign-done'}>
            {document_.approval.pending_signatures.length
              ? `امضای باقی‌مانده: ${document_.approval.pending_signatures.join('، ')}`
              : 'همهٔ امضاها ثبت شده است'}
          </div>
        </div>
        {editing && (
          <div className="sign-controls">
            <div className="field-grid">
              <div>
                <label className="field-label" htmlFor="minutes-sign-chair">
                  نام امضاکننده به‌عنوان رئیس جلسه
                </label>
                <input
                  id="minutes-sign-chair"
                  className="input"
                  value={signChair}
                  onChange={(event) => setSignChair(event.target.value)}
                  placeholder="مثلاً: سارا احمدی"
                />
              </div>
              <div>
                <label className="field-label" htmlFor="minutes-sign-secretary">
                  نام امضاکننده به‌عنوان دبیر جلسه
                </label>
                <input
                  id="minutes-sign-secretary"
                  className="input"
                  value={signSecretary}
                  onChange={(event) => setSignSecretary(event.target.value)}
                  placeholder="مثلاً: نرگس کریمی"
                />
              </div>
            </div>
            {document_.roster.present.length === 0 ? (
              <p className="field-hint">
                تا وقتی بخش ۲ هیچ حاضر تأییدشده‌ای ندارد، صورت‌جلسه قابل تأیید نیست.
              </p>
            ) : (
              <div className="welcome-actions">
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    const chairName = signChair.trim();
                    const secretaryName = signSecretary.trim();
                    if (!chairName || !secretaryName) {
                      setNotice('برای تأیید، نام هر دو امضاکننده (رئیس جلسه و دبیر) لازم است.');
                      return;
                    }
                    setNotice('');
                    onDraftChange({
                      ...draft,
                      approval: { chair: chairName, secretary: secretaryName, at: new Date().toISOString() },
                    });
                  }}
                >
                  <CheckCircle2 size={15} /> ثبت تأیید و امضا
                </button>
                {draft.approval?.at && (
                  <button
                    className="btn"
                    onClick={() => {
                      const next = { ...draft };
                      delete next.approval;
                      setNotice('');
                      onDraftChange(next);
                    }}
                  >
                    لغو تأیید
                  </button>
                )}
              </div>
            )}
            {draft.approval?.at && (
              <p className="field-hint">
                مهر زمانی: {jalaliLabel(draft.approval.at, timezone).long} ·{' '}
                <span className="ltr">{jalaliLabel(draft.approval.at, timezone).time}</span>
              </p>
            )}
            <p className="field-hint">
              تا وقتی از بخش «همراه محلی» ارسال نکنید، این تأیید فقط در همین دستگاه ذخیره می‌شود و در
              ممیزی سرویس ثبت نمی‌گردد. ارسال، امضاها را با
              <span className="ltr"> POST /v1/meetings/{'{id}'}/minutes/approval</span> ثبت می‌کند.
            </p>
          </div>
        )}
        <p className="minutes-hint">{document_.footnotes.join(' ')}</p>
      </section>

      <section className="card minutes-section">
        <h4>
          <Cable size={14} /> همراه محلی (ثبت در ممیزی)
        </h4>
        <p className="field-hint">
          این برنامه محلی‌محور است. هیچ داده‌ای بدون کلیک شما ارسال نمی‌شود و نشانی‌هایی که روی
          این رایانه نیستند (loopback نیستند) پذیرفته نمی‌شوند.
        </p>
        <div className="field-grid">
          <div>
            <label className="field-label" htmlFor="companion-base">
              نشانی همراه
            </label>
            <input
              id="companion-base"
              className="field"
              dir="ltr"
              value={target.base}
              spellCheck={false}
              onChange={(event) => setTarget({ ...target, base: event.target.value })}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="companion-token">
              توکن (در همین مرورگر می‌ماند)
            </label>
            <input
              id="companion-token"
              className="field"
              dir="ltr"
              type="password"
              autoComplete="off"
              value={target.token}
              onChange={(event) => setTarget({ ...target, token: event.target.value })}
            />
          </div>
        </div>
        <div className="companion-actions">
          <button
            className="btn"
            onClick={() => {
              saveCompanionTarget(target);
              setCompanionNotice(companionProblem(target.base) ?? 'نشانی ذخیره شد.');
            }}
          >
            ذخیرهٔ نشانی
          </button>
          <button className="btn" disabled={companionBusy} onClick={() => void withCompanion('آزمون اتصال', async () => (await pingCompanion(target)).message)}>
            آزمون اتصال
          </button>
          <button
            className="btn"
            disabled={companionBusy}
            onClick={() =>
              void withCompanion('خواندن', async () => {
                const out = await readMinutes(meetingMeta, target);
                if (!out.outcome.ok) return out.outcome.message;
                const present = Array.isArray(out.draft?.present) ? (out.draft?.present as unknown[]).length : 0;
                return out.outcome.message + ' حاضرین در همراه: ' + present + ' · این خواندن چیزی را در این مرورگر تغییر نداد.';
              })
            }
          >
            خواندن از همراه
          </button>
          <button
            className="btn btn-primary"
            disabled={companionBusy}
            onClick={() =>
              void withCompanion('ارسال', async () => {
                const out = await pushMinutes(meetingMeta, draft, target);
                const rev = typeof out.revision === 'number' ? ' · نسخهٔ ' + out.revision : '';
                return out.message + rev;
              })
            }
          >
            ارسال پیش‌نویس و امضاها
          </button>
          {link && (
            <button
              className="btn"
              onClick={() => {
                forgetLink(record.meeting.id);
                setLink(null);
                setCompanionNotice('پیوند این جلسه با همراه فراموش شد؛ ارسال بعدی جلسهٔ تازه‌ای می‌سازد.');
              }}
            >
              فراموش کردن پیوند
            </button>
          )}
        </div>
        {link && (
          <p className="field-hint">
            پیوند فعال: <span className="ltr">{link.meetingId}</span> · نسخهٔ {toFaDigits(link.revision)} · آخرین
            همگام‌سازی {jalaliLabel(link.syncedAt, timezone).long}
          </p>
        )}
        <p className={'companion-status' + (companionNotice.includes('نشده') || companionNotice.includes('نیست') ? ' warn' : '')}>
          {companionNotice}
        </p>
      </section>

      <section className="card minutes-section">
        <h4>ساختار قالب</h4>
        <div className="minutes-template">
          {MINUTES_TEMPLATE.map((section) => (
            <span key={section.id} className={`template-chip ${section.required ? 'required' : ''}`}>
              {section.title_fa}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}

function documentNoStub(record: MeetingRecord): string {
  return `MI-${record.meeting.started_at.slice(0, 10).replace(/-/g, '')}-${record.meeting.id.slice(0, 4).toUpperCase()}`;
}
