import { createHash, randomUUID } from 'node:crypto';
import type { BuiltApp } from './app.js';
import { assertMeetingTransition, type JobStage } from '@meeting-intel/contracts';

function hashOf(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Deterministic demo dataset so the console/preview shows a realistic pipeline.
 * Every generated artifact carries `[نمونه]` and the mock adapters keep
 * `is_mock: true`, so demo output can never be mistaken for real analysis.
 */
export async function seedDemoData(built: BuiltApp, opts: { enabled?: boolean } = {}): Promise<{ demo: boolean }> {
  if (opts.enabled === false) return { demo: false };
  const { store, bus, principal, deps, config } = built;
  if (store.meetings.size > 0) return { demo: false };

  const meeting = store.createMeeting(principal, {
    title: '[نمونه] بازبینی نسخه ۱.۰ — موتور رونویسی',
    timezone: 'Asia/Tehran',
    language: 'fa',
    tags: ['demo', 'release'],
    notes: 'داده نمونه ساخته‌شده توسط seed.ts؛ هیچ صدای واقعی در این محیط ضبط نشده است.',
  });

  store.recordConsent(principal, meeting, {
    method: 'in_app_confirmation',
    scope: ['audio', 'transcript', 'minutes'],
  });

  for (const [name, role] of [
    ['سید', 'PM'],
    ['مریم', 'engineer'],
    ['رضا', 'QA'],
  ] as const) {
    store.addParticipant(meeting.id, name, role);
  }

  let current = store.meetings.get(meeting.id)!;
  assertMeetingTransition(current.status, 'recording');
  current = { ...current, status: 'recording', revision: current.revision + 1 };
  store.meetings.set(meeting.id, current);

  const track = store.createTrack(principal, current, { source: 'mic', sample_rate: 16000, channels: 1, codec: 'opus/webm' });

  const chunkSamples = 80_000; // 5 s at 16 kHz
  const totalChunks = 12;
  const missingSeq = new Set([7]); // simulated capture gap
  for (let seq = 0; seq < totalChunks; seq += 1) {
    if (missingSeq.has(seq)) continue;
    store.putChunk(principal, track, seq, {
      start_sample: seq * chunkSamples,
      end_sample: (seq + 1) * chunkSamples,
      hash: hashOf(`${meeting.id}:${seq}`),
      byte_length: 12_800,
      rms: 0.32,
      status: 'recorded',
      idempotency_key: `seed-${seq}`,
    });
  }
  bus.publish('recording.health', { meeting_id: meeting.id, track_id: track.id, state: 'healthy', chunks: totalChunks - missingSeq.size }, meeting.id);

  store.endPause(track.id, track.duration_ms);
  track.status = 'completed';
  store.tracks.set(track.id, track);
  current = { ...current, status: 'finalizing', revision: current.revision + 1 };
  store.meetings.set(meeting.id, current);
  current = { ...current, status: 'recorded', revision: current.revision + 1 };
  store.meetings.set(meeting.id, current);

  const stages: JobStage[] = ['ingest', 'vad', 'stt', 'stitch', 'qa', 'diarization', 'minutes'];
  for (const stage of stages) {
    const job = store.createJob(principal, {
      meeting_id: meeting.id,
      stage,
      profile: 'balanced',
      revision: null,
      range: null,
      track_id: track.id,
      idempotency_key: `seed:${stage}:${randomUUID()}`,
    });
    await built.runner.start(job, principal);
  }

  const exportJob = store.createJob(principal, {
    meeting_id: meeting.id,
    stage: 'export',
    profile: 'all',
    revision: null,
    range: null,
    track_id: null,
    idempotency_key: `seed:export:${randomUUID()}`,
  });
  await built.runner.start(exportJob, principal);

  void config;
  return { demo: true };
}
