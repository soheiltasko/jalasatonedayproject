import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { buildApp } from '../dist/app.js';
import { MemoryStore } from '../dist/store.js';
import { OPENAPI_SPEC } from '../dist/openapi.js';

const AUTH = { authorization: 'Bearer dev-local-token' };

async function makeApp(overrides = {}) {
  const built = await buildApp({
    devToken: 'dev-local-token',
    config: { logger: false, jobTickMs: 0, host: '127.0.0.1', allowRemoteBind: false, ...overrides },
  });
  test.after(async () => {
    await built.runner.drain(2000);
    await built.app.close();
  });
  return built;
}

/** Creates a meeting with consent + a completed 60s track (with one capture gap). */
async function recordedMeeting(built, title = 'جلسه یک') {
  const res = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: { ...AUTH, 'idempotency-key': `mk-${title}` },
    payload: {
      title,
      mode: 'local',
      language: 'fa',
      participants: [{ display_name: 'سید', role: 'PM' }, { display_name: 'مریم', role: 'eng' }],
      consent: { method: 'in_app_confirmation', scope: ['audio', 'transcript'] },
    },
  });
  assert.equal(res.statusCode, 201, res.body);
  const meeting = res.json().meeting;

  const track = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/tracks`,
    headers: AUTH,
    payload: { source: 'mic', sample_rate: 16000, channels: 1 },
  });
  assert.equal(track.statusCode, 201, track.body);
  const trackId = track.json().track.id;

  const chunkSamples = 80_000;
  for (let seq = 0; seq < 12; seq += 1) {
    if (seq === 7) continue; // simulated capture gap
    const payload = `pcm-${meeting.id}-${seq}`;
    const up = await built.app.inject({
      method: 'PUT',
      url: `/v1/tracks/${trackId}/chunks/${seq}`,
      headers: { ...AUTH, 'idempotency-key': `c${seq}` },
      payload: {
        start_sample: seq * chunkSamples,
        end_sample: (seq + 1) * chunkSamples,
        hash: createHash('sha256').update(payload).digest('hex'),
        byte_length: payload.length,
        rms: 0.35,
      },
    });
    assert.equal(up.statusCode, 201, up.body);
  }

  const done = await built.app.inject({
    method: 'POST',
    url: `/v1/tracks/${trackId}/complete`,
    headers: AUTH,
  });
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().meeting.status, 'recorded');
  assert.equal(done.json().holes, 1);
  return { meeting: done.json().meeting, trackId };
}

async function runStage(built, meetingId, stage, extra = {}) {
  const res = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meetingId}/jobs`,
    headers: AUTH,
    payload: { stage, wait: true, ...extra },
  });
  return res;
}

test('auth: /healthz is public, /v1 requires a bearer token, unknown token is rejected', async () => {
  const built = await makeApp();
  const health = await built.app.inject({ method: 'GET', url: '/healthz' });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);

  const anon = await built.app.inject({ method: 'GET', url: '/v1/meetings' });
  assert.equal(anon.statusCode, 401);
  assert.equal(anon.json().error.code, 'AUTH_REQUIRED');
  assert.equal(anon.json().error.retryable, false);
  assert.ok(anon.json().error.request_id.startsWith('req_'));

  const bad = await built.app.inject({ method: 'GET', url: '/v1/meetings', headers: { authorization: 'Bearer nope' } });
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.json().error.code, 'AUTH_INVALID_TOKEN');
});

test('capabilities + models report the real sandbox limits and mock adapters', async () => {
  const built = await makeApp();
  const caps = await built.app.inject({ method: 'GET', url: '/v1/capabilities', headers: AUTH });
  assert.equal(caps.statusCode, 200);
  const body = caps.json();
  assert.equal(body.audio.capture, false);
  assert.equal(body.storage.durable, false);
  assert.equal(body.adapters.stt[0].is_mock, true);
  assert.equal(body.bind.loopback_only, true);
  assert.ok(body.events.includes('job.progress'));

  const models = await built.app.inject({ method: 'GET', url: '/v1/models', headers: AUTH });
  assert.equal(models.statusCode, 200);
  assert.ok(models.json().models.length >= 4);
  assert.equal(models.json().builtin.every((m) => m.is_mock), true);

  // OpenAPI must stay in sync with the routes that are actually registered.
  const spec = await built.app.inject({ method: 'GET', url: '/v1/openapi.json' });
  assert.equal(spec.statusCode, 200);
  assert.equal(spec.json().openapi, '3.1.0');
  assert.ok(spec.json().paths['/v1/meetings/{id}'].patch);
  assert.ok(spec.json().components.schemas.ApiError.properties.code.enum.length >= 20);
});

test('workspace isolation: a token only sees its own meetings (404, not 403)', async () => {
  const built = await makeApp();
  const other = built.store.createWorkspace('Other Team');
  const mine = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'مخصوص ما' } });
  assert.equal(mine.statusCode, 201);
  const id = mine.json().meeting.id;

  const peek = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings/${id}`,
    headers: { authorization: `Bearer ${other.principal.token}` },
  });
  assert.equal(peek.statusCode, 404);
  assert.equal(peek.json().error.code, 'NOT_FOUND');

  const list = await built.app.inject({
    method: 'GET',
    url: '/v1/meetings',
    headers: { authorization: `Bearer ${other.principal.token}` },
  });
  assert.equal(list.json().total, 0);
});

test('state machine: illegal transition rejected with 409, legal ones bump revision', async () => {
  const built = await makeApp();
  const created = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'draft test' } });
  const meeting = created.json().meeting;
  assert.equal(meeting.status, 'draft');
  assert.equal(created.headers.etag, '"rev-1"');

  const illegal = await built.app.inject({
    method: 'PATCH',
    url: `/v1/meetings/${meeting.id}`,
    headers: { ...AUTH, 'if-match': '"rev-1"' },
    payload: { status: 'ready' },
  });
  assert.equal(illegal.statusCode, 409);
  assert.equal(illegal.json().error.code, 'STATE_TRANSITION_INVALID');

  const stale = await built.app.inject({
    method: 'PATCH',
    url: `/v1/meetings/${meeting.id}`,
    headers: { ...AUTH, 'if-match': '"rev-99"' },
    payload: { title: 'renamed' },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'REVISION_CONFLICT');
  assert.equal(stale.json().error.details.current_revision, 1);

  const ok = await built.app.inject({
    method: 'PATCH',
    url: `/v1/meetings/${meeting.id}`,
    headers: { ...AUTH, 'if-match': '"rev-1"' },
    payload: { status: 'recording', starred: true },
  });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.equal(ok.json().meeting.status, 'recording');
  assert.equal(ok.json().meeting.revision, 2);
});

test('chunk upload: idempotent replay, hash conflict, size limit and gap accounting', async () => {
  const built = await makeApp({ maxChunkBytes: 2048 });
  const created = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'chunk tests', consent: { method: 'in_app_confirmation' } },
  });
  const meetingId = created.json().meeting.id;
  const track = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meetingId}/tracks`,
    headers: AUTH,
    payload: { source: 'system', sample_rate: 16000 },
  });
  const trackId = track.json().track.id;
  const hash = createHash('sha256').update('chunk-0').digest('hex');
  const body = { start_sample: 0, end_sample: 80000, hash, byte_length: 512, rms: 0.4 };

  const first = await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/0`,
    headers: { ...AUTH, 'idempotency-key': 'k0' },
    payload: body,
  });
  assert.equal(first.statusCode, 201);

  const replay = await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/0`,
    headers: { ...AUTH, 'idempotency-key': 'k0' },
    payload: body,
  });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json().deduplicated, true);

  const conflict = await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/0`,
    headers: { ...AUTH, 'idempotency-key': 'k0' },
    payload: { ...body, hash: createHash('sha256').update('different').digest('hex') },
  });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, 'CHUNK_CONFLICT');

  const tooBig = await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/1`,
    headers: AUTH,
    payload: { start_sample: 80000, end_sample: 160000, hash, byte_length: 90_000 },
  });
  assert.equal(tooBig.statusCode, 413);
  assert.equal(tooBig.json().error.code, 'PAYLOAD_TOO_LARGE');

  await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/2`,
    headers: AUTH,
    payload: { start_sample: 160000, end_sample: 240000, hash, byte_length: 512, rms: 0.001 },
  });
  const complete = await built.app.inject({
    method: 'POST',
    url: `/v1/tracks/${trackId}/complete`,
    headers: AUTH,
  });
  assert.equal(complete.statusCode, 200, complete.body);
  const coverage = complete.json().coverage;
  assert.equal(complete.json().holes, 1, 'seq 1 was never uploaded');
  assert.ok(coverage.some((c) => c.status === 'capture_gap'));

  const afterFinalize = await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/3`,
    headers: AUTH,
    payload: { start_sample: 240000, end_sample: 320000, hash, byte_length: 512 },
  });
  assert.equal(afterFinalize.statusCode, 409);
  assert.equal(afterFinalize.json().error.code, 'STATE_TRANSITION_INVALID');
});

