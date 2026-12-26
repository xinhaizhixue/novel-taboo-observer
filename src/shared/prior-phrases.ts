import { searchableProse } from './manuscript.js';
import type { EarlierText, Mention } from './prior-text.js';
import type { Passage, ProjectFile } from './types.js';

export const phraseLimit = 180;
const windowSize = 104;

export function searchableBody(text: string) {
  // Keep UTF-16 offsets, including CRLF and the parts concealed by a comment.
  return searchableProse(text)
    .replace(/^[\t \u3000]*#{1,6}(?:[\t \u3000]+[^\r\n]*)?[\t \u3000]*\r?$/gm, line => '\0'.repeat(line.length))
    .replace(/^[\uFEFF\s]*第[〇零一二三四五六七八九十百千万两\d]+[卷部章回节话](?:[ \t\u3000:：·-]+[^\r\n]*)?(?=\r?\n|$)/u,
      line => '\0'.repeat(line.length));
}

// A selection can start inside a comment. Never forward the buffer or notes.
export function phraseSelection(text: string, { start, end, quote }: Passage) {
  if (quote.length > phraseLimit || !Number.isSafeInteger(start) || start < 0 ||
      start + quote.length !== end || text.slice(start, end) !== quote) return '';
  const visible = searchableBody(text).slice(start, end).replace(/\0/g, ' ').trim();
  return /[\p{L}\p{N}]{2}/u.test(visible) ? visible : '';
}

type Pair = { word: string; count: number; weight: number };
type Page = { path: string; hash: string; text: string };
type Point = { at: number; pair: Pair };

function pairsIn(selection: string) {
  const pairs = new Map<string, Pair>();
  for (const run of selection.matchAll(/[\p{L}\p{N}]{2,}/gu)) {
    const letters = Array.from(run[0]);
    for (let i = 1; i < letters.length; i++) {
      const word = letters[i - 1] + letters[i];
      pairs.set(word, { word, count: 0, weight: 0 });
    }
  }
  return pairs;
}

// Only literal adjacent characters. Each different pair votes once per
// window, so a repeated speaker's name cannot drown out a less common phrase.
function bestWindow(page: Page, pairs: Map<string, Pair>, selection: string) {
  const { text, path, hash } = page;
  const active = new Map<Pair, number>();
  const queue: Point[] = [];
  let first = 0, score = 0, best = 0, winner: Point[] = [];
  for (let at = 0, next = 0; at < text.length; at = next) {
    next = at + (text.codePointAt(at)! > 0xffff ? 2 : 1);
    const end = next + (text.codePointAt(next)! > 0xffff ? 2 : 1);
    const pair = pairs.get(text.slice(at, end));
    if (!pair) continue;
    while (first < queue.length && at - queue[first].at > windowSize) {
      const old = queue[first++];
      if (active.get(old.pair) === old.at) {
        active.delete(old.pair);
        score -= old.pair.weight;
      }
    }
    if (first > windowSize) {
      queue.splice(0, first);
      first = 0;
    }
    if (!active.has(pair)) score += pair.weight;
    active.set(pair, at);
    queue.push({ at, pair });
    if (score > best) {
      best = score;
      winner = queue.slice(first);
    }
  }
  if (!winner.length) return;
  // Anchor the excerpt on the strongest exact span inside the winning window.
  let start = 0, quote = '', strength = 0;
  for (let i = winner.length - 1; i >= 0; i--) {
    const point = winner[i];
    let end = point.at + point.pair.word.length;
    let weight = point.pair.weight;
    for (let j = i + 1; j < winner.length; j++) {
      const next = winner[j];
      const to = next.at + next.pair.word.length;
      if (next.at >= end || to - point.at > 20 || !selection.includes(text.slice(point.at, to))) break;
      end = to;
      weight += next.pair.weight;
    }
    if (weight > strength) {
      strength = weight;
      start = point.at;
      quote = text.slice(start, end);
    }
  }
  const end = start + quote.length;
  const excerpt = (s: string) => s.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/gu, '').replace(/\0+/g, ' … ');
  const hit: Mention = {
    path, hash, start, end, quote,
    before: excerpt(text.slice(Math.max(0, start - 112), start)),
    after: excerpt(text.slice(end, end + 112))
  };
  return { hit, weight: best + strength };
}

export async function earlierPhrases(
  selection: string,
  chapters: ProjectFile[],
  read: (file: ProjectFile) => Promise<{ content: string; hash: string } | undefined>
): Promise<EarlierText> {
  const invalid = '请选一两句话，最多 ' + phraseLimit + ' 个字符。';
  if (typeof selection !== 'string' || selection.includes('\0') || selection.length > phraseLimit)
    throw new Error(invalid);
  const pairs = pairsIn(selection);
  if (!pairs.size) throw new Error(invalid);
  const pages: Page[] = [];
  let skipped = 0;
  for (const file of chapters) {
    const source = file.unreadable ? undefined : await read(file);
    if (!source) { skipped++; continue; }
    const text = searchableBody(source.content);
    let matched = false;
    for (const pair of pairs.values()) {
      if (!text.includes(pair.word)) continue;
      matched = true;
      pair.count++;
    }
    if (matched) pages.push({ path: file.path, hash: source.hash, text });
  }
  for (const pair of pairs.values()) pair.weight = 1 / Math.max(1, pair.count);
  const ranked = pages.reverse().flatMap(page => bestWindow(page, pairs, selection) ?? []);
  ranked.sort((a, b) => b.weight - a.weight);
  return { hits: ranked.slice(0, 6).map(row => row.hit), skipped, more: false };
}
