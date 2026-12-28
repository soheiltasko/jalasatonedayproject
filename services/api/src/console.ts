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
  ['POST', '/v1/meetings/{id}/exports', 'خروجی TXT/MD/JSON/SRT/VTT/CSV'],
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
boot();
setInterval(boot, 8000);
</script>
</body>
</html>`;
}