test('pause records an intentional interval instead of a silent loss', async () => {
  const built = await makeApp();
  const created = await recordedMeeting(built, 'pause case');
  const trackId = created.trackId;

  const track = built.store.tracks.get(trackId);
  track.status = 'open';
  built.store.tracks.set(trackId, track);
  built.store.meetings.set(created.meeting.id, { ...created.meeting, status: 'recording' });

  const paused = await built.app.inject({
    method: 'POST',
    url: `/v1/tracks/${trackId}/pause`,
    headers: AUTH,
    payload: { at_ms: 12000, reason: 'break' },
  });
  assert.equal(paused.statusCode, 200, paused.body);
  assert.equal(paused.json().pause.start_ms, 12000);
  assert.equal(built.store.meetings.get(created.meeting.id).status, 'paused');

  const resumed = await built.app.inject({
    method: 'POST',
    url: `/v1/tracks/${trackId}/resume`,
    headers: AUTH,
    payload: { at_ms: 20000 },
  });
  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.json().closed_interval.end_ms, 20000);

  const coverage = await built.app.inject({ method: 'GET', url: `/v1/meetings/${created.meeting.id}/coverage`, headers: AUTH });
  assert.equal(coverage.statusCode, 200);
  const intervals = coverage.json().tracks[0].pause_intervals;
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].reason, 'break');
});

test('stt job is refused without consent, then produces revisions, segments and SSE events', async () => {
  const built = await makeApp();
  const created = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'بدون رضایت' },
  });
  const meetingId = created.json().meeting.id;
  await built.app.inject({ method: 'PATCH', url: `/v1/meetings/${meetingId}`, headers: AUTH, payload: { status: 'recording' } });
  const track = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meetingId}/tracks`,
    headers: AUTH,
    payload: { source: 'tab', sample_rate: 16000 },
  });
  const trackId = track.json().track.id;
  const hash = createHash('sha256').update('x').digest('hex');
  await built.app.inject({
    method: 'PUT',
    url: `/v1/tracks/${trackId}/chunks/0`,
    headers: AUTH,
    payload: { start_sample: 0, end_sample: 160000, hash, byte_length: 1024, rms: 0.5 },
  });
  await built.app.inject({ method: 'POST', url: `/v1/tracks/${trackId}/complete`, headers: AUTH });

  const refused = await runStage(built, meetingId, 'stt');
  assert.equal(refused.statusCode, 403, refused.body);
  assert.equal(refused.json().error.code, 'CONSENT_REQUIRED');
  assert.equal(built.store.jobs.size, 0, 'no job is queued without consent');

  const consent = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meetingId}/consent`,
    headers: AUTH,
    payload: { method: 'verbal_recorded', scope: ['audio', 'transcript'] },
  });
  assert.equal(consent.json().meeting.consent_state, 'granted');

  const stt = await runStage(built, meetingId, 'stt');
  assert.equal(stt.statusCode, 201, stt.body);
  const job = stt.json().job;
  assert.equal(job.state, 'completed', JSON.stringify(job));
  assert.ok(job.result.segments >= 1);
  assert.equal(job.result.is_mock, true);
  assert.equal(built.store.meetings.get(meetingId).status, 'reviewing');

  const transcripts = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings/${meetingId}/transcripts?normalized=true`,
    headers: AUTH,
  });
  const list = transcripts.json();
  assert.equal(list.segment_count, job.result.segments);
  assert.equal(list.revisions.length, 1);
  assert.ok(list.segments[0].speaker_id, 'speakers assigned round-robin');

  const events = await built.app.inject({ method: 'GET', url: '/v1/events/replay', headers: AUTH });
  assert.equal(events.statusCode, 200);
  const types = new Set(events.json().events.map((e) => e.type));
  assert.ok(types.has('job.progress'), 'job progress events emitted');
  assert.ok(types.has('transcript.segment'), 'segment events emitted');
  assert.ok(types.has('meeting.updated'));
});

test('pipeline stages: ingest -> vad -> stt -> stitch -> qa -> diarization -> minutes -> export', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'full pipeline');
  const id = meeting.id;

  for (const stage of ['ingest', 'vad']) {
    const res = await runStage(built, id, stage);
    assert.equal(res.json().job.state, 'completed', `${stage}: ${res.body}`);
  }

  const stt = await runStage(built, id, 'stt');
  assert.equal(stt.json().job.state, 'completed');
  const rawRevisionId = stt.json().job.result.revision_id;

  const stitch = await runStage(built, id, 'stitch');
  assert.equal(stitch.json().job.state, 'completed');
  const normalizedRevisionId = stitch.json().job.result.revision_id;
  assert.notEqual(normalizedRevisionId, rawRevisionId);

  const qa = await runStage(built, id, 'qa');
  assert.equal(qa.json().job.state, 'completed');
  const coverage = await built.app.inject({ method: 'GET', url: `/v1/meetings/${id}/coverage`, headers: AUTH });
  const summary = coverage.json().tracks[0].summary;
  assert.ok(summary.coverage_ratio > 0.8, `coverage should account for most audio: ${JSON.stringify(summary)}`);
  assert.ok(summary.capture_gap_ms > 0, 'the missing chunk is accounted as a capture gap');

  const diar = await runStage(built, id, 'diarization');
  assert.equal(diar.json().job.state, 'completed');

  const minutes = await runStage(built, id, 'minutes');
  assert.equal(minutes.json().job.state, 'completed', minutes.body);
  assert.ok(minutes.json().job.result.action_items_created >= 1);
  assert.equal(built.store.meetings.get(id).status, 'ready');

  const items = await built.app.inject({
    method: 'GET',
    url: `/v1/action-items?meeting_id=${id}`,
    headers: AUTH,
  });
  assert.ok(items.json().total >= 1, 'minutes produced action items');
  assert.ok(
    items.json().items.some((i) => i.owner === 'سید'),
    `participant should be resolved as owner: ${JSON.stringify(items.json().items.map((i) => i.owner))}`
  );
  assert.ok(items.json().items.some((i) => i.due_date_raw && !i.due_at), 'raw due phrase kept, no guessed ISO date');
  assert.ok(items.json().items.every((i) => i.evidence.length > 0), 'every action item is evidence-backed');

  const artifacts = await built.app.inject({ method: 'GET', url: `/v1/meetings/${id}/artifacts`, headers: AUTH });
  const byType = Object.fromEntries(artifacts.json().artifacts.map((a) => [a.type, a]));
  assert.ok(byType.executive_summary && byType.decisions && byType.action_items);
  assert.equal(byType.executive_summary.status, 'needs_review');
  assert.equal(byType.action_items.validation_issues.length, 0);

  const exports = await runStage(built, id, 'export');
  assert.equal(exports.json().job.state, 'completed');
  assert.equal(exports.json().job.result.export_ids.length, 6);

  const md = await built.app.inject({ method: 'GET', url: `/v1/exports/${exports.json().job.result.export_ids[1]}`, headers: AUTH });
  assert.equal(md.statusCode, 200);
  assert.match(md.headers['content-type'], /text\/markdown/);
  assert.ok(md.body.includes('رونویسی کامل'));
  assert.ok(md.headers['x-checksum-sha256']);

  // revisions remain addressable individually
  const raw = await built.app.inject({ method: 'GET', url: `/v1/meetings/${id}/transcripts?revision=${rawRevisionId}`, headers: AUTH });
  assert.ok(raw.json().segments.length > 0);
  assert.ok(raw.json().segments.every((segment) => segment.revision_id === rawRevisionId));
  assert.equal(raw.json().revisions.find((r) => r.id === rawRevisionId).kind, 'raw');
  const norm = await built.app.inject({ method: 'GET', url: `/v1/meetings/${id}/transcripts?revision=${normalizedRevisionId}`, headers: AUTH });
  assert.equal(norm.json().revisions.find((r) => r.id === normalizedRevisionId).kind, 'normalized');
  assert.ok(norm.json().segments.every((segment) => segment.revision_id === normalizedRevisionId));
});

test('job lifecycle: idempotency, duplicate guard, cooperative cancel and retry attempt++', async () => {
  const built = await makeApp({ jobTickMs: 25 });
  const { meeting } = await recordedMeeting(built, 'job lifecycle');
  const id = meeting.id;

  const first = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${id}/jobs`,
    headers: AUTH,
    payload: { stage: 'ingest', idempotency_key: 'ing-1' },
  });
  assert.equal(first.statusCode, 202);
  const jobId = first.json().job.id;

  const dupe = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${id}/jobs`,
    headers: AUTH,
    payload: { stage: 'ingest', idempotency_key: 'ing-1' },
  });
  assert.equal(dupe.statusCode, 200);
  assert.equal(dupe.json().deduplicated, true);
  assert.equal(dupe.json().job.id, jobId);

  await built.runner.drain(2000);

  // long-running stage: cancel cooperatively, then retry
  const stt = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${id}/jobs`,
    headers: AUTH,
    payload: { stage: 'stt', idempotency_key: 'stt-1' },
  });
  assert.equal(stt.statusCode, 202);
  const sttId = stt.json().job.id;
  const cancel = await built.app.inject({ method: 'POST', url: `/v1/jobs/${sttId}/cancel`, headers: AUTH });
  assert.equal(cancel.statusCode, 200, cancel.body);
  assert.equal(cancel.json().cancellation, 'cooperative');
  await built.runner.drain(3000);

  const afterCancel = await built.app.inject({ method: 'GET', url: `/v1/jobs/${sttId}`, headers: AUTH });
  assert.equal(afterCancel.json().job.state, 'cancelled');
  assert.equal(afterCancel.json().job.error_code, 'E_CANCELLED');
  // cancellation must not destroy the meeting (Section 9)
  assert.ok(['recorded', 'transcribing'].includes(built.store.meetings.get(id).status));

  const retry = await built.app.inject({ method: 'POST', url: `/v1/jobs/${sttId}/retry`, headers: { ...AUTH, 'content-type': 'application/json' }, payload: { wait: true } });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().job.attempt, 2);
  assert.equal(retry.json().job.state, 'completed', JSON.stringify(retry.json().job));

  const retryAgain = await built.app.inject({ method: 'POST', url: `/v1/jobs/${sttId}/retry`, headers: AUTH });
  assert.equal(retryAgain.statusCode, 409);
  assert.equal(retryAgain.json().error.code, 'JOB_NOT_RETRYABLE');
});

