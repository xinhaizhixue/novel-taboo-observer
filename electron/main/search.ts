import path from 'node:path';
import type { SearchResult } from '../../src/shared/types.js';
import { chapterQuery, compareNaturalPath } from '../../src/shared/natural-sort.js';

export function titleRanker(query: string) {
  const normalized = chapterQuery(query);
  const lower = query.toLocaleLowerCase('zh-CN');
  return (file: string, subtitle?: string) => {
    const title = path.basename(file, path.extname(file));
    const named = subtitle ? title + ' ' + subtitle : title;
    if (normalized(named)) return 0;
    if (subtitle && normalized(file + ' ' + subtitle)) return 1;
    if (normalized(file) || title.toLocaleLowerCase('zh-CN').includes(lower)) return 1;
    return 3;
  };
}

export function matchesInFile(
  file: string,
  content: string,
  query: string,
  limit: number,
  rank = titleRanker(query)(file),
  subtitle?: string
) {
  const matches: Array<SearchResult & { rank: number }> = [];
  if (!query.trim() || limit <= 0) return matches;
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'giu');
  const title = path.basename(file, path.extname(file));
  let number = 1,
    lineStart = 0,
    lineEnd = content.indexOf('\n');
  for (const hit of content.matchAll(pattern)) {
    const start = hit.index;
    const end = start + hit[0].length;
    while (lineEnd !== -1 && lineEnd < start) {
      number++;
      lineStart = lineEnd + 1;
      lineEnd = content.indexOf('\n', lineStart);
    }
    const stop = lineEnd === -1 ? content.length : lineEnd;
    const left = Math.max(lineStart, start - 33);
    const right = Math.min(stop, end + 54);
    const heading = /^\s*#/.test(content.slice(lineStart, lineStart + 10));
    const prefix = (left > lineStart ? '…' : '') + content.slice(left, start).trimStart();
    const suffix = content.slice(end, right).trimEnd() + (right < stop ? '…' : '');
    matches.push({
      path: file,
      line: number,
      column: start - lineStart + 1,
      start,
      end,
      quote: hit[0],
      markOffset: prefix.length,
      excerpt: prefix + hit[0] + suffix,
      rank: matches.length === 0 ? Math.min(rank, heading ? 2 : 3) : heading ? 2 : 3,
    });
    if (matches.length >= limit) break;
  }
  if (!matches.length && rank < 2)
    matches.push({ path: file, line: 1, excerpt: subtitle ? title + ' ' + subtitle : title, rank });
  return matches;
}

export function sortMatches(matches: ReturnType<typeof matchesInFile>) {
  return matches
    .sort((a, b) => a.rank - b.rank || compareNaturalPath(a.path, b.path) || (a.start ?? 0) - (b.start ?? 0))
    .map(({ rank: _rank, ...item }) => item);
}
