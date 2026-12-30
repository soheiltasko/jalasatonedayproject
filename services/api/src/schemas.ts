import type {
  MeetingStatus,
  ProcessingMode,
} from '@meeting-intel/contracts';

export const meetingCreateSchema = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    started_at: { type: 'string', format: 'date-time' },
    timezone: { type: 'string', maxLength: 64 },
    mode: { type: 'string', enum: ['local', 'cloud', 'hybrid'] satisfies ProcessingMode[] },
    language: { type: 'string', maxLength: 12 },
    folder: { type: 'string', maxLength: 200 },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    notes: { type: 'string', maxLength: 4000 },
    participants: {
      type: 'array',
      items: {
        type: 'object',
        required: ['display_name'],
        additionalProperties: false,
        properties: {
          display_name: { type: 'string', minLength: 1, maxLength: 100 },
          role: { type: ['string', 'null'], maxLength: 100 },
        },
      },
      maxItems: 50,
    },
    consent: {
      type: 'object',
      required: ['method'],
      additionalProperties: false,
      properties: {
        method: { type: 'string', enum: ['in_app_confirmation', 'verbal_recorded', 'written'] },
        scope: { type: 'array', items: { type: 'string' }, maxItems: 10 },
      },
    },
  },
} as const;

export const meetingPatchSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    status: {
      type: 'string',
      enum: [
        'draft',
        'recording',
        'paused',
        'finalizing',
        'recorded',
        'transcribing',
        'reviewing',
        'generating',
        'ready',
        'approved',
      ] satisfies MeetingStatus[],
    },
    mode: { type: 'string', enum: ['local', 'cloud', 'hybrid'] },
    timezone: { type: 'string', maxLength: 64 },
    language: { type: 'string', maxLength: 12 },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    starred: { type: 'boolean' },
    archived: { type: 'boolean' },
    notes: { type: 'string', maxLength: 4000 },
    duration_ms: { type: 'number', minimum: 0 },
  },
} as const;

export const trackCreateSchema = {
  type: 'object',
  required: ['source'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', enum: ['mic', 'system', 'tab', 'import', 'manual'] },
    codec: { type: 'string', maxLength: 40 },
    sample_rate: { type: 'integer', minimum: 8000, maximum: 96000 },
    channels: { type: 'integer', minimum: 1, maximum: 8 },
    duration_ms: { type: 'number', minimum: 0 },
    mime: { type: 'string', maxLength: 80 },
  },
} as const;

export const chunkPutSchema = {
  type: 'object',
  required: ['start_sample', 'end_sample', 'hash'],
  additionalProperties: false,
  properties: {
    start_sample: { type: 'integer', minimum: 0 },
    end_sample: { type: 'integer', minimum: 0 },
    hash: { type: 'string', pattern: '^[a-f0-9]{8,128}$' },
    byte_length: { type: 'integer', minimum: 0 },
    /** base64 payload; only used to enforce size limits, never persisted as text */
    payload_base64: { type: 'string', maxLength: 8_000_000 },
    rms: { type: 'number', minimum: 0, maximum: 1 },
    status: { type: 'string', enum: ['pending', 'recorded', 'verified', 'gap', 'failed'] },
    reason: { type: ['string', 'null'], maxLength: 200 },
  },
} as const;

export const jobCreateSchema = {
  type: 'object',
  required: ['stage'],
  additionalProperties: false,
  properties: {
    stage: {
      type: 'string',
      enum: ['ingest', 'vad', 'stt', 'stitch', 'qa', 'diarization', 'minutes', 'export'],
    },
    profile: { type: 'string', maxLength: 60 },
    revision: { type: 'string', maxLength: 64 },
    track_id: { type: 'string', maxLength: 64 },
    range: {
      type: 'object',
      required: ['start_ms', 'end_ms'],
      additionalProperties: false,
      properties: {
        start_ms: { type: 'integer', minimum: 0 },
        end_ms: { type: 'integer', minimum: 0 },
      },
    },
    idempotency_key: { type: 'string', maxLength: 128 },
    wait: { type: 'boolean' },
  },
} as const;

export const segmentPatchSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1, maxLength: 5000 },
    speaker_id: { type: ['string', 'null'], maxLength: 64 },
    flags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 },
  },
} as const;

export const speakersMergeSchema = {
  type: 'object',
  required: ['from_speaker_id', 'to_speaker_id'],
  additionalProperties: false,
  properties: {
    from_speaker_id: { type: 'string', minLength: 1 },
    to_speaker_id: { type: 'string', minLength: 1 },
    label: { type: 'string', maxLength: 100 },
  },
} as const;

export const artifactGenerateSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    types: {
      type: 'array',
      items: {
        type: 'string',
        enum: [
          'executive_summary',
          'minutes',
          'decisions',
          'action_items',
          'open_questions',
          'risks',
          'next_agenda',
        ],
      },
      maxItems: 7,
    },
    wait: { type: 'boolean' },
  },
} as const;

export const artifactApproveSchema = {
  type: 'object',
  required: ['approved_by'],
  additionalProperties: false,
  properties: {
    approved_by: { type: 'string', minLength: 1, maxLength: 120 },
    note: { type: 'string', maxLength: 500 },
  },
} as const;