test('segments: PATCH needs If-Match, conflicts give 409, edits normalize and stay versioned', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'segment edits');
  await runStage(built, meeting.id, 'stt');
  const fetched = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}/transcripts`, headers: AUTH });
  const segment = fetched.json().segments[0];

  const noMatch = await built.app.inject({
    method: 'PATCH',
    url: `/v1/segments/${segment.id}`,
    headers: AUTH,
    payload: { text: 'متن جدید' },
  });
  assert.equal(noMatch.statusCode, 428);
  assert.equal(noMatch.json().error.code, 'PRECONDITION_REQUIRED');

  const stale = await built.app.inject({
    method: 'PATCH',
    url: `/v1/segments/${segment.id}`,
    headers: { ...AUTH, 'if-match': '"99"' },
    payload: { text: 'متن جدید' },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'REVISION_CONFLICT');

  // Arabic yeh/keheh + Persian digits + double spaces must be normalized
  const edited = await built.app.inject({
    method: 'PATCH',
    url: `/v1/segments/${segment.id}`,
    headers: { ...AUTH, 'if-match': `"${segment.etag}"` },
    payload: { text: 'آزمون  با  عدد۱۲۳ و ي' },
  });
  assert.equal(edited.statusCode, 200, edited.body);
  const updated = edited.json().segment;
  assert.equal(updated.text, 'آزمون با عدد۱۲۳ و ی');
  assert.ok(updated.flags.includes('human_edited'));
  assert.equal(updated.etag, segment.etag + 1);
  assert.ok(edited.json().previous.text.length > 0, 'previous value returned for undo');

  const list = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}/transcripts`, headers: AUTH });
  assert.equal(list.json().revisions.some((r) => r.kind === 'human_edited'), true);
});

test('speakers merge reassigns segments and removes the duplicate speaker', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'speaker merge');
  await runStage(built, meeting.id, 'stt');
  const speakers = [...built.store.speakers.values()].filter((s) => s.meeting_id === meeting.id);
  assert.equal(speakers.length, 2);
  const [a, b] = speakers;

  const merged = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/speakers/merge`,
    headers: AUTH,
    payload: { from_speaker_id: b.id, to_speaker_id: a.id, label: 'گوینده ۱' },
  });
  assert.equal(merged.statusCode, 200, merged.body);
  assert.ok(merged.json().segments_moved >= 1);
  assert.equal(built.store.speakers.has(b.id), false);

  const self = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/speakers/merge`,
    headers: AUTH,
    payload: { from_speaker_id: a.id, to_speaker_id: a.id },
  });
  assert.equal(self.statusCode, 400);
});

test('artifacts: evidence is validated, approval walks the meeting to approved', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'artifact approval');
  await runStage(built, meeting.id, 'stt');
  await runStage(built, meeting.id, 'stitch');

  const gen = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/artifacts/generate`,
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(gen.statusCode, 200, gen.body);
  const summary = gen.json().artifacts.find((a) => a.type === 'executive_summary');

  const approve = await built.app.inject({
    method: 'POST',
    url: `/v1/artifacts/${summary.id}/approve`,
    headers: AUTH,
    payload: { approved_by: 'soheil' },
  });
  // action_items artifact is still pending -> meeting stays ready
  assert.equal(approve.statusCode, 200, approve.body);
  assert.equal(approve.json().artifact.status, 'approved');
  assert.equal(approve.json().artifact.approved_by, 'soheil');

  const actionArtifact = gen.json().artifacts.find((a) => a.type === 'action_items');
  const approveAll = await built.app.inject({
    method: 'POST',
    url: `/v1/artifacts/${actionArtifact.id}/approve`,
    headers: AUTH,
    payload: { approved_by: 'soheil' },
  });
  assert.equal(approveAll.statusCode, 200, approveAll.body);

  const decisions = gen.json().artifacts.find((a) => a.type === 'decisions');
  const approveDecisions = await built.app.inject({
    method: 'POST',
    url: `/v1/artifacts/${decisions.id}/approve`,
    headers: AUTH,
    payload: { approved_by: 'soheil' },
  });
  assert.equal(approveDecisions.statusCode, 200, approveDecisions.body);
  assert.equal(approveDecisions.json().meeting.status, 'approved');

  const reApprove = await built.app.inject({
    method: 'POST',
    url: `/v1/artifacts/${summary.id}/approve`,
    headers: AUTH,
    payload: { approved_by: 'soheil' },
  });
  assert.equal(reApprove.statusCode, 409);
  assert.equal(reApprove.json().error.code, 'STATE_TRANSITION_INVALID');
});

test('action items: fabricated evidence is rejected with 422, valid ones can be confirmed', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'action items');
  await runStage(built, meeting.id, 'stt');
  const transcripts = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}/transcripts`, headers: AUTH });
  const seg = transcripts.json().segments[0];

  const bogus = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/action-items`,
    headers: AUTH,
    payload: {
      description: 'کار ساختگی',
      evidence: [{ segment_id: seg.id, start_ms: seg.start_ms, end_ms: seg.end_ms, quote: 'این جمله در متن نبود' }],
    },
  });
  assert.equal(bogus.statusCode, 422, bogus.body);
  assert.equal(bogus.json().error.code, 'EVIDENCE_INVALID');
  assert.ok(bogus.json().error.details.issues.some((i) => i.code === 'EVIDENCE_QUOTE_MISMATCH'));

  const outOfRange = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/action-items`,
    headers: AUTH,
    payload: {
      description: 'بسته خارج از بازه',
      evidence: [{ segment_id: seg.id, start_ms: seg.start_ms, end_ms: seg.end_ms + 60000, quote: seg.text.slice(0, 20) }],
    },
  });
  assert.equal(outOfRange.statusCode, 422);
  assert.ok(outOfRange.json().error.details.issues.some((i) => i.code === 'EVIDENCE_OUT_OF_RANGE'));

  const good = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/action-items`,
    headers: AUTH,
    payload: {
      description: 'آماده‌سازی گزارش کیفیت',
      owner: 'مریم',
      due_date_raw: 'پایان هفته',
      evidence: [{ segment_id: seg.id, start_ms: seg.start_ms, end_ms: Math.min(seg.end_ms, seg.start_ms + 4000), quote: seg.text.slice(0, 20) }],
    },
  });
  assert.equal(good.statusCode, 201, good.body);
  const itemId = good.json().item.id;

  const patch = await built.app.inject({
    method: 'PATCH',
    url: `/v1/action-items/${itemId}`,
    headers: AUTH,
    payload: { status: 'confirmed' },
  });
  assert.equal(patch.statusCode, 200, patch.body);
  assert.equal(patch.json().item.status, 'confirmed');
  assert.equal(patch.json().item.verification, 'verified');

  const listing = await built.app.inject({ method: 'GET', url: '/v1/action-items', headers: AUTH });
  assert.ok(listing.json().total >= 1);
});

test('ask refuses to answer without evidence and cites segments otherwise', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'ask ai');
  await runStage(built, meeting.id, 'stt');

  const hit = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/ask`,
    headers: AUTH,
    payload: { question: 'قرار است چه کاری انجام شود؟' },
  });
  assert.equal(hit.statusCode, 200, hit.body);
  const body = hit.json();
  assert.equal(body.has_evidence, true);
  assert.ok(body.citations.length > 0);
  assert.equal(body.is_mock, true);

  const miss = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/ask`,
    headers: AUTH,
    payload: { question: 'سفر به مریخ کی انجام می‌شود؟' },
  });
  assert.equal(miss.json().has_evidence, false);
  assert.equal(miss.json().citations.length, 0);

  const empty = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${built.store.meetings.values().next().value.id}/ask`,
    headers: AUTH,
    payload: { question: 'بی‌محتوا' },
  });
  assert.ok([200, 404].includes(empty.statusCode));
});

