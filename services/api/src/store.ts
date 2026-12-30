import { createHash, randomUUID } from 'node:crypto';
import type {
  ActionItem,
  Artifact,
  ArtifactType,
  AudioChunk,
  AudioSource,
  AudioTrack,
  ChunkStatus,
  ConsentRecord,
  ConsentState,
  CoverageSpan,
  CoverageStatus,
  Job,
  JobStage,
  Meeting,
  MeetingStatus,
  ModelManifest,
  Participant,
  ProcessingMode,
  Segment,
  Speaker,
  TranscriptKind,
  TranscriptRevision,
  UUID,
  Workspace,
} from '@meeting-intel/contracts';

export interface Principal {
  workspace_id: UUID;
  actor: string;
  token: string;
}

export interface TrackRecord extends AudioTrack {
  status: 'open' | 'completed';
  codec_hint: string | null;
  created_at: string;
}

export interface ChunkRecord extends AudioChunk {
  byte_length: number;
  /** Optional energy metric supplied by the recorder (drives VAD in the API). */
  rms: number | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface SegmentRecord extends Segment {
  /** Per-segment optimistic-concurrency counter used for If-Match. */
  etag: number;
  updated_at: string | null;
  edited_by: string | null;
}

export interface JobRecord extends Job {
  created_at: string;
  updated_at: string;
  cancel_requested: boolean;
  error_message: string | null;
  requested_by: string;
  params: {
    profile: string;
    revision: UUID | null;
    range: { start_ms: number; end_ms: number } | null;
    track_id: UUID | null;
  };
  result: unknown;
}

/**
 * Human minute fields kept server-side so the same draft survives across devices
 * (web, desktop companion, Android). Everything else in the minute is derived.
 */
/** Names are trimmed, de-duplicated case-insensitively and empty entries dropped. */
function cleanNames(value: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value ?? []) {
    const name = (entry ?? '').trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase('fa');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export interface MinutesDraftRecord {
  meeting_id: UUID;
  workspace_id: UUID;
  chair: string | null;
  secretary: string | null;
  location: string | null;
  classification: 'عمومی' | 'داخلی' | 'محرمانه';
  summary: string | null;
  agenda: string[];
  decisions: string[];
  risks: string[];
  /** Section ۲: names the secretary confirmed present / absent, overriding attendance guesses. */
  present: string[];
  absent: string[];
  /**
   * Section ۱۱ (تأیید و امضا). A name here is a claim that this person approved the document;
   * it is only ever written by an explicit approval call and cleared by an explicit revoke.
   */
  approved_by_chair: string | null;
  approved_by_secretary: string | null;
  approved_at: string | null;
  next_topic: string | null;
  next_at: string | null;
  revision: number;
  updated_at: string;
  updated_by: string;
}

export interface ExportRecord {
  id: UUID;
  meeting_id: UUID;
  workspace_id: UUID;
  format: string;
  filename: string;
  content_type: string;
  /** 'utf8' for text payloads, 'base64' for OOXML/ZIP containers. */
  encoding: 'utf8' | 'base64';
  content: string;
  bytes: number;
  checksum_sha256: string;
  created_at: string;
  created_by: string;
}

export interface ArtifactRecord extends Artifact {
  created_at: string;
  updated_at: string;
  validation_issues: Array<{ code: string; message: string; field?: string }>;
}

export interface ActionItemRecord extends ActionItem {
  workspace_id: UUID;
  created_at: string;
  updated_at: string;
}

export interface PauseInterval {
  id: UUID;
  track_id: UUID;
  start_ms: number;
  end_ms: number | null;
  reason: string;
}

export interface AuditRecord {
  id: UUID;
  workspace_id: UUID;
  actor: string;
  entity_id: UUID;
  action: string;
  timestamp: string;
  metadata_redacted: Record<string, string | number | boolean | null>;
}

export interface StoredProvider {
  id: UUID;
  workspace_id: UUID;
  label: string;
  base_url: string;
  masked_key: string;
  /** Secret material stays in the vault map; never returned by any route. */
  secret_ref: string;
  created_at: string;
  last_check: { ok: boolean; reason: string; checked_at: string } | null;
}

export interface MeetingTombstone {
  meeting_id: UUID;
  workspace_id: UUID;
  deleted_at: string;
  purged_at: string | null;
  cascade: string[];
}

function nowIso(): string {
  return new Date().toISOString();
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * In-memory implementation of the domain store used by the local companion API.
 *
 * The repository boundary is intentionally narrow (one class, plain maps) so a
 * SQLite-backed implementation can replace it without touching route handlers
 * (docs/ARCHITECTURE.md, Section 8 storage note).
 */
export class MemoryStore {
  readonly workspaces = new Map<UUID, Workspace>();
  readonly tokens = new Map<string, Principal>();
  readonly meetings = new Map<UUID, Meeting>();
  readonly participants = new Map<UUID, Participant>();
  readonly tracks = new Map<UUID, TrackRecord>();
  readonly chunks = new Map<string, ChunkRecord>();
  readonly coverage = new Map<UUID, CoverageSpan[]>();
  readonly pauseIntervals = new Map<UUID, PauseInterval[]>();
  readonly speakers = new Map<UUID, Speaker>();
  readonly revisions = new Map<UUID, TranscriptRevision>();
  readonly segments = new Map<UUID, SegmentRecord>();
  readonly artifacts = new Map<UUID, ArtifactRecord>();
  readonly actionItems = new Map<UUID, ActionItemRecord>();
  readonly jobs = new Map<UUID, JobRecord>();
  readonly exports = new Map<UUID, ExportRecord>();
  readonly minutesDrafts = new Map<UUID, MinutesDraftRecord>();
  readonly consent = new Map<UUID, ConsentRecord[]>();
  readonly tombstones = new Map<UUID, MeetingTombstone>();
  readonly audit: AuditRecord[] = [];
  readonly providers = new Map<UUID, StoredProvider>();
  private readonly vault = new Map<string, string>();
  private readonly idempotency = new Map<string, unknown>();

  createWorkspace(
    name: string,
    opts: { locale?: string; defaultMode?: ProcessingMode; token?: string } = {}
  ): { workspace: Workspace; principal: Principal } {
    const id = randomUUID();
    const workspace: Workspace = {
      id,
      name,
      locale: opts.locale ?? 'fa-IR',
      policy: {
        defaultMode: opts.defaultMode ?? 'local',
        allowCloudFallback: false,
        retentionDays: null,
      },
      created_at: nowIso(),
    };
    const token = opts.token ?? `tok_${randomUUID().replace(/-/g, '')}`;
    this.workspaces.set(id, workspace);
    this.tokens.set(token, { workspace_id: id, actor: `workspace:${id}`, token });
    return { workspace, principal: this.tokens.get(token)! };
  }

  resolveToken(token: string | undefined): Principal | null {
    if (!token) return null;
    return this.tokens.get(token) ?? null;
  }

  auditEvent(
    principal: Principal,
    entity_id: UUID,
    action: string,
    metadata: Record<string, string | number | boolean | null> = {}
  ): AuditRecord {
    const record: AuditRecord = {
      id: randomUUID(),
      workspace_id: principal.workspace_id,
      actor: principal.actor,
      entity_id,
      action,
      timestamp: nowIso(),
      metadata_redacted: metadata,
    };
    this.audit.push(record);
    return record;
  }

  // --- meetings -----------------------------------------------------------

  createMeeting(
    principal: Principal,
    input: {
      title: string;
      started_at?: string;
      timezone?: string;
      mode?: ProcessingMode;
      language?: string;
      folder?: string;
      tags?: string[];
      notes?: string;
      status?: MeetingStatus;
    }
  ): Meeting {
    const meeting: Meeting = {
      id: randomUUID(),
      workspace_id: principal.workspace_id,
      title: input.title,
      started_at: input.started_at ?? nowIso(),
      timezone: input.timezone ?? 'Asia/Tehran',
      status: input.status ?? 'draft',
      mode:
        input.mode ??
        this.workspaces.get(principal.workspace_id)?.policy.defaultMode ??
        'local',
      revision: 1,
      consent_state: 'pending',
      language: input.language ?? 'fa',
      folder: input.folder,
      tags: input.tags ?? [],
      starred: false,
      archived: false,
      notes: input.notes,
    };
    this.meetings.set(meeting.id, meeting);
    this.auditEvent(principal, meeting.id, 'meeting.created', { status: meeting.status });
    return meeting;
  }

  getMeeting(principal: Principal, id: UUID): Meeting | null {
    const meeting = this.meetings.get(id);
    if (!meeting || meeting.workspace_id !== principal.workspace_id) return null;
    if (this.tombstones.has(id)) return null;
    return meeting;
  }

  listMeetings(
    principal: Principal,
    filter: { q?: string; status?: MeetingStatus; starred?: boolean; limit: number; cursor?: string }
  ): { items: Meeting[]; next_cursor: string | null } {
    const all = [...this.meetings.values()]
      .filter((m) => m.workspace_id === principal.workspace_id && !this.tombstones.has(m.id))
      .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));

    let filtered = all;
    const needle = filter.q?.trim().toLowerCase();
    if (needle) {
      filtered = filtered.filter(
        (m) =>
          m.title.toLowerCase().includes(needle) ||
          (m.notes ?? '').toLowerCase().includes(needle) ||
          (m.tags ?? []).some((t) => t.toLowerCase().includes(needle))
      );
    }
    if (filter.status) filtered = filtered.filter((m) => m.status === filter.status);
    if (filter.starred !== undefined) filtered = filtered.filter((m) => Boolean(m.starred) === filter.starred);

    const startIdx = filter.cursor ? filtered.findIndex((m) => m.id === filter.cursor) + 1 : 0;
    const page = filtered.slice(Math.max(0, startIdx), Math.max(0, startIdx) + filter.limit);
    const hasMore = Math.max(0, startIdx) + page.length < filtered.length;
    return {
      items: page,
      next_cursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
    };
  }

  bumpMeeting(principal: Principal, meeting: Meeting): Meeting {
    const next = { ...meeting, revision: meeting.revision + 1 };
    this.meetings.set(meeting.id, next);
    this.auditEvent(principal, meeting.id, 'meeting.updated', { revision: next.revision });
    return next;
  }

  deleteMeeting(principal: Principal, meeting: Meeting, purge: boolean): MeetingTombstone {
    const cascade: string[] = [];
    for (const track of this.tracks.values()) {
      if (track.meeting_id === meeting.id) {
        cascade.push(`track:${track.id}`);
        for (const key of [...this.chunks.keys()]) {
          if (key.startsWith(`${track.id}:`)) {
            this.chunks.delete(key);
            cascade.push('chunks');
          }
        }
        this.coverage.delete(track.id);
        this.pauseIntervals.delete(track.id);
        this.tracks.delete(track.id);
      }
    }
    for (const seg of [...this.segments.values()]) {
      const rev = this.revisions.get(seg.revision_id);
      if (rev?.meeting_id === meeting.id) {
        this.segments.delete(seg.id);
        cascade.push(`segment:${seg.id}`);
      }
    }
    for (const rev of [...this.revisions.values()]) {
      if (rev.meeting_id === meeting.id) this.revisions.delete(rev.id);
    }
    for (const draftId of [...this.minutesDrafts.keys()]) {
      if (this.minutesDrafts.get(draftId)?.meeting_id === meeting.id) this.minutesDrafts.delete(draftId);
    }
    for (const art of [...this.artifacts.values()]) {
      if (art.meeting_id === meeting.id) this.artifacts.delete(art.id);
    }
    for (const item of [...this.actionItems.values()]) {
      if (item.meeting_id === meeting.id) this.actionItems.delete(item.id);
    }
    for (const job of [...this.jobs.values()]) {
      if (job.meeting_id === meeting.id) this.jobs.delete(job.id);
    }
    for (const exp of [...this.exports.values()]) {
      if (exp.meeting_id === meeting.id) this.exports.delete(exp.id);
    }
    for (const sp of [...this.speakers.values()]) {
      if (sp.meeting_id === meeting.id) this.speakers.delete(sp.id);
    }
    for (const p of [...this.participants.values()]) {
      if (p.meeting_id === meeting.id) this.participants.delete(p.id);
    }
    this.consent.delete(meeting.id);
    this.meetings.delete(meeting.id);

    const tombstone: MeetingTombstone = {
      meeting_id: meeting.id,
      workspace_id: principal.workspace_id,
      deleted_at: nowIso(),
      purged_at: purge ? nowIso() : null,
      cascade: [...new Set(cascade)],
    };
    this.tombstones.set(meeting.id, tombstone);
    this.auditEvent(principal, meeting.id, purge ? 'meeting.purged' : 'meeting.deleted', {
      cascade_count: tombstone.cascade.length,
    });
    return tombstone;
  }

  // --- consent ------------------------------------------------------------

  recordConsent(
    principal: Principal,
    meeting: Meeting,
    input: { method: ConsentRecord['method']; scope: string[]; withdraw?: boolean }
  ): ConsentRecord {
    const record: ConsentRecord = {
      id: randomUUID(),
      meeting_id: meeting.id,
      method: input.method,
      recorded_at: nowIso(),
      scope: input.scope,
      withdrawn_at: input.withdraw ? nowIso() : null,
    };
    const list = this.consent.get(meeting.id) ?? [];
    list.push(record);
    this.consent.set(meeting.id, list);
    const next = {
      ...meeting,
      consent_state: (input.withdraw ? 'withdrawn' : 'granted') as ConsentState,
      revision: meeting.revision + 1,
    };
    this.meetings.set(meeting.id, next);
    this.auditEvent(principal, meeting.id, input.withdraw ? 'consent.withdrawn' : 'consent.granted', {
      method: record.method,
    });
    return record;
  }

  consentState(meetingId: UUID): ConsentState {
    return this.consent.get(meetingId)?.at(-1)?.withdrawn_at ? 'withdrawn' :
      this.consent.get(meetingId)?.length ? 'granted' : 'pending';
  }

  // --- tracks / chunks / coverage ----------------------------------------

  createTrack(
    principal: Principal,
    meeting: Meeting,
    input: {
      source: AudioSource;
      codec?: string;
      sample_rate?: number;
      channels?: number;
      duration_ms?: number;
      uri?: string;
    }
  ): TrackRecord {
    const track: TrackRecord = {
      id: randomUUID(),
      meeting_id: meeting.id,
      source: input.source,
      codec: input.codec ?? 'pcm_s16le',
      sample_rate: input.sample_rate ?? 16000,
      channels: input.channels ?? 1,
      uri: input.uri ?? `mem://tracks/pending`,
      duration_ms: input.duration_ms ?? 0,
      status: 'open',
      codec_hint: null,
      created_at: nowIso(),
    };
    track.uri = `mem://tracks/${track.id}`;
    this.tracks.set(track.id, track);
    this.coverage.set(track.id, []);
    this.pauseIntervals.set(track.id, []);
    this.auditEvent(principal, meeting.id, 'track.created', { source: track.source });
    return track;
  }

  chunkKey(trackId: UUID, seq: number): string {
    return `${trackId}:${seq}`;
  }

  putChunk(
    principal: Principal,
    track: TrackRecord,
    seq: number,
    input: {
      start_sample: number;
      end_sample: number;
      hash: string;
      byte_length: number;
      status?: ChunkStatus;
      rms?: number | null;
      idempotency_key: string | null;
    }
  ): ChunkRecord {
    const key = this.chunkKey(track.id, seq);
    const existing = this.chunks.get(key);
    const record: ChunkRecord = {
      id: existing?.id ?? randomUUID(),
      track_id: track.id,
      seq,
      start_sample: input.start_sample,
      end_sample: input.end_sample,
      hash: input.hash,
      uri: `mem://chunks/${track.id}/${seq}`,
      status: input.status ?? 'recorded',
      byte_length: input.byte_length,
      rms: input.rms ?? null,
      idempotency_key: input.idempotency_key,
      created_at: existing?.created_at ?? nowIso(),
    };
    this.chunks.set(key, record);
    this.auditEvent(principal, track.meeting_id, 'track.chunk.queued', {
      seq,
      status: record.status,
      bytes: record.byte_length,
    });
    return record;
  }

  listChunks(trackId: UUID): ChunkRecord[] {
    return [...this.chunks.values()]
      .filter((c) => c.track_id === trackId)
      .sort((a, b) => a.seq - b.seq);
  }

  addCoverageSpan(trackId: UUID, span: Omit<CoverageSpan, 'id'>): CoverageSpan {
    const record: CoverageSpan = { id: randomUUID(), ...span };
    const list = this.coverage.get(trackId) ?? [];
    list.push(record);
    this.coverage.set(trackId, list);
    return record;
  }

  setCoverageStatus(trackId: UUID, spanId: UUID, status: CoverageStatus, reason: string | null): void {
    const list = this.coverage.get(trackId) ?? [];
    const span = list.find((s) => s.id === spanId);
    if (span) {
      span.status = status;
      span.reason = reason;
    }
  }

  startPause(principal: Principal, track: TrackRecord, startMs: number, reason: string): PauseInterval {
    const interval: PauseInterval = {
      id: randomUUID(),
      track_id: track.id,
      start_ms: startMs,
      end_ms: null,
      reason,
    };
    const list = this.pauseIntervals.get(track.id) ?? [];
    list.push(interval);
    this.pauseIntervals.set(track.id, list);
    this.auditEvent(principal, track.meeting_id, 'recording.paused', { start_ms: startMs });
    return interval;
  }

  endPause(trackId: UUID, endMs: number): PauseInterval | null {
    const list = this.pauseIntervals.get(trackId) ?? [];
    const open = [...list].reverse().find((p) => p.end_ms === null);
    if (open) open.end_ms = endMs;
    return open ?? null;
  }

  // --- speakers / participants -------------------------------------------

  ensureSpeaker(meetingId: UUID, index: number): Speaker {
    const existing = [...this.speakers.values()].filter((s) => s.meeting_id === meetingId);
    const label = `گوینده ${index + 1}`;
    const found = existing.find((s) => s.label === label);
    if (found) return found;
    const speaker: Speaker = {
      id: randomUUID(),
      meeting_id: meetingId,
      label,
      participant_id: null,
    };
    this.speakers.set(speaker.id, speaker);
    return speaker;
  }

  addParticipant(meetingId: UUID, display_name: string, role: string | null): Participant {
    const p: Participant = {
      id: randomUUID(),
      meeting_id: meetingId,
      display_name,
      role,
      confirmed: false,
    };
    this.participants.set(p.id, p);
    return p;
  }

  // --- transcripts --------------------------------------------------------

  createRevision(
    meetingId: UUID,
    opts: { kind: TranscriptKind; model_id: string; parent_id?: UUID | null; label?: string }
  ): TranscriptRevision {
    const rev: TranscriptRevision & { label?: string } = {
      id: randomUUID(),
      meeting_id: meetingId,
      parent_id: opts.parent_id ?? null,
      model_id: opts.model_id,
      kind: opts.kind,
      created_at: nowIso(),
    };
    if (opts.label) (rev as unknown as Record<string, unknown>).label = opts.label;
    this.revisions.set(rev.id, rev);
    return rev;
  }

  /** Newest revision wins; Map insertion order keeps this deterministic even
   *  when two revisions land in the same millisecond. */
  headRevision(meetingId: UUID): TranscriptRevision | null {
    let head: TranscriptRevision | null = null;
    for (const revision of this.revisions.values()) {
      if (revision.meeting_id === meetingId) head = revision;
    }
    return head;
  }

  addSegment(revision: TranscriptRevision, input: Omit<Segment, 'id' | 'revision_id'>): SegmentRecord {
    const seg: SegmentRecord = {
      id: randomUUID(),
      revision_id: revision.id,
      ...input,
      etag: 1,
      updated_at: null,
      edited_by: null,
    };
    this.segments.set(seg.id, seg);
    return seg;
  }

  segmentsOfRevision(revisionId: UUID): SegmentRecord[] {
    return [...this.segments.values()]
      .filter((s) => s.revision_id === revisionId)
      .sort((a, b) => a.start_ms - b.start_ms);
  }

  segmentsOfMeeting(meetingId: UUID): SegmentRecord[] {
    const revIds = new Set(
      [...this.revisions.values()].filter((r) => r.meeting_id === meetingId).map((r) => r.id)
    );
    return [...this.segments.values()]
      .filter((s) => revIds.has(s.revision_id))
      .sort((a, b) => a.start_ms - b.start_ms);
  }

  segmentsByIdMap(meetingId: UUID): Map<string, Segment> {
    return new Map(this.segmentsOfMeeting(meetingId).map((s) => [s.id, s]));
  }

  // --- artifacts / action items ------------------------------------------

  addArtifact(
    principal: Principal,
    input: {
      meeting_id: UUID;
      revision_id: UUID;
      type: ArtifactType;
      content: unknown;
      status?: Artifact['status'];
      schema_version?: string;
      validation_issues?: ArtifactRecord['validation_issues'];
    }
  ): ArtifactRecord {
    const artifact: ArtifactRecord = {
      id: randomUUID(),
      meeting_id: input.meeting_id,
      revision_id: input.revision_id,
      type: input.type,
      schema_version: input.schema_version ?? '1.0.0',
      content: input.content,
      status: input.status ?? 'draft',
      approved_by: null,
      approved_at: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      validation_issues: input.validation_issues ?? [],
    };
    this.artifacts.set(artifact.id, artifact);
    this.auditEvent(principal, input.meeting_id, 'artifact.created', {
      type: artifact.type,
      status: artifact.status,
    });
    return artifact;
  }

  addActionItem(principal: Principal, input: Omit<ActionItemRecord, 'id' | 'workspace_id' | 'created_at' | 'updated_at'>): ActionItemRecord {
    const item: ActionItemRecord = {
      id: randomUUID(),
      workspace_id: principal.workspace_id,
      created_at: nowIso(),
      updated_at: nowIso(),
      ...input,
    };
    this.actionItems.set(item.id, item);
    return item;
  }

  // --- jobs ---------------------------------------------------------------

  createJob(
    principal: Principal,
    input: {
      meeting_id: UUID;
      stage: JobStage;
      profile: string;
      revision: UUID | null;
      range: { start_ms: number; end_ms: number } | null;
      track_id: UUID | null;
      idempotency_key: string;
    }
  ): JobRecord {
    const job: JobRecord = {
      id: randomUUID(),
      meeting_id: input.meeting_id,
      stage: input.stage,
      state: 'queued',
      attempt: 1,
      progress: 0,
      error_code: null,
      idempotency_key: input.idempotency_key,
      created_at: nowIso(),
      updated_at: nowIso(),
      cancel_requested: false,
      error_message: null,
      requested_by: principal.actor,
      params: {
        profile: input.profile,
        revision: input.revision,
        range: input.range,
        track_id: input.track_id,
      },
      result: null,
    };
    this.jobs.set(job.id, job);
    this.auditEvent(principal, input.meeting_id, 'job.created', {
      stage: job.stage,
      idempotency_key: job.idempotency_key,
    });
    return job;
  }

  findJobByIdempotency(key: string): JobRecord | null {
    for (const job of this.jobs.values()) if (job.idempotency_key === key) return job;
    return null;
  }

  activeJob(meetingId: UUID, stage: JobStage): JobRecord | null {
    for (const job of this.jobs.values()) {
      if (job.meeting_id === meetingId && job.stage === stage && (job.state === 'queued' || job.state === 'running')) {
        return job;
      }
    }
    return null;
  }

  // --- exports ------------------------------------------------------------

  /**
   * Last-write-wins with a visible revision. The API is a local-first companion, not a
   * collaborative editor, so a stale write is reported back instead of silently merged.
   */
  saveMinutesDraft(
    principal: Principal,
    meeting: Meeting,
    draft: Partial<MinutesDraftRecord>,
    ifRevision?: number
  ): { draft: MinutesDraftRecord; conflict: boolean } {
    const existing = this.minutesDrafts.get(meeting.id);
    if (ifRevision !== undefined && ifRevision !== (existing?.revision ?? 0)) {
      return { draft: existing ?? this.emptyDraft(principal, meeting), conflict: true };
    }
    const next: MinutesDraftRecord = {
      meeting_id: meeting.id,
      workspace_id: principal.workspace_id,
      chair: draft.chair ?? null,
      secretary: draft.secretary ?? null,
      location: draft.location ?? null,
      classification: draft.classification ?? existing?.classification ?? 'داخلی',
      summary: draft.summary ?? null,
      agenda: draft.agenda ?? [],
      decisions: draft.decisions ?? [],
      risks: draft.risks ?? [],
      present: cleanNames(draft.present),
      absent: cleanNames(draft.absent),
      approved_by_chair: (draft.approved_by_chair ?? null)?.trim() || null,
      approved_by_secretary: (draft.approved_by_secretary ?? null)?.trim() || null,
      approved_at: draft.approved_at ?? null,
      next_topic: draft.next_topic ?? null,
      next_at: draft.next_at ?? null,
      revision: (existing?.revision ?? 0) + 1,
      updated_at: nowIso(),
      updated_by: principal.actor,
    };
    this.minutesDrafts.set(meeting.id, next);
    this.auditEvent(principal, meeting.id, 'minutes.updated', {
      revision: next.revision,
      decisions: next.decisions.length,
      actions_untouched: true,
    });
    return { draft: next, conflict: false };
  }

  emptyDraft(principal: Principal, meeting: Meeting): MinutesDraftRecord {
    return {
      meeting_id: meeting.id,
      workspace_id: principal.workspace_id,
      chair: null,
      secretary: null,
      location: null,
      classification: 'داخلی',
      summary: null,
      agenda: [],
      decisions: [],
      risks: [],
      present: [],
      absent: [],
      approved_by_chair: null,
      approved_by_secretary: null,
      approved_at: null,
      next_topic: null,
      next_at: null,
      revision: 0,
      updated_at: meeting.started_at,
      updated_by: 'system',
    };
  }

  addExport(
    principal: Principal,
    input: {
      meeting_id: UUID;
      format: string;
      filename: string;
      content_type: string;
      /** Text exports are stored verbatim; binary ones (docx/zip) as base64. */
      content: string | Uint8Array;
    }
  ): ExportRecord {
    const binary = typeof input.content !== 'string';
    const stored =
      typeof input.content === 'string' ? input.content : Buffer.from(input.content).toString('base64');
    const record: ExportRecord = {
      id: randomUUID(),
      meeting_id: input.meeting_id,
      workspace_id: principal.workspace_id,
      format: input.format,
      filename: input.filename,
      content_type: input.content_type,
      encoding: binary ? 'base64' : 'utf8',
      content: stored,
      bytes: binary ? (input.content as Uint8Array).length : Buffer.byteLength(input.content, 'utf8'),
      checksum_sha256: sha256Hex(input.content),
      created_at: nowIso(),
      created_by: principal.actor,
    };
    this.exports.set(record.id, record);
    this.auditEvent(principal, input.meeting_id, 'export.created', {
      format: input.format,
      bytes: record.bytes,
    });
    return record;
  }

  // --- provider vault -----------------------------------------------------

  storeProvider(
    principal: Principal,
    input: { label: string; base_url: string; api_key?: string; secret_ref?: string }
  ): StoredProvider {
    const secretRef = input.secret_ref ?? `vault://${input.label.toLowerCase().replace(/\s+/g, '-')}`;
    if (input.api_key) this.vault.set(secretRef, input.api_key);
    const provider: StoredProvider = {
      id: randomUUID(),
      workspace_id: principal.workspace_id,
      label: input.label,
      base_url: input.base_url,
      masked_key: input.api_key ? `${input.api_key.slice(0, 3)}****${input.api_key.slice(-2)}` : 'none',
      secret_ref: secretRef,
      created_at: nowIso(),
      last_check: null,
    };
    this.providers.set(provider.id, provider);
    this.auditEvent(principal, provider.id, 'provider.registered', {
      base_url: provider.base_url,
      key_present: Boolean(input.api_key),
    });
    return provider;
  }

  hasSecret(secretRef: string): boolean {
    return this.vault.has(secretRef);
  }

  // --- idempotency (request level) ---------------------------------------

  replayIdempotent<T>(key: string): T | undefined {
    return this.idempotency.get(key) as T | undefined;
  }

  rememberIdempotent(key: string, value: unknown): void {
    this.idempotency.set(key, value);
  }

  totalMeetingDurationMs(meetingId: UUID): number {
    return [...this.tracks.values()]
      .filter((t) => t.meeting_id === meetingId)
      .reduce((sum, t) => sum + t.duration_ms, 0);
  }

  manifestFor(models: readonly ModelManifest[], id: string): ModelManifest | null {
    return models.find((m) => m.id === id) ?? null;
  }
}