export const actionItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    description: { type: 'string', minLength: 1, maxLength: 500 },
    owner: { type: ['string', 'null'], maxLength: 120 },
    due_at: { type: ['string', 'null'], maxLength: 64 },
    due_date_raw: { type: ['string', 'null'], maxLength: 120 },
    status: {
      type: 'string',
      enum: ['proposed', 'confirmed', 'in_progress', 'done', 'cancelled'],
    },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        required: ['segment_id', 'start_ms', 'end_ms', 'quote'],
        additionalProperties: false,
        properties: {
          segment_id: { type: 'string', minLength: 1 },
          start_ms: { type: 'integer', minimum: 0 },
          end_ms: { type: 'integer', minimum: 0 },
          quote: { type: 'string', minLength: 1, maxLength: 500 },
        },
      },
      maxItems: 10,
    },
  },
} as const;

export const exportCreateSchema = {
  type: 'object',
  required: ['format'],
  additionalProperties: false,
  properties: {
    // Kept as a plain string so the handler can answer EXPORT_FORMAT_INVALID
    // with the supported list instead of a generic schema rejection.
    format: { type: 'string', minLength: 1, maxLength: 20 },
    redact: { type: 'boolean' },
  },
} as const;

export const askSchema = {
  type: 'object',
  required: ['question'],
  additionalProperties: false,
  properties: {
    question: { type: 'string', minLength: 1, maxLength: 1000 },
    scope: { type: 'string', enum: ['meeting', 'workspace'] },
  },
} as const;

export const providerTestSchema = {
  type: 'object',
  required: ['base_url'],
  additionalProperties: false,
  properties: {
    label: { type: 'string', maxLength: 80 },
    base_url: { type: 'string', minLength: 8, maxLength: 500 },
    api_key: { type: 'string', maxLength: 400 },
    model: { type: 'string', maxLength: 120 },
    /** Operator consent to actually open a socket; defaults to false. */
    allow_network: { type: 'boolean' },
    allow_local_endpoints: { type: 'boolean' },
  },
} as const;

export const consentSchema = {
  type: 'object',
  required: ['method'],
  additionalProperties: false,
  properties: {
    method: { type: 'string', enum: ['in_app_confirmation', 'verbal_recorded', 'written'] },
    scope: { type: 'array', items: { type: 'string' }, maxItems: 10 },
    withdraw: { type: 'boolean' },
  },
} as const;

export const transcriptCreateSchema = {
  type: 'object',
  required: ['segments'],
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['raw', 'normalized', 'human_edited'] },
    model_id: { type: 'string', maxLength: 80 },
    segments: {
      type: 'array',
      minItems: 1,
      maxItems: 2000,
      items: {
        type: 'object',
        required: ['start_ms', 'end_ms', 'text'],
        additionalProperties: false,
        properties: {
          start_ms: { type: 'integer', minimum: 0 },
          end_ms: { type: 'integer', minimum: 0 },
          text: { type: 'string', minLength: 1, maxLength: 5000 },
          speaker_label: { type: ['string', 'null'], maxLength: 100 },
          confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 },
          language: { type: 'string', maxLength: 12 },
        },
      },
    },
  },
} as const;

const minutesListField = (max: number) => ({
  type: 'array',
  maxItems: max,
  items: { type: 'string', minLength: 1, maxLength: 500 },
});

export const minutesDraftSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    chair: { type: ['string', 'null'], maxLength: 120 },
    secretary: { type: ['string', 'null'], maxLength: 120 },
    location: { type: ['string', 'null'], maxLength: 200 },
    classification: { type: 'string', enum: ['\u0639\u0645\u0648\u0645\u06cc', '\u062f\u0627\u062e\u0644\u06cc', '\u0645\u062d\u0631\u0645\u0627\u0646\u0647'] },
    summary: { type: ['string', 'null'], maxLength: 4000 },
    present: minutesListField(40),
    absent: minutesListField(40),
    // NOTE: the section ۱۱ signature block is deliberately absent. A draft PUT replaces the human
    // fields only; an approval (or its withdrawal) must come through POST .../minutes/approval so
    // it is validated and audited. Accepting approved_* here would let any form edit forge one.
    agenda: minutesListField(30),
    decisions: minutesListField(50),
    risks: minutesListField(30),
    next_topic: { type: ['string', 'null'], maxLength: 300 },
    next_at: { type: ['string', 'null'], maxLength: 40 },
    expected_revision: { type: 'integer', minimum: 0 },
  },
} as const;

/**
 * Section ۱۱ of the template: an explicit signature act. Names are mandatory non-blank, so an
 * approval can never be recorded against an empty field.
 */
export const minutesApprovalSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['actor_role', 'actor_name'],
  properties: {
    actor_role: { type: 'string', enum: ['chair', 'secretary'] },
    actor_name: { type: 'string', minLength: 2, maxLength: 120 },
    at: { type: 'string', maxLength: 40, description: 'ISO timestamp; defaults to server time' },
    revoke: { type: 'boolean' },
    expected_revision: { type: 'integer', minimum: 0 },
  },
} as const;
