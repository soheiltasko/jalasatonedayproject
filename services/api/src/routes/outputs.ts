import type { FastifyInstance } from 'fastify';
import {
  assertMeetingTransition,
  validateActionItem,
  type ArtifactType,
  type Meeting,
} from '@meeting-intel/contracts';
import {
  exportActionItemsCsv,
  exportMeetingJson,
  exportSrt,
  exportTranscriptMarkdown,
  exportTranscriptTxt,
  exportVtt,
} from '@meeting-intel/export';
import { ApiFailure } from '../errors.js';
import { requirePrincipal } from '../security.js';
import type { RouteCtx } from '../context.js';
import {
  actionItemSchema,
  artifactApproveSchema,
  artifactGenerateSchema,
  askSchema,
  exportCreateSchema,
} from '../schemas.js';

export const EXPORT_FORMATS = ['txt', 'markdown', 'json', 'srt', 'vtt', 'csv'] as const;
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

  function render(meeting: Meeting, format: ExportFormat, redact: boolean): { filename: string; content_type: string; content: string } {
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
    }
  }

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
        redacted: body.redact === true,
        created_at: record.created_at,
        download_url: `/v1/exports/${record.id}`,
      },
      content: body.redact === true ? undefined : record.content,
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
    return reply.send(record.content);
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
