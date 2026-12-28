import type { ActionItem, ModelManifest, Segment } from '@meeting-intel/contracts';

export const DEFAULT_MODEL_MANIFESTS: readonly ModelManifest[] = [
  {
    id: 'whisper-tiny-q5',
    version: '1.0.0',
    hash: 'pending-verification',
    license: 'MIT',
    backend: 'whisper.cpp',
    size_bytes: 31 * 1024 * 1024,
    languages: ['multilingual', 'fa', 'en'],
    min_ram_mb: 512,
    capabilities: { timestamps: true, diarization: false, streaming: true },
  },
  {
    id: 'whisper-base-q5',
    version: '1.0.0',
    hash: 'pending-verification',
    license: 'MIT',
    backend: 'whisper.cpp',
    size_bytes: 57 * 1024 * 1024,
    languages: ['multilingual', 'fa', 'en'],
    min_ram_mb: 768,
    capabilities: { timestamps: true, diarization: false, streaming: true },
  },
  {
    id: 'whisper-small-q5',
    version: '1.0.0',
    hash: 'pending-verification',
    license: 'MIT',
    backend: 'whisper.cpp',
    size_bytes: 181 * 1024 * 1024,
    languages: ['multilingual', 'fa', 'en'],
    min_ram_mb: 1536,
    capabilities: { timestamps: true, diarization: false, streaming: false },
  },
  {
    id: 'whisper-medium-q5',
    version: '1.0.0',
    hash: 'pending-verification',
    license: 'MIT',
    backend: 'whisper.cpp',
    size_bytes: 512 * 1024 * 1024,
    languages: ['multilingual', 'fa', 'en'],
    min_ram_mb: 3072,
    capabilities: { timestamps: true, diarization: false, streaming: false },
  },
];

export interface SttTranscribeRequest {
  meeting_id: string;
  track_id: string;
  revision_id: string;
  language: 'auto' | 'fa' | 'en';
  duration_ms: number;
  glossary?: string[];
}

export interface SttAdapter {
  readonly id: string;
  readonly isMock: boolean;
  transcribe(req: SttTranscribeRequest): Promise<Segment[]>;
}

export interface LlmMinutesRequest {
  meeting_id: string;
  segments: readonly Segment[];
}

export interface LlmMinutesResponse {
  summary: string;
  decisions: Array<{ description: string; evidence_segment_id: string; quote: string }>;
  action_items: ActionItem[];
  is_mock: boolean;
}

export interface LlmAdapter {
  readonly id: string;
  readonly isMock: boolean;
  generateMinutes(req: LlmMinutesRequest): Promise<LlmMinutesResponse>;
  answerQuestion(question: string, segments: readonly Segment[]): Promise<{
    answer: string;
    citations: Array<{ segment_id: string; start_ms: number; end_ms: number; quote: string }>;
    has_evidence: boolean;
  }>;
}

/**
 * Validates an OpenAI-compatible base URL before sending any request.
 * Blocks non-http(s) schemes and empty hosts.
 */
export function validateProviderBaseUrl(url: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Only http/https URLs are allowed' };
    }
    if (!parsed.hostname) {
      return { valid: false, reason: 'Missing hostname' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }
}

/**
 * Development/testing mock adapter. Clearly flagged with isMock = true.
 * Never used as a silent fallback in production.
 */
export class MockLlmAdapter implements LlmAdapter {
  readonly id = 'mock-llm-dev';
  readonly isMock = true;

  async generateMinutes(req: LlmMinutesRequest): Promise<LlmMinutesResponse> {
    const first = req.segments[0];
    return {
      summary: first
        ? `[DEV MOCK] خلاصه نمونه بر اساس ${req.segments.length} بخش رونویسی.`
        : '[DEV MOCK] هنوز رونویسی برای تحلیل وجود ندارد.',
      decisions: first
        ? [
            {
              description: 'تایید موقت ساختار اولیه (داده نمونه dev)',
              evidence_segment_id: first.id,
              quote: first.text.slice(0, 60),
            },
          ]
        : [],
      action_items: [],
      is_mock: true,
    };
  }

  async answerQuestion(question: string, segments: readonly Segment[]) {
    const tokens = question.trim().split(/\s+/).filter((t) => t.length > 2);
    const matches = segments.filter((seg) =>
      tokens.some((t) => seg.text.toLowerCase().includes(t.toLowerCase()))
    );
    if (matches.length === 0) {
      return {
        answer: 'شاهد مستقیمی برای این پرسش در متن جلسه یافت نشد.',
        citations: [],
        has_evidence: false,
      };
    }
    return {
      answer: `بر اساس ${matches.length} بخش مرتبط در متن جلسه، موارد زیر یافت شد:`,
      citations: matches.slice(0, 3).map((m) => ({
        segment_id: m.id,
        start_ms: m.start_ms,
        end_ms: m.end_ms,
        quote: m.text.slice(0, 120),
      })),
      has_evidence: true,
    };
  }
}