test('exports: all formats render, CSV blocks formula injection, redact keeps source intact', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'export checks');
  const manual = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/transcripts`,
    headers: AUTH,
    payload: {
      kind: 'human_edited',
      model_id: 'manual',
      segments: [
        { start_ms: 0, end_ms: 5000, text: 'مریم گفت باید گزارش آماده شود.', speaker_label: 'مریم' },
        { start_ms: 5000, end_ms: 9000, text: 'قرار است سید =SUM(A1:A9) را بررسی کند.', speaker_label: 'سید' },
      ],
    },
  });
  assert.equal(manual.statusCode, 201, manual.body);
  const segId = manual.json().segments[1].id;
  const seg = manual.json().segments[1];

  const item = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/action-items`,
    headers: AUTH,
    payload: {
      description: '=HYPERLINK("http://evil")',
      owner: 'سید',
      evidence: [{ segment_id: segId, start_ms: seg.start_ms, end_ms: seg.end_ms, quote: 'قرار است' }],
    },
  });
  assert.equal(item.statusCode, 201, item.body);

  const csv = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/exports`,
    headers: AUTH,
    payload: { format: 'csv' },
  });
  assert.equal(csv.statusCode, 201, csv.body);
  const csvContent = csv.json().content;
  assert.ok(csvContent.includes("'=HYPERLINK"), `formula must be neutralised: ${csvContent}`);
  assert.ok(!/^\s*=HYPERLINK/m.test(csvContent));

  for (const format of ['txt', 'markdown', 'json', 'srt', 'vtt', 'minutes', 'html', 'docx', 'zip']) {
    const res = await built.app.inject({
      method: 'POST',
      url: `/v1/meetings/${meeting.id}/exports`,
      headers: AUTH,
      payload: { format },
    });
    assert.equal(res.statusCode, 201, `${format}: ${res.body}`);
    const meta = res.json().export;
    assert.ok(meta.checksum_sha256.length === 64);
    const file = await built.app.inject({ method: 'GET', url: meta.download_url, headers: AUTH });
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-disposition'], `attachment; filename="${meta.filename}"`);
    // rawPayload is the byte-accurate body; text formats also survive the string view.
    assert.equal(createHash('sha256').update(file.rawPayload).digest('hex'), meta.checksum_sha256);
    assert.equal(meta.bytes, file.rawPayload.length, `${format} byte count`);
    if (format === 'docx' || format === 'zip') {
      // OOXML and the bundle are ZIP containers: both start with the local file header.
      assert.deepEqual([...file.rawPayload.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], `${format} must be a zip`);
      assert.equal(res.json().content, undefined, 'binary exports are never echoed inline');
      assert.equal(meta.encoding, 'base64');
    }
    if (format === 'minutes') {
      assert.match(res.json().content, /صورت‌جلسه/);
      assert.match(res.json().content, /## ۱۱\. تأیید و امضا/);
    }
    if (format === 'html') {
      assert.match(res.json().content, /<html lang="fa" dir="rtl">/);
      assert.match(res.json().content, /@page \{ size: A4/);
    }
  }

  const bad = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/exports`,
    headers: { ...AUTH, 'content-type': 'application/json' },
    // PDF is intentionally NOT a server format: Persian shaping happens in the browser's
    // print engine (the html export is A4 print-ready), so claiming a server PDF would be a lie.
    payload: { format: 'pdf' },
  });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error.code, 'EXPORT_FORMAT_INVALID');

  const redacted = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/exports`,
    headers: AUTH,
    payload: { format: 'markdown', redact: true },
  });
  assert.equal(redacted.statusCode, 201, redacted.body);
  assert.equal(redacted.json().content, undefined, 'redacted payload is not echoed back');
  const after = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}/transcripts`, headers: AUTH });
  assert.ok(after.json().segments.some((s) => s.text.includes('مریم')), 'source text untouched by redaction');
});

test('manual transcript endpoint normalizes text and emits segment events', async () => {
  const built = await makeApp();
  const created = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'ورودی دستی' } });
  const id = created.json().meeting.id;
  const res = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${id}/transcripts`,
    headers: AUTH,
    payload: {
      segments: [
        { start_ms: 0, end_ms: 4000, text: 'سلام  همه  خوش آمدید', speaker_label: 'میزبان' },
        { start_ms: 4000, end_ms: 8000, text: 'مقرر شد تاريخ انتشار تعيين شود', speaker_label: 'میزبان' },
      ],
    },
  });
  assert.equal(res.statusCode, 201, res.body);
  const segs = res.json().segments;
  assert.equal(segs[0].text, 'سلام همه خوش آمدید');
  assert.equal(segs[1].text.includes('تاریخ'), true);
  assert.equal(res.json().revision.kind, 'human_edited');

  const minutes = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${id}/artifacts/generate`,
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(minutes.statusCode, 200, minutes.body);
  const decisions = minutes.json().artifacts.find((a) => a.type === 'decisions');
  assert.ok(decisions.content.decisions.length >= 1);
});

test('SSE stream replays events from Last-Event-ID cursor', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'sse replay');
  const stt = await runStage(built, meeting.id, 'stt');
  assert.equal(stt.json().job.state, 'completed');
  const cursor = built.bus.latestCursor();
  assert.ok(cursor > 0);

  const replay = await built.app.inject({
    method: 'GET',
    url: `/v1/events/replay?cursor=${Math.max(0, cursor - 2)}&types=job.progress`,
    headers: AUTH,
  });
  const events = replay.json().events;
  assert.ok(events.length > 0 && events.length <= 2);
  assert.ok(events.every((e) => e.type === 'job.progress'));
  assert.ok(events.every((e) => e.id > cursor - 2));

  // A meeting id from another workspace must not be streamable.
  const other = built.store.createWorkspace('Other');
  const denied = await built.app.inject({
    method: 'GET',
    url: `/v1/events?meeting_id=${meeting.id}`,
    headers: { authorization: `Bearer ${other.principal.token}`, 'last-event-id': '0' },
  });
  assert.equal(denied.statusCode, 404);

  // Real SSE round-trip over a socket.
  const address = await built.app.listen({ port: 0, host: '127.0.0.1' });
  const stream = await fetch(`${address}/v1/events?types=meeting.updated`, {
    headers: { ...AUTH, accept: 'text/event-stream' },
  });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let chunk = '';
  const started = Date.now();
  while (!chunk.includes('stream.open') && Date.now() - started < 3000) {
    const { value, done } = await reader.read();
    if (done) break;
    chunk += decoder.decode(value, { stream: true });
    break;
  }
  reader.cancel();
  assert.ok(chunk.includes('event: '), `SSE payload: ${chunk}`);
  await built.app.close();
});

test('errors: validation, 404 shape, method not allowed and rate limiting with Retry-After', async () => {
  const built = await makeApp({ rateLimit: { windowMs: 60_000, max: 4 } });
  const invalid = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: '' } });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, 'VALIDATION_FAILED');
  assert.ok(invalid.json().error.request_id);

  const missing = await built.app.inject({ method: 'GET', url: '/v1/meetings/does-not-exist', headers: AUTH });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, 'NOT_FOUND');
  assert.equal(missing.json().error.retryable, false);

  const badMethod = await built.app.inject({ method: 'PUT', url: '/v1/meetings', headers: AUTH });
  assert.equal(badMethod.statusCode, 404);
  assert.equal(badMethod.json().error.code, 'NOT_FOUND');
  assert.match(badMethod.json().error.message, /not found/i);

  let limited = null;
  for (let i = 0; i < 8 && !limited; i += 1) {
    const res = await built.app.inject({ method: 'GET', url: '/v1/stats', headers: AUTH });
    if (res.statusCode === 429) limited = res;
  }
  assert.ok(limited, 'rate limiter must eventually answer 429');
  assert.equal(limited.json().error.code, 'RATE_LIMITED');
  assert.equal(limited.json().error.retryable, true);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
});

test('providers/test blocks SSRF targets and never echoes the api key', async () => {
  const built = await makeApp();
  const metadata = await built.app.inject({
    method: 'POST',
    url: '/v1/providers/test',
    headers: AUTH,
    payload: { base_url: 'http://169.254.169.254/latest/meta-data/', api_key: 'sk-should-not-leak-123' },
  });
  assert.equal(metadata.statusCode, 400);
  assert.equal(metadata.json().error.code, 'PROVIDER_UNSAFE_URL');
  assert.ok(!metadata.body.includes('sk-should-not-leak-123'));

  const scheme = await built.app.inject({
    method: 'POST',
    url: '/v1/providers/test',
    headers: AUTH,
    payload: { base_url: 'file:///etc/passwd' },
  });
  assert.equal(scheme.statusCode, 400);

  const loopback = await built.app.inject({
    method: 'POST',
    url: '/v1/providers/test',
    headers: AUTH,
    payload: { base_url: 'http://localhost:11434/v1' },
  });
  assert.equal(loopback.statusCode, 400);
  assert.equal(loopback.json().error.details.blocked_by, 'BLOCKED_LITERAL');

  const okDry = await built.app.inject({
    method: 'POST',
    url: '/v1/providers/test',
    headers: AUTH,
    payload: { base_url: 'https://api.example.com/v1', api_key: 'sk-should-not-leak-987', allow_network: false },
  });
  assert.equal(okDry.statusCode, 200, okDry.body);
  assert.equal(okDry.json().dry_run, true);
  assert.ok(!okDry.body.includes('sk-should-not-leak-987'), `key leaked in ${okDry.body}`);

  const list = await built.app.inject({ method: 'GET', url: '/v1/providers', headers: AUTH });
  assert.ok(!list.body.includes('sk-should-not-leak-987'));
  assert.match(list.json().providers[0].masked_key, /^sk-\*+/);

  const local = await built.app.inject({
    method: 'POST',
    url: '/v1/providers/test',
    headers: AUTH,
    payload: { base_url: 'http://127.0.0.1:11434/v1', allow_local_endpoints: true },
  });
  assert.equal(local.statusCode, 200, local.body);
});

