import { visibleQuote } from '../../src/shared/manuscript.js';
import { quoteLocation } from '../../src/shared/quote-location.js';
import type { ObserverComment, TextAnchor } from '../../src/shared/types.js';
import { hashText } from './utils.js';

export function makeAnchor(
  filePath: string,
  content: string,
  snapshotId: string,
  snapshotHash: string,
  proposed: { quote: string; start: number; end: number }
): TextAnchor | null {
  let { start, end, quote } = proposed;
  if (!quote?.trim() || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > content.length ||
    end !== start + quote.length ||
    content.slice(start, end) !== quote
  ) {
    start = content.indexOf(quote);
    if (start === -1 || start !== content.lastIndexOf(quote)) return null;
    end = start + quote.length;
  }
  if (!visibleQuote(content, quote, start)) return null;
  return {
    filePath,
    start,
    end,
    quote,
    prefix: content.slice(Math.max(0, start - 48), start),
    suffix: content.slice(end, end + 48),
    snapshotId,
    snapshotHash,
  };
}

/** This is a read-time projection. Keep the snapshot intact when an author
 * later revisits an old decision. Unlocatable text must not erase that decision. */
export function relocateComment(
  comment: ObserverComment,
  content: string,
  currentHash = hashText(content)
): ObserverComment {
  if (
    comment.anchor.snapshotHash === currentHash &&
    (!comment.anchor.currentHash || comment.anchor.currentHash === currentHash)
  )
    return comment;
  const location = quoteLocation(content, comment.anchor);
  if (location?.kind !== 'exact') return comment.status === 'open' ? { ...comment, status: 'stale' } : comment;
  return { ...comment, anchor: { ...comment.anchor, start: location.start, end: location.end, currentHash } };
}
