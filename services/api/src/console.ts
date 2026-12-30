import type { ApiConfig } from './config.js';

const ENDPOINTS: Array<[string, string, string]> = [
  ['GET', '/healthz', 'سلامت سرویس (بدون احراز هویت)'],
  ['POST', '/v1/meetings', 'ایجاد جلسه جدید'],
  ['GET', '/v1/meetings?cursor=&q=', 'فهرست جلسات با جستجو و صفحه‌بندی'],
  ['GET', '/v1/meetings/{id}', 'جزئیات جلسه، trackها و speakers'],
  ['PATCH', '/v1/meetings/{id}', 'ویرایش جلسه با If-Match (409 در تضاد نسخه)'],
  ['DELETE', '/v1/meetings/{id}?purge=true', 'حذف منطقی یا حذف کامل'],
  ['POST', '/v1/meetings/{id}/consent', 'ثبت یا پس‌گرفتن رضایت ضبط'],
  ['POST', '/v1/meetings/{id}/tracks', 'ساخت track ضبط (mic/system/tab/import)'],
  ['PUT', '/v1/tracks/{id}/chunks/{seq}', 'آپلود قطعه صوتی با hash و Idempotency-Key'],
  ['POST', '/v1/tracks/{id}/complete', 'بستن track و محاسبه Coverage Ledger'],
  ['POST', '/v1/meetings/{id}/jobs', 'اجرای stage: ingest/vad/stt/stitch/qa/diarization/minutes/export'],
  ['GET', '/v1/jobs/{id}', 'وضعیت job'],
  ['POST', '/v1/jobs/{id}/cancel', 'لغو همکاری‌کننده (cooperative)'],
  ['POST', '/v1/jobs/{id}/retry', 'تلاش مجدد با attempt+1'],
  ['GET', '/v1/meetings/{id}/transcripts', 'رونویسی و نسخه‌های آن'],
  ['PATCH', '/v1/segments/{id}', 'ویرایش بخش با If-Match etag'],
  ['POST', '/v1/meetings/{id}/speakers/merge', 'ادغام گوینده‌ها'],
  ['GET', '/v1/meetings/{id}/coverage', 'گزارش پوشش و یافته‌های QA'],
  ['GET', '/v1/meetings/{id}/artifacts', 'مستندات تولیدشده (خلاصه/تصمیم/وظایف)'],
  ['POST', '/v1/meetings/{id}/artifacts/generate', 'تولید صورت‌جلسه'],
  ['POST', '/v1/artifacts/{id}/approve', 'تایید مستند'],
  ['GET', '/v1/action-items', 'همه وظایف'],
  ['PATCH', '/v1/action-items/{id}', 'تغییر وضعیت وظیفه'],
  ['GET', '/v1/meetings/{id}/minutes', 'صورت‌جلسهٔ استاندارد (قالب 2026.1): قالب + پیش‌نویس + سند'],
  ['PUT', '/v1/meetings/{id}/minutes', 'ذخیرهٔ بخش‌های انسانی (رئیس/دبیر، حاضرین/غایبین، دستور، ریسک) با expected_revision'],
  ['POST', '/v1/meetings/{id}/minutes/approval', 'امضا یا پس‌گرفتن امضای صورت‌جلسه (بخش ۱۱)'],
  ['POST', '/v1/meetings/{id}/exports', 'خروجی TXT/MD/JSON/SRT/VTT/CSV + minutes/html/docx/zip (PDF عمدتاً نیست)'],
  ['POST', '/v1/meetings/{id}/ask', 'پرسش مبتنی بر شاهد از جلسه'],
  ['GET', '/v1/capabilities', 'توانمندی‌های واقعی این محیط'],
  ['GET', '/v1/models', 'کاتالوگ مدل‌ها + مدل‌های mock'],
  ['POST', '/v1/providers/test', 'اعتبارسنجی endpoint (مسدودسازی SSRF، بدون بازگشت secret)'],
  ['GET', '/v1/events', 'جریان SSE رویدادها'],
  ['GET', '/v1/openapi.json', 'قرارداد OpenAPI'],
];

