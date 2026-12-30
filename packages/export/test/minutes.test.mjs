import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  MINUTES_TEMPLATE,
  MINUTES_TEMPLATE_VERSION,
  MISSING,
  buildMinutesDocument,
  buildZip,
  crc32,
  exportMinutesBundleZip,
  exportMinutesDocx,
  exportMinutesHtml,
  exportMinutesMarkdown,
  formatJalaliDate,
  formatPersianDuration,
  readZipEntries,
  toFaDigits,
} from '../dist/index.js';

const base = {
  id: '9f1c2b3a-7777-4a11-8f22-0aa1bb2cc3dd',
  workspace_id: '00000000-0000-4000-8000-000000000001',
  title: 'بازنگری کیفیت صدای جلسه‌ها',
  started_at: '2026-03-21T06:30:00.000Z',
  timezone: 'Asia/Tehran',
  status: 'closed',
  mode: 'batch',
  revision: 3,
  consent_state: 'granted',
  duration_ms: 5_100_000,
};

const seg = (id, speaker, start, end, text, confidence = 0.9, flags = []) => ({
  id,
  revision_id: 'rev-1',
  track_id: 'track-1',
  speaker_id: speaker,
  start_ms: start,
  end_ms: end,
  text,
  language: 'fa',
  confidence,
  flags,
});

const segments = [
  seg('s1', 'p1', 0, 12_000, 'موضوع امروز تنظیم دقیق سطح صدا و کیفیت صورت‌جلسه است.'),
  seg('s2', 'p2', 12_500, 26_000, 'سطح ورودی روی منفی چهار دسی‌بل تنظیم و limiter فعال شود.', 0.93),
  seg('s3', 'p1', 26_500, 40_000, 'از جلسهٔ بعد هر بند با برچسب زمانی صادر می‌شود.', 0.88),
  seg('s4', 'p3', 41_000, 55_000, 'یک اکسل از اقدامات لازم است.', 0.5, ['low_confidence']),
  seg('s5', 'p2', 55_000, 60_000, 'متن مشکوک با اطمینان بسیار پایین', 0.2),
];

const participants = [
  { id: 'pa1', meeting_id: base.id, display_name: 'سارا احمدی', role: 'رئیس جلسه', confirmed: true },
  { id: 'pa2', meeting_id: base.id, display_name: 'امیر رضایی', role: 'عضو فنی', confirmed: true },
  { id: 'pa3', meeting_id: base.id, display_name: 'مهدی صالحی', role: 'غایب', confirmed: true },
  { id: 'pa4', meeting_id: base.id, display_name: 'مهمان ناشناس', role: null, confirmed: false },
];

const speakers = [
  { id: 'p1', meeting_id: base.id, label: 'سارا احمدی', participant_id: 'pa1' },
  { id: 'p2', meeting_id: base.id, label: 'گویندهٔ ۲', participant_id: null },
  { id: 'p3', meeting_id: base.id, label: 'گویندهٔ ۳', participant_id: null },
];

const actionItems = [
  {
    id: 'a1',
    meeting_id: base.id,
    artifact_id: null,
    description: 'تنظیم سطح ورودی روی −۴ dB',
    owner: 'امیر رضایی',
    owner_id: 'pa2',
    due_at: '2026-03-28T06:00:00.000Z',
    due_date_raw: 'هفتهٔ آینده',
    status: 'open',
    evidence: [{ segment_id: 's2', start_ms: 12_500, end_ms: 26_000, quote: 'سطح ورودی' }],
    verification: 'verified',
    inferred: false,
  },
  {
    id: 'a2',
    meeting_id: base.id,
    artifact_id: null,
    description: 'صدور خروجی با برچسب زمانی',
    owner: null,
    owner_id: null,
    due_at: null,
    due_date_raw: null,
    status: 'in_progress',
    evidence: [],
    verification: 'needs_review',
    inferred: true,
  },
];

