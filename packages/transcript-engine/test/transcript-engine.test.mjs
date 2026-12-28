import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePersianText,
  toLatinDigits,
  formatTimecode,
  stitchSegments,
  runQaPass,
} from '../dist/index.js';

test('normalizePersianText converts Arabic characters and fixes ZWNJ', () => {
  const input = 'كتاب  مي شود و كلاس هاي جديد';
  const out = normalizePersianText(input);
  assert.ok(out.includes('کتاب'));
  assert.ok(out.includes('کلاس'));
  assert.equal(normalizePersianText('می رود'), 'می\u200Cرود');
  assert.equal(toLatinDigits('۱۴۰۵/۱۰/۰۷'), '1405/10/07');
  assert.equal(formatTimecode(3661000), '01:01:01');
});

test('stitchSegments removes confirmed overlap duplicates', () => {
  const s1 = {
    id: '1', revision_id: 'r', track_id: 't', speaker_id: 'sp1',
    start_ms: 0, end_ms: 5000, text: 'امروز در مورد بودجه صحبت کردیم',
    language: 'fa', confidence: 0.9, flags: [],
  };
  const s2 = {
    id: '2', revision_id: 'r', track_id: 't', speaker_id: 'sp1',
    start_ms: 4000, end_ms: 9000, text: 'صحبت کردیم و تصمیم گرفتیم',
    language: 'fa', confidence: 0.9, flags: [],
  };
  const stitched = stitchSegments([s1, s2]);
  assert.equal(stitched.length, 2);
  assert.equal(stitched[1].text, 'و تصمیم گرفتیم');
  assert.ok(stitched[1].flags.includes('overlap'));
});

test('runQaPass detects gaps and repetition loops', () => {
  const findings = runQaPass(
    [
      {
        id: '1', revision_id: 'r', track_id: 't', speaker_id: null,
        start_ms: 0, end_ms: 5000, text: 'سلام سلام سلام سلام سلام سلام',
        language: 'fa', confidence: 0.5, flags: [],
      },
      {
        id: '2', revision_id: 'r', track_id: 't', speaker_id: null,
        start_ms: 30000, end_ms: 35000, text: 'ادامه جلسه',
        language: 'fa', confidence: 0.9, flags: [],
      },
    ],
    60000
  );
  assert.ok(findings.some((f) => f.code === 'REPETITION_LOOP'));
  assert.ok(findings.some((f) => f.code === 'GAP'));
});
