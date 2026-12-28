import type { Segment } from '@meeting-intel/contracts';

/**
 * Deduplicates exact overlapping word sequences between consecutive segments
 * only when their time ranges actually overlap.
 */
export function stitchSegments(segments: readonly Segment[]): Segment[] {
  if (segments.length <= 1) return [...segments];
  const sorted = [...segments].sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
  const result: Segment[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = result[result.length - 1];
    const curr = { ...sorted[i] };

    if (curr.start_ms < prev.end_ms) {
      const prevWords = prev.text.trim().split(/\s+/);
      const currWords = curr.text.trim().split(/\s+/);
      const maxOverlap = Math.min(prevWords.length, currWords.length, 8);
      let overlapLen = 0;

      for (let len = maxOverlap; len >= 1; len--) {
        const tail = prevWords.slice(-len).join(' ');
        const head = currWords.slice(0, len).join(' ');
        if (tail === head) {
          overlapLen = len;
          break;
        }
      }

      if (overlapLen > 0) {
        curr.text = currWords.slice(overlapLen).join(' ').trim();
      }
      if (!curr.flags.includes('overlap')) {
        curr.flags = [...curr.flags, 'overlap'];
      }
    }

    if (curr.text.length > 0) {
      result.push(curr);
    }
  }

  return result;
}

export interface QaFinding {
  code: 'GAP' | 'REPETITION_LOOP' | 'LOW_TEXT_DENSITY';
  start_ms: number;
  end_ms: number;
  segment_id?: string;
  message: string;
}

export function runQaPass(
  segments: readonly Segment[],
  expectedDurationMs: number,
  gapThresholdMs = 15000
): QaFinding[] {
  const findings: QaFinding[] = [];
  const sorted = [...segments].sort((a, b) => a.start_ms - b.start_ms);

  let cursor = 0;
  for (const seg of sorted) {
    if (seg.start_ms - cursor >= gapThresholdMs) {
      findings.push({
        code: 'GAP',
        start_ms: cursor,
        end_ms: seg.start_ms,
        message: `Uncovered gap of ${Math.round((seg.start_ms - cursor) / 1000)}s`,
      });
    }

    const durSec = Math.max(0.1, (seg.end_ms - seg.start_ms) / 1000);
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    if (durSec >= 20 && words.length <= 2) {
      findings.push({
        code: 'LOW_TEXT_DENSITY',
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        segment_id: seg.id,
        message: `Only ${words.length} word(s) in ${Math.round(durSec)}s segment`,
      });
    }

    // Simple repetition loop check (same phrase 4+ times)
    if (words.length >= 4) {
      const counts = new Map<string, number>();
      for (const w of words) {
        counts.set(w, (counts.get(w) ?? 0) + 1);
      }
      const maxCount = Math.max(...counts.values());
      if (maxCount >= 5 && maxCount / words.length > 0.6) {
        findings.push({
          code: 'REPETITION_LOOP',
          start_ms: seg.start_ms,
          end_ms: seg.end_ms,
          segment_id: seg.id,
          message: 'Possible STT repetition loop detected',
        });
      }
    }

    cursor = Math.max(cursor, seg.end_ms);
  }

  if (expectedDurationMs - cursor >= gapThresholdMs) {
    findings.push({
      code: 'GAP',
      start_ms: cursor,
      end_ms: expectedDurationMs,
      message: `Trailing uncovered gap of ${Math.round((expectedDurationMs - cursor) / 1000)}s`,
    });
  }

  return findings;
}