function doc(extra = {}) {
  return buildMinutesDocument({
    meeting: base,
    participants,
    speakers,
    segments,
    actionItems,
    agenda: [{ title: 'بررسی کیفیت ضبط', at_ms: 0 }, { title: 'استاندارد صورت‌جلسه', at_ms: 26_500 }],
    decisions: [{ text: 'فعال‌سازی limiter روی همهٔ ضبط‌ها', at_ms: 12_500, vote: 'اجماع' }],
    risks: ['کمبود درایور صوتی'],
    summary: 'جلسه دربارهٔ تنظیم صدا و استاندارد صورت‌جلسه بود.',
    audio: {
      device: 'Microphone (Realtek)',
      sample_rate: 48_000,
      channels: 2,
      chunk_seconds: 8,
      input_level: '−۴ dBFS',
      model: 'whisper.cpp large-v3',
      coverage_ratio: 0.972,
      silent_ms: 210_000,
      clipped_packets: 3,
      gaps: [{ start_ms: 40_000, end_ms: 41_000, reason: 'وقفهٔ دستگاه' }],
    },
    chair: 'سارا احمدی',
    secretary: 'نرگس کریمی',
    location: 'اتاق ۳',
    nextMeetingAt: '2026-03-28T06:00:00.000Z',
    nextMeetingTopic: 'بررسی اجرا',
    generatedAt: new Date('2026-03-21T08:15:00.000Z'),
    ...extra,
  });
}

test('the minutes template carries every standard section in order', () => {
  assert.deepEqual(
    MINUTES_TEMPLATE.map((section) => section.id),
    [
      'identification',
      'attendance',
      'audio',
      'agenda',
      'summary',
      'decisions',
      'actions',
      'risks',
      'next',
      'approval',
      'appendix',
    ],
  );
  for (const section of MINUTES_TEMPLATE) {
    assert.match(section.title_fa, /[\u0600-\u06FF]/, `${section.id} needs a Persian title`);
    assert.ok(section.fields.length > 0, `${section.id} needs fields`);
    for (const field of section.fields) {
      assert.match(field.label_fa, /[\u0600-\u06FF]/, `${section.id}.${field.key} label must be Persian`);
    }
  }
  // the four fields the user explicitly required: date, people, subject, summary
  const identification = MINUTES_TEMPLATE.find((s) => s.id === 'identification');
  for (const key of ['subject', 'date', 'start_time', 'end_time', 'duration']) {
    assert.ok(identification.fields.some((f) => f.key === key), `identification.${key}`);
  }
  const attendance = MINUTES_TEMPLATE.find((s) => s.id === 'attendance');
  assert.ok(attendance.fields.some((f) => f.key === 'present'));
  const summary = MINUTES_TEMPLATE.find((s) => s.id === 'summary');
  assert.ok(summary.fields.find((f) => f.key === 'summary').required);
  assert.ok(MINUTES_TEMPLATE.find((s) => s.id === 'audio').required, 'audio provenance is mandatory');
});

test('jalali dates come from ICU and are correct for known moments', () => {
  const d = doc();
  assert.equal(d.dates.jalali, '۱۴۰۵/۰۱/۰۱');
  assert.equal(d.dates.jalali_iso, '1405-01-01');
  assert.equal(d.dates.gregorian, '2026-03-21');
  assert.equal(d.dates.weekday, 'شنبه');
  assert.equal(d.dates.start_time, '۱۰:۰۰');
  assert.equal(d.dates.end_time, '۱۱:۲۵');
  assert.equal(d.dates.duration, '۱ ساعت و ۲۵ دقیقه');
  assert.equal(d.dates.timezone_local, 'وقت عادی ایران');
  // Nowruz 1403: 2024-03-20 03:30 Tehran
  assert.equal(formatJalaliDate('2024-03-20T00:00:00Z', 'Asia/Tehran'), '۱۴۰۳/۰۱/۰۱');
  // last day of 1404 (leap-boundary year)
    // 2025-03-20 03:30 Tehran is still the previous year: the 1404 equinox fell at 12:31 local.
  assert.equal(formatJalaliDate('2025-03-20T00:00:00Z', 'Asia/Tehran'), '۱۴۰۳/۱۲/۳۰');
  assert.equal(formatJalaliDate('2025-03-21T00:00:00Z', 'Asia/Tehran'), '۱۴۰۴/۰۱/۰۱');
  assert.equal(toFaDigits('2026-03-21'), '۲۰۲۶-۰۳-۲۱');
  assert.equal(formatPersianDuration(95 * 60_000), '۱ ساعت و ۳۵ دقیقه');
  assert.equal(formatPersianDuration(45_000), '۴۵ ثانیه');
});

