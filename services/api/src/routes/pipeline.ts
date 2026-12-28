import type { FastifyInstance } from 'fastify';
import {
  assertMeetingTransition,
  computeCoverageSummary,
  validateActionItem,
  type JobStage,
  type TranscriptKind,
} from '@meeting-intel/contracts';
import { normalizePersianText, runQaPass } from '@meeting-intel/transcript-engine';
import { ApiFailure } from '../errors.js';
import { requirePrincipal } from '../security.js';
import type { RouteCtx } from '../context.js';
import type { JobRecord } from '../store.js';
import {
  jobCreateSchema,
  segmentPatchSchema,
  speakersMergeSchema,
  transcriptCreateSchema,
} from '../schemas.js';

const STAGE_PRECONDITIONS: Partial<Record<JobStage, string[]>> = {
  stt: ['recorded', 'transcribing', 'reviewing', 'ready'],
  stitch: ['reviewing', 'ready', 'generating'],
  minutes: ['recorded', 'reviewing', 'generating', 'ready'],
  diarization: ['recorded', 'reviewing', 'ready'],
  qa: ['recorded', 'reviewing', 'ready', 'generating'],
  vad: ['draft', 'recording', 'paused', 'finalizing', 'recorded', 'reviewing', 'ready'],
  ingest: ['draft', 'recording', 'paused', 'finalizing', 'recorded', 'reviewing', 'ready'],
  export: ['reviewing', 'generating', 'ready', 'approved'],
};

