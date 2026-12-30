import { MISSING, UNSIGNED_SUFFIX, formatPersianDuration, toFaDigits, type MinutesDocument } from './minutes.js';

/**
 * Section ۱۱ cell text. A name printed because that person chairs the meeting must not look like a
 * completed signature, so an outstanding slot is labelled explicitly.
 */
function signCell(name: string, signed: boolean): string {
  if (signed) return `${name} ✓`;
  if (name === MISSING) return MISSING;
  return `${name}${UNSIGNED_SUFFIX}`;
}
import { buildZip, type ZipEntryLike } from './zip.js';

export type { ZipEntryLike };

/* ------------------------------------------------------------------ Markdown */

export function exportMinutesMarkdown(doc: MinutesDocument): string {
  const rows: string[] = [];
  rows.push(`# صورت‌جلسه — ${doc.subject}`);
  rows.push('');
  rows.push(
    `**شماره:** ${doc.document_no_fa} · **شناسهٔ فایل:** ${doc.document_no} · **طبقه‌بندی:** ${doc.classification} · **قالب:** ${doc.template_version}`,
  );
  rows.push('');
  rows.push('## ۱. مشخصات جلسه');
  rows.push('');
  rows.push('| بند | مقدار |');
  rows.push('|:--|:--|');
  rows.push(`| موضوع | ${doc.subject} |`);
  rows.push(`| تاریخ | ${doc.dates.jalali_long} (${doc.dates.weekday}) |`);
  rows.push(`| تاریخ میلادی | ${doc.dates.gregorian} |`);
  rows.push(`| ساعت | ${doc.dates.start_time} تا ${doc.dates.end_time} (${doc.dates.timezone_local}) |`);
  rows.push(`| مدت | ${doc.dates.duration} |`);
  rows.push(`| منطقهٔ زمانی | ${doc.dates.timezone} |`);
  rows.push(`| محل / بستر | ${doc.location} |`);
  rows.push(`| رئیس جلسه | ${doc.chair} |`);
  rows.push(`| دبیر جلسه | ${doc.secretary} |`);
  rows.push('');
  rows.push('## ۲. حاضرین و غایبین');
  rows.push('');
  if (doc.roster.present.length === 0 && doc.roster.unconfirmed.length === 0) rows.push(`- ${MISSING}`);
  for (const person of doc.roster.present) rows.push(`- ${person.name} — ${person.role}`);
  for (const person of doc.roster.unconfirmed) rows.push(`- ${person.name} — ${person.role} (هویت تأییدنشده)`);
  if (doc.roster.absent.length) {
    rows.push('');
    rows.push('**غایبین:**');
    for (const person of doc.roster.absent) rows.push(`- ${person.name} — ${person.role}`);
  }
  rows.push('');
  rows.push('## ۳. وضعیت ضبط و کیفیت صوت');
  rows.push('');
  rows.push('| بند | مقدار |');
  rows.push('|:--|:--|');
  rows.push(`| دستگاه ورودی | ${doc.audio.device} |`);
  rows.push(`| قالب ضبط | ${doc.audio.format} |`);
  rows.push(`| سطح ورودی | ${doc.audio.input_level} |`);
  rows.push(`| پوشش ضبط | ${doc.audio.coverage} |`);
  rows.push(`| فاصله‌ها | ${toFaDigits(doc.audio.gaps.length)} مورد |`);
  rows.push(`| سکوت ثبت‌شده | ${doc.audio.silent} |`);
  rows.push(`| نمونهٔ کلیپ‌شده | ${doc.audio.clipped} |`);
  rows.push(`| موتور تبدیل گفتار | ${doc.audio.model} |`);
  if (doc.audio.gaps.length) {
    rows.push('');
    rows.push('| شروع | مدت | دلیل |');
    rows.push('|:--|:--|:--|');
    for (const gap of doc.audio.gaps) rows.push(`| ${gap.at} | ${gap.length} | ${gap.reason} |`);
  }
  if (doc.agenda.length) {
    rows.push('');
    rows.push('## ۴. دستور جلسه');
    rows.push('');
    doc.agenda.forEach((item, index) => {
      rows.push(`${index + 1}. ${item.title}${item.at ? ` _(زمان ${item.at})_` : ''}${item.decided ? ` — ${item.decided}` : ''}`);
    });
  }
  rows.push('');
  rows.push('## ۵. خلاصهٔ جلسه');
  rows.push('');
  rows.push(doc.summary);
  if (doc.summary_source === 'extractive') {
    rows.push('');
    rows.push('> خلاصه استخراجی است (خروجی مدل در دسترس نبود) و باید با متن جلسه تطبیق داده شود.');
  }
  if (doc.key_points.length) {
    rows.push('');
    rows.push('### نکات کلیدی');
    for (const point of doc.key_points) {
      rows.push(`- ${point.text}${point.at ? ` _(${point.at})_` : ''}`);
    }
  }
  rows.push('');
  rows.push('## ۶. تصمیم‌ها');
  rows.push('');
  if (doc.decisions.length === 0) rows.push(`- ${MISSING}`);
  for (const decision of doc.decisions) {
    const refs = [
      decision.at && `زمان ${decision.at}`,
      decision.evidence && `مرجع ${decision.evidence}`,
      decision.vote && `رأی: ${decision.vote}`,
    ]
      .filter(Boolean)
      .join(' · ');
    rows.push(`- ${decision.text}${refs ? ` _(${refs})_` : ''}`);
  }
  rows.push('');
  rows.push('## ۷. اقدامات');
  rows.push('');
  if (doc.actions.length === 0) rows.push(`- ${MISSING}`);
  else {
    rows.push('| # | اقدام | مسئول | مهلت | وضعیت | راستی‌آزمایی |');
    rows.push('|:--|:--|:--|:--|:--|:--|');
    for (const action of doc.actions) {
      rows.push(
        `| ${action.no} | ${action.title} | ${action.owner} | ${action.due}${action.due_raw !== MISSING ? ` (${action.due_raw})` : ''} | ${action.status} | ${action.verification} |`,
      );
    }
  }
  rows.push('');
  rows.push('## ۸. ریسک‌ها و موانع');
  rows.push('');
  if (doc.risks.length === 0) rows.push(`- ${MISSING}`);
  for (const risk of doc.risks) rows.push(`- ${risk}`);
  rows.push('');
  rows.push('## ۹. جلسهٔ بعد');
  rows.push('');
  rows.push(`- زمان: ${doc.next.when}`);
  rows.push(`- دستور دنبال‌گیری: ${doc.next.topic}`);
  rows.push('');
  rows.push('## ۱۰. کیفیت داده و هشدارها');
  rows.push('');
  if (doc.qa.length === 0) rows.push('- هشداری ثبت نشد.');
  for (const note of doc.qa) rows.push(`- ${note}`);
  rows.push('');
  rows.push('## ۱۱. تأیید و امضا');
  rows.push('');
  rows.push('| رئیس جلسه | دبیر جلسه | تاریخ تأیید |');
  rows.push('|:--|:--|:--|');
  rows.push(`| ${signCell(doc.approval.chair_name, doc.approval.chair_signed)} | ${signCell(doc.approval.secretary_name, doc.approval.secretary_signed)} | ${doc.approval.approved_at} |`);
  if (doc.approval.pending_signatures.length) {
    rows.push('');
    rows.push(`**امضای باقی‌مانده:** ${doc.approval.pending_signatures.join('، ')}`);
  }
  rows.push('');
  rows.push('امضای رئیس جلسه: ───────────────  ·  امضای دبیر جلسه: ───────────────');
  rows.push('');
  rows.push('## پیوست');
  rows.push('');
  rows.push(
    `- قطعه‌ها: ${toFaDigits(doc.appendix.stats.segments)} · واژه‌ها: ${toFaDigits(doc.appendix.stats.words)} · گویندگان: ${toFaDigits(doc.appendix.stats.speakers)}`,
  );
  if (doc.appendix.speakers.length) {
    rows.push('- سهم گویندگان:');
    for (const speaker of doc.appendix.speakers) {
      rows.push(`  - ${speaker.label}: ${toFaDigits(speaker.turns)} نوبت، ${formatPersianDuration(speaker.spoke_ms)}`);
    }
  }
  if (doc.appendix.files.length) {
    rows.push('- فایل‌های بسته:');
    for (const file of doc.appendix.files) rows.push(`  - ${file}`);
  }
  rows.push('');
  for (const note of doc.footnotes) rows.push(`> ${note}`);
  rows.push('');
  rows.push(`_تولید خودکار: ${doc.generated_at} · زبان: فارسی · جهت: راست‌به‌چپ_`);
  return rows.join('\n');
}

