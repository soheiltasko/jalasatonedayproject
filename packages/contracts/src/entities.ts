export type UUID = string;
export type ISODateTime = string;

export type ProcessingMode = 'local' | 'cloud' | 'hybrid';

export type MeetingStatus =
  | 'draft'
  | 'recording'
  | 'paused'
  | 'finalizing'
  | 'recorded'
  | 'transcribing'
  | 'reviewing'
  | 'generating'
  | 'ready'
  | 'approved';

export type ConsentState = 'pending' | 'granted' | 'withdrawn';

export type AudioSource = 'mic' | 'system' | 'tab' | 'import' | 'manual';

export type ChunkStatus = 'pending' | 'recorded' | 'verified' | 'gap' | 'failed';

export type CoverageStatus =
  | 'speech'
  | 'silence_verified'
  | 'uncertain'
  | 'capture_gap'
  | 'pending'
  | 'failed'
  | 'non_speech';

export type TranscriptKind = 'raw' | 'normalized' | 'human_edited';

export type ArtifactType =
  | 'executive_summary'
  | 'minutes'
  | 'decisions'
  | 'action_items'
  | 'open_questions'
  | 'risks'
  | 'next_agenda';

export type ArtifactStatus = 'draft' | 'needs_review' | 'stale' | 'approved';

export type ActionItemStatus = 'proposed' | 'confirmed' | 'in_progress' | 'done' | 'cancelled';

export type JobStage =
  | 'ingest'
  | 'vad'
  | 'stt'
  | 'stitch'
  | 'qa'
  | 'diarization'
  | 'minutes'
  | 'export';

export type JobState =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'partial'
  | 'cancelled';

export interface Workspace {
  id: UUID;
  name: string;
  locale: string;
  policy: {
    defaultMode: ProcessingMode;
    allowCloudFallback: boolean;
    retentionDays: number | null;
  };
  created_at: ISODateTime;
}

export interface Meeting {
  id: UUID;
  workspace_id: UUID;
  title: string;
  started_at: ISODateTime;
  timezone: string;
  status: MeetingStatus;
  mode: ProcessingMode;
  revision: number;
  consent_state: ConsentState;
  language?: string;
  duration_ms?: number;
  folder?: string;
  tags?: string[];
  starred?: boolean;
  archived?: boolean;
  notes?: string;
}

export interface Participant {
  id: UUID;
  meeting_id: UUID;
  display_name: string;
  role: string | null;
  confirmed: boolean;
}

export interface AudioTrack {
  id: UUID;
  meeting_id: UUID;
  source: AudioSource;
  codec: string;
  sample_rate: number;
  channels: number;
  uri: string;
  duration_ms: number;
}

export interface AudioChunk {
  id: UUID;
  track_id: UUID;
  seq: number;
  start_sample: number;
  end_sample: number;
  hash: string;
  uri: string;
  status: ChunkStatus;
}

export interface CoverageSpan {
  id: UUID;
  track_id: UUID;
  start_ms: number;
  end_ms: number;
  status: CoverageStatus;
  reason: string | null;
}

export interface Speaker {
  id: UUID;
  meeting_id: UUID;
  label: string;
  participant_id: UUID | null;
}

export interface TranscriptRevision {
  id: UUID;
  meeting_id: UUID;
  parent_id: UUID | null;
  model_id: string;
  kind: TranscriptKind;
  created_at: ISODateTime;
}

export interface Segment {
  id: UUID;
  revision_id: UUID;
  track_id: UUID;
  speaker_id: UUID | null;
  start_ms: number;
  end_ms: number;
  text: string;
  language: string;
  confidence: number | null;
  flags: string[];
}

export interface Word {
  id: UUID;
  segment_id: UUID;
  start_ms: number;
  end_ms: number;
  text: string;
  confidence: number | null;
}

export interface Evidence {
  id?: UUID;
  artifact_id?: UUID;
  segment_id: UUID;
  start_ms: number;
  end_ms: number;
  quote: string;
}

export interface Artifact {
  id: UUID;
  meeting_id: UUID;
  revision_id: UUID;
  type: ArtifactType;
  schema_version: string;
  content: unknown;
  status: ArtifactStatus;
  approved_by?: string | null;
  approved_at?: ISODateTime | null;
}

export interface ActionItem {
  id: UUID;
  meeting_id: UUID;
  artifact_id: UUID | null;
  description: string;
  owner_id: UUID | null;
  owner?: string | null;
  due_at: ISODateTime | null;
  due_date_raw: string | null;
  status: ActionItemStatus;
  evidence: Evidence[];
  verification: 'verified' | 'needs_review';
  inferred: boolean;
}

export interface Job {
  id: UUID;
  meeting_id: UUID;
  stage: JobStage;
  state: JobState;
  attempt: number;
  progress: number;
  error_code: string | null;
  idempotency_key: string;
}

export interface ModelManifest {
  id: string;
  version: string;
  hash: string;
  license: string;
  backend: 'whisper.cpp' | 'onnx' | 'llama.cpp' | 'ollama' | 'cloud' | 'mock';
  size_bytes: number;
  languages: string[];
  min_ram_mb: number;
  capabilities: {
    timestamps: boolean;
    diarization: boolean;
    streaming: boolean;
  };
}

export interface AuditEvent {
  id: UUID;
  actor: string;
  entity_id: UUID;
  action: string;
  timestamp: ISODateTime;
  metadata_redacted: Record<string, string | number | boolean | null>;
}

export interface ConsentRecord {
  id: UUID;
  meeting_id: UUID;
  method: 'in_app_confirmation' | 'verbal_recorded' | 'written';
  recorded_at: ISODateTime;
  scope: string[];
  withdrawn_at: ISODateTime | null;
}

export interface Attachment {
  id: UUID;
  meeting_id: UUID;
  uri: string;
  hash: string;
  mime: string;
  size: number;
}