test('document numbers are ASCII so filenames and URLs survive', () => {
  const d = doc();
  assert.match(d.document_no, /^MI-\d{8}-[0-9A-Z]{1,4}$/);
  assert.equal(d.document_no_fa, toFaDigits(d.document_no));
  assert.match(d.subject, /صورت|کیفیت/);
  const custom = doc({ documentNo: 'SR-99' });
  assert.equal(custom.document_no, 'SR-99');
});

test('attendance splits present, absent and unconfirmed identities', () => {
  const d = doc();
  assert.deepEqual(
    d.roster.present.map((p) => p.name),
    ['سارا احمدی', 'امیر رضایی'],
  );
  assert.deepEqual(
    d.roster.absent.map((p) => p.name),
    ['مهدی صالحی'],
  );
  assert.deepEqual(
    d.roster.unconfirmed.map((p) => p.name),
    ['مهمان ناشناس'],
  );
  assert.deepEqual(
    d.roster.present.map((p) => p.role),
    ['رئیس جلسه', 'عضو فنی'],
  );
});

test('a minute with no model summary is labelled extractive, never invented', () => {
  const d = doc({ summary: null, keyPoints: undefined });
  assert.equal(d.summary_source, 'extractive');
  assert.ok(d.key_points.length > 0);
  const texts = d.key_points.map((k) => k.text);
  assert.ok(!texts.includes('متن مشکوک با اطمینان بسیار پایین'), 'low-confidence speech must not be quoted');
  for (const point of d.key_points) assert.match(point.at, /^\d{1,2}:\d{2}(:\d{2})?$/);
  const md = exportMinutesMarkdown(d);
  assert.match(md, /خلاصه استخراجی است/);
});

test('action items keep owner, Jalali due date, raw phrase and verification state', () => {
  const d = doc();
  assert.equal(d.actions.length, 2);
  assert.equal(d.actions[0].owner, 'امیر رضایی');
  assert.equal(d.actions[0].due, '۱۴۰۵/۰۱/۰۸');
  assert.equal(d.actions[0].due_raw, 'هفتهٔ آینده');
  assert.equal(d.actions[0].status, 'باز');
  assert.equal(d.actions[0].verification, 'راستی‌آزمایی‌شده');
  assert.equal(d.actions[0].evidence, '00:12');
  assert.equal(d.actions[1].owner, MISSING);
  assert.equal(d.actions[1].due, MISSING);
  assert.equal(d.actions[1].verification, 'نیازمند بازبینی');
});

test('quality gaps stay visible in the minute instead of being smoothed over', () => {
  const d = doc();
  assert.equal(d.audio.coverage, '۹۷٪');
  assert.equal(d.audio.gaps.length, 1);
  assert.equal(d.audio.gaps[0].at, '00:40');
  assert.equal(d.audio.gaps[0].length, '۱ ثانیه');
  const joined = d.qa.join(' ');
  assert.match(joined, /پوشش ضبط/);
  assert.match(joined, /فاصلهٔ ضبط/);
  assert.match(joined, /قطعه با اطمینان کمتر از ۶۰٪/);
  assert.match(joined, /هشدار کیفیت/);
  assert.match(joined, /راستی‌آزمایی نشده/);

  const bare = buildMinutesDocument({ meeting: { ...base, consent_state: 'pending' }, generatedAt: new Date(0) });
  assert.equal(bare.summary, MISSING);
  assert.equal(bare.audio.coverage, MISSING);
  assert.match(bare.qa.join(' '), /پوشش ضبط گزارش نشده/);
  assert.match(bare.qa.join(' '), /وضعیت رضایت/);
  assert.match(bare.qa.join(' '), /هیچ قطعهٔ گفتاری/);
});