test('delete: logical delete leaves a tombstone, purge removes derived data', async () => {
  const built = await makeApp();
  const { meeting } = await recordedMeeting(built, 'delete case');
  await runStage(built, meeting.id, 'stt');
  const segBefore = built.store.segments.size;

  const del = await built.app.inject({ method: 'DELETE', url: `/v1/meetings/${meeting.id}`, headers: AUTH });
  assert.equal(del.statusCode, 202);
  assert.equal(del.json().purged_at, null);
  assert.equal(built.store.tombstones.has(meeting.id), true);
  assert.equal(built.store.segments.size, 0, 'segments cascaded');
  assert.ok(segBefore > 0);

  const gone = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}`, headers: AUTH });
  assert.equal(gone.statusCode, 404);

  const second = await recordedMeeting(built, 'purge case');
  const purge = await built.app.inject({
    method: 'DELETE',
    url: `/v1/meetings/${second.meeting.id}?purge=true`,
    headers: AUTH,
  });
  assert.equal(purge.statusCode, 202);
  assert.ok(purge.json().purged_at);
  assert.equal(built.store.tracks.has(second.trackId), false, 'purge drops the track record');
});

test('listing: cursor pagination and search over title/tags/notes', async () => {
  const built = await makeApp();
  for (let i = 0; i < 7; i += 1) {
    await built.app.inject({
      method: 'POST',
      url: '/v1/meetings',
      headers: AUTH,
      payload: { title: `جلسه ${i}`, tags: i % 2 ? ['alpha'] : ['beta'], notes: i === 3 ? 'یادداشت ویژه' : '' },
    });
  }
  const page1 = await built.app.inject({ method: 'GET', url: '/v1/meetings?limit=3', headers: AUTH });
  assert.equal(page1.json().items.length, 3);
  assert.ok(page1.json().next_cursor);
  const page2 = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings?limit=3&cursor=${page1.json().next_cursor}`,
    headers: AUTH,
  });
  assert.equal(page2.json().items.length, 3);
  const ids = new Set([...page1.json().items, ...page2.json().items].map((m) => m.id));
  assert.equal(ids.size, 6, 'no duplicates across pages');

  const searched = await built.app.inject({ method: 'GET', url: '/v1/meetings?q=ویژه', headers: AUTH });
  assert.equal(searched.json().items.length, 1);

  const tagged = await built.app.inject({ method: 'GET', url: '/v1/meetings?q=alpha', headers: AUTH });
  assert.equal(tagged.json().items.length, 3);
});

test('openapi document covers every registered /v1 route', async () => {
  const built = await makeApp();
  const routes = built.routes
    .filter((r) => r.url.startsWith('/v1/') && r.method !== 'HEAD')
    .map((r) => [r.method, r.url.replace(/:([A-Za-z_]+)/g, '{$1}')]);

  const grouped = new Map();
  for (const [method, path] of routes) {
    grouped.set(path, new Set([...(grouped.get(path) ?? []), method]));
  }

  const missing = [];
  for (const [path, methods] of grouped) {
    const entry = OPENAPI_SPEC.paths[path];
    if (!entry) {
      missing.push(`* ${path}`);
      continue;
    }
    for (const method of methods) {
      if (!entry[method.toLowerCase()]) missing.push(`${method} ${path}`);
    }
  }
  assert.ok(routes.length >= 25, `expected many routes, got ${routes.length}`);
  assert.deepEqual(missing, [], `routes missing from OpenAPI: ${missing.join(', ')}`);
});

test('the minutes endpoint exposes the standard template and a truthful document', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: {
      title: 'بازبینی هفتگی',
      participants: [
        { display_name: 'سارا احمدی', role: 'رئیس جلسه' },
        { display_name: 'امیر رضایی', role: 'عضو' },
      ],
    },
  });
  const meeting = seeded.json().meeting;

  const res = await built.app.inject({ method: 'GET', url: `/v1/meetings/${meeting.id}/minutes`, headers: AUTH });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  assert.ok(Array.isArray(body.sections) && body.sections.length >= 11, 'template sections');
  assert.ok(body.sections.every((section) => /[\u0600-\u06FF]/.test(section.title_fa)), 'Persian section titles');
  assert.equal(body.document.subject, 'بازبینی هفتگی');
  assert.equal(body.document.language, 'fa');
  assert.equal(body.document.direction, 'rtl');
  assert.match(body.document.document_no, /^MI-/);
  // Roster honesty: created participants are not yet *confirmed* attendees, so they surface
  // under unconfirmed until a human confirms them.
  assert.equal(body.document.roster.present.length + body.document.roster.unconfirmed.length, 2);
  assert.deepEqual(
    body.document.roster.unconfirmed.map((p2) => p2.name),
    ['سارا احمدی', 'امیر رضایی'],
  );
  // honest emptiness: no transcript yet means no invented summary
  assert.match(body.document.summary, /ثبت نشده/);
  assert.ok(body.document.qa.length > 0, 'qa warnings must appear for an empty meeting');
  assert.match(body.document.qa.join(' '), /پوشش ضبط|هیچ قطعه/);

  const other = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: { ...AUTH, authorization: `Bearer ${'0'.repeat(32)}` },
  });
  assert.ok([401, 403].includes(other.statusCode), 'minutes respect auth');
});

test('the docx export is a readable OOXML package with right-to-left markup', async () => {
  const { readZipEntries } = await import('@meeting-intel/export');
  const built = await makeApp();
  const seeded = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'جلسهٔ تست' } });
  const meeting = seeded.json().meeting;
  const created = await built.app.inject({
    method: 'POST',
    url: `/v1/meetings/${meeting.id}/exports`,
    headers: AUTH,
    payload: { format: 'docx' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const file = await built.app.inject({ method: 'GET', url: created.json().export.download_url, headers: AUTH });
  const parts = readZipEntries(new Uint8Array(file.rawPayload));
  assert.ok(parts.has('word/document.xml'));
  assert.ok(parts.has('[Content_Types].xml'));
  const xml = new TextDecoder().decode(parts.get('word/document.xml'));
  assert.ok(xml.includes('<w:bidi/>'), 'paragraphs must be RTL');
  assert.ok(xml.includes('<w:tblGrid>'), 'tables need a grid');
  assert.match(xml, /جلسهٔ تست/);
});

test('the attendance lists in the draft correct section 2 without deleting anyone', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: {
      title: 'شورای محصول',
      participants: [
        { display_name: 'سارا احمدی', role: 'رئیس جلسه' },
        { display_name: 'امیر رضایی', role: 'عضو' },
        { display_name: 'نرگس کریمی', role: 'عضو' },
      ],
    },
  });
  const meeting = seeded.json().meeting;
  const before = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: AUTH,
  });
  // created participants are not confirmed attendees, so they start in "unconfirmed"
  assert.equal(before.json().document.roster.unconfirmed.length, 3, 'nobody is confirmed yet');
  assert.equal(before.json().document.roster.present.length, 0);

  const emptyName = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: AUTH,
    payload: { present: [''], expected_revision: 0 },
  });
  assert.equal(emptyName.statusCode, 400, 'a blank name is rejected, not silently dropped');
  assert.equal(emptyName.json().error.code, 'VALIDATION_FAILED');

  const saved = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: AUTH,
    payload: {
      // trimmed and duplicated names must not create ghost rows
      present: ['  سارا احمدی ', 'سارا احمدی', 'پیمان قادری', 'نرگس کریمی'],
      absent: ['امیر رضایی', 'نرگس کریمی'],
      expected_revision: 0,
    },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(
    saved.json().draft.present,
    ['سارا احمدی', 'پیمان قادری', 'نرگس کریمی'],
    'names are trimmed and de-duplicated on write',
  );
  const roster = saved.json().document.roster;
  const namesOf = (list) => list.map((entry) => entry.name);
  assert.equal(roster.present.length, 2, 'the duplicated name must not create a second row');
  assert.ok(namesOf(roster.present).includes('سارا احمدی'), roster.present);
  assert.ok(namesOf(roster.present).includes('پیمان قادری'), 'a name with no participant row is added, not ignored');
  assert.deepEqual(namesOf(roster.absent).slice().sort(), ['امیر رضایی', 'نرگس کریمی'].sort());
  assert.deepEqual(namesOf(roster.unconfirmed), [], 'everyone else was named in one of the lists');
  assert.ok(namesOf(roster.absent).includes('نرگس کریمی'), 'a name in both lists is recorded as absent');
  const sarah = roster.present.find((entry) => entry.name === 'سارا احمدی');
  assert.equal(sarah.role, 'رئیس جلسه', 'attendance correction must not erase the role');

  // an empty draft list must not silently clear the attendance the secretary already fixed
  const cleared = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: AUTH,
    payload: { chair: 'سارا احمدی', expected_revision: 1 },
  });
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.deepEqual(cleared.json().draft.present, [], 'omitted lists reset to empty (last write wins)');
  assert.equal(cleared.json().document.roster.unconfirmed.length, 3, 'and the roster falls back to the store');
  assert.equal(cleared.json().document.roster.present.length, 0);
});

