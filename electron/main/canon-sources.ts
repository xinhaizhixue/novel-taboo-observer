import { TURN_NAMES } from '../../src/shared/story-turns.js';
import type { CanonImpactFile, StoryFact } from '../../src/shared/types.js';

type Reference = { fact: StoryFact; source: StoryFact['evidence'][number]; related: boolean };

export function sourceIndex(changed: StoryFact, others: StoryFact[]) {
  const paths = new Map<string, Reference[]>();
  for (const fact of [changed, ...others]) {
    for (const source of fact.evidence) {
      if (source.sourceRemoved) continue;
      const list = paths.get(source.filePath) ?? [];
      list.push({ fact, source, related: changed.id !== fact.id });
      paths.set(source.filePath, list);
    }
  }
  return paths;
}

// A plausible passage about the same person must never replace a missing
// reference. Keep its place in the list but withhold the out-of-date text.
export function citations(refs: Reference[], content: string, visible: string, hash: string): NonNullable<CanonImpactFile['cites']> {
  return refs.map(({ fact, source, related }) => {
    const { start, end, turn, quote, purpose } = source;
    const label = turn ? TURN_NAMES[turn.kind] : purpose === 'payoff' ? '回收' : '出处';
    const row = { subject: fact.subject, related, label };
    if (!hash || source.hash !== hash || source.unversioned || !quote?.trim() || quote.includes('\0') ||
        start === undefined || !Number.isSafeInteger(start) || start < 0 || end !== start + quote.length ||
        visible.slice(start, end) !== quote) return row;
    const line = content.slice(0, start).split(/\r\n?|\n/u).length;
    return { ...row, line, quote };
  });
}

export function nearestExcerpt(visible: string, matches: string[]) {
  // Prefer a longer phrase over a name on the first line. Work on the
  // original string to preserve offsets across case mappings of e.g. İ.
  for (const term of matches) {
    const escaped = term.replace(/[.*+?^{}$()|[\]\\]/gu, '\\$&');
    const hit = new RegExp(escaped, 'iu').exec(visible);
    if (!hit) continue;
    const start = Math.max(0, hit.index - 58);
    const end = Math.min(visible.length, hit.index + hit[0].length + 82);
    const phrase = visible.slice(start, end).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '')
      .replace(/[\0\r\n]+/gu, ' ').trim();
    return (start ? '…' : '') + phrase + (end < visible.length ? '…' : '');
  }
  return '';
}
