import type { AnalysisSnapshot, ReviewQuoteNormalization } from '../../src/shared/types.js';
import { previousReading } from '../../src/shared/dialogue.js';
import { visibleQuote } from '../../src/shared/manuscript.js';

/** Remove one layer of presentation only. Never edit the source or join fragments. */
export function normalizeReviewQuotes<T>(value: T, sources: Pick<AnalysisSnapshot, 'filePath' | 'content' | 'referenceOnly'>[], phase: ReviewQuoteNormalization['phase']) {
  const normalizations: ReviewQuoteNormalization[] = [];
  const pairs = [['“', '”'], ['‘', '’'], ['"', '"'], ["'", "'"]];
  const walk = (node: unknown, inheritedPath?: string, fieldName?: string): unknown => {
    if (Array.isArray(node)) return node.map((item) => walk(item, inheritedPath, fieldName));
    if (!node || typeof node !== 'object') return node;
    const row = node as Record<string, unknown>;
    const filePath = typeof row.filePath === 'string' ? row.filePath : inheritedPath;
    const result = Object.fromEntries(Object.entries(row).map(([key, item]) => [key, walk(item, filePath, key)]));
    const source = sources.find((item) => item.filePath === filePath);
    if (!source || typeof row.quote !== 'string') return result;
    const fields = new Map([['quote', source]]);
    if (phase === 'reading' && row.basis === 'prior-text') fields.set('priorEvidence', source);
    if (phase === 'reading' && row.basis === 'previous-chapter') {
      const previous = previousReading(sources, source.filePath);
      if (previous) fields.set('priorEvidence', previous);
    }
    for (const [field, chapter] of fields) {
      const original = row[field];
      if (typeof original !== 'string' || !original.trim() || chapter.content.includes(original)) continue;
      // A stray space in a secondary citation can otherwise invalidate an
      // entire resolution. Never guess which occurrence the reader saw.
      const bare = original.replace(/^[ \u3000]+|[ \u3000]+$/gu, '');
      if (bare !== original) {
        if (visibleQuote(chapter.content, bare) && chapter.content.indexOf(bare) === chapter.content.lastIndexOf(bare)) {
          result[field] = bare;
          normalizations.push({ filePath: chapter.filePath, originalQuote: original, quote: bare, phase });
        }
        continue;
      }
      // A structured reply can include the separator between two objects
      // inside its last citation. Never move a comment or question anchor.
      if (phase === 'context' && fieldName === 'evidence' && typeof row.filePath === 'string' &&
          chapter.filePath.startsWith('manuscript/') && original.endsWith('},{')) {
        const sentence = original.slice(0, -3);
        if (sentence.trim() === sentence && /[。！？!?][”’」』]?$/u.test(sentence) &&
            /[\p{L}\p{N}]/u.test(sentence) && !/[{}\r\n]/u.test(sentence) &&
            visibleQuote(chapter.content, sentence) && chapter.content.indexOf(sentence) === chapter.content.lastIndexOf(sentence)) {
          result[field] = sentence;
          normalizations.push({filePath:chapter.filePath, originalQuote:original, quote:sentence, phase});
        }
        continue;
      }
      for (const [open, close] of pairs) {
        if (!original.startsWith(open) || !original.endsWith(close)) continue;
        const inner = original.slice(open.length, -close.length);
        if (!inner.trim() || !chapter.content.includes(inner)) continue;
        result[field] = inner;
        normalizations.push({ filePath: chapter.filePath, originalQuote: original, quote: inner, phase });
        break;
      }
    }
    return result;
  };
  return { value: walk(value) as T, normalizations };
}