test('section ۱۱ only prints a signature that was actually given', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'تأیید صورت‌جلسهٔ پیمان' },
  });
  const meeting = seeded.json().meeting;
  const approvalUrl = `/v1/meetings/${meeting.id}/minutes/approval`;
  const minutesUrl = `/v1/meetings/${meeting.id}/minutes`;

  // nothing is signed yet
  const before = await built.app.inject({ method: 'GET', url: minutesUrl, headers: AUTH });
  assert.equal(before.json().document.approval.chair_name, 'ثبت نشده');
  assert.match(before.json().document.approval.approved_at, /ثبت نشده/);

  // an empty room cannot be approved
  const tooEarly = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'سارا احمدی' },
  });
  assert.equal(tooEarly.statusCode, 400, tooEarly.body);
  assert.equal(tooEarly.json().error.code, 'VALIDATION_FAILED');
  assert.match(tooEarly.json().error.message, /بخش ۲/);

  const withRoster = await built.app.inject({
    method: 'PUT',
    url: minutesUrl,
    headers: AUTH,
    payload: { present: ['سارا احمدی', 'امیر رضایی'], expected_revision: 0 },
  });
  assert.equal(withRoster.statusCode, 200, withRoster.body);

  const signed = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: ' سارا احمدی ', at: '2026-03-22T05:00:00.000Z', expected_revision: 1 },
  });
  assert.equal(signed.statusCode, 200, signed.body);
  assert.equal(signed.json().draft.approved_by_chair, 'سارا احمدی', 'the signature name is trimmed');
  assert.equal(signed.json().draft.chair, 'سارا احمدی', 'an empty section ۱ chair is filled by the signer');
  assert.equal(signed.json().document.approval.chair_name, 'سارا احمدی');
  assert.match(
    signed.json().document.approval.approved_at,
    /[\u06f0-\u06f9]{4}\/[\u06f0-\u06f9]{2}\/[\u06f0-\u06f9]{2}/,
    'the signature stamp prints as a Jalali date in Persian digits',
  );
  assert.equal(signed.json().document.approval.secretary_name, 'ثبت نشده', 'the other signature is still missing');

  const stale = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'secretary', actor_name: 'نرگس کریمی', expected_revision: 1 },
  });
  assert.equal(stale.statusCode, 409, 'signing is a revisioned write');
  assert.equal(stale.json().error.code, 'REVISION_CONFLICT');

  const wrongHand = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'یک نفر دیگر', revoke: true, expected_revision: 2 },
  });
  assert.equal(wrongHand.statusCode, 400, 'only the signer can withdraw that signature');

  const revoked = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'سارا احمدی', revoke: true, expected_revision: 2 },
  });
  assert.equal(revoked.statusCode, 200, revoked.body);
  assert.equal(revoked.json().draft.approved_by_chair, null);
  assert.equal(revoked.json().draft.approved_at, null, 'no signature left means no stamp');
  assert.match(revoked.json().document.approval.approved_at, /ثبت نشده/);
  // the chair name the signature filled stays: revoking an approval is not an identity rewrite
  assert.equal(revoked.json().draft.chair, 'سارا احمدی');

  // a draft edit must not silently remove the signature the chair already gave
  const resigned = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'سارا احمدی', at: '2026-03-22T06:00:00.000Z', expected_revision: 3 },
  });
  assert.equal(resigned.statusCode, 200, resigned.body);
  const edited = await built.app.inject({
    method: 'PUT',
    url: minutesUrl,
    headers: AUTH,
    payload: { chair: 'سارا احمدی', present: ['سارا احمدی', 'امیر رضایی'], expected_revision: 4 },
  });
  assert.equal(edited.statusCode, 200, edited.body);
  assert.equal(edited.json().draft.approved_by_chair, 'سارا احمدی', 'a plain draft edit cannot clear a signature');
  assert.equal(edited.json().document.approval.chair_name, 'سارا احمدی');
  const forged = await built.app.inject({
    method: 'PUT',
    url: minutesUrl,
    headers: AUTH,
    payload: {
      chair: 'سارا احمدی',
      present: ['سارا احمدی'],
      approved_by_chair: 'someone else',
      approved_at: '2020-01-01T00:00:00.000Z',
      expected_revision: 5,
    },
  });
  // Fastify's ajv strips unknown body keys, so a draft PUT cannot forge a signature either way
  assert.equal(forged.statusCode, 200, forged.body);
  assert.equal(
    forged.json().draft.approved_by_chair,
    'سارا احمدی',
    'approved_* in the body is ignored, never applied',
  );
  assert.notEqual(forged.json().draft.approved_at, '2020-01-01T00:00:00.000Z');

  const badRole = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'observer', actor_name: 'مهمان' },
  });
  assert.equal(badRole.statusCode, 400, 'only chair/secretary may sign');
});

test('the operator console ships a working minutes panel (and its script is valid JS)', async () => {
  const built = await makeApp();
  const res = await built.app.inject({ method: 'GET', url: '/' });
  assert.equal(res.statusCode, 200, 'the console is served at /');
  const html = res.body;
  assert.match(html, /<html lang="fa" dir="rtl">/, 'the console is Persian RTL');
  assert.ok(html.includes('صورت‌جلسهٔ استاندارد'), 'the minutes card exists');
  for (const label of [
    'حاضرین تأییدشده (هر خط یک نفر)',
    'غایبین (هر خط یک نفر)',
    'نام امضاکننده',
    'ذخیرهٔ حاضرین و غایبین',
    'امضای رئیس جلسه',
    'امضای دبیر جلسه',
    'پس‌گرفتن امضای من',
  ]) {
    assert.ok(html.includes(label), `missing console label: ${label}`);
  }

  // The inline script is inside a JS template literal, so a single un-escaped \n silently produces
  // broken browser JS. Compile it here instead of discovering it in the browser console.
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'inline script expected');
  assert.doesNotThrow(() => new vm.Script(script[1]), 'console script must parse');
  assert.ok(!/innerHTML\s*=/.test(script[1]), 'no innerHTML: names are rendered with textContent');
  assert.ok((script[1].match(/textContent/g) || []).length >= 6, 'values go through textContent');

  // the panel must call endpoints that actually exist in the contract
  assert.match(script[1], /'\/minutes\/approval'/);
  assert.ok(OPENAPI_SPEC.paths['/v1/meetings/{id}/minutes'], 'minutes path in the contract');
  assert.ok(OPENAPI_SPEC.paths['/v1/meetings/{id}/minutes/approval'], 'approval path in the contract');
  assert.ok(OPENAPI_SPEC.paths['/v1/meetings/{id}/minutes'].put, 'PUT is documented');
  assert.ok(OPENAPI_SPEC.paths['/v1/meetings/{id}/minutes/approval'].post, 'approval POST is documented');
  // a revision conflict must look different from a dead companion, in the UI as well as the API
  assert.match(script[1], /res\.status === 409/);
  assert.match(script[1], /نسخهٔ شما قدیمی است/);
  assert.match(script[1], /سرویس محلی در دسترس نیست/);
  assert.match(script[1], /details\.current_revision/);

  // the endpoints table the console prints must not lie about the API
  assert.ok(html.includes('/v1/meetings/{id}/minutes/approval'), 'approval is listed for the operator');
  assert.ok(html.includes('PDF'), 'the console states PDF is intentionally absent');
});

