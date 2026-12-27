import { diffLines } from 'diff';
import { searchableProse } from './manuscript.js';

export type RoundPiece = { before: string; after: string; changed: boolean };

export function roundDiff(before: string, after: string) {
  const pieces: RoundPiece[] = [];
  if (before === after) return [{ before, after, changed: false }];
  // Pasting two unrelated long drafts must not lock the window trying to align every line.
  const parts = diffLines(before, after, { maxEditLength: 1600, timeout: 90 });
  if (!parts) return [{ before, after, changed: true }];
  for (const part of parts) {
    if (!part.added && !part.removed) {
      pieces.push({ before: part.value, after: part.value, changed: false });
      continue;
    }
    if (!pieces.at(-1)?.changed) pieces.push({ before: '', after: '', changed: true });
    const piece = pieces.at(-1)!;
    if (part.removed) piece.before += part.value;
    else piece.after += part.value;
  }
  return pieces;
}

export function restorePieces(pieces: RoundPiece[], restore: Set<number>) {
  return pieces.map((part, i) => (restore.has(i) ? part.before : part.after)).join('');
}

/** Resolve each quote on its own side of the very diff shown to the author.
 * A reader may have liked an unchanged line or cited two unrelated changes.
 * 0 means unchanged, undefined means we cannot point to a unique block. */
export function citedChanges(pieces: RoundPiece[], oldQuote: string, newQuote: string) {
  const indexes = pieces.flatMap((p, i) => p.changed ? [i] : []);
  const display = pieces.map(p => ({ ...p }));
  function locate(side: 'before' | 'after', quote: string) {
    // Mask the entire chapter first. A note may span several diff blocks.
    const source = searchableProse(pieces.map(p => p[side]).join(''))
      .replace(/^[\t \u3000\ufeff]*#{1,6}(?:[\t \u3000].*)?$/gm, s => '\0'.repeat(s.length));
    const start = quote.trim() && !quote.includes('\0') ? source.indexOf(quote) : -1;
    const unique = start >= 0 && source.lastIndexOf(quote) === start;
    let hit: number | undefined;
    let pos = 0;
    for (const [i, piece] of pieces.entries()) {
      const end = pos + piece[side].length;
      display[i][side] = source.slice(pos, end).replace(/\0+/g, '…');
      if (unique && pos <= start && start + quote.length <= end) hit = indexes.indexOf(i) + 1;
      pos = end;
    }
    return hit;
  }
  const before = locate('before', oldQuote);
  const after = locate('after', newQuote);
  const rows = indexes.flatMap((index, k) => {
    const number = k + 1;
    if (before !== number && after !== number) return [];
    const excerpt = (side: 'before' | 'after') => ({
      ...readingContext(display, index, side), text: display[index][side],
    });
    return [{ number, before: excerpt('before'), after: excerpt('after') }];
  });
  return { before, after, rows, total: indexes.length };
}

/** Read one non-blank line on either side of a change, from the same snapshot.
 * Context never participates in a restore. Bound the walk on minified/long drafts. */
export function readingContext(parts: RoundPiece[], index: number, side: 'before' | 'after') {
  const limit = 320;
  let lead = '',
    tail = '';
  for (let i = index - 1; i >= 0 && lead.length < limit; i--) {
    const chunk = parts[i][side].slice(-(limit - lead.length));
    lead = chunk + lead;
    if (/\S/u.test(chunk)) break;
  }
  for (let i = index + 1; i < parts.length && tail.length < limit; i++) {
    const chunk = parts[i][side].slice(0, limit - tail.length);
    tail += chunk;
    if (/\S/u.test(chunk)) break;
  }
  // diffLines joins adjacent unchanged paragraphs. Keep the newlines at
  // the seam, even when a deletion leaves only two neighbouring sentences.
  const previous = lead.trimEnd();
  const start = previous.lastIndexOf('\n') + 1;
  const next = tail.length - tail.trimStart().length;
  const end = tail.indexOf('\n', next);
  return {
    lead: lead.slice(start).replace(/^[\udc00-\udfff]/u, ''),
    tail: (end < 0 ? tail : tail.slice(0, end)).replace(/[\ud800-\udbff\r]$/u, ''),
  };
}