test('markdown renders all eleven numbered sections plus signature and provenance', () => {
  const md = exportMinutesMarkdown(doc());
  for (const heading of [
    '## ۱. مشخصات جلسه',
    '## ۲. حاضرین و غایبین',
    '## ۳. وضعیت ضبط و کیفیت صوت',
    '## ۴. دستور جلسه',
    '## ۵. خلاصهٔ جلسه',
    '## ۶. تصمیم‌ها',
    '## ۷. اقدامات',
    '## ۸. ریسک‌ها و موانع',
    '## ۹. جلسهٔ بعد',
    '## ۱۰. کیفیت داده و هشدارها',
    '## ۱۱. تأیید و امضا',
    '## پیوست',
  ]) {
    assert.ok(md.includes(heading), `missing ${heading}`);
  }
  assert.match(md, /امضای رئیس جلسه/);
  assert.ok(md.includes(`قالب:** ${MINUTES_TEMPLATE_VERSION}`), 'template version must be printed');
  assert.match(md, /۱ فروردین ۱۴۰۵/);
  assert.match(md, /MI-14050101/);
  assert.match(md, /سارا احمدی — رئیس جلسه/);
});

test('an unsigned chair is never shown as if it had signed', () => {
  // section ۱ falls back to the recorded chair/secretary names, so section ۱۱ must distinguish
  // "this person chairs the meeting" from "this person signed the document"
  const unsigned = doc({ chair: 'مریم احمدی', secretary: 'حسین موسوی' });
  assert.equal(unsigned.approval.chair_name, 'مریم احمدی');
  assert.equal(unsigned.approval.chair_signed, false, 'a section ۱ name is not a signature');
  assert.deepEqual(unsigned.approval.pending_signatures, ['رئیس جلسه', 'دبیر جلسه']);
  assert.equal(unsigned.approval.approved_at, 'ثبت نشده');

  const md = exportMinutesMarkdown(unsigned);
  assert.match(md, /\*\*امضای باقی‌مانده:\*\* رئیس جلسه، دبیر جلسه/);
  assert.match(md, /مریم احمدی — امضا نکرده/);

  const html = exportMinutesHtml(unsigned);
  assert.match(html, /امضای باقی‌مانده/);
  assert.match(html, /امضا نکرده/);

  // the docx part is deflate-free in this writer, so the warning must be readable in the package
  const docx = new TextDecoder().decode(readZipEntries(exportMinutesDocx(unsigned)).get('word/document.xml'));
  assert.ok(docx.includes('امضا نکرده'), 'the docx names the outstanding signer');
  assert.ok(docx.includes('امضای باقی‌مانده'), 'the docx carries the pending line');

  // one signature recorded: only the other role is still pending
  const half = doc({
    chair: 'مریم احمدی',
    secretary: 'حسین موسوی',
    approval: { chair_name: 'مریم احمدی', secretary_name: null, approved_at: '2026-03-21T10:00:00.000Z' },
  });
  assert.equal(half.approval.chair_signed, true);
  assert.equal(half.approval.secretary_signed, false);
  assert.deepEqual(half.approval.pending_signatures, ['دبیر جلسه']);
  assert.match(exportMinutesMarkdown(half), /\*\*امضای باقی‌مانده:\*\* دبیر جلسه/);
  assert.match(exportMinutesMarkdown(half), /مریم احمدی ✓/);

  // fully signed: no pending line, both cells ticked
  const signed = doc({
    chair: 'مریم احمدی',
    secretary: 'حسین موسوی',
    approval: { chair_name: 'مریم احمدی', secretary_name: 'حسین موسوی', approved_at: '2026-03-21T10:00:00.000Z' },
  });
  assert.deepEqual(signed.approval.pending_signatures, []);
  const signedMd = exportMinutesMarkdown(signed);
  assert.doesNotMatch(signedMd, /امضای باقی‌مانده/);
  assert.doesNotMatch(signedMd, /امضا نکرده/);
  assert.equal((signedMd.match(/✓/g) || []).length, 2);
});

