import type { FastifyInstance } from 'fastify';
import {
  assertMeetingTransition,
  validateActionItem,
  type ArtifactType,
  type Meeting,
  type Participant,
} from '@meeting-intel/contracts';
import {
  buildMinutesDocument,
  exportActionItemsCsv,
  exportMeetingJson,
  exportMinutesBundleZip,
  exportMinutesDocx,
  exportMinutesHtml,
  exportMinutesMarkdown,
  exportSrt,
  exportTranscriptMarkdown,
  exportTranscriptTxt,
  exportVtt,
  MINUTES_TEMPLATE,
  MINUTES_TEMPLATE_VERSION,
  type MinutesDocument,
  type MinutesInput,
} from '@meeting-intel/export';
import { computeCoverageSummary } from '@meeting-intel/contracts';

/** The role the minutes template treats as absence (section ۲ split in packages/export). */
const ABSENT_ROLE = '\u063a\u0627\u06cc\u0628';
import { ApiFailure } from '../errors.js';
import { requirePrincipal } from '../security.js';
import type { MinutesDraftRecord, SegmentRecord } from '../store.js';
import type { RouteCtx } from '../context.js';
import {
  actionItemSchema,
  artifactApproveSchema,
  artifactGenerateSchema,
  askSchema,
  exportCreateSchema,
  minutesApprovalSchema,
  minutesDraftSchema,
} from '../schemas.js';

export const EXPORT_FORMATS = [
  'txt',
  'markdown',
  'json',
  'srt',
  'vtt',
  'csv',
  'minutes',
  'html',
  'docx',
  'zip',
] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

function normalizeFormat(input: string): ExportFormat {
  const map: Record<string, ExportFormat> = {
    txt: 'txt',
    text: 'txt',
    md: 'markdown',
    markdown: 'markdown',
    json: 'json',
    srt: 'srt',
    vtt: 'vtt',
    csv: 'csv',
    minutes: 'minutes',
    minutes_md: 'minutes',
    minutes_markdown: 'minutes',
    html: 'html',
    docx: 'docx',
    word: 'docx',
    zip: 'zip',
    bundle: 'zip',
  };
  const format = map[input.toLowerCase()];
  if (!format) {
    throw new ApiFailure('EXPORT_FORMAT_INVALID', `Unsupported export format '${input}'`, {
      details: { supported: EXPORT_FORMATS },
    });
  }
  return format;
}

function safeName(meeting: Meeting): string {
  return meeting.title.replace(/[^0-9a-z\u0600-\u06FF]+/gi, '-').slice(0, 40) || meeting.id.slice(0, 8);
}

