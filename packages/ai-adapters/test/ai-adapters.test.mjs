import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODEL_MANIFESTS,
  validateProviderBaseUrl,
  MockLlmAdapter,
} from '../dist/index.js';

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

test('MockLlmAdapter returns evidence-grounded answer or no-evidence state', async () => {
  const adapter = new MockLlmAdapter();
  const segments = [
    {
      id: 'seg-1', revision_id: 'r1', track_id: 't1', speaker_id: null,
      start_ms: 0, end_ms: 4000, text: 'بودجه سه‌ماهه اول تصویب شد.',
      language: 'fa', confidence: 0.9, flags: [],
    },
  ];
  const hit = await adapter.answerQuestion('وضعیت بودجه چیست؟', segments);
  assert.equal(hit.has_evidence, true);
  assert.equal(hit.citations[0].segment_id, 'seg-1');

  const miss = await adapter.answerQuestion('زمان سفر فضایی؟', segments);
  assert.equal(miss.has_evidence, false);
  assert.equal(miss.citations.length, 0);
});
