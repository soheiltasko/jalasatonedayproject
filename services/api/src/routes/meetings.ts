import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  assertMeetingTransition,
  computeCoverageSummary,
  type AudioTrack,
  type Meeting,
} from '@meeting-intel/contracts';
import { ApiFailure } from '../errors.js';
import { buildCoverageFromChunks } from '../pipeline.js';
import { requirePrincipal } from '../security.js';
import type { RouteCtx } from '../context.js';
import {
  chunkPutSchema,
  consentSchema,
  meetingCreateSchema,
  meetingPatchSchema,
  trackCreateSchema,
} from '../schemas.js';

function etagOf(revision: number): string {
  return `"rev-${revision}"`;
}

function ifMatchToRevision(header: string | undefined): number | null {
  if (!header) return null;
  const m = /(\d+)/.exec(header);
  return m ? Number(m[1]) : null;
}

export function registerMeetingRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { store, bus } = ctx;

  app.post('/meetings', { schema: { body: meetingCreateSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const body = request.body as {
      title: string;
      started_at?: string;
      timezone?: string;
      mode?: 'local' | 'cloud' | 'hybrid';
      language?: string;
      folder?: string;
      tags?: string[];
      notes?: string;
      participants?: Array<{ display_name: string; role: string | null }>;
      consent?: { method: 'in_app_confirmation' | 'verbal_recorded' | 'written'; scope?: string[] };
    };

    const idemKey = request.headers['idempotency-key'] as string | undefined;
    if (idemKey) {
      const replay = store.replayIdempotent<{ meeting_id: string }>(`meeting:${idemKey}`);
      if (replay) {
        const existing = store.getMeeting(principal, replay.meeting_id);
        if (existing) {
          reply.header('etag', etagOf(existing.revision));
          return { meeting: existing, deduplicated: true };
        }
      }
    }

    const meeting = store.createMeeting(principal, {
      title: body.title,
      started_at: body.started_at,
      timezone: body.timezone,
      mode: body.mode,
      language: body.language,
      folder: body.folder,
      tags: body.tags,
      notes: body.notes,
    });

    for (const p of body.participants ?? []) {
      store.addParticipant(meeting.id, p.display_name, p.role ?? null);
    }

    let consent = null;
    if (body.consent) {
      consent = store.recordConsent(principal, store.meetings.get(meeting.id)!, {
        method: body.consent.method,
        scope: body.consent.scope ?? ['audio', 'transcript', 'minutes'],
      });
    }

    const fresh = store.meetings.get(meeting.id)!;
    if (idemKey) store.rememberIdempotent(`meeting:${idemKey}`, { meeting_id: fresh.id });
    bus.publish('meeting.updated', { meeting_id: fresh.id, status: fresh.status, created: true }, fresh.id);
    reply.code(201).header('etag', etagOf(fresh.revision));
    return {
      meeting: fresh,
      consent,
      participants: [...store.participants.values()].filter((p) => p.meeting_id === fresh.id),
    };
  });

  app.get('/meetings', async (request, reply) => {
    const principal = requirePrincipal(request);
    const q = request.query as {
      cursor?: string;
      q?: string;
      status?: string;
      starred?: string;
      limit?: string;
    };
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const result = store.listMeetings(principal, {
      q: q.q,
      status: q.status as Meeting['status'] | undefined,
      starred: q.starred === undefined ? undefined : q.starred === 'true',
      limit,
      cursor: q.cursor,
    });
    reply.header('x-next-cursor', result.next_cursor ?? '');
    return { ...result, total: store.listMeetings(principal, { limit: 10_000 }).items.length };
  });

  app.get('/meetings/:id', async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    reply.header('etag', etagOf(meeting.revision));
    return {
      meeting,
      tracks: [...store.tracks.values()].filter((t) => t.meeting_id === meeting.id),
      speakers: [...store.speakers.values()].filter((s) => s.meeting_id === meeting.id),
      participants: [...store.participants.values()].filter((p) => p.meeting_id === meeting.id),
      revisions: [...store.revisions.values()].filter((r) => r.meeting_id === meeting.id),
      consent: store.consent.get(meeting.id) ?? [],
      duration_ms: store.totalMeetingDurationMs(meeting.id),
    };
  });

  app.patch('/meetings/:id', { schema: { body: meetingPatchSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as Partial<Meeting> & { status?: Meeting['status'] };

    const expected = ifMatchToRevision(request.headers['if-match'] as string | undefined);
    if (expected !== null && expected !== meeting.revision) {
      throw new ApiFailure('REVISION_CONFLICT', `If-Match expects revision ${expected}, current is ${meeting.revision}`, {
        details: { current_revision: meeting.revision },
      });
    }

    let next: Meeting = { ...meeting };
    if (body.status && body.status !== meeting.status) {
      try {
        assertMeetingTransition(meeting.status, body.status);
      } catch (err) {
        throw new ApiFailure('STATE_TRANSITION_INVALID', (err as Error).message, {
          details: { from: meeting.status, to: body.status },
        });
      }
      next.status = body.status;
      if (body.status === 'approved') {
        next.consent_state = store.consentState(meeting.id);
      }
    }
    if (body.title !== undefined) next.title = body.title;
    if (body.mode !== undefined) next.mode = body.mode;
    if (body.timezone !== undefined) next.timezone = body.timezone;
    if (body.language !== undefined) next.language = body.language;
    if (body.tags !== undefined) next.tags = body.tags;
    if (body.starred !== undefined) next.starred = body.starred;
    if (body.archived !== undefined) next.archived = body.archived;
    if (body.notes !== undefined) next.notes = body.notes;
    if (body.duration_ms !== undefined) next.duration_ms = body.duration_ms;

    const saved = store.bumpMeeting(principal, next);
    bus.publish('meeting.updated', { meeting_id: saved.id, status: saved.status, revision: saved.revision }, saved.id);
    reply.header('etag', etagOf(saved.revision));
    return { meeting: saved };
  });

  app.delete('/meetings/:id', async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const purge = (request.query as { purge?: string }).purge === 'true';
    const tombstone = store.deleteMeeting(principal, meeting, purge);
    bus.publish('meeting.updated', { meeting_id: meeting.id, deleted: true, purged: purge }, meeting.id);
    reply.code(202);
    return {
      meeting_id: meeting.id,
      deleted_at: tombstone.deleted_at,
      purged_at: tombstone.purged_at,
      cascade: tombstone.cascade.length,
      note: purge
        ? 'Audio, transcript, artifacts and exports were removed from the local store.'
        : 'Logical delete: tombstone kept so sync can propagate the removal.',
    };
  });

  app.post('/meetings/:id/consent', { schema: { body: consentSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as {
      method: 'in_app_confirmation' | 'verbal_recorded' | 'written';
      scope?: string[];
      withdraw?: boolean;
    };
    const record = store.recordConsent(principal, meeting, {
      method: body.method,
      scope: body.scope ?? ['audio', 'transcript', 'minutes'],
      withdraw: body.withdraw,
    });
    return { consent: record, meeting: store.meetings.get(meeting.id) };
  });

  // --- tracks & chunks ----------------------------------------------------

  app.post('/meetings/:id/tracks', { schema: { body: trackCreateSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as {
      source: AudioTrack['source'];
      codec?: string;
      sample_rate?: number;
      channels?: number;
      duration_ms?: number;
      mime?: string;
    };
    const track = store.createTrack(principal, meeting, {
      source: body.source,
      codec: body.codec ?? (body.source === 'import' ? 'aac' : 'pcm_s16le'),
      sample_rate: body.sample_rate ?? 16000,
      channels: body.channels ?? 1,
      duration_ms: body.duration_ms ?? 0,
    });

    let next = meeting;
    if (body.source !== 'import' && body.source !== 'manual' && meeting.status === 'draft') {
      try {
        assertMeetingTransition(meeting.status, 'recording');
        next = { ...meeting, status: 'recording', revision: meeting.revision + 1 };
        store.meetings.set(meeting.id, next);
      } catch {
        /* keep status; track still created */
      }
    }

    bus.publish(
      'recording.health',
      { meeting_id: meeting.id, track_id: track.id, state: 'started', source: track.source },
      meeting.id
    );
    reply.code(201).header('etag', etagOf(next.revision));
    return { track, meeting: next };
  });

  app.post('/tracks/:id/pause', async (request) => {
    const principal = requirePrincipal(request);
    const track = ctx.mustGetTrack(principal, (request.params as { id: string }).id);
    const meeting = ctx.mustGetMeeting(principal, track.meeting_id);
    const body = (request.body ?? {}) as { at_ms?: number; reason?: string };
    const atMs = body.at_ms ?? track.duration_ms;

    if (meeting.status === 'recording') {
      try {
        assertMeetingTransition(meeting.status, 'paused');
        store.meetings.set(meeting.id, { ...meeting, status: 'paused', revision: meeting.revision + 1 });
      } catch (err) {
        throw new ApiFailure('STATE_TRANSITION_INVALID', (err as Error).message);
      }
    }
    const interval = store.startPause(principal, track, atMs, body.reason ?? 'user_pause');
    bus.publish('recording.health', { meeting_id: meeting.id, track_id: track.id, state: 'paused', at_ms: atMs }, meeting.id);
    return { pause: interval, note: 'Pause interval recorded as an intentional gap in the Coverage Ledger.' };
  });

  app.post('/tracks/:id/resume', async (request) => {
    const principal = requirePrincipal(request);
    const track = ctx.mustGetTrack(principal, (request.params as { id: string }).id);
    const meeting = ctx.mustGetMeeting(principal, track.meeting_id);
    const body = (request.body ?? {}) as { at_ms?: number };
    const closed = store.endPause(track.id, body.at_ms ?? track.duration_ms);

    if (meeting.status === 'paused') {
      try {
        assertMeetingTransition(meeting.status, 'recording');
        store.meetings.set(meeting.id, { ...meeting, status: 'recording', revision: meeting.revision + 1 });
      } catch {
        /* no-op */
      }
    }
    bus.publish('recording.health', { meeting_id: meeting.id, track_id: track.id, state: 'resumed' }, meeting.id);
    return { resumed: true, closed_interval: closed };
  });

  app.put('/tracks/:id/chunks/:seq', { schema: { body: chunkPutSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const track = ctx.mustGetTrack(principal, (request.params as { id: string }).id);
    const seq = Number((request.params as { seq: string }).seq);
    if (!Number.isInteger(seq) || seq < 0) {
      throw new ApiFailure('VALIDATION_FAILED', 'chunk seq must be a non-negative integer', { details: { field: 'seq' } });
    }
    if (track.status === 'completed') {
      throw new ApiFailure('STATE_TRANSITION_INVALID', 'Track is already finalized');
    }

    const body = request.body as {
      start_sample: number;
      end_sample: number;
      hash: string;
      byte_length?: number;
      payload_base64?: string;
      rms?: number;
      status?: 'pending' | 'recorded' | 'verified' | 'gap' | 'failed';
      reason?: string | null;
    };

    if (body.end_sample <= body.start_sample) {
      throw new ApiFailure('VALIDATION_FAILED', 'end_sample must be greater than start_sample', {
        details: { field: 'end_sample' },
      });
    }
    if (body.status === 'gap') {
      throw new ApiFailure('VALIDATION_FAILED', 'Gaps are derived from missing seq numbers, not uploaded directly');
    }

    let byteLength = body.byte_length ?? 0;
    if (body.payload_base64) {
      byteLength = Math.max(byteLength, Math.floor((body.payload_base64.length * 3) / 4));
    }
    if (byteLength > ctx.config.maxChunkBytes) {
      throw new ApiFailure('PAYLOAD_TOO_LARGE', `Chunk of ${byteLength} bytes exceeds limit ${ctx.config.maxChunkBytes}`, {
        details: { max_chunk_bytes: ctx.config.maxChunkBytes },
      });
    }

    const idemKey = (request.headers['idempotency-key'] as string | undefined) ?? body.hash;
    const key = `chunk:${track.id}:${seq}`;
    const replay = store.replayIdempotent<{ chunk_id: string; hash: string }>(key);
    if (replay && idemKey && replay.hash === body.hash) {
      const existing = store.chunks.get(store.chunkKey(track.id, seq));
      reply.code(200);
      return { chunk: existing, deduplicated: true };
    }
    if (replay && replay.hash !== body.hash) {
      throw new ApiFailure('CHUNK_CONFLICT', `Chunk seq ${seq} already stored with a different hash`, {
        details: { seq, stored_hash_prefix: replay.hash.slice(0, 12) },
      });
    }

    const chunk = store.putChunk(principal, track, seq, {
      start_sample: body.start_sample,
      end_sample: body.end_sample,
      hash: body.hash,
      byte_length: byteLength,
      rms: body.rms ?? null,
      status: body.status ?? 'recorded',
      idempotency_key: idemKey ?? null,
    });
    if (idemKey) store.rememberIdempotent(key, { chunk_id: chunk.id, hash: body.hash });

    track.duration_ms = Math.max(
      track.duration_ms,
      Math.round((body.end_sample / track.sample_rate) * 1000)
    );
    store.tracks.set(track.id, track);

    if (seq % 20 === 0) {
      bus.publish(
        'recording.health',
        { meeting_id: track.meeting_id, track_id: track.id, state: 'healthy', last_seq: seq, duration_ms: track.duration_ms },
        track.meeting_id
      );
    }
    reply.code(replay ? 200 : 201);
    return { chunk, next_seq: seq + 1 };
  });

  app.post('/tracks/:id/complete', async (request) => {
    const principal = requirePrincipal(request);
    const track = ctx.mustGetTrack(principal, (request.params as { id: string }).id);
    const meeting = ctx.mustGetMeeting(principal, track.meeting_id);
    if (track.status === 'completed') {
      return { track, deduplicated: true, coverage: store.coverage.get(track.id) ?? [] };
    }

    const chunks = store.listChunks(track.id);
    const maxSample = chunks.reduce((acc, c) => Math.max(acc, c.end_sample), 0);
    track.duration_ms = Math.max(track.duration_ms, Math.round((maxSample / track.sample_rate) * 1000));
    track.status = 'completed';
    store.tracks.set(track.id, track);

    store.endPause(track.id, track.duration_ms);
    // The Coverage Ledger is derived automatically so no job is required for it.
    buildCoverageFromChunks(ctx.deps, meeting);
    store.auditEvent(principal, meeting.id, 'track.completed', {
      track_id: track.id,
      chunks: chunks.length,
      duration_ms: track.duration_ms,
    });

    let next = meeting;
    if (meeting.status === 'recording' || meeting.status === 'paused') {
      assertMeetingTransition(meeting.status, 'finalizing');
      next = { ...meeting, status: 'finalizing', revision: meeting.revision + 1 };
      store.meetings.set(meeting.id, next);
    }
    if (next.status === 'finalizing') {
      next = { ...next, status: 'recorded', revision: next.revision + 1, duration_ms: store.totalMeetingDurationMs(next.id) };
      store.meetings.set(meeting.id, next);
    }

    const coverage = store.coverage.get(track.id) ?? [];
    bus.publish(
      'coverage.updated',
      {
        meeting_id: meeting.id,
        track_id: track.id,
        summary: computeCoverageSummary(coverage, track.duration_ms),
      },
      meeting.id
    );
    bus.publish('meeting.updated', { meeting_id: meeting.id, status: next.status }, meeting.id);
    return {
      track,
      meeting: next,
      chunks: chunks.length,
      coverage,
      holes: countHoles(chunks),
    };
  });
}

function countHoles(chunks: Array<{ seq: number }>): number {
  let holes = 0;
  let expected = 0;
  for (const chunk of chunks) {
    if (chunk.seq > expected) holes += chunk.seq - expected;
    expected = chunk.seq + 1;
  }
  return holes;
}

export function newIdempotencyKey(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}