test('html is RTL, print-ready and escapes injected markup', () => {
  const d = doc({ meeting: { ...base, title: 'تزریق <img src=x onerror=alert(1)> «تست»' } });
  const html = exportMinutesHtml(d);
  assert.match(html, /<html lang="fa" dir="rtl">/);
  assert.match(html, /@page \{ size: A4/);
  assert.match(html, /dir="rtl"/);
  assert.ok(!html.includes('<img src=x'), 'raw markup must never reach the document');
  assert.ok(html.includes('&lt;img src=x'));
  assert.match(html, /صورت‌جلسه —/);
  assert.match(html, /Vazirmatn/);
  for (const heading of ['مشخصات جلسه', 'حاضرین و غایبین', 'تصمیم‌ها', 'اقدامات', 'تأیید و امضا']) {
    assert.ok(html.includes(heading), heading);
  }
});

test('a hostile document number is sanitised before it becomes a filename', () => {
  const evil = doc({ documentNo: '../../etc/passwd' });
  assert.doesNotMatch(evil.document_no, /\.\.|\//);
  const names = [...readZipEntries(exportMinutesBundleZip(evil, {})).keys()];
  for (const name of names) {
    assert.ok(!name.startsWith('/') && !name.includes('..'), `unsafe member ${name}`);
  }
  const unicode = doc({ documentNo: 'صورت‌جلسهٔ شماره ۱' });
  assert.doesNotMatch(unicode.document_no, /[\u0600-\u06FF]/);
});

test('zip writer stores entries with real CRCs and refuses path traversal', () => {
  const check = new TextEncoder().encode('123456789');
  assert.equal(crc32(check), 0xcbf4_3926);
  assert.equal(crc32(check), zlib.crc32(check) >>> 0);
  assert.equal(crc32(new Uint8Array(0)), 0);

  const entries = [
    { name: 'a.txt', data: new TextEncoder().encode('hello') },
    { name: 'dir/b.txt', data: new TextEncoder().encode('world') },
  ];
  const bytes = buildZip(entries);
  assert.equal(new DataView(bytes.buffer).getUint32(0, true), 0x0403_4b50);
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 22, true), 0x0605_4b50);
  const read = readZipEntries(bytes);
  assert.deepEqual([...read.keys()], ['a.txt', 'dir/b.txt']);
  assert.equal(new TextDecoder().decode(read.get('a.txt')), 'hello');
  assert.throws(() => buildZip([{ name: '../evil.txt', data: new Uint8Array(1) }]), /relative POSIX path/);
  assert.throws(() => buildZip([{ name: 'a/../../evil.txt', data: new Uint8Array(1) }]), /relative POSIX path/);
  assert.throws(() => buildZip([{ name: 'C:\\evil.txt', data: new Uint8Array(1) }]), /relative POSIX path/);
  assert.throws(() => buildZip([{ name: 'a\\b.txt', data: new Uint8Array(1) }]), /relative POSIX path/);
});

