/**
 * Normalizes Persian/Arabic text for the normalized transcript layer.
 * The raw transcript must always remain immutable.
 */
export function normalizePersianText(input: string): string {
  if (!input) return '';
  let text = input
    .replace(/\u064A/g, '\u06CC') // Arabic Yeh -> Persian Yeh
    .replace(/\u0643/g, '\u06A9') // Arabic Kaf -> Persian Kaf
    .replace(/\u0629/g, '\u0647') // Teh Marbuta -> Heh
    .replace(/\u0640/g, '')       // Kashida
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+\u200C/g, '\u200C')
    .replace(/\u200C\s+/g, '\u200C')
    .replace(/\u200C{2,}/g, '\u200C')
    .replace(/ ([،؛؟.!,:])/g, '$1')
    .trim();

  // Common Persian prefix/suffix ZWNJ fixes
  text = text.replace(/(^|\s)(می|نمی)\s+(?=[\u0600-\u06FF])/g, '$1$2\u200C');
  return text;
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

export function toLatinDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function formatTimecode(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}