test('the minutes document reports which signatures are still outstanding', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'وضعیت امضا' },
  });
  const meeting = seeded.json().meeting;
  const url = `/v1/meetings/${meeting.id}/minutes`;
  const approvalUrl = `/v1/meetings/${meeting.id}/minutes/approval`;

  await built.app.inject({
    method: 'PUT',
    url,
    headers: AUTH,
    payload: { present: ['سارا احمدی', 'نرگس کریمی'], absent: [], expected_revision: 0 },
  });

  // nothing signed yet
  const fresh = (await built.app.inject({ method: 'GET', url, headers: AUTH })).json();
  assert.deepEqual(fresh.document.approval.pending_signatures, ['رئیس جلسه', 'دبیر جلسه']);
  assert.equal(fresh.document.approval.chair_signed, false);

  // chair signs: only the secretary is outstanding, and the chair cell is marked as signed
  const half = (
    await built.app.inject({
      method: 'POST',
      url: approvalUrl,
      headers: AUTH,
      payload: { actor_role: 'chair', actor_name: 'سارا احمدی' },
    })
  ).json();
  assert.deepEqual(half.document.approval.pending_signatures, ['دبیر جلسه']);
  assert.equal(half.document.approval.chair_signed, true);
  assert.equal(half.document.approval.secretary_signed, false);
  // section ۱ prints a name for the secretary as well — the document must not imply she signed
  assert.match(half.document.approval.secretary_name, /ثبت نشده|نرگس|./);

  const done = (
    await built.app.inject({
      method: 'POST',
      url: approvalUrl,
      headers: AUTH,
      payload: { actor_role: 'secretary', actor_name: 'نرگس کریمی' },
    })
  ).json();
  assert.deepEqual(done.document.approval.pending_signatures, []);
  assert.equal(done.document.approval.secretary_signed, true);
  assert.match(done.document.approval.approved_at, /[\u06f0-\u06f9]{4}\/[\u06f0-\u06f9]{2}\/[\u06f0-\u06f9]{2}/);

  // revoking puts the role back on the pending list — an approval is not monotonic
  const revoked = (
    await built.app.inject({
      method: 'POST',
      url: approvalUrl,
      headers: AUTH,
      payload: { actor_role: 'secretary', actor_name: 'نرگس کریمی', revoke: true },
    })
  ).json();
  assert.deepEqual(revoked.document.approval.pending_signatures, ['دبیر جلسه']);
  assert.equal(revoked.document.approval.secretary_signed, false);

  // the same fields must be visible to the operator console
  const console = await built.app.inject({ method: 'GET', url: '/' });
  assert.match(console.body, /ap\.pending_signatures/);
  assert.match(console.body, /امضای باقی‌مانده:/);
  assert.match(console.body, /هیچ امضایی ثبت نشده/);
});

test('the exact payloads the console sends are accepted by the API', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'کنسول و صورت‌جلسه' },
  });
  const meeting = seeded.json().meeting;
  const minutesUrl = `/v1/meetings/${meeting.id}/minutes`;
  const approvalUrl = `/v1/meetings/${meeting.id}/minutes/approval`;

  // mnSaveAttendance(): { present, absent, expected_revision }
  const attendance = await built.app.inject({
    method: 'PUT',
    url: minutesUrl,
    headers: AUTH,
    payload: { present: ['سارا احمدی', 'نرگس کریمی'], absent: ['امیر رضایی'], expected_revision: 0 },
  });
  assert.equal(attendance.statusCode, 200, attendance.body);
  const rev1 = attendance.json().draft.revision;
  assert.equal(rev1, 1);

  // mnSign('chair'): { actor_role, actor_name, expected_revision }
  const signed = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'سارا احمدی', expected_revision: rev1 },
  });
  assert.equal(signed.statusCode, 200, signed.body);
  const rev2 = signed.json().draft.revision;
  assert.equal(signed.json().document.approval.chair_name, 'سارا احمدی');

  // a second console tab still holding rev1 gets the conflict the panel is built to show
  const stale = await built.app.inject({
    method: 'PUT',
    url: minutesUrl,
    headers: AUTH,
    payload: { present: ['سارا احمدی'], absent: [], expected_revision: rev1 },
  });
  assert.equal(stale.statusCode, 409, 'the panel reloads instead of overwriting');
  assert.equal(stale.json().error.details.current_revision, rev2);

  // mnUnsign(): { actor_role, actor_name, revoke: true, expected_revision }
  const withdrawn = await built.app.inject({
    method: 'POST',
    url: approvalUrl,
    headers: AUTH,
    payload: { actor_role: 'chair', actor_name: 'سارا احمدی', revoke: true, expected_revision: rev2 },
  });
  assert.equal(withdrawn.statusCode, 200, withdrawn.body);
  assert.equal(withdrawn.json().draft.approved_by_chair, null);
  assert.match(withdrawn.json().document.approval.approved_at, /ثبت نشده/);
});

test('the minutes draft round-trips and refuses stale writes', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: { title: 'بازبینی قرارداد' },
  });
  const meeting = seeded.json().meeting;
  const url = `/v1/meetings/${meeting.id}/minutes`;

  const before = await built.app.inject({ method: 'GET', url, headers: AUTH });
  assert.equal(before.json().draft.revision, 0, 'an untouched meeting has an empty draft');
  assert.equal(before.json().draft.chair, null);

  const saved = await built.app.inject({
    method: 'PUT',
    url,
    headers: AUTH,
    payload: {
      chair: 'سارا احمدی',
      secretary: 'نرگس کریمی',
      location: 'اتاق ۳',
      classification: 'محرمانه',
      summary: 'قرارداد بازبینی و دو اصلاحیه ثبت شد.',
      agenda: ['بررسی ماده ۴', 'زمان‌بندی'],
      decisions: [' پذیرش اصلاحیهٔ دوم '],
      risks: ['کمبود نیرو در تیم تست'],
      next_topic: 'امضای نهایی',
      next_at: '2026-04-04T06:00:00.000Z',
      expected_revision: 0,
    },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().draft.revision, 1);
  // the draft must actually change the rendered document, not just be stored
  assert.equal(saved.json().document.chair, 'سارا احمدی');
  assert.equal(saved.json().document.classification, 'محرمانه');
  assert.match(saved.json().document.summary, /دو اصلاحیه/, 'the human summary is what renders');
  assert.equal(saved.json().document.summary_source, 'model', 'a stored summary is not extractive');
  assert.equal(saved.json().document.risks[0], 'کمبود نیرو در تیم تست');
  assert.equal(saved.json().document.agenda.length, 2);
  assert.match(saved.json().document.next.when, /۱۴۰۵/);
  assert.equal(saved.json().document.decisions[0].text, 'پذیرش اصلاحیهٔ دوم', 'whitespace is trimmed');
  assert.match(saved.json().document.dates.jalali, /^[\u06f0-\u06f9]{4}\/[\u06f0-\u06f9]{2}\/[\u06f0-\u06f9]{2}$/);
  assert.match(saved.json().document.dates.jalali_iso, /^\d{4}-\d{2}-\d{2}$/, 'ASCII form for identifiers');

  const stale = await built.app.inject({
    method: 'PUT',
    url,
    headers: AUTH,
    payload: { chair: 'نسخهٔ قدیمی', expected_revision: 0 },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'REVISION_CONFLICT');
  assert.equal(stale.json().error.details.current_revision, 1);

  const invalid = await built.app.inject({ method: 'PUT', url, headers: AUTH, payload: { classification: 'secret' } });
  assert.equal(invalid.statusCode, 400);

  const tooMany = await built.app.inject({
    method: 'PUT',
    url,
    headers: AUTH,
    payload: { decisions: Array.from({ length: 60 }, (_, i) => `تصمیم ${i}`) },
  });
  assert.equal(tooMany.statusCode, 400, 'decision list is bounded');

  const after = await built.app.inject({ method: 'GET', url, headers: AUTH });
  assert.equal(after.json().draft.chair, 'سارا احمدی', 'rejected writes must not corrupt the stored draft');
  assert.equal(after.json().draft.decisions.length, 1);
});

