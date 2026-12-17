import { roundDiff } from '../../../src/shared/round-diff.js';
import { editedRange } from '../../../src/shared/proofreading.js';
import type { PassageCoverage } from '../../../src/shared/types.js';

export const PASSAGE_LIMIT = 5600;
export const MAX_PASSAGES = 3;
type Span = { start: number; end: number };

/** Express changes in offsets of the delivered version. A deletion is read at
 * its join. Distant edits use separate passages instead of sending pages of
 * unchanged text. If a sample is necessary, say so in the durable result. */
export function editedPassages(before: string, after: string): PassageCoverage | undefined {
  const all = editedRange(before, after, Math.max(PASSAGE_LIMIT, after.length), 0);
  if (!all) return;
  // Even two changes on the same page can be separated by a whole scene.
  // Context is added separately by focusRanges and cannot support a verdict.
  const groups: Span[] = [];
  let position = 0;
  for (const part of roundDiff(before, after)) {
    const offset = position;
    position += part.after.length;
    if (!part.changed) continue;
    const inner = editedRange(part.before, part.after, Math.max(PASSAGE_LIMIT, part.after.length), 0);
    const start = inner ? offset + inner.start : Math.max(0, offset - 100);
    const end = inner ? offset + inner.end : Math.min(after.length, position + 100);
    if (!after.slice(start, end).trim()) continue;
    const last = groups.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else groups.push({ start, end });
  }
  if (!groups.length) groups.push(all);
  const chosen =
    groups.length > MAX_PASSAGES ? [groups[0], groups[Math.floor(groups.length / 2)], groups.at(-1)!] : groups;
  let partial = chosen.length < groups.length;
  const ranges = new Map<Span, Span>();
  let budget = PASSAGE_LIMIT;
  for (const [i, span] of [...chosen].sort((a, b) => a.end - a.start - (b.end - b.start)).entries()) {
    const cap = Math.floor(budget / (chosen.length - i));
    const end = span.end;
    let start = span.start;
    if (end - start > cap) {
      start = end - cap;
      partial = true;
    }
    if (/[\udc00-\udfff]/u.test(after[start] ?? '')) start++;
    const stop = /[\ud800-\udbff]/u.test(after[end - 1] ?? '') ? end - 1 : end;
    if (!after.slice(start, stop).trim()) {
      partial = true;
      continue;
    }
    ranges.set(span, { start, end: stop });
    budget -= stop - start;
  }
  if (!ranges.size) return;
  return { ranges: chosen.flatMap((row) => ranges.get(row) ?? []), partial };
}