/**
 * Minimal operator console for the loopback companion. It renders the real
 * capability probe and lets the user fire requests against the same origin.
 */
export function consoleHtml(config: ApiConfig, token: string): string {
  const rows = ENDPOINTS.map(
    ([method, path, desc]) =>
      `<tr><td class="m m${method}">${method}</td><td><code>${path}</code></td><td class="d">${desc}</td></tr>`
  ).join('');

  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AI Meeting Intelligence — API Local</title>
<style>
  :root { --bg:#0f1115; --card:#171a21; --line:#262b36; --fg:#e8eaf0; --mut:#9aa4b8; --acc:#5ee0bc; --warn:#ffb648; }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--fg); font-family: system-ui, "Segoe UI", Tahoma, sans-serif; }
  .wrap { max-width: 1080px; margin: 0 auto; display: grid; gap: 18px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .sub { color: var(--mut); font-size: 13px; line-height: 1.7; }
  .grid { display:grid; gap:12px; grid-template-columns: repeat(auto-fit,minmax(215px,1fr)); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px; }
  .card h2 { font-size:13px; margin:0 0 8px; color:var(--mut); font-weight:600; }
  .big { font-size:17px; font-weight:700; color:var(--acc); word-break:break-all; }
  table { width:100%; border-collapse:collapse; font-size:12.5px; }
  td { padding:7px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
  td.d { color:var(--mut); }
  code { direction:ltr; unicode-bidi:embed; font-family: ui-monospace, Menlo, Consolas, monospace; font-size:12px; }
  .m { font-weight:700; font-size:11px; color:var(--acc); white-space:nowrap; direction:ltr; }
  .mPUT,.mPATCH { color:var(--warn); } .mDELETE { color:#ff7b7b; } .mPOST { color:#7ecbff; }
  textarea, input, select, button { font:inherit; width:100%; background:#0c0e12; color:var(--fg); border:1px solid var(--line); border-radius:10px; padding:9px; }
  button { cursor:pointer; background:var(--acc); color:#04120d; font-weight:700; border:0; }
  pre { background:#0c0e12; border:1px solid var(--line); border-radius:10px; padding:12px; overflow:auto; max-height:340px; direction:ltr; text-align:left; font-size:12px; }
  .row { display:grid; gap:8px; grid-template-columns: 1fr; }
  .hint { color:var(--mut); font-size:12px; }
  .badge { display:inline-block; background:#22293a; color:var(--warn); border-radius:999px; padding:2px 10px; font-size:11.5px; margin-inline-end:6px; }
  label { color: var(--mut); font-size: 12px; }
  .row2 { display:grid; grid-template-columns: 92px 1fr; gap:8px; align-items:center; }
  .row3 { display:grid; gap:8px; grid-template-columns: repeat(auto-fit,minmax(158px,1fr)); }
  button.ghost { background:transparent; color:var(--acc); border:1px solid var(--line); }
  .kv { display:grid; gap:3px; font-size:12.5px; }
  .kv b { color: var(--mut); font-weight:600; }
  .flag { color: var(--warn); }
</style>
</head>
<body>
<div class="wrap">
  <div>
    <h1>سرویس محلی AI Meeting Intelligence <span class="badge">/${config.apiVersion}</span></h1>
    <div class="sub">
      همکار محلی (local companion) روی <code>${config.host}:${config.port}</code> — ذخیره‌سازی در حافظه، بدون ارسال صوت به بیرون.
      پردازش واقعی صوت در کلاینت‌ها انجام می‌شود؛ این سرویس قرارداد domain، صف job، Coverage Ledger و خروجی‌ها را ارائه می‌کند.
      <br />توکن پیش‌فرض توسعه: <code>${token}</code> (در هدر <code>Authorization: Bearer …</code>)
    </div>
  </div>

  <div class="grid">
    <div class="card"><h2>سلامتی</h2><div class="big" id="health">…</div></div>
    <div class="card"><h2>آمار</h2><div class="big" id="stats">…</div></div>
    <div class="card"><h2>توانمندی صوت</h2><div class="big" id="caps">…</div></div>
    <div class="card"><h2>رویدادها (cursor)</h2><div class="big" id="cursor">…</div></div>
  </div>

  <div class="card">
    <h2>صورت‌جلسهٔ استاندارد (قالب <span id="mn-tpl">…</span>)</h2>
    <div class="row">
      <div class="row2">
        <label for="mn-meeting">جلسه</label>
        <select id="mn-meeting"></select>
      </div>
      <div class="kv" id="mn-summary">ابتدا یک جلسه انتخاب کنید؛ فهرست از <code>/v1/meetings</code> خوانده می‌شود.</div>
      <label for="mn-present">حاضرین تأییدشده (هر خط یک نفر)</label>
      <textarea id="mn-present" rows="3" placeholder="سارا احمدی"></textarea>
      <label for="mn-absent">غایبین (هر خط یک نفر)</label>
      <textarea id="mn-absent" rows="2" placeholder="امیر رضایی"></textarea>
      <label for="mn-signer">نام امضاکننده</label>
      <input id="mn-signer" placeholder="نرگس کریمی" />
      <div class="row3">
        <button id="mn-save">ذخیرهٔ حاضرین و غایبین</button>
        <button id="mn-chair">امضای رئیس جلسه</button>
        <button id="mn-secretary">امضای دبیر جلسه</button>
        <button id="mn-unsign" class="ghost">پس‌گرفتن امضای من</button>
      </div>
      <pre id="mn-out">نتیجهٔ عملیات صورت‌جلسه اینجا نمایش داده می‌شود…</pre>
      <pre id="mn-conflict" class="flag"></pre>
      <button id="mn-adopt" class="ghost" hidden>نسخهٔ سرور را در کادرها بگذارید (ویرایش من پاک می‌شود)</button>
    </div>
  </div>

  <div class="card">
    <h2>کنسول درخواست</h2>
    <div class="row">
      <div style="display:grid;grid-template-columns:110px 1fr;gap:8px">
        <select id="method"><option>GET</option><option>POST</option><option>PATCH</option><option>PUT</option><option>DELETE</option></select>
        <input id="path" value="/v1/capabilities" />
      </div>
      <textarea id="body" rows="4" placeholder='{ "body": "اختیاری" }'></textarea>
      <button id="send">اجرای درخواست</button>
    </div>
    <pre id="out">نتیجه اینجا نمایش داده می‌شود…</pre>
  </div>

  <div class="card">
    <h2>مسیرهای ${config.apiVersion}</h2>
    <table>${rows}</table>
  </div>

  <div class="hint">
    محدودیت‌های واقعی این محیط در <code>docs/BLOCKERS.md</code> ثبت شده است: سخت‌افزار صوتی در دسترس نیست،
    FFmpeg/whisper.cpp بومی نصب نیست و به همین رو STT/LLM با آداپتور Mock (<code>is_mock: true</code>) اجرا می‌شود.
  </div>
</div>
<script>
const token = ${JSON.stringify(token)};
const H = { authorization: 'Bearer ' + token };
async function j(u, o) { const r = await fetch(u, Object.assign({ headers: H }, o || {})); return { status: r.status, body: await r.json().catch(() => null) }; }
async function boot() {
  try {
    const h = await j('/healthz'); document.getElementById('health').textContent = h.body && h.body.ok ? 'OK' : 'FAIL';
    const s = await j('/v1/stats'); const b = s.body || {};
    document.getElementById('stats').textContent = b.meetings + ' جلسه / ' + (b.segments || 0) + ' بخش / ' + (b.jobs || 0) + ' job';
    const c = await j('/v1/capabilities');
    document.getElementById('caps').textContent = c.body && c.body.audio && c.body.audio.capture ? 'capture: yes' : 'mock-only (بدون میکروفون)';
    const e = await j('/v1/events/replay?limit=1');
    document.getElementById('cursor').textContent = (e.body && e.body.cursor) || 0;
  } catch (err) { document.getElementById('health').textContent = 'خطا: ' + err.message; }
}
document.getElementById('send').addEventListener('click', async () => {
  const method = document.getElementById('method').value;
  const path = document.getElementById('path').value;
  const raw = document.getElementById('body').value.trim();
  const out = document.getElementById('out');
  out.textContent = '…';
  try {
    const res = await fetch(path, { method, headers: Object.assign({ 'content-type': 'application/json' }, H), body: method === 'GET' || method === 'DELETE' ? undefined : (raw || undefined) });
    const text = await res.text();
    let pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
    out.textContent = 'HTTP ' + res.status + '\\n' + pretty;
  } catch (err) { out.textContent = 'ERROR: ' + err.message; }
  boot();
});
var mnRev = 0;
var mnChairSig = '';
var mnSecretarySig = '';
var mnServer = { present: [], absent: [] };
var mnMine = null;

function mnLines(id) {
  var raw = document.getElementById(id).value.split('\\n');
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var t = raw[i].trim();
    if (t) out.push(t);
  }
  return out;
}
function mnSay(text, bad) {
  var out = document.getElementById('mn-out');
  out.textContent = text;
  out.className = bad ? 'flag' : '';
}
function mnPath(id, suffix) { return '/v1/meetings/' + encodeURIComponent(id) + suffix; }
function mnFold(value) { return String(value).toLocaleLowerCase('fa'); }
function mnRow(label, value) {
  var div = document.createElement('div');
  var b = document.createElement('b');
  b.textContent = label;
  div.appendChild(b);
  div.appendChild(document.createTextNode(' ' + value));
  return div;
}
function mnCount(list) { return Array.isArray(list) ? list.length : 0; }

function mnNames(list) {
  return Array.isArray(list) ? list.filter(function (n) { return n && n.trim(); }) : [];
}

/* What differs between the roster on disk and the one still typed in the box. */
function mnDiff(serverList, mineList) {
  var srvSeen = {};
  var mineSeen = {};
  serverList.forEach(function (n) { srvSeen[mnFold(n)] = true; });
  mineList.forEach(function (n) { mineSeen[mnFold(n)] = true; });
  var onlyMine = mineList.filter(function (n) { return !srvSeen[mnFold(n)]; });
  var onlyServer = serverList.filter(function (n) { return !mineSeen[mnFold(n)]; });
  return { onlyMine: onlyMine, onlyServer: onlyServer };
}

function mnShowConflict() {
  var box = document.getElementById('mn-conflict');
  var adopt = document.getElementById('mn-adopt');
  if (!box || !adopt) return;
  if (!mnMine) {
    box.textContent = '';
    adopt.hidden = true;
    return;
  }
  var lines = [];
  lines.push('تضاد نسخه — آنچه در کادرها نوشته‌اید دست‌نخورده مانده است:');
  if (mnMine.present) {
    var d = mnDiff(mnServer.present, mnMine.present);
    lines.push('حاضرین · شما: ' + (mnMine.present.join('، ') || '—'));
    lines.push('حاضرین · سرور: ' + (mnServer.present.join('، ') || '—'));
    if (d.onlyMine.length) lines.push('  فقط شما افزوده‌اید: ' + d.onlyMine.join('، '));
    if (d.onlyServer.length) lines.push('  فقط در سرور هست (با ذخیره حذف می‌شود): ' + d.onlyServer.join('، '));
  }
  if (mnMine.absent) {
    var e = mnDiff(mnServer.absent, mnMine.absent);
    lines.push('غایبین · شما: ' + (mnMine.absent.join('، ') || '—'));
    lines.push('غایبین · سرور: ' + (mnServer.absent.join('، ') || '—'));
    if (e.onlyMine.length) lines.push('  فقط شما افزوده‌اید: ' + e.onlyMine.join('، '));
    if (e.onlyServer.length) lines.push('  فقط در سرور هست (با ذخیره حذف می‌شود): ' + e.onlyServer.join('، '));
  }
  lines.push('اگر می‌خواهید نسخهٔ سرور را ادامه دهید، دکمهٔ پایین را بزنید؛ وگرنه دوباره ذخیره کنید.');
  box.textContent = lines.join('\\n');
  adopt.hidden = false;
}

async function mnList() {
  var res = await j('/v1/meetings?limit=50');
  var items = (res.body && (res.body.meetings || res.body.items)) || [];
  var sel = document.getElementById('mn-meeting');
  while (sel.firstChild) sel.removeChild(sel.firstChild);
  for (var i = 0; i < items.length; i++) {
    var opt = document.createElement('option');
    opt.value = items[i].id;
    opt.textContent = (items[i].title || items[i].id) + ' — ' + (items[i].started_at || '');
    sel.appendChild(opt);
  }
  if (items.length) { await mnGet(); } else { mnSay('هیچ جلسه‌ای در این سرویس محلی نیست؛ اول یک جلسه بسازید.', true); }
}

async function mnGet(keepText) {
  var id = document.getElementById('mn-meeting').value;
  if (!id) { mnSay('جلسه‌ای انتخاب نشده است.', true); return; }
  var res = await j(mnPath(id, '/minutes'));
  if (res.status !== 200 || !res.body) { mnSay('خواندن صورت‌جلسه ناموفق: HTTP ' + res.status, true); return; }
  var d = res.body.document || {};
  var draft = res.body.draft || {};
  var dates = d.dates || {};
  var roster = d.roster || {};
  var ap = d.approval || {};
  mnRev = typeof draft.revision === 'number' ? draft.revision : 0;
  mnChairSig = draft.approved_by_chair || '';
  mnSecretarySig = draft.approved_by_secretary || '';
  document.getElementById('mn-tpl').textContent = res.body.template_version || '—';
  mnServer = { present: mnNames(draft.present), absent: mnNames(draft.absent) };
  if (!keepText) {
    document.getElementById('mn-present').value = mnServer.present.join('\\n');
    document.getElementById('mn-absent').value = mnServer.absent.join('\\n');
  }
  var box = document.getElementById('mn-summary');
  while (box.firstChild) box.removeChild(box.firstChild);
  box.appendChild(mnRow('موضوع:', d.subject || '—'));
  box.appendChild(mnRow('شمارهٔ سند:', d.document_no_fa || d.document_no || '—'));
  box.appendChild(mnRow('تاریخ:', (dates.jalali_long || '—') + ' · ' + (dates.weekday || '—') + ' · ' + (dates.start_time || '—') + ' تا ' + (dates.end_time || '—') + ' (' + (dates.duration || '—') + ')'));
  box.appendChild(mnRow('حضور:', mnCount(roster.present) + ' حاضر · ' + mnCount(roster.absent) + ' غایب · ' + mnCount(roster.unconfirmed) + ' تأییدنشده'));
  var signed = [];
  if (ap.chair_signed) signed.push('رئیس ' + (ap.chair_name || ''));
  if (ap.secretary_signed) signed.push('دبیر ' + (ap.secretary_name || ''));
  var pending = Array.isArray(ap.pending_signatures) ? ap.pending_signatures : [];
  var signRow = mnRow(
    'امضا:',
    signed.length ? signed.join(' · ') + ' · ' + (ap.approved_at || '—') : 'هیچ امضایی ثبت نشده'
  );
  if (!signed.length) signRow.className = 'flag';
  box.appendChild(signRow);
  var pendRow = mnRow('امضای باقی‌مانده:', pending.length ? pending.join('، ') : 'هیچ — سند کامل امضا شده است');
  if (pending.length) pendRow.className = 'flag';
  box.appendChild(pendRow);
  var qa = Array.isArray(d.qa) ? d.qa : [];
  var qaRow = mnRow('هشدارهای کیفیت داده:', qa.length ? qa.length + ' مورد (بخش ۱۰ را ببینید)' : 'هیچ');
  if (qa.length) qaRow.className = 'flag';
  box.appendChild(qaRow);
  mnShowConflict();
  if (!mnMine) mnSay('صورت‌جلسه بارگذاری شد · نسخهٔ پیش‌نویس ' + mnRev, false);
}

async function mnSend(method, suffix, payload) {
  var id = document.getElementById('mn-meeting').value;
  if (!id) { mnSay('جلسه‌ای انتخاب نشده است.', true); return null; }
  var res;
  try {
    res = await j(mnPath(id, suffix), { method: method, body: JSON.stringify(payload) });
  } catch (err) {
    mnSay('سرویس محلی در دسترس نیست: ' + err.message, true);
    return null;
  }
  if (res.status === 409) {
    var cur = res.body && res.body.error && res.body.error.details ? res.body.error.details.current_revision : undefined;
    // do NOT reload into the textareas here: that would erase the operator's work with a toast as
    // the only trace. Keep the text, show what differs, let them choose.
    mnMine = {
      present: Array.isArray(payload.present) ? mnNames(payload.present) : null,
      absent: Array.isArray(payload.absent) ? mnNames(payload.absent) : null,
    };
    mnSay('نسخهٔ شما قدیمی است' + (typeof cur === 'number' ? ' (نسخهٔ فعلی: ' + cur + ')' : '') + ' — ذخیره نشد؛ کادرها دست‌نخورده‌اند.', true);
    await mnGet(true);
    return null;
  }
  if (res.status < 200 || res.status > 299) {
    var code = res.body && res.body.error ? res.body.error.code : ('HTTP ' + res.status);
    mnSay('رد شد: ' + code, true);
    return null;
  }
  if (res.body && res.body.draft && typeof res.body.draft.revision === 'number') mnRev = res.body.draft.revision;
  mnMine = null;
  return res.body;
}

async function mnSaveAttendance() {
  var body = await mnSend('PUT', '/minutes', { present: mnLines('mn-present'), absent: mnLines('mn-absent'), expected_revision: mnRev });
  if (body) { await mnGet(); mnSay('حاضرین و غایبین ذخیره شد · نسخهٔ پیش‌نویس ' + mnRev, false); }
}
async function mnSign(role) {
  var name = document.getElementById('mn-signer').value.trim();
  if (!name) { mnSay('برای امضا، نام امضاکننده را وارد کنید.', true); return; }
  var body = await mnSend('POST', '/minutes/approval', { actor_role: role, actor_name: name, expected_revision: mnRev });
  if (body) { await mnGet(); mnSay('امضا ثبت شد (' + (role === 'chair' ? 'رئیس جلسه' : 'دبیر جلسه') + ') · نسخهٔ ' + mnRev, false); }
}
async function mnUnsign() {
  var name = document.getElementById('mn-signer').value.trim();
  var lower = mnFold(name);
  var role = '';
  if (mnChairSig && lower && lower === mnFold(mnChairSig)) role = 'chair';
  else if (mnSecretarySig && lower && lower === mnFold(mnSecretarySig)) role = 'secretary';
  if (!role) { mnSay('شما امضای ثبت‌شده‌ای ندارید که پس بگیرید؛ نام را همان‌طور وارد کنید که امضا کرده‌اید.', true); return; }
  var body = await mnSend('POST', '/minutes/approval', { actor_role: role, actor_name: name, revoke: true, expected_revision: mnRev });
  if (body) { await mnGet(); mnSay('امضا پس گرفته شد · نسخهٔ ' + mnRev, false); }
}

document.getElementById('mn-meeting').addEventListener('change', function () { mnGet(); });
document.getElementById('mn-save').addEventListener('click', function () { mnSaveAttendance(); });
document.getElementById('mn-chair').addEventListener('click', function () { mnSign('chair'); });
document.getElementById('mn-secretary').addEventListener('click', function () { mnSign('secretary'); });
document.getElementById('mn-unsign').addEventListener('click', function () { mnUnsign(); });
document.getElementById('mn-adopt').addEventListener('click', function () {
  document.getElementById('mn-present').value = mnServer.present.join('\\n');
  document.getElementById('mn-absent').value = mnServer.absent.join('\\n');
  mnMine = null;
  mnShowConflict();
  mnSay('کادرها با نسخهٔ سرور جایگزین شد؛ اکنون می‌توانید روی آن تغییر دهید.', false);
});

boot();
setInterval(boot, 8000);
</script>
</body>
</html>`;
}
