import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransitionMeetingStatus,
  assertMeetingTransition,
  validateEvidence,
  validateActionItem,
  computeCoverageSummary,
} from '../dist/index.js';

test('meeting state machine allows valid transitions and rejects invalid ones', () => {
  assert.equal(canTransitionMeetingStatus('draft', 'recording'), true);
  assert.equal(canTransitionMeetingStatus('recording', 'paused'), true);
  assert.equal(canTransitionMeetingStatus('paused', 'recording'), true);
  assert.equal(canTransitionMeetingStatus('recording', 'finalizing'), true);
  assert.equal(canTransitionMeetingStatus('ready', 'approved'), true);
  assert.equal(canTransitionMeetingStatus('draft', 'approved'), false);
  assert.throws(() => assertMeetingTransition('draft', 'approved'));
});

test('validateEvidence verifies segment existence, range and quote match', () => {
  const seg = {
    id: 'seg-1',
    revision_id: 'rev-1',
    track_id: 'trk-1',
    speaker_id: 'spk-1',
    start_ms: 1000,
    end_ms: 5000,
    text: 'گزارش مالی باید تا سه‌شنبه ارسال شود.',
    language: 'fa',
    confidence: 0.92,
    flags: [],
  };
  const map = new Map([[seg.id, seg]]);

  const ok = validateEvidence(
    {
      segment_id: 'seg-1',
      start_ms: 1000,
      end_ms: 4000,
      quote: 'گزارش مالی',
    },
    map
  );
  assert.equal(ok.valid, true);

  const badQuote = validateEvidence(
    {
      segment_id: 'seg-1',
      start_ms: 1000,
      end_ms: 4000,
      quote: 'متن ناموجود',
    },
    map
  );
  assert.equal(badQuote.valid, false);
  assert.equal(badQuote.issues[0].code, 'EVIDENCE_QUOTE_MISMATCH');

  const missingSeg = validateEvidence(
    {
      segment_id: 'missing',
      start_ms: 0,
      end_ms: 100,
      quote: 'x',
    },
    map
  );
  assert.equal(missingSeg.valid, false);
  assert.equal(missingSeg.issues[0].code, 'EVIDENCE_SEGMENT_NOT_FOUND');
});

test('validateActionItem flags missing evidence', () => {
  const res = validateActionItem(
    {
      id: 'act-1',
      meeting_id: 'm-1',
      artifact_id: null,
      description: 'ارسال گزارش',
      owner_id: null,
      due_at: null,
      due_date_raw: null,
      status: 'proposed',
      evidence: [],
      verification: 'needs_review',
      inferred: false,
    },
    new Map()
  );
  assert.equal(res.valid, false);
  assert.equal(res.issues[0].code, 'ACTION_MISSING_EVIDENCE');
});

test('computeCoverageSummary accounts for final vs unresolved spans', () => {
  const summary = computeCoverageSummary(
    [
      { id: '1', track_id: 't1', start_ms: 0, end_ms: 6000, status: 'speech', reason: null },
      { id: '2', track_id: 't1', start_ms: 6000, end_ms: 8000, status: 'silence_verified', reason: null },
      { id: '3', track_id: 't1', start_ms: 8000, end_ms: 10000, status: 'uncertain', reason: 'low_snr' },
    ],
    10000
  );
  assert.equal(summary.accounted_ms, 8000);
  assert.equal(summary.unresolved_ms, 2000);
  assert.equal(summary.coverage_ratio, 0.8);
  assert.equal(summary.speech_ms, 6000);
});
