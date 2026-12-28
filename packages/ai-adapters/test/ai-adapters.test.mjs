import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODEL_MANIFESTS,
  checkModelManifest,
  isAutoDownloadAllowed,
  modelReadiness,
  UNVERIFIED_HASH,
  validateProviderBaseUrl,
  checkProviderEndpoint,
  maskSecret,
  MockLlmAdapter,
  MockSttAdapter,
  OpenAiCompatibleAdapter,
  NetworkDisabledError,
  extractActionItems,
  detectDueDate,
} from '../dist/index.js';

const seg = (id, text, start = 0, end = 8000) => ({
  id,
  revision_id: 'r1',
  track_id: 't1',
  speaker_id: null,
  start_ms: start,
  end_ms: end,
  text,
  language: 'fa',
  confidence: 0.9,
  flags: [],
});

test('model catalog contains multilingual whisper models only (no .en for Persian)', () => {
  assert.ok(DEFAULT_MODEL_MANIFESTS.length >= 4);
  for (const m of DEFAULT_MODEL_MANIFESTS) {
    assert.ok(!m.id.endsWith('.en'));
    assert.ok(m.languages.includes('fa'));
  }
});

test('validateProviderBaseUrl checks protocol and format', () => {
  assert.equal(validateProviderBaseUrl('https://api.example.com/v1').valid, true);
  assert.equal(validateProviderBaseUrl('file:///etc/passwd').valid, false);
  assert.equal(validateProviderBaseUrl('not-a-url').valid, false);
});

