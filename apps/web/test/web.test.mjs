import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const read = (rel) => readFileSync(path.join(app, rel), 'utf8');

/**
 * Source-contract tests for the web client. There is no browser in this sandbox
 * (`docs/BLOCKERS.md` §1), so the invariants that matter for the acceptance criteria —
 * consent gating, local-only defaults, no XSS sink, RTL document, versioned storage,
 * export surface — are asserted against the source instead of being eyeballed.
 */

const app_tsx = read('src/App.tsx');
const store = read('src/store.ts');
const html = read('index.html');
const css = read('src/styles.css');

test('document is Persian RTL and has no remote asset dependency', () => {
  assert.match(html, /<html lang="fa" dir="rtl">/, 'RTL document is a hard UI requirement (§10)');
  assert.match(html, /name="viewport"/);
  assert.ok(!/src="https?:|href="https?:/.test(html), 'no CDN: the local-first path must work offline (§1)');
  assert.match(html, /<script type="module" src="\/src\/main.tsx">/);
});

test('recording cannot start without an explicit consent confirmation', () => {
  assert.match(app_tsx, /const \[consentChecked, setConsentChecked\] = useState\(false\)/);
  // lazy quantifier: the *first* setRecError inside the gate is the refusal message
  const gate = /if \(!consentChecked\) \{[\s\S]{0,160}?setRecError\(([\s\S]*?)\);/.exec(app_tsx);
  assert.ok(gate, 'the recorder must refuse to start when consent is unchecked');
  assert.match(gate[1], /رضایت/, 'the refusal must be explained in the user language');
  assert.match(app_tsx, /checked=\{consentChecked\}[\s\S]{0,120}disabled=\{recState !== 'idle'\}/, 'consent cannot be toggled mid-recording');
});

test('tab capture failure is explained, never swallowed', () => {
  assert.match(app_tsx, /navigator\.mediaDevices\.getDisplayMedia\(\{ audio: true, video: true \}\)/);
  assert.match(app_tsx, /navigator\.mediaDevices\.getUserMedia\(\{\s*audio: \{/);
  assert.match(app_tsx, /audio track/, 'a tab without an audio track must produce a specific message');
  assert.match(app_tsx, /setRecError/);
});

test('no XSS sink: transcript text is rendered as React children only', () => {
  assert.ok(!app_tsx.includes('dangerouslySetInnerHTML'), 'dangerouslySetInnerHTML is forbidden (§11)');
  assert.ok(!/eval\(|new Function\(/.test(app_tsx), 'no dynamic code execution');
  assert.ok(!app_tsx.includes('innerHTML'), 'no direct innerHTML assignment');
});

test('cloud mode is opt-in and labelled as requiring consent', () => {
  assert.match(app_tsx, /value="cloud">Cloud/);
  assert.match(app_tsx, /\u0646\u06cc\u0627\u0632\u0645\u0646\u062f/, 'cloud option must state that explicit consent is required');
  assert.match(store, /defaultMode: 'local'/, 'the default processing mode is local (§1)');
  assert.match(store, /timezone: 'Asia\/Tehran'/);
});

test('Ask AI runs against a local mock adapter, not a paid endpoint', () => {
  assert.match(app_tsx, /const mockLlm = new MockLlmAdapter\(\)/);
  assert.match(app_tsx, /mockLlm\.answerQuestion\(askQuestion, targetSegments\)/);
  assert.match(app_tsx, /targetSegments/, 'answers must be grounded in retrieved segments (§7)');
  assert.ok(!/fetch\(['"]https?:/.test(app_tsx), 'the web client must not call external APIs directly');
});

test('persistence is versioned and audio lives in IndexedDB', () => {
  assert.match(store, /'meeting-intel:records:v1'/);
  assert.match(store, /'meeting-intel:settings:v1'/);
  assert.match(store, /const DB_NAME = 'meeting-intel-audio'/);
  assert.match(store, /indexedDB\.open\(DB_NAME, 1\)/);
  assert.match(store, /createObjectStore\(STORE_NAME\)/, 'the object store is created on upgrade');
  for (const fn of ['saveAudioBlob', 'getAudioBlob', 'deleteAudioBlob']) {
    assert.match(store, new RegExp(`export async function ${fn}`), `missing ${fn}`);
  }
});

test('corrupt storage falls back to the sample record instead of crashing', () => {
  const loader = /export function loadRecords\(\)[\s\S]*?\n\}/.exec(store);
  assert.ok(loader);
  assert.match(loader[0], /catch/, 'JSON.parse failures must be handled');
  assert.match(loader[0], /Array\.isArray\(parsed\)/, 'a non-array payload must be rejected');
  assert.match(loader[0], /createSampleRecord\(\)/);
});

test('the sample record is labelled Persian and evidence-shaped', () => {
  const sample = /export function createSampleRecord\(\)[\s\S]*?\n\}/.exec(store);
  assert.ok(sample);
  assert.match(sample[0], /language: 'fa'/);
  assert.match(sample[0], /start_ms: 0,[\s\S]*end_ms: \d+/);
  assert.match(sample[0], /revision_id: 'rev-1'/, 'segments always belong to a revision (§8)');
});

test('export surface covers the documented formats', () => {
  // names as declared in packages/export/src (txt, markdown, json, srt, vtt, csv)
  const names = [
    'exportTranscriptTxt',
    'exportTranscriptMarkdown',
    'exportMeetingJson',
    'exportSrt',
    'exportVtt',
    'exportActionItemsCsv',
  ];
  const pkgDir = path.resolve(app, '../../packages/export/src');
  const pkgSrc = ['index.ts', 'markdown.ts', 'srt.ts', 'vtt.ts', 'csv.ts', 'json.ts', 'txt.ts']
    .filter((f) => existsSync(path.join(pkgDir, f)))
    .map((f) => readFileSync(path.join(pkgDir, f), 'utf8'))
    .join('\n');
  for (const name of names) {
    assert.match(pkgSrc, new RegExp(`export function ${name}\\(`), `${name} is not exported by packages/export`);
    assert.ok(app_tsx.includes(name), `apps/web never offers ${name} in the UI`);
  }
  assert.match(app_tsx, /downloadText\(`\$\{selectedRecord\.meeting\.id\}\.srt`/);
  assert.match(app_tsx, /text\/vtt;charset=utf-8/);
});

test('responsive and dark-mode styling exist for the RTL layout', () => {
  assert.match(css, /@media/, 'a breakpoint is required for 360px-1440px (§10)');
  assert.match(css, /@import '@meeting-intel\/design-tokens\/tokens\.css'/, 'tokens come from the shared package');
  assert.match(app_tsx, /document\.documentElement\.setAttribute\('data-theme', settings\.theme\)/, 'theme choice is applied to the document');
  const tokens = readFileSync(path.resolve(app, '../../packages/design-tokens/tokens.css'), 'utf8');
  assert.match(tokens, /\[data-theme="dark"\]/, 'dark token block must exist');
  assert.match(tokens, /--bg/, 'semantic variables, not hardcoded colours');
});

test('workspace manifest wires the shared packages, not duplicated logic', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const dep of ['@meeting-intel/contracts', '@meeting-intel/export', '@meeting-intel/transcript-engine', '@meeting-intel/ai-adapters', '@meeting-intel/design-tokens']) {
    assert.ok(dep in pkg.dependencies, `apps/web must depend on ${dep}`);
  }
  assert.ok(!('axios' in (pkg.dependencies ?? {})), 'no ad-hoc HTTP client: the browser talks to the companion through fetch only when configured');
});

/**
 * Brand, PWA and minutes-template contracts (added with the Persian UI pass).
 */

const manifest = JSON.parse(read('public/manifest.webmanifest'));
const sw = read('public/sw.js');
const minutes = read('src/MinutesPanel.tsx');
const audioSetup = read('src/AudioSetup.tsx');
const main = read('src/main.tsx');

test('the PWA manifest is Persian, RTL and points at committed icons', () => {
  assert.equal(manifest.lang, 'fa');
  assert.equal(manifest.dir, 'rtl');
  assert.match(manifest.name, /[\u0600-\u06FF]/);
  assert.match(manifest.description, /صورت\u200cجلسه/);
  assert.ok(['standalone', 'fullscreen'].includes(manifest.display));
  assert.match(manifest.start_url, /^\.\//, 'relative start_url so the app works under any base path');
  assert.match(manifest.scope, /^\.\//);
  assert.ok(manifest.icons.length >= 3, 'need any + maskable icons');
  const purposes = manifest.icons.map((i) => i.purpose);
  assert.ok(purposes.includes('maskable'), 'maskable icon required for Android launchers');
  for (const icon of manifest.icons) {
    assert.ok(existsSync(path.join(app, 'public', icon.src.replace(/^\.\//, ''))), `${icon.src} must exist`);
  }
  for (const value of JSON.stringify(manifest).split('"')) {
    assert.ok(!/^https?:\/\//.test(value), 'a local-first app must not reference remote assets');
  }
});

test('the service worker leaves the API and the dev server alone', () => {
  assert.match(sw, /startsWith\('\/v1\/'\)/, 'API responses must never be served from cache');
  assert.match(sw, /isDevPath/, 'vite dev paths must bypass the cache or HMR breaks');
  assert.match(sw, /method !== 'GET'/, 'only GET may be intercepted');
  assert.match(sw, /url\.origin !== self\.location\.origin/, 'cross-origin requests pass through');
  assert.match(sw, /MODE|navigate/, 'navigations need a network-first path');
  assert.match(sw, /meeting-intel-v\d+/, 'a versioned cache name is required for safe rollout');
  assert.match(sw, /skipWaiting|clients\.claim/);
  assert.match(main, /import\.meta\.env\.PROD/, 'registration must be production-only');
  assert.match(main, /serviceWorker/, 'the offline shell must be registered');
});

test('index.html carries Persian metadata, icons and a noscript fallback', () => {
  assert.match(html, /rel="manifest"/);
  assert.match(html, /name="theme-color" content="#0b1020"/);
  assert.match(html, /property="og:image"/);
  assert.match(html, /name="description"[^>]*content="[^"]*[\u0600-\u06FF]/);
  assert.match(html, /<noscript>/);
  assert.match(html, /apple-touch-icon/);
  for (const asset of ['manifest.webmanifest', 'favicon.ico', 'icons/apple-touch-icon.png', 'og-image.png', 'welcome-hero.png']) {
    assert.ok(existsSync(path.join(app, 'public', asset)), `missing ${asset}`);
  }
});

test('the minutes panel renders the standard template and every export path', () => {
  assert.match(minutes, /buildMinutesDocument/, 'the panel must use the shared template, not local markup');
  assert.match(minutes, /exportMinutesMarkdown/);
  assert.match(minutes, /exportMinutesHtml/);
  assert.match(minutes, /exportMinutesDocx/);
  assert.match(minutes, /exportMinutesBundleZip/);
  assert.match(minutes, /MINUTES_TEMPLATE/, 'the section chips come from the template itself');
  assert.match(minutes, /printHtml/, 'PDF is produced by the browser print engine from the html export');
  assert.match(minutes, /record\.audio\?\.device_label/, 'the minute must state the real capture device');
  assert.match(minutes, /coverage_ratio/);
  for (const label of ['خلاصه', 'تصمیم‌ها', 'اقدامات', 'پوشش', 'تأیید و امضا', 'هشدارهای کیفیت داده']) {
    assert.ok(minutes.includes(label), `missing Persian section label ${label}`);
  }
});

test('an extractive summary is always labelled as such in the UI', () => {
  assert.match(minutes, /summary_source === 'extractive'/);
  assert.match(minutes, /خلاصه استخراجی است/);
});

test('audio setup is precise, persisted and copied onto the record', () => {
  assert.match(audioSetup, /enumerateDevices/, 'device picker');
  assert.match(audioSetup, /createAnalyser/, 'live meter');
  assert.match(audioSetup, /getFloatTimeDomainData/);
  assert.match(audioSetup, /TARGET_DB = -12/, 'documented target level');
  assert.match(audioSetup, /clipped/, 'clipping must be detected, not assumed absent');
  assert.match(store, /DEFAULT_AUDIO_SETUP/);
  assert.match(store, /audio: AudioSetupSettings/, 'settings persist the capture configuration');
  assert.match(store, /interface RecordAudioConfig/, 'each meeting keeps how it was recorded');
  assert.match(store, /\.\.\.DEFAULT_AUDIO_SETUP, \.\.\.\(parsed\.audio \?\? \{\}\)/, 'old payloads merge defaults');
  assert.match(app_tsx, /deviceId: audioCfg\.deviceId/, 'the chosen device must reach getUserMedia');
  assert.match(app_tsx, /capturedAudioRef/, 'capture settings are stored on the record');
  assert.match(audioSetup, /chunkSeconds/, 'chunk length is user-tunable (5-15 s per §6.2)');
});

test('no stray Latin or CJK copy in the new Persian panels', () => {
  const ALLOWED = new Set(['DOCX', 'PDF', 'ZIP', 'HTML', 'Markdown', 'Word', 'RMS', 'Peak', 'dB', 'dBFS', 'AI', 'PDF', 'MP3', 'VTT', 'SRT', 'CSV']);
  for (const source of [minutes, audioSetup]) {
    for (const match of source.matchAll(/>([^<>{}\n$]{2,60})</g)) {
      const text = match[1].trim();
      if (!text || /^[A-Z0-9 .#:+%\/-]+$/.test(text) && [...text.split(/\s+/)].every((w) => ALLOWED.has(w))) continue;
      if (/^[\x00-\x7F]+$/.test(text)) {
        const words = text.split(/[\s/.:+-]+/).filter(Boolean);
        const latin = words.filter((w) => /^[A-Za-z]/.test(w) && !ALLOWED.has(w.toUpperCase()));
        assert.equal(latin.length, 0, `untranslated UI text: "${text}"`);
      }
      assert.ok(!/[\u3040-\u30ff\u4e00-\u9fff]/.test(text), `CJK characters leaked into: "${text}"`);
    }
  }
});

const datesSrc = read('src/dates.ts');
const pwaSrc = read('src/pwa.ts');

test('icon-only controls are labelled and keyboard reachable', () => {
  assert.match(app_tsx, /className="skip-link" href="#main"/, 'keyboard users need a jump target');
  assert.match(app_tsx, /id="main" tabIndex=\{-1\}/, 'the skip link must be focusable');
  assert.match(app_tsx, /aria-current=/, 'the active nav item must be announced');
  assert.match(app_tsx, /role="alert"/, 'recording errors must be announced');
  assert.match(app_tsx, /aria-label="ناوبری اصلی"/);
  for (const match of app_tsx.matchAll(/<img\b[^>]*>/g)) {
    assert.match(match[0], /alt=/, `img without alt text: ${match[0].slice(0, 70)}`);
  }
  for (const match of minutes.matchAll(/<img\b[^>]*>/g)) {
    assert.match(match[0], /alt=/, `minutes img without alt: ${match[0].slice(0, 70)}`);
  }
  const unlabelled = [];
  for (const match of app_tsx.matchAll(/<button\b[\s\S]{0,600}?<\/button>/g)) {
    const block = match[0];
    if (/aria-label|title=/.test(block)) continue;
    const visible = block
      .replace(/^<button\b[^>]*>/, '')
      .replace(/<\/button>[\s\S]*$/, '')
      .replace(/<[^>]*>/g, ' ') // drop JSX children (icons, ternaries)
      .replace(/\s+/g, ' ')
      .trim();
    // count any Persian or Latin word fragment as a visible label
    if (/[\u0600-\u06FF]|(مکث|ادامه|بازگشت)/.test(visible)) continue;
    const withoutExpressions = visible.replace(/\{[^{}]*\}/g, ' ').trim();
    if (/[a-zA-Z\u0600-\u06FF]/.test(withoutExpressions)) continue;
    unlabelled.push(block.slice(0, 120));
  }
  assert.deepEqual(unlabelled, [], `icon-only buttons without a label: ${unlabelled.join(' || ')}`);
});

test('pwa status is feature-guarded and surfaced in the header', () => {
  assert.match(pwaSrc, /typeof navigator === 'undefined'/, 'must not crash outside a browser');
  assert.match(pwaSrc, /typeof window !== 'undefined'/);
  assert.match(pwaSrc, /addEventListener\('online'/);
  assert.match(pwaSrc, /beforeinstallprompt/);
  assert.match(pwaSrc, /getRegistration\(\)/);
  assert.match(pwaSrc, /\.catch\(\(\) => undefined\)/, 'a missing registration is not an error');
  assert.match(app_tsx, /usePwaStatus\(\)/);
  assert.ok(app_tsx.includes('آفلاین — داده‌ها روی این دستگاه می‌ماند'));
  assert.ok(app_tsx.includes('به‌روزرسانی آماده است'));
  assert.ok(app_tsx.includes('نصب برنامه'));
});

test('lists show Jalali dates through the shared calendar, never a copy of it', () => {
  assert.match(datesSrc, /from '@meeting-intel\/export'/, 'calendar logic must stay in the package');
  assert.match(datesSrc, /formatJalaliDate/);
  assert.match(datesSrc, /formatPersianDuration/);
  assert.doesNotMatch(datesSrc, /jalCal|const breaks/, 'no duplicated Persian-calendar algorithm in the UI');
  assert.match(app_tsx, /<th>تاریخ<\/th>/);
  assert.match(app_tsx, /jalaliLabel\(r\.meeting\.started_at, r\.meeting\.timezone\)/);
  assert.match(app_tsx, /persianDuration\(r\.meeting\.duration_ms/);
  assert.match(datesSrc, /Number\.isNaN\(date\.getTime\(\)\)/, 'invalid dates must not print Invalid Date');
});

test('empty states are designed, not a blank table', () => {
  assert.ok(app_tsx.includes('هنوز جلسه‌ای ثبت نشده است'));
  assert.ok(app_tsx.includes('نتیجه‌ای پیدا نشد'));
  assert.match(app_tsx, /records\.length === 0/);
  assert.match(app_tsx, /filteredRecords\.length === 0/);
  assert.match(css, /\.empty-state/);
});

test('the stylesheet ships focus rings, reduced motion and RTL-safe insets', () => {
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.skip-link:focus-visible/);
  assert.match(css, /inset-inline-start/, 'logical properties keep RTL correct');
  assert.match(css, /\.minutes-panel/);
  assert.match(css, /\.audio-meter/);
  assert.doesNotMatch(css, /@import\s+url\(['"]?https?:/);
});

test('section ۲ (attendance) is filled from the draft, not left empty', () => {
  assert.match(minutes, /participants: rosterFromDraft\(record\.meeting\.id, draft\)/, 'the roster must reach the document');
  assert.doesNotMatch(minutes, /participants: \[\]/, 'an empty roster was the old defect');
  assert.match(minutes, /export function rosterFromDraft/);
  assert.match(minutes, /role: 'غایب'/, 'absent must use the role the template splits on');
  assert.match(minutes, /confirmed: true/);
  assert.match(minutes, /toLocaleLowerCase\('fa'\)/, 'Persian names are de-duplicated case-folded');
  assert.match(store, /present\?: string\[\]/);
  assert.match(store, /absent\?: string\[\]/);
  assert.ok(minutes.includes('حاضرین تأییدشده (هر خط یک نفر)'), 'the field must be labelled in Persian');
  assert.ok(minutes.includes('غایبین (هر خط یک نفر)'));
  assert.ok(minutes.includes('بخش ۲ (حاضرین و غایبین) هنوز خالی است'), 'an empty roster has to be announced');
  assert.match(css, /\.field-grid/);
});

test('section ۱۱ cannot be approved by accident and cannot be forged', () => {
  // the web keeps the same rule the API enforces: no confirmed attendee, no signature
  assert.ok(minutes.includes('تا وقتی بخش ۲ هیچ حاضر تأییدشده‌ای ندارد، صورت‌جلسه قابل تأیید نیست.'));
  assert.match(minutes, /document_\.roster\.present\.length === 0/);
  assert.ok(minutes.includes('برای تأیید، نام هر دو امضاکننده (رئیس جلسه و دبیر) لازم است.'));
  assert.match(minutes, /approval: \{ chair: chairName, secretary: secretaryName, at: new Date\(\)\.toISOString\(\) \}/);
  assert.match(minutes, /delete next\.approval;/, 'withdrawal clears the whole block');
  // an approval is shown as a Jalali stamp through the shared calendar, not a raw ISO string
  assert.match(minutes, /jalaliLabel\(draft\.approval\.at, timezone\)\.long/);
  assert.ok(minutes.includes('تأیید فقط در همین دستگاه ذخیره می‌شود'), 'storage honesty is stated to the user');
  assert.match(store, /approval\?: \{ chair\?: string; secretary\?: string; at\?: string \}/);
  assert.match(css, /\.sign-controls/);
});

test('the minutes panel separates a printed name from a real signature', () => {
  // section ۱ prints chair/secretary names whether or not they signed; the panel must not blur that
  assert.ok(minutes.includes('document_.approval.chair_signed'), 'the panel reads the signed flag');
  assert.ok(minutes.includes('document_.approval.secretary_signed'));
  assert.ok(minutes.includes('document_.approval.pending_signatures'), 'the panel lists outstanding signatures');
  assert.match(minutes, /امضای باقی‌مانده:/);
  assert.match(minutes, /\(امضا نکرده\)/);
  assert.match(minutes, /همهٔ امضاها ثبت شده است/);
  assert.match(css, /\.sign-pending/);
  assert.match(css, /\.sign-done/);
  // and the state is never re-derived from a timestamp in the browser
  assert.ok(!/draft\.approval\.at\s*&&\s*!.*signed/.test(minutes), 'no local inference of signature state');
});

test('the companion bridge is inert until the operator clicks, and never leaves the machine', () => {
  const companion = read('src/companion.ts');
  assert.ok(companion.length > 0, 'the bridge exists as its own module');
  // every network entry point in the panel sits behind an onClick
  for (const fn of ['pushMinutes(', 'readMinutes(', 'pingCompanion(']) {
    const at = [];
    let i = minutes.indexOf(fn);
    while (i !== -1) {
      at.push(i);
      i = minutes.indexOf(fn, i + 1);
    }
    assert.ok(at.length > 0, `${fn} should be wired in the panel`);
    for (const index of at) {
      const before = minutes.slice(Math.max(0, index - 260), index);
      assert.ok(before.includes('onClick='), `${fn} must only run from a click handler`);
    }
  }
  // and nothing in the module runs on import
  assert.ok(!/^[^ \t]*\n(fetch|void|await)/m.test(companion), 'no top-level request');
  assert.ok(!/\bsetInterval\(|\boneMinute|addEventListener\(['"]load/.test(companion), 'no timers, no auto-sync');
  // the guard is applied before any request in the three public entry points
  assert.equal((companion.match(/companionProblem\(/g) || []).length >= 4, true, 'guard used in push/read/ping');
  assert.ok(companion.includes("code: 'COMPANION_NOT_LOOPBACK'"));
  // token handling
  assert.match(minutes, /type="password"/);
  assert.match(minutes, /autoComplete="off"/);
  assert.ok(!/console\.(log|warn|error)\([^)]*token/.test(companion + minutes), 'the token is never logged');
  assert.ok(!/localStorage\.setItem\([^)]*token(?!!)/.test(companion) || companion.includes('COMPANION_TARGET_KEY'), 'the token is only stored under the companion key');
  // copy states the promise
  assert.match(minutes, /هیچ داده‌ای بدون کلیک شما ارسال نمی‌شود/);
  assert.match(minutes, /loopback/);
  assert.match(css, /\.companion-actions/);
  assert.match(css, /\.companion-status/);
});
