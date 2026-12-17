import { visibleQuote } from './manuscript.js';
import type { TextAnchor } from './types.js';

type Which = 'exact' | 'nearby';
export type QuoteLocation = { kind: Which; start: number; end: number; quote: string };

/** Exact code-unit offsets, including overlapping occurrences. Never use distance
 * to disambiguate repeated lines or to promote a change into quoted evidence. */
function unique(text: string, needle: string) {
  if (!needle) return -1;
  const first = text.indexOf(needle);
  return first !== -1 && text.indexOf(needle, first + 1) === -1 ? first : -1;
}

export function quoteLocation(
  content: string,
  anchor: TextAnchor,
  original = false
): QuoteLocation | undefined {
  const { quote, prefix = '', suffix = '' } = anchor;
  if (!quote.trim()) return;
  const exact = (start: number): QuoteLocation | undefined =>
    visibleQuote(content, quote, start)
      ? { kind: 'exact', start, end: start + quote.length, quote }
      : undefined;
  if (original) {
    const { start, end } = anchor;
    if (
      Number.isSafeInteger(start) &&
      start >= 0 &&
      end === start + quote.length &&
      end <= content.length &&
      content.slice(start, end) === quote
    )
      return exact(start);
    // An annotation with invalid snapshot offsets is never allowed to move to another line.
    return;
  }
  const whole = unique(content, prefix + quote + suffix);
  if (whole >= 0) return exact(whole + prefix.length);

  // Only useful for showing a comparison. Both unchanged sides must identify
  // their own boundary independently. The text in between may have been deleted.
  if (prefix.trim().length >= 8 && suffix.trim().length >= 8) {
    const left = unique(content, prefix);
    const end = unique(content, suffix);
    if (left >= 0 && end >= 0) {
      const start = left + prefix.length;
      if (end < start || end - start > Math.min(4000, quote.length + 800)) return;
      const replacement = content.slice(start, end);
      if (replacement && !visibleQuote(content, replacement, start)) return;
      return { kind: 'nearby', start, end, quote: replacement };
    }
  }
  const start = unique(content, quote);
  if (start < 0) return;
  // For a short reply, require at least one unchanged neighbour. A lone
  // occurrence after a rewrite can be from a different conversation.
  const end = start + quote.length;
  if (
    quote.trim().length < 12 &&
    !(prefix && start >= prefix.length && content.startsWith(prefix, start - prefix.length)) &&
    !(suffix && content.startsWith(suffix, end))
  )
    return;
  return exact(start);
}
