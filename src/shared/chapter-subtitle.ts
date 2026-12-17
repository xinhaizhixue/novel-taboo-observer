import { chineseNumber } from './natural-sort.js';
import { withoutAuthorNotes } from './manuscript.js';

function number(label: string) {
  const match = /^第?([0-9零〇一二两三四五六七八九十百千万]+)([章回节话])$/u.exec(label);
  const reversed = /^([章回节话])([0-9零〇一二两三四五六七八九十百千万]+)$/u.exec(label);
  const digits = match?.[1] ?? reversed?.[2] ?? (/^[0-9]+$/u.test(label) ? label : undefined);
  const value = digits && chineseNumber(digits);
  if (!Number.isSafeInteger(value)) return;
  return { value, unit: match?.[2] ?? reversed?.[1] };
}

/** Supplement a plain numbered filename. Never turn a paragraph, paragraph
 * excerpt, author-only comment or a conflicting number into a navigation label.
 * No effect on sorting, file identity, prompts, text offsets or exports. */
export function chapterSubtitle(path: string, content: string) {
  if (!path.startsWith('manuscript/')) return;
  const base = path
    .split('/')
    .at(-1)
    ?.replace(/\.(?:txt|md|markdown)$/iu, '')
    .trim()
    .normalize('NFKC');
  const serial = base && number(base);
  if (!serial) return;
  const prefix = withoutAuthorNotes(content.slice(0, 2048));
  const visible = prefix.trimStart();
  const end = visible.search(/[\r\n]/u);
  if (end === -1 && content.length > 2048) return;
  const line = (end < 0 ? visible : visible.slice(0, end)).trim();
  if (!line || line.length > 128 || /[<>[\]\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/u.test(line))
    return;
  const heading = /^#{1,6}\s+(.+?)(?:\s+#+)?$/u.exec(line);
  let title = (heading?.[1] ?? line).trim().replace(/\s+/gu, ' ');
  const label = /^([^\s:：·\-—、.．]+)(?:[\s:：·\-—、]+|[.．]\s+)(.+)$/u.exec(title);
  const first = label && number(label[1].normalize('NFKC'));
  if (first) {
    if (!heading && !label[1].startsWith('第')) return;
    if (first.value !== serial.value || (serial.unit && first.unit && serial.unit !== first.unit)) return;
    title = label[2];
  } else if (!heading || /^第[０-９0-9零〇一二两三四五六七八九十百千万]+[部卷册集幕篇章回节话]/u.test(title))
    return;
  if (!title || title.length > 64 || number(title.normalize('NFKC'))) return;
  return title;
}
