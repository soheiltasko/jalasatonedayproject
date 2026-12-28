import { randomUUID } from 'node:crypto';
import {
  assertMeetingTransition,
  computeCoverageSummary,
  validateActionItem,
  type CoverageSpan,
  type JobStage,
  type Meeting,
  type MeetingStatus,
  type UUID,
} from '@meeting-intel/contracts';
import { MockLlmAdapter, MockSttAdapter, extractActionItems } from '@meeting-intel/ai-adapters';
import { normalizePersianText, runQaPass, stitchSegments, type QaFinding } from '@meeting-intel/transcript-engine';
import {
  exportActionItemsCsv,
  exportMeetingJson,
  exportSrt,
  exportTranscriptMarkdown,
  exportTranscriptTxt,
  exportVtt,
} from '@meeting-intel/export';
import { ApiFailure } from './errors.js';
import type { EventBus } from './events.js';
import { MemoryStore, type JobRecord, type Principal } from './store.js';

export interface PipelineDeps {
  store: MemoryStore;
  bus: EventBus;
  stt: MockSttAdapter;
  llm: MockLlmAdapter;
  tickMs: number;
}

const VAD_SILENCE_RMS = 0.02;

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : new Promise((resolve) => setImmediate(resolve));
}

function meetingSetStatus(store: MemoryStore, bus: EventBus, principal: Principal, meeting: Meeting, to: MeetingStatus): Meeting {
  try {
    assertMeetingTransition(meeting.status, to);
  } catch (err) {
    throw new ApiFailure('STATE_TRANSITION_INVALID', (err as Error).message, {
      details: { from: meeting.status, to },
    });
  }
  const next: Meeting = { ...meeting, status: to, revision: meeting.revision + 1 };
  store.meetings.set(meeting.id, next);
  bus.publish('meeting.updated', { meeting_id: next.id, status: next.status, revision: next.revision }, next.id);
  return next;
}

function trackSpans(store: MemoryStore, trackId: UUID): CoverageSpan[] {
  return store.coverage.get(trackId) ?? [];
}

function sampleToMs(sample: number, sampleRate: number): number {
  return Math.round((sample / Math.max(1, sampleRate)) * 1000);
}

/** Derive audio ranges from the chunk ledger; missing seq numbers become capture gaps. */
export function buildCoverageFromChunks(deps: PipelineDeps, meeting: Meeting): { spans: number; gaps: number } {
  const { store, bus } = deps;
  let spans = 0;
  let gaps = 0;

  for (const track of store.tracks.values()) {
    if (track.meeting_id !== meeting.id || track.status !== 'completed') continue;
    const chunks = store.listChunks(track.id);
    const msPerSample = 1000 / track.sample_rate;
    const existing = trackSpans(store, track.id);
    if (existing.length > 0) continue;
    let expectedSeq = 0;
    let cursorMs = 0;

    for (const chunk of chunks) {
      if (chunk.seq > expectedSeq) {
        const gapStart = cursorMs;
        const gapEnd = Math.round(chunk.start_sample * msPerSample);
        store.addCoverageSpan(track.id, {
          track_id: track.id,
          start_ms: gapStart,
          end_ms: gapEnd,
          status: 'capture_gap',
          reason: `missing_chunks_${chunk.seq - expectedSeq}`,
        });
        gaps += 1;
        cursorMs = gapEnd;
      }
      const startMs = Math.round(chunk.start_sample * msPerSample);
      const endMs = Math.round(chunk.end_sample * msPerSample);
      store.addCoverageSpan(track.id, {
        track_id: track.id,
        start_ms: startMs,
        end_ms: endMs,
        status: chunk.status === 'failed' ? 'failed' : 'pending',
        reason: chunk.status === 'failed' ? 'chunk_write_failed' : null,
      });
      spans += 1;
      cursorMs = endMs;
      expectedSeq = chunk.seq + 1;
    }

    track.duration_ms = Math.max(track.duration_ms, Math.round(cursorMs));
    store.tracks.set(track.id, track);
    bus.publish(
      'coverage.updated',
      { meeting_id: meeting.id, track_id: track.id, spans, gaps, summary: computeCoverageSummary(trackSpans(store, track.id), track.duration_ms) },
      meeting.id
    );
  }

  return { spans, gaps };
}