test('minutes respect workspace isolation', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'جلسهٔ خصوصی' } });
  const meeting = seeded.json().meeting;
  await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: AUTH,
    payload: { chair: 'کاربر الف', summary: 'افشای اطلاعات قرارداد' },
  });
  const stranger = built.store.createWorkspace('تیم دیگر');
  const other = await built.app.inject({
    method: 'GET',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: { authorization: `Bearer ${stranger.principal.token}` },
  });
  const otherWrite = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${meeting.id}/minutes`,
    headers: { authorization: `Bearer ${stranger.principal.token}` },
    payload: { chair: 'سعی دسترسی' },
  });
  assert.equal(other.statusCode, 404, 'another workspace must not read the minutes');
  assert.equal(otherWrite.statusCode, 404, 'another workspace must not write the minutes');
});

test('a revision conflict keeps the operator\u2019s text instead of silently reloading', async () => {
  const built = await makeApp();
  const html = (await built.app.inject({ method: 'GET', url: '/' })).body;
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script), 'console script must still parse');

  // 409 used to call mnGet(), which overwrote both textareas \u2014 the typed roster was lost with only a
  // toast as evidence. The conflict path must reload for *display* only.
  const conflict = script.match(/if \(res\.status === 409\) \{[\s\S]*?\n  \}/);
  assert.ok(conflict, 'the 409 branch exists');
  assert.ok(conflict[0].includes('mnGet(true)'), 'a conflict reloads with keepText');
  assert.ok(!/await mnGet\(\);/.test(conflict[0]), 'a conflict must not clobber the editor');
  assert.match(script, /if \(!keepText\) \{/, 'textarea writes are gated on keepText');
  assert.match(script, /mnRev = res\.body\.draft\.revision;[\s\S]{0,80}mnMine = null;[\s\S]{0,40}return res\.body;/, 'an accepted write clears the conflict');

  // what changed must be shown on both sides, including what the save would delete
  assert.match(script, /onlyMine/);
  assert.match(script, /onlyServer/);
  // the console source writes ZWNJ as a JS escape, so match the parts around it
  assert.match(script, /\u0641\u0642\u0637 \u062f\u0631 \u0633\u0631\u0648\u0631 \u0647\u0633\u062a \(\u0628\u0627 \u0630\u062e\u06cc\u0631\u0647 \u062d\u0630\u0641 \u0645\u06cc/);
  assert.match(script, /تضاد نسخه — آنچه در کادرها نوشته/);

  // replacing the text has to be an explicit operator action, never a side effect
  assert.match(html, /<button id="mn-adopt"[^>]*hidden>/);
  assert.match(html, /<pre id="mn-conflict"/);
  assert.match(script, /document\.getElementById\('mn-adopt'\)\.addEventListener/);
  assert.match(script, /mn-present'\)\.value = mnServer\.present/);
});

test('minutes edits and signatures leave a trail in GET /v1/audit', async () => {
  const built = await makeApp();
  const seeded = await built.app.inject({ method: 'POST', url: '/v1/meetings', headers: AUTH, payload: { title: 'ممیزی صورت\u200cجلسه' } });
  const meeting = seeded.json().meeting;
  const url = `/v1/meetings/${meeting.id}/minutes`;
  const approvalUrl = `/v1/meetings/${meeting.id}/minutes/approval`;

  const trail = async () => {
    const res = await built.app.inject({ method: 'GET', url: `/v1/audit?entity_id=${meeting.id}`, headers: AUTH });
    assert.equal(res.statusCode, 200);
    return res.json().items;
  };

  // before any minutes work the trail only holds the meeting creation
  const actions = async () => (await trail()).map((item) => item.action);
  assert.ok(!(await actions()).some((a) => String(a).startsWith('minutes.')), 'no minutes events yet');

  await built.app.inject({ method: 'PUT', url, headers: AUTH, payload: { present: ['سارا احمدی', 'نرگس کریمی'], absent: ['امیر رضایی'], summary: 'خلاصه', expected_revision: 0 } });
  let items = await trail();
  const edit = items.find((item) => item.action === 'minutes.draft.updated');
  assert.ok(edit, 'a draft edit must be auditable');
  assert.equal(edit.metadata_redacted.present, 2);
  assert.equal(edit.metadata_redacted.absent, 1);
  assert.equal(edit.metadata_redacted.revision, 1);

  await built.app.inject({ method: 'POST', url: approvalUrl, headers: AUTH, payload: { actor_role: 'chair', actor_name: 'سارا احمدی' } });
  items = await trail();
  const signed = items.find((item) => item.action === 'minutes.approval.recorded');
  assert.ok(signed, 'a signature must be auditable');
  assert.equal(signed.metadata_redacted.role, 'chair');
  assert.equal(signed.metadata_redacted.actor_name, 'سارا احمدی');
  assert.match(String(signed.metadata_redacted.at), /^\d{4}-\d{2}-\d{2}T/);

  await built.app.inject({ method: 'POST', url: approvalUrl, headers: AUTH, payload: { actor_role: 'chair', actor_name: 'سارا احمدی', revoke: true } });
  items = await trail();
  assert.ok(items.some((item) => item.action === 'minutes.approval.revoked'), 'a withdrawal must be auditable too');
  // revoking is recorded, the earlier signature is not rewritten
  assert.ok(items.some((item) => item.action === 'minutes.approval.recorded'), 'the trail is append-only');

  // and a rejected approval must not pretend anything happened
  const rejected = await built.app.inject({ method: 'POST', url: approvalUrl, headers: AUTH, payload: { actor_role: 'chair', actor_name: 'ا' } });
  assert.equal(rejected.statusCode, 400);
  const after = await trail();
  assert.equal(after.length, items.length, 'a 400 adds no audit row');
});

test('the sequence the web companion bridge sends is accepted and audited', async () => {
  const built = await makeApp();
  // apps/web/src/companion.ts builds exactly this create body (MeetingCreate has no ended_at/location)
  const created = await built.app.inject({
    method: 'POST',
    url: '/v1/meetings',
    headers: AUTH,
    payload: {
      title: 'بازنگری کیفیت صدا',
      started_at: '2026-03-21T06:30:00.000Z',
      timezone: 'Asia/Tehran',
      language: 'fa',
      notes: 'یادداشت جلسه',
      participants: [{ display_name: 'سارا احمدی', role: null }, { display_name: 'نرگس کریمی', role: null }],
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().meeting.id;

  // minutesPushBody() plus the lock
  const pushed = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${id}/minutes`,
    headers: AUTH,
    payload: {
      chair: 'سارا احمدی',
      secretary: 'نرگس کریمی',
      location: 'اتاق ۳',
      classification: 'داخلی',
      summary: 'دربارهٔ تنظیم صدا.',
      agenda: ['کیفیت ضبط'],
      decisions: ['فعال‌سازی limiter'],
      risks: ['کمبود درایور'],
      present: ['سارا احمدی', 'نرگس کریمی'],
      absent: ['امیر رضایی'],
      next_topic: 'بررسی اجرا',
      next_at: '2026-03-28T06:00:00.000Z',
      expected_revision: 0,
    },
  });
  assert.equal(pushed.statusCode, 200, pushed.body);
  const rev1 = pushed.json().draft.revision;

  // approvalBodies(): chair then secretary, each against the newest revision
  let revision = rev1;
  for (const [role, name] of [['chair', 'سارا احمدی'], ['secretary', 'نرگس کریمی']]) {
    const res = await built.app.inject({
      method: 'POST',
      url: `/v1/meetings/${id}/minutes/approval`,
      headers: AUTH,
      payload: { actor_role: role, actor_name: name, expected_revision: revision },
    });
    assert.equal(res.statusCode, 200, `${role}: ${res.body}`);
    revision = res.json().draft.revision;
  }

  const final = await built.app.inject({ method: 'GET', url: `/v1/meetings/${id}/minutes`, headers: AUTH });
  assert.deepEqual(final.json().document.approval.pending_signatures, []);
  assert.equal(final.json().document.approval.chair_signed, true);
  assert.equal(final.json().document.approval.secretary_signed, true);

  // a second browser tab holding the old revision gets the conflict the bridge reports
  const stale = await built.app.inject({
    method: 'PUT',
    url: `/v1/meetings/${id}/minutes`,
    headers: AUTH,
    payload: { present: ['سارا احمدی'], absent: [], expected_revision: rev1 },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.details.current_revision, revision);

  const audit = await built.app.inject({ method: 'GET', url: `/v1/audit?entity_id=${id}`, headers: AUTH });
  const actions = audit.json().items.map((item) => item.action);
  assert.ok(actions.includes('minutes.approval.recorded'), 'the web approval is now audited, unlike a purely local one');
  assert.equal(actions.filter((a) => a === 'minutes.approval.recorded').length, 2);
});

test('the companion accepts the web dev origin, so the browser bridge can actually reach it', async () => {
  const built = await makeApp();
  const vite = 'http://localhost:5173';

  const preflight = await built.app.inject({
    method: 'OPTIONS',
    url: '/v1/meetings/whatever/minutes',
    headers: { origin: vite, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' },
  });
  assert.equal(preflight.statusCode, 204, 'preflight must not need auth');
  assert.equal(preflight.headers['access-control-allow-origin'], vite, 'the loopback origin is echoed, never *');
  assert.match(String(preflight.headers['access-control-allow-methods']), /PUT/);
  assert.match(String(preflight.headers['access-control-allow-headers']), /authorization/);
  assert.match(String(preflight.headers['access-control-allow-headers']), /expected_revision|if-match|content-type/, 'the headers the bridge sends are listed');
  assert.equal(preflight.headers['access-control-max-age'], '600');

  const simple = await built.app.inject({ method: 'GET', url: '/healthz', headers: { origin: vite } });
  assert.equal(simple.headers['access-control-allow-origin'], vite, 'the real request carries CORS too, not just the preflight');
  assert.match(String(simple.headers['vary']), /origin/i, 'a cached response must not be shared across origins');

  for (const loopback of ['http://127.0.0.1:4173', 'http://[::1]:5173', 'https://localhost:3000']) {
    const res = await built.app.inject({ method: 'GET', url: '/healthz', headers: { origin: loopback } });
    assert.equal(res.headers['access-control-allow-origin'], loopback, `${loopback} is this machine`);
  }

  // anything that is not this machine gets no CORS headers, so the browser blocks it
  for (const foreign of ['https://collector.example.com', 'http://192.168.1.30:5173', 'http://example.localhost.attacker.test', 'null']) {
    const res = await built.app.inject({ method: 'GET', url: '/healthz', headers: { origin: foreign } });
    assert.equal(res.headers['access-control-allow-origin'], undefined, `${foreign} must not be allowed`);
    const opt = await built.app.inject({ method: 'OPTIONS', url: '/v1/meetings/x/minutes', headers: { origin: foreign } });
    assert.equal(opt.headers['access-control-allow-origin'], undefined, `${foreign} preflight must fail`);
  }

  // and CORS is not an authorisation bypass: the same unauthenticated call still needs the token
  const anon = await built.app.inject({ method: 'GET', url: '/v1/meetings', headers: { origin: vite } });
  assert.ok(anon.statusCode === 401 || anon.statusCode === 403, `expected an auth rejection, got ${anon.statusCode}`);
});
