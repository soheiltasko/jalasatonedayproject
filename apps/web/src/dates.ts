import { formatJalaliDate, formatPersianDuration } from '@meeting-intel/export';

/**
 * List/header helpers for the web client. The calendar itself lives in
 * `@meeting-intel/export` (ICU `u-ca-persian`, unit-tested against known Nowruz and
 * leap-boundary dates) so the UI can never drift from what the minutes document prints.
 */

export interface JalaliLabel {
  /** `۱۴۰۵/۱۰/۰۹`, or the ISO date when ICU has no Persian calendar. */
  short: string;
  long: string;
  weekday: string;
  time: string;
}

function safeFormat(locale: string, options: Intl.DateTimeFormatOptions, date: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: tz }).format(date);
  } catch {
    try {
      return new Intl.DateTimeFormat(locale, options).format(date);
    } catch {
      return '—';
    }
  }
}

export function jalaliLabel(value: string | number | Date, timezone = 'Asia/Tehran'): JalaliLabel {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { short: '—', long: 'تاریخ نامعتبر', weekday: '—', time: '—' };
  }
  const tz = timezone || 'Asia/Tehran';
  const short = formatJalaliDate(date, tz) ?? date.toISOString().slice(0, 10);
  return {
    short,
    long: safeFormat('fa-IR-u-ca-persian', { dateStyle: 'long' }, date, tz),
    weekday: safeFormat('fa-IR', { weekday: 'long' }, date, tz),
    time: safeFormat('fa-IR', { timeStyle: 'short' }, date, tz),
  };
}

/** ۱ ساعت و ۲۵ دقیقه — the same wording the minutes document uses. */
export function persianDuration(ms: number): string {
  return formatPersianDuration(ms);
}