export function registerPipelineRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { store, bus, runner } = ctx;

  app.post('/meetings/:id/jobs', { schema: { body: jobCreateSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as {
      stage: JobStage;
      profile?: string;
      revision?: string;
      track_id?: string;
      range?: { start_ms: number; end_ms: number };
      idempotency_key?: string;
      wait?: boolean;
    };

    const allowed = STAGE_PRECONDITIONS[body.stage];
    if (allowed && !allowed.includes(meeting.status)) {
      throw new ApiFailure(
        'STATE_TRANSITION_INVALID',
        `Stage ${body.stage} is not allowed while meeting status is ${meeting.status}`,
        { details: { allowed_from: allowed, current: meeting.status } }
      );
    }
    if (body.stage === 'stt' && meeting.consent_state !== 'granted') {
      throw new ApiFailure('CONSENT_REQUIRED', 'Record consent before transcribing', {
        details: { consent_state: meeting.consent_state },
      });
    }

    const idemKey =
      body.idempotency_key ??
      (request.headers['idempotency-key'] as string | undefined) ??
      `${body.stage}:${meeting.id}`;
    const existing = store.findJobByIdempotency(idemKey);
    if (existing && existing.state !== 'cancelled') {
      reply.code(200);
      return { job: existing, deduplicated: true };
    }

    const active = store.activeJob(meeting.id, body.stage);
    if (active) {
      throw new ApiFailure('JOB_ALREADY_ACTIVE', `A ${body.stage} job is already running`, {
        details: { job_id: active.id },
      });
    }

    const job = store.createJob(principal, {
      meeting_id: meeting.id,
      stage: body.stage,
      profile: body.profile ?? 'balanced',
      revision: body.revision ?? null,
      range: body.range ?? null,
      track_id: body.track_id ?? null,
      idempotency_key: idemKey,
    });

    if (body.wait) {
      const done = await ctx.runJobNow(job, principal);
      reply.code(201);
      return { job: done, finished: true };
    }
    runner.start(job, principal);
    reply.code(202);
    return { job, finished: false, events_url: `/v1/events?meeting_id=${meeting.id}` };
  });

  app.get('/jobs/:id', async (request) => {
    const principal = requirePrincipal(request);
    const job = ctx.mustGetJob(principal, (request.params as { id: string }).id);
    return { job, events: bus.since(0, { types: ['job.progress'] }).filter((e) => e.payload.job_id === job.id).slice(-20) };
  });

  app.post('/jobs/:id/cancel', async (request) => {
    const principal = requirePrincipal(request);
    const job = ctx.mustGetJob(principal, (request.params as { id: string }).id);
    if (job.state === 'completed' || job.state === 'failed' || job.state === 'cancelled') {
      throw new ApiFailure('STATE_TRANSITION_INVALID', `Job already in terminal state ${job.state}`, {
        details: { state: job.state },
      });
    }
    job.cancel_requested = true;
    if (job.state === 'queued') {
      job.state = 'cancelled';
      job.error_code = 'E_CANCELLED';
      job.updated_at = new Date().toISOString();
      bus.publish('job.progress', { job_id: job.id, stage: job.stage, state: job.state, progress: job.progress }, job.meeting_id);
    }
    store.auditEvent(principal, job.meeting_id, 'job.cancel_requested', { job_id: job.id, stage: job.stage });
    return { job, cancellation: 'cooperative' };
  });

  app.post('/jobs/:id/retry', async (request) => {
    const principal = requirePrincipal(request);
    const job = ctx.mustGetJob(principal, (request.params as { id: string }).id);
    if (job.state !== 'failed' && job.state !== 'partial' && job.state !== 'cancelled') {
      throw new ApiFailure('JOB_NOT_RETRYABLE', `Only failed/partial/cancelled jobs can be retried (state=${job.state})`);
    }
    const retry: JobRecord = {
      ...job,
      id: job.id,
      state: 'queued',
      attempt: job.attempt + 1,
      progress: 0,
      error_code: null,
      error_message: null,
      cancel_requested: false,
      updated_at: new Date().toISOString(),
      idempotency_key: `${job.idempotency_key}:retry:${job.attempt + 1}`,
    };
    store.jobs.set(job.id, retry);
    store.auditEvent(principal, job.meeting_id, 'job.retried', { stage: job.stage, attempt: retry.attempt });
    const body = (request.body ?? {}) as { wait?: boolean };
    if (body.wait) {
      const done = await ctx.runJobNow(retry, principal);
      return { job: done, finished: true };
    }
    runner.start(retry, principal);
    return { job: retry, finished: false };
  });

  // --- transcripts --------------------------------------------------------

  app.get('/meetings/:id/transcripts', async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const query = request.query as { revision?: string; kind?: TranscriptKind; normalized?: string };
    const revisions = [...store.revisions.values()].filter((r) => r.meeting_id === meeting.id);
    if (query.kind) {
      for (const r of revisions) if (r.kind !== query.kind) continue;
    }
    const wanted = query.revision
      ? revisions.filter((r) => r.id === query.revision)
      : [store.headRevision(meeting.id)].filter(Boolean) as typeof revisions;
    const segments = wanted.flatMap((r) => store.segmentsOfRevision(r.id));
    const normalized = query.normalized === 'true';
    return {
      meeting_id: meeting.id,
      head_revision_id: store.headRevision(meeting.id)?.id ?? null,
      revisions,
      speakers: [...store.speakers.values()].filter((s) => s.meeting_id === meeting.id),
      segments: normalized
        ? segments.map((s) => ({ ...s, text: normalizePersianText(s.text) }))
        : segments,
      segment_count: segments.length,
    };
  });

  app.post('/meetings/:id/transcripts', { schema: { body: transcriptCreateSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as {
      kind?: TranscriptKind;
      model_id?: string;
      segments: Array<{
        start_ms: number;
        end_ms: number;
        text: string;
        speaker_label?: string | null;
        confidence?: number | null;
        language?: string;
      }>;
    };
    const track = [...store.tracks.values()].find((t) => t.meeting_id === meeting.id);
    const revision = store.createRevision(meeting.id, {
      kind: body.kind ?? 'human_edited',
      model_id: body.model_id ?? 'manual',
      parent_id: store.headRevision(meeting.id)?.id ?? null,
      label: 'manual transcript',
    });

    let next = meeting;
    if (next.status === 'recorded') {
      assertMeetingTransition(next.status, 'reviewing');
      next = { ...next, status: 'reviewing', revision: next.revision + 1 };
      store.meetings.set(next.id, next);
    }

    const created = body.segments.map((seg) => {
      const speakerLabel = seg.speaker_label ?? null;
      let speakerId: string | null = null;
      if (speakerLabel) {
        const found = [...store.speakers.values()].find(
          (s) => s.meeting_id === meeting.id && s.label === speakerLabel
        );
        speakerId = found?.id ?? null;
        if (!speakerId) {
          const fresh = store.ensureSpeaker(meeting.id, [...store.speakers.values()].filter((s) => s.meeting_id === meeting.id).length);
          fresh.label = speakerLabel;
          store.speakers.set(fresh.id, fresh);
          speakerId = fresh.id;
        }
      }
      return store.addSegment(revision, {
        track_id: track?.id ?? 'manual',
        speaker_id: speakerId,
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        text: normalizePersianText(seg.text),
        language: seg.language ?? meeting.language ?? 'fa',
        confidence: seg.confidence ?? null,
        flags: ['manual'],
      });
    });

    store.auditEvent(principal, meeting.id, 'transcript.revision.created', {
      revision_id: revision.id,
      segments: created.length,
      kind: revision.kind,
    });
    for (const seg of created) {
      bus.publish('transcript.segment', {
        meeting_id: meeting.id,
        revision_id: revision.id,
        segment_id: seg.id,
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        text: seg.text,
        is_mock: false,
      }, meeting.id);
    }
    bus.publish('meeting.updated', { meeting_id: meeting.id, status: next.status }, meeting.id);
    reply.code(201).header('etag', `"rev-${next.revision}"`);
    return { revision, segments: created, meeting: next };
  });

  app.patch('/segments/:id', { schema: { body: segmentPatchSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const segment = ctx.mustGetSegment(principal, (request.params as { id: string }).id);
    const header = request.headers['if-match'] as string | undefined;
    if (!header) {
      throw new ApiFailure('PRECONDITION_REQUIRED', 'PATCH /segments/{id} requires an If-Match header with the segment etag');
    }
    const expected = Number(/(\d+)/.exec(header)?.[1] ?? NaN);
    if (!Number.isFinite(expected)) {
      throw new ApiFailure('VALIDATION_FAILED', 'If-Match must contain the numeric segment etag');
    }
    if (expected !== segment.etag) {
      throw new ApiFailure('REVISION_CONFLICT', `Segment etag mismatch: expected ${expected}, current ${segment.etag}`, {
        details: { current_etag: segment.etag, segment_id: segment.id },
      });
    }

    const body = request.body as { text?: string; speaker_id?: string | null; flags?: string[]; confidence?: number | null };
    // History keeps the immutable raw text so `?kind=raw` still answers.
    const before = { ...segment };
    if (body.text !== undefined) segment.text = normalizePersianText(body.text);
    if (body.speaker_id !== undefined) segment.speaker_id = body.speaker_id;
    if (body.confidence !== undefined) segment.confidence = body.confidence;
    if (body.flags !== undefined) segment.flags = body.flags;
    if (!segment.flags.includes('human_edited')) segment.flags = [...segment.flags, 'human_edited'];
    segment.etag += 1;
    segment.updated_at = new Date().toISOString();
    segment.edited_by = principal.actor;
    store.segments.set(segment.id, segment);

    const revision = store.revisions.get(segment.revision_id);
    if (revision && revision.kind === 'raw') {
      store.revisions.set(revision.id, { ...revision, kind: 'human_edited' });
    }
    store.auditEvent(principal, segment.id, 'segment.edited', {
      etag: segment.etag,
      text_length_before: before.text.length,
      text_length_after: segment.text.length,
    });
    bus.publish('transcript.segment', {
      meeting_id: revision?.meeting_id ?? null,
      segment_id: segment.id,
      revision_id: segment.revision_id,
      text: segment.text,
      etag: segment.etag,
    }, revision?.meeting_id ?? null);
    reply.header('etag', `"${segment.etag}"`);
    return { segment, previous: before };
  });

  app.post('/meetings/:id/speakers/merge', { schema: { body: speakersMergeSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as { from_speaker_id: string; to_speaker_id: string; label?: string };
    const from = store.speakers.get(body.from_speaker_id);
    const to = store.speakers.get(body.to_speaker_id);
    if (!from || from.meeting_id !== meeting.id || !to || to.meeting_id !== meeting.id) {
      throw new ApiFailure('NOT_FOUND', 'Both speakers must belong to this meeting');
    }
    if (from.id === to.id) throw new ApiFailure('VALIDATION_FAILED', 'Cannot merge a speaker into itself');

    let moved = 0;
    for (const rev of store.revisions.values()) {
      if (rev.meeting_id !== meeting.id) continue;
      for (const seg of store.segmentsOfRevision(rev.id)) {
        if (seg.speaker_id === from.id) {
          seg.speaker_id = to.id;
          seg.etag += 1;
          moved += 1;
        }
      }
    }
    store.speakers.delete(from.id);
    if (body.label) to.label = body.label;
    store.auditEvent(principal, meeting.id, 'speakers.merged', { from: from.id, to: to.id, segments: moved });
    bus.publish('transcript.segment', { meeting_id: meeting.id, speakers_merged: moved }, meeting.id);
    return { merged: from.id, into: to.id, segments_moved: moved, speaker: to };
  });

  app.get('/meetings/:id/coverage', async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const tracks = [...store.tracks.values()].filter((t) => t.meeting_id === meeting.id);
    const perTrack = tracks.map((track) => {
      const spans = store.coverage.get(track.id) ?? [];
      const findings = runQaPass(store.segmentsOfMeeting(meeting.id), track.duration_ms);
      return {
        track_id: track.id,
        duration_ms: track.duration_ms,
        chunks: store.listChunks(track.id).length,
        spans,
        pause_intervals: store.pauseIntervals.get(track.id) ?? [],
        summary: computeCoverageSummary(spans, track.duration_ms),
        qa_findings: findings,
      };
    });
    const expected = tracks.reduce((sum, t) => sum + t.duration_ms, 0);
    return {
      meeting_id: meeting.id,
      expected_ms: expected,
      tracks: perTrack,
      overall: computeCoverageSummary(perTrack.flatMap((t) => t.spans), expected),
      unresolved_findings: perTrack.reduce((n, t) => n + t.qa_findings.length, 0),
    };
  });
}
