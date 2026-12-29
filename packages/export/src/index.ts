import type { ActionItem, Meeting, Segment, Speaker } from '@meeting-intel/contracts';

export * from './minutes.js';
export * from './minutes-render.js';
export * from './zip.js';

function pad(n: number, len = 2): string {
  return String(n).padStart(len, '0');
}

function formatMs(ms: number, decimalSep: ',' | '.'): string {
  const safe = Math.max(0, Math.floor(ms));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const rem = safe % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}${decimalSep}${pad(rem, 3)}`;
}

function speakerMap(speakers: readonly Speaker[]): Map<string, string> {
  return new Map(speakers.map((s) => [s.id, s.label]));
}

export function exportTranscriptTxt(
  meeting: Meeting,
  segments: readonly Segment[],
  speakers: readonly Speaker[] = []
): string {
  const names = speakerMap(speakers);
  const header = [
    `عنوان: ${meeting.title}`,
    `تاریخ: ${meeting.started_at} (${meeting.timezone})`,
    `حالت پردازش: ${meeting.mode}`,
    `وضعیت: ${meeting.status}`,
    '---',
  ];
  const lines = segments.map((seg) => {
    const label = seg.speaker_id ? names.get(seg.speaker_id) ?? 'Unknown' : 'Unknown';
    return `[${formatMs(seg.start_ms, '.').slice(0, 8)}] ${label}: ${seg.text}`;
  });
  return [...header, ...lines].join('\n');
}

export function exportTranscriptMarkdown(
  meeting: Meeting,
  segments: readonly Segment[],
  speakers: readonly Speaker[] = [],
  actionItems: readonly ActionItem[] = []
): string {
  const names = speakerMap(speakers);
  const out: string[] = [
    `# ${meeting.title}`,
    '',
    `- **تاریخ:** ${meeting.started_at} (${meeting.timezone})`,
    `- **وضعیت:** ${meeting.status}`,
    `- **حالت:** ${meeting.mode}`,
    '',
    '## رونویسی کامل',
    '',
  ];
  for (const seg of segments) {
    const label = seg.speaker_id ? names.get(seg.speaker_id) ?? 'Unknown' : 'Unknown';
    out.push(`- **[${formatMs(seg.start_ms, '.').slice(0, 8)}] ${label}:** ${seg.text}`);
  }
  if (actionItems.length > 0) {
    out.push('', '## وظایف و پیگیری‌ها', '');
    for (const item of actionItems) {
      const owner = item.owner ?? 'نامشخص';
      const due = item.due_date_raw ?? item.due_at ?? 'نامشخص';
      out.push(`- [ ] ${item.description} — **مسئول:** ${owner} | **موعد:** ${due} | **وضعیت:** ${item.status}`);
    }
  }
  return out.join('\n');
}

export function exportMeetingJson(
  meeting: Meeting,
  segments: readonly Segment[],
  speakers: readonly Speaker[] = [],
  actionItems: readonly ActionItem[] = []
): string {
  return JSON.stringify(
    {
      schema_version: '1.0.0',
      exported_at: new Date().toISOString(),
      meeting,
      speakers,
      segments,
      action_items: actionItems,
    },
    null,
    2
  );
}

export function exportSrt(
  segments: readonly Segment[],
  speakers: readonly Speaker[] = []
): string {
  const names = speakerMap(speakers);
  return segments
    .map((seg, i) => {
      const label = seg.speaker_id ? names.get(seg.speaker_id) : undefined;
      const text = label ? `${label}: ${seg.text}` : seg.text;
      return `${i + 1}\n${formatMs(seg.start_ms, ',')} --> ${formatMs(seg.end_ms, ',')}\n${text}\n`;
    })
    .join('\n');
}

export function exportVtt(
  segments: readonly Segment[],
  speakers: readonly Speaker[] = []
): string {
  const names = speakerMap(speakers);
  const body = segments
    .map((seg) => {
      const label = seg.speaker_id ? names.get(seg.speaker_id) : undefined;
      const text = label ? `<v ${label}>${seg.text}` : seg.text;
      return `${formatMs(seg.start_ms, '.')} --> ${formatMs(seg.end_ms, '.')}\n${text}\n`;
    })
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/** Prevents spreadsheet formula injection (Section 12 & Threat Model). */
function csvSafeCell(raw: string | null | undefined): string {
  let value = raw ?? '';
  if (/^[=+\-@\t\r]/.test(value)) {
    value = `'${value}`;
  }
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function exportActionItemsCsv(items: readonly ActionItem[]): string {
  const header = ['id', 'description', 'owner', 'due_date_raw', 'status', 'verification', 'inferred'].join(',');
  const rows = items.map((item) =>
    [
      csvSafeCell(item.id),
      csvSafeCell(item.description),
      csvSafeCell(item.owner ?? ''),
      csvSafeCell(item.due_date_raw ?? item.due_at ?? ''),
      csvSafeCell(item.status),
      csvSafeCell(item.verification),
      csvSafeCell(String(item.inferred)),
    ].join(',')
  );
  return [header, ...rows].join('\n');
}
