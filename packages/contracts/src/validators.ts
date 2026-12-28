import type { ActionItem, CoverageSpan, Evidence, Segment } from './entities.js';

export interface ValidationIssue {
  code: string;
  message: string;
  field?: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

export function validateEvidence(
  evidence: Evidence,
  segmentsById: ReadonlyMap<string, Segment>
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const seg = segmentsById.get(evidence.segment_id);

  if (!seg) {
    issues.push({
      code: 'EVIDENCE_SEGMENT_NOT_FOUND',
      message: `Segment ${evidence.segment_id} does not exist`,
      field: 'segment_id',
    });
    return { valid: false, issues };
  }

  if (evidence.start_ms < seg.start_ms || evidence.end_ms > seg.end_ms) {
    issues.push({
      code: 'EVIDENCE_OUT_OF_RANGE',
      message: `Evidence range [${evidence.start_ms}, ${evidence.end_ms}] outside segment [${seg.start_ms}, ${seg.end_ms}]`,
      field: 'start_ms',
    });
  }

  if (evidence.end_ms < evidence.start_ms) {
    issues.push({
      code: 'EVIDENCE_INVALID_RANGE',
      message: 'end_ms must be >= start_ms',
      field: 'end_ms',
    });
  }

  if (!evidence.quote || evidence.quote.trim().length === 0) {
    issues.push({
      code: 'EVIDENCE_EMPTY_QUOTE',
      message: 'Evidence quote must not be empty',
      field: 'quote',
    });
  } else if (!seg.text.includes(evidence.quote.trim())) {
    issues.push({
      code: 'EVIDENCE_QUOTE_MISMATCH',
      message: 'Evidence quote does not match source segment text',
      field: 'quote',
    });
  }

  return { valid: issues.length === 0, issues };
}

export function validateActionItem(
  item: ActionItem,
  segmentsById: ReadonlyMap<string, Segment>
): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!item.description || item.description.trim().length === 0) {
    issues.push({
      code: 'ACTION_EMPTY_DESCRIPTION',
      message: 'Action item description is required',
      field: 'description',
    });
  }

  if (!item.evidence || item.evidence.length === 0) {
    issues.push({
      code: 'ACTION_MISSING_EVIDENCE',
      message: 'Action item has no evidence; must be marked needs_review',
      field: 'evidence',
    });
  } else {
    for (const ev of item.evidence) {
      const res = validateEvidence(ev, segmentsById);
      issues.push(...res.issues);
    }
  }

  return { valid: issues.length === 0, issues };
}

export interface CoverageSummary {
  expected_ms: number;
  accounted_ms: number;
  coverage_ratio: number;
  speech_ms: number;
  silence_verified_ms: number;
  uncertain_ms: number;
  capture_gap_ms: number;
  unresolved_ms: number;
}

const FINAL_STATUSES = new Set(['speech', 'silence_verified', 'non_speech', 'capture_gap']);

export function computeCoverageSummary(
  spans: readonly CoverageSpan[],
  expectedDurationMs: number
): CoverageSummary {
  let accounted = 0;
  let speech = 0;
  let silence = 0;
  let uncertain = 0;
  let gap = 0;
  let unresolved = 0;

  for (const span of spans) {
    const dur = Math.max(0, span.end_ms - span.start_ms);
    if (FINAL_STATUSES.has(span.status)) {
      accounted += dur;
    } else {
      unresolved += dur;
    }
    if (span.status === 'speech') speech += dur;
    if (span.status === 'silence_verified') silence += dur;
    if (span.status === 'uncertain') uncertain += dur;
    if (span.status === 'capture_gap') gap += dur;
  }

  const expected = Math.max(0, expectedDurationMs);
  return {
    expected_ms: expected,
    accounted_ms: accounted,
    coverage_ratio: expected > 0 ? Math.min(1, accounted / expected) : 1,
    speech_ms: speech,
    silence_verified_ms: silence,
    uncertain_ms: uncertain,
    capture_gap_ms: gap,
    unresolved_ms: unresolved,
  };
}
