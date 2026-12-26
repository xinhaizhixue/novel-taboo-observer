import { readingText } from './manuscript.js';
import { firstModelMarker, markerWarning } from './model-markers.js';

export interface ProofHint {
  start: number;
  end: number;
  quote: string;
  reason: string;
  previous?: { start: number; end: number; quote: string };
}
const pairs = new Map([
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
]);
const closing = new Set(pairs.values());
const hintedLimit = 6;
type Origin = { at: number; line: number; left: number; right: number };

function around(text: string, point: Origin, reason: string): ProofHint {
  let start = Math.max(point.left, point.at - 20),
    end = Math.min(point.right, point.at + 21);
  if (/[\udc00-\udfff]/u.test(text[start])) start--;
  if (/[\ud800-\udbff]/u.test(text[end - 1])) end++;
  return { start, end, quote: text.slice(start, end), reason };
}

// Local evidence only. A refrain or open dialogue may be a deliberate choice.
// A line in progress must never trigger an end-of-chapter punctuation warning.
export function proofHints(text: string, phase: 'draft' | 'submission' = 'draft'): ProofHint[] {
  const markers: ProofHint[] = [],
    checks: ProofHint[] = [];
  const unclosed = new Map<string, { depth: number; first: Origin[] }>();
  const recent: Array<{ quote: string; start: number }> = [];
  const document = readingText(text);
  let line = 0,
    fence = '';
  for (const match of document.matchAll(/[^\r\n]+/g)) {
    const value = match[0].trim();
    if (!value) continue;
    const start = match.index! + match[0].indexOf(value),
      end = start + value.length;
    const mark = /^(?:\x60{3,}|~{3,})/u.exec(value)?.[0];
    if (mark || fence) {
      if (mark && (!fence || mark.startsWith(fence))) fence = fence ? '' : mark;
      continue;
    }
    const protocol = firstModelMarker(value);
    const reason = protocol ? markerWarning : /^(?:<{7}\s|={7}$|>{7}\s)/u.test(value)
      ? '可能留有合并标记'
      : /(?:^(?:TODO[:：\s]|待补[:：])|[【\[](?:此处待补|待补|待查|待修改|TODO)[：:】\]])/iu.test(value)
      ? '这里留了写作标记'
      : '';
    if (protocol) {
      const at = start + protocol.index;
      markers.push({start:at, end:at+protocol[0].length, quote:protocol[0], reason});
    } else if (reason) markers.push({ start, end, quote: text.slice(start, end), reason });
    if (markers.length >= hintedLimit) break;
    if (checks.length >= hintedLimit) continue;
    const exact = text.slice(start, end);
    const last = recent.findIndex((row) => row.quote === exact);
    if (!reason && last >= 0 && exact.length >= (last === 0 ? 14 : 28)) {
      const earlier = recent[last].start;
      checks.push({
        start,
        end,
        quote: exact,
        previous: { start: earlier, end: earlier + exact.length, quote: exact },
        reason: last === 0 ? '与上一段完全相同，看看是否重复粘贴' : '前几段有相同原文，看看是否有意重复',
      });
    }
    recent.unshift({ quote: exact, start });
    if (recent.length > 6) recent.pop();

    let sentenceStart = start;
    let previous: { start: number; end: number; quote: string } | undefined;
    for (const token of value.matchAll(/[。！？“”「」『』]/gu)) {
      const char = token[0],
        at = start + token.index!;
      const point = { line, at, left: start, right: end };
      const close = pairs.get(char);
      if (close) {
        const stack = unclosed.get(close) ?? { depth: 0, first: [] as Origin[] };
        const top = stack.first.at(-1);
        // Multi-paragraph speech can repeat the opening delimiter on each
        // line with one final close. Keep only enough evidence for the UI.
        if (!stack.depth || at !== start || top?.line === line) {
          if (stack.depth < hintedLimit) stack.first.push(point);
          stack.depth++;
        }
        unclosed.set(close, stack);
        previous = undefined;
      } else if (closing.has(char)) {
        const stack = unclosed.get(char);
        if (!stack?.depth) checks.push(around(text, point, '这个后引号前面没有找到配对的前引号'));
        else {
          stack.depth--;
          if (stack.depth < hintedLimit) stack.first.pop();
        }
        previous = undefined;
      } else {
        const current = { start: sentenceStart, end: at + 1, quote: text.slice(sentenceStart, at + 1) };
        if (
          current.quote.length >= 16 &&
          previous?.quote === current.quote &&
          /[\p{L}\p{N}]/u.test(current.quote)
        ) {
          checks.push({ ...current, previous, reason: '同一句话紧接着出现了两次' });
        }
        previous = current;
      }
      sentenceStart = at + 1;
      if (checks.length >= hintedLimit) break;
    }
    line++;
  }
  if (phase === 'submission' && checks.length < hintedLimit && markers.length < hintedLimit) {
    for (const stack of unclosed.values())
      for (const point of stack.first) checks.push(around(text, point, '这个前引号到章末仍未闭合'));
  }
  return markers
    .concat(checks.filter((row) => !markers.some((item) => item.start === row.start)))
    .filter(
      (hint, index, all) =>
        all.findIndex(
          (entry) => entry.start === hint.start && entry.end === hint.end && entry.reason === hint.reason
        ) === index
    )
    .slice(0, hintedLimit)
    .sort((a, b) => a.start - b.start);
}

export function editedRange(before: string, after: string, maximum = 2400, context = 200) {
  if (before === after || !after.trim()) return;
  let left = 0,
    right = 0;
  const common = Math.min(before.length, after.length);
  while (left < common && before[left] === after[left]) left++;
  while (right < common - left && before[before.length - right - 1] === after[after.length - right - 1])
    right++;
  // For delivered edits, adjacent paragraphs are already supplied as read-only
  // context. Quote from the new passage itself or from the join after a deletion.
  let end = Math.min(after.length, after.length - right + context);
  let start = Math.max(0, left - context, end - maximum);
  if (context === 0) {
    const edge = Math.max(0, end - 1);
    const next = after.indexOf('\n', edge);
    start = Math.max(after.lastIndexOf('\n', left - 1) + 1, left - 100);
    end = Math.min(next === -1 ? after.length : next, end + 100);
    if (!after.slice(start, end).trim()) {
      start = Math.max(0, left - 72);
      end = Math.min(after.length, after.length - right + 72);
    }
    start = Math.max(start, end - maximum);
  }
  if (/[\udc00-\udfff]/.test(after[start] ?? '')) start--;
  if (/[\ud800-\udbff]/.test(after[end - 1] ?? '')) end++;
  if (!after.slice(start, end).trim()) return;
  return { start, end };
}
