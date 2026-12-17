import { diffLines } from 'diff';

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
