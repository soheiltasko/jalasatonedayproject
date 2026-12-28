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
  assert.match(app_tsx, /navigator\.mediaDevices\.getUserMedia\(\{ audio: true \}\)/);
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