export function registerOutputRoutes(app: FastifyInstance, ctx: RouteCtx): void {
  const { store, bus } = ctx;

  // --- artifacts ----------------------------------------------------------

  app.get('/meetings/:id/artifacts', async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const query = request.query as { type?: ArtifactType; status?: string };
    let items = [...store.artifacts.values()].filter((a) => a.meeting_id === meeting.id);
    if (query.type) items = items.filter((a) => a.type === query.type);
    if (query.status) items = items.filter((a) => a.status === query.status);
    return {
      meeting_id: meeting.id,
      artifacts: items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
      action_items: [...store.actionItems.values()].filter((a) => a.meeting_id === meeting.id),
    };
  });

  app.post('/meetings/:id/artifacts/generate', { schema: { body: artifactGenerateSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const segments = store.segmentsOfMeeting(meeting.id);
    if (segments.length === 0) {
      throw new ApiFailure('VALIDATION_FAILED', 'No transcript segments available for this meeting', {
        details: { hint: 'POST /v1/meetings/{id}/jobs with stage=stt first' },
      });
    }
    const job = store.createJob(principal, {
      meeting_id: meeting.id,
      stage: 'minutes',
      profile: 'balanced',
      revision: null,
      range: null,
      track_id: null,
      idempotency_key: `minutes:${meeting.id}:${Date.now()}`,
    });
    const done = await ctx.runJobNow(job, principal);
    if (done.state === 'failed') {
      throw new ApiFailure(
        done.error_code === 'CONSENT_REQUIRED' ? 'CONSENT_REQUIRED' : 'INTERNAL_ERROR',
        done.error_message ?? 'Minutes generation failed',
        { details: { job_id: done.id } }
      );
    }
    const artifacts = [...store.artifacts.values()].filter((a) => a.meeting_id === meeting.id);
    const wanted = (request.body as { types?: ArtifactType[] }).types;
    return {
      job: done,
      artifacts: wanted ? artifacts.filter((a) => wanted.includes(a.type)) : artifacts,
      meeting: store.meetings.get(meeting.id),
      note: 'Minutes were produced by the DEV MOCK adapter; every claim links to a segment id.',
    };
  });

  app.get('/artifacts/:id', async (request) => {
    const principal = requirePrincipal(request);
    const artifact = store.artifacts.get((request.params as { id: string }).id);
    if (!artifact || !store.getMeeting(principal, artifact.meeting_id)) {
      throw new ApiFailure('NOT_FOUND', 'Artifact not found in this workspace');
    }
    return { artifact };
  });

  app.post('/artifacts/:id/approve', { schema: { body: artifactApproveSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const artifact = store.artifacts.get((request.params as { id: string }).id);
    if (!artifact || !store.getMeeting(principal, artifact.meeting_id)) {
      throw new ApiFailure('NOT_FOUND', 'Artifact not found in this workspace');
    }
    if (artifact.validation_issues.length > 0) {
      throw new ApiFailure('ARTIFACT_NEEDS_REVIEW', 'Artifact has unresolved evidence validation issues', {
        details: { issues: artifact.validation_issues },
      });
    }
    const meeting = store.meetings.get(artifact.meeting_id)!;
    if (meeting.status !== 'ready') {
      throw new ApiFailure('STATE_TRANSITION_INVALID', `Meeting must be 'ready' to approve artifacts (status=${meeting.status})`);
    }

    const now = new Date().toISOString();
    const updated = {
      ...artifact,
      status: 'approved' as const,
      approved_by: (request.body as { approved_by: string }).approved_by,
      approved_at: now,
      updated_at: now,
    };
    store.artifacts.set(artifact.id, updated);

    const remaining = [...store.artifacts.values()].filter(
      (a) => a.meeting_id === meeting.id && a.status !== 'approved' && a.type !== 'risks'
    );
    let next = meeting;
    if (remaining.length === 0) {
      assertMeetingTransition(meeting.status, 'approved');
      next = { ...meeting, status: 'approved', revision: meeting.revision + 1 };
      store.meetings.set(meeting.id, next);
    }

    store.auditEvent(principal, artifact.id, 'artifact.approved', {
      type: artifact.type,
      approved_by: updated.approved_by,
    });
    bus.publish('artifact.ready', {
      meeting_id: meeting.id,
      artifact_id: artifact.id,
      status: 'approved',
      meeting_status: next.status,
    }, meeting.id);
    return { artifact: updated, meeting: next };
  });

  // --- action items -------------------------------------------------------

  app.get('/action-items', async (request) => {
    const principal = requirePrincipal(request);
    const query = request.query as { meeting_id?: string; status?: string; limit?: string };
    let items = [...store.actionItems.values()].filter(
      (a) => a.workspace_id === principal.workspace_id && Boolean(store.meetings.get(a.meeting_id))
    );
    if (query.meeting_id) items = items.filter((a) => a.meeting_id === query.meeting_id);
    if (query.status) items = items.filter((a) => a.status === query.status);
    const limit = Math.min(500, Number(query.limit ?? 200) || 200);
    return { items: items.slice(0, limit), total: items.length };
  });

  app.post('/meetings/:id/action-items', { schema: { body: actionItemSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as {
      description: string;
      owner?: string | null;
      due_at?: string | null;
      due_date_raw?: string | null;
      status?: 'proposed' | 'confirmed' | 'in_progress' | 'done' | 'cancelled';
      evidence?: Array<{ segment_id: string; start_ms: number; end_ms: number; quote: string }>;
    };
    const item = store.addActionItem(principal, {
      meeting_id: meeting.id,
      artifact_id: null,
      description: body.description,
      owner_id: null,
      owner: body.owner ?? null,
      due_at: body.due_at ?? null,
      due_date_raw: body.due_date_raw ?? null,
      status: body.status ?? 'proposed',
      evidence: body.evidence ?? [],
      verification: (body.evidence ?? []).length > 0 ? 'verified' : 'needs_review',
      inferred: false,
    });
    const check = validateActionItem(item, store.segmentsByIdMap(meeting.id));
    if (!check.valid) {
      store.actionItems.delete(item.id);
      throw new ApiFailure('EVIDENCE_INVALID', 'Action item rejected: evidence does not match the transcript', {
        details: { issues: check.issues },
      });
    }
    store.auditEvent(principal, meeting.id, 'action_item.created', { item_id: item.id });
    bus.publish('task.updated', { meeting_id: meeting.id, action_item_id: item.id, status: item.status }, meeting.id);
    reply.code(201);
    return { item };
  });

  app.get('/action-items/:id', async (request) => {
    const principal = requirePrincipal(request);
    const item = store.actionItems.get((request.params as { id: string }).id);
    if (!item || item.workspace_id !== principal.workspace_id) {
      throw new ApiFailure('NOT_FOUND', 'Action item not found in this workspace');
    }
    return { item };
  });

  app.patch('/action-items/:id', { schema: { body: actionItemSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const item = store.actionItems.get((request.params as { id: string }).id);
    if (!item || item.workspace_id !== principal.workspace_id) {
      throw new ApiFailure('NOT_FOUND', 'Action item not found in this workspace');
    }
    const body = request.body as {
      description?: string;
      owner?: string | null;
      due_at?: string | null;
      due_date_raw?: string | null;
      status?: 'proposed' | 'confirmed' | 'in_progress' | 'done' | 'cancelled';
      evidence?: Array<{ segment_id: string; start_ms: number; end_ms: number; quote: string }>;
    };
    const next = {
      ...item,
      description: body.description ?? item.description,
      owner: body.owner !== undefined ? body.owner : item.owner,
      due_at: body.due_at !== undefined ? body.due_at : item.due_at,
      due_date_raw: body.due_date_raw !== undefined ? body.due_date_raw : item.due_date_raw,
      status: body.status ?? item.status,
      evidence: body.evidence ?? item.evidence,
      updated_at: new Date().toISOString(),
    };

    const warnings: string[] = [];
    if (next.status === 'confirmed' && next.evidence.length === 0) {
      warnings.push('A confirmed action item without evidence stays flagged as needs_review.');
    }
    if (next.evidence.length > 0) {
      const check = validateActionItem(next, store.segmentsByIdMap(next.meeting_id));
      if (!check.valid) {
        throw new ApiFailure('EVIDENCE_INVALID', 'Evidence does not match the transcript', {
          details: { issues: check.issues },
        });
      }
      next.verification = 'verified';
    } else {
      next.verification = 'needs_review';
    }
    if (body.owner !== undefined && body.owner) next.inferred = false;

    store.actionItems.set(next.id, next);
    store.auditEvent(principal, next.meeting_id, 'action_item.updated', {
      item_id: next.id,
      status: next.status,
    });
    bus.publish('task.updated', { meeting_id: next.meeting_id, action_item_id: next.id, status: next.status }, next.meeting_id);
    return { item: next, warnings };
  });

  // --- exports ------------------------------------------------------------

  /** Collects every stored fact the minute may state, and nothing it may not. */
  function minutesInput(meeting: Meeting, redact: boolean): MinutesInput {
    const head = store.headRevision(meeting.id);
    let segments: SegmentRecord[] = head ? store.segmentsOfRevision(head.id) : [];
    const speakers = [...store.speakers.values()].filter((speaker) => speaker.meeting_id === meeting.id);
    let items = [...store.actionItems.values()].filter((item) => item.meeting_id === meeting.id);
    const participants = [...store.participants.values()].filter((p) => p.meeting_id === meeting.id);
    const names = participants.map((p) => p.display_name).filter((n) => n.length > 1);
    if (redact) {
      const scrub = (text: string): string => names.reduce((acc, name) => acc.split(name).join('[REDACTED]'), text);
      segments = segments.map((segment) => ({ ...segment, text: scrub(segment.text) }));
      items = items.map((item) => ({
        ...item,
        description: scrub(item.description),
        owner: item.owner ? '[REDACTED]' : item.owner,
      }));
    }

    const artifact = (type: string): unknown =>
      [...store.artifacts.values()].find((a) => a.meeting_id === meeting.id && a.type === type)?.content;
    const asStrings = (value: unknown): string[] => {
      if (Array.isArray(value)) {
        return value
          .map((entry) =>
            typeof entry === 'string' ? entry : ((entry as { text?: string; item?: string })?.text ?? (entry as { item?: string })?.item ?? ''),
          )
          .filter((entry) => entry.length > 0);
      }
      return [];
    };
    const summaryArtifact = artifact('executive_summary') as { text?: string; summary?: string } | undefined;
    const decisionsArtifact = artifact('decisions');
    const risksArtifact = artifact('risks');
    const agendaArtifact = artifact('next_agenda');
    const trackIds = [...store.tracks.values()].filter((track) => track.meeting_id === meeting.id).map((track) => track.id);
    const spans = trackIds.flatMap((trackId) => store.coverage.get(trackId) ?? []);
    const coverage = computeCoverageSummary(spans, store.totalMeetingDurationMs(meeting.id));
    const track = [...store.tracks.values()].find((t) => t.meeting_id === meeting.id);

    const draft = store.minutesDrafts.get(meeting.id);
    return {
      meeting: redact ? { ...meeting, title: meeting.title } : meeting,
      // Section ۲ is a statement about who actually attended, so the saved draft wins over the
      // diarization-derived roster - but it only ever corrects attendance; it never deletes a
      // participant, and anyone the secretary did not name keeps their recorded state.
      participants: mergeRoster(participants, meeting.id, draft),
      speakers,
      segments,
      actionItems: items,
      summary: draft?.summary ?? summaryArtifact?.text ?? summaryArtifact?.summary ?? null,
      keyPoints: draft?.agenda?.length ? draft.agenda : asStrings(agendaArtifact),
      agenda: (draft?.agenda ?? []).map((title) => ({ title })),
      decisions: draft?.decisions?.length
        ? draft.decisions.map((text) => ({ text }))
        : (Array.isArray(decisionsArtifact) ? (decisionsArtifact as MinutesInput['decisions']) : undefined) ?? undefined,
      risks: draft?.risks?.length ? draft.risks : asStrings(risksArtifact),
      chair: draft?.chair ?? null,
      secretary: draft?.secretary ?? null,
      location: draft?.location ?? null,
      classification: draft?.classification,
      // Section ۱۱ only prints a signature that somebody actually gave; the renderer still
      // falls back to the chair/secretary names for the label and to «ثبت نشده» for the stamp.
      approval: draft
        ? {
            chair_name: draft.approved_by_chair,
            secretary_name: draft.approved_by_secretary,
            approved_at: draft.approved_at,
          }
        : undefined,
      nextMeetingAt: draft?.next_at ?? null,
      nextMeetingTopic: draft?.next_topic ?? null,
      audio: {
        // The stored track describes the capture, not a marketing name: source + codec.
        device: track ? `${track.source} · ${track.codec}` : null,
        sample_rate: track?.sample_rate ?? null,
        channels: track?.channels ?? null,
        coverage_ratio: coverage.coverage_ratio,
        silent_ms: coverage.silence_verified_ms,
        clipped_packets: null,
        gaps: trackIds
          .flatMap((trackId) => store.coverage.get(trackId) ?? [])
          .filter((span) => span.status === 'capture_gap')
          .map((span) => ({ start_ms: span.start_ms, end_ms: span.end_ms, reason: span.reason })),
        model: head?.model_id ?? null,
      },
      attachments: ['minutes.md', 'minutes.html', 'minutes.docx', 'transcript.txt', 'actions.csv', 'manifest.json'],
    };
  }

  /**
   * Apply the saved draft's attendance lists to the roster of section ۲.
   *
   * Rules that keep the document honest:
   * - a name that matches an existing participant (trimmed, case-folded) only has its attendance
   *   corrected; display name, role and any diarization link survive;
   * - a name that matches nobody is added as an unlinked participant (`confirmed: true`), so the
   *   appendix can still show that no audio was mapped to them;
   * - an absent name wins over a present one, because "غایب" is the stronger claim;
   * - nobody is ever removed, and a draft without lists changes nothing at all.
   */
  function mergeRoster(
    roster: Participant[],
    meetingId: string,
    draft?: MinutesDraftRecord,
  ): Participant[] {
    const present = draft?.present ?? [];
    const absent = draft?.absent ?? [];
    if (!present.length && !absent.length) return roster;
    const key = (value: string): string => value.trim().toLocaleLowerCase('fa');
    const presentSet = new Set(present.map(key));
    const absentSet = new Set(absent.map(key));
    const merged = roster.map((person) => {
      const name = key(person.display_name);
      if (absentSet.has(name)) return { ...person, role: ABSENT_ROLE, confirmed: false };
      if (presentSet.has(name)) return { ...person, confirmed: true };
      return person;
    });
    const known = new Set(merged.map((person) => key(person.display_name)));
    for (const name of absent) {
      if (!name.trim() || known.has(key(name))) continue;
      known.add(key(name));
      merged.push({ id: `roster:${meetingId}:a:${name}`, meeting_id: meetingId, display_name: name.trim(), role: ABSENT_ROLE, confirmed: false });
    }
    for (const name of present) {
      if (!name.trim() || known.has(key(name))) continue;
      known.add(key(name));
      merged.push({ id: `roster:${meetingId}:p:${name}`, meeting_id: meetingId, display_name: name.trim(), role: null, confirmed: true });
    }
    return merged;
  }

  function minutesFor(meeting: Meeting, redact: boolean): MinutesDocument {
    return buildMinutesDocument(minutesInput(meeting, redact));
  }

  function render(
    meeting: Meeting,
    format: ExportFormat,
    redact: boolean,
  ): { filename: string; content_type: string; content: string | Uint8Array } {
    const head = store.headRevision(meeting.id);
    let segments = head ? store.segmentsOfRevision(head.id) : [];
    const speakers = [...store.speakers.values()].filter((s) => s.meeting_id === meeting.id);
    let items = [...store.actionItems.values()].filter((a) => a.meeting_id === meeting.id);
    const names = [...store.participants.values()]
      .filter((p) => p.meeting_id === meeting.id)
      .map((p) => p.display_name)
      .filter((n) => n.length > 1);

    if (redact) {
      const scrub = (text: string): string =>
        names.reduce((acc, name) => acc.split(name).join('[REDACTED]'), text);
      segments = segments.map((s) => ({ ...s, text: scrub(s.text) }));
      items = items.map((a) => ({ ...a, description: scrub(a.description), owner: a.owner ? '[REDACTED]' : a.owner }));
    }

    const base = safeName(meeting);
    switch (format) {
      case 'txt':
        return {
          filename: `${base}.txt`,
          content_type: 'text/plain; charset=utf-8',
          content: exportTranscriptTxt(meeting, segments, speakers),
        };
      case 'markdown':
        return {
          filename: `${base}.md`,
          content_type: 'text/markdown; charset=utf-8',
          content: exportTranscriptMarkdown(meeting, segments, speakers, items),
        };
      case 'json':
        return {
          filename: `${base}.json`,
          content_type: 'application/json; charset=utf-8',
          content: exportMeetingJson(meeting, segments, speakers, items),
        };
      case 'srt':
        return { filename: `${base}.srt`, content_type: 'application/x-subrip; charset=utf-8', content: exportSrt(segments, speakers) };
      case 'vtt':
        return { filename: `${base}.vtt`, content_type: 'text/vtt; charset=utf-8', content: exportVtt(segments, speakers) };
      case 'csv':
        return {
          filename: `${base}-actions.csv`,
          content_type: 'text/csv; charset=utf-8',
          content: exportActionItemsCsv(items),
        };
      case 'minutes': {
        const document = minutesFor(meeting, redact);
        return {
          filename: `${document.document_no}-minutes.md`,
          content_type: 'text/markdown; charset=utf-8',
          content: exportMinutesMarkdown(document),
        };
      }
      case 'html': {
        const document = minutesFor(meeting, redact);
        return {
          filename: `${document.document_no}-minutes.html`,
          content_type: 'text/html; charset=utf-8',
          content: exportMinutesHtml(document),
        };
      }
      case 'docx': {
        const document = minutesFor(meeting, redact);
        return {
          filename: `${document.document_no}-minutes.docx`,
          content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          content: exportMinutesDocx(document),
        };
      }
      case 'zip': {
        const document = minutesFor(meeting, redact);
        return {
          filename: `${document.document_no}-bundle.zip`,
          content_type: 'application/zip',
          content: exportMinutesBundleZip(document, {
            json: exportMeetingJson(meeting, segments, speakers, items),
            transcriptTxt: exportTranscriptTxt(meeting, segments, speakers),
            transcriptMarkdown: exportTranscriptMarkdown(meeting, segments, speakers, items),
            srt: exportSrt(segments, speakers),
            vtt: exportVtt(segments, speakers),
            actionsCsv: exportActionItemsCsv(items),
            docx: exportMinutesDocx(document),
          }),
        };
      }
    }
  }

  // --- minutes --------------------------------------------------------------

  app.get('/meetings/:id/minutes', async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const redact = (request.query as { redact?: string }).redact === 'true';
    return {
      template_version: MINUTES_TEMPLATE_VERSION,
      sections: MINUTES_TEMPLATE,
      draft: store.minutesDrafts.get(meeting.id) ?? store.emptyDraft(principal, meeting),
      document: minutesFor(meeting, redact),
    };
  });

  app.put('/meetings/:id/minutes', { schema: { body: minutesDraftSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as Record<string, unknown>;
    const list = (key: string): string[] => (body[key] as string[] | undefined) ?? undefined!;
    // An unrelated draft edit must never clear a signature, and it must never forge one:
    // approved_* is copied from the stored draft and the schema rejects it in the request body.
    const signed = store.minutesDrafts.get(meeting.id) ?? store.emptyDraft(principal, meeting);
    const { draft, conflict } = store.saveMinutesDraft(
      principal,
      meeting,
      {
        chair: (body.chair as string | undefined) ?? null,
        secretary: (body.secretary as string | undefined) ?? null,
        location: (body.location as string | undefined) ?? null,
        classification: body.classification as never,
        summary: (body.summary as string | undefined) ?? null,
        agenda: list('agenda'),
        decisions: list('decisions'),
        risks: list('risks'),
        present: list('present'),
        absent: list('absent'),
        // An unrelated draft edit must never clear a signature, and it must never forge one:
        // approved_* is copied from the stored draft, and the schema rejects it in the body.
        approved_by_chair: signed.approved_by_chair,
        approved_by_secretary: signed.approved_by_secretary,
        approved_at: signed.approved_at,
        next_topic: (body.next_topic as string | undefined) ?? null,
        next_at: (body.next_at as string | undefined) ?? null,
      },
      typeof body.expected_revision === 'number' ? body.expected_revision : undefined,
    );
    if (conflict) {
      throw new ApiFailure('REVISION_CONFLICT', 'نسخهٔ ویرایش‌شدهٔ صورت‌جلسه قدیمی است', {
        details: { current_revision: draft.revision },
      });
    }
    // §9 fixes the event vocabulary, so a minute edit is announced as `meeting.updated`
    // with a minutes-specific payload instead of inventing a new event type.
    bus.publish('meeting.updated', { meeting_id: meeting.id, minutes_revision: draft.revision }, meeting.id);
    // The trail has to say the draft changed: without this a minute edited through the API would be
    // revision-locked yet invisible in `GET /v1/audit`.
    store.auditEvent(principal, meeting.id, 'minutes.draft.updated', {
      revision: draft.revision,
      present: (draft.present ?? []).length,
      absent: (draft.absent ?? []).length,
      decisions: (draft.decisions ?? []).length,
      actor: principal.actor,
    });
    reply.code(200);
    return { draft, document: minutesFor(meeting, false) };
  });

  /**
   * Section ۱۱ — تأیید و امضای صورت‌جلسه.
   *
   * Integrity rules, because a signed minute is the document people later argue from:
   * - only the two roles the template knows can sign (رئیس جلسه / دبیر);
   * - a document with no confirmed attendee cannot be approved at all;
   * - a signature can only be withdrawn by the same person who gave it;
   * - approving as chair/secretary fills the section-۱ name **only when it was empty**, so a
   *   signature can never silently rename the person the minutes were written about;
   * - the act bumps the draft revision and is audited, so the paper trail shows who signed what.
   */
  app.post(
    '/meetings/:id/minutes/approval',
    { schema: { body: minutesApprovalSchema } },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
      const body = request.body as {
        actor_role: 'chair' | 'secretary';
        actor_name: string;
        at?: string;
        revoke?: boolean;
        expected_revision?: number;
      };
      const actor = body.actor_name.trim();
      const existing = store.minutesDrafts.get(meeting.id) ?? store.emptyDraft(principal, meeting);
      const stamp = body.at ? new Date(body.at) : new Date();
      if (Number.isNaN(stamp.getTime())) {
        throw new ApiFailure('VALIDATION_FAILED', 'زمان تأیید معتبر نیست (ISO 8601 expected)');
      }
      const key = body.actor_role === 'chair' ? 'approved_by_chair' : 'approved_by_secretary';
      const previous = existing[key];

      if (body.revoke) {
        if (!previous) {
          throw new ApiFailure('STATE_TRANSITION_INVALID', 'این بخش امضای ثبت‌شده‌ای ندارد که پس گرفته شود');
        }
        if (previous.toLocaleLowerCase('fa') !== actor.toLocaleLowerCase('fa')) {
          throw new ApiFailure('VALIDATION_FAILED', 'فقط همان شخصی که امضا کرده می‌تواند آن را پس بگیرد', {
            details: { role: body.actor_role },
          });
        }
      } else {
        const roster = minutesFor(meeting, false).roster;
        if (roster.present.length === 0) {
          throw new ApiFailure('VALIDATION_FAILED', 'صورت‌جلسه بدون هیچ حاضر تأییدشدنی است؛ ابتدا بخش ۲ را کامل کنید');
        }
      }

      const next: Partial<MinutesDraftRecord> = { ...existing };
      next[key] = body.revoke ? null : actor;
      const stillSigned = body.actor_role === 'chair' ? null : existing.approved_by_chair;
      const otherStillSigned = body.actor_role === 'chair' ? existing.approved_by_secretary : null;
      next.approved_at = body.revoke
        ? stillSigned ?? otherStillSigned
          ? existing.approved_at
          : null
        : stamp.toISOString();
      if (!body.revoke) {
        if (body.actor_role === 'chair' && !existing.chair) next.chair = actor;
        if (body.actor_role === 'secretary' && !existing.secretary) next.secretary = actor;
      }

      const { draft, conflict } = store.saveMinutesDraft(principal, meeting, next, body.expected_revision);
      if (conflict) {
        throw new ApiFailure('REVISION_CONFLICT', 'نسخهٔ ویرایش‌شدهٔ صورت‌جلسه قدیمی است', {
          details: { current_revision: draft.revision },
        });
      }
      bus.publish(
        'meeting.updated',
        {
          meeting_id: meeting.id,
          minutes_revision: draft.revision,
          minutes_approval: { role: body.actor_role, revoked: body.revoke === true, at: next.approved_at },
        },
        meeting.id,
      );
      // A signature is exactly the kind of claim an audit trail exists for. The name is stored as
      // claimed (there is no credential behind it — docs/BLOCKERS.md §24), together with the server
      // stamp, so a later dispute can show who said what, when, and against which revision.
      store.auditEvent(
        principal,
        meeting.id,
        body.revoke ? 'minutes.approval.revoked' : 'minutes.approval.recorded',
        {
          role: body.actor_role,
          actor_name: actor,
          at: next.approved_at ?? '',
          revision: draft.revision,
          actor: principal.actor,
        },
      );
      reply.code(200);
      return { draft, document: minutesFor(meeting, false) };
    },
  );

  app.post('/meetings/:id/exports', { schema: { body: exportCreateSchema } }, async (request, reply) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as { format: string; redact?: boolean };
    const format = normalizeFormat(body.format);
    const rendered = render(meeting, format, body.redact === true);
    const record = store.addExport(principal, { meeting_id: meeting.id, format, ...rendered });
    bus.publish('export.ready', { meeting_id: meeting.id, export_id: record.id, format }, meeting.id);
    reply.code(201);
    return {
      export: {
        id: record.id,
        format: record.format,
        filename: record.filename,
        content_type: record.content_type,
        bytes: record.bytes,
        checksum_sha256: record.checksum_sha256,
        encoding: record.encoding,
        redacted: body.redact === true,
        created_at: record.created_at,
        download_url: `/v1/exports/${record.id}`,
      },
      // Binary payloads are large and base64-only in storage; clients download them.
      content:
        body.redact === true || record.encoding === 'base64' ? undefined : record.content,
    };
  });

  app.get('/meetings/:id/exports', async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    return {
      items: [...store.exports.values()]
        .filter((e) => e.meeting_id === meeting.id)
        .map(({ content, ...rest }) => rest),
    };
  });

  app.get('/exports/:id', async (request, reply) => {
    const principal = requirePrincipal(request);
    const record = store.exports.get((request.params as { id: string }).id);
    if (!record || record.workspace_id !== principal.workspace_id || !store.getMeeting(principal, record.meeting_id)) {
      throw new ApiFailure('NOT_FOUND', 'Export not found in this workspace');
    }
    reply
      .header('content-type', record.content_type)
      .header('content-disposition', `attachment; filename="${record.filename}"`)
      .header('x-checksum-sha256', record.checksum_sha256)
      .header('x-content-type-options', 'nosniff');
    const body = record.encoding === 'base64' ? Buffer.from(record.content, 'base64') : record.content;
    if (record.encoding === 'base64') reply.header('content-length', body.length);
    return reply.send(body);
  });

  // --- ask ----------------------------------------------------------------

  app.post('/meetings/:id/ask', { schema: { body: askSchema } }, async (request) => {
    const principal = requirePrincipal(request);
    const meeting = ctx.mustGetMeeting(principal, (request.params as { id: string }).id);
    const body = request.body as { question: string; scope?: 'meeting' | 'workspace' };
    const head = store.headRevision(meeting.id);
    const segments = head ? store.segmentsOfRevision(head.id) : [];
    if (segments.length === 0) {
      return {
        answer: 'برای این جلسه هنوز رونویسی ثبت نشده است؛ پرسش بدون شاهد پاسخ داده نمی‌شود.',
        citations: [],
        has_evidence: false,
        is_mock: ctx.deps.llm.isMock,
        meeting_id: meeting.id,
      };
    }
    const result = await ctx.deps.llm.answerQuestion(body.question, segments);
    store.auditEvent(principal, meeting.id, 'ask.answered', {
      has_evidence: result.has_evidence,
      citations: result.citations.length,
    });
    return {
      ...result,
      is_mock: ctx.deps.llm.isMock,
      meeting_id: meeting.id,
      revision_id: head!.id,
      warning: result.has_evidence
        ? undefined
        : 'No verbatim evidence found — the answer was refused instead of invented.',
    };
  });
}