async function runStage(
  deps: PipelineDeps,
  job: JobRecord,
  principal: Principal,
  progress: (p: number) => Promise<void>
): Promise<unknown> {
  const { store, bus } = deps;
  const meeting = store.meetings.get(job.meeting_id);
  if (!meeting) throw new ApiFailure('NOT_FOUND', 'Meeting disappeared while running the job');

  switch (job.stage) {
    case 'ingest': {
      const result = buildCoverageFromChunks(deps, meeting);
      await progress(0.6);
      await sleep(deps.tickMs);
      return result;
    }

    case 'vad': {
      const tracks = [...store.tracks.values()].filter((t) => t.meeting_id === meeting.id);
      let resolved = 0;
      for (const track of tracks) {
        for (const span of trackSpans(store, track.id)) {
          if (span.status !== 'pending') continue;
          const chunks = store.listChunks(track.id).filter(
            (c) =>
              sampleToMs(c.start_sample, track.sample_rate) < span.end_ms &&
              sampleToMs(c.end_sample, track.sample_rate) > span.start_ms
          );
          const rms =
            chunks.length > 0 ? Math.max(...chunks.map((c) => c.rms ?? rmsOf(c.hash))) : 0;
          store.setCoverageStatus(
            track.id,
            span.id,
            rms < VAD_SILENCE_RMS ? 'silence_verified' : 'speech',
            rms < VAD_SILENCE_RMS ? 'low_energy' : null
          );
          resolved += 1;
          await progress(Math.min(0.95, 0.2 + resolved * 0.2));
          await sleep(deps.tickMs);
        }
      }
      bus.publish('recording.health', { meeting_id: meeting.id, stage: 'vad', resolved_spans: resolved }, meeting.id);
      return { resolved_spans: resolved };
    }

    case 'stt': {
      if (meeting.consent_state === 'pending') {
        throw new ApiFailure('CONSENT_REQUIRED', 'Consent must be recorded before transcription');
      }
      const tracks = [...store.tracks.values()].filter((t) => t.meeting_id === meeting.id);
      let current = meeting;
      if (current.status !== 'transcribing') current = meetingSetStatus(store, bus, principal, current, 'transcribing');

      const revision = store.createRevision(meeting.id, {
        kind: 'raw',
        model_id: deps.stt.id,
        label: 'raw mock stt',
      });

      let totalSegments = 0;
      for (const track of tracks) {
        const spans = trackSpans(store, track.id);
        // Spans that VAD has not classified yet ('pending') are still transcribable;
        // capture gaps, failed and uncertain spans are never turned into text.
        const SPEECH_ELIGIBLE = new Set(['speech', 'pending']);
        const coverage = spans.length
          ? spans.map((sp) => ({
              start_ms: sp.start_ms,
              end_ms: sp.end_ms,
              speech: SPEECH_ELIGIBLE.has(sp.status),
            }))
          : [{ start_ms: 0, end_ms: track.duration_ms, speech: true }];

        const produced = await deps.stt.transcribe({
          meeting_id: meeting.id,
          track_id: track.id,
          revision_id: revision.id,
          language: meeting.language === 'en' ? 'en' : 'fa',
          duration_ms: track.duration_ms,
          coverage,
        });

        const speakerCount = 2;
        for (let i = 0; i < produced.length; i += 1) {
          const seg = produced[i];
          const speaker = store.ensureSpeaker(meeting.id, i % speakerCount);
          const record = store.addSegment(revision, {
            track_id: track.id,
            speaker_id: speaker.id,
            start_ms: seg.start_ms,
            end_ms: seg.end_ms,
            text: seg.text,
            language: seg.language,
            confidence: seg.confidence,
            flags: ['mock_stt'],
          });
          totalSegments += 1;
          bus.publish(
            'transcript.segment',
            {
              meeting_id: meeting.id,
              revision_id: revision.id,
              segment_id: record.id,
              start_ms: record.start_ms,
              end_ms: record.end_ms,
              speaker_id: record.speaker_id,
              text: record.text,
              is_mock: deps.stt.isMock,
            },
            meeting.id
          );
          await progress(Math.min(0.95, 0.1 + (i + 1) / Math.max(1, produced.length) * 0.8));
          await sleep(deps.tickMs);
        }
      }

      current = meetingSetStatus(store, bus, principal, current, 'reviewing');
      store.auditEvent(principal, current.id, 'transcript.revision.created', {
        revision_id: revision.id,
        segments: totalSegments,
        is_mock: true,
      });
      return { revision_id: revision.id, segments: totalSegments, is_mock: true };
    }

    case 'stitch': {
      const head = store.headRevision(meeting.id);
      if (!head) throw new ApiFailure('VALIDATION_FAILED', 'No transcript revision to stitch');
      const raw = store.segmentsOfRevision(head.id);
      const stitched = stitchSegments(
        raw.map((r) => ({ ...r, text: normalizePersianText(r.text) }))
      );
      const revision = store.createRevision(meeting.id, {
        kind: 'normalized',
        model_id: 'transcript-engine',
        parent_id: head.id,
        label: 'normalized + stitched',
      });
      const speakers = [...store.speakers.values()];
      const speakerFor = (id: UUID | null): UUID | null => speakers.find((s) => s.id === id)?.id ?? null;
      for (const seg of stitched) {
        store.addSegment(revision, {
          track_id: seg.track_id,
          speaker_id: speakerFor(seg.speaker_id),
          start_ms: seg.start_ms,
          end_ms: seg.end_ms,
          text: seg.text,
          language: seg.language,
          confidence: seg.confidence,
          flags: seg.flags,
        });
      }
      return { revision_id: revision.id, from: raw.length, to: stitched.length };
    }

    case 'diarization': {
      const head = store.headRevision(meeting.id);
      if (!head) throw new ApiFailure('VALIDATION_FAILED', 'No transcript revision for diarization');
      const segments = store.segmentsOfRevision(head.id);
      const turns = Math.max(1, Math.min(4, Math.ceil(segments.length / 3)));
      for (let i = 0; i < segments.length; i += 1) {
        const speaker = store.ensureSpeaker(meeting.id, i % turns);
        segments[i].speaker_id = speaker.id;
        segments[i].etag += 1;
        bus.publish(
          'transcript.segment',
          { meeting_id: meeting.id, segment_id: segments[i].id, speaker_id: speaker.id, revision_id: head.id },
          meeting.id
        );
        await progress(Math.min(0.95, (i + 1) / Math.max(1, segments.length)));
        await sleep(deps.tickMs);
      }
      return { speakers: turns, segments: segments.length };
    }

    case 'qa': {
      const head = store.headRevision(meeting.id);
      const segments = head ? store.segmentsOfRevision(head.id) : [];
      const expected = store.totalMeetingDurationMs(meeting.id);
      const findings: QaFinding[] = runQaPass(segments, expected);
      const tracks = [...store.tracks.values()].filter((t) => t.meeting_id === meeting.id);
      for (const track of tracks) {
        for (const span of trackSpans(store, track.id)) {
          if (span.status === 'pending' || span.status === 'uncertain') {
            store.setCoverageStatus(track.id, span.id, 'uncertain', 'qa_unresolved');
          }
        }
        bus.publish('coverage.updated', {
          meeting_id: meeting.id,
          track_id: track.id,
          summary: computeCoverageSummary(trackSpans(store, track.id), track.duration_ms),
        }, meeting.id);
      }
      await progress(1);
      return { findings, expected_ms: expected, coverage: tracks.map((t) => computeCoverageSummary(trackSpans(store, t.id), t.duration_ms)) };
    }

    case 'minutes': {
      let current = meeting;
      // Walk the documented state machine instead of jumping straight to 'ready'.
      const walk: Partial<Record<MeetingStatus, MeetingStatus>> = {
        draft: 'recorded',
        recorded: 'reviewing',
        reviewing: 'generating',
      };
      let guard = 0;
      while (walk[current.status] && guard < 4) {
        current = meetingSetStatus(store, bus, principal, current, walk[current.status]!);
        guard += 1;
      }
      if (current.status !== 'generating' && current.status !== 'ready') {
        throw new ApiFailure('STATE_TRANSITION_INVALID', `Cannot generate minutes while meeting status is ${current.status}`);
      }
      const head = store.headRevision(meeting.id);
      const segments = head ? store.segmentsOfRevision(head.id) : [];
      if (segments.length === 0) throw new ApiFailure('VALIDATION_FAILED', 'Cannot generate minutes without transcript segments');
      const revisionId = head!.id;
      const segmentsById = store.segmentsByIdMap(meeting.id);

      const minutes = await deps.llm.generateMinutes({
        meeting_id: meeting.id,
        segments,
        participants: [...store.participants.values()]
          .filter((p) => p.meeting_id === meeting.id)
          .map((p) => p.display_name),
      });
      await progress(0.4);
      await sleep(deps.tickMs);

      const summaryArtifact = store.addArtifact(principal, {
        meeting_id: meeting.id,
        revision_id: revisionId,
        type: 'executive_summary',
        content: { summary: minutes.summary, is_mock: minutes.is_mock, language: meeting.language ?? 'fa' },
        status: 'needs_review',
      });
      const decisionArtifact = store.addArtifact(principal, {
        meeting_id: meeting.id,
        revision_id: revisionId,
        type: 'decisions',
        content: {
          decisions: minutes.decisions.map((d) => ({
            description: d.description,
            evidence: { segment_id: d.evidence_segment_id, quote: d.quote },
          })),
          is_mock: minutes.is_mock,
        },
        status: 'needs_review',
      });

      const created: Array<{ id: UUID; valid: boolean; issues: string[] }> = [];
      const rawProposed = minutes.action_items.length
        ? minutes.action_items
        : extractActionItems(segments, {
            participants: [...store.participants.values()]
              .filter((p) => p.meeting_id === meeting.id)
              .map((p) => p.display_name),
          }).map((a) => ({ ...a, meeting_id: meeting.id }));

      // The same commitment can be repeated across turns; keep one item per description.
      const seen = new Set<string>();
      const proposed = rawProposed.filter((item) => {
        const key = item.description.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 90);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      for (const item of proposed) {
        const withMeeting = { ...item, meeting_id: meeting.id };
        const result = validateActionItem(withMeeting, segmentsById);
        created.push({ id: item.id, valid: result.valid, issues: result.issues.map((i) => i.code) });
        if (!result.valid) continue;
        store.addActionItem(principal, {
          meeting_id: meeting.id,
          artifact_id: summaryArtifact.id,
          description: withMeeting.description,
          owner_id: withMeeting.owner_id,
          owner: withMeeting.owner ?? null,
          due_at: withMeeting.due_at,
          due_date_raw: withMeeting.due_date_raw,
          status: 'proposed',
          evidence: withMeeting.evidence,
          verification: withMeeting.verification,
          inferred: true,
        });
      }

      const actionArtifact = store.addArtifact(principal, {
        meeting_id: meeting.id,
        revision_id: revisionId,
        type: 'action_items',
        content: {
          items: created.map((c) => c.id),
          rejected: created.filter((c) => !c.valid),
          is_mock: minutes.is_mock,
        },
        status: created.some((c) => !c.valid) ? 'needs_review' : 'draft',
        validation_issues: created
          .filter((c) => !c.valid)
          .flatMap((c) => c.issues.map((code) => ({ code, message: `Action item ${c.id} failed evidence validation`, field: 'evidence' }))),
      });

      bus.publish('artifact.ready', {
        meeting_id: meeting.id,
        artifact_ids: [summaryArtifact.id, decisionArtifact.id, actionArtifact.id],
        is_mock: minutes.is_mock,
      }, meeting.id);

      current = meetingSetStatus(store, bus, principal, current, 'ready');
      await progress(1);
      return {
        summary_artifact_id: summaryArtifact.id,
        decision_artifact_id: decisionArtifact.id,
        action_artifact_id: actionArtifact.id,
        action_items_created: created.filter((c) => c.valid).length,
        action_items_rejected: created.filter((c) => !c.valid).length,
        is_mock: minutes.is_mock,
      };
    }

    case 'export': {
      return buildExports(deps, job, principal, meeting);
    }
  }
}

/** Deterministic pseudo-RMS derived from the chunk hash (no audio decoding in sandbox). */
function rmsOf(hash: string): number {
  const digits = hash.replace(/[^0-9a-f]/gi, '').slice(0, 4);
  const value = parseInt(digits || '8', 16);
  return value / 0xffff;
}

export function buildExports(deps: PipelineDeps, job: JobRecord, principal: Principal, meeting: Meeting): { export_ids: UUID[] } {
  const { store } = deps;
  const head = store.headRevision(meeting.id);
  const segments = head ? store.segmentsOfRevision(head.id) : [];
  const speakers = [...store.speakers.values()].filter((s) => s.meeting_id === meeting.id);
  const items = [...store.actionItems.values()].filter((a) => a.meeting_id === meeting.id);
  const safeTitle = meeting.title.replace(/[^0-9a-z\u0600-\u06FF]+/gi, '-').slice(0, 40) || meeting.id.slice(0, 8);
  const ids: UUID[] = [];

  const files: Array<{ format: string; filename: string; content_type: string; content: string }> = [
    {
      format: 'txt',
      filename: `${safeTitle}.txt`,
      content_type: 'text/plain; charset=utf-8',
      content: exportTranscriptTxt(meeting, segments, speakers),
    },
    {
      format: 'markdown',
      filename: `${safeTitle}.md`,
      content_type: 'text/markdown; charset=utf-8',
      content: exportTranscriptMarkdown(meeting, segments, speakers, items),
    },
    {
      format: 'json',
      filename: `${safeTitle}.json`,
      content_type: 'application/json; charset=utf-8',
      content: exportMeetingJson(meeting, segments, speakers, items),
    },
    {
      format: 'srt',
      filename: `${safeTitle}.srt`,
      content_type: 'application/x-subrip; charset=utf-8',
      content: exportSrt(segments, speakers),
    },
    {
      format: 'vtt',
      filename: `${safeTitle}.vtt`,
      content_type: 'text/vtt; charset=utf-8',
      content: exportVtt(segments, speakers),
    },
    {
      format: 'csv',
      filename: `${safeTitle}-actions.csv`,
      content_type: 'text/csv; charset=utf-8',
      content: exportActionItemsCsv(items),
    },
  ];

  for (const file of files) {
    const record = store.addExport(principal, { meeting_id: meeting.id, ...file });
    ids.push(record.id);
    deps.bus.publish('export.ready', { meeting_id: meeting.id, export_id: record.id, format: record.format }, meeting.id);
  }
  void job;
  return { export_ids: ids };
}

export const JOB_STAGES: readonly JobStage[] = [
  'ingest',
  'vad',
  'stt',
  'stitch',
  'qa',
  'diarization',
  'minutes',
  'export',
];

/**
 * Runs a job to completion with cooperative cancellation: the state is re-read
 * between ticks, so POST /jobs/{id}/cancel stops the pipeline without killing
 * the meeting or losing already produced segments (Section 9).
 */
export async function executeJob(deps: PipelineDeps, job: JobRecord, principal: Principal): Promise<JobRecord> {
  const { store, bus } = deps;
  job.state = 'running';
  job.updated_at = new Date().toISOString();
  bus.publish('job.progress', { job_id: job.id, stage: job.stage, state: job.state, progress: 0.05, attempt: job.attempt }, job.meeting_id);

  const progress = async (p: number): Promise<void> => {
    const current = store.jobs.get(job.id);
    if (!current) return;
    if (current.cancel_requested) {
      throw Object.assign(new ApiFailure('VALIDATION_FAILED', 'cancelled'), { name: 'CancelSignal' });
    }
    current.progress = Math.max(current.progress, Math.min(1, p));
    current.updated_at = new Date().toISOString();
    bus.publish(
      'job.progress',
      { job_id: current.id, stage: current.stage, state: current.state, progress: current.progress, attempt: current.attempt },
      current.meeting_id
    );
    await sleep(0);
  };

  try {
    const result = await runStage(deps, job, principal, progress);
    const current = store.jobs.get(job.id)!;
    if (current.cancel_requested) throw new CancelledError();
    current.state = 'completed';
    current.progress = 1;
    current.result = result;
    current.updated_at = new Date().toISOString();
    store.auditEvent(principal, current.meeting_id, 'job.completed', { stage: current.stage, attempt: current.attempt });
    bus.publish('job.progress', { job_id: current.id, stage: current.stage, state: current.state, progress: 1, attempt: current.attempt }, current.meeting_id);
    return current;
  } catch (err) {
    const current = store.jobs.get(job.id)!;
    current.updated_at = new Date().toISOString();
    if (err instanceof CancelledError || current.cancel_requested || (err as Error)?.name === 'CancelSignal') {
      current.state = 'cancelled';
      current.error_code = 'E_CANCELLED';
      current.error_message = 'Cancelled by client';
      store.auditEvent(principal, current.meeting_id, 'job.cancelled', { stage: current.stage });
      bus.publish('job.progress', { job_id: current.id, stage: current.stage, state: current.state, progress: current.progress }, current.meeting_id);
      return current;
    }
    const failure = err instanceof ApiFailure ? err : new ApiFailure('INTERNAL_ERROR', (err as Error).message);
    current.state = failure.code === 'INTERNAL_ERROR' ? 'failed' : 'failed';
    current.error_code = failure.code;
    current.error_message = failure.message;
    store.auditEvent(principal, current.meeting_id, 'job.failed', { stage: current.stage, code: current.error_code });
    bus.publish(
      'job.progress',
      { job_id: current.id, stage: current.stage, state: current.state, progress: current.progress, error_code: current.error_code },
      current.meeting_id
    );
    return current;
  }
}

class CancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelledError';
  }
}

export function makeDeps(store: MemoryStore, bus: EventBus, tickMs: number): PipelineDeps {
  return {
    store,
    bus,
    stt: new MockSttAdapter({ segmentMs: 12000 }),
    llm: new MockLlmAdapter(),
    tickMs,
  };
}

export function newIdempotencyKey(provided: string | undefined, stage: JobStage, meetingId: UUID): string {
  return provided ?? `${stage}:${meetingId}:${randomUUID()}`;
}