/* ---------------------------------------------------------------------- HTML */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function table(headers: string[], rows: string[][]): string {
  return `<table><thead><tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

function list(items: string[]): string {
  return items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '';
}

const MINUTES_CSS = `
  @page { size: A4; margin: 18mm 16mm; }
  :root { --ink:#101725; --muted:#5b6577; --line:#d7dce6; --accent:#0f766e; }
  * { box-sizing: border-box; }
  body { margin:0; background:#eef1f6; color:var(--ink); font-family:"Vazirmatn","IRANSans","Segoe UI",Tahoma,sans-serif; font-size:13.5px; line-height:1.95; }
  .sheet { background:#fff; max-width:860px; margin:24px auto; padding:34px 40px 46px; border-radius:14px; box-shadow:0 18px 48px rgba(16,23,37,.12); }
  header.doc { display:flex; justify-content:space-between; gap:18px; align-items:flex-start; border-bottom:2px solid var(--accent); padding-bottom:14px; }
  .kicker { font-size:11px; color:var(--muted); letter-spacing:.3px; }
  h1 { font-size:22px; margin:6px 0 4px; }
  h2 { font-size:15px; margin:0 0 10px; color:var(--accent); border-inline-start:4px solid var(--accent); padding-inline-start:10px; }
  h3 { font-size:13px; margin:14px 0 6px; }
  section { margin:22px 0; break-inside:avoid; }
  table { width:100%; border-collapse:collapse; font-size:12.6px; margin-top:6px; }
  th, td { border:1px solid var(--line); padding:7px 9px; text-align:right; vertical-align:top; }
  th { background:#f6f8fb; font-weight:600; white-space:nowrap; }
  ul { margin:0; padding-inline-start:22px; }
  li { margin:5px 0; }
  .summary { background:#f7fbfa; border:1px solid #d9ece8; border-radius:10px; padding:14px 16px; }
  .missing { color:var(--muted); font-style:italic; margin:0; }
  .warn { background:#fff8ed; border:1px solid #f2dfbe; border-radius:10px; padding:10px 14px; }
  .sign { display:flex; gap:24px; margin-top:18px; }
  .sign div { flex:1; border-top:1px dashed var(--line); padding-top:8px; color:var(--muted); font-size:12px; }
  footer { margin-top:26px; border-top:1px solid var(--line); padding-top:12px; color:var(--muted); font-size:11.5px; }
  @media print { body { background:#fff; } .sheet { box-shadow:none; margin:0; max-width:none; padding:0; } }
`;

/** Print-ready RTL HTML: the browser's own PDF engine keeps Persian shaping correct. */
export function exportMinutesHtml(doc: MinutesDocument): string {
  const roster = doc.roster.present.concat(doc.roster.unconfirmed);
  const identification = table(
    ['بند', 'مقدار'],
    [
      ['موضوع', doc.subject],
      ['تاریخ', doc.dates.jalali_long],
      ['روز', doc.dates.weekday],
      ['تاریخ میلادی', doc.dates.gregorian],
      ['ساعت', `${doc.dates.start_time} تا ${doc.dates.end_time}`],
      ['مدت', doc.dates.duration],
      ['منطقهٔ زمانی', `${doc.dates.timezone} (${doc.dates.timezone_local})`],
      ['محل / بستر', doc.location],
      ['رئیس جلسه', doc.chair],
      ['دبیر جلسه', doc.secretary],
      ['شمارهٔ سند', doc.document_no_fa],
      ['درجهٔ محرمانگی', doc.classification],
    ],
  );
  const attendance = roster.length
    ? table(
        ['نام', 'نقش', 'وضعیت'],
        roster.map((p) => [p.name, p.role, p.confirmed ? 'حاضر' : 'هویت تأییدنشده']),
      ) + (doc.roster.absent.length ? `<h3>غایبین</h3>${list(doc.roster.absent.map((p) => `${p.name} — ${p.role}`))}` : '')
    : `<p class="missing">${MISSING}</p>`;
  const audioBlock =
    table(
      ['بند', 'مقدار'],
      [
        ['دستگاه ورودی', doc.audio.device],
        ['قالب ضبط', doc.audio.format],
        ['سطح ورودی', doc.audio.input_level],
        ['پوشش ضبط', doc.audio.coverage],
        ['فاصله‌ها', toFaDigits(doc.audio.gaps.length)],
        ['سکوت ثبت‌شده', doc.audio.silent],
        ['نمونهٔ کلیپ‌شده', doc.audio.clipped],
        ['موتور تبدیل گفتار', doc.audio.model],
      ],
    ) +
    (doc.audio.gaps.length
      ? table(
          ['شروع', 'مدت', 'دلیل'],
          doc.audio.gaps.map((gap) => [gap.at, gap.length, gap.reason]),
        )
      : '');
  const agenda = doc.agenda.length
    ? list(doc.agenda.map((item) => `${item.title}${item.at ? ` (زمان ${item.at})` : ''}${item.decided ? ` — ${item.decided}` : ''}`))
    : `<p class="missing">${MISSING}</p>`;
  const decisions = doc.decisions.length
    ? list(
        doc.decisions.map(
          (item) => `${item.text}${item.at ? ` (زمان ${item.at})` : ''}${item.vote ? ` — رأی: ${item.vote}` : ''}`,
        ),
      )
    : `<p class="missing">${MISSING}</p>`;
  const actions = doc.actions.length
    ? table(
        ['#', 'اقدام', 'مسئول', 'مهلت', 'وضعیت', 'راستی‌آزمایی'],
        doc.actions.map((a) => [
          a.no,
          a.title,
          a.owner,
          `${a.due}${a.due_raw !== MISSING ? ` (${a.due_raw})` : ''}`,
          a.status,
          a.verification,
        ]),
      )
    : `<p class="missing">${MISSING}</p>`;
  const risks = doc.risks.length ? list(doc.risks) : `<p class="missing">${MISSING}</p>`;
  const points = doc.key_points.length
    ? `<h3>نکات کلیدی</h3>${list(doc.key_points.map((k) => `${k.text}${k.at ? ` (${k.at})` : ''}`))}`
    : '';
  const speakerTable = doc.appendix.speakers.length
    ? table(
        ['گوینده', 'نوبت‌ها', 'زمان صحبت', 'نگاشت'],
        doc.appendix.speakers.map((s) => [
          s.label,
          toFaDigits(s.turns),
          formatPersianDuration(s.spoke_ms),
          s.mapped,
        ]),
      )
    : `<p class="missing">${MISSING}</p>`;
  const transcript = doc.appendix.transcript_rows.length
    ? table(
        ['زمان', 'گوینده', 'متن'],
        doc.appendix.transcript_rows.map((row) => [row.at, row.speaker, row.text]),
      )
    : `<p class="missing">${MISSING}</p>`;

  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="generator" content="Meeting Intel minutes ${doc.template_version}" />
<title>صورت‌جلسه — ${escapeHtml(doc.subject)}</title>
<style>${MINUTES_CSS}</style>
</head>
<body>
<main class="sheet">
  <header class="doc">
    <div>
      <div class="kicker">صورت‌جلسه · Meeting Intel · قالب ${escapeHtml(doc.template_version)}</div>
      <h1>${escapeHtml(doc.subject)}</h1>
      <div class="kicker">شمارهٔ ${escapeHtml(doc.document_no_fa)} · ${escapeHtml(doc.classification)} · ${escapeHtml(doc.dates.jalali_long)}</div>
    </div>
    <div class="kicker">${escapeHtml(doc.dates.start_time)}<br />تا ${escapeHtml(doc.dates.end_time)}</div>
  </header>
  <section><h2>۱. مشخصات جلسه</h2>${identification}</section>
  <section><h2>۲. حاضرین و غایبین</h2>${attendance}</section>
  <section><h2>۳. وضعیت ضبط و کیفیت صوت</h2>${audioBlock}</section>
  <section><h2>۴. دستور جلسه</h2>${agenda}</section>
  <section><h2>۵. خلاصهٔ جلسه</h2><div class="summary"><p>${escapeHtml(doc.summary)}</p>${
    doc.summary_source === 'extractive'
      ? '<p class="missing">خلاصه استخراجی است (خروجی مدل در دسترس نبود).</p>'
      : ''
  }</div>${points}</section>
  <section><h2>۶. تصمیم‌ها</h2>${decisions}</section>
  <section><h2>۷. اقدامات</h2>${actions}</section>
  <section><h2>۸. ریسک‌ها و موانع</h2>${risks}</section>
  <section><h2>۹. جلسهٔ بعد</h2><p>زمان: ${escapeHtml(doc.next.when)}<br />دستور دنبال‌گیری: ${escapeHtml(doc.next.topic)}</p></section>
  <section><h2>۱۰. کیفیت داده و هشدارها</h2><div class="warn">${list(doc.qa.length ? doc.qa : ['هشداری ثبت نشد.'])}</div></section>
  <section><h2>۱۱. تأیید و امضا</h2>${table(
    ['رئیس جلسه', 'دبیر جلسه', 'تاریخ تأیید'],
    [
      [
        signCell(doc.approval.chair_name, doc.approval.chair_signed),
        signCell(doc.approval.secretary_name, doc.approval.secretary_signed),
        doc.approval.approved_at,
      ],
    ],
  )}${
    doc.approval.pending_signatures.length
      ? `<p class="missing">امضای باقی‌مانده: ${escapeHtml(doc.approval.pending_signatures.join('، '))}</p>`
      : ''
  }<div class="sign"><div>امضای رئیس جلسه</div><div>امضای دبیر جلسه</div></div></section>
  <section><h2>پیوست الف — نقشهٔ گویندگان</h2>${speakerTable}</section>
  <section><h2>پیوست ب — نمای ترنسکریپت</h2>${transcript}</section>
  <footer>
    ${escapeHtml(doc.footnotes.join(' '))}<br />
    تولید خودکار: ${escapeHtml(doc.generated_at)} · قطعه‌ها: ${toFaDigits(doc.appendix.stats.segments)} · واژه‌ها: ${toFaDigits(
      doc.appendix.stats.words,
    )} · گویندگان: ${toFaDigits(doc.appendix.stats.speakers)}
  </footer>
</main>
</body>
</html>`;
}

/* ------------------------------------------------------------------ DOCX */

function xmlEscape(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (code < 32 && code !== 9 && code !== 10 && code !== 13) out += '';
    else out += ch;
  }
  return out;
}

/** Run properties follow the ECMA-376 CT_RPr order (b → color → sz → rtl); Word rejects
 * schema-order violations, and we cannot open Word in this sandbox, so the order is asserted
 * by a structure test instead. */
function run(text: string, opts: { bold?: boolean; size?: number; color?: string } = {}): string {
  const props: string[] = [];
  if (opts.bold) props.push('<w:b/>');
  if (opts.color) props.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.size) props.push(`<w:sz w:val="${opts.size * 2}"/><w:szCs w:val="${opts.size * 2}"/>`);
  props.push('<w:rtl/>');
  return `<w:r><w:rPr>${props.join('')}</w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}

function paragraph(
  text: string,
  opts: {
    bold?: boolean;
    size?: number;
    color?: string;
    heading?: boolean;
    spacing?: number;
    shading?: string;
  } = {},
): string {
  const props: string[] = [];
  if (opts.heading) props.push('<w:pStyle w:val="Heading1"/>');
  // CT_PPrBase order: pStyle → shd → spacing → … → bidi (immediately before rPr).
  if (opts.shading) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${opts.shading}"/>`);
  props.push(`<w:spacing w:before="${opts.spacing ?? 120}" w:after="60" w:line="300" w:lineRule="auto"/>`);
  props.push('<w:bidi/>');
  return `<w:p><w:pPr>${props.join('')}</w:pPr>${run(text, opts)}</w:p>`;
}

function docxTable(headers: string[], rows: string[][]): string {
  const cellBody = (text: string, header: boolean) =>
    `${paragraph(text, {
      bold: header,
      size: 10,
      spacing: 40,
      ...(header ? { shading: 'EEF2F7' } : {}),
    })}`;
  // CT_Tbl requires the order tblPr -> tblGrid -> rows. Without <w:tblGrid> Word/LibreOffice
  // reject the table (python-docx raises InvalidXmlError), and the grid is also where the
  // column widths live: A4 portrait with our margins leaves ~10 010 twips.
  const total = 10_010;
  const widths = headers.map(() => Math.floor(total / headers.length));
  widths[widths.length - 1] += total - widths.reduce((a, b) => a + b, 0);
  const grid = `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const cells = (values: string[], header: boolean) =>
    `<w:tr>${values
      .map((value, index) => `<w:tc><w:tcPr><w:tcW w:w="${widths[index]}" w:type="dxa"/></w:tcPr>${cellBody(value, header)}</w:tc>`)
      .join('')}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:bidiVisual/>` +
    `<w:tblW w:w="${total}" w:type="dxa"/><w:tblBorders>` +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="C9D2DE"/>`)
      .join('') +
    `</w:tblBorders></w:tblPr>${grid}${cells(headers, true)}${rows.map((row) => cells(row, false)).join('')}</w:tbl>`
  );
}

function coreXml(doc: MinutesDocument): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>صورت‌جلسه — ${xmlEscape(doc.subject)}</dc:title>
<dc:subject>${xmlEscape(doc.document_no)}</dc:subject>
<dc:creator>Meeting Intel</dc:creator>
<cp:keywords>${xmlEscape(`minutes,fa,rtl,${doc.classification}`)}</cp:keywords>
<dc:description>قالب صورت‌جلسه ${doc.template_version}</dc:description>
<dcterms:created xsi:type="dcterms:W3CDTF">${doc.generated_at}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${doc.generated_at}</dcterms:modified>
</cp:coreProperties>`;
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>Meeting Intel</Application>
<DocSecurity>0</DocSecurity>
<Language>fa-IR</Language>
<Rtl>1</Rtl>
</Properties>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Tahoma" w:hAnsi="Tahoma" w:cs="Tahoma"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:rtl/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:bidi/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="0"/><w:bidi/></w:pPr><w:rPr><w:b/><w:color w:val="0F766E"/><w:sz w:val="26"/><w:szCs w:val="26"/><w:rtl/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="C9D2DE"/><w:left w:val="single" w:sz="4" w:space="0" w:color="C9D2DE"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="C9D2DE"/><w:right w:val="single" w:sz="4" w:space="0" w:color="C9D2DE"/></w:tblBorders></w:tblPr></w:style>
</w:styles>`;

/** Real Office Open XML document, right-to-left, no dependency. */
export function exportMinutesDocx(doc: MinutesDocument): Uint8Array {
  const body: string[] = [];
  body.push(paragraph(`صورت‌جلسه — ${doc.subject}`, { bold: true, size: 20, heading: true }));
  body.push(paragraph(`شمارهٔ ${doc.document_no_fa} · ${doc.classification} · قالب ${doc.template_version}`, { size: 9, color: '5B6577' }));
  body.push(paragraph('۱. مشخصات جلسه', { bold: true, size: 12 }));
  body.push(
    docxTable(
      ['بند', 'مقدار'],
      [
        ['موضوع', doc.subject],
        ['تاریخ', doc.dates.jalali_long],
        ['روز', doc.dates.weekday],
        ['تاریخ میلادی', doc.dates.gregorian],
        ['ساعت', `${doc.dates.start_time} تا ${doc.dates.end_time}`],
        ['مدت', doc.dates.duration],
        ['منطقهٔ زمانی', doc.dates.timezone],
        ['محل / بستر', doc.location],
        ['رئیس جلسه', doc.chair],
        ['دبیر جلسه', doc.secretary],
      ],
    ),
  );
  body.push(paragraph('۲. حاضرین و غایبین', { bold: true, size: 12 }));
  const roster = doc.roster.present.concat(doc.roster.unconfirmed);
  body.push(
    roster.length
      ? docxTable(
          ['نام', 'نقش', 'وضعیت'],
          roster.map((p) => [p.name, p.role, p.confirmed ? 'حاضر' : 'هویت تأییدنشده']),
        )
      : paragraph(MISSING),
  );
  if (doc.roster.absent.length) {
    body.push(paragraph(`غایبین: ${doc.roster.absent.map((p) => p.name).join('، ')}`, { size: 10 }));
  }
  body.push(paragraph('۳. وضعیت ضبط و کیفیت صوت', { bold: true, size: 12 }));
  body.push(
    docxTable(
      ['بند', 'مقدار'],
      [
        ['دستگاه ورودی', doc.audio.device],
        ['قالب ضبط', doc.audio.format],
        ['سطح ورودی', doc.audio.input_level],
        ['پوشش ضبط', doc.audio.coverage],
        ['فاصله‌ها', toFaDigits(doc.audio.gaps.length)],
        ['سکوت ثبت‌شده', doc.audio.silent],
        ['نمونهٔ کلیپ‌شده', doc.audio.clipped],
        ['موتور تبدیل گفتار', doc.audio.model],
      ],
    ),
  );
  if (doc.audio.gaps.length) {
    body.push(
      docxTable(
        ['شروع', 'مدت', 'دلیل'],
        doc.audio.gaps.map((gap) => [gap.at, gap.length, gap.reason]),
      ),
    );
  }
  if (doc.agenda.length) {
    body.push(paragraph('۴. دستور جلسه', { bold: true, size: 12 }));
    for (const item of doc.agenda) {
      body.push(paragraph(`${item.title}${item.at ? ` (زمان ${item.at})` : ''}`, { size: 10 }));
    }
  }
  body.push(paragraph('۵. خلاصهٔ جلسه', { bold: true, size: 12 }));
  body.push(paragraph(doc.summary, { size: 10 }));
  if (doc.summary_source === 'extractive') {
    body.push(paragraph('خلاصه استخراجی است (خروجی مدل در دسترس نبود).', { size: 9, color: '8A5A00' }));
  }
  if (doc.key_points.length) {
    body.push(paragraph('نکات کلیدی', { bold: true, size: 10 }));
    for (const point of doc.key_points) {
      body.push(paragraph(`• ${point.text}${point.at ? ` (${point.at})` : ''}`, { size: 10 }));
    }
  }
  body.push(paragraph('۶. تصمیم‌ها', { bold: true, size: 12 }));
  body.push(
    doc.decisions.length
      ? docxTable(
          ['#', 'تصمیم', 'زمان', 'رأی'],
          doc.decisions.map((d) => [d.no, d.text, d.at || '—', d.vote || '—']),
        )
      : paragraph(MISSING),
  );
  body.push(paragraph('۷. اقدامات', { bold: true, size: 12 }));
  body.push(
    doc.actions.length
      ? docxTable(
          ['#', 'اقدام', 'مسئول', 'مهلت', 'وضعیت', 'راستی‌آزمایی'],
          doc.actions.map((a) => [a.no, a.title, a.owner, a.due, a.status, a.verification]),
        )
      : paragraph(MISSING),
  );
  body.push(paragraph('۸. ریسک‌ها و موانع', { bold: true, size: 12 }));
  body.push(doc.risks.length ? docxTable(['ریسک'], doc.risks.map((r) => [r])) : paragraph(MISSING));
  body.push(paragraph('۹. جلسهٔ بعد', { bold: true, size: 12 }));
  body.push(paragraph(`زمان: ${doc.next.when} · دستور: ${doc.next.topic}`, { size: 10 }));
  body.push(paragraph('۱۰. کیفیت داده و هشدارها', { bold: true, size: 12 }));
  body.push(docxTable(['هشدار'], (doc.qa.length ? doc.qa : ['هشداری ثبت نشد.']).map((q) => [q])));
  body.push(paragraph('۱۱. تأیید و امضا', { bold: true, size: 12 }));
  body.push(
    docxTable(
      ['رئیس جلسه', 'دبیر جلسه', 'تاریخ تأیید'],
      [
        [
          signCell(doc.approval.chair_name, doc.approval.chair_signed),
          signCell(doc.approval.secretary_name, doc.approval.secretary_signed),
          doc.approval.approved_at,
        ],
      ],
    ),
  );
  if (doc.approval.pending_signatures.length) {
    body.push(paragraph(`امضای باقی‌مانده: ${doc.approval.pending_signatures.join('، ')}`, { size: 10 }));
  }
  body.push(paragraph('امضای رئیس جلسه: ───────────────────   امضای دبیر جلسه: ───────────────────', { size: 10 }));
  body.push(paragraph('پیوست — نقشهٔ گویندگان و نمای ترنسکریپت', { bold: true, size: 12 }));
  body.push(
    doc.appendix.speakers.length
      ? docxTable(
          ['گوینده', 'نوبت‌ها', 'زمان صحبت'],
          doc.appendix.speakers.map((s) => [s.label, toFaDigits(s.turns), formatPersianDuration(s.spoke_ms)]),
        )
      : paragraph(MISSING),
  );
  for (const note of doc.footnotes) body.push(paragraph(note, { size: 9, color: '5B6577' }));
  body.push(paragraph(`تولید خودکار: ${doc.generated_at}`, { size: 9, color: '5B6577' }));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1021" w:right="907" w:bottom="1021" w:left="907" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:num="1" w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>`;

  const encoder = new TextEncoder();
  const entries: ZipEntryLike[] = [
    { name: '[Content_Types].xml', data: encoder.encode(CONTENT_TYPES) },
    { name: '_rels/.rels', data: encoder.encode(ROOT_RELS) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(DOC_RELS) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(STYLES_XML) },
    { name: 'docProps/core.xml', data: encoder.encode(coreXml(doc)) },
    { name: 'docProps/app.xml', data: encoder.encode(APP_XML) },
  ];
  return buildZip(entries);
}

export interface MinutesBundleParts {
  markdown?: string;
  html?: string;
  json?: string;
  transcriptTxt?: string;
  transcriptMarkdown?: string;
  srt?: string;
  vtt?: string;
  actionsCsv?: string;
  docx?: Uint8Array;
}

/** The ZIP deliverable: every artefact plus a manifest that describes them. */
export function exportMinutesBundleZip(doc: MinutesDocument, parts: MinutesBundleParts = {}): Uint8Array {
  const encoder = new TextEncoder();
  const base = `${doc.document_no}`;
  const entries: ZipEntryLike[] = [];
  const manifestFiles: { name: string; kind: string; bytes: number }[] = [];

  const add = (name: string, kind: string, data: Uint8Array) => {
    entries.push({ name, data });
    manifestFiles.push({ name, kind, bytes: data.length });
  };

  const markdown = parts.markdown ?? exportMinutesMarkdown(doc);
  add(`${base}-minutes.md`, 'صورت‌جلسه (Markdown)', encoder.encode(markdown));
  const html = parts.html ?? exportMinutesHtml(doc);
  add(`${base}-minutes.html`, 'صورت‌جلسه (HTML قابل چاپ به PDF)', encoder.encode(html));
  if (parts.docx) add(`${base}-minutes.docx`, 'صورت‌جلسه (Word)', parts.docx);
  add(`${base}-minutes.json`, 'صورت‌جلسه (ساختار داده)', encoder.encode(JSON.stringify(doc, null, 2)));
  if (parts.json) add(`${base}-meeting.json`, 'جلسه، قطعه‌ها و اقدامات', encoder.encode(parts.json));
  if (parts.transcriptTxt) add(`${base}-transcript.txt`, 'متن گفت‌وگو', encoder.encode(parts.transcriptTxt));
  if (parts.transcriptMarkdown) add(`${base}-transcript.md`, 'متن گفت‌وگو (Markdown)', encoder.encode(parts.transcriptMarkdown));
  if (parts.srt) add(`${base}.srt`, 'زیرنویس SRT', encoder.encode(parts.srt));
  if (parts.vtt) add(`${base}.vtt`, 'زیرنویس VTT', encoder.encode(parts.vtt));
  if (parts.actionsCsv) add(`${base}-actions.csv`, 'اقدامات CSV', encoder.encode(parts.actionsCsv));

  const manifest = {
    schema_version: doc.schema_version,
    template_version: doc.template_version,
    document_no: doc.document_no,
    document_no_fa: doc.document_no_fa,
    subject: doc.subject,
    meeting_id: doc.meeting_id,
    classification: doc.classification,
    language: 'fa',
    direction: 'rtl',
    generated_at: doc.generated_at,
    files: manifestFiles,
    notes: doc.footnotes,
    warnings: doc.qa,
  };
  add('manifest.json', 'فهرست بسته', encoder.encode(JSON.stringify(manifest, null, 2)));
  const readme = [
    `صورت‌جلسهٔ ${doc.subject}`,
    `شمارهٔ سند: ${doc.document_no} — قالب ${doc.template_version}`,
    '',
    'فایل‌ها:',
    ...manifestFiles.map((f) => `- ${f.name}: ${f.kind}`),
    '',
    'برای PDF: فایل HTML را در مرورگر باز کنید و Print → Save as PDF را بزنید (HTML برای چاپ A4 راست‌به‌چپ تنظیم شده است).',
    ...doc.footnotes.map((n) => `نکته: ${n}`),
  ].join('\n');
  add('README.txt', 'راهنمای بسته', encoder.encode(readme));

  return buildZip(entries);
}