test('checkProviderEndpoint blocks SSRF targets', () => {
  assert.equal(checkProviderEndpoint('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(checkProviderEndpoint('http://169.254.169.254/x').blocked_by, 'PRIVATE_RANGE');
  assert.equal(checkProviderEndpoint('http://127.0.0.1:8080/v1').valid, false);
  assert.equal(checkProviderEndpoint('http://localhost:1234/v1').blocked_by, 'BLOCKED_LITERAL');
  assert.equal(checkProviderEndpoint('http://[::1]:11434/v1').valid, false);
  assert.equal(checkProviderEndpoint('http://10.0.0.5/v1').blocked_by, 'PRIVATE_RANGE');
  assert.equal(checkProviderEndpoint('https://sub.domain.internal/v1').valid, false);
  assert.equal(checkProviderEndpoint('ftp://example.com/').blocked_by, 'SCHEME');
  assert.equal(checkProviderEndpoint('https://user:pass@api.example.com/v1').blocked_by, 'USERINFO');
  assert.equal(checkProviderEndpoint('https://api.example.com:6666/v1').blocked_by, 'PORT');
  assert.equal(checkProviderEndpoint('https://api.example.com/v1').valid, true);
  // Local runtimes (ollama/LM Studio) are explicitly allowed by opt-in.
  assert.equal(
    checkProviderEndpoint('http://127.0.0.1:11434/v1', {
      allowLocalEndpoints: true,
      allowedPorts: [80, 443, 8080, 8443, 11434],
    }).valid,
    true
  );
});

test('maskSecret never returns the raw key', () => {
  assert.equal(maskSecret(null), 'none');
  assert.equal(maskSecret(undefined), 'none');
  const masked = maskSecret('sk-super-secret-value-123');
  assert.ok(!masked.includes('super'));
  assert.ok(!masked.includes('secret-value'));
  assert.match(masked, /^sk-\*+123$/);
  assert.equal(maskSecret('short'), '*****');
});

test('MockSttAdapter never fabricates speech inside capture gaps', async () => {
  const adapter = new MockSttAdapter({ segmentMs: 5000 });
  const segments = await adapter.transcribe({
    meeting_id: 'm1',
    track_id: 't1',
    revision_id: 'rev1',
    language: 'fa',
    duration_ms: 30000,
    coverage: [
      { start_ms: 0, end_ms: 10000, speech: true },
      { start_ms: 10000, end_ms: 20000, speech: false },
      { start_ms: 20000, end_ms: 30000, speech: true },
    ],
  });
  assert.ok(segments.length > 0);
  for (const s of segments) {
    const insideGap = s.start_ms >= 10000 && s.end_ms <= 20000;
    assert.equal(insideGap, false, `segment ${s.start_ms}-${s.end_ms} falls inside a gap`);
    assert.equal(s.revision_id, 'rev1');
    assert.equal(s.isMock ?? true, true);
  }
  assert.equal(adapter.isMock, true);
});

test('extractActionItems produces evidence-backed action items', () => {
  const items = extractActionItems(
    [
      seg('s1', 'قرار است سید تا پایان هفته گزارش کیفیت صدا را آماده کند.'),
      seg('s2', 'هوا امروز ابری است و باران می‌بارد.'),
      seg('s3', 'We will ship the release candidate before Friday.'),
    ],
    { participants: ['سید', 'مریم'] }
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].owner, 'سید');
  assert.ok(items[0].due_date_raw);
  assert.equal(items[0].evidence[0].segment_id, 's1');
  // Citation must be a literal slice of the source text.
  assert.ok(items[0].description.length > 0);
  const src = 'قرار است سید تا پایان هفته گزارش کیفیت صدا را آماده کند.';
  assert.equal(src.includes(items[0].evidence[0].quote), true);
});

test('detectDueDate keeps raw Persian date phrases instead of inventing ISO dates', () => {
  assert.equal(detectDueDate('تا ۱۵ فروردین تمام می‌شود'), '۱۵ فروردین');
  assert.equal(detectDueDate('قرار است تا پایان هفته گزارش آماده شود'), 'پایان هفته');
  assert.equal(detectDueDate('مقرر شد مریم شنبه ارسال کند'), 'شنبه');
  assert.equal(detectDueDate('We will ship before Friday'), 'Friday');
  assert.equal(detectDueDate('هیچ تاریخی در این جمله نیست'), null);
});

test('MockLlmAdapter resolves owners from participants', async () => {
  const adapter = new MockLlmAdapter();
  const minutes = await adapter.generateMinutes({
    meeting_id: 'm1',
    segments: [seg('s9', 'قرار است مریم تا پایان هفته لاگ‌ها را بررسی کند.')],
    participants: ['مریم', 'رضا'],
  });
  assert.equal(minutes.action_items.length, 1);
  assert.equal(minutes.action_items[0].owner, 'مریم');
  assert.equal(minutes.action_items[0].due_date_raw, 'پایان هفته');
  assert.equal(minutes.action_items[0].due_at, null, 'no ISO date is guessed');
});

test('MockLlmAdapter returns grounded minutes and no-evidence state', async () => {
  const adapter = new MockLlmAdapter();
  const segments = [seg('seg-1', 'مقرر شد بودجه به سه میلیون تومان کاهش یابد.')];
  const minutes = await adapter.generateMinutes({ meeting_id: 'm1', segments });
  assert.equal(minutes.is_mock, true);
  assert.ok(minutes.action_items.length >= 1);
  assert.ok(minutes.decisions.length >= 1);

  const hit = await adapter.answerQuestion('وضعیت بودجه چیست؟', segments);
  assert.equal(hit.has_evidence, true);
  assert.equal(hit.citations[0].segment_id, 'seg-1');

  const miss = await adapter.answerQuestion('زمان سفر فضایی؟', [
    seg('sX', 'درباره موتور رونویسی صحبت کردیم.'),
  ]);
  assert.equal(miss.has_evidence, false);
  assert.equal(miss.citations.length, 0);
});

test('OpenAiCompatibleAdapter refuses network without explicit consent', async () => {
  const adapter = new OpenAiCompatibleAdapter({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test-123456789',
    model: 'some-model',
  });
  const described = adapter.describe();
  assert.equal(described.network, false);
  assert.ok(!JSON.stringify(described).includes('sk-test-123456789'));
  await assert.rejects(() => adapter.probe(), NetworkDisabledError);
  await assert.rejects(
    () => adapter.generateMinutes({ meeting_id: 'm', segments: [] }),
    /capability probe/
  );
});

test('OpenAiCompatibleAdapter rejects unsafe base URLs at construction', () => {
  assert.throws(
    () => new OpenAiCompatibleAdapter({ baseUrl: 'http://169.254.169.254/v1' }),
    /Unsafe provider base URL/
  );
  assert.throws(
    () => new OpenAiCompatibleAdapter({ baseUrl: 'file:///etc/passwd' }),
    /Unsafe provider base URL/
  );
});

test('model manifests refuse unverified checksums (Section 5)', () => {
  // Every shipped default is deliberately unverified: no measured artifact exists here.
  assert.ok(DEFAULT_MODEL_MANIFESTS.length >= 4);
  for (const manifest of DEFAULT_MODEL_MANIFESTS) {
    const check = checkModelManifest(manifest);
    assert.equal(check.ok, false, `${manifest.id} must not be installable without a measured hash`);
    assert.equal(check.reason, 'hash_unverified');
    assert.equal(manifest.hash, UNVERIFIED_HASH);
  }
  const readiness = modelReadiness();
  assert.equal(readiness.installable, 0);
  assert.equal(readiness.awaiting_hash, DEFAULT_MODEL_MANIFESTS.length);
  assert.equal(readiness.total, DEFAULT_MODEL_MANIFESTS.length);
});

test('a verified manifest becomes installable, a corrupt one does not', () => {
  const base = DEFAULT_MODEL_MANIFESTS[0];
  const good = { ...base, hash: 'a'.repeat(64) };
  assert.equal(checkModelManifest(good).ok, true);
  assert.equal(checkModelManifest({ ...good, hash: 'not-a-hash' }).reason, 'hash_malformed');
  assert.equal(checkModelManifest({ ...good, license: '  ' }).reason, 'license_missing');
  assert.equal(checkModelManifest({ ...good, size_bytes: 0 }).reason, 'size_invalid');
  assert.equal(checkModelManifest({ ...good, languages: [] }).reason, 'languages_missing');
  assert.equal(checkModelManifest({ ...good, min_ram_mb: 0 }).reason, 'ram_unstated');
  assert.equal(checkModelManifest({ ...good, backend: 'magic' }).reason, 'backend_unsupported');
});

test('auto-download is limited to permissive licenses', () => {
  assert.equal(isAutoDownloadAllowed('MIT'), true);
  assert.equal(isAutoDownloadAllowed('apache-2.0'), true);
  assert.equal(isAutoDownloadAllowed('CC-BY-NC-4.0'), false, 'non-commercial needs explicit user confirmation');
  assert.equal(isAutoDownloadAllowed(''), false);
});