test('docx is a real OOXML package: parts, RTL markup and table grids', () => {
  const bytes = exportMinutesDocx(doc());
  const parts = readZipEntries(bytes);
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/document.xml',
    'word/_rels/document.xml.rels',
    'word/styles.xml',
    'docProps/core.xml',
  ]) {
    assert.ok(parts.has(name), `missing part ${name}`);
  }
  const text = (name) => new TextDecoder().decode(parts.get(name));
  const document = text('word/document.xml');
  assert.match(document, /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>/);
  assert.match(document, /xmlns:w="http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main"/);
  assert.ok(document.includes('<w:bidi/>'), 'paragraphs must be right-to-left');
  assert.ok(document.includes('<w:rtl/>'), 'runs must be flagged right-to-left');
  assert.ok(document.includes('<w:bidiVisual/>'), 'tables must mirror their order');
  assert.ok(document.includes('<w:tblGrid>'), 'tables need a grid or Word rejects them');
  assert.ok(document.includes('<w:sectPr>'));
  // every table must put tblGrid between tblPr and the first row
  for (const tbl of document.split('<w:tbl>').slice(1)) {
    const body = tbl.split('</w:tbl>')[0];
    assert.ok(body.indexOf('<w:tblPr>') < body.indexOf('<w:tblGrid>'), 'tblPr before tblGrid');
    assert.ok(body.indexOf('<w:tblGrid>') < body.indexOf('<w:tr>'), 'tblGrid before rows');
  }
  // CT_PPr order: pStyle → shd → spacing → bidi
  for (const pPr of document.split('<w:pPr>').slice(1)) {
    const body = pPr.split('</w:pPr>')[0];
    const bidiAt = body.indexOf('<w:bidi/>');
    assert.ok(bidiAt > -1);
    const spacingAt = body.indexOf('<w:spacing');
    if (spacingAt > -1) assert.ok(spacingAt < bidiAt, 'spacing before bidi');
    const shdAt = body.indexOf('<w:shd');
    if (shdAt > -1 && spacingAt > -1) assert.ok(shdAt < spacingAt, 'shd before spacing');
  }
  // CT_RPr order: b → color → sz → rtl
  for (const rPr of document.split('<w:rPr>').slice(1)) {
    const body = rPr.split('</w:rPr>')[0];
    const rtlAt = body.indexOf('<w:rtl/>');
    assert.ok(rtlAt > -1, 'runs need rtl');
    const szAt = body.indexOf('<w:sz ');
    if (szAt > -1) assert.ok(szAt < rtlAt, 'sz before rtl');
  }
  assert.match(text('docProps/core.xml'), /<dc:creator>Meeting Intel<\/dc:creator>/);
  assert.match(text('[Content_Types].xml'), /wordprocessingml\.document\.main\+xml/);
});

test('docx export is deterministic for identical input', () => {
  const a = exportMinutesDocx(doc());
  const b = exportMinutesDocx(doc());
  assert.deepEqual([...a], [...b]);
  assert.notDeepEqual([...a], [...exportMinutesDocx(doc({ meeting: { ...base, title: 'عنوان دیگر' } }))]);
});

test('the bundle zip carries minutes, transcript, captions and a manifest', () => {
  const d = doc();
  const md = exportMinutesMarkdown(d);
  const html = exportMinutesHtml(d);
  const docx = exportMinutesDocx(d);
  const zip = exportMinutesBundleZip(d, {
    markdown: md,
    html,
    docx,
    json: JSON.stringify({ ok: true }),
    srt: '1\n00:00:00,000 --> 00:00:01,000\nx',
    actionsCsv: 'id,description',
  });
  const parts = readZipEntries(zip);
  const names = [...parts.keys()];
  assert.ok(names.includes('manifest.json'));
  assert.ok(names.includes('README.txt'));
  assert.ok(names.some((n) => n.endsWith('-minutes.md')));
  assert.ok(names.some((n) => n.endsWith('-minutes.html')));
  assert.ok(names.some((n) => n.endsWith('-minutes.docx')));
  assert.ok(names.some((n) => n.endsWith('-minutes.json')));
  assert.ok(names.some((n) => n.endsWith('.srt')));
  assert.ok(names.some((n) => n.endsWith('-actions.csv')));
  for (const name of names) {
    assert.doesNotMatch(name, /[\u0600-\u06FF]/, `filename must stay ASCII: ${name}`);
    assert.ok(!name.startsWith('/'));
  }
  const manifest = JSON.parse(new TextDecoder().decode(parts.get('manifest.json')));
  assert.equal(manifest.document_no, d.document_no);
  assert.equal(manifest.language, 'fa');
  assert.equal(manifest.direction, 'rtl');
  assert.deepEqual(manifest.warnings, d.qa);
  assert.equal(manifest.files.length, names.length - 2, 'manifest lists every payload file');
  const readme = new TextDecoder().decode(parts.get('README.txt'));
  assert.match(readme, /Save as PDF/);
  // the docx inside the bundle must be byte-identical to the standalone export
  const inside = parts.get(names.find((n) => n.endsWith('-minutes.docx')));
  assert.deepEqual([...inside], [...docx]);
});
