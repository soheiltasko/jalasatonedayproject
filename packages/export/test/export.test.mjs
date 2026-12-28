import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportTranscriptTxt,
  exportTranscriptMarkdown,
  exportMeetingJson,
  exportSrt,
  exportVtt,
  exportActionItemsCsv,
} from '../dist/index.js';

const meeting = {
  id: 'm1',
  workspace_id: 'w1',
  title: 'جلسه بررسی محصول',
  started_at: '2026-12-28T10:00:00Z',
  timezone: 'Asia/Tehran',
  status: 'ready',
  mode: 'local',
  revision: 1,
  consent_state: 'granted',
};

const speakers = [{ id: 's1', meeting_id: 'm1', label: 'گوینده ۱', participant_id: null }];

const segments = [
  {
    id: 'seg1',
    revision_id: 'r1',
    track_id: 't1',
    speaker_id: 's1',
    start_ms: 0,
    end_ms: 4500,
    text: 'سلام به همه، جلسه را شروع می‌کنیم.',
    language: 'fa',
    confidence: 0.9,
    flags: [],
  },
];

test('exports TXT, Markdown, JSON, SRT, and VTT cleanly', () => {
  const txt = exportTranscriptTxt(meeting, segments, speakers);
  assert.ok(txt.includes('جلسه بررسی محصول'));
  assert.ok(txt.includes('گوینده ۱'));

  const md = exportTranscriptMarkdown(meeting, segments, speakers);
  assert.ok(md.includes('# جلسه بررسی محصول'));

  const json = JSON.parse(exportMeetingJson(meeting, segments, speakers));
  assert.equal(json.schema_version, '1.0.0');

  const srt = exportSrt(segments, speakers);
  assert.ok(srt.includes('00:00:00,000 --> 00:00:04,500'));

  const vtt = exportVtt(segments, speakers);
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(vtt.includes('00:00:00.000 --> 00:00:04.500'));
});

test('exportActionItemsCsv neutralizes formula injection', () => {
  const csv = exportActionItemsCsv([
    {
      id: 'a1',
      meeting_id: 'm1',
      artifact_id: null,
      description: '=CMD("calc")',
      owner_id: null,
      owner: '+danger',
      due_at: null,
      due_date_raw: 'فردا',
      status: 'proposed',
      evidence: [],
      verification: 'needs_review',
      inferred: false,
    },
  ]);
  assert.ok(csv.includes("'=CMD"));
  assert.ok(csv.includes("'+danger"));
});
